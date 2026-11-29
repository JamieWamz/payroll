/*
 * Review screenshots for the UI redesign (docs/ui-redesign.md §9).
 * Runs only with SCREENSHOTS=1 (npm run screenshots). Seeds a synthetic
 * company through the real API, captures each area at 360/768/1280px into
 * docs/screenshots, checks for sideways scrolling, then removes the data.
 */
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '@playwright/test';
import { Pool } from 'pg';
import { messyPayrollWorkbook } from '../../apps/api/test/fixtures/import/build-workbooks.js';
import { testStatutoryConfiguration } from '../../apps/api/test/helpers/test-statutory-configuration.js';

const widths = [360, 768, 1280] as const;
// Screenshot runs share the machine with the dev servers; allow slow frames.
test.use({ actionTimeout: 60_000 });
const step = process.env['SCREENSHOT_STEP'] ?? 'step1';
const outDir = join(process.cwd(), 'docs', 'screenshots');

async function seed(request: APIRequestContext, marker: string) {
  const registration = await request.post('/api/auth/register', {
    data: {
      companyCode: marker,
      companyName: 'Kafue Valley Academy (sample)',
      displayName: 'Natasha Mwale',
      email: `${marker}@example.com`,
      password: 'Correct horse battery staple 2026!',
    },
  });
  expect(registration.status(), await registration.text()).toBe(201);
  const session = (await registration.json()) as {
    companies: { id: string }[];
    user: { id: string };
    csrfToken: string;
  };
  const api = `/api/companies/${session.companies[0]!.id}`;
  const headers = { 'x-csrf-token': session.csrfToken };
  const ok = async (
    response: Awaited<ReturnType<APIRequestContext['post']>>,
  ) => {
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };

  await ok(
    await request.put(`${api}/payroll-settings`, {
      headers,
      data: {
        expectedVersion: 0,
        details: {
          tpin: '1000000000',
          napsaNumber: 'SAMPLE-NAPSA',
          nhimaNumber: 'SAMPLE-NHIMA',
        },
      },
    }),
  );
  let draft = await ok(
    await request.post(`${api}/employee-imports`, {
      headers: {
        ...headers,
        'content-type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'x-import-file-name': 'staff.xlsx',
      },
      data: Buffer.from(messyPayrollWorkbook(14)),
    }),
  );
  draft = await ok(
    await request.patch(`${api}/employee-imports/${draft.draftId}`, {
      headers,
      data: { expectedRevision: draft.revision, firstPayrollMonth: '2025-01' },
    }),
  );
  await ok(
    await request.post(`${api}/employee-imports/${draft.draftId}/commit`, {
      headers,
      data: {
        expectedRevision: draft.revision,
        previewDigest: draft.previewDigest,
        confirmed: true,
      },
    }),
  );
  const config = await ok(
    await request.post(`${api}/statutory-configurations`, {
      headers,
      data: testStatutoryConfiguration('SAMPLE-TEST-2025', '2025'),
    }),
  );
  await ok(
    await request.post(`${api}/statutory-configurations/${config.id}/verify`, {
      headers,
      data: { expectedRowVersion: 1, evidenceAttestation: true },
    }),
  );
  const employees = await ok(await request.get(`${api}/employees?limit=100`));
  // Finalization needs NAPSA and NHIMA numbers; add synthetic ones.
  for (const [index, employee] of (
    employees.items as { id: string }[]
  ).entries()) {
    const path = `${api}/employees/${employee.id}/payroll-details`;
    const current = await ok(await request.get(path));
    await ok(
      await request.put(path, {
        headers,
        data: {
          expectedVersion: current.version,
          details: {
            ...current.details,
            napsaNumber: `SAMPLE-N${index + 1}`,
            nhimaNumber: `SAMPLE-H${index + 1}`,
          },
        },
      }),
    );
  }
  for (const month of ['01', '02']) {
    const end = month === '01' ? '31' : '28';
    const period = await ok(
      await request.post(`${api}/payroll-periods`, {
        headers,
        data: {
          code: `2025-${month}`,
          startsOn: `2025-${month}-01`,
          endsOn: `2025-${month}-${end}`,
          paymentDate: `2025-${month}-${end}`,
        },
      }),
    );
    if (month === '02') break; // leave February open for "Run payroll"
    const run = await ok(
      await request.post(`${api}/payroll-runs`, {
        headers,
        data: {
          payrollPeriodId: period.id,
          statutoryConfigurationId: config.id,
          employeeIds: (employees.items as { id: string }[]).map((e) => e.id),
        },
      }),
    );
    let version = (await ok(await request.get(`${api}/payroll-runs/${run.id}`)))
      .version as number;
    for (const action of ['calculate', 'approve', 'finalize'] as const) {
      const result = await ok(
        await request.post(`${api}/payroll-runs/${run.id}/${action}`, {
          headers,
          data: {
            expectedVersion: version,
            ...(action === 'calculate' ? {} : { confirmed: true }),
          },
        }),
      );
      version =
        (result.version as number | undefined) ??
        (await ok(await request.get(`${api}/payroll-runs/${run.id}`))).version;
    }
  }
  return { companyId: session.companies[0]!.id, userId: session.user.id };
}

