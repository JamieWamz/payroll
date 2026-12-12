import { randomUUID } from 'node:crypto';
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '@playwright/test';

import { cleanUpCompany } from './helpers/cleanup.js';
import { enrolTwoStepInPage } from './helpers/two-step.js';
import { registerWorkspace } from './helpers/register.js';

const noHorizontalScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

/**
 * Phase 2, slice 1 (ADR 0020): an employee suggests a new bank account on
 * their phone, HR approves it, and the employee sees the change. A second
 * employee sees none of it. Fictional data only.
 */
test('an employee suggests a bank change on their phone and HR approves it', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up synthetic test data.',
  );
  test.setTimeout(180_000);
  const marker = `profile-e2e-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let companyId = '';
  const userIds: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  const phones = [
    await browser.newContext({ viewport: { width: 360, height: 780 } }),
    await browser.newContext({ viewport: { width: 360, height: 780 } }),
  ];
  try {
    await page.goto('/');
    const registration = await registerWorkspace(page.request, {
      companyCode: marker,
      companyName: 'Chisamba Fixture Farm',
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

    const api = async (
      method: 'get' | 'post' | 'put',
      path: string,
      data?: unknown,
      status = method === 'post' ? 201 : 200,
    ) => {
      const response = await page.request[method](
        `/api/companies/${companyId}${path}`,
        {
          headers: { 'x-csrf-token': session.csrfToken },
          ...(data === undefined ? {} : { data }),
        },
      );
      expect(response.status(), `${path}: ${await response.text()}`).toBe(
        status,
      );
      return (await response.json()) as Record<string, unknown>;
    };

    // Two employees, each linked to their own login.
    const join = async (
      request: APIRequestContext,
      number: string,
      employeeId: string,
    ) => {
      const invitation = await api(
        'post',
        `/employees/${employeeId}/invitations`,
        { email: `${marker}-${number.toLowerCase()}@example.com` },
      );
      const joined = await request.post('/api/auth/join-company', {
        data: {
          token: invitation['token'],
          displayName: 'Fixture Employee',
          password,
          employeeNumber: number,
        },
      });
      expect(joined.status(), await joined.text()).toBe(201);
      userIds.push(
        (
          (await (await request.get('/api/auth/session')).json()) as {
            user: { id: string };
          }
        ).user.id,
      );
    };
    for (const [index, [number, given, family, account]] of [
      ['CF-001', 'Chanda', 'Banda', '1111222233'],
      ['CF-002', 'Mutale', 'Zulu', '4444555566'],
    ].entries()) {
      const employee = (await api('post', '/employees', {
        employeeNumber: number,
        givenName: given,
        familyName: family,
        employment: { positionTitle: 'Farm hand', startsOn: '2026-01-01' },
      })) as { id: string };
      await api('put', `/employees/${employee.id}/payroll-details`, {
        expectedVersion: 0,
        details: {
          bankName: 'Fixture Bank',
          accountName: `${given} ${family}`,
          accountNumber: account,
          branchCode: '001',
        },
      });
      await join(phones[index]!.request, number!, employee.id);
    }

    // Chanda suggests a new bank account from My Work.
    const phone = await phones[0]!.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.route('https://images.unsplash.com/**', (route) =>
      route.abort(),
    );
    await phone.goto('/');
    await expect(phone.getByText('Hello, Chanda.')).toBeVisible();
    await phone
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('button', { name: 'Details' })
      .click();
    const bank = phone.getByRole('group', { name: 'Bank account for pay' });
    await expect(bank.getByText('•••• 2233')).toBeVisible();
    await expect(phone.getByText('1111222233')).toHaveCount(0);
    const suggest = bank.getByRole('button', {
      name: 'Suggest a change to your bank account',
    });
    expect((await suggest.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await suggest.click();
    const form = phone.getByRole('form', { name: 'Change your bank account' });
    await form.getByLabel('Bank').fill('Second Fixture Bank');
    await form.getByLabel('Account number').fill('7777888899');
    await form.getByRole('button', { name: 'Send to HR for review' }).click();
    await expect(bank.getByText('Waiting for HR review')).toBeVisible();
    await expect(bank.getByText('•••• 8899')).toBeVisible();
    expect(await noHorizontalScroll(phone)).toBe(true);
    await phone.screenshot({
      path: testInfo.outputPath('my-details-pending-360.png'),
      fullPage: true,
    });

    // Mutale sees none of it, and cannot open the review queue.
    const other = phones[1]!.request;
    const otherProfile = await other.get(
      `/api/companies/${companyId}/me/profile`,
    );
    expect(otherProfile.status()).toBe(200);
    const otherBody = await otherProfile.text();
    expect(otherBody).not.toContain('Second Fixture Bank');
    expect(otherBody).not.toContain('8899');
    expect(
      (
        await other.get(`/api/companies/${companyId}/profile-requests`)
      ).status(),
    ).toBe(403);

    // The Owner reviews it from People and approves it.
    await page.goto('/#People');
    await page
      .getByRole('button', { name: /Chanda Banda.*Bank account for pay/ })
      .click();
    const compare = page.getByRole('table', {
      name: 'Current and proposed bank account',
    });
    await expect(
      compare.getByRole('row', { name: /Account number/ }),
    ).toContainText('7777888899');
    await page.getByRole('button', { name: 'Approve change' }).click();
    await expect(
      page.getByText(/Approved\. The bank account is updated/),
    ).toBeVisible();

    // Chanda sees the new account.
    await phone.reload();
    await expect(
      phone
        .getByRole('group', { name: 'Bank account for pay' })
        .getByText('•••• 8899'),
    ).toBeVisible();
    await expect(phone.getByText('Waiting for HR review')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    for (const context of phones) await context.close();
    if (companyId) await cleanUpCompany(companyId, userIds);
  }
});
