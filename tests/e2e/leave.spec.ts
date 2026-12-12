import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

import { cleanUpCompany } from './helpers/cleanup.js';
import { enrolTwoStepInPage } from './helpers/two-step.js';
import { registerWorkspace } from './helpers/register.js';

const noHorizontalScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

/**
 * ADR 0026: an employee asks for leave on their phone, the Owner approves it
 * from People → Leave, and the employee's balance goes down. Fictional data.
 */
test('an employee asks for leave on their phone and it is approved', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up synthetic test data.',
  );
  test.setTimeout(180_000);
  const marker = `leave-e2e-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let companyId = '';
  const userIds: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  const phoneContext = await browser.newContext({
    viewport: { width: 360, height: 780 },
  });
  try {
    await page.goto('/');
    const registration = await registerWorkspace(page.request, {
      companyCode: marker,
      companyName: 'Leave Fixture College',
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
    await page.reload();
    await enrolTwoStepInPage(page);
    const api = async (path: string, data: unknown) => {
      const response = await page.request.post(
        `/api/companies/${companyId}${path}`,
        { headers: { 'x-csrf-token': session.csrfToken }, data },
      );
      expect(response.status(), `${path}: ${await response.text()}`).toBe(201);
      return (await response.json()) as Record<string, unknown>;
    };
    await api('/leave-types', {
      code: 'ANNUAL',
      name: 'Annual leave',
      paid: true,
      entitlementDays: '24',
      accrual: 'yearly',
    });
    const employee = (await api('/employees', {
      employeeNumber: 'LV-001',
      givenName: 'Chanda',
      familyName: 'Banda',
      employment: { positionTitle: 'Teacher', startsOn: '2026-01-01' },
    })) as { id: string };
    const invitation = await api(`/employees/${employee.id}/invitations`, {
      email: `${marker}-lv-001@example.com`,
    });
    const joined = await phoneContext.request.post('/api/auth/join-company', {
      data: {
        token: invitation['token'],
        displayName: 'Fixture Employee',
        password,
        employeeNumber: 'LV-001',
      },
    });
    expect(joined.status(), await joined.text()).toBe(201);
    userIds.push(
      (
        (await (
          await phoneContext.request.get('/api/auth/session')
        ).json()) as {
          user: { id: string };
        }
      ).user.id,
    );

    // Chanda asks for a week of leave from My Work.
    const phone = await phoneContext.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.route('https://images.unsplash.com/**', (route) =>
      route.abort(),
    );
    await phone.goto('/');
    await phone
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('button', { name: 'Leave' })
      .click();
    const leave = phone.getByRole('main');
    await expect(leave.getByText('24 days').first()).toBeVisible();
    await leave.getByLabel('First day').fill('2026-03-02');
    await leave.getByLabel('Last day').fill('2026-03-06');
    await leave
      .getByLabel('Note for your approver (optional)')
      .fill('Family visit');
    const ask = leave.getByRole('button', { name: 'Ask for leave' });
    expect((await ask.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await ask.click();
    await expect(leave.getByText('Sent for approval: 5 days.')).toBeVisible();
    await expect(leave.getByText('Waiting for approval')).toBeVisible();
    expect(await noHorizontalScroll(phone)).toBe(true);
    await phone.screenshot({
      path: testInfo.outputPath('my-leave-360.png'),
      fullPage: true,
    });

    // The Owner approves it from People → Leave.
    await page.goto('/#Leave');
    await expect(page.getByText('Chanda Banda', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(
      page.getByText('No leave is waiting for a decision.'),
    ).toBeVisible();

    // Chanda sees it approved and the balance down by five days.
    await phone.reload();
    const after = phone.getByRole('main');
    await expect(after.getByText('Approved')).toBeVisible();
    await expect(after.getByText('19 days')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await phoneContext.close();
    if (companyId) await cleanUpCompany(companyId, userIds);
  }
});
