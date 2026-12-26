import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createLoggerOptions } from '../src/config/logger.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { testStatutoryConfiguration } from './helpers/test-statutory-configuration.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

/*
 * ADR 0038 and 0039: a pay item needs its PAYE, NAPSA and NHIMA treatment
 * in the verified rules, and verified rules can be replaced from a month to
 * add one. The rules here are synthetic test fixtures; all data is fictional.
 */
describe.runIf(url && migrationUrl)(
  'statutory rules for pay items (ADR 0038, 0039)',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let pool: Pool;
    const companyIds: string[] = [];
    const userIds: string[] = [];
    const marker = `rules-${randomUUID().slice(0, 8)}`;
    let owner: { companyId: string; cookie: string; csrf: string };

    const call = (
      method: 'GET' | 'POST' | 'PUT',
      path: string,
      payload?: unknown,
    ) =>
      app.inject({
        method,
        url: `/api/companies/${owner.companyId}${path}`,
        headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
    const ok = async <T>(
      method: 'GET' | 'POST' | 'PUT',
      path: string,
      payload: unknown,
      status: number,
    ) => {
      const response = await call(method, path, payload);
      expect(response.statusCode, response.body).toBe(status);
      return response.json<T>();
    };
    const message = (response: { json: <T>() => T }) =>
      response.json<{ message: string }>().message;

    beforeAll(async () => {
      const environment = loadEnvironment({
        DATABASE_URL: url,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
      });
      app = await buildApp({
        environment,
        database: createPostgresDatabase(environment),
        keyring: createDataKeyring(
          `test:${Buffer.alloc(32, 5).toString('base64')}`,
        ),
        logger: {
          ...(createLoggerOptions(environment) || {}),
          stream: new Writable({ write: (_c, _e, done) => done() }),
        },
      });
      pool = new Pool({ connectionString: migrationUrl });
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: `Rules ${marker}`,
          displayName: 'Owner',
          email: `${marker}@example.com`,
          password: 'Correct horse battery staple 2026!',
        }),
      });
      expect(response.statusCode, response.body).toBe(201);
      const session = response.json<{
        companies: { id: string }[];
        user: { id: string };
        csrfToken: string;
      }>();
      companyIds.push(session.companies[0]!.id);
      userIds.push(session.user.id);
      owner = {
        companyId: session.companies[0]!.id,
        csrf: session.csrfToken,
        cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      };
    });

    afterAll(async () => {
      await app?.close();
      if (!pool) return;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const table of [
          'payroll_run_components',
          'payroll_run_employees',
          'payroll_runs',
          'employee_payroll_details',
          'compensation_components',
          'salaries',
          'employments',
          'employees',
          'payroll_periods',
          'statutory_sources',
          'statutory_configurations',
          'audit_events',
          'role_permissions',
          'membership_roles',
          'email_outbox',
          'notifications',
          'company_invitations',
          'company_memberships',
          'roles',
        ])
          await client.query(
            `DELETE FROM app.${table} WHERE company_id = ANY($1::uuid[])`,
            [companyIds],
          );
        await client.query(
          'DELETE FROM app.audit_events WHERE actor_user_account_id = ANY($1::uuid[])',
          [userIds],
        );
        for (const table of ['sessions', 'password_credentials'])
          await client.query(
            `DELETE FROM app.${table} WHERE user_account_id = ANY($1::uuid[])`,
            [userIds],
          );
        await client.query(
          'DELETE FROM app.companies WHERE id = ANY($1::uuid[])',
          [companyIds],
        );
        await client.query(
          'DELETE FROM app.user_accounts WHERE id = ANY($1::uuid[])',
          [userIds],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
        await pool.end();
      }
    });

    it('asks for each allowance’s treatment, and replaces verified rules from a month', async () => {
      // One person with a basic salary and a monthly housing allowance.
      const employee = await ok<{ id: string }>(
        'POST',
        '/employees',
        {
          employeeNumber: 'RP-1',
          givenName: 'Chanda',
          familyName: 'Phiri',
          employment: { positionTitle: 'Teacher', startsOn: '2026-01-01' },
        },
        201,
      );
      const detail = await ok<{ employments: { id: string }[] }>(
        'GET',
        `/employees/${employee.id}`,
        undefined,
        200,
      );
      const employmentId = detail.employments[0]!.id;
      await ok(
        'POST',
        `/employments/${employmentId}/salaries`,
        { amount: '8500.00', startsOn: '2026-01-01' },
        201,
      );
      await ok(
        'POST',
        `/employments/${employmentId}/components`,
        {
          amount: '1500.00',
          code: 'HOUSING',
          kind: 'allowance',
          name: 'Housing allowance',
          startsOn: '2026-12-01',
        },
        201,
      );
      expect(
        (await ok<{ items: unknown[] }>('GET', '/pay-items', undefined, 200))
          .items,
      ).toEqual([
        {
          kind: 'allowance',
          code: 'HOUSING',
          name: 'Housing allowance',
          people: 1,
        },
      ]);

      // The year's rules know basic salary only.
      const year = await ok<{ id: string }>(
        'POST',
        '/statutory-configurations',
        testStatutoryConfiguration('RULES-TEST-2026', '2026'),
        201,
      );
      await ok(
        'POST',
        `/statutory-configurations/${year.id}/verify`,
        { expectedRowVersion: 1, evidenceAttestation: true },
        200,
      );
      // December can't be calculated, and says why by name.
      const december = await ok<{ id: string }>(
        'POST',
        '/payroll-periods',
        {
          code: 'DEC-2026',
          startsOn: '2026-12-01',
          endsOn: '2026-12-31',
          paymentDate: '2026-12-24',
        },
        201,
      );
      // The rules cover a pay month, but not every allowance.
      const setup = await ok<{
        steps: { id: string; complete: boolean; description: string }[];
        counts: { unclassified: number };
      }>('GET', '/setup', undefined, 200);
      expect(setup.counts.unclassified).toBe(1);
      expect(setup.steps.find((s) => s.id === 'rules')).toMatchObject({
        complete: false,
        description: expect.stringContaining('1 allowance'),
      });
      const run = await ok<{ id: string; version: string }>(
        'POST',
        '/payroll-runs',
        {
          payrollPeriodId: december.id,
          statutoryConfigurationId: year.id,
          employeeIds: [employee.id],
        },
        201,
      );
      const refused = await call('POST', `/payroll-runs/${run.id}/calculate`, {
        expectedVersion: Number(run.version),
      });
      expect(refused.statusCode).toBe(400);
      expect(message(refused)).toBe(
        "Housing allowance (HOUSING) has no PAYE, NAPSA and NHIMA treatment in the rules RULES-TEST-2026, so this payroll can't be calculated. In Statutory rules, start a new version from these rules, choose the treatment and verify it. Then cancel this payroll and start it again with the new rules.",
      );

      // Rules in use by unfinished payroll can't be retired.
      const busy = await call(
        'POST',
        `/statutory-configurations/${year.id}/retire`,
        { expectedRowVersion: 2 },
      );
      expect(busy.statusCode).toBe(409);
      expect(message(busy)).toBe(
        "Payroll DEC-2026 uses these rules and isn't finalized. Finalize or cancel it first.",
      );
      await ok(
        'POST',
        `/payroll-runs/${run.id}/cancel`,
        { expectedVersion: Number(run.version), reason: 'New rules' },
        200,
      );

      // A successor from December, with the housing treatment chosen.
      const base = testStatutoryConfiguration('RULES-TEST-2026-12', '2026');
      const successor = await ok<{ id: string }>(
        'POST',
        '/statutory-configurations',
        {
          ...base,
          effectiveFrom: '2026-12-01',
          parameters: {
            ...base.parameters,
            componentTreatments: {
              ...base.parameters.componentTreatments,
              HOUSING: {
                paye: 'taxable',
                napsa: 'included',
                nhima: 'excluded',
              },
            },
          },
        },
        201,
      );
      // While the year's rules are verified, the dates overlap.
      const overlap = await call(
        'POST',
        `/statutory-configurations/${successor.id}/verify`,
        { expectedRowVersion: 1, evidenceAttestation: true },
      );
      expect(overlap.statusCode).toBe(409);
      expect(message(overlap)).toBe(
        "These dates overlap the verified rules RULES-TEST-2026. Retire RULES-TEST-2026 first, or change this version's dates.",
      );
      await ok(
        'POST',
        `/statutory-configurations/${year.id}/retire`,
        { expectedRowVersion: 2 },
        200,
      );
      await ok(
        'POST',
        `/statutory-configurations/${successor.id}/verify`,
        { expectedRowVersion: 1, evidenceAttestation: true },
        200,
      );
      const ready = await ok<{
        steps: { id: string; complete: boolean }[];
        counts: { unclassified: number };
      }>('GET', '/setup', undefined, 200);
      expect(ready.counts.unclassified).toBe(0);
      expect(ready.steps.find((s) => s.id === 'rules')?.complete).toBe(true);

      // December now calculates, with the allowance in gross pay, once the
      // fictional person's tax paid so far this year is recorded.
      await ok(
        'PUT',
        `/employees/${employee.id}/payroll-details`,
        {
          expectedVersion: 0,
          details: {
            openingAsOf: '2026-11-30',
            openingTaxableIncome: '93500.00',
            openingPaye: '8030.00',
          },
        },
        200,
      );
      const again = await ok<{ id: string; version: string }>(
        'POST',
        '/payroll-runs',
        {
          payrollPeriodId: december.id,
          statutoryConfigurationId: successor.id,
          employeeIds: [employee.id],
        },
        201,
      );
      await ok(
        'POST',
        `/payroll-runs/${again.id}/calculate`,
        { expectedVersion: Number(again.version) },
        200,
      );
      const calculated = await ok<{
        totals: { grossPay: { amount: string } };
      }>('GET', `/payroll-runs/${again.id}`, undefined, 200);
      expect(calculated.totals.grossPay.amount).toBe('10000.00');

      // The database keeps both: the retired year and its December successor.
      const stored = await pool.query<{ version: string; status: string }>(
        `SELECT configuration_version AS version, status FROM app.statutory_configurations
         WHERE company_id = $1 ORDER BY effective_from`,
        [owner.companyId],
      );
      expect(stored.rows).toEqual([
        { version: 'RULES-TEST-2026', status: 'retired' },
        { version: 'RULES-TEST-2026-12', status: 'verified' },
      ]);
    });
  },
);
