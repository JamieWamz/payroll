/*
 * UI audit screenshots (docs/ui-audit.md). Opt-in: runs only with
 * UI_AUDIT=1. Seeds fictional companies through the real API, captures each
 * screen at 360px and 1280px into
 * docs/screenshots/<prefix>-<screen>-<width>.jpg, then removes the data.
 * UI_AUDIT_PREFIX picks the prefix: "audit" (before) or "after".
 * UI_AUDIT_ONLY=account or UI_AUDIT_ONLY=app runs just one of the two
 * captures: the signed-out account screens, or the signed-in app
 * (<prefix>-app-<screen>-<width>.jpg).
 */
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from '@playwright/test';
import { Pool } from 'pg';

import { issueWorkspaceInvitation } from '../../apps/api/src/modules/identity-access/application/workspace-invitations.js';
import { testStatutoryConfiguration } from '../../apps/api/test/helpers/test-statutory-configuration.js';
import { cleanUpCompany } from './helpers/cleanup.js';
import { enrolTwoStepByApi, enterTwoStepCode } from './helpers/two-step.js';

const widths = [360, 1280] as const;
const prefix = process.env['UI_AUDIT_PREFIX'] ?? 'audit';
const outDir = join(process.cwd(), 'docs', 'screenshots');
const password = 'Correct horse battery staple 2026!';
test.use({ actionTimeout: 60_000 });

async function fresh(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  // Photos are decorative and come from a CDN; keep captures deterministic.
  await page.route('https://images.unsplash.com/**', (route) => route.abort());
  return page;
}

/** Screens that scroll sideways, recorded instead of failing the audit. */
const overflowing: string[] = [];

async function capture(page: Page, name: string, strict = true) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 360 ? 780 : 860 });
    await expect(page.getByText(/^Loading/)).toHaveCount(0, {
      timeout: 30_000,
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(250);
    const fits = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    if (strict)
      expect(fits, `${name} scrolls sideways at ${width}px`).toBe(true);
    else if (!fits) overflowing.push(`${name} at ${width}px`);
    await page.screenshot({
      path: join(outDir, `${prefix}-${name}-${width}.jpg`),
      fullPage: true,
      type: 'jpeg',
      quality: 80,
    });
  }
}

