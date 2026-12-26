import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { cleanUpCompany } from './helpers/cleanup.js';
import { enrolTwoStepByApi } from './helpers/two-step.js';
import { messyPayrollWorkbook } from '../../apps/api/test/fixtures/import/build-workbooks.js';
import { buildDocx } from '../../apps/api/test/fixtures/import/build-documents.js';
import { createDataKeyring } from '../../apps/api/src/shared/security/data-encryption.js';
import { openValue } from '../../apps/api/src/shared/security/sensitive-fields.js';
import { registerWorkspace } from './helpers/register.js';

const noHorizontalScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

test('imports a messy Excel payroll on a 360px phone, updates one existing employee, reports and undoes', async ({
  page,
}, testInfo) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up synthetic test data.',
  );
  const marker = `import-e2e-${randomUUID().slice(0, 8)}`;
  let companyId = '';
  let userId = '';
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => void dialog.accept());
  if (process.env['E2E_LIVE_CDN'] !== '1')
    await page.route('https://images.unsplash.com/**', (route) =>
      route.abort(),
    );
  try {
    await page.goto('/');
    const registration = await registerWorkspace(page.request, {
      companyCode: marker,
      companyName: 'Import Browser Test School',
      displayName: 'Import Tester',
      email: `${marker}@example.com`,
      password: 'Correct horse battery staple 2026!',
    });
    expect(registration.status(), await registration.text()).toBe(201);
    const session = (await registration.json()) as {
      companies: { id: string }[];
      user: { id: string };
      csrfToken: string;
    };
    companyId = session.companies[0]!.id;
    userId = session.user.id;
    await enrolTwoStepByApi(page.request, session.csrfToken);
    const api = `/api/companies/${companyId}`;
    const headers = { 'x-csrf-token': session.csrfToken };

    // One person already in ZamPayroll, with an old bank account number.
    const existing = await page.request.post(`${api}/employees`, {
      headers,
      data: {
        employeeNumber: 'EMP-002',
        givenName: 'Mwila',
        familyName: 'Tembo',
        employment: { positionTitle: 'Bursar', startsOn: '2016-02-01' },
      },
    });
    expect(existing.status(), await existing.text()).toBe(201);
    const employeeId = ((await existing.json()) as { id: string }).id;
    const details = await page.request.put(
      `${api}/employees/${employeeId}/payroll-details`,
      {
        headers,
        data: {
          expectedVersion: 0,
          details: { accountNumber: '999', bankName: 'Zanaco' },
        },
      },
    );
    expect(details.status(), await details.text()).toBe(200);

    await page.setViewportSize({ width: 360, height: 740 });
    // Reload so the app restores the session created above.
    await page.reload();
    await page.getByRole('button', { name: 'People', exact: true }).click();
    await page.getByRole('button', { name: 'Import employees' }).click();
    await expect(
      page.getByRole('heading', { name: 'Import employees' }),
    ).toBeVisible();

    await page.locator('input[type="file"]').setInputFiles({
      name: 'March payroll.xlsx',
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(messyPayrollWorkbook(12)),
    });
    await expect(
      page.getByRole('heading', { name: 'Which sheet has your employees?' }),
    ).toBeVisible();
    await expect(
      page.getByText('March 2026', { exact: false }).first(),
    ).toBeVisible();
    await expect(page.getByRole('radio', { name: /Row 3/ })).toBeChecked();
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.getByRole('button', { name: 'Continue' }).click();

    await expect(
      page.getByRole('heading', { name: 'Match your columns' }),
    ).toBeVisible();
    await expect(page.getByLabel('Field for column F (Basic Pay)')).toHaveValue(
      'salary',
    );
    await expect(page.getByLabel('Field for column H (Gross Pay)')).toHaveValue(
      '',
    );
    // ADR 0038: the housing column becomes each person's monthly allowance.
    await expect(
      page.getByLabel('Field for column G (Housing Allowance)'),
    ).toHaveValue('payItem:allowance');
    await expect(page.getByLabel('Code').first()).toHaveValue(
      'HOUSING_ALLOWANCE',
    );
    await expect(page.getByText(/Gross pay includes allowances/)).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('import-columns-360.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Save and continue' }).click();

    await expect(
      page.getByRole('heading', {
        name: 'When is your first payroll in ZamPayroll?',
      }),
    ).toBeVisible();
    await page.getByLabel('First payroll month').fill('2026-12');
    await page.getByLabel(/Include each person's taxable income/).check();
    await page.getByLabel('Treat blank taxable income as K 0.00').check();
    await page.getByLabel('Treat blank PAYE as K 0.00').check();
    await page.getByRole('button', { name: 'Review employees' }).click();

    await expect(
      page.getByRole('heading', { name: 'Review employees' }),
    ).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'to add' }),
    ).toContainText('11 to add');
    expect(await noHorizontalScroll(page)).toBe(true);

    // Edit one row inline.
    await page.getByRole('tab', { name: /Ready/ }).click();
    const first = page.getByRole('article', { name: /^Row 4:/ });
    await expect(first).toContainText('K 4,000.00');
    await expect(first).toContainText('Housing AllowanceK 1,500.00');
    await first.getByRole('button', { name: 'Edit' }).click();
    await first.getByLabel('Job title').fill('Deputy Head');
    await first.getByRole('button', { name: 'Save fixes' }).click();
    await expect(page.getByRole('article', { name: /^Row 4:/ })).toContainText(
      'Deputy Head · edited by you',
    );

    // Skip one row.
    await page
      .getByRole('article', { name: /^Row 6:/ })
      .getByRole('button', { name: 'Skip this row' })
      .click();
    await expect(
      page.getByRole('status').filter({ hasText: 'to add' }),
    ).toContainText('10 to add');

    // Update only the bank account of the existing employee.
    await page.getByRole('tab', { name: /Already in ZamPayroll/ }).click();
    const match = page.getByRole('article', { name: /^Row 5:/ });
    await expect(match).toContainText('Already in ZamPayroll as EMP-002');
    await match.getByLabel('Update only the fields I tick').check();
    const account = match.getByRole('checkbox', { name: /Account number/ });
    await expect(account).not.toBeChecked();
    await account.check();
    await match.getByRole('button', { name: 'Save choice' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'to update' }),
    ).toContainText('1 to update');

    await page.getByRole('tab', { name: /Changes we made/ }).click();
    await expect(page.getByText('Split full name').first()).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('import-review-360.png'),
      fullPage: true,
    });

    await page.getByRole('button', { name: 'Continue to import' }).click();
    await expect(
      page.getByRole('heading', { name: 'Ready to import' }),
    ).toBeVisible();
    await expect(page.getByText(/from 1 December 2026/)).toBeVisible();
    // ADR 0038: a payroll sheet's layout is kept for payroll downloads.
    await expect(
      page.getByLabel("Use this sheet's layout for payroll downloads"),
    ).toBeChecked();
    await page
      .getByLabel('I reviewed these employees and salary amounts.')
      .check();
    await page.getByRole('button', { name: 'Import 11 employees' }).click();
    await expect(
      page.getByText('Imported: 10 added, 1 updated, 2 skipped.'),
    ).toBeVisible();

    const pool = new Pool({
      connectionString: process.env['TEST_DATABASE_MIGRATION_URL'],
    });
    try {
      const rows = await pool.query<{
        number: string;
        title: string;
        account: string;
      }>(
        `SELECT e.employee_number AS number, m.position_title AS title, d.details->>'accountNumber' AS account
         FROM app.employees e
         JOIN app.employments m ON m.company_id = e.company_id AND m.employee_id = e.id
         LEFT JOIN app.employee_payroll_details d ON d.company_id = e.company_id AND d.employee_id = e.id
         WHERE e.company_id = $1 ORDER BY e.employee_number`,
        [companyId],
      );
      expect(rows.rows).toHaveLength(11);
      expect(rows.rows.find((r) => r.number === 'EMP-001')?.title).toBe(
        'Deputy Head',
      );
      // ADR 0029: account numbers are sealed at rest; open with the
      // server's key (the e2e runner loads the same .env).
      const keyring = createDataKeyring(
        process.env['DATA_ENCRYPTION_KEY'],
        (process.env['DATA_ENCRYPTION_PREVIOUS_KEYS'] ?? '')
          .split(',')
          .filter(Boolean),
      );
      const stored = rows.rows.find((r) => r.number === 'EMP-002')?.account;
      expect(stored).toMatch(/^enc:v1:/);
      expect(openValue(keyring, 'accountNumber', stored)).toBe('0001234568');
      expect(rows.rows.find((r) => r.number === 'EMP-003')).toBeUndefined();
      // Each new person got the housing allowance from 1 December 2026.
      const housing = await pool.query<{ amount: string; startsOn: string }>(
        `SELECT c.amount_minor_units::text AS amount, c.starts_on::text AS "startsOn"
         FROM app.compensation_components c WHERE c.company_id = $1 AND c.code = 'HOUSING_ALLOWANCE'`,
        [companyId],
      );
      expect(housing.rows).toHaveLength(10);
      expect(
        housing.rows.every(
          (r) => r.amount === '150000' && r.startsOn === '2026-12-01',
        ),
      ).toBe(true);
      const layout = await pool.query<{ file: string; inUse: boolean }>(
        `SELECT source_file_name AS file, in_use AS "inUse" FROM app.company_payroll_layouts WHERE company_id = $1`,
        [companyId],
      );
      expect(layout.rows).toEqual([
        { file: 'March payroll.xlsx', inUse: true },
      ]);
    } finally {
      await pool.end();
    }

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download import report' }).click();
    const download = await downloadPromise;
    const report = await readFile((await download.path())!, 'utf8');
    expect(report).toContain('"EMP-001"');
    expect(report).toContain('Account number: 999 → 0001234568');
    await download.saveAs(testInfo.outputPath('employee-import-report.csv'));

    await page.getByRole('button', { name: 'Undo import' }).click();
    await expect(page.getByText(/The import was undone/)).toBeVisible();
    const after = await page.request.get(`${api}/employees`);
    expect(JSON.stringify(await after.json())).not.toContain('EMP-001');

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({
      path: testInfo.outputPath('import-done-desktop.png'),
      fullPage: true,
    });
    expect(errors).toEqual([]);
  } finally {
    if (companyId) await cleanUpCompany(companyId, [userId]);
  }
});

