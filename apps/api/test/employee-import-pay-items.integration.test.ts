import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createLoggerOptions } from '../src/config/logger.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { buildXlsx } from './fixtures/import/build-workbooks.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const xlsxType =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface Session {
  companyId: string;
  cookie: string;
  csrf: string;
}

interface Draft {
  draftId: string;
  revision: number;
  previewDigest: string;
  state: { payItems?: ({ code: string } | null)[] };
  preview: {
    counts: { create: number; update: number; needsFixing: number };
    rows: {
      row: number;
      status: string;
      payItems: { code: string; amount: string }[];
      match?: { fields: { field: string; updatable: boolean }[] };
    }[];
  };
}

// A fictional school's old payroll sheet. Every name and number is invented.
const sheet = (housing: string, firstOnly = false) =>
  buildXlsx({
    sheets: [
      {
        name: 'Payroll',
        rows: [
          [
            'Man No',
            'Names',
            'Position',
            'Date Engaged',
            'Basic Salary',
            'Housing Allowance',
            'Transport Allow.',
            'Staff Loan',
            'Gross Pay',
          ],
          [
            'PI-1',
            'Chanda Phiri',
            'Teacher',
            '15/01/2020',
            '8,500.00',
            housing,
            '600.00',
            '250.00',
            '10,600.00',
          ],
          ...(firstOnly
            ? []
            : [
                [
                  'PI-2',
                  'Mutale Zulu',
                  'Cook',
                  '01/03/2018',
                  '4,200.00',
                  '',
                  '300.00',
                  '',
                  '4,500.00',
                ],
              ]),
        ],
      },
    ],
  });