async function register(request: APIRequestContext, marker: string) {
  const response = await request.post('/api/auth/register', {
    data: {
      companyCode: marker,
      companyName: 'Chilanga Fixture School (sample)',
      displayName: 'Mutale Fixture',
      email: `${marker}@example.com`,
      password,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as {
    companies: { id: string }[];
    user: { id: string };
    csrfToken: string;
  };
}

const only = process.env['UI_AUDIT_ONLY'];

test('capture account screens for the UI audit', async ({ browser }) => {
  test.skip(
    process.env['UI_AUDIT'] !== '1' || only === 'app',
    'Set UI_AUDIT=1 to capture audit screenshots.',
  );
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to seed and clean up.',
  );
  test.setTimeout(900_000);
  await mkdir(outDir, { recursive: true });
  const marker = `ui-audit-${randomUUID().slice(0, 8)}`;
  const cleanups: { companyId: string; userIds: string[] }[] = [];
  const pool = new Pool({
    connectionString: process.env['TEST_DATABASE_MIGRATION_URL'],
    max: 1,
  });
  let workspaceInvitationId = '';
  try {
    // The owner and a company with one employee paid for two months.
    const owner = await fresh(browser);
    const session = await register(owner.request, marker);
    const ownerCleanup = {
      companyId: session.companies[0]!.id,
      userIds: [session.user.id],
    };
    cleanups.push(ownerCleanup);
    const secret = await enrolTwoStepByApi(owner.request, session.csrfToken);
    const base = `/api/companies/${ownerCleanup.companyId}`;
    const api = async (
      method: 'get' | 'post' | 'put',
      path: string,
      data?: unknown,
    ) => {
      const response = await owner.request[method](`${base}${path}`, {
        headers: { 'x-csrf-token': session.csrfToken },
        ...(data === undefined ? {} : { data }),
      });
      expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
      return (await response.json()) as Record<string, unknown>;
    };
    await api('put', '/payroll-settings', {
      expectedVersion: 0,
      details: {
        tpin: '1000000000',
        napsaNumber: 'SAMPLE-NAPSA',
        nhimaNumber: 'SAMPLE-NHIMA',
      },
    });
    const rules = await api(
      'post',
      '/statutory-configurations',
      testStatutoryConfiguration('SAMPLE-TEST-2026', '2026'),
    );
    await api(
      'post',
      `/statutory-configurations/${String(rules['id'])}/verify`,
      {
        expectedRowVersion: 1,
        evidenceAttestation: true,
      },
    );
    const people = [
      ['CFS-101', 'Chipo', 'Fixture', 'Bursar', '12000.00'],
      ['CFS-102', 'Bwalya', 'Sample', 'Teacher', '8400.00'],
      ['CFS-103', 'Mwansa', 'Example', 'Groundskeeper', '4250.50'],
    ] as const;
    const employeeIds: string[] = [];
    for (const [number, given, family, title, salary] of people) {
      const employee = (await api('post', '/employees', {
        employeeNumber: number,
        givenName: given,
        familyName: family,
        employment: { positionTitle: title, startsOn: '2026-01-01' },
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
          napsaNumber: `SAMPLE-N-${number}`,
          nhimaNumber: `SAMPLE-H-${number}`,
        },
      });
    }
    for (const [code, startsOn, endsOn] of [
      ['2026-01', '2026-01-01', '2026-01-31'],
      ['2026-02', '2026-02-01', '2026-02-28'],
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
        employeeIds,
      });
      const path = `/payroll-runs/${String(run['id'])}`;
      await api('post', `${path}/calculate`, { expectedVersion: 1 });
      await api('post', `${path}/approve`, {
        expectedVersion: 2,
        confirmed: true,
      });
      await api('post', `${path}/finalize`, {
        expectedVersion: 3,
        confirmed: true,
      });
    }
    const staffInvite = await api('post', '/team/invitations', {
      email: `${marker}-payroll@example.com`,
      role: 'payroll-manager',
    });
    const employeeInvite = await api(
      'post',
      `/employees/${employeeIds[0]!}/invitations`,
      { email: `${marker}-chipo@example.com` },
    );
    await api('post', '/team/invitations', {
      email: `${marker}-accounts@example.com`,
      role: 'accountant',
    });
    const workspace = await issueWorkspaceInvitation(pool, {
      email: `${marker}-new-owner@example.com`,
      companyCode: `${marker}-new`,
      companyName: 'Mansa Fixture Traders (sample)',
      operator: 'UI audit',
    });
    workspaceInvitationId = workspace.id;

    // Signed-out screens.
    const visitor = await fresh(browser);
    await visitor.goto('/');
    await expect(
      visitor.getByRole('heading', { name: 'Welcome back.' }),
    ).toBeVisible();
    await capture(visitor, 'sign-in');
    await visitor
      .getByRole('button', { name: 'Create your workspace' })
      .click();
    await capture(visitor, 'sign-up');
    await visitor.getByRole('button', { name: 'Sign in', exact: true }).click();
    await visitor.getByRole('button', { name: 'Forgot password?' }).click();
    await capture(visitor, 'forgot-password');
    await visitor.goto(`/#reset=${'A'.repeat(43)}`);
    await expect(
      visitor.getByRole('heading', { name: 'Choose a new password.' }),
    ).toBeVisible();
    await capture(visitor, 'reset-password');
    await visitor.goto(`/#workspace-invite=${workspace.token}`);
    await expect(visitor.getByLabel('Your name')).toBeVisible();
    await capture(visitor, 'workspace-invitation');
    await visitor.goto(`/#invite=${String(staffInvite['token'])}`);
    await expect(visitor.getByLabel('Your name')).toBeVisible();
    await capture(visitor, 'join-staff');
    await visitor.goto(`/#invite=${String(employeeInvite['token'])}`);
    await expect(visitor.getByLabel('Your employee number')).toBeVisible();
    await capture(visitor, 'join-employee');

    // Two-step setup, for a second owner who hasn't set it up yet.
    const newcomer = await fresh(browser);
    const second = await register(newcomer.request, `${marker}-b`);
    cleanups.push({
      companyId: second.companies[0]!.id,
      userIds: [second.user.id],
    });
    await newcomer.goto('/');
    await expect(
      newcomer.getByRole('heading', { name: 'Turn on two-step sign-in.' }),
    ).toBeVisible();
    await capture(newcomer, 'two-step-start');
    await newcomer
      .getByRole('button', { name: 'Set up my authenticator app' })
      .click();
    await expect(newcomer.getByLabel('Setup key')).toBeVisible();
    // The key is a secret: blank it in the screenshot.
    await newcomer.getByLabel('Setup key').evaluate((element) => {
      element.textContent = 'ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567';
    });
    await capture(newcomer, 'two-step-setup');

    // The owner signs in through the page and enters a code.
    await visitor.goto('/');
    await visitor.getByLabel('Email address').fill(`${marker}@example.com`);
    await visitor.getByLabel('Password', { exact: true }).fill(password);
    await visitor.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      visitor.getByRole('heading', { name: 'Enter your code.' }),
    ).toBeVisible();
    await capture(visitor, 'two-step-code');
    await enterTwoStepCode(visitor, secret);
    await expect(
      visitor.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    for (const [hash, name, heading] of [
      ['Team', 'team', 'Team'],
      ['People', 'people', 'People'],
      ['Settings', 'settings', 'Company'],
      ['Security', 'security', 'Password and sign-in'],
      ['Notifications', 'notifications', 'Notifications'],
    ] as const) {
      await visitor.goto(`/#${hash}`);
      await expect(
        visitor.getByRole('heading', { level: 1, name: heading }),
      ).toBeVisible();
      await capture(visitor, name);
    }
    await visitor.goto('/#People');
    await visitor.getByRole('button', { name: /Chipo Fixture/ }).click();
    await expect(
      visitor.getByRole('heading', { name: 'Personal information' }),
    ).toBeVisible();
    await capture(visitor, 'employee-profile');
    await visitor.setViewportSize({ width: 360, height: 780 });
    await visitor.getByRole('button', { name: 'Account and settings' }).click();
    await visitor.waitForTimeout(300);
    await visitor.screenshot({
      path: join(outDir, `${prefix}-account-menu-360.jpg`),
      type: 'jpeg',
      quality: 80,
    });

    // The employee joins, then reads their payslips on My Work.
    const employee = await fresh(browser);
    await employee.goto('/');
    const joined = await employee.request.post('/api/auth/join-company', {
      data: {
        token: employeeInvite['token'],
        displayName: 'Chipo Fixture',
        employeeNumber: 'CFS-101',
        password,
      },
    });
    expect(joined.ok(), await joined.text()).toBe(true);
    ownerCleanup.userIds.push(
      ((await joined.json()) as { user: { id: string } }).user.id,
    );
    await employee.goto('/');
    await expect(
      employee.getByRole('heading', { name: 'Hello, Chipo Fixture' }),
    ).toBeVisible();
    await expect(employee.getByText('February 2026').first()).toBeVisible();
    await capture(employee, 'my-work');
    await employee
      .getByRole('button', { name: /February 2026/ })
      .last()
      .click();
    await expect(
      employee.getByRole('heading', { name: 'February 2026 payslip' }),
    ).toBeVisible();
    await capture(employee, 'payslip');
  } finally {
    if (workspaceInvitationId) {
      await pool.query(
        'DELETE FROM app.workspace_invitation_events WHERE invitation_id = $1',
        [workspaceInvitationId],
      );
      await pool.query('DELETE FROM app.workspace_invitations WHERE id = $1', [
        workspaceInvitationId,
      ]);
    }
    await pool.end();
    for (const { companyId, userIds } of cleanups)
      await cleanUpCompany(companyId, userIds);
  }
});

/*
 * Signed-in screens. A fictional school with five people, two finalized
 * months, a calculated March draft, a Payroll Manager teammate who has
 * joined, and an employee login. Screens that scroll sideways at 360px are
 * listed in the test output (and the audit) rather than failing the "before"
 * capture; the "after" capture fails on them.
 */
test('capture signed-in app screens for the UI audit', async ({ browser }) => {
  test.skip(
    process.env['UI_AUDIT'] !== '1' || only === 'account',
    'Set UI_AUDIT=1 to capture audit screenshots.',
  );
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to seed and clean up.',
  );
  test.setTimeout(900_000);
  await mkdir(outDir, { recursive: true });
  const strict = prefix !== 'audit';
  const marker = `ui-app-${randomUUID().slice(0, 8)}`;
  let cleanup: { companyId: string; userIds: string[] } | undefined;
  try {
    const owner = await fresh(browser);
    const session = await register(owner.request, marker);
    cleanup = {
      companyId: session.companies[0]!.id,
      userIds: [session.user.id],
    };
    const secret = await enrolTwoStepByApi(owner.request, session.csrfToken);
    const base = `/api/companies/${cleanup.companyId}`;
    const api = async (
      method: 'get' | 'post' | 'put',
      path: string,
      data?: unknown,
    ) => {
      const response = await owner.request[method](`${base}${path}`, {
        headers: { 'x-csrf-token': session.csrfToken },
        ...(data === undefined ? {} : { data }),
      });
      expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
      return (await response.json()) as Record<string, unknown>;
    };
    await api('put', '/payroll-settings', {
      expectedVersion: 0,
      details: {
        tpin: '1000000000',
        napsaNumber: 'SAMPLE-NAPSA',
        nhimaNumber: 'SAMPLE-NHIMA',
      },
    });
    const rules = await api(
      'post',
      '/statutory-configurations',
      testStatutoryConfiguration('SAMPLE-TEST-2026', '2026'),
    );
    await api(
      'post',
      `/statutory-configurations/${String(rules['id'])}/verify`,
      { expectedRowVersion: 1, evidenceAttestation: true },
    );
    const staff = [
      ['CFS-101', 'Chipo', 'Fixture', 'Bursar', '12000.00'],
      ['CFS-102', 'Bwalya', 'Sample', 'Teacher', '8400.00'],
      ['CFS-103', 'Mwansa', 'Example', 'Groundskeeper', '4250.50'],
      ['CFS-104', 'Natasha', 'Placeholder', 'Deputy Head', '15800.00'],
      ['CFS-105', 'Kondwani', 'Demo', 'Driver', '5100.00'],
    ] as const;
    const employeeIds: string[] = [];
    for (const [number, given, family, title, salary] of staff) {
      const employee = (await api('post', '/employees', {
        employeeNumber: number,
        givenName: given,
        familyName: family,
        employment: { positionTitle: title, startsOn: '2026-01-01' },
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
          napsaNumber: `SAMPLE-N-${number}`,
          nhimaNumber: `SAMPLE-H-${number}`,
        },
      });
    }
    for (const [code, startsOn, endsOn, finalize] of [
      ['2026-01', '2026-01-01', '2026-01-31', true],
      ['2026-02', '2026-02-01', '2026-02-28', true],
      ['2026-03', '2026-03-01', '2026-03-31', false],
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
        employeeIds,
      });
      const path = `/payroll-runs/${String(run['id'])}`;
      await api('post', `${path}/calculate`, { expectedVersion: 1 });
      if (!finalize) continue;
      await api('post', `${path}/approve`, {
        expectedVersion: 2,
        confirmed: true,
      });
      await api('post', `${path}/finalize`, {
        expectedVersion: 3,
        confirmed: true,
      });
    }
    // A teammate who has joined, one pending invitation, an employee login.
    const teammate = await api('post', '/team/invitations', {
      email: `${marker}-payroll@example.com`,
      role: 'payroll-manager',
    });
    await api('post', '/team/invitations', {
      email: `${marker}-accounts@example.com`,
      role: 'accountant',
    });
    const employeeInvite = await api(
      'post',
      `/employees/${employeeIds[0]!}/invitations`,
      { email: `${marker}-chipo@example.com` },
    );
    for (const [token, displayName, employeeNumber] of [
      [teammate['token'], 'Mulenga Fixture', undefined],
      [employeeInvite['token'], 'Chipo Fixture', 'CFS-101'],
    ] as const) {
      const joining = await fresh(browser);
      const joined = await joining.request.post('/api/auth/join-company', {
        data: {
          token,
          displayName,
          password,
          ...(employeeNumber ? { employeeNumber } : {}),
        },
      });
      expect(joined.ok(), await joined.text()).toBe(true);
      cleanup.userIds.push(
        ((await joined.json()) as { user: { id: string } }).user.id,
      );
      await joining.context().close();
    }

    // The owner signs in.
    const page = await fresh(browser);
    await page.goto('/');
    await page.getByLabel('Email address').fill(`${marker}@example.com`);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await enterTwoStepCode(page, secret);
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    for (const [hash, name, heading] of [
      ['Overview', 'overview', 'Overview'],
      ['People', 'people', 'People'],
      ['Payroll', 'payroll', 'Payroll runs'],
      ['Payroll periods', 'pay-schedule', 'Pay schedule'],
      ['Reports', 'reports', 'Documents'],
      ['Settings', 'settings', 'Company'],
      ['Statutory rules', 'statutory-rules', 'Statutory rules'],
      ['Team', 'team', 'Team'],
      ['Security', 'security', 'Password and sign-in'],
      ['Notifications', 'notifications', 'Notifications'],
    ] as const) {
      await page.goto(`/#${encodeURIComponent(hash)}`);
      await expect(
        page.getByRole('heading', { level: 1, name: heading, exact: true }),
      ).toBeVisible();
      await capture(page, `app-${name}`, strict);
    }
    await page.goto('/#People');
    await page.getByRole('button', { name: /Chipo Fixture/ }).click();
    await expect(
      page.getByRole('heading', { name: 'Personal information' }),
    ).toBeVisible();
    await capture(page, 'app-employee-profile', strict);
    await page.goto('/#Payroll');
    await page
      .getByRole('button', { name: 'Open February 2026 payroll' })
      .click();
    await expect(
      page.getByText('Payroll finalized', { exact: true }),
    ).toBeVisible();
    await capture(page, 'app-run-finalized', strict);
    await page.goto('/#Overview');
    await page.goto('/#Payroll');
    await page.getByRole('button', { name: 'Open March 2026 payroll' }).click();
    await expect(
      page.getByRole('button', { name: 'Approve payroll' }),
    ).toBeVisible();
    await capture(page, 'app-run-review', strict);
    // The account menu, at both widths.
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 360 ? 780 : 860 });
      const trigger = page.getByRole('button', {
        name: /Account and settings/,
      });
      if (await trigger.isVisible()) {
        await trigger.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: join(outDir, `${prefix}-app-account-menu-${width}.jpg`),
          type: 'jpeg',
          quality: 80,
        });
        await page.keyboard.press('Escape');
      }
    }

    // The employee's own view.
    const employee = await fresh(browser);
    await employee.goto('/');
    await employee
      .getByLabel('Email address')
      .fill(`${marker}-chipo@example.com`);
    await employee.getByLabel('Password', { exact: true }).fill(password);
    await employee
      .getByRole('button', { name: 'Sign in', exact: true })
      .click();
    await expect(
      employee.getByRole('heading', { name: 'Hello, Chipo Fixture' }),
    ).toBeVisible();
    await expect(employee.getByText('February 2026').first()).toBeVisible();
    await capture(employee, 'app-my-work', strict);
    await employee
      .getByRole('button', { name: /February 2026/ })
      .last()
      .click();
    await expect(
      employee.getByRole('heading', { name: 'February 2026 payslip' }),
    ).toBeVisible();
    await capture(employee, 'app-payslip', strict);
    if (overflowing.length)
      console.info(`Scrolls sideways: ${overflowing.join('; ')}`);
  } finally {
    if (cleanup) await cleanUpCompany(cleanup.companyId, cleanup.userIds);
  }
});
