import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Pool } from 'pg';
import { issueWorkspaceInvitation } from '../../apps/api/src/modules/identity-access/application/workspace-invitations.js';

test('accept invitation, manage employee, calculate, finalize, export, record filing and restore session', async ({
  page,
}, testInfo) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up synthetic test data.',
  );
  const marker = `browser-${randomUUID().slice(0, 8)}`;
  const email = `${marker}@example.com`;
  const password = 'Correct horse battery staple 2026!';
  let companyId = '';
  let userId = '';
  const invitedUserIds: string[] = [];
  const errors: string[] = [];
  const operatorPool = new Pool({
    connectionString: process.env['TEST_DATABASE_MIGRATION_URL'],
  });
  const invitation = await issueWorkspaceInvitation(operatorPool, {
    email,
    companyCode: marker,
    companyName: 'Payroll Browser Test',
    operator: 'browser-test',
  });
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    if (process.env['E2E_LIVE_CDN'] !== '1')
      await page.route('https://images.unsplash.com/**', (route) =>
        route.abort(),
      );
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: 'Welcome back.' }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('login-desktop.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('login-mobile.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    // Self-service sign-up is offered; this test uses the optional
    // operator-issued invitation path.
    await expect(
      page.getByRole('button', { name: 'Create your workspace' }),
    ).toBeVisible();
    await page.goto(`/#workspace-invite=${invitation.token}`);
    await expect(
      page.getByRole('heading', { name: 'Welcome to your workspace.' }),
    ).toBeVisible();
    await page.getByLabel('Your name').fill('Browser Test Owner');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page
      .getByRole('button', { name: 'Accept invitation & set up payroll' })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Get set up', exact: true }),
    ).toBeVisible();
    const session = await page.evaluate(async () => {
      const response = await fetch('/api/auth/session');
      return response.json() as Promise<{
        companies: { id: string }[];
        user: { id: string };
        csrfToken: string;
      }>;
    });
    await expect(
      page.getByRole('list', { name: 'Company setup steps' }),
    ).toBeVisible();
    if (process.env['E2E_LIVE_CDN'] === '1')
      await expect
        .poll(
          () =>
            page
              .locator('.setup-photo img')
              .evaluate(
                (element: HTMLImageElement) =>
                  element.complete && element.naturalWidth > 0,
              ),
          { timeout: 30000 },
        )
        .toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('setup-desktop.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('setup-mobile.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    console.info('Browser: registration complete');
    companyId = session.companies[0]!.id;
    userId = session.user.id;
    // Pages live in five areas; secondary pages are section tabs.
    const sections: Record<string, [area: string, section?: string]> = {
      Overview: ['Overview'],
      People: ['People'],
      Payroll: ['Payroll', 'Payroll runs'],
      'Payroll periods': ['Payroll', 'Pay schedule'],
      Reports: ['Reports', 'Documents'],
      'ZRA returns': ['Reports', 'Filings'],
      'Bank batches': ['Reports', 'Bank'],
      Settings: ['Settings', 'Company'],
      'Statutory rules': ['Settings', 'Statutory rules'],
      Team: ['Settings', 'Team'],
      Gratuity: ['Settings', 'Gratuity'],
      Compliance: ['Settings', 'Industry checks'],
    };
    const nav = async (name: string) => {
      console.info(`Browser: opening ${name}`);
      const [area, section] = sections[name] ?? [name];
      await page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name: area, exact: true })
        .click();
      if (section)
        await page
          .getByRole('navigation', { name: `${area} sections` })
          .getByRole('button', { name: section, exact: true })
          .click();
      await expect(
        page.getByRole('heading', {
          level: 1,
          name: section ?? area,
          exact: true,
        }),
      ).toBeVisible();
    };
    await nav('Team');
    await page.getByRole('button', { name: 'Invite team member' }).click();
    await page
      .getByLabel('Team member email')
      .fill(`${marker}-invite@example.com`);
    await page.getByLabel('Access role').selectOption('report-reader');
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    await expect(
      page.getByRole('heading', { name: 'Invitation link created' }),
    ).toBeVisible();
    await expect(
      page.getByLabel('Invitation link', { exact: true }),
    ).toHaveValue(/#invite=/);
    await page.getByRole('button', { name: 'Revoke invitation' }).click();
    await expect(
      page.getByRole('cell', { name: 'revoked', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Invite team member' }).click();
    await page
      .getByLabel('Team member email')
      .fill(`${marker}-reader@example.com`);
    await page.getByLabel('Access role').selectOption('report-reader');
    await page.getByRole('button', { name: 'Create invitation link' }).click();
    const invitationUrl = await page
      .getByLabel('Invitation link', { exact: true })
      .inputValue();
    const readerContext = await page.context().browser()!.newContext();
    try {
      const readerPage = await readerContext.newPage();
      readerPage.on('pageerror', (e) => errors.push(e.message));
      await readerPage.goto(invitationUrl);
      await expect(
        readerPage.getByRole('heading', { name: 'Join your company.' }),
      ).toBeVisible();
      await readerPage.getByLabel('Your name').fill('Invited Reader');
      await readerPage.getByLabel('Password', { exact: true }).fill(password);
      await readerPage
        .getByRole('button', { name: 'Accept invitation & sign in' })
        .click();
      await expect(
        readerPage.getByRole('heading', { name: 'Overview', exact: true }),
      ).toBeVisible();
      const joined = await readerPage.evaluate(
        async () =>
          (await fetch('/api/auth/session')).json() as Promise<{
            user: { id: string };
          }>,
      );
      invitedUserIds.push(joined.user.id);
      await expect(
        readerPage
          .getByRole('navigation', { name: 'Main navigation' })
          .getByRole('button', { name: 'Team', exact: true }),
      ).toHaveCount(0);
      await readerPage.screenshot({
        path: testInfo.outputPath('reader-workspace.png'),
        fullPage: true,
      });
    } finally {
      await readerContext.close();
    }

    await nav('People');
    await page
      .getByRole('button', { name: 'Import employees', exact: true })
      .click();
    // The import wizard reads the template CSV, matches its headings and
    // imports after review.
    await page.locator('input[type="file"]').setInputFiles({
      name: 'employees.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'employeeNumber,givenName,familyName,positionTitle,startsOn,salary\nIMPORT-001,Import,Example,Clerk,2025-01-01,8000.00',
      ),
    });
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Save and continue' }).click();
    await page.getByLabel('First payroll month').fill('2025-01');
    await page.getByRole('button', { name: 'Review employees' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'to add' }),
    ).toContainText('1 to add');
    await page.getByRole('button', { name: 'Continue to import' }).click();
    await page
      .getByRole('checkbox', { name: /I reviewed these employees/ })
      .check();
    await page.getByRole('button', { name: 'Import 1 employees' }).click();
    await expect(
      page.getByText('Imported: 1 added, 0 updated, 0 skipped.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Go to employees' }).click();
    await expect(page.getByRole('status')).toContainText(
      '1 employees and their monthly salaries imported',
    );
    await nav('Statutory rules');
    await page.getByRole('button', { name: 'Use 2026 rates' }).click();
    await expect(
      page.getByLabel('NAPSA employee monthly cap (ZMW)', { exact: true }),
    ).toHaveValue('1861.80');
    await expect(
      page.getByLabel('NHIMA employee rate (%)', { exact: true }),
    ).toHaveValue('1');
    await expect(
      page.getByLabel('Effective to (optional)', { exact: true }),
    ).toHaveValue('2026-12-31');
    await expect(
      page.getByLabel('Band 4 rate (%)', { exact: true }),
    ).toHaveValue('37');
    await page.getByRole('button', { name: 'Save draft rules' }).click();
    await expect(
      page.getByRole('row').filter({ hasText: 'ZM-2026-MONTHLY-1' }),
    ).toContainText('draft');
    await page.getByRole('button', { name: 'Review evidence' }).click();
    await expect(
      page.getByRole('button', { name: 'Verify statutory rules' }),
    ).toBeDisabled();
    await page
      .getByRole('checkbox', { name: /I reviewed the official sources/ })
      .check();
    await page.getByRole('button', { name: 'Verify statutory rules' }).click();
    await expect(
      page.getByRole('row').filter({ hasText: 'ZM-2026-MONTHLY-1' }),
    ).toContainText('verified');
    await page.screenshot({
      path: testInfo.outputPath('statutory-rules-desktop.png'),
      fullPage: true,
    });
    // Historical rules are explicitly synthetic test fixtures, isolated in this company.
    await page.evaluate(
      async ({ companyId, csrf }) => {
        const call = async (path: string, body: unknown) => {
          const r = await fetch(`/api/companies/${companyId}${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-csrf-token': csrf,
            },
            body: JSON.stringify(body),
          });
          if (!r.ok) throw new Error(await r.text());
          return r.json() as Promise<{ id: string }>;
        };
        const config = await call('/statutory-configurations', {
          version: 'BROWSER-TEST-2025',
          effectiveFrom: '2025-01-01',
          effectiveTo: '2025-12-31',
          parameters: {
            schemaVersion: 'ZAMBIA-MONTHLY-1',
            componentTreatments: {
              BASE_SALARY: {
                paye: 'taxable',
                napsa: 'included',
                nhima: 'included',
              },
            },
            paye: {
              bands: [
                { upTo: '5100.00', ratePercent: '0' },
                { upTo: '7100.00', ratePercent: '20' },
                { upTo: '9200.00', ratePercent: '30' },
                { upTo: null, ratePercent: '37' },
              ],
            },
            napsa: {
              employeeRatePercent: '5',
              employerRatePercent: '5',
              employeeMonthlyCap: '1708.20',
              employerMonthlyCap: '1708.20',
            },
            nhima: {
              employeeRatePercent: '1',
              employerRatePercent: '1',
              employeeMonthlyCap: null,
              employerMonthlyCap: null,
            },
          },
          sources: ['zra', 'napsa', 'nhima'].map((authority) => ({
            authority,
            title: 'Synthetic test evidence',
            uri:
              authority === 'zra'
                ? 'https://www.zra.org.zm/'
                : `https://www.${authority}.co.zm/`,
            accessedOn: '2025-01-01',
          })),
        });
        await call(`/statutory-configurations/${config.id}/verify`, {
          expectedRowVersion: 1,
          evidenceAttestation: true,
        });
      },
      { companyId, csrf: session.csrfToken },
    );
    await nav('Settings');
    await page.getByLabel('Employer TPIN', { exact: true }).fill('1000000000');
    await page.getByLabel('NAPSA employer number').fill('TEST-EMPLOYER');
    await page.getByLabel('NHIMA employer number').fill('TEST-EMPLOYER');
    await page.getByRole('button', { name: 'Save payroll settings' }).click();
    await expect(page.getByLabel('Employer TPIN', { exact: true })).toHaveValue(
      '1000000000',
    );
    await nav('People');
    await page
      .getByRole('button', { name: 'Add employee', exact: true })
      .click();
    for (const [label, value] of [
      ['Employee number', 'TEST-001'],
      ['First name', 'Chipo'],
      ['Last name', 'Banda'],
      ['Job title', 'Accountant'],
      ['Employment start', '2025-01-01'],
    ])
      await page.getByLabel(label!, { exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Save employee' }).click();
    await expect(
      page.getByRole('heading', { name: 'Chipo Banda' }),
    ).toBeVisible();
    await page.getByLabel('First name').fill('Chipo Jane');
    await page
      .getByRole('button', { name: 'Save changes', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Chipo Jane Banda' }),
    ).toBeVisible();
    await page.getByRole('tab', { name: 'Compensation', exact: true }).click();
    await page
      .getByLabel('Monthly basic pay (ZMW)', { exact: true })
      .fill('15000.00');
    await page
      .getByRole('button', { name: 'Save salary', exact: true })
      .click();
    await expect(
      page.getByRole('cell', { name: 'K 15,000.00', exact: true }),
    ).toBeVisible();
    await page.getByRole('tab', { name: 'Tax & banking' }).click();
    const statutory = page.locator('section').filter({
      has: page.getByRole('heading', {
        name: 'Tax & statutory identifiers',
        exact: true,
      }),
    });
    await statutory.getByLabel('Employee TPIN').fill('1000000001');
    await statutory
      .getByLabel('NAPSA number', { exact: true })
      .fill('TEST-NAPSA');
    await statutory
      .getByLabel('NHIMA number', { exact: true })
      .fill('TEST-NHIMA');
    await statutory.getByRole('button', { name: 'Save details' }).click();
    await expect(statutory.getByLabel('Employee TPIN')).toHaveValue(
      '1000000001',
    );
    const banking = page.locator('section').filter({
      has: page.getByRole('heading', {
        name: 'Banking instructions',
        exact: true,
      }),
    });
    await banking.getByLabel('Bank name').fill('Test Bank');
    await banking.getByLabel('Account holder').fill('Chipo Jane Banda');
    await banking
      .getByLabel('Account number', { exact: true })
      .fill('0012345678');
    await banking.getByRole('button', { name: 'Save details' }).click();
    await page.getByRole('button', { name: '← Employee directory' }).click();
    await page.getByLabel('Search employees').fill('Chipo Jane');
    await expect(
      page.getByRole('button', { name: /Chipo Jane Banda/ }),
    ).toBeVisible();
    await page.getByLabel('Search employees').fill('Missing');
    await expect(
      page.getByText(
        'No employees match this search. Change the name or filters.',
      ),
    ).toBeVisible();
    await nav('Payroll periods');
    // A month in the past needs its own dates; "Add <next month>" covers
    // the usual case.
    await page.getByText('Different dates or an off-cycle run').click();
    for (const [label, value] of [
      ['Short name', 'JAN-2025'],
      ['First day', '2025-01-01'],
      ['Last day', '2025-01-31'],
      ['Pay date', '2025-01-31'],
    ])
      await page.getByLabel(label!, { exact: true }).fill(value!);
    await page.getByLabel('Type', { exact: true }).selectOption('regular');
    await page.getByRole('button', { name: 'Save pay month' }).click();
    await expect(
      page.getByRole('cell', { name: 'January 2025', exact: true }),
    ).toBeVisible();
    await nav('Payroll');
    await page
      .getByRole('button', { name: 'Run payroll', exact: true })
      .click();
    await page
      .getByLabel('Month', { exact: true })
      .selectOption({ label: 'January 2025, paid 31 January 2025' });
    // The only verified rules covering January 2025 are chosen automatically.
    await expect(
      page.getByText('Using verified rules BROWSER-TEST-2025'),
    ).toBeVisible();
    // Everyone active is included by default; leave out the imported person,
    // who has no statutory numbers yet.
    await page.getByText('Choose who to include').click();
    await page.getByRole('checkbox', { name: /Import Example/ }).uncheck();
    await expect(page.getByText('People to pay: 1 of 2 active')).toBeVisible();
    await page
      .getByRole('button', { name: 'Create draft', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Calculate draft', exact: true })
      .click();
    await expect(
      page.getByRole('cell', { name: 'K 10,924.00', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Explain net pay for Chipo Jane Banda' })
      .click();
    const explanation = page.getByRole('dialog');
    await expect(explanation.getByText('NAPSA, employer share')).toBeVisible();
    await expect(explanation.getByText('Net pay').first()).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('explain-net-pay.png'),
      fullPage: true,
    });
    await explanation.getByRole('button', { name: 'Close' }).click();
    await expect(explanation).toBeHidden();
    await page
      .getByRole('checkbox', {
        name: 'I have reviewed this payroll and its statutory deductions.',
      })
      .check();
    // Approval sits between calculation and finalization.
    await page
      .getByRole('button', { name: 'Approve payroll', exact: true })
      .click();
    await page
      .getByRole('checkbox', {
        name: 'I confirm this approved payroll is ready to finalize.',
      })
      .check();
    await page
      .getByRole('button', { name: 'Finalize payroll', exact: true })
      .click();
    await expect(page.getByText(/Payroll finalized/)).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page
      .getByRole('button', { name: 'Download payslips', exact: true })
      .click();
    const downloaded = await downloadPromise;
    await downloaded.saveAs(testInfo.outputPath('payslips.pdf'));
    const path = await downloaded.path();
    expect((await readFile(path!)).subarray(0, 5).toString()).toBe('%PDF-');
    await page.screenshot({
      path: testInfo.outputPath('payroll-desktop.png'),
      fullPage: true,
    });
    await nav('Reports');
    await expect(
      page.getByRole('heading', { name: 'Documents for January 2025' }),
    ).toBeVisible();
    await expect(
      page.getByRole('cell', { name: 'K 10,924.00', exact: true }),
    ).toBeVisible();
    await nav('ZRA returns');
    const zraRow = page.getByRole('row').filter({
      has: page.getByRole('cell', { name: 'ZRA · PAYE', exact: true }),
    });
    const csvDownload = page.waitForEvent('download');
    await zraRow.getByRole('button', { name: 'Generate schedule' }).click();
    await csvDownload;
    await expect(zraRow.getByText('generated', { exact: true })).toBeVisible();
    await page
      .getByLabel('External status', { exact: true })
      .selectOption('submitted');
    await page.getByLabel('External reference number').fill('TEST-PORTAL-REF');
    await page
      .getByRole('checkbox', {
        name: 'I confirm this status matches the external portal or authority response.',
      })
      .check();
    await page.getByRole('button', { name: 'Save filing record' }).click();
    await expect(zraRow.getByText('submitted', { exact: true })).toBeVisible();
    await nav('Overview');
    await expect(page.getByText('K 10,924.00', { exact: true })).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath('overview-desktop.png'),
      fullPage: true,
    });
    for (const name of [
      'Gratuity',
      'Compliance',
      'Bank batches',
      'Statutory rules',
      'Settings',
    ]) {
      await nav(name);
      await expect(page.getByRole('alert')).toHaveCount(0);
    }
    await nav('Bank batches');
    await expect(
      page.getByRole('heading', { name: 'Coverage across Zambia' }),
    ).toBeVisible();
    await page
      .getByLabel('Employer’s funding bank')
      .selectOption('Zambia National Commercial Bank');
    const briefDownload = page.waitForEvent('download');
    await page
      .getByRole('button', { name: 'Download bank request brief' })
      .click();
    const bankBrief = await briefDownload;
    expect(bankBrief.suggestedFilename()).toBe('bank-integration-request.txt');
    await page.screenshot({
      path: testInfo.outputPath('bank-access-desktop.png'),
      fullPage: true,
    });
    await page
      .getByRole('button', { name: 'Reconciliation', exact: true })
      .click();
    const paymentRef = page
      .locator('code')
      .filter({ hasText: /^ZP[A-F0-9]{18}$/ });
    await expect(paymentRef).toHaveCount(1);
    const reference = await paymentRef.innerText();
    await page.getByLabel('Bank statement CSV').setInputFiles({
      name: 'test-statement.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `transactionId,bookingDate,reference,amount,currency\nTEST-BANK-1,2025-01-31,${reference},-10924.00,ZMW\nTEST-FEE-1,2025-01-31,BANK FEE,-10.00,ZMW`,
      ),
    });
    await page
      .getByRole('button', { name: 'Review statement matches' })
      .click();
    await expect(page.getByRole('status')).toContainText(
      '1 matched · 0 missing · 0 exceptions · 1 unmatched',
    );
    const reconciliationDownload = page.waitForEvent('download');
    await page
      .getByRole('button', { name: 'Download reconciliation CSV' })
      .click();
    expect((await reconciliationDownload).suggestedFilename()).toBe(
      'statement-reconciliation.csv',
    );
    await page.screenshot({
      path: testInfo.outputPath('bank-reconciliation-desktop.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('bank-reconciliation-mobile.png'),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await nav('People');
    await expect(
      page.getByRole('button', { name: /Chipo Jane Banda/ }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('people-mobile.png'),
      fullPage: true,
    });
    // On phones, sign-out lives in the account menu.
    await page.getByRole('button', { name: 'Account and settings' }).click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Sign in', exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toHaveCount(0);
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    try {
      // Recover identifiers even if the browser failed immediately after acceptance.
      const accepted = (
        await operatorPool.query(
          'SELECT accepted_company_id,accepted_by_user_id FROM app.workspace_invitations WHERE id=$1',
          [invitation.id],
        )
      ).rows[0];
      if (!companyId && accepted?.accepted_company_id) {
        companyId = accepted.accepted_company_id;
        userId = accepted.accepted_by_user_id;
      }
      if (companyId)
        await cleanUpCompany(companyId, [userId, ...invitedUserIds]);
      await operatorPool.query(
        'DELETE FROM app.workspace_invitations WHERE id=$1',
        [invitation.id],
      );
    } finally {
      await operatorPool.end();
    }
  }
});

async function cleanUpCompany(companyId: string, userIds: string[]) {
  const pool = new Pool({
    connectionString: process.env['TEST_DATABASE_MIGRATION_URL'],
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const table of [
      'employee_import_column_memory',
      'employee_import_batch_items',
      'employee_import_batches',
      'employee_import_drafts',
      'company_invitations',
      'payroll_filing_events',
      'payroll_run_components',
      'payroll_run_employees',
      'payroll_runs',
      'employee_payroll_details',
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
      'company_memberships',
      'roles',
    ])
      await client.query(`DELETE FROM app.${table} WHERE company_id=$1`, [
        companyId,
      ]);
    await client.query(
      'DELETE FROM app.audit_events WHERE actor_user_account_id=ANY($1::uuid[])',
      [userIds],
    );
    for (const table of ['sessions', 'password_credentials'])
      await client.query(
        `DELETE FROM app.${table} WHERE user_account_id=ANY($1::uuid[])`,
        [userIds],
      );
    await client.query('DELETE FROM app.companies WHERE id=$1', [companyId]);
    await client.query(
      'DELETE FROM app.user_accounts WHERE id=ANY($1::uuid[])',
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
}