async function capture(page: Page, name: string) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 360 ? 740 : 900 });
    await page
      .waitForLoadState('networkidle', { timeout: 30_000 })
      .catch(() => undefined);
    // A hint only (a stalled request must not hang the run); the waits below
    // are the real conditions. networkidle also resolves at once after the
    // first load, so wait for lazy pages and their records to finish loading.
    await expect(page.getByText('Loading company records…')).toHaveCount(0, {
      timeout: 30_000,
    });
    // Decorative CDN photos on screen have loaded or fallen back, then
    // decoded at this size and finished fading in.
    await expect(
      page.locator('.photo[data-photo-state="loading"]:visible'),
    ).toHaveCount(0, { timeout: 90_000 });
    // Bounded: a stalled CDN fails the wait above, never hangs the run here.
    await page
      .locator('.photo:visible img')
      .evaluateAll((images: HTMLImageElement[]) =>
        Promise.race([
          Promise.all(
            images.map((image) => image.decode().catch(() => undefined)),
          ),
          new Promise((resolve) => setTimeout(resolve, 10_000)),
        ]),
      );
    // Single photos and the slideshow's current photo have finished fading in.
    await expect
      .poll(() =>
        page.locator('.photo:visible').evaluateAll((frames) =>
          frames.every((frame) => {
            const shown =
              frame.querySelector('.slide[data-slide="current"]') ??
              frame.querySelector('.photo-image');
            return !shown || getComputedStyle(shown).opacity === '1';
          }),
        ),
      )
      .toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      `${name} scrolls sideways at ${width}px`,
    ).toBe(true);
    await page.screenshot({
      path: join(outDir, `${step}-${name}-${width}.jpg`),
      fullPage: true,
      type: 'jpeg',
      quality: 80,
    });
  }
}

