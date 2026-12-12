import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { Pool } from 'pg';

import { cleanUpCompany } from './helpers/cleanup.js';
import { registerWorkspace } from './helpers/register.js';
import { enrolTwoStepInPage } from './helpers/two-step.js';

/** Runs the operator's billing command (runbook section 9). */
async function billing(...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', 'src/scripts/billing.ts', ...args],
    {
      cwd: 'apps/api',
      env: {
        ...process.env,
        DATABASE_MIGRATION_URL: process.env['TEST_DATABASE_MIGRATION_URL'],
      },
    },
  );
  return stdout;
}

/*
 * ADR 0033: the operator issues an invoice and records two payments; the
 * Owner sees the plan, the paid invoice and both receipts on a phone and
 * downloads a receipt. All data is fictional and removed afterwards.
 */
test('an Owner finds invoices and receipts under Company → Billing', async ({
  browser,
}, testInfo) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to bill and clean up test data.',
  );
  test.setTimeout(180_000);
  const marker = `billing-e2e-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  const pool = new Pool({
    connectionString: process.env['TEST_DATABASE_MIGRATION_URL'],
    max: 1,
  });
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  let companyId = '';
  const userIds: string[] = [];
  try {
    await page.goto('/');
    const registration = await registerWorkspace(page.request, {
      companyCode: marker,
      companyName: 'Billing Fixture Academy',
      displayName: 'Fixture Owner',
      email: `${marker}@example.com`,
      password,
    });
    expect(registration.status(), await registration.text()).toBe(201);
    const session = (await registration.json()) as {
      companies: { id: string }[];
      user: { id: string };
    };
    companyId = session.companies[0]!.id;
    userIds.push(session.user.id);
    await page.reload();
    await enrolTwoStepInPage(page);

    // The operator's side (runbook section 9), through the real command.
    await billing(
      'set-seller',
      '--name',
      'Fixture Software Ltd',
      '--address',
      'Plot 1, Fixture Road, Lusaka',
      '--email',
      'billing@example.com',
      '--payment-instructions',
      'Bank transfer to Fixture Bank, account 0000000000, or mobile money to 0970000000.',
    );
    await billing(
      'add-plan',
      '--code',
      marker,
      '--name',
      'Fixture Standard',
      '--monthly-price',
      '450.00',
    );
    await billing('subscribe', '--company-code', marker, '--plan', marker);
    const issued = await billing(
      'issue-invoice',
      '--company-code',
      marker,
      '--period-start',
      '2027-01-01',
      '--months',
      '3',
      '--operator',
      'Fixture Operator',
    );
    const invoiceNumber = /INV-\d{4}-\d{5}/.exec(issued)?.[0];
    expect(issued).toContain('K 1350.00');
    expect(invoiceNumber).toBeDefined();
    for (const [amount, reference] of [
      ['1000.00', 'MM-FIXTURE-1'],
      ['350.00', 'MM-FIXTURE-2'],
    ] as const)
      expect(
        await billing(
          'record-payment',
          '--invoice',
          invoiceNumber!,
          '--amount',
          amount,
          '--method',
          'mobile-money',
          '--reference',
          reference,
          '--received-on',
          '2027-01-05',
          '--operator',
          'Fixture Operator',
        ),
      ).toMatch(/^Receipt RCT-/);

    // The Owner hears about it, then finds it under Company → Billing.
    await page.goto('/#Billing');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Billing' }),
    ).toBeVisible();
    await expect(page.getByText('K 450.00 a month')).toBeVisible();
    const invoices = page.getByRole('region', { name: 'Invoices' });
    await expect(invoices.getByText(invoiceNumber!).first()).toBeVisible();
    await expect(
      invoices.getByText('Paid on 5 January 2027').first(),
    ).toBeVisible();
    const receipts = page.getByRole('region', { name: 'Receipts' });
    await expect(receipts.getByText(/^RCT-/)).toHaveCount(2);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('billing-360.png'),
      fullPage: true,
    });

    const downloading = page.waitForEvent('download');
    await receipts.getByRole('button', { name: 'Download' }).first().click();
    const receipt = await downloading;
    expect(receipt.suggestedFilename()).toMatch(
      /^receipt-RCT-\d{4}-\d{5}\.pdf$/,
    );
    expect(
      (await readFile((await receipt.path())!)).subarray(0, 5).toString(),
    ).toBe('%PDF-');

    await page.goto('/#Notifications');
    await page.getByRole('button', { name: 'Open billing' }).first().click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Billing' }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    if (companyId) await cleanUpCompany(companyId, userIds);
    await pool.query(
      'UPDATE app.billing_plans SET status = $2 WHERE code = $1',
      [marker, 'retired'],
    );
    await pool.end();
  }
});
