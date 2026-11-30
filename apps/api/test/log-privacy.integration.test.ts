import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createLoggerOptions } from '../src/config/logger.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  addPaidEmployee,
  preparePayrollCompany,
  runPayroll,
  type ApiCall,
} from './helpers/payroll-fixture.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

/**
 * Operational logs carry no personal data. The production logger options and
 * request logging capture everything the API writes at trace level while it
 * handles a failed sign-in, a password reset, an employee with NRC, TPIN and
 * bank details, and a payslip PDF. None of the fictional values may appear.
 */
describe.runIf(url && migrationUrl)('log privacy', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const chunks: string[] = [];
  const marker = `logpriv-${randomUUID().slice(0, 8)}`;
  const email = `${marker}@example.com`;
  const password = 'Correct horse battery staple 2026!';
  const wrongPassword = 'Quietly wrong lantern password 77';
  const details = {
    nrc: '424242/42/1',
    tpin: '4242424242',
    napsaNumber: 'LOGPRIV-NAPSA-4242',
    nhimaNumber: 'LOGPRIV-NHIMA-4242',
    bankName: 'Quillfeather Fixture Bank',
    accountName: 'Zebedee Quillfeather',
    accountNumber: '4242000011112222',
    branchCode: '042',
    bankCode: '',
  };
  let address = 0;
  const nextAddress = () => `203.0.113.${(address++ % 250) + 1}`;
  let companyId = '';
  let session = { cookie: '', csrf: '' };
  let employeeId = '';
  let runId = '';

  const call: ApiCall = (method, path, payload) =>
    app.inject({
      method,
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
      remoteAddress: nextAddress(),
      ...(payload ? { payload } : {}),
    });

  const written = () => chunks.join('');
  const lines = () =>
    written()
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      NODE_ENV: 'test',
    });
    const options = createLoggerOptions(environment);
    if (options === false) throw new Error('Expected logging enabled');
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
      requestLogging: true,
      logger: {
        ...options,
        level: 'trace',
        stream: new Writable({
          write(chunk, _encoding, done) {
            chunks.push(String(chunk));
            done();
          },
        }),
      },
    });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: nextAddress(),
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Log Privacy Fixture',
        displayName: 'Zebedee Quillfeather',
        email,
        password,
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    companyId = registration.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    session = {
      cookie: registration.cookies
        .map((c) => `${c.name}=${c.value}`)
        .join('; '),
      csrf: registration.json<{ csrfToken: string }>().csrfToken,
    };
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  it('keeps sign-in failures, password resets, identifiers and payslips out of the logs', async () => {
    const failedSignIn = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: nextAddress(),
      payload: { email, password: wrongPassword },
    });
    expect(failedSignIn.statusCode).toBe(401);

    const malformedSignIn = await app.inject({
      method: 'POST',
      url: `/api/auth/login?email=${encodeURIComponent(email)}`,
      remoteAddress: nextAddress(),
      headers: { 'content-type': 'application/json' },
      payload: `{"email":"${email}","password":"${wrongPassword}"`,
    });
    expect(malformedSignIn.statusCode).toBe(400);

    const reset = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset',
      remoteAddress: nextAddress(),
      payload: { email },
    });
    expect(reset.statusCode).toBe(202);
    const badToken = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/complete',
      remoteAddress: nextAddress(),
      payload: { token: 'not-a-real-token', password: wrongPassword },
    });
    expect(badToken.statusCode).toBe(400);

    const { configurationId } = await preparePayrollCompany(call, '2026');
    employeeId = (
      await addPaidEmployee(call, {
        employeeNumber: 'LP-001',
        givenName: 'Zebedee',
        familyName: 'Quillfeather',
        salary: '12345.67',
        startsOn: '2026-01-01',
      })
    ).employeeId;
    const saved = await call(
      'PUT',
      `/employees/${employeeId}/payroll-details`,
      { expectedVersion: 1, details },
    );
    expect(saved.statusCode, saved.body).toBe(200);
    const rejected = await call(
      'PUT',
      `/employees/${employeeId}/payroll-details`,
      { expectedVersion: 2, details: { ...details, tpin: '42' } },
    );
    expect(rejected.statusCode).toBe(400);
    const viewed = await call(
      'GET',
      `/employees/${employeeId}/payroll-details`,
    );
    expect(viewed.statusCode).toBe(200);
    const search = await call(
      'GET',
      `/employees?search=${encodeURIComponent(details.nrc)}`,
    );
    expect(search.statusCode).toBeLessThan(500);

    runId = (
      await runPayroll(call, {
        configurationId,
        code: 'JAN-2026',
        startsOn: '2026-01-01',
        endsOn: '2026-01-31',
        employeeIds: [employeeId],
      })
    ).runId;
    const pdf = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/payroll-runs/${runId}/documents/payslips?employeeId=${employeeId}`,
      headers: { cookie: session.cookie },
      remoteAddress: nextAddress(),
    });
    expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    const output = written();
    for (const value of [
      email,
      marker,
      password,
      wrongPassword,
      'not-a-real-token',
      details.nrc,
      encodeURIComponent(details.nrc),
      details.tpin,
      details.napsaNumber,
      details.nhimaNumber,
      details.accountNumber,
      details.bankName,
      'Zebedee',
      'Quillfeather',
      '12345.67',
      companyId,
      employeeId,
      runId,
      session.csrf,
      'zampayroll_session',
    ])
      expect(output, value).not.toContain(value);

    // The capture is not vacuous: each request left one completed line with
    // only the safe fields, and failures only their category.
    const completed = lines().filter((l) => l['msg'] === 'Request completed');
    expect(completed.length).toBeGreaterThan(15);
    for (const line of completed)
      expect(Object.keys(line).sort()).toEqual(
        [
          'durationMs',
          'hostname',
          'level',
          'method',
          'msg',
          'pid',
          'reqId',
          'route',
          'statusCode',
          'time',
        ].sort(),
      );
    expect(completed.map((l) => l['route'])).toEqual(
      expect.arrayContaining([
        '/api/auth/login',
        '/api/auth/password-reset',
        '/api/companies/:companyId/employees/:employeeId/payroll-details',
        '/api/companies/:companyId/payroll-runs/:runId/documents/:kind',
      ]),
    );
    const failures = lines().filter((l) => l['msg'] === 'Request failed');
    expect(failures.length).toBeGreaterThanOrEqual(3);
    for (const line of failures)
      expect(Object.keys(line['failure'] as object).sort()).toEqual(
        expect.arrayContaining(['type']),
      );
  }, 120_000);
});
