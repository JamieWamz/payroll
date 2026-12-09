import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { strToU8 } from 'fflate';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { openDetails } from '../src/shared/security/sensitive-fields.js';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createLoggerOptions } from '../src/config/logger.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { buildDocx } from './fixtures/import/build-documents.js';
import { buildPdf } from './fixtures/import/build-pdf.js';
import {
  buildXlsx,
  messyPayrollWorkbook,
} from './fixtures/import/build-workbooks.js';
import { testStatutoryConfiguration } from './helpers/test-statutory-configuration.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const testKeyring = createDataKeyring(
  `test:${Buffer.alloc(32, 7).toString('base64')}`,
);
const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const xlsxType =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface Session {
  companyId: string;
  membershipId: string;
  cookie: string;
  csrf: string;
}

interface DraftResponse {
  draftId: string;
  revision: number;
  sheets: { name: string }[];
  state: { sheet: number; mapping: (string | null)[] };
  preview: {
    blockers: { code: string }[];
    counts: {
      create: number;
      update: number;
      skip: number;
      needsFixing: number;
    };
    columns: {
      header: string;
      field: string | null;
      suggestion?: { reason: string };
    }[];
    rows: {
      row: number;
      status: string;
      values: Record<string, string>;
      match?: { fields: { field: string; selected: boolean }[] };
    }[];
  };
  previewDigest: string;
}