test('imports a staff table from a Word document on a 360px phone', async ({
  page,
}, testInfo) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up synthetic test data.',
  );
  const marker = `import-docx-${randomUUID().slice(0, 8)}`;
  let companyId = '';
  let userId = '';
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  try {
    await page.goto('/');
    const registration = await registerWorkspace(page.request, {
      companyCode: marker,
      companyName: 'Chisamba Fixture Farm',
      displayName: 'Import Tester',
      email: `${marker}@example.com`,
      password: 'Correct horse battery staple 2026!',
    });
    expect(registration.status(), await registration.text()).toBe(201);
    const session = (await registration.json()) as {
      companies: { id: string }[];
      user: { id: string };
      csrfToken: string;
    };
    companyId = session.companies[0]!.id;
    userId = session.user.id;
    await enrolTwoStepByApi(page.request, session.csrfToken);

    await page.setViewportSize({ width: 360, height: 740 });
    await page.reload();
    await page.getByRole('button', { name: 'People', exact: true }).click();
    await page.getByRole('button', { name: 'Import employees' }).click();

    // A Word letter with a heading table first, then the staff table.
    const staff = [
      [
        'S/No',
        'Man No',
        'Names in Full',
        'Designation',
        'Date Engaged',
        'Basic (K)',
      ],
      ['1', 'CF-001', 'Chanda Banda', 'Farm hand', '1 Mar 2024', '4,500.00'],
      ['2', 'CF-002', 'Mutale Zulu', 'Clerk', '15 Jun 2023', '6,250.00'],
      ['3', 'CF-003', 'Bwalya Tembo', 'Driver', '2 Jan 2025', '5,000.00'],
    ];
    await page.locator('input[type="file"]').setInputFiles({
      name: 'Staff list.docx',
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: Buffer.from(
        buildDocx({
          tables: [[['To', 'Chisamba Fixture Farm payroll']], staff],
        }),
      ),
    });
    await expect(
      page.getByRole('heading', { name: 'Which table has your employees?' }),
    ).toBeVisible();
    await expect(
      page.getByText('Table 2', { exact: false }).first(),
    ).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.getByRole('button', { name: 'Continue' }).click();

    await expect(
      page.getByRole('heading', { name: 'Match your columns' }),
    ).toBeVisible();
    await expect(
      page.getByLabel('Field for column C (Names in Full)'),
    ).toHaveValue('fullName');
    await expect(page.getByLabel('Field for column F (Basic (K))')).toHaveValue(
      'salary',
    );
    await expect(page.getByLabel('Field for column A (S/No)')).toHaveValue('');
    await expect(
      page.getByText(/A row count, not an employee number/),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('import-docx-columns-360.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Save and continue' }).click();

    await page.getByLabel('First payroll month').fill('2026-01');
    await page.getByRole('button', { name: 'Review employees' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'to add' }),
    ).toContainText('3 to add');
    await page.getByRole('button', { name: 'Continue to import' }).click();
    await page
      .getByLabel('I reviewed these employees and salary amounts.')
      .check();
    await page.getByRole('button', { name: 'Import 3 employees' }).click();
    await expect(page.getByText(/Imported: 3 added/)).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    if (companyId) await cleanUpCompany(companyId, [userId]);
  }
});
