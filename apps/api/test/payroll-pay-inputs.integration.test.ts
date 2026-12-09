import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  addPaidEmployee,
  preparePayrollCompany,
  type ApiCall,
} from './helpers/payroll-fixture.js';
import { reassignRole } from './helpers/roles.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

// ADR 0024. Fictional people; the BONUS treatment is a test value.
type Totals = Record<string, { amount: string }>;
interface RunView {
  status: string;
  version: number;
  totals: Totals;
  employees: {
    id: string;
    outcome: {
      grossPay: { amount: string };
      paye: { amount: string };
      napsa: { amount: string };
      nhima: { amount: string };
      otherDeductions: { amount: string };
      netPay: { amount: string };
      breakdown: { code: string; kind: string; amount: { amount: string } }[];
    };
  }[];
}
const cents = (amount: string) => BigInt(amount.replace('.', ''));

describe.runIf(url && migrationUrl)(
  'one-off pay inputs and additional runs',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let migrator: Pool;
    let companyId: string;
    let session: { cookie: string; csrf: string };
    let configurationId: string;
    let first: string;
    let second: string;
    let january: string;
    let januaryRun: string;
    let baseline: RunView;
    const marker = `inputs-${randomUUID().slice(0, 8)}`;
    let address = 0;
    const call: ApiCall = (method, path, payload) =>
      app.inject({
        method,
        url: `/api/companies/${companyId}${path}`,
        headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
        remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
        ...(payload ? { payload } : {}),
      });
    const ok = async (
      method: 'GET' | 'POST' | 'PUT' | 'PATCH',
      path: string,
      payload: Record<string, unknown> | undefined,
      status: number,
    ) => {
      const response = await call(method, path, payload);
      expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(
        status,
      );
      return response;
    };
    const period = async (
      code: string,
      startsOn: string,
      endsOn: string,
      kind: 'regular' | 'off_cycle' = 'regular',
    ) =>
      (
        await ok(
          'POST',
          '/payroll-periods',
          { code, startsOn, endsOn, paymentDate: endsOn, kind },
          201,
        )
      ).json<{ id: string }>().id;
    const createRun = async (periodId: string, employeeIds: string[]) =>
      (
        await ok(
          'POST',
          '/payroll-runs',
          {
            payrollPeriodId: periodId,
            statutoryConfigurationId: configurationId,
            employeeIds,
          },
          201,
        )
      ).json<{ id: string }>().id;
    const addInput = (
      periodId: string,
      employeeId: string,
      code: string,
      kind: 'earning' | 'deduction',
      amount: string,
    ) =>
      call('POST', `/payroll-periods/${periodId}/pay-inputs`, {
        employeeId,
        code,
        kind,
        amount,
        description: `${code} for testing`,
      });
    const person = (view: RunView, id: string) =>
      view.employees.find((e) => e.id === id)!.outcome;

    beforeAll(async () => {
      const environment = loadEnvironment({
        DATABASE_URL: url,
        NODE_ENV: 'test',
      });
      app = await buildApp({
        environment,
        database: createPostgresDatabase(environment),
      });
      migrator = new Pool({ connectionString: migrationUrl, max: 1 });
      const registered = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: '198.51.100.249',
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: 'Inputs Fixture Lodge',
          displayName: 'Fixture Owner',
          email: `${marker}@example.com`,
          password: 'Correct horse battery staple 2026!',
        }),
      });
      expect(registered.statusCode, registered.body).toBe(201);
      companyId = registered.json<{ companies: { id: string }[] }>()
        .companies[0]!.id;
      session = {
        cookie: registered.cookies
          .map((c) => `${c.name}=${c.value}`)
          .join('; '),
        csrf: registered.json<{ csrfToken: string }>().csrfToken,
      };
      configurationId = (
        await preparePayrollCompany(call, '2026', {
          BONUS: { paye: 'taxable', napsa: 'included', nhima: 'excluded' },
        })
      ).configurationId;
      first = (
        await addPaidEmployee(call, {
          employeeNumber: 'I-001',
          givenName: 'Mwila',
          familyName: 'Fixture',
          salary: '10000.00',
          startsOn: '2026-01-01',
        })
      ).employeeId;
      second = (
        await addPaidEmployee(call, {
          employeeNumber: 'I-002',
          givenName: 'Chanda',
          familyName: 'Sample',
          salary: '6000.00',
          startsOn: '2026-01-01',
        })
      ).employeeId;
      january = await period('INP-JAN', '2026-01-01', '2026-01-31');
      januaryRun = await createRun(january, [first, second]);
      baseline = (
        await ok(
          'POST',
          `/payroll-runs/${januaryRun}/calculate`,
          { expectedVersion: 1 },
          200,
        )
      ).json<RunView>();
    }, 300_000);

    afterAll(async () => {
      await migrator?.end();
      await app?.close();
    });

    it('adds a bonus and a one-off deduction to the run, unprorated, after recalculation', async () => {
      expect(
        (await addInput(january, first, 'bonus', 'earning', '2000.00'))
          .statusCode,
      ).toBe(201);
      expect(
        (await addInput(january, second, 'UNIFORM', 'deduction', '100.50'))
          .statusCode,
      ).toBe(201);
      // The calculated review is now stale.
      const stale = await call('POST', `/payroll-runs/${januaryRun}/approve`, {
        expectedVersion: 2,
        confirmed: true,
      });
      expect(stale.statusCode, stale.body).toBe(409);
      const view = (
        await ok(
          'POST',
          `/payroll-runs/${januaryRun}/calculate`,
          { expectedVersion: 2 },
          200,
        )
      ).json<RunView>();
      const before = person(baseline, first);
      const after = person(view, first);
      expect(cents(after.grossPay.amount) - cents(before.grossPay.amount)).toBe(
        200000n,
      );
      expect(cents(after.paye.amount)).toBeGreaterThan(
        cents(before.paye.amount),
      );
      expect(
        after.breakdown.find((l) => l.code === 'BONUS')?.amount.amount,
      ).toBe('2000.00');
      const other = person(view, second);
      expect(
        cents(other.otherDeductions.amount) -
          cents(person(baseline, second).otherDeductions.amount),
      ).toBe(10050n);
      const list = (
        await ok(
          'GET',
          `/payroll-periods/${january}/pay-inputs`,
          undefined,
          200,
        )
      ).json<{
        items: { code: string; amount: { amount: string } }[];
      }>();
      expect(list.items.map((i) => [i.code, i.amount.amount])).toEqual([
        ['BONUS', '2000.00'],
        ['UNIFORM', '100.50'],
      ]);
    });

    it('refuses statutory codes, bad amounts, duplicates and codes a regular allowance uses', async () => {
      expect(
        (await addInput(january, first, 'PAYE', 'deduction', '1.00'))
          .statusCode,
      ).toBe(400);
      expect(
        (await addInput(january, first, 'TIPS', 'earning', '1.005')).statusCode,
      ).toBe(400);
      expect(
        (await addInput(january, first, 'TIPS', 'earning', '0')).statusCode,
      ).toBe(400);
      expect(
        (await addInput(january, first, 'BONUS', 'earning', '5.00')).statusCode,
      ).toBe(409);
      const clash = await addInput(
        january,
        first,
        'HOUSING',
        'earning',
        '50.00',
      );
      expect(clash.statusCode).toBe(201);
      const refused = await call(
        'POST',
        `/payroll-runs/${januaryRun}/calculate`,
        { expectedVersion: 3 },
      );
      expect(refused.statusCode).toBe(400);
      expect(refused.body).toContain('same code as a regular allowance');
      const items = (
        await ok(
          'GET',
          `/payroll-periods/${january}/pay-inputs`,
          undefined,
          200,
        )
      ).json<{
        items: { id: string; code: string; version: number }[];
      }>().items;
      const housing = items.find((i) => i.code === 'HOUSING')!;
      await ok(
        'POST',
        `/payroll-periods/${january}/pay-inputs/${housing.id}/remove`,
        { expectedVersion: housing.version },
        204,
      );
      expect(
        (
          await call(
            'POST',
            `/payroll-periods/${january}/pay-inputs/${housing.id}/remove`,
            {
              expectedVersion: housing.version,
            },
          )
        ).statusCode,
      ).toBe(409);
      // An earning with no PAYE, NAPSA and NHIMA treatment is never paid.
      expect(
        (await addInput(january, first, 'TIPS', 'earning', '10.00')).statusCode,
      ).toBe(201);
      const unclassified = await call(
        'POST',
        `/payroll-runs/${januaryRun}/calculate`,
        {
          expectedVersion: 3,
        },
      );
      expect(unclassified.statusCode).toBeGreaterThanOrEqual(400);
      expect(unclassified.statusCode).toBeLessThan(500);
      const tips = (
        await ok(
          'GET',
          `/payroll-periods/${january}/pay-inputs`,
          undefined,
          200,
        )
      )
        .json<{ items: { id: string; code: string; version: number }[] }>()
        .items.find((i) => i.code === 'TIPS')!;
      await ok(
        'POST',
        `/payroll-periods/${january}/pay-inputs/${tips.id}/remove`,
        { expectedVersion: tips.version },
        204,
      );
      const removed = await migrator.query(
        'SELECT count(*)::int AS n FROM app.payroll_pay_inputs WHERE company_id = $1 AND removed_at IS NOT NULL',
        [companyId],
      );
      expect(removed.rows[0]!.n).toBe(2);
    });

    it('freezes one-off amounts once the period is finalized', async () => {
      await ok(
        'POST',
        `/payroll-runs/${januaryRun}/calculate`,
        { expectedVersion: 3 },
        200,
      );
      await ok(
        'POST',
        `/payroll-runs/${januaryRun}/approve`,
        { expectedVersion: 4, confirmed: true },
        200,
      );
      await ok(
        'POST',
        `/payroll-runs/${januaryRun}/finalize`,
        { expectedVersion: 5, confirmed: true },
        200,
      );
      const late = await addInput(january, first, 'LATE', 'deduction', '1.00');
      expect(late.statusCode).toBe(409);
      expect(late.body).toContain('finalized');
      const bonus = (
        await ok(
          'GET',
          `/payroll-periods/${january}/pay-inputs`,
          undefined,
          200,
        )
      )
        .json<{ items: { id: string; code: string; version: number }[] }>()
        .items.find((i) => i.code === 'BONUS')!;
      expect(
        (
          await call(
            'POST',
            `/payroll-periods/${january}/pay-inputs/${bonus.id}/remove`,
            {
              expectedVersion: bonus.version,
            },
          )
        ).statusCode,
      ).toBe(409);
      // The database refuses it too.
      await expect(
        migrator.query(
          `UPDATE app.payroll_pay_inputs SET removed_at = statement_timestamp(),
           removed_by_membership_id = created_by_membership_id, version = version + 1
         WHERE id = $1`,
          [bonus.id],
        ),
      ).rejects.toMatchObject({ code: '55000' });
    });

    it('pays an additional run in the same month with cumulative PAYE and the monthly NAPSA cap', async () => {
      const extra = await period(
        'INP-JAN-B',
        '2026-01-31',
        '2026-01-31',
        'off_cycle',
      );
      expect(
        (await addInput(extra, first, 'BONUS', 'earning', '1000.00'))
          .statusCode,
      ).toBe(201);
      const nobody = await createRun(extra, [second]);
      const empty = await call('POST', `/payroll-runs/${nobody}/calculate`, {
        expectedVersion: 1,
      });
      expect(empty.statusCode).toBe(400);
      expect(empty.body).toContain('no one-off amounts');
      await ok(
        'POST',
        `/payroll-runs/${nobody}/cancel`,
        { expectedVersion: 1, reason: 'Wrong person' },
        200,
      );

      const run = await createRun(extra, [first]);
      const view = (
        await ok(
          'POST',
          `/payroll-runs/${run}/calculate`,
          { expectedVersion: 1 },
          200,
        )
      ).json<RunView>();
      const paid = person(view, first);
      expect(paid.grossPay.amount).toBe('1000.00');
      expect(
        paid.breakdown.filter((l) => l.kind === 'earning').map((l) => l.code),
      ).toEqual(['BONUS']);
      // Net reconciles; PAYE is charged at the marginal band on top of January.
      expect(
        cents(paid.grossPay.amount) -
          cents(paid.paye.amount) -
          cents(paid.napsa.amount) -
          cents(paid.nhima.amount) -
          cents(paid.otherDeductions.amount),
      ).toBe(cents(paid.netPay.amount));
      expect(cents(paid.paye.amount)).toBeGreaterThan(0n);
      expect(paid.nhima.amount).toBe('0.00');
      // January's regular NAPSA plus this one never passes the monthly cap.
      const january = (
        await ok('GET', `/payroll-runs/${januaryRun}`, undefined, 200)
      ).json<RunView>();
      expect(
        cents(person(january, first).napsa.amount) + cents(paid.napsa.amount),
      ).toBeLessThanOrEqual(170820n);
      await ok(
        'POST',
        `/payroll-runs/${run}/approve`,
        { expectedVersion: 2, confirmed: true },
        200,
      );
      await ok(
        'POST',
        `/payroll-runs/${run}/finalize`,
        { expectedVersion: 3, confirmed: true },
        200,
      );

      // February's regular payroll still finds a complete tax history.
      const february = await period('INP-FEB', '2026-02-01', '2026-02-28');
      const feb = await createRun(february, [first, second]);
      await ok(
        'POST',
        `/payroll-runs/${feb}/calculate`,
        { expectedVersion: 1 },
        200,
      );
    });

    it('needs the month regular payroll first, and compensation.edit to change amounts', async () => {
      const march = await period(
        'INP-MAR-B',
        '2026-03-15',
        '2026-03-15',
        'off_cycle',
      );
      expect(
        (await addInput(march, first, 'BONUS', 'earning', '10.00')).statusCode,
      ).toBe(201);
      const early = await createRun(march, [first]);
      const refused = await call('POST', `/payroll-runs/${early}/calculate`, {
        expectedVersion: 1,
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.body).toContain("finalize this month's regular payroll");
      const outside = await call('POST', '/payroll-periods', {
        code: 'INP-SPAN',
        startsOn: '2026-03-30',
        endsOn: '2026-04-02',
        paymentDate: '2026-04-02',
        kind: 'off_cycle',
      });
      expect(outside.statusCode).toBe(201);
      const spanning = await call('POST', '/payroll-runs', {
        payrollPeriodId: outside.json<{ id: string }>().id,
        statutoryConfigurationId: configurationId,
        employeeIds: [first],
      });
      expect(spanning.statusCode).toBe(400);

      await reassignRole(migrator, companyId, 'owner', 'accountant');
      try {
        expect(
          (await call('GET', `/payroll-periods/${march}/pay-inputs`))
            .statusCode,
        ).toBe(200);
        expect(
          (await addInput(march, first, 'EXTRA', 'earning', '1.00')).statusCode,
        ).toBe(403);
      } finally {
        await reassignRole(migrator, companyId, 'accountant', 'owner');
      }
      const events = await migrator.query<{ type: string }>(
        `SELECT DISTINCT event_type AS type FROM app.audit_events
       WHERE company_id = $1 AND event_type LIKE 'payroll.pay-input-%' ORDER BY 1`,
        [companyId],
      );
      expect(events.rows.map((r) => r.type)).toEqual([
        'payroll.pay-input-added',
        'payroll.pay-input-removed',
      ]);
    });
  },
);
