import { expect, type APIRequestContext, type Browser } from '@playwright/test';

import { testStatutoryConfiguration } from '../../../apps/api/test/helpers/test-statutory-configuration.js';
import { enrolTwoStepByApi } from './two-step.js';
import { registerWorkspace } from './register.js';

export const seedPassword = 'Correct horse battery staple 2026!';

/** Five fictional people with salaries; the same every run. */
const staff = [
  ['CFS-101', 'Chipo', 'Fixture', 'Bursar', '12000.00'],
  ['CFS-102', 'Bwalya', 'Sample', 'Teacher', '8400.00'],
  ['CFS-103', 'Mwansa', 'Example', 'Groundskeeper', '4250.50'],
  ['CFS-104', 'Natasha', 'Placeholder', 'Deputy Head', '15800.00'],
  ['CFS-105', 'Kondwani', 'Demo', 'Driver', '5100.00'],
] as const;

export interface SeededSchool {
  companyId: string;
  /** Users to remove afterwards (owner, teammate, employee). */
  userIds: string[];
  ownerEmail: string;
  employeeEmail: string;
  /** TOTP secret for the owner's two-step sign-in. */
  secret: string;
}

/**
 * A fictional school through the real API: five people, January and
 * February 2026 finalized, March 2026 calculated and waiting for approval,
 * a Payroll Manager who has joined, a pending Accountant invitation and an
 * employee login for Chipo Fixture (CFS-101). Remove it with cleanUpCompany
 * and the ids in `created`.
 */
export async function seedSchool(
  browser: Browser,
  marker: string,
  /** Filled in as records are created, so a failed seed can be cleaned up. */
  created: { companyId: string; userIds: string[] },
): Promise<SeededSchool> {
  const context = await browser.newContext();
  const request: APIRequestContext = context.request;
  const ownerEmail = `${marker}@example.com`;
  const registered = await registerWorkspace(request, {
    companyCode: marker,
    companyName: 'Chilanga Fixture School (sample)',
    displayName: 'Mutale Fixture',
    email: ownerEmail,
    password: seedPassword,
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const session = (await registered.json()) as {
    companies: { id: string }[];
    user: { id: string };
    csrfToken: string;
  };
  const seeded: SeededSchool = {
    companyId: session.companies[0]!.id,
    userIds: [session.user.id],
    ownerEmail,
    employeeEmail: `${marker}-chipo@example.com`,
    secret: '',
  };
  created.companyId = seeded.companyId;
  created.userIds = seeded.userIds;
  try {
    seeded.secret = await enrolTwoStepByApi(request, session.csrfToken);
    const base = `/api/companies/${seeded.companyId}`;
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
      { email: seeded.employeeEmail },
    );
    for (const [token, displayName, employeeNumber] of [
      [teammate['token'], 'Mulenga Fixture', undefined],
      [employeeInvite['token'], 'Chipo Fixture', 'CFS-101'],
    ] as const) {
      const joining = await browser.newContext();
      const joined = await joining.request.post('/api/auth/join-company', {
        data: {
          token,
          displayName,
          password: seedPassword,
          ...(employeeNumber ? { employeeNumber } : {}),
        },
      });
      expect(joined.ok(), await joined.text()).toBe(true);
      seeded.userIds.push(
        ((await joined.json()) as { user: { id: string } }).user.id,
      );
      await joining.close();
    }
    return seeded;
  } finally {
    await context.close();
  }
}