describe.runIf(url && migrationUrl)(
  'employee import wizard HTTP workflow',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let pool: Pool;
    const logs: string[] = [];
    const companyIds: string[] = [];
    const userIds: string[] = [];
    const marker = `import-${randomUUID().slice(0, 8)}`;
    let owner: Session;
    let other: Session;

    async function register(code: string): Promise<Session> {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: await withWorkspaceInvitation({
          companyCode: code,
          companyName: `Import test ${code}`,
          displayName: 'Owner',
          email: `${code}@example.com`,
          password: 'Correct horse battery staple 2026!',
        }),
      });
      expect(response.statusCode, response.body).toBe(201);
      const session = response.json<{
        companies: { id: string; membershipId: string }[];
        user: { id: string };
        csrfToken: string;
      }>();
      companyIds.push(session.companies[0]!.id);
      userIds.push(session.user.id);
      return {
        companyId: session.companies[0]!.id,
        membershipId: session.companies[0]!.membershipId,
        csrf: session.csrfToken,
        cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      };
    }

    const call = (
      session: Session,
      method: 'GET' | 'POST' | 'PATCH' | 'PUT',
      path: string,
      payload?: unknown,
      csrf = true,
    ) =>
      app.inject({
        method,
        url: `/api/companies/${session.companyId}${path}`,
        headers: {
          cookie: session.cookie,
          ...(csrf ? { 'x-csrf-token': session.csrf } : {}),
        },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });

    const upload = (
      session: Session,
      bytes: Uint8Array,
      type = xlsxType,
      name = 'March payroll.xlsx',
      csrf = true,
    ) =>
      app.inject({
        method: 'POST',
        url: `/api/companies/${session.companyId}/employee-imports`,
        headers: {
          cookie: session.cookie,
          'content-type': type,
          'x-import-file-name': encodeURIComponent(name),
          ...(csrf ? { 'x-csrf-token': session.csrf } : {}),
        },
        payload: Buffer.from(bytes),
      });

    const patch = async (
      session: Session,
      draft: DraftResponse,
      body: Record<string, unknown>,
    ) => {
      const response = await call(
        session,
        'PATCH',
        `/employee-imports/${draft.draftId}`,
        { expectedRevision: draft.revision, ...body },
      );
      expect(response.statusCode, response.body).toBe(200);
      return response.json<DraftResponse>();
    };

    const commit = (session: Session, draft: DraftResponse) =>
      call(session, 'POST', `/employee-imports/${draft.draftId}/commit`, {
        expectedRevision: draft.revision,
        previewDigest: draft.previewDigest,
        confirmed: true,
      });

    beforeAll(async () => {
      const environment = loadEnvironment({
        DATABASE_URL: url,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
      });
      const sink = new Writable({
        write(chunk, _encoding, done) {
          logs.push(String(chunk));
          done();
        },
      });
      app = await buildApp({
        environment,
        database: createPostgresDatabase(environment),
        keyring: testKeyring,
        logger: { ...(createLoggerOptions(environment) || {}), stream: sink },
      });
      pool = new Pool({ connectionString: migrationUrl });
      owner = await register(marker);
      other = await register(`${marker}-b`);
    });

    afterAll(async () => {
      await app?.close();
      if (!pool) return;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const table of [
          'payslip_deliveries',
          'payroll_comparisons',
          'payroll_pay_inputs',
          'leave_requests',
          'leave_adjustments',
          'leave_types',
          'employee_documents',
          'employee_import_column_memory',
          'employee_import_batch_items',
          'employee_import_batches',
          'employee_import_drafts',
          'payroll_run_employees',
          'payroll_runs',
          'employee_payroll_details',
          'employee_contact_details',
          'company_payroll_settings',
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

    let firstBatch: { batchId: string; version: number };

    it('enforces authentication, CSRF, permissions and tenant isolation', async () => {
      const bytes = messyPayrollWorkbook(3);
      const anonymous = await app.inject({
        method: 'POST',
        url: `/api/companies/${owner.companyId}/employee-imports`,
        headers: { 'content-type': xlsxType },
        payload: Buffer.from(bytes),
      });
      expect(anonymous.statusCode).toBe(401);
      expect(
        (await upload(owner, bytes, xlsxType, 'x.xlsx', false)).statusCode,
      ).toBe(403);
      const draft = (await upload(owner, bytes)).json<DraftResponse>();
      // Another company cannot see or change this draft.
      const foreign = await app.inject({
        method: 'GET',
        url: `/api/companies/${other.companyId}/employee-imports/${draft.draftId}`,
        headers: { cookie: other.cookie },
      });
      expect(foreign.statusCode).toBe(404);
      const crossTenant = await app.inject({
        method: 'GET',
        url: `/api/companies/${owner.companyId}/employee-imports/${draft.draftId}`,
        headers: { cookie: other.cookie },
      });
      expect(crossTenant.statusCode).toBe(403);
      expect(
        (await call(owner, 'POST', `/employee-imports/${draft.draftId}/cancel`))
          .statusCode,
      ).toBe(204);
      expect(
        (await call(owner, 'GET', `/employee-imports/${draft.draftId}`))
          .statusCode,
      ).toBe(410);
    });

    it('rejects unreadable and hostile files with plain-language messages', async () => {
      const legacy = await upload(
        owner,
        new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]),
        xlsxType,
        'old.xls',
      );
      expect(legacy.statusCode).toBe(422);
      expect(legacy.json<{ message: string }>().message).toContain('Save As');
    });

    it('uploads a messy workbook, previews it and imports atomically', async () => {
      const response = await upload(owner, messyPayrollWorkbook(12));
      expect(response.statusCode, response.body).toBe(201);
      let draft = response.json<DraftResponse>();
      expect(draft.state.sheet).toBe(1);
      expect(draft.preview.blockers.map((b) => b.code)).toEqual([
        'first-payroll-month',
      ]);

      const stale = await call(
        owner,
        'PATCH',
        `/employee-imports/${draft.draftId}`,
        { expectedRevision: draft.revision + 5 },
      );
      expect(stale.statusCode).toBe(409);

      draft = await patch(owner, draft, {
        firstPayrollMonth: '2025-01',
        opening: {
          enabled: true,
          blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
        },
        fixes: [{ row: 4, field: 'positionTitle', value: 'Deputy Head' }],
      });
      expect(draft.preview.counts).toMatchObject({
        create: 12,
        skip: 1,
        needsFixing: 0,
      });
      expect(draft.preview.blockers).toEqual([]);

      const wrongDigest = await call(
        owner,
        'POST',
        `/employee-imports/${draft.draftId}/commit`,
        {
          expectedRevision: draft.revision,
          previewDigest: 'f'.repeat(64),
          confirmed: true,
        },
      );
      expect(wrongDigest.statusCode).toBe(409);

      const committed = await commit(owner, draft);
      expect(committed.statusCode, committed.body).toBe(201);
      firstBatch = committed.json<{
        batchId: string;
        version: number;
        created: number;
      }>();
      expect(committed.json()).toMatchObject({
        created: 12,
        updated: 0,
        skipped: 1,
      });

      const stored = await pool.query<{
        number: string;
        title: string;
        starts: string;
        salary: string;
        details: Record<string, string>;
      }>(
        `SELECT e.employee_number AS number, m.position_title AS title, s.starts_on::text AS starts,
         s.amount_minor_units::text AS salary, d.details
       FROM app.employees e
       JOIN app.employments m ON m.company_id = e.company_id AND m.employee_id = e.id
       JOIN app.salaries s ON s.company_id = e.company_id AND s.employment_id = m.id
       JOIN app.employee_payroll_details d ON d.company_id = e.company_id AND d.employee_id = e.id
       WHERE e.company_id = $1 ORDER BY e.employee_number`,
        [owner.companyId],
      );
      expect(stored.rows).toHaveLength(12);
      expect(stored.rows[0]).toMatchObject({
        number: 'EMP-001',
        title: 'Deputy Head',
        starts: '2025-01-01',
        salary: '400000',
      });
      expect(openDetails(testKeyring, stored.rows[0]!.details)).toMatchObject({
        openingAsOf: '2024-12-31',
        openingTaxableIncome: '0.00',
        nrc: '100000/10/1',
      });
      expect(
        openDetails(testKeyring, stored.rows[1]!.details)['accountNumber'],
      ).toBe('0001234568');

      const audit = await pool.query<{ type: string; count: string }>(
        `SELECT event_type AS type, count(*)::text AS count FROM app.audit_events
       WHERE company_id = $1 AND event_type LIKE 'workforce.employee-import%' GROUP BY event_type ORDER BY 1`,
        [owner.companyId],
      );
      expect(audit.rows).toEqual(
        expect.arrayContaining([
          { type: 'workforce.employee-import-committed', count: '1' },
          { type: 'workforce.employee-imported', count: '12' },
        ]),
      );
      const grids = await pool.query(
        'SELECT 1 FROM app.employee_import_drafts WHERE company_id = $1 AND workbook IS NOT NULL',
        [owner.companyId],
      );
      expect(grids.rowCount).toBe(0);

      const report = await call(
        owner,
        'GET',
        `/employee-import-batches/${firstBatch.batchId}/report`,
      );
      expect(report.statusCode).toBe(200);
      expect(report.headers['content-type']).toContain('text/csv');
      expect(report.body).toContain('"EMP-001"');
      expect(report.body).toContain('Split full name');
      expect(report.body).toContain('Totals row');
    });

    it('remembers column choices for the next file', async () => {
      const csvFile = strToU8(
        'Man No.,Names,Designation,Date Engaged,Basic Pay\r\nN-1,Jane Banda,Clerk,01/02/2020,"K 5,000"\r\n',
      );
      const draft = (
        await upload(owner, csvFile, 'text/csv', 'staff.csv')
      ).json<DraftResponse>();
      expect(draft.preview.columns.map((c) => c.suggestion?.reason)).toEqual([
        'saved',
        'saved',
        'saved',
        'saved',
        'saved',
      ]);
      expect(
        (await call(owner, 'POST', `/employee-imports/${draft.draftId}/cancel`))
          .statusCode,
      ).toBe(204);
    });

    let updateBatch: { batchId: string; version: number };

    it('matches existing employees, skips by default and updates only ticked fields', async () => {
      let draft = (
        await upload(owner, messyPayrollWorkbook(12))
      ).json<DraftResponse>();
      draft = await patch(owner, draft, { firstPayrollMonth: '2025-01' });
      expect(draft.preview.counts).toMatchObject({
        create: 0,
        update: 0,
        skip: 13,
      });
      expect(draft.preview.blockers.map((b) => b.code)).toEqual([
        'nothing-to-import',
      ]);

      const row = draft.preview.rows[1]!;
      await pool.query(
        `UPDATE app.employee_payroll_details d SET details = jsonb_set(d.details, '{accountNumber}', '"999"'), version = d.version + 1
       FROM app.employees e WHERE e.company_id = d.company_id AND e.id = d.employee_id AND e.company_id = $1 AND e.employee_number = 'EMP-002'`,
        [owner.companyId],
      );
      draft = await patch(owner, draft, {
        decisions: [
          { row: row.row, action: 'update', fields: ['accountNumber'] },
        ],
      });
      const updated = draft.preview.rows[1]!;
      expect(updated.status).toBe('update');
      expect(
        updated.match!.fields.filter((f) => f.selected).map((f) => f.field),
      ).toEqual(['accountNumber']);

      const committed = await commit(owner, draft);
      expect(committed.statusCode, committed.body).toBe(201);
      updateBatch = committed.json();
      const details = await pool.query<{ details: Record<string, string> }>(
        `SELECT d.details FROM app.employee_payroll_details d JOIN app.employees e ON e.company_id = d.company_id AND e.id = d.employee_id
       WHERE e.company_id = $1 AND e.employee_number = 'EMP-002'`,
        [owner.companyId],
      );
      expect(
        openDetails(testKeyring, details.rows[0]!.details)['accountNumber'],
      ).toBe('0001234568');
    });

    it('undoes an update, restoring the previous values', async () => {
      const undo = await call(
        owner,
        'POST',
        `/employee-import-batches/${updateBatch.batchId}/undo`,
        { expectedVersion: updateBatch.version },
      );
      expect(undo.statusCode, undo.body).toBe(200);
      const details = await pool.query<{ details: Record<string, string> }>(
        `SELECT d.details FROM app.employee_payroll_details d JOIN app.employees e ON e.company_id = d.company_id AND e.id = d.employee_id
       WHERE e.company_id = $1 AND e.employee_number = 'EMP-002'`,
        [owner.companyId],
      );
      expect(details.rows[0]!.details.accountNumber).toBe('999');
      const again = await call(
        owner,
        'POST',
        `/employee-import-batches/${updateBatch.batchId}/undo`,
        { expectedVersion: 2 },
      );
      expect(again.statusCode).toBe(409);
    });

    it('blocks undo when imported records changed or payroll includes them', async () => {
      const employee = (
        await pool.query<{ id: string; version: string }>(
          `SELECT id, version::text FROM app.employees WHERE company_id = $1 AND employee_number = 'EMP-003'`,
          [owner.companyId],
        )
      ).rows[0]!;
      await pool.query(
        'UPDATE app.employees SET version = version + 1 WHERE id = $1',
        [employee.id],
      );
      const changed = await call(
        owner,
        'POST',
        `/employee-import-batches/${firstBatch.batchId}/undo`,
        { expectedVersion: firstBatch.version },
      );
      expect(changed.statusCode).toBe(409);
      expect(changed.json<{ message: string }>().message).toContain('EMP-003');
      await pool.query(
        'UPDATE app.employees SET version = $2::bigint WHERE id = $1',
        [employee.id, employee.version],
      );

      const config = await call(
        owner,
        'POST',
        '/statutory-configurations',
        testStatutoryConfiguration('IMPORT-TEST-2025', '2025'),
      );
      expect(config.statusCode, config.body).toBe(201);
      const configurationId = config.json<{ id: string }>().id;
      expect(
        (
          await call(
            owner,
            'POST',
            `/statutory-configurations/${configurationId}/verify`,
            { expectedRowVersion: 1, evidenceAttestation: true },
          )
        ).statusCode,
      ).toBe(200);
      const period = await call(owner, 'POST', '/payroll-periods', {
        code: 'JAN-2025',
        startsOn: '2025-01-01',
        endsOn: '2025-01-31',
        paymentDate: '2025-01-31',
      });
      expect(period.statusCode, period.body).toBe(201);
      const run = await call(owner, 'POST', '/payroll-runs', {
        payrollPeriodId: period.json<{ id: string }>().id,
        statutoryConfigurationId: configurationId,
        employeeIds: [employee.id],
      });
      expect(run.statusCode, run.body).toBe(201);

      const history = (
        await call(owner, 'GET', '/employee-import-batches')
      ).json<{ batches: { id: string; undoAvailable: boolean }[] }>();
      expect(
        history.batches.find((b) => b.id === firstBatch.batchId)?.undoAvailable,
      ).toBe(false);
      const blocked = await call(
        owner,
        'POST',
        `/employee-import-batches/${firstBatch.batchId}/undo`,
        { expectedVersion: firstBatch.version },
      );
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json<{ message: string }>().message).toContain(
        'payroll already includes EMP-003',
      );
      const remaining = await pool.query(
        'SELECT 1 FROM app.employees WHERE company_id = $1',
        [owner.companyId],
      );
      expect(remaining.rowCount).toBe(12);
    });

    it('undoes a create batch and frees the numbers for a corrected import', async () => {
      // A second company with no payroll proves undo and re-import end to end.
      let draft = (
        await upload(other, messyPayrollWorkbook(4))
      ).json<DraftResponse>();
      draft = await patch(other, draft, { firstPayrollMonth: '2025-01' });
      const committed = await commit(other, draft);
      expect(committed.statusCode, committed.body).toBe(201);
      const batch = committed.json<{ batchId: string; version: number }>();
      const undo = await call(
        other,
        'POST',
        `/employee-import-batches/${batch.batchId}/undo`,
        { expectedVersion: batch.version },
      );
      expect(undo.statusCode, undo.body).toBe(200);
      expect(
        (
          await pool.query(
            'SELECT 1 FROM app.employees WHERE company_id = $1',
            [other.companyId],
          )
        ).rowCount,
      ).toBe(0);
      const reverted = await pool.query<{ type: string }>(
        `SELECT event_type AS type FROM app.audit_events WHERE company_id = $1 AND event_type = 'workforce.employee-import-reverted'`,
        [other.companyId],
      );
      expect(reverted.rowCount).toBe(1);

      let again = (
        await upload(other, messyPayrollWorkbook(4))
      ).json<DraftResponse>();
      again = await patch(other, again, { firstPayrollMonth: '2025-01' });
      expect(again.preview.counts.create).toBe(4);
      expect((await commit(other, again)).statusCode).toBe(201);
    });

    it('refuses to undo when an imported employee now has their own records (P36)', async () => {
      // The second company's last test left one committed create batch.
      const fourth = other;
      const latest = (await call(fourth, 'GET', '/employee-import-batches'))
        .json<{
          batches: {
            id: string;
            status: string;
            version: number;
            created: number;
          }[];
        }>()
        .batches.find((b) => b.status === 'committed')!;
      const batch = { batchId: latest.id, version: latest.version };
      const employee = (
        await pool.query<{ id: string; number: string }>(
          `SELECT id, employee_number AS number FROM app.employees
           WHERE company_id = $1 ORDER BY employee_number LIMIT 1`,
          [fourth.companyId],
        )
      ).rows[0]!;
      await pool.query(
        `INSERT INTO app.employee_contact_details (company_id, employee_id, phone)
         VALUES ($1, $2, '+260970000000')`,
        [fourth.companyId, employee.id],
      );

      const history = (
        await call(fourth, 'GET', '/employee-import-batches')
      ).json<{ batches: { id: string; undoAvailable: boolean }[] }>();
      expect(
        history.batches.find((b) => b.id === batch.batchId)?.undoAvailable,
      ).toBe(false);
      const blocked = await call(
        fourth,
        'POST',
        `/employee-import-batches/${batch.batchId}/undo`,
        { expectedVersion: batch.version },
      );
      expect(blocked.statusCode, blocked.body).toBe(409);
      const message = blocked.json<{ message: string }>().message;
      expect(message).toContain('now have a login');
      expect(message).toContain(employee.number);
      // Nothing was removed and the batch is still committed.
      expect(
        (
          await pool.query(
            'SELECT 1 FROM app.employees WHERE company_id = $1',
            [fourth.companyId],
          )
        ).rowCount,
      ).toBe(latest.created);
      expect(
        (
          await pool.query<{ status: string }>(
            'SELECT status FROM app.employee_import_batches WHERE id = $1',
            [batch.batchId],
          )
        ).rows[0]!.status,
      ).toBe('committed');
    });

    it('reads the same staff list from Excel, Word and PDF into the same fields', async () => {
      // ADR 0022: whatever the file type, the columns land on the same
      // system fields and the rows read the same.
      const third = await register(`${marker}-c`);
      const headings = [
        'S/No',
        'Man No',
        'Names in Full',
        'Designation',
        'Date Engaged',
        'Basic (K)',
        'NRC No',
        'TPIN',
        'Bank',
        'Bank A/C No',
      ];
      const people = [
        [
          '1',
          'KF-001',
          'Chanda Banda',
          'Farm hand',
          '1 Mar 2024',
          '4,500.00',
          '111111/11/1',
          '1000000001',
          'Fixture Bank',
          '10000001',
        ],
        [
          '2',
          'KF-002',
          'Mutale Zulu',
          'Clerk',
          '15 Jun 2023',
          '6,250.00',
          '222222/22/1',
          '1000000002',
          'Fixture Bank',
          '10000002',
        ],
        [
          '3',
          'KF-003',
          'Bwalya Tembo',
          'Driver',
          '2 Jan 2025',
          '5,000.00',
          '333333/33/1',
          '1000000003',
          'Fixture Bank',
          '10000003',
        ],
      ];
      const files: [string, string, string, Uint8Array][] = [
        [
          'xlsx',
          xlsxType,
          'Staff.xlsx',
          buildXlsx({
            sheets: [{ name: 'Staff', rows: [headings, ...people] }],
          }),
        ],
        [
          'docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Staff.docx',
          buildDocx({ tables: [[headings, ...people]] }),
        ],
        [
          'pdf',
          'application/pdf',
          'Staff.pdf',
          await buildPdf({
            headings,
            columnX: [30, 62, 105, 180, 235, 300, 345, 405, 460, 515],
            rows: people,
          }),
        ],
      ];
      const drafts: DraftResponse[] = [];
      for (const [, type, name, bytes] of files) {
        const response = await upload(third, bytes, type, name);
        expect(response.statusCode, `${name}: ${response.body}`).toBe(201);
        drafts.push(
          await patch(third, response.json<DraftResponse>(), {
            firstPayrollMonth: '2026-01',
          }),
        );
      }
      const fields = drafts.map((draft) =>
        draft.preview.columns.map((column) => column.field),
      );
      expect(fields[0]).toEqual([
        null,
        'employeeNumber',
        'fullName',
        'positionTitle',
        'startsOn',
        'salary',
        'nrc',
        'tpin',
        'bankName',
        'accountNumber',
      ]);
      expect(fields[1]).toEqual(fields[0]);
      expect(fields[2]).toEqual(fields[0]);
      const rows = drafts.map((draft) =>
        draft.preview.rows.map((row) => [row.status, row.values]),
      );
      expect(rows[0]).toHaveLength(3);
      expect(rows[1]).toEqual(rows[0]);
      expect(rows[2]).toEqual(rows[0]);

      // Commit the PDF's rows, undo them, then commit the Word document's.
      const fromPdf = await commit(third, drafts[2]!);
      expect(fromPdf.statusCode, fromPdf.body).toBe(201);
      expect(fromPdf.json()).toMatchObject({ created: 3 });
      const batch = fromPdf.json<{ batchId: string; version: number }>();
      const undo = await call(
        third,
        'POST',
        `/employee-import-batches/${batch.batchId}/undo`,
        { expectedVersion: batch.version },
      );
      expect(undo.statusCode, undo.body).toBe(200);
      // The Word draft is still open: refresh its preview and commit it.
      const fromWord = await commit(
        third,
        await patch(third, drafts[1]!, { firstPayrollMonth: '2026-01' }),
      );
      expect(fromWord.statusCode, fromWord.body).toBe(201);
      const stored = await pool.query<{
        number: string;
        given: string;
        family: string;
      }>(
        `SELECT employee_number AS number, given_name AS given, family_name AS family
         FROM app.employees WHERE company_id = $1 ORDER BY employee_number`,
        [third.companyId],
      );
      expect(stored.rows).toEqual([
        { number: 'KF-001', given: 'Chanda', family: 'Banda' },
        { number: 'KF-002', given: 'Mutale', family: 'Zulu' },
        { number: 'KF-003', given: 'Bwalya', family: 'Tembo' },
      ]);
    });

    it('keeps salaries, NRCs and account numbers out of logs', () => {
      const text = logs.join('\n');
      expect(text).toContain('Request failed');
      for (const secret of [
        '100000/10/1',
        '0001234568',
        '4000.00',
        'Chanda',
        'PHIRI',
      ])
        expect(text).not.toContain(secret);
    });
  },
);