describe.runIf(url && migrationUrl)(
  'employee import pay items (ADR 0038)',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let pool: Pool;
    const companyIds: string[] = [];
    const userIds: string[] = [];
    const marker = `payitems-${randomUUID().slice(0, 8)}`;
    let owner: Session;

    const call = (
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      payload?: unknown,
    ) =>
      app.inject({
        method,
        url: `/api/companies/${owner.companyId}${path}`,
        headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });

    const upload = async (bytes: Uint8Array) => {
      const response = await app.inject({
        method: 'POST',
        url: `/api/companies/${owner.companyId}/employee-imports`,
        headers: {
          cookie: owner.cookie,
          'content-type': xlsxType,
          'x-import-file-name': 'Payroll.xlsx',
          'x-csrf-token': owner.csrf,
        },
        payload: Buffer.from(bytes),
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<Draft>();
    };
    const patch = async (draft: Draft, body: Record<string, unknown>) => {
      const response = await call(
        'PATCH',
        `/employee-imports/${draft.draftId}`,
        { expectedRevision: draft.revision, ...body },
      );
      expect(response.statusCode, response.body).toBe(200);
      return response.json<Draft>();
    };
    const commit = async (draft: Draft) => {
      const response = await call(
        'POST',
        `/employee-imports/${draft.draftId}/commit`,
        {
          expectedRevision: draft.revision,
          previewDigest: draft.previewDigest,
          confirmed: true,
        },
      );
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ batchId: string; version: number }>();
    };
    const undo = (batch: { batchId: string; version: number }) =>
      call('POST', `/employee-import-batches/${batch.batchId}/undo`, {
        expectedVersion: batch.version,
      });
    const components = async () =>
      (
        await pool.query<{
          number: string;
          kind: string;
          code: string;
          name: string;
          amount: string;
          startsOn: string;
          endsOn: string | null;
        }>(
          `SELECT e.employee_number AS number, c.kind, c.code, c.name,
             c.amount_minor_units::text AS amount, c.starts_on::text AS "startsOn",
             c.ends_on::text AS "endsOn"
           FROM app.compensation_components c
           JOIN app.employments m ON m.company_id = c.company_id AND m.id = c.employment_id
           JOIN app.employees e ON e.company_id = m.company_id AND e.id = m.employee_id
           WHERE c.company_id = $1
           ORDER BY e.employee_number, c.kind, c.code, c.starts_on`,
          [owner.companyId],
        )
      ).rows;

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
          `test:${Buffer.alloc(32, 9).toString('base64')}`,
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
          companyName: `Pay items ${marker}`,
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
          'employee_import_column_memory',
          'employee_import_batch_items',
          'employee_import_batches',
          'employee_import_drafts',
          'employee_payroll_details',
          'compensation_components',
          'salaries',
          'employments',
          'employees',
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

    let first: { batchId: string; version: number };

    it('imports monthly allowances and deductions as pay items, and undo removes them', async () => {
      let draft = await upload(sheet('1,500.00'));
      expect(draft.state.payItems?.map((p) => p?.code ?? null)).toEqual([
        null,
        null,
        null,
        null,
        null,
        'HOUSING_ALLOWANCE',
        'TRANSPORT_ALLOW',
        'STAFF_LOAN',
        null,
      ]);
      // The person importing can rename a pay item before importing.
      const payItems = [...draft.state.payItems!] as unknown[];
      payItems[5] = {
        kind: 'allowance',
        code: 'HOUSING',
        name: 'Housing allowance',
      };
      draft = await patch(draft, { firstPayrollMonth: '2026-12', payItems });
      expect(draft.preview.counts).toMatchObject({
        create: 2,
        needsFixing: 0,
      });
      const once = await commit(draft);
      expect(await components()).toEqual([
        {
          number: 'PI-1',
          kind: 'allowance',
          code: 'HOUSING',
          name: 'Housing allowance',
          amount: '150000',
          startsOn: '2026-12-01',
          endsOn: null,
        },
        {
          number: 'PI-1',
          kind: 'allowance',
          code: 'TRANSPORT_ALLOW',
          name: 'Transport Allow.',
          amount: '60000',
          startsOn: '2026-12-01',
          endsOn: null,
        },
        {
          number: 'PI-1',
          kind: 'deduction',
          code: 'STAFF_LOAN',
          name: 'Staff Loan',
          amount: '25000',
          startsOn: '2026-12-01',
          endsOn: null,
        },
        {
          number: 'PI-2',
          kind: 'allowance',
          code: 'TRANSPORT_ALLOW',
          name: 'Transport Allow.',
          amount: '30000',
          startsOn: '2026-12-01',
          endsOn: null,
        },
      ]);
      // The renamed heading is remembered for the next import.
      const remembered = await pool.query(
        `SELECT field, pay_item_kind, pay_item_code, pay_item_name FROM app.employee_import_column_memory
         WHERE company_id = $1 AND normalized_header = 'housing allowance'`,
        [owner.companyId],
      );
      expect(remembered.rows).toEqual([
        {
          field: 'payItem',
          pay_item_kind: 'allowance',
          pay_item_code: 'HOUSING',
          pay_item_name: 'Housing allowance',
        },
      ]);

      const undone = await undo(once);
      expect(undone.statusCode, undone.body).toBe(200);
      expect(await components()).toEqual([]);

      // Import again (the remembered name comes back), for the next tests.
      draft = await upload(sheet('1,500.00'));
      expect(draft.state.payItems?.[5]).toEqual({
        kind: 'allowance',
        code: 'HOUSING',
        name: 'Housing allowance',
      });
      draft = await patch(draft, { firstPayrollMonth: '2026-12' });
      first = await commit(draft);
      expect((await components()).length).toBe(4);
    });

    it('updates a ticked pay item for an existing employee from the first payroll month, and undo puts it back', async () => {
      let draft = await upload(sheet('1,800.00', true));
      draft = await patch(draft, { firstPayrollMonth: '2027-01' });
      const row = draft.preview.rows[0]!;
      expect(row.status).toBe('skip');
      expect(row.match?.fields).toEqual([
        expect.objectContaining({
          field: 'payItem:allowance:HOUSING',
          updatable: true,
        }),
      ]);
      draft = await patch(draft, {
        decisions: [
          {
            row: row.row,
            action: 'update',
            fields: ['payItem:allowance:HOUSING'],
          },
        ],
      });
      expect(draft.preview.counts).toMatchObject({ update: 1, needsFixing: 0 });
      const second = await commit(draft);
      const housing = (await components()).filter(
        (c) => c.number === 'PI-1' && c.code === 'HOUSING',
      );
      expect(housing.map((c) => [c.amount, c.startsOn, c.endsOn])).toEqual([
        ['150000', '2026-12-01', '2026-12-31'],
        ['180000', '2027-01-01', null],
      ]);

      // The first import can no longer be undone: the second changed it.
      const blocked = await undo(first);
      expect(blocked.statusCode).toBe(409);

      const undone = await undo(second);
      expect(undone.statusCode, undone.body).toBe(200);
      expect(
        (await components())
          .filter((c) => c.number === 'PI-1' && c.code === 'HOUSING')
          .map((c) => [c.amount, c.startsOn, c.endsOn]),
      ).toEqual([['150000', '2026-12-01', null]]);
    });

    it('refuses undo when a pay item was added by hand after the import', async () => {
      const employment = (
        await pool.query<{ id: string }>(
          `SELECT m.id FROM app.employments m JOIN app.employees e
             ON e.company_id = m.company_id AND e.id = m.employee_id
           WHERE e.company_id = $1 AND e.employee_number = 'PI-2'`,
          [owner.companyId],
        )
      ).rows[0]!;
      const added = await call(
        'POST',
        `/employments/${employment.id}/components`,
        {
          amount: '100.00',
          code: 'LUNCH',
          kind: 'allowance',
          name: 'Lunch',
          startsOn: '2026-12-01',
        },
      );
      expect(added.statusCode, added.body).toBe(201);
      const refused = await undo(first);
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ message: string }>().message).toContain('PI-2');
      expect((await components()).length).toBe(5);
    });
  },
);
