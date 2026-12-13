import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { skippedDatabaseUrl } from './helpers/skipped-database.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';
import { processEmailOutbox } from '../src/modules/notifications/outbox.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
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
const password = 'Correct horse battery staple 2026!';

interface Status {
  counts: Record<string, number>;
  items: {
    employeeNumber: string;
    hasLogin: boolean;
    emailStatus: string;
    resentCount: number;
  }[];
}

// ADR 0028. Fictional people.
describe.runIf(url && migrationUrl)(
  'payslip notices after finalization',
  () => {
    const environment = loadEnvironment({
      DATABASE_URL: url ?? skippedDatabaseUrl,
      NODE_ENV: 'test',
      WEB_ORIGIN: 'https://payroll.example.com',
    });
    const database = createPostgresDatabase(environment);
    const keyring = createDataKeyring(
      `test:${randomBytes(32).toString('base64')}`,
    );
    const sender = createMemoryEmailSender();
    let app: Awaited<ReturnType<typeof buildApp>>;
    let migrator: Pool;
    let companyId: string;
    let owner: { cookie: string; csrf: string };
    let runId: string;
    let ids: string[];
    const marker = `slip-${randomUUID().slice(0, 8)}`;
    const address = (number: string) =>
      `${marker}-${number.toLowerCase()}@example.com`;
    let counter = 0;
    const call: ApiCall = (method, path, payload) =>
      app.inject({
        method,
        url: `/api/companies/${companyId}${path}`,
        headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf },
        remoteAddress: `198.51.100.${(counter++ % 250) + 1}`,
        ...(payload ? { payload } : {}),
      });
    const status = async () =>
      (
        await call('GET', `/payroll-runs/${runId}/payslip-deliveries`)
      ).json<Status>();
    const of = (s: Status, number: string) =>
      s.items.find((i) => i.employeeNumber === number)!;
    /** Sends only this company's queued email. */
    const drain = async () => {
      await migrator.query(
        `UPDATE app.email_outbox SET next_attempt_at = statement_timestamp() + interval '1 day'
       WHERE status IN ('pending', 'sending') AND company_id IS DISTINCT FROM $1`,
        [companyId],
      );
      await processEmailOutbox({ database, sender, keyring, environment }, 50);
    };
    async function linkLogin(employeeId: string, number: string) {
      const invite = await call(
        'POST',
        `/employees/${employeeId}/invitations`,
        {
          email: address(number),
        },
      );
      expect(invite.statusCode, invite.body).toBe(201);
      const joined = await app.inject({
        method: 'POST',
        url: '/api/auth/join-company',
        remoteAddress: `198.51.100.${(counter++ % 250) + 1}`,
        payload: {
          token: invite.json<{ token: string }>().token,
          displayName: 'Fixture Member',
          password,
          employeeNumber: number,
        },
      });
      expect(joined.statusCode, joined.body).toBe(201);
    }

    beforeAll(async () => {
      app = await buildApp({
        environment,
        database,
        keyring,
        emailSender: sender,
      });
      migrator = new Pool({ connectionString: migrationUrl, max: 1 });
      const registered = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: 'Payslip Fixture Lodge',
          displayName: 'Fixture Owner',
          email: `${marker}@example.com`,
          password,
        }),
      });
      expect(registered.statusCode, registered.body).toBe(201);
      companyId = registered.json<{ companies: { id: string }[] }>()
        .companies[0]!.id;
      owner = {
        cookie: registered.cookies
          .map((c) => `${c.name}=${c.value}`)
          .join('; '),
        csrf: registered.json<{ csrfToken: string }>().csrfToken,
      };
      const { configurationId } = await preparePayrollCompany(call, '2026');
      ids = [];
      for (const [number, given] of [
        ['S-001', 'Mwila'],
        ['S-002', 'Chanda'],
      ] as const)
        ids.push(
          (
            await addPaidEmployee(call, {
              employeeNumber: number,
              givenName: given,
              familyName: 'Fixture',
              salary: '9000.00',
              startsOn: '2026-01-01',
            })
          ).employeeId,
        );
      await linkLogin(ids[0]!, 'S-001');
      runId = (
        await runPayroll(call, {
          configurationId,
          code: 'SLIP-JAN',
          startsOn: '2026-01-01',
          endsOn: '2026-01-31',
          employeeIds: ids,
        })
      ).runId;
    }, 300_000);

    afterAll(async () => {
      await migrator?.end();
      await app?.close();
    });

    it('tells people with a login, in the app and by email, without any pay figures', async () => {
      const before = await status();
      expect(of(before, 'S-001')).toMatchObject({
        hasLogin: true,
        emailStatus: 'pending',
      });
      expect(of(before, 'S-002')).toMatchObject({
        hasLogin: false,
        emailStatus: 'no-login',
      });
      const notice = await migrator.query<{ params: Record<string, string> }>(
        `SELECT n.params FROM app.notifications n
       JOIN app.company_memberships m ON m.company_id = n.company_id AND m.id = n.recipient_membership_id
       WHERE n.company_id = $1 AND n.kind = 'payslip.ready' AND m.employee_id = $2`,
        [companyId, ids[0]],
      );
      expect(notice.rows).toEqual([
        { params: { runId, periodStartsOn: '2026-01-01' } },
      ]);
      await drain();
      expect(of(await status(), 'S-001').emailStatus).toBe('sent');
      const mail = sender.sent.filter(
        (m) => m.to === address('S-001') && m.subject.includes('payslip'),
      );
      expect(mail).toHaveLength(1);
      expect(mail[0]!.subject).toBe(
        'Your payslip from Payslip Fixture Lodge is ready on ZamPayroll',
      );
      expect(mail[0]!.text).toContain('January 2026');
      expect(mail[0]!.text).not.toMatch(/\d[\d,]*\.\d{2}/);
      expect(mail[0]!.text).toContain('https://payroll.example.com/');
    });

    it('never queues the same run twice', async () => {
      const client = await migrator.connect();
      try {
        const rows = await client.query(
          `SELECT count(*)::int AS n FROM app.payslip_deliveries WHERE payroll_run_id = $1`,
          [runId],
        );
        expect(rows.rows[0]!.n).toBe(2);
      } finally {
        client.release();
      }
    });

    it('resends failed email and reaches people who got a login later', async () => {
      await migrator.query(
        `UPDATE app.email_outbox o SET status = 'failed', sent_at = NULL, attempts = 5,
         last_error_code = 'mailbox_unavailable'
       FROM app.payslip_deliveries d
       WHERE d.payroll_run_id = $1 AND o.id = d.outbox_id`,
        [runId],
      );
      expect(of(await status(), 'S-001')).toMatchObject({
        emailStatus: 'failed',
      });
      await linkLogin(ids[1]!, 'S-002');
      const resent = await call(
        'POST',
        `/payroll-runs/${runId}/payslip-deliveries/resend`,
      );
      expect(resent.statusCode, resent.body).toBe(200);
      expect(resent.json<{ queued: number }>().queued).toBe(2);
      await drain();
      const after = await status();
      expect(of(after, 'S-001')).toMatchObject({
        emailStatus: 'sent',
        resentCount: 1,
      });
      expect(of(after, 'S-002')).toMatchObject({
        hasLogin: true,
        emailStatus: 'sent',
      });
      // Nothing left to resend.
      expect(
        (
          await call('POST', `/payroll-runs/${runId}/payslip-deliveries/resend`)
        ).json<{
          queued: number;
        }>().queued,
      ).toBe(0);
    });

    it('lets payroll viewers read the status but only finalizers resend', async () => {
      await reassignRole(migrator, companyId, 'owner', 'accountant');
      try {
        expect(
          (await call('GET', `/payroll-runs/${runId}/payslip-deliveries`))
            .statusCode,
        ).toBe(200);
        expect(
          (
            await call(
              'POST',
              `/payroll-runs/${runId}/payslip-deliveries/resend`,
            )
          ).statusCode,
        ).toBe(403);
      } finally {
        await reassignRole(migrator, companyId, 'accountant', 'owner');
      }
    });
  },
);
