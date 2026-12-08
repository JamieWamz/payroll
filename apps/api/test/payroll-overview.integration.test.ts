import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { employeeWorkbook, xlsx } from './helpers/employee-workbook.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

/**
 * Regression: the payroll overview's "missing salaries" count was a
 * correlated NOT EXISTS that PostgreSQL planned as nested loops for a newly
 * imported company (its statistics not yet analyzed), visiting every
 * employment and salary of the company once per employee. At 300 employees
 * it took 6.5 s and failed on the 5 s statement timeout with a 500. Here a
 * fresh company of 250 imported employees must get its overview within a
 * 1 s statement timeout (the old query needed about 4 s), with the right
 * count.
 */
describe.runIf(url && migrationUrl)('payroll overview at scale', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let address = 0;

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      DATABASE_STATEMENT_TIMEOUT_MS: '1000',
      NODE_ENV: 'test',
    });
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('counts missing salaries for a newly imported company quickly', async () => {
    const marker = `overview-${randomUUID().slice(0, 8)}`;
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Overview Fixture',
        displayName: 'Fixture Owner',
        email: `${marker}@example.com`,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registered.statusCode, registered.body).toBe(201);
    const companyId = registered.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    const headers = {
      cookie: registered.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      'x-csrf-token': registered.json<{ csrfToken: string }>().csrfToken,
    };
    const ok = async (
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      payload: Record<string, unknown> | Buffer | undefined,
      status: number,
      extra: Record<string, string> = {},
    ) => {
      const response = await app.inject({
        method,
        url: `/api/companies/${companyId}${path}`,
        headers: { ...headers, ...extra },
        remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
        ...(payload ? { payload } : {}),
      });
      expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(
        status,
      );
      return response;
    };

    let draft = (
      await ok(
        'POST',
        '/employee-imports',
        Buffer.from(employeeWorkbook(marker, 250)),
        201,
        { 'content-type': xlsx, 'x-import-file-name': 'overview.xlsx' },
      )
    ).json<{ draftId: string; revision: number; previewDigest: string }>();
    draft = (
      await ok(
        'PATCH',
        `/employee-imports/${draft.draftId}`,
        {
          expectedRevision: draft.revision,
          firstPayrollMonth: '2026-01',
          opening: {
            enabled: false,
            blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
          },
        },
        200,
      )
    ).json();
    await ok(
      'POST',
      `/employee-imports/${draft.draftId}/commit`,
      {
        expectedRevision: draft.revision,
        previewDigest: draft.previewDigest,
        confirmed: true,
      },
      201,
    );
    // One more active employee with an employment but no salary.
    await ok(
      'POST',
      '/employees',
      {
        employeeNumber: 'NO-SALARY-1',
        givenName: 'Unpaid',
        familyName: 'Fixture',
        employment: { positionTitle: 'Clerk', startsOn: '2026-01-01' },
      },
      201,
    );

    const overview = await ok('GET', '/payroll-overview', undefined, 200);
    expect(
      overview.json<{
        counts: { employees: number; missingSalaries: number };
      }>().counts,
    ).toMatchObject({ employees: 251, missingSalaries: 1 });
  });
});
