/*
 * Runs the shared fictional fixtures through the real upload, review,
 * commit and undo routes: every messy shape must end as a listed automatic
 * change or a clear row problem, and a 300-employee file must import in one
 * go. Timings are written to IMPORT_TIMINGS_FILE when set, so they can be
 * recorded in docs/archive/workstreams/a.md.
 *
 * The 2,000-employee run (seven files in a row) is slow, so it only runs
 * with IMPORT_SCALE_2000=1.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { strToU8 } from 'fflate';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { openDetails } from '../src/shared/security/sensitive-fields.js';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { importLimits } from '../src/modules/workforce/import/limits.js';
import {
  edgeCaseWorkbook,
  edgeCases,
  edgeRowNumber,
  existingEmployeeNumber,
  scaleRows,
  scaleWorkbook,
} from './fixtures/import/payroll-workbooks.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const testKeyring = createDataKeyring(
  `test:${Buffer.alloc(32, 7).toString('base64')}`,
);
const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const run2000 = process.env.IMPORT_SCALE_2000 === '1';
const xlsxType =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

interface Session {
  companyId: string;
  cookie: string;
  csrf: string;
}

interface PreviewRow {
  row: number;
  status: string;
  skipReason?: string;
  values: Record<string, string>;
  issues: { field?: string; severity: string; message: string }[];
  changes: { field?: string; rule: string; from: string; to: string }[];
  edited: string[];
  match?: { employeeNumber: string; matchedBy: string[] };
}

interface DraftResponse {
  draftId: string;
  revision: number;
  state: { headerRow: number; mapping: (string | null)[] };
  preview: {
    blockers: { code: string; message: string }[];
    counts: {
      rows: number;
      create: number;
      update: number;
      skip: number;
      needsFixing: number;
    };
    rows: PreviewRow[];
  };
  previewDigest: string;
}

const timings: Record<string, number> = {};
const time = async <T>(label: string, work: () => Promise<T>) => {
  const started = performance.now();
  const result = await work();
  timings[label] = Math.round(performance.now() - started);
  return result;
};

describe.runIf(url && migrationUrl)(
  'employee import fixtures through the HTTP workflow',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let database: ReturnType<typeof createPostgresDatabase>;
    let pool: Pool;
    const companyIds: string[] = [];
    const userIds: string[] = [];
    const marker = `fixtures-${randomUUID().slice(0, 8)}`;
    let uploads = 0;

    async function register(code: string): Promise<Session> {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: `10.9.0.${companyIds.length + 1}`,
        payload: await withWorkspaceInvitation({
          companyCode: code,
          companyName: `Fixture test ${code}`,
          displayName: 'Owner',
          email: `${code}@example.com`,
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
      return {
        companyId: session.companies[0]!.id,
        csrf: session.csrfToken,
        cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      };
    }

    const call = (
      session: Session,
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      payload?: unknown,
    ) =>
      app.inject({
        method,
        url: `/api/companies/${session.companyId}${path}`,
        headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });

    // Uploads are rate limited per address; spread them so the suite can run many.
    const upload = (
      session: Session,
      bytes: Uint8Array,
      type = xlsxType,
      name = 'Fictional payroll.xlsx',
    ) =>
      app.inject({
        method: 'POST',
        url: `/api/companies/${session.companyId}/employee-imports`,
        remoteAddress: `10.8.${Math.floor(uploads / 200)}.${(uploads++ % 200) + 1}`,
        headers: {
          cookie: session.cookie,
          'content-type': type,
          'x-import-file-name': encodeURIComponent(name),
          'x-csrf-token': session.csrf,
        },
        payload: Buffer.from(bytes),
      });

    const uploadDraft = async (session: Session, bytes: Uint8Array) => {
      const response = await upload(session, bytes);
      expect(response.statusCode, response.body).toBe(201);
      return response.json<DraftResponse>();
    };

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

    const commit = async (session: Session, draft: DraftResponse) => {
      const response = await call(
        session,
        'POST',
        `/employee-imports/${draft.draftId}/commit`,
        {
          expectedRevision: draft.revision,
          previewDigest: draft.previewDigest,
          confirmed: true,
        },
      );
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{
        batchId: string;
        version: number;
        created: number;
        updated: number;
        skipped: number;
      }>();
    };

    const undo = async (
      session: Session,
      batch: { batchId: string; version: number },
    ) => {
      const response = await call(
        session,
        'POST',
        `/employee-import-batches/${batch.batchId}/undo`,
        { expectedVersion: batch.version },
      );
      expect(response.statusCode, response.body).toBe(200);
    };

    const employeeCount = async (session: Session) =>
      Number(
        (
          await pool.query<{ n: string }>(
            'SELECT count(*)::text AS n FROM app.employees WHERE company_id = $1',
            [session.companyId],
          )
        ).rows[0]!.n,
      );

    beforeAll(async () => {
      const environment = loadEnvironment({
        DATABASE_URL: url,
        NODE_ENV: 'test',
        // One connection, so a setting that leaked from the undo would be seen.
        DATABASE_POOL_MAX: '1',
      });
      database = createPostgresDatabase(environment);
      app = await buildApp({ environment, database, keyring: testKeyring });
      pool = new Pool({ connectionString: migrationUrl });
    });

    afterAll(async () => {
      // Vitest hides console output of passing files, so timings can go to a file.
      if (Object.keys(timings).length && process.env.IMPORT_TIMINGS_FILE)
        writeFileSync(
          process.env.IMPORT_TIMINGS_FILE,
          `${JSON.stringify(timings, null, 2)}\n`,
        );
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
          'employee_payroll_details',
          'company_payroll_settings',
          'salaries',
          'employments',
          'employees',
          'audit_events',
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

    it('turns every messy shape into a listed change or a clear row problem', async () => {
      const owner = await register(`${marker}-edge`);
      // One existing employee, so the sheet has a duplicate against the database.
      let seed = await uploadDraft(owner, scaleWorkbook(1, 899));
      seed = await patch(owner, seed, { firstPayrollMonth: '2026-03' });
      expect(seed.preview.rows[0]!.values.employeeNumber).toBe(
        existingEmployeeNumber,
      );
      await commit(owner, seed);

      let draft = await uploadDraft(owner, edgeCaseWorkbook());
      // Title row and blank row skipped; mixed-case synonyms mapped; unknown columns left out.
      expect(draft.state.headerRow).toBe(2);
      expect(draft.state.mapping).toEqual([
        'employeeNumber',
        'fullName',
        'nrc',
        'tpin',
        'positionTitle',
        'startsOn',
        'salary',
        null,
        null,
      ]);
      draft = await patch(owner, draft, { firstPayrollMonth: '2026-03' });
      expect(draft.preview.blockers).toEqual([]);

      const rows = new Map(draft.preview.rows.map((r) => [r.row, r]));
      const cases = edgeCases.filter((edge) => edge.cells !== null);
      // Blank rows are left out; every other row is accounted for.
      expect(draft.preview.rows.map((r) => r.row)).toEqual(
        cases.map((edge) => edgeRowNumber(edge.key)),
      );
      for (const edge of cases) {
        const row = rows.get(edgeRowNumber(edge.key))!;
        const label = `${edge.key}: ${JSON.stringify(row)}`;
        expect(row.status, label).toBe(edge.expect!.status);
        const errors = row.issues.filter((i) => i.severity === 'error');
        const warnings = row.issues.filter((i) => i.severity === 'warning');
        if (edge.expect!.status === 'needs-fixing') {
          const field = edge.expect!.field;
          expect(
            errors.some((i) => !field || i.field === field),
            label,
          ).toBe(true);
          // A rejected amount or date is never carried forward as a value.
          if (field === 'salary' || field === 'startsOn')
            expect(row.values[field], label).toBeUndefined();
        } else expect(errors, label).toEqual([]);
        if (edge.expect!.status === 'skip')
          expect(row.skipReason, label).toBe(edge.expect!.reason);
        if (edge.issue)
          expect(errors.map((i) => i.message).join(' '), label).toContain(
            edge.issue,
          );
        if (edge.warning)
          expect(warnings.map((i) => i.message).join(' '), label).toContain(
            edge.warning,
          );
        for (const [field, value] of Object.entries(edge.values ?? {}))
          expect(row.values[field], `${label} ${field}`).toBe(value);
        for (const rule of edge.rules ?? [])
          expect(
            row.changes.map((c) => c.rule),
            `${label} ${rule}`,
          ).toContain(rule);
      }

      // Any salary that was not already a plain number carries a listed change.
      for (const edge of cases) {
        const row = rows.get(edgeRowNumber(edge.key))!;
        const raw = edge.cells![6];
        if (
          row.values.salary !== undefined &&
          typeof raw === 'string' &&
          !/^\d+(?:\.\d{1,2})?$/.test(raw)
        )
          expect(
            row.changes.some(
              (c) => c.field === 'salary' && c.rule === 'money-format',
            ),
            edge.key,
          ).toBe(true);
      }

      const existing = rows.get(edgeRowNumber('existing-employee'))!;
      expect(existing.match).toMatchObject({
        employeeNumber: existingEmployeeNumber,
        matchedBy: ['employeeNumber'],
      });

      // Fix the broken rows inline, skip the duplicates, then import.
      const fix = (key: string, field: string, value: string) => ({
        row: edgeRowNumber(key),
        field,
        value,
      });
      draft = await patch(owner, draft, {
        fixes: [
          fix('zero-salary', 'salary', '3500'),
          fix('negative-salary', 'salary', '5000'),
          fix('bracket-salary', 'salary', '5000.00'),
          fix('over-precise-salary', 'salary', '4500.50'),
          fix('comma-decimal-salary', 'salary', '1250'),
          fix('missing-salary', 'salary', 'K 4,000'),
          fix('impossible-date', 'startsOn', '28/02/2026'),
          fix('unreadable-date', 'startsOn', '2026-01-05'),
          fix('short-tpin', 'tpin', '9990000038'),
        ],
        skips: [
          edgeRowNumber('duplicate-second'),
          edgeRowNumber('duplicate-nrc'),
        ],
      });
      expect(draft.preview.counts.needsFixing).toBe(0);
      const fixed = new Map(draft.preview.rows.map((r) => [r.row, r]));
      expect(fixed.get(edgeRowNumber('missing-salary'))!.values.salary).toBe(
        '4000.00',
      );
      expect(fixed.get(edgeRowNumber('zero-salary'))!.edited).toEqual([
        'salary',
      ]);
      const expectedCreates = cases.filter(
        (edge) =>
          edge.expect!.status !== 'skip' &&
          edge.key !== 'duplicate-second' &&
          edge.key !== 'duplicate-nrc',
      ).length;
      expect(draft.preview.counts.create).toBe(expectedCreates);

      const batch = await commit(owner, draft);
      expect(batch.created).toBe(expectedCreates);

      // Mid-month starters keep their real start date.
      const stored = await pool.query<{
        number: string;
        employment: string;
        salary: string;
        amount: string;
        details: Record<string, unknown> | null;
      }>(
        `SELECT e.employee_number AS number, m.starts_on::text AS employment,
           s.starts_on::text AS salary, s.amount_minor_units::text AS amount,
           d.details
         FROM app.employees e
         JOIN app.employments m ON m.company_id = e.company_id AND m.employee_id = e.id
         JOIN app.salaries s ON s.company_id = e.company_id AND s.employment_id = m.id
         LEFT JOIN app.employee_payroll_details d ON d.company_id = e.company_id AND d.employee_id = e.id
         WHERE e.company_id = $1 ORDER BY e.employee_number`,
        [owner.companyId],
      );
      // ADR 0029: NRC and TPIN are sealed; open them to compare.
      const byNumber = new Map(
        stored.rows.map(({ details, ...r }) => {
          const opened = details ? openDetails(testKeyring, details) : {};
          return [
            r.number,
            {
              ...r,
              nrc: (opened['nrc'] as string | undefined) || null,
              tpin: (opened['tpin'] as string | undefined) || null,
            },
          ];
        }),
      );
      expect(byNumber.get('FX-0009')).toMatchObject({
        employment: '2026-03-15',
        salary: '2026-03-15',
        amount: '600000',
      });
      expect(byNumber.get('FX-0010')).toMatchObject({
        employment: '2026-03-20',
        salary: '2026-03-20',
      });
      // Earlier starters keep their real start; the salary starts with the first payroll.
      expect(byNumber.get('FX-0002')).toMatchObject({
        employment: '2021-02-01',
        salary: '2026-03-01',
        amount: '1250000',
      });
      expect(byNumber.get('FX-0012')!.nrc).toBe('999012/11/1');
      expect(byNumber.get('FX-0011')!.tpin ?? '').toBe('');
      expect(byNumber.get('FX-0036')!.employment).toBe('2026-02-28');
      expect(byNumber.has('FX-0022')).toBe(false);

      await undo(owner, batch);
      expect(await employeeCount(owner)).toBe(1);
    });

    it('imports 300 employees in one file, then undoes it', async () => {
      const owner = await register(`${marker}-300`);
      const bytes = scaleWorkbook(300);
      let draft = await time('300 upload', () => uploadDraft(owner, bytes));
      draft = await time('300 review', () =>
        patch(owner, draft, { firstPayrollMonth: '2026-03' }),
      );
      expect(draft.preview.blockers).toEqual([]);
      expect(draft.preview.counts).toMatchObject({
        rows: 300,
        create: 300,
        needsFixing: 0,
      });
      const batch = await time('300 commit', () => commit(owner, draft));
      expect(batch.created).toBe(300);
      expect(await employeeCount(owner)).toBe(300);

      // Re-uploading the same file finds every row as an existing employee.
      let again = await uploadDraft(owner, bytes);
      again = await time('300 review against 300 existing', () =>
        patch(owner, again, { firstPayrollMonth: '2026-03' }),
      );
      expect(again.preview.counts).toMatchObject({ skip: 300, create: 0 });
      expect(
        (await call(owner, 'POST', `/employee-imports/${again.draftId}/cancel`))
          .statusCode,
      ).toBe(204);

      const session = () =>
        database.withSystemTransaction(
          async (tx) =>
            (
              await tx.query<{ pid: number; timeout: string }>(
                "SELECT pg_backend_pid() AS pid, current_setting('statement_timeout') AS timeout",
              )
            ).rows[0]!,
        );
      const before = await session();
      await time('300 undo', () => undo(owner, batch));
      expect(await employeeCount(owner)).toBe(0);
      // The undo's longer statement timeout ended with its transaction.
      const after = await session();
      expect(after.pid).toBe(before.pid);
      expect(after.timeout).toBe(before.timeout);
      expect(after.timeout).not.toBe(
        `${importLimits.undoStatementTimeoutMs / 1000}s`,
      );
    });

    it('refuses 2,000 employees in one file with a clear message', async () => {
      const owner = await register(`${marker}-2000`);
      const xlsx = await time('2000 upload (refused)', () =>
        uploadDraft(owner, scaleWorkbook(2000)),
      );
      const blocker = xlsx.preview.blockers.find(
        (b) => b.code === 'sheet-too-long',
      );
      expect(blocker?.message).toContain(
        `at most ${importLimits.employeesPerImport} employees`,
      );
      expect(blocker?.message).toContain('Split the sheet');

      const csvText = scaleRows(2000)
        .map((cells) =>
          cells
            .map((c) =>
              typeof c === 'string'
                ? `"${c.replace(/"/g, '""')}"`
                : typeof c === 'object' && c && 'money' in c
                  ? String(c.money)
                  : typeof c === 'object' && c && 'date' in c
                    ? String(c.date)
                    : '',
            )
            .join(','),
        )
        .join('\r\n');
      const csv = await upload(
        owner,
        strToU8(csvText),
        'text/csv',
        'employees.csv',
      );
      expect(csv.statusCode).toBe(400);
      expect(csv.json<{ message: string }>().message).toContain(
        `more than ${importLimits.storedRowsPerSheet} rows`,
      );
      expect(csv.json<{ message: string }>().message).toContain(
        `at most ${importLimits.employeesPerImport} employees`,
      );
    });

    it.runIf(run2000)(
      'imports 2,000 employees as seven files in a row',
      async () => {
        const owner = await register(`${marker}-2000-split`);
        const size = importLimits.employeesPerImport;
        const started = performance.now();
        for (let offset = 0, part = 1; offset < 2000; offset += size, part++) {
          const count = Math.min(size, 2000 - offset);
          let draft = await time(`2000 part ${part} upload`, () =>
            uploadDraft(owner, scaleWorkbook(count, offset)),
          );
          draft = await time(`2000 part ${part} review`, () =>
            patch(owner, draft, { firstPayrollMonth: '2026-03' }),
          );
          expect(draft.preview.counts.create).toBe(count);
          await time(`2000 part ${part} commit`, () => commit(owner, draft));
        }
        timings['2000 total'] = Math.round(performance.now() - started);
        expect(await employeeCount(owner)).toBe(2000);
      },
      600_000,
    );
  },
);
