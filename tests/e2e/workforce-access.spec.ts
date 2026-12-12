import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { cleanUpCompany } from './helpers/cleanup.js';
import { enrolTwoStepInPage } from './helpers/two-step.js';
import { registerWorkspace } from './helpers/register.js';

// The dev API writes email to the repository's git-ignored .mail-outbox
// (MAIL_OUTBOX_DIR in .env); override with E2E_MAIL_OUTBOX_DIR.
const outbox =
  process.env['E2E_MAIL_OUTBOX_DIR'] ?? join(process.cwd(), '.mail-outbox');

const noHorizontalScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

/** Waits for the outbox poller to write an email to this address. */
async function linkFromEmail(
  address: string,
  pattern: RegExp,
  after: number,
): Promise<string> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const names = await readdir(outbox).catch(() => [] as string[]);
    for (const name of names.filter((file) => file.endsWith('.eml'))) {
      const path = join(outbox, name);
      if ((await stat(path)).mtimeMs < after) continue;
      const message = await readFile(path, 'utf8');
      // Quoted-printable soft line breaks: "=\n".
      const text = message.replace(/=\r?\n/g, '').replace(/=3D/g, '=');
      const match = pattern.exec(text);
      if (text.includes(`To: ${address}`) && match) return match[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`No email for ${address} arrived within 60 seconds`);
}

test('owner enrols two-step, invites an employee who sees only My Work, and a forgotten password is reset', async ({
  page,
  browser,
}) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up synthetic test data.',
  );
  const marker = `access-e2e-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  const employeeEmail = `${marker}-employee@example.com`;
  let companyId = '';
  const userIds: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  await page.setViewportSize({ width: 360, height: 780 });
  const employeeContext = await browser.newContext({
    viewport: { width: 360, height: 780 },
  });
  try {
    await page.goto('/');
    const registration = await registerWorkspace(page.request, {
      companyCode: marker,
      companyName: 'Access Fixture School',
      displayName: 'Fixture Owner',
      email: `${marker}@example.com`,
      password,
    });
    expect(registration.status(), await registration.text()).toBe(201);
    const session = (await registration.json()) as {
      companies: { id: string }[];
      user: { id: string };
      csrfToken: string;
    };
    companyId = session.companies[0]!.id;
    userIds.push(session.user.id);

    // An Owner can't reach company data until two-step is set up.
    const blocked = await page.request.get(
      `/api/companies/${companyId}/employees`,
    );
    expect(blocked.status()).toBe(403);
    await page.reload();
    await enrolTwoStepInPage(page);
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);

    const employee = await page.request.post(
      `/api/companies/${companyId}/employees`,
      {
        headers: { 'x-csrf-token': session.csrfToken },
        data: {
          employeeNumber: 'ACC-001',
          givenName: 'Thandiwe',
          familyName: 'Fixture',
          employment: { positionTitle: 'Teacher', startsOn: '2026-01-01' },
        },
      },
    );
    expect(employee.status(), await employee.text()).toBe(201);

    await page.goto('/#People');
    await page.getByRole('button', { name: /Thandiwe Fixture/ }).click();
    await page.getByRole('button', { name: 'Invite to ZamPayroll' }).click();
    await page.getByLabel('Thandiwe’s email').fill(employeeEmail);
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    const link = await page.getByLabel('Invitation link').inputValue();
    expect(link).toMatch(/#invite=[A-Za-z0-9_-]{43}$/);

    // The employee accepts on their own phone.
    const employeePage = await employeeContext.newPage();
    employeePage.on('pageerror', (error) => errors.push(error.message));
    await employeePage.route('https://images.unsplash.com/**', (route) =>
      route.abort(),
    );
    await employeePage.goto(link);
    await employeePage.getByLabel('Your name').fill('Thandiwe Fixture');
    await employeePage.getByLabel('Your employee number').fill('ACC-001');
    await employeePage.getByLabel('Password', { exact: true }).fill(password);
    await employeePage
      .getByRole('button', { name: 'Accept invitation & sign in' })
      .click();
    await expect(
      employeePage.getByRole('heading', { name: 'Hello, Thandiwe Fixture' }),
    ).toBeVisible();
    const employeeSession = (await (
      await employeePage.request.get('/api/auth/session')
    ).json()) as { user: { id: string } };
    userIds.push(employeeSession.user.id);
    const nav = employeePage.getByRole('navigation', {
      name: 'Main navigation',
    });
    await expect(nav.getByRole('button')).toHaveText(['My Work']);
    expect(await noHorizontalScroll(employeePage)).toBe(true);

    // Company pages and data stay closed, however they are asked for.
    await employeePage.goto('/#People');
    await expect(
      employeePage.getByRole('heading', { name: 'Hello, Thandiwe Fixture' }),
    ).toBeVisible();
    for (const path of ['/employees', '/payroll-runs', '/team', '/setup'])
      expect(
        (
          await employeePage.request.get(`/api/companies/${companyId}${path}`)
        ).status(),
        path,
      ).toBe(403);

    // Forgotten password, reset from the emailed link.
    const before = Date.now();
    await employeePage
      .getByRole('button', { name: 'Account and settings' })
      .click();
    await employeePage
      .getByRole('button', { name: 'Sign out', exact: true })
      .click();
    await employeePage
      .getByRole('button', { name: 'Forgot password?' })
      .click();
    await employeePage.getByLabel('Email address').fill(employeeEmail);
    await employeePage.getByRole('button', { name: 'Send reset link' }).click();
    await expect(
      employeePage.getByText(/If that email belongs to an account/),
    ).toBeVisible();
    const resetLink = await linkFromEmail(
      employeeEmail,
      /https?:\/\/[^\s"<>]+#reset=[A-Za-z0-9_-]{43}/,
      before,
    );
    await employeePage.goto(resetLink);
    const newPassword = 'A brand new fixture passphrase 2026';
    await employeePage
      .getByLabel('New password', { exact: true })
      .fill(newPassword);
    await employeePage.getByLabel('Confirm new password').fill(newPassword);
    await employeePage
      .getByRole('button', { name: 'Save new password' })
      .click();
    await expect(
      employeePage.getByText(/Your password is changed/),
    ).toBeVisible();
    await employeePage.getByRole('button', { name: 'Go to sign in' }).click();
    await employeePage.getByLabel('Email address').fill(employeeEmail);
    await employeePage
      .getByLabel('Password', { exact: true })
      .fill(newPassword);
    await employeePage
      .getByRole('button', { name: 'Sign in', exact: true })
      .click();
    await expect(
      employeePage.getByRole('heading', { name: 'Hello, Thandiwe Fixture' }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await employeeContext.close();
    if (companyId) await cleanUpCompany(companyId, userIds);
  }
});
