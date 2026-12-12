import { expect } from 'vitest';

import { testStatutoryConfiguration } from './test-statutory-configuration.js';

/**
 * Builds fictional payroll through the HTTP API, the way an operator would:
 * verified TEST rules, employees with pay and identifiers, and runs taken as
 * far as needed. Only synthetic values; the rules are the test fixture from
 * test-statutory-configuration.ts, never defaults.
 */
export type ApiCall = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  payload?: Record<string, unknown>,
) => Promise<{
  statusCode: number;
  body: string;
  json: <T = unknown>() => T;
}>;

async function expectStatus(
  call: ApiCall,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  payload: Record<string, unknown> | undefined,
  status: number,
) {
  const response = await call(method, path, payload);
  expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(
    status,
  );
  return response;
}

/** Employer identifiers and verified TEST rules for `year`. */
export async function preparePayrollCompany(
  call: ApiCall,
  year: string,
  /** Extra earning codes and their treatments (test values, not rules). */
  extraTreatments: Record<string, unknown> = {},
): Promise<{ configurationId: string }> {
  await expectStatus(
    call,
    'PUT',
    '/payroll-settings',
    {
      expectedVersion: 0,
      details: {
        tpin: '1000000000',
        napsaNumber: 'EMPLOYER-NAPSA',
        nhimaNumber: 'EMPLOYER-NHIMA',
      },
    },
    200,
  );
  const rules = testStatutoryConfiguration(`TEST-${year}`, year);
  const parameters = rules.parameters as Record<string, unknown> & {
    componentTreatments: Record<string, unknown>;
  };
  parameters.componentTreatments = {
    ...parameters.componentTreatments,
    HOUSING: { paye: 'taxable', napsa: 'included', nhima: 'excluded' },
    ...extraTreatments,
  };
  const configurationId = (
    await expectStatus(
      call,
      'POST',
      '/statutory-configurations',
      { ...rules, parameters },
      201,
    )
  ).json<{ id: string }>().id;
  await expectStatus(
    call,
    'POST',
    `/statutory-configurations/${configurationId}/verify`,
    { expectedRowVersion: 1, evidenceAttestation: true },
    200,
  );
  return { configurationId };
}

/** An employee with a monthly salary, a housing allowance and a loan. */
export async function addPaidEmployee(
  call: ApiCall,
  employee: {
    employeeNumber: string;
    givenName: string;
    familyName: string;
    salary: string;
    startsOn: string;
    /** Fictional; defaults to 0000000000. */
    accountNumber?: string;
    /** false leaves bank, branch and account blank. */
    bankDetails?: boolean;
  },
): Promise<{ employeeId: string }> {
  const created = (
    await expectStatus(
      call,
      'POST',
      '/employees',
      {
        employeeNumber: employee.employeeNumber,
        givenName: employee.givenName,
        familyName: employee.familyName,
        employment: { positionTitle: 'Teacher', startsOn: employee.startsOn },
      },
      201,
    )
  ).json<{ id: string; employment: { id: string } }>();
  const employment = `/employments/${created.employment.id}`;
  await expectStatus(
    call,
    'POST',
    `${employment}/salaries`,
    { amount: employee.salary, startsOn: employee.startsOn },
    201,
  );
  await expectStatus(
    call,
    'POST',
    `${employment}/components`,
    {
      code: 'HOUSING',
      name: 'Housing allowance',
      kind: 'allowance',
      amount: '1500.00',
      startsOn: employee.startsOn,
    },
    201,
  );
  await expectStatus(
    call,
    'POST',
    `${employment}/components`,
    {
      code: 'STAFF_LOAN',
      name: 'Staff loan repayment',
      kind: 'deduction',
      amount: '200.00',
      startsOn: employee.startsOn,
    },
    201,
  );
  await expectStatus(
    call,
    'PUT',
    `/employees/${created.id}/payroll-details`,
    {
      expectedVersion: 0,
      details: {
        tpin: `20000${employee.employeeNumber.replace(/\D/g, '').padStart(5, '0')}`,
        napsaNumber: `FIXTURE-NAPSA-${employee.employeeNumber}`,
        nhimaNumber: `FIXTURE-NHIMA-${employee.employeeNumber}`,
        ...(employee.bankDetails === false
          ? {}
          : {
              bankName: 'Fixture Bank',
              accountName: `${employee.givenName} ${employee.familyName}`,
              accountNumber: employee.accountNumber ?? '0000000000',
              branchCode: '001',
            }),
      },
    },
    200,
  );
  return { employeeId: created.id };
}

/**
 * A run for one calendar month, calculated and approved, and finalized
 * unless `finalize` is false.
 */
export async function runPayroll(
  call: ApiCall,
  run: {
    configurationId: string;
    code: string;
    startsOn: string;
    endsOn: string;
    employeeIds: string[];
    finalize?: boolean;
  },
): Promise<{ runId: string }> {
  const periodId = (
    await expectStatus(
      call,
      'POST',
      '/payroll-periods',
      {
        code: run.code,
        startsOn: run.startsOn,
        endsOn: run.endsOn,
        paymentDate: run.endsOn,
      },
      201,
    )
  ).json<{ id: string }>().id;
  const runId = (
    await expectStatus(
      call,
      'POST',
      '/payroll-runs',
      {
        payrollPeriodId: periodId,
        statutoryConfigurationId: run.configurationId,
        employeeIds: run.employeeIds,
      },
      201,
    )
  ).json<{ id: string }>().id;
  await expectStatus(
    call,
    'POST',
    `/payroll-runs/${runId}/calculate`,
    { expectedVersion: 1 },
    200,
  );
  await expectStatus(
    call,
    'POST',
    `/payroll-runs/${runId}/approve`,
    { expectedVersion: 2, confirmed: true },
    200,
  );
  if (run.finalize !== false)
    await expectStatus(
      call,
      'POST',
      `/payroll-runs/${runId}/finalize`,
      { expectedVersion: 3, confirmed: true },
      200,
    );
  return { runId };
}
