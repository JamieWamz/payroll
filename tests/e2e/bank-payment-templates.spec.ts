import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { parse } from 'csv-parse/sync';

import { testStatutoryConfiguration } from '../../apps/api/test/helpers/test-statutory-configuration.js';
import { cleanUpCompany } from './helpers/cleanup.js';
import { registerWorkspace } from './helpers/register.js';
import { enrolTwoStepByApi, enterTwoStepCode } from './helpers/two-step.js';

const password = 'Correct horse battery staple 2026!';
// Fictional people and accounts. One has no bank details, so the file
// must list them as excluded; one account starts with zeros.
const staff = [
  ['BNK-101', 'Chipo', 'Fixture', '12000.00', '0001234567'],
  ['BNK-102', 'Bwalya', 'Sample', '8400.00', '6200000102'],
  ['BNK-103', 'Mwansa', 'Example', '4250.50', ''],
] as const;

/** A company with January 2026 finalized, built through the real API. */
async function seed(
  request: APIRequestContext,
  marker: string,
  created: { companyId: string; userIds: string[] },
) {
  const registered = await registerWorkspace(request, {
    companyCode: marker,
    companyName: 'Bank Fixture School (sample)',
    displayName: 'Bank Fixture Owner',
    email: `${marker}@example.com`,
    password,
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const session = (await registered.json()) as {
    companies: { id: string }[];
    user: { id: string };
    csrfToken: string;
  };
  created.companyId = session.companies[0]!.id;
  created.userIds.push(session.user.id);
  const secret = await enrolTwoStepByApi(request, session.csrfToken);
  const base = `/api/companies/${created.companyId}`;
  const api = async (method: 'post' | 'put', path: string, data: unknown) => {
    const response = await request[method](`${base}${path}`, {
      headers: { 'x-csrf-token': session.csrfToken },
      data,
    });
    expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
    return (await response.json()) as Record<string, unknown>;
  };
  await api('put', '/payroll-settings', {
    expectedVersion: 0,
    details: {
      tpin: '1000000000',
      napsaNumber: 'S-NAPSA',
      nhimaNumber: 'S-NHIMA',
    },
  });
  const rules = await api(
    'post',
    '/statutory-configurations',
    testStatutoryConfiguration('BANK-TEST-2026', '2026'),
  );
  await api('post', `/statutory-configurations/${String(rules['id'])}/verify`, {
    expectedRowVersion: 1,
    evidenceAttestation: true,
  });
  const employeeIds: string[] = [];
  for (const [number, given, family, salary, account] of staff) {
    const employee = (await api('post', '/employees', {
      employeeNumber: number,
      givenName: given,
      familyName: family,
      employment: { positionTitle: 'Teacher', startsOn: '2026-01-01' },
    })) as { id: string; employment: { id: string } };
    employeeIds.push(employee.id);
    await api('post', `/employments/${employee.employment.id}/salaries`, {
      amount: salary,
      startsOn: '2026-01-01',
    });
    await api('put', `/employees/${employee.id}/payroll-details`, {
      expectedVersion: 0,
      details: {
        tpin: `20000${number.slice(-3)}01`,
        napsaNumber: `S-N-${number}`,
        nhimaNumber: `S-H-${number}`,
        ...(account
          ? {
              bankName: 'Fixture Bank',
              accountName: `${given} ${family}`,
              accountNumber: account,
              branchCode: '010203',
            }
          : {}),
      },
    });
  }
  const period = await api('post', '/payroll-periods', {
    code: '2026-01',
    startsOn: '2026-01-01',
    endsOn: '2026-01-31',
    paymentDate: '2026-01-30',
  });
  const run = await api('post', '/payroll-runs', {
    payrollPeriodId: period['id'],
    statutoryConfigurationId: rules['id'],
    employeeIds,
  });
  const path = `/payroll-runs/${String(run['id'])}`;
  await api('post', `${path}/calculate`, { expectedVersion: 1 });
  await api('post', `${path}/approve`, { expectedVersion: 2, confirmed: true });
  await api('post', `${path}/finalize`, {
    expectedVersion: 3,
    confirmed: true,
  });
  return { email: `${marker}@example.com`, secret };
}

async function signIn(browser: Browser, email: string, secret: string) {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    acceptDownloads: true,
  });
  const page = await context.newPage();
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByLabel('Email address')).toBeVisible({
    timeout: 60_000,
  });
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await enterTwoStepCode(page, secret);
  await expect(
    page.getByRole('navigation', { name: 'Main navigation' }),
  ).toBeVisible();
  return page;
}

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: test.info().outputPath(`${name}.png`),
    fullPage: true,
  });

