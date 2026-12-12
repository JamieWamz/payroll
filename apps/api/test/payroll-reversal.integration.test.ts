import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  addPaidEmployee,
  preparePayrollCompany,
  runPayroll,
  type ApiCall,
} from './helpers/payroll-fixture.js';
import { reassignRole } from './helpers/roles.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

// ADR 0025. Fictional people only.
describe.runIf(url && migrationUrl)('reversing finalized payroll', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let companyId: string;
  let session: { cookie: string; csrf: string };
  let configurationId: string;
  let employeeIds: string[];
  let january: string;
  let february: string;
  let februaryPeriod: string;
  const marker = `reverse-${randomUUID().slice(0, 8)}`;
  let address = 0;
  const call: ApiCall = (method, path, payload) =>
    app.inject({
      method,
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
      remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
      ...(payload ? { payload } : {}),
    });
  const get = (path: string) =>
    app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie },
    });
  const version = async (runId: string) =>
    (await call('GET', `/payroll-runs/${runId}`)).json<{ version: number }>()
      .version;
  // The Owner finalized the runs; an Administrator reverses (four eyes).
  let admin: { cookie: string; csrf: string };
  const reverse = async (
    runId: string,
    reason = 'Paid the wrong month by mistake',
    as: { cookie: string; csrf: string } = admin,
  ) =>
    app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/payroll-runs/${runId}/reverse`,
      headers: { cookie: as.cookie, 'x-csrf-token': as.csrf },
      payload: {
        expectedVersion: await version(runId),
        reason,
        confirmed: true,
      },
    });
  const snapshots = async (runId: string) =>
    (
      await migrator.query<{ input: unknown; result: unknown }>(
        `SELECT input_snapshot AS input, result_snapshot AS result
         FROM app.payroll_run_employees WHERE payroll_run_id = $1 ORDER BY employee_id`,
        [runId],
      )
    ).rows;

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
      remoteAddress: '198.51.100.248',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Reversal Fixture Farm',
        displayName: 'Fixture Owner',
        email: `${marker}@example.com`,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registered.statusCode, registered.body).toBe(201);
    companyId = registered.json<{ companies: { id: string }[] }>().companies[0]!
      .id;
    session = {
      cookie: registered.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      csrf: registered.json<{ csrfToken: string }>().csrfToken,
    };
    configurationId = (await preparePayrollCompany(call, '2026'))
      .configurationId;
    employeeIds = [];
    for (const [number, given] of [
      ['V-001', 'Mwila'],
      ['V-002', 'Chanda'],
    ] as const)
      employeeIds.push(
        (
          await addPaidEmployee(call, {
            employeeNumber: number,
            givenName: given,
            familyName: 'Fixture',
            salary: '8000.00',
            startsOn: '2026-01-01',
          })
        ).employeeId,
      );
    january = (
      await runPayroll(call, {
        configurationId,
        code: 'REV-JAN',
        startsOn: '2026-01-01',
        endsOn: '2026-01-31',
        employeeIds,
      })
    ).runId;
    february = (
      await runPayroll(call, {
        configurationId,
        code: 'REV-FEB',
        startsOn: '2026-02-01',
        endsOn: '2026-02-28',
        employeeIds,
      })
    ).runId;
    februaryPeriod = (
      await migrator.query<{ id: string }>(
        'SELECT payroll_period_id AS id FROM app.payroll_runs WHERE id = $1',
        [february],
      )
    ).rows[0]!.id;
    const invite = await call('POST', '/team/invitations', {
      email: `${marker}-admin@example.com`,
      role: 'administrator',
    });
    expect(invite.statusCode, invite.body).toBe(201);
    const joined = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      remoteAddress: '198.51.100.246',
      payload: {
        token: invite.json<{ token: string }>().token,
        displayName: 'Fixture Administrator',
        password: 'Correct horse battery staple 2026!',
      },
    });
    expect(joined.statusCode, joined.body).toBe(201);
    admin = {
      cookie: joined.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      csrf: joined.json<{ csrfToken: string }>().csrfToken,
    };
  }, 300_000);

  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  it('is only for Owners and Administrators, with a reason and confirmation', async () => {
    await reassignRole(migrator, companyId, 'owner', 'payroll-manager');
    try {
      expect(
        (await reverse(february, 'Paid the wrong month by mistake', session))
          .statusCode,
      ).toBe(403);
    } finally {
      await reassignRole(migrator, companyId, 'payroll-manager', 'owner');
    }
    expect((await reverse(february, 'short')).statusCode).toBe(400);
    const unconfirmed = await call(
      'POST',
      `/payroll-runs/${february}/reverse`,
      {
        expectedVersion: await version(february),
        reason: 'Paid the wrong month by mistake',
      },
    );
    expect(unconfirmed.statusCode).toBe(400);
    const stale = await call('POST', `/payroll-runs/${february}/reverse`, {
      expectedVersion: 1,
      reason: 'Paid the wrong month by mistake',
      confirmed: true,
    });
    expect(stale.statusCode).toBe(409);
  });

  it('never lets the person who finalized reverse, and the database agrees', async () => {
    const own = await reverse(
      february,
      'Paid the wrong month by mistake',
      session,
    );
    expect(own.statusCode).toBe(409);
    expect(own.body).toContain("can't also reverse");
    // Directly, without payroll.reverse in the transaction: refused.
    const ownerMembership = (
      await migrator.query<{ id: string }>(
        'SELECT finalized_by_membership_id AS id FROM app.payroll_runs WHERE id = $1',
        [february],
      )
    ).rows[0]!.id;
    await expect(
      migrator.query(
        `UPDATE app.payroll_runs SET reversed_at = statement_timestamp(),
           reversed_by_membership_id = $2, reversal_reason = 'Direct attempt here',
           row_version = row_version + 1 WHERE id = $1`,
        [february, ownerMembership],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    // A reversal that also changes anything else is refused too.
    await expect(
      migrator.query(
        `UPDATE app.payroll_runs SET reversed_at = statement_timestamp(),
           reversed_by_membership_id = $2, reversal_reason = 'Direct attempt here',
           status = 'approved', row_version = row_version + 1 WHERE id = $1`,
        [february, ownerMembership],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses payroll that later payroll was calculated on', async () => {
    const response = await reverse(january);
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain('REV-FEB');
  });

  it('reverses unfiled payroll, keeps every snapshot and frees the month', async () => {
    const before = await snapshots(february);
    const response = await reverse(february);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'finalized',
      reversalReason: 'Paid the wrong month by mistake',
    });
    expect(
      response.json<{ reversedAt: string | null }>().reversedAt,
    ).not.toBeNull();
    expect(await snapshots(february)).toEqual(before);
    expect((await reverse(february)).statusCode).toBe(409);

    // Never paid, filed or sent as payslips again; the register stays.
    expect(
      (await get(`/payroll-runs/${february}/documents/payments`)).statusCode,
    ).toBe(409);
    expect(
      (await get(`/payroll-runs/${february}/documents/paye`)).statusCode,
    ).toBe(409);
    expect(
      (await get(`/payroll-runs/${february}/documents/payslips`)).statusCode,
    ).toBe(409);
    expect(
      (await get(`/payroll-runs/${february}/documents/register`)).statusCode,
    ).toBe(200);

    // The database allows the reversal once and nothing else.
    await expect(
      migrator.query(
        `UPDATE app.payroll_runs SET reversal_reason = 'Changed my mind entirely', row_version = row_version + 1 WHERE id = $1`,
        [february],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // A corrected February run, whose tax history skips the reversed one.
    const corrected = await call('POST', '/payroll-runs', {
      payrollPeriodId: februaryPeriod,
      statutoryConfigurationId: configurationId,
      employeeIds,
    });
    expect(corrected.statusCode, corrected.body).toBe(201);
    const run = corrected.json<{ id: string }>().id;
    const calculated = await call('POST', `/payroll-runs/${run}/calculate`, {
      expectedVersion: 1,
    });
    expect(calculated.statusCode, calculated.body).toBe(200);
    const original = await call('GET', `/payroll-runs/${february}`);
    expect(calculated.json<{ totals: unknown }>().totals).toEqual(
      original.json<{ totals: unknown }>().totals,
    );

    const audit = await migrator.query(
      `SELECT 1 FROM app.audit_events WHERE company_id = $1 AND event_type = 'payroll.run-reversed' AND target_id = $2`,
      [companyId, february],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('refuses payroll recorded as filed', async () => {
    // January is now the latest effective payroll, but it was filed.
    const membership = (
      await migrator.query<{ id: string }>(
        `SELECT created_by_membership_id AS id FROM app.payroll_runs WHERE id = $1`,
        [january],
      )
    ).rows[0]!.id;
    await migrator.query(
      `INSERT INTO app.payroll_filing_events
         (id, company_id, payroll_run_id, authority, status, reference, recorded_by_membership_id)
       VALUES ($1, $2, $3, 'napsa', 'submitted', 'NAPSA-REF-1', $4)`,
      [randomUUID(), companyId, january, membership],
    );
    const response = await reverse(january);
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain('filed with NAPSA');
  });
});
