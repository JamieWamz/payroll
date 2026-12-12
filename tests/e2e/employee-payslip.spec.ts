import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

import { cleanUpCompany } from './helpers/cleanup.js';
import { enrolTwoStepInPage } from './helpers/two-step.js';
import { registerWorkspace } from './helpers/register.js';

const noHorizontalScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

test('an invited employee signs in on their phone, reads their payslip and downloads the PDF', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up synthetic test data.',
  );
  test.setTimeout(180_000);
  const marker = `payslip-e2e-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let companyId = '';
  const userIds: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  const employeeContext = await browser.newContext({
    viewport: { width: 360, height: 780 },
  });
  try {
    // The employer: a fictional Telos school with verified rules.
    await page.goto('/');
    const registration = await registerWorkspace(page.request, {
      companyCode: marker,
      companyName: 'Telos Fixture Academy',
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
    await api('put', '/payroll-settings', {
      expectedVersion: 0,
      details: {
        tpin: '1000000000',
        napsaNumber: 'EMPLOYER-NAPSA',
        nhimaNumber: 'EMPLOYER-NHIMA',
      },
    });
    // The "Use 2026 rates" reference prefills a draft; the operator reviews
    // the sources and verifies it, as on the Statutory rules page.
    const reference = await api(
      'get',
      '/statutory-configurations/references/zambia-2026',
    );
    const parameters = reference['parameters'] as {
      componentTreatments: Record<string, unknown>;
    };
    parameters.componentTreatments['HOUSING'] = {
      paye: 'taxable',
      napsa: 'included',
      nhima: 'excluded',
    };
    const rules = await api('post', '/statutory-configurations', {
      version: reference['version'],
      effectiveFrom: reference['effectiveFrom'],
      effectiveTo: reference['effectiveTo'],
      parameters,
      sources: reference['sources'],
    });
    await api(
      'post',
      `/statutory-configurations/${rules['id'] as string}/verify`,
      { expectedRowVersion: 1, evidenceAttestation: true },
      200,
    );
    const employee = (await api('post', '/employees', {
      employeeNumber: 'TEL-201',
      givenName: 'Natasha',
      familyName: 'Mwila',
      employment: { positionTitle: 'Bursar', startsOn: '2026-01-01' },
    })) as { id: string; employment: { id: string } };
    const employment = `/employments/${employee.employment.id}`;
    await api('post', `${employment}/salaries`, {
      amount: '12000.00',
      startsOn: '2026-01-01',
    });
    await api('post', `${employment}/components`, {
      code: 'HOUSING',
      name: 'Housing allowance',
      kind: 'allowance',
      amount: '1500.00',
      startsOn: '2026-01-01',
    });
    await api('post', `${employment}/components`, {
      code: 'STAFF_LOAN',
      name: 'Staff loan repayment',
      kind: 'deduction',
      amount: '250.00',
      startsOn: '2026-01-01',
    });
    await api('put', `/employees/${employee.id}/payroll-details`, {
      expectedVersion: 0,
      details: {
        tpin: '2000000201',
        napsaNumber: 'FIXTURE-NAPSA-201',
        nhimaNumber: 'FIXTURE-NHIMA-201',
        bankName: 'Fixture Bank',
        accountName: 'Natasha Mwila',
        accountNumber: '0000000201',
        branchCode: '001',
      },
    });
    for (const [code, startsOn, endsOn] of [
      ['JAN-2026', '2026-01-01', '2026-01-31'],
      ['FEB-2026', '2026-02-01', '2026-02-28'],
    ] as const) {
      const period = await api('post', '/payroll-periods', {
        code,
        startsOn,
        endsOn,
        paymentDate: endsOn,
      });
      const run = await api('post', '/payroll-runs', {
        payrollPeriodId: period['id'],
        statutoryConfigurationId: rules['id'],
        employeeIds: [employee.id],
      });
      const runPath = `/payroll-runs/${run['id'] as string}`;
      await api('post', `${runPath}/calculate`, { expectedVersion: 1 }, 200);
      await api(
        'post',
        `${runPath}/approve`,
        { expectedVersion: 2, confirmed: true },
        200,
      );
      await api(
        'post',
        `${runPath}/finalize`,
        { expectedVersion: 3, confirmed: true },
        200,
      );
    }

    // HR invites Natasha from her profile.
    await page.goto('/#People');
    await page.getByRole('button', { name: /Natasha Mwila/ }).click();
    await page.getByRole('button', { name: 'Invite to ZamPayroll' }).click();
    await page
      .getByLabel('Natasha’s email')
      .fill(`${marker}-natasha@example.com`);
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    const link = await page.getByLabel('Invitation link').inputValue();
    // The employee number goes to Natasha separately, not in the link.
    await expect(
      page.locator('.invitation-result').getByText('TEL-201', { exact: true }),
    ).toBeVisible();
    expect(link).not.toContain('TEL-201');

    // Natasha accepts on her phone with the number her employer gave her.
    const phone = await employeeContext.newPage();
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.route('https://images.unsplash.com/**', (route) =>
      route.abort(),
    );
    await phone.goto(link);
    await phone.getByLabel('Your name').fill('Natasha Mwila');
    await phone.getByLabel('Your employee number').fill('TEL-201');
    await phone.getByLabel('Password', { exact: true }).fill(password);
    await phone
      .getByRole('button', { name: 'Accept invitation & sign in' })
      .click();
    await expect(phone.getByText('Hello, Natasha.')).toBeVisible();
    userIds.push(
      (
        (await (await phone.request.get('/api/auth/session')).json()) as {
          user: { id: string };
        }
      ).user.id,
    );

    await expect(
      phone.getByRole('heading', { name: 'Your pay for February 2026' }),
    ).toBeVisible();
    await expect(
      phone.getByRole('heading', { name: 'Tax year 2026' }),
    ).toBeVisible();
    await phone.getByRole('button', { name: 'All payslips' }).click();
    await expect(
      phone.getByRole('heading', { level: 1, name: 'My pay' }),
    ).toBeVisible();
    const months = phone
      .getByRole('list', { name: 'Payslips in 2026' })
      .getByRole('button');
    await expect(months).toHaveCount(2);
    await expect(months.first()).toContainText('February 2026');
    expect(await noHorizontalScroll(phone)).toBe(true);
    for (const button of await months.all()) {
      const box = await button.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await phone.screenshot({
      path: testInfo.outputPath('my-work-payslips-360.png'),
      fullPage: true,
    });

    // The whole tax year as one PDF, for a bank or landlord.
    const summary = phone.waitForEvent('download');
    await phone
      .getByRole('button', { name: 'Download 2026 summary (PDF)' })
      .click();
    const year = await summary;
    expect(year.suggestedFilename()).toBe('pay-summary-2026.pdf');
    expect(
      (await readFile((await year.path())!)).subarray(0, 5).toString(),
    ).toBe('%PDF-');

    await months.first().click();
    await expect(
      phone.getByRole('heading', { name: 'February 2026 payslip' }),
    ).toBeFocused();
    await expect(phone.getByText('Basic salary')).toBeVisible();
    await expect(phone.getByText('PAYE (income tax)')).toBeVisible();
    await expect(phone.getByText(/employer/i)).toHaveCount(0);
    expect(await noHorizontalScroll(phone)).toBe(true);
    await phone.screenshot({
      path: testInfo.outputPath('my-work-payslip-detail-360.png'),
      fullPage: true,
    });

    const downloading = phone.waitForEvent('download');
    await phone.getByRole('button', { name: 'Download PDF' }).click();
    const pdf = await downloading;
    expect(pdf.suggestedFilename()).toBe('payslip-2026-02.pdf');
    const file = await readFile((await pdf.path())!);
    expect(file.subarray(0, 5).toString()).toBe('%PDF-');

    await phone.getByRole('button', { name: 'Back to payslips' }).click();
    await expect(months.first()).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await employeeContext.close();
    if (companyId) await cleanUpCompany(companyId, userIds);
  }
});