/*
 * ADR 0036: an Owner uploads a fictional bank template, maps it, checks and
 * saves it, then downloads finalized January payroll in that layout. All
 * data is fictional and removed afterwards.
 */
test('an Owner sets up a bank template and downloads a reconciled bank file', async ({
  browser,
}) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to seed and clean up.',
  );
  test.setTimeout(300_000);
  const created = { companyId: '', userIds: [] as string[] };
  const seeding = await browser.newContext();
  try {
    const owner = await seed(
      seeding.request,
      `bank-e2e-${randomUUID().slice(0, 8)}`,
      created,
    );
    const page = await signIn(browser, owner.email, owner.secret);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#Bank batches');
    await page.getByRole('button', { name: 'Salary files' }).click();
    const templates = page.getByRole('region', {
      name: 'Bank payment templates',
    });
    await page.getByRole('button', { name: 'Set up a template' }).click();
    await templates
      .getByLabel('Bank', { exact: true })
      .selectOption('Zambia National Commercial Bank');
    await templates.getByLabel('Template name').fill('Monthly salaries');
    await page.getByRole('radio', { name: /Upload my bank/ }).check();
    await page.getByLabel('Bank CSV template').setInputFiles({
      name: 'bank-template.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'Beneficiary Name;Account No;Branch Code;Amount;Narration;Debit Account\r\n',
      ),
    });
    await expect(page.getByText(/Semicolon-separated/)).toBeVisible();
    await page.getByLabel('Debit Account: fill with').selectOption('company');
    await page.getByLabel('Debit Account: your value').fill('0091000777');
    await page.getByLabel('Debit Account: required by the bank').check();
    await shot(page, 'bank-template-mapping-1280');
    await expect(
      page.getByRole('button', { name: 'Save template' }),
    ).toBeDisabled();
    await page.getByRole('button', { name: 'Check template' }).click();
    await expect(page.getByText(/read back exactly/)).toBeVisible();
    await page.getByRole('button', { name: 'Save template' }).click();
    await expect(
      page.getByText('Monthly salaries · Zambia National Commercial Bank', {
        exact: true,
      }),
    ).toBeVisible();

    // Review before download: one excluded, with the reason, and balanced.
    const review = page.locator('.payment-file-review');
    await expect(
      review.getByText('Reconciled with approved net pay'),
    ).toBeVisible();
    await expect(review.getByText('2 of 3')).toBeVisible();
    await expect(
      review.getByText('No bank account number in the finalized payroll.'),
    ).toBeVisible();
    await shot(page, 'bank-file-review-1280');
    const download = page.getByRole('button', { name: 'Download bank file' });
    await expect(download).toBeDisabled();
    await page.getByRole('checkbox', { name: /I have reviewed/ }).check();
    const total = (
      await review.locator('dt:text("File total") + dd').innerText()
    ).replace(/[^\d.]/g, '');
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      download.click(),
    ]);
    const rows = parse(await readFile((await file.path())!, 'utf8'), {
      delimiter: ';',
    }) as string[][];
    expect(rows[0]).toEqual([
      'Beneficiary Name',
      'Account No',
      'Branch Code',
      'Amount',
      'Narration',
      'Debit Account',
    ]);
    expect(rows.slice(1).map((r) => [r[0], r[1], r[2], r[5]])).toEqual([
      ['Chipo Fixture', '0001234567', '010203', '0091000777'],
      ['Bwalya Sample', '6200000102', '010203', '0091000777'],
    ]);
    expect(rows.slice(1).every((r) => /^ZP[0-9A-F]{18}$/.test(r[4]!))).toBe(
      true,
    );
    const sum = rows
      .slice(1)
      .reduce((t, r) => t + BigInt(r[3]!.replace('.', '')), 0n);
    expect(sum).toBe(BigInt(total.replace('.', '')));
    await expect(page.getByText(/No payment was sent/)).toBeVisible();

    // Record the bank's acceptance: the template becomes Bank tested.
    await templates
      .getByRole('button', { name: 'Record bank acceptance' })
      .click();
    await templates
      .getByLabel('Bank’s acceptance reference')
      .fill('BANK-ACK-0001');
    await templates
      .getByRole('button', { name: 'Record bank acceptance' })
      .last()
      .click();
    await expect(templates.getByText('Bank tested')).toBeVisible();

    await page.setViewportSize({ width: 360, height: 780 });
    await shot(page, 'bank-file-review-360');
    expect(errors).toEqual([]);
  } finally {
    await seeding.close();
    if (created.companyId)
      await cleanUpCompany(created.companyId, created.userIds);
  }
});
