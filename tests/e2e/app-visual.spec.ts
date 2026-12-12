/*
 * Visual checks for the signed-in app: the shell with the People list, a
 * payroll run waiting for approval, Team, and an employee's home and pay, at
 * 360px and 1280px. A fictional school is seeded through the API (the same
 * every run), CDN photos are blocked, motion is reduced and fonts are
 * loaded; anything that changes between runs (per-run emails, the dates
 * invitations expire) is masked. It also checks where focus lands when the
 * account sheet closes. Update the stored snapshots on purpose with
 * `npx playwright test tests/e2e/app-visual.spec.ts --update-snapshots`.
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { cleanUpCompany } from './helpers/cleanup.js';
import {
  seedPassword,
  seedSchool,
  type SeededSchool,
} from './helpers/seed-school.js';
import { enterTwoStepCode } from './helpers/two-step.js';

const widths = [360, 1280] as const;

async function signIn(
  browser: Browser,
  email: string,
  secret?: string,
): Promise<Page> {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  await page.goto('/');
  // A fresh browser context loads the app cold; give it time on a busy
  // machine before the first field is expected.
  await expect(page.getByLabel('Email address')).toBeVisible({
    timeout: 60_000,
  });
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(seedPassword);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  if (secret) await enterTwoStepCode(page, secret);
  await expect(
    page.getByRole('navigation', { name: 'Main navigation' }),
  ).toBeVisible();
  return page;
}

async function check(page: Page, name: string) {
  // Per-run values: emails carry the run's marker, invitations expire 48
  // hours after the run.
  const mask = [
    page.locator('.account-trigger-text small'),
    page.locator('.person-cell small'),
    page.locator('td[data-label="Email"]'),
    page.locator('td[data-label="Expires"]'),
  ];
  // No hover state from the last click.
  await page.mouse.move(0, 0);
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 360 ? 780 : 860 });
    await expect(
      page.getByRole('status').filter({ hasText: /^Loading/ }),
    ).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(200);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      `${name} scrolls sideways at ${width}px`,
    ).toBe(true);
    await expect(page).toHaveScreenshot(`${name}-${width}.png`, {
      fullPage: true,
      mask,
      maxDiffPixelRatio: 0.01,
    });
  }
}

test('signed-in screens look as designed', async ({ browser }) => {
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to seed and clean up.',
  );
  test.setTimeout(300_000);
  const created = { companyId: '', userIds: [] as string[] };
  try {
    const school: SeededSchool = await seedSchool(
      browser,
      `app-visual-${randomUUID().slice(0, 8)}`,
      created,
    );
    const owner = await signIn(browser, school.ownerEmail, school.secret);
    await owner.goto('/#People');
    await expect(
      owner.getByRole('button', { name: /Chipo Fixture/ }),
    ).toBeVisible();
    await check(owner, 'people');

    await owner.goto('/#Payroll');
    await owner
      .getByRole('button', { name: 'Open March 2026 payroll' })
      .click();
    await expect(
      owner.getByRole('button', { name: 'Approve payroll' }),
    ).toBeVisible();
    await check(owner, 'run-review');

    await owner.goto('/#Team');
    await expect(
      owner.getByText('Mulenga Fixture', { exact: true }),
    ).toBeVisible();
    await check(owner, 'team');

    // Dark is the same paper at night (tokens.css): the same screens in dark
    // keep the light layout, layer order and accent family.
    await owner.evaluate(() =>
      window.localStorage.setItem('zampayroll-theme', 'dark'),
    );
    await owner.goto('/#People');
    await owner.reload();
    await expect(
      owner.getByRole('button', { name: /Chipo Fixture/ }),
    ).toBeVisible();
    expect(
      await owner.evaluate(() => document.documentElement.dataset['theme']),
    ).toBe('dark');
    await check(owner, 'people-dark');
    await owner.goto('/#Payroll');
    await owner
      .getByRole('button', { name: 'Open March 2026 payroll' })
      .click();
    await expect(
      owner.getByRole('button', { name: 'Approve payroll' }),
    ).toBeVisible();
    await check(owner, 'run-review-dark');
    await owner.evaluate(() =>
      window.localStorage.setItem('zampayroll-theme', 'light'),
    );
    await owner.goto('/#Team');
    await owner.reload();
    await expect(
      owner.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();

    // Focus after the account sheet: Escape returns to the account button;
    // choosing a page leaves focus on that page's heading.
    const trigger = owner.getByRole('button', {
      name: /Account and settings/,
    });
    await trigger.focus();
    await owner.keyboard.press('Enter');
    const sheet = owner.getByRole('dialog', { name: 'Your account' });
    await expect(sheet).toBeVisible();
    await owner.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
    await owner.keyboard.press('Enter');
    await sheet.getByRole('button', { name: 'Password and sign-in' }).click();
    await expect(sheet).toBeHidden();
    const heading = owner.getByRole('heading', {
      level: 1,
      name: 'Password and sign-in',
    });
    await expect(heading).toBeFocused();
    // The dialog's close event arrives after navigation; focus must stay.
    await owner.waitForTimeout(300);
    await expect(heading).toBeFocused();

    const employee = await signIn(browser, school.employeeEmail);
    await expect(employee.getByText('Hello, Chipo.')).toBeVisible();
    await expect(
      employee.getByRole('heading', { name: 'Your pay for February 2026' }),
    ).toBeVisible();
    await check(employee, 'my-work');
    await employee.getByRole('button', { name: 'All payslips' }).click();
    await expect(
      employee.getByRole('heading', { name: 'Tax year 2026' }),
    ).toBeVisible();
    await check(employee, 'my-pay');
  } finally {
    if (created.companyId)
      await cleanUpCompany(created.companyId, created.userIds);
  }
});