/** Sign-in (light and dark) and sign-up; images never block navigation. */
async function captureAccessScreens(page: Page) {
  await mkdir(outDir, { recursive: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await capture(page, 'sign-in');
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await capture(page, 'sign-in-dark');
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await page.getByRole('button', { name: 'Create your workspace' }).click();
  await capture(page, 'sign-up');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function openSection(page: Page, area: string, section?: string) {
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: area })
    .click();
  if (section)
    await page.getByRole('button', { name: section, exact: true }).click();
}

// The screens with photography only, for a lighter run on a busy machine:
// SCREENSHOTS=1 npx playwright test tests/e2e/screenshots.spec.ts -g photo
test('capture photo screens', async ({ page }) => {
  test.skip(
    process.env['SCREENSHOTS'] !== '1',
    'Set SCREENSHOTS=1 to capture review screenshots.',
  );
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up.',
  );
  test.setTimeout(600_000);
  await captureAccessScreens(page);

  const marker = `shots-${randomUUID().slice(0, 8)}`;
  const registration = await page.request.post('/api/auth/register', {
    data: {
      companyCode: marker,
      companyName: 'Kafue Valley Academy (sample)',
      displayName: 'Natasha Mwale',
      email: `${marker}@example.com`,
      password: 'Correct horse battery staple 2026!',
    },
  });
  expect(registration.status(), await registration.text()).toBe(201);
  const session = (await registration.json()) as {
    companies: { id: string }[];
    user: { id: string };
  };
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await openSection(page, 'Overview', 'Get set up');
    await capture(page, 'setup');
    await openSection(page, 'Settings', 'About ZamPayroll');
    await capture(page, 'about');
  } finally {
    await cleanUp(session.companies[0]!.id, [session.user.id]);
  }
});

test('capture redesign screenshots', async ({ page }) => {
  test.skip(
    process.env['SCREENSHOTS'] !== '1',
    'Set SCREENSHOTS=1 to capture review screenshots.',
  );
  test.skip(
    !process.env['TEST_DATABASE_MIGRATION_URL'],
    'A migration connection is required to clean up.',
  );
  test.setTimeout(600_000);
  await captureAccessScreens(page);

  const marker = `shots-${randomUUID().slice(0, 8)}`;
  const seeded = await seed(page.request, marker);
  try {
    const open = async (area: string, section?: string) => {
      await page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name: area })
        .click();
      if (section)
        await page.getByRole('button', { name: section, exact: true }).click();
      await page.waitForLoadState('networkidle');
    };
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await capture(page, 'overview');
    await open('Overview', 'Get set up');
    await capture(page, 'setup');
    await open('People');
    await capture(page, 'people');
    await open('Payroll');
    await capture(page, 'payroll');
    await page
      .getByRole('button', { name: 'Open January 2025 payroll' })
      .click();
    await expect(
      page.getByRole('heading', { name: 'January 2025 payroll' }),
    ).toBeVisible();
    await capture(page, 'payroll-run');
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 360 ? 740 : 900 });
      await page
        .getByRole('button', { name: /^Explain net pay for / })
        .first()
        .click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.waitForTimeout(300); // let the sheet finish opening
      await page.screenshot({
        path: join(outDir, `${step}-explain-net-pay-${width}.jpg`),
        type: 'jpeg',
        quality: 80,
      });
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Close' })
        .click();
    }
    await page.getByRole('button', { name: 'Back to payroll runs' }).click();
    await page
      .getByRole('button', { name: 'Run payroll', exact: true })
      .click();
    await expect(page.getByLabel('Month', { exact: true })).toBeVisible();
    await capture(page, 'payroll-prepare');
    await open('Reports');
    await capture(page, 'reports');
    await open('Settings', 'About ZamPayroll');
    await capture(page, 'about');
  } finally {
    await cleanUp(seeded.companyId, [seeded.userId]);
  }
});

async function cleanUp(companyId: string, userIds: string[]) {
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
      'company_invitations',
      'company_memberships',
      'roles',
    ])
      await client.query(`DELETE FROM app.${table} WHERE company_id = $1`, [
        companyId,
      ]);
    await client.query(
      'DELETE FROM app.audit_events WHERE actor_user_account_id = ANY($1::uuid[])',
      [userIds],
    );
    for (const table of ['sessions', 'password_credentials'])
      await client.query(
        `DELETE FROM app.${table} WHERE user_account_id = ANY($1::uuid[])`,
        [userIds],
      );
    await client.query('DELETE FROM app.companies WHERE id = $1', [companyId]);
    await client.query(
      'DELETE FROM app.user_accounts WHERE id = ANY($1::uuid[])',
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
