import { createHash } from 'node:crypto';
import type { TenantTransaction } from '../../../infrastructure/database.js';
import { ApiError } from '../../../routes/api-error.js';
import type { DataKeyring } from '../../../shared/security/data-encryption.js';
import {
  isSealed,
  openDetails,
  sealedFields,
} from '../../../shared/security/sensitive-fields.js';
import {
  employeePayrollDetailsSchema,
  type EmployeePayrollDetails,
} from '../../../routes/payroll-details.js';
import { parseEntityId } from '../../../shared/domain/entity-id.js';
import { parseLocalDate } from '../../../shared/domain/local-date.js';
import {
  moneyFromMinorUnits,
  parseCurrencyCode,
  parseDecimalMoney,
  type Money,
} from '../../../shared/domain/money.js';
import type { PayrollRun } from '../domain/payroll-run.js';
import {
  countDays,
  defaultProrationMethod,
  parseProrationMethod,
  prorate,
  uncoveredRanges,
  type ProrationMethod,
  type ProrationResult,
} from '../domain/proration.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import type {
  PayrollCalculationInput,
  PayrollCalculationOutcome,
  CalculationVersion,
  ConfigurationVersion,
  RoundingPolicyIdentifier,
} from '../calculation/types.js';

export const money = (value: bigint): Money =>
  moneyFromMinorUnits(value, parseCurrencyCode('ZMW'), 2);
export function encode(value: unknown): string {
  return JSON.stringify(value, (_, nested: unknown) =>
    typeof nested === 'bigint' ? nested.toString() : nested,
  );
}
export function decode<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value), (key, nested: unknown) =>
    key === 'minorUnits' && typeof nested === 'string'
      ? BigInt(nested)
      : nested,
  ) as T;
}
export function fingerprint(value: unknown) {
  const canonical = JSON.stringify(
    JSON.parse(encode(value)),
    (_, nested: unknown) =>
      nested && typeof nested === 'object' && !Array.isArray(nested)
        ? Object.fromEntries(
            Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)),
          )
        : nested,
  );
  return createHash('sha256').update(canonical).digest('hex');
}
/**
 * How each compensation line was allocated to the month (ADR 0018). Pinned in
 * the input snapshot so a finalized payslip can explain a prorated amount;
 * absent from snapshots made before proration existed.
 */
export interface ProrationSnapshot {
  method: ProrationMethod;
  /** Days in the month under the method: the divisor. */
  basisDays: number;
  /** Calendar days in the month. */
  periodDays: number;
  employment: {
    coveredFrom: string | null;
    coveredTo: string | null;
    coveredDays: number;
  };
  lines: {
    componentId: string;
    code: string;
    kind: 'earning' | 'deduction';
    monthlyAmount: Money;
    coveredFrom: string | null;
    coveredTo: string | null;
    coveredDays: number;
  }[];
  allocated: {
    code: string;
    kind: 'earning' | 'deduction';
    amount: Money;
    coveredDays: number;
    prorated: boolean;
  }[];
}
export function prorationSnapshot(result: ProrationResult): ProrationSnapshot {
  return {
    method: result.method,
    basisDays: result.basisDays,
    periodDays: countDays(
      'calendar-days',
      result.periodStartsOn,
      result.periodEndsOn,
    ),
    employment: { ...result.employment },
    lines: result.lines.map((line) => ({
      componentId: line.componentId,
      code: line.code,
      kind: line.kind,
      monthlyAmount: money(line.monthlyAmount),
      coveredFrom: line.coveredFrom,
      coveredTo: line.coveredTo,
      coveredDays: line.coveredDays,
    })),
    allocated: result.components.map((component) => ({
      code: component.code,
      kind: component.kind,
      amount: money(component.amount),
      coveredDays: component.coveredDays,
      prorated: component.prorated,
    })),
  };
}
/**
 * The company's proration method; no stored policy means the default. RLS
 * hides the row without company.view, which would silently look like the
 * default, so that case fails loudly instead.
 */
export async function loadProrationMethod(
  tx: TenantTransaction,
): Promise<ProrationMethod> {
  const allowed = (
    await tx.query<{ allowed: boolean }>(
      `SELECT app.has_permission('company.view') AS allowed`,
    )
  ).rows[0]?.allowed;
  if (!allowed)
    throw new ApiError(
      403,
      'Preparing payroll needs permission to view company settings, including the proration method.',
    );
  const row = (
    await tx.query<{ method: string }>(
      'SELECT proration_method AS method FROM app.company_payroll_policies WHERE company_id = app.current_company_id()',
    )
  ).rows[0];
  return row ? parseProrationMethod(row.method) : defaultProrationMethod;
}
/**
 * Whether an employee may be paid in a run for this period: active, or
 * archived after an employment that ended no later than the period's end
 * (a leaver's final pay).
 */
export function payableEmployment(
  status: string,
  endsOn: string | null,
  periodEndsOn: string,
): boolean {
  return (
    status === 'active' ||
    (status === 'archived' && endsOn !== null && endsOn <= periodEndsOn)
  );
}
/** Operator-facing reason for a refused allocation, by domain rule. */
export function prorationProblem(rule: string): string {
  switch (rule) {
    case 'code_used_for_earning_and_deduction':
      return 'a compensation code is used both as an allowance and as a deduction this month. Use separate codes.';
    case 'overlapping_intervals':
      return 'two salary or component periods with the same code overlap this month. End one before the other starts.';
    case 'negative_amount':
      return 'a salary, allowance or deduction amount is negative. Review the amounts.';
    case 'invalid_date':
      return 'a salary, component or employment date is not a valid calendar date. Review the dates.';
    case 'period_without_basis_days':
      return 'this payroll month has no days to divide pay by under the proration method. Review the period.';
    case 'unsupported_proration_method':
      return 'the company proration method is not supported. Choose calendar or working days in Settings, Partial-month pay.';
    case 'invalid_allocation':
      return 'the monthly amounts could not be allocated to the days worked. Review the amounts and dates.';
    default:
      return 'the monthly amounts could not be allocated to this month. Review the employment, salary and component dates.';
  }
}
/** A one-off amount paid in this run only (ADR 0024). */
export interface PayInputSnapshot {
  id: string;
  code: string;
  kind: 'earning' | 'deduction';
  amount: string;
  description: string;
}

export interface PreparedInput extends PayrollCalculationInput {
  proration?: ProrationSnapshot;
  /** One-off amounts in this run, unprorated; also in `compensation`. */
  payInputs?: PayInputSnapshot[];
  identity: {
    employeeNumber: string;
    name: string;
    positionTitle: string;
    details: EmployeePayrollDetails;
    companyName: string;
    employerDetails: Record<string, string>;
  };
}
interface EmploymentRow {
  id: string;
  employeeId: string;
  employeeNumber: string;
  name: string;
  positionTitle: string;
  startsOn: string;
  endsOn: string | null;
  status: string;
}
interface CompensationRow {
  id: string;
  code: string;
  kind: 'earning' | 'deduction';
  amount: string;
  startsOn: string;
  endsOn: string | null;
}
interface HistoryRow {
  employeeId: string;
  outcome: unknown;
  paymentDate: string;
  startsOn: string;
  endsOn: string;
  runId: string;
  kind: 'regular' | 'off_cycle';
}
interface PayInputRow {
  id: string;
  employeeId: string;
  code: string;
  kind: 'earning' | 'deduction';
  amount: string;
  description: string;
}
interface CompensationSourceRow extends CompensationRow {
  employmentId: string;
}

/**
 * Employees per set-based read or multi-row write in a payroll step. At the
 * run limit a step is 10 chunks; each statement stays far below the 5 s
 * statement timeout and a chunk's tax history stays small in memory
 * (docs/performance.md).
 */
export const payrollBatchSize = 500;

export function inChunks<T>(
  items: readonly T[],
  size: number = payrollBatchSize,
): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    chunks.push(items.slice(i, i + size));
  return chunks;
}

function groupBy<Row>(rows: readonly Row[], key: (row: Row) => string) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/**
 * Everything preparation reads for a chunk of employees, one statement per
 * kind (`= ANY($1)`), grouped in memory. Each query keeps the per-employee
 * ordering the checks rely on. Employments are read from the selected ids
 * outward (`unnest`), so the plan stays one index probe per employee even
 * when statistics are stale right after a bulk import.
 */
async function loadPreparationSources(
  tx: TenantTransaction,
  employeeIds: readonly string[],
  period: { startsOn: string; endsOn: string },
  year: string,
  payrollPeriodId: string,
) {
  const employments = groupBy(
    (
      await tx.query<EmploymentRow>(
        `SELECT j.id, e.id AS "employeeId", e.employee_number AS "employeeNumber", e.given_name || ' ' || e.family_name AS name, e.status, j.position_title AS "positionTitle", j.starts_on::text AS "startsOn", j.ends_on::text AS "endsOn" FROM unnest($1::uuid[]) AS selected(employee_id) JOIN app.employees e ON e.company_id = app.current_company_id() AND e.id = selected.employee_id JOIN app.employments j ON j.company_id = e.company_id AND j.employee_id = e.id WHERE j.starts_on <= $3::date AND (j.ends_on IS NULL OR j.ends_on >= $2::date) ORDER BY e.id, j.starts_on`,
        [employeeIds, period.startsOn, period.endsOn],
      )
    ).rows,
    (row) => row.employeeId,
  );
  const employmentIds = [...employments.values()].flatMap((rows) =>
    rows.map((row) => row.id),
  );
  const salaries = groupBy(
    (
      await tx.query<CompensationSourceRow>(
        `SELECT id, employment_id AS "employmentId", 'BASE_SALARY' AS code, 'earning' AS kind, amount_minor_units::text AS amount, starts_on::text AS "startsOn", ends_on::text AS "endsOn" FROM app.salaries WHERE company_id = app.current_company_id() AND employment_id = ANY($1::uuid[]) AND starts_on <= $3::date AND (ends_on IS NULL OR ends_on >= $2::date) ORDER BY employment_id, starts_on`,
        [employmentIds, period.startsOn, period.endsOn],
      )
    ).rows,
    (row) => row.employmentId,
  );
  const components = groupBy(
    (
      await tx.query<CompensationSourceRow>(
        `SELECT id, employment_id AS "employmentId", code, CASE WHEN kind = 'allowance' THEN 'earning' ELSE 'deduction' END AS kind, amount_minor_units::text AS amount, starts_on::text AS "startsOn", ends_on::text AS "endsOn" FROM app.compensation_components WHERE company_id = app.current_company_id() AND employment_id = ANY($1::uuid[]) AND starts_on <= $3::date AND (ends_on IS NULL OR ends_on >= $2::date) ORDER BY employment_id, code, starts_on`,
        [employmentIds, period.startsOn, period.endsOn],
      )
    ).rows,
    (row) => row.employmentId,
  );
  const details = new Map(
    (
      await tx.query<{ employeeId: string; details: unknown }>(
        'SELECT employee_id AS "employeeId", details FROM app.employee_payroll_details WHERE company_id = app.current_company_id() AND employee_id = ANY($1::uuid[])',
        [employeeIds],
      )
    ).rows.map((row) => [row.employeeId, row.details]),
  );
  // Only the result snapshot is needed from earlier finalized runs.
  const history = groupBy(
    (
      await tx.query<HistoryRow>(
        `SELECT re.employee_id AS "employeeId", re.result_snapshot AS outcome, p.payment_date::text AS "paymentDate", p.starts_on::text AS "startsOn", p.ends_on::text AS "endsOn", r.id AS "runId", p.kind FROM app.payroll_run_employees re JOIN app.payroll_runs r ON r.company_id = re.company_id AND r.id = re.payroll_run_id JOIN app.payroll_periods p ON p.company_id = r.company_id AND p.id = r.payroll_period_id WHERE re.company_id = app.current_company_id() AND re.employee_id = ANY($1::uuid[]) AND r.status = 'finalized' AND r.reversed_at IS NULL AND p.payment_date >= $2::date AND p.payment_date < $3::date ORDER BY re.employee_id, p.payment_date, r.id`,
        [employeeIds, `${year}-01-01`, `${Number(year) + 1}-01-01`],
      )
    ).rows,
    (row) => row.employeeId,
  );
  const payInputs = groupBy(
    (
      await tx.query<PayInputRow>(
        `SELECT id, employee_id AS "employeeId", code, kind, amount_minor_units::text AS amount, description FROM app.payroll_pay_inputs WHERE company_id = app.current_company_id() AND payroll_period_id = $2 AND employee_id = ANY($1::uuid[]) AND removed_at IS NULL ORDER BY employee_id, kind, code`,
        [employeeIds, payrollPeriodId],
      )
    ).rows,
    (row) => row.employeeId,
  );
  return { employments, salaries, components, details, history, payInputs };
}

/** First and last day of the calendar month holding `date`. */
export function calendarMonth(date: string): {
  startsOn: string;
  endsOn: string;
} {
  const [year, month] = date.split('-').map(Number);
  return {
    startsOn: `${date.slice(0, 7)}-01`,
    endsOn: new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10),
  };
}

export function assertMonthlyPeriod(run: Pick<PayrollRun, 'payrollPeriod'>) {
  const p = run.payrollPeriod;
  const month = calendarMonth(p.period.startsOn);
  if (p.kind === 'off_cycle') {
    // An additional run (ADR 0024): one-off amounts inside one calendar
    // month, paid in that month, after its regular payroll.
    if (
      p.period.endsOn > month.endsOn ||
      p.paymentDate.slice(0, 7) !== p.period.startsOn.slice(0, 7)
    )
      throw new ApiError(
        400,
        'An additional payroll must fall within one calendar month and be paid in that month.',
      );
    return;
  }
  if (
    p.period.startsOn !== month.startsOn ||
    p.period.endsOn !== month.endsOn ||
    p.paymentDate.slice(0, 7) !== p.period.startsOn.slice(0, 7)
  )
    throw new ApiError(
      400,
      'Select a regular, full calendar month with a payment date in that month. People who start or leave during the month are prorated within it.',
    );
}

export async function prepareInputs(
  tx: TenantTransaction,
  run: Readonly<PayrollRun>,
  keyring: DataKeyring,
): Promise<PreparedInput[]> {
  assertMonthlyPeriod(run);
  const p = run.payrollPeriod;
  const year = p.paymentDate.slice(0, 4);
  const company = (
    await tx.query<{ name: string; details: Record<string, string> | null }>(
      `SELECT c.name, s.details FROM app.companies c LEFT JOIN app.company_payroll_settings s ON s.company_id = c.id WHERE c.id = app.current_company_id()`,
    )
  ).rows[0]!;
  const method = await loadProrationMethod(tx);
  const additional = p.kind === 'off_cycle';
  const month = calendarMonth(p.period.startsOn);
  // Every earning code needs its PAYE, NAPSA and NHIMA treatment in the
  // pinned rules (ADR 0011). Say which ones lack it, by name, instead of the
  // calculator's generic refusal (ADR 0038).
  const treatments =
    (
      run.statutoryConfiguration.parameters as {
        componentTreatments?: Readonly<Record<string, unknown>>;
      }
    ).componentTreatments ?? {};
  const inputs: PreparedInput[] = [];
  for (const chunk of inChunks(run.employeeIds)) {
    // An additional run pays anyone employed during its month, including a
    // leaver's final bonus, so employment is read for the whole month.
    const sources = await loadPreparationSources(
      tx,
      chunk,
      additional ? month : p.period,
      year,
      p.id,
    );
    await refuseUnclassifiedEarnings(sources);
    for (const employeeId of chunk)
      inputs.push(prepareInput(employeeId, sources));
  }
  return inputs;

  async function refuseUnclassifiedEarnings(
    sources: Awaited<ReturnType<typeof loadPreparationSources>>,
  ) {
    const missing = new Set<string>();
    for (const rows of sources.components.values())
      for (const c of rows)
        if (c.kind === 'earning' && !Object.hasOwn(treatments, c.code))
          missing.add(c.code);
    for (const rows of sources.payInputs.values())
      for (const i of rows)
        if (i.kind === 'earning' && !Object.hasOwn(treatments, i.code))
          missing.add(i.code);
    if (!missing.size) return;
    const codes = [...missing].sort();
    // Only on this refusal: the names people know them by.
    const names = new Map(
      (
        await tx.query<{ code: string; name: string }>(
          `SELECT DISTINCT ON (code) code, name FROM app.compensation_components
           WHERE company_id = app.current_company_id() AND kind = 'allowance' AND code = ANY($1::text[])
           ORDER BY code, starts_on DESC`,
          [codes],
        )
      ).rows.map((r) => [r.code, r.name]),
    );
    const listed = codes.map((code) =>
      names.has(code) ? `${names.get(code)} (${code})` : code,
    );
    throw new ApiError(
      400,
      `${listed.join(', ')} ${listed.length === 1 ? 'has' : 'have'} no PAYE, NAPSA and NHIMA treatment in the rules ${run.statutoryConfigurationVersion}, so this payroll can't be calculated. In Statutory rules, start a new version from these rules, choose the treatment and verify it. Then cancel this payroll and start it again with the new rules.`,
    );
  }

  // The checks run per employee in selection order, exactly as when each
  // employee was read on its own, so the first problem reported is the same.
  function prepareInput(
    employeeId: (typeof run.employeeIds)[number],
    sources: Awaited<ReturnType<typeof loadPreparationSources>>,
  ): PreparedInput {
    const employments = sources.employments.get(employeeId) ?? [];
    const e = employments[0];
    const label = e?.employeeNumber ?? employeeId;
    if (!e || !payableEmployment(e.status, e.endsOn, month.endsOn))
      throw new ApiError(
        400,
        `${label}: no active employment falls in this month. Review employment dates or remove them from this payroll.`,
      );
    if (employments.length !== 1)
      throw new ApiError(
        400,
        `${label}: more than one employment falls in this month. Pay each employment in a separate month or review the employment dates.`,
      );
    const oneOff = (sources.payInputs.get(employeeId) ?? []).map(
      (input): PayInputSnapshot => ({
        id: input.id,
        code: input.code,
        kind: input.kind,
        amount: input.amount,
        description: input.description,
      }),
    );
    if (additional)
      return prepareAdditional(employeeId, e, label, oneOff, sources);
    const coveredFrom =
      e.startsOn > p.period.startsOn ? e.startsOn : p.period.startsOn;
    const coveredTo =
      e.endsOn && e.endsOn < p.period.endsOn ? e.endsOn : p.period.endsOn;
    const salaries: CompensationRow[] = sources.salaries.get(e.id) ?? [];
    const gaps = uncoveredRanges(
      { from: coveredFrom, to: coveredTo },
      salaries,
    );
    if (gaps.length)
      throw new ApiError(
        400,
        `${label}: no salary is recorded from ${gaps.map((g) => (g.from === g.to ? g.from : `${g.from} to ${g.to}`)).join(', ')}. Every employed day in the month needs a monthly salary.`,
      );
    const components: CompensationRow[] = sources.components.get(e.id) ?? [];
    const all = [...salaries, ...components];
    if (
      components.some((c) =>
        [
          'PAYE',
          'NAPSA-EMPLOYEE',
          'NAPSA-EMPLOYER',
          'NHIMA-EMPLOYEE',
          'NHIMA-EMPLOYER',
          'BASE_SALARY',
        ].includes(c.code),
      )
    )
      throw new ApiError(
        400,
        `${label}: allowance and deduction codes must not reuse statutory codes.`,
      );
    let allocation: ProrationResult;
    try {
      allocation = prorate({
        method,
        period: p.period,
        employment: { startsOn: e.startsOn, endsOn: e.endsOn },
        intervals: all.map((c) => ({
          id: c.id,
          code: c.code,
          kind: c.kind,
          amount: BigInt(c.amount),
          startsOn: c.startsOn,
          endsOn: c.endsOn,
        })),
      });
    } catch (error) {
      if (error instanceof DomainError)
        throw new ApiError(
          400,
          `${label}: ${prorationProblem(String(error.details?.rule ?? ''))}`,
        );
      throw error;
    }
    const clash = oneOff.find((input) =>
      allocation.components.some(
        (c) => c.code === input.code && c.kind === input.kind,
      ),
    );
    if (clash)
      throw new ApiError(
        400,
        `${label}: the one-off ${clash.code} uses the same code as a regular ${clash.kind === 'earning' ? 'allowance' : 'deduction'} this month. Give the one-off amount its own code.`,
      );
    if (allocation.employment.coveredDays === 0)
      throw new ApiError(
        400,
        `${label}: the employment covers no ${method === 'working-days' ? 'working days (Monday to Friday)' : 'days'} in this month, so there is nothing to pay. Remove them from this payroll.`,
      );
    const { details, context } = taxContext(employeeId, e, label, sources);
    return {
      ...baseInput(employeeId, e, details),
      statutoryContext: context,
      // The calculator stays pure: it receives the amounts allocated to this
      // month, one per code, never the monthly rates. One-off amounts follow,
      // unprorated.
      compensation: [
        ...allocation.components.map((c) => ({
          componentId: parseEntityId(c.componentId, 'CompensationComponent'),
          code: c.code,
          kind: c.kind,
          amount: money(c.amount),
          effectivePeriod: {
            startsOn: parseLocalDate(c.startsOn),
            ...(c.endsOn ? { endsOn: parseLocalDate(c.endsOn) } : {}),
          },
        })),
        ...oneOffCompensation(oneOff),
      ],
      proration: prorationSnapshot(allocation),
      ...(oneOff.length ? { payInputs: oneOff } : {}),
    };
  }

  function oneOffCompensation(oneOff: readonly PayInputSnapshot[]) {
    return oneOff.map((input) => ({
      componentId: parseEntityId(input.id, 'CompensationComponent'),
      code: input.code,
      kind: input.kind,
      amount: money(BigInt(input.amount)),
      effectivePeriod: {
        startsOn: parseLocalDate(p.period.startsOn),
        endsOn: parseLocalDate(p.period.endsOn),
      },
    }));
  }

  /** An additional run pays only its one-off amounts (ADR 0024). */
  function prepareAdditional(
    employeeId: (typeof run.employeeIds)[number],
    e: EmploymentRow,
    label: string,
    oneOff: PayInputSnapshot[],
    sources: Awaited<ReturnType<typeof loadPreparationSources>>,
  ): PreparedInput {
    if (!oneOff.length)
      throw new ApiError(
        400,
        `${label}: has no one-off amounts in this additional payroll. Add a bonus, overtime or other amount, or remove them from this payroll.`,
      );
    const history = sources.history.get(employeeId) ?? [];
    if (
      !history.some(
        (h) => h.kind === 'regular' && h.startsOn === month.startsOn,
      )
    )
      throw new ApiError(
        400,
        `${label}: finalize this month's regular payroll before an additional payroll for the same month.`,
      );
    const { details, context } = taxContext(employeeId, e, label, sources);
    return {
      ...baseInput(employeeId, e, details),
      statutoryContext: context,
      compensation: oneOffCompensation(oneOff),
      payInputs: oneOff,
    };
  }

  function baseInput(
    employeeId: (typeof run.employeeIds)[number],
    e: EmploymentRow,
    details: EmployeePayrollDetails,
  ) {
    return {
      calculationVersion: 'ZAMBIA-MONTHLY-1' as CalculationVersion,
      roundingPolicy: 'ZMW-2DP-HALF-UP' as RoundingPolicyIdentifier,
      employee: { companyId: run.companyId, employeeId },
      employment: {
        employmentId: parseEntityId(e.id, 'Employment'),
        employeeId,
        effectivePeriod: {
          startsOn: parseLocalDate(e.startsOn),
          ...(e.endsOn ? { endsOn: parseLocalDate(e.endsOn) } : {}),
        },
      },
      period: {
        periodId: p.id,
        startsOn: p.period.startsOn,
        endsOn: p.period.endsOn,
        paymentDate: p.paymentDate,
      },
      statutoryConfiguration: {
        configurationId: run.statutoryConfigurationId,
        effectivePeriod: run.statutoryConfiguration.effectivePeriod,
        parameters: run.statutoryConfiguration.parameters,
        sources: run.statutoryConfiguration.sources,
        verificationStatus: 'verified' as const,
        version: run.statutoryConfigurationVersion as ConfigurationVersion,
      },
      identity: {
        employeeNumber: e.employeeNumber,
        name: e.name,
        positionTitle: e.positionTitle,
        details,
        companyName: company.name,
        employerDetails: company.details ?? {},
      },
    };
  }

  /**
   * Tax year so far and this month's NAPSA so far, from opening balances and
   * finalized payroll. An additional run counts the same month's earlier
   * finalized payroll, including a regular run paid on the same day.
   */
  function taxContext(
    employeeId: (typeof run.employeeIds)[number],
    e: EmploymentRow,
    label: string,
    sources: Awaited<ReturnType<typeof loadPreparationSources>>,
  ) {
    // ADR 0029: identifiers are validated in plain but kept in the snapshot
    // exactly as stored (sealed), so preparing again gives the same
    // fingerprint and the snapshot is protected at rest too.
    const stored = (sources.details.get(employeeId) ?? {}) as Record<
      string,
      unknown
    >;
    const details: EmployeePayrollDetails = {
      ...employeePayrollDetailsSchema.parse(openDetails(keyring, stored)),
      ...Object.fromEntries(
        sealedFields
          .filter((field) => isSealed(stored[field]))
          .map((field) => [field, stored[field] as string]),
      ),
    };
    const history = sources.history.get(employeeId) ?? [];
    if (
      history.some((h) =>
        additional
          ? h.paymentDate > p.paymentDate
          : h.paymentDate >= p.paymentDate,
      )
    )
      throw new ApiError(
        409,
        `${label}: later payroll is already finalized. A correction workflow is required; historical tax cannot be silently rewritten.`,
      );
    let taxable = 0n;
    let paye = 0n;
    let napsaEmployee = 0n;
    let napsaEmployer = 0n;
    let napsaEarnings = 0n;
    let contextStart = `${year}-01-01`;
    // Someone who joined after January this tax year (ADR 0018). Their own
    // months before joining are not demanded as payroll runs, but earlier
    // pay from other employers is unknown, so reviewed opening balances
    // (zero is an explicit statement) are still required. A rehire with
    // earlier finalized payroll this year keeps the ordinary rule.
    const joinedMonth = `${e.startsOn.slice(0, 7)}-01`;
    const joinedThisYear =
      joinedMonth > contextStart &&
      e.startsOn.slice(0, 4) === year &&
      !history.some((h) => h.paymentDate < joinedMonth);
    let openingStartsOn: string | null = null;
    if (details.openingAsOf) {
      const d = parseLocalDate(details.openingAsOf);
      if (d >= p.period.startsOn)
        throw new ApiError(
          400,
          `${label}: opening balances must end before this payroll month.`,
        );
      if (d.slice(0, 4) === year) {
        const next = new Date(`${d}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        const openingStart = next.toISOString().slice(0, 10);
        if (!openingStart.endsWith('-01'))
          throw new ApiError(
            400,
            `${label}: opening balances must be dated at a month end.`,
          );
        if (openingStart > contextStart) contextStart = openingStart;
        openingStartsOn = openingStart;
        taxable = parseDecimalMoney(
          details.openingTaxableIncome,
          parseCurrencyCode('ZMW'),
          2,
        ).minorUnits;
        paye = parseDecimalMoney(
          details.openingPaye,
          parseCurrencyCode('ZMW'),
          2,
        ).minorUnits;
        // Opening NAPSA balances end in an earlier month, and NAPSA's cap is
        // monthly (ADR 0011), so they never count towards this month.
      }
    }
    if (joinedThisYear) {
      // The balance must reach at least the month before they joined: an
      // earlier date would leave months of other employers' pay unstated.
      // A later date is a takeover, where the balance also covers this
      // employer's months paid outside ZamPayroll.
      if (openingStartsOn === null || openingStartsOn < joinedMonth)
        throw new ApiError(
          400,
          `${label}: joined during this tax year. In the employee profile, record opening balances for earlier employment this tax year, or zero if none, dated at the end of the month before they joined.`,
        );
      if (joinedMonth > contextStart) contextStart = joinedMonth;
    }
    // Require a complete record since the opening boundary (or the month a
    // new starter joined), including zero-income months. Nothing earned
    // elsewhere is assumed: it comes only from recorded opening balances.
    const expectedMonths: string[] = [];
    for (
      let month = Number(contextStart.slice(5, 7));
      month < Number(p.paymentDate.slice(5, 7));
      month++
    )
      expectedMonths.push(`${year}-${String(month).padStart(2, '0')}`);
    const applicableHistory = history.filter(
      (h) => h.paymentDate >= contextStart,
    );
    if (history.some((h) => h.paymentDate < contextStart))
      throw new ApiError(
        400,
        `${label}: opening balances overlap finalized payroll. Keep the original opening boundary.`,
      );
    if (
      expectedMonths.some(
        (month) => !applicableHistory.some((h) => h.startsOn === `${month}-01`),
      )
    )
      throw new ApiError(
        400,
        `${label}: tax history is incomplete. Record reviewed opening taxable income and PAYE through the preceding month in the employee profile, or finalize the missing payroll months.`,
      );
    for (const h of applicableHistory) {
      const previous = decode<PayrollCalculationOutcome>(h.outcome);
      taxable += previous.taxableIncome.minorUnits;
      paye += previous.paye.minorUnits;
      // PAYE is cumulative over the tax year, but NAPSA's cap is monthly
      // (ADR 0011): only earlier payroll in this same calendar month counts.
      if (h.startsOn.slice(0, 7) !== p.period.startsOn.slice(0, 7)) continue;
      napsaEmployee += previous.napsa.minorUnits;
      napsaEmployer +=
        previous.employerContributions.find((c) => c.code === 'NAPSA-EMPLOYER')
          ?.amount.minorUnits ?? 0n;
      // Use gross pay as NAPSA earnings proxy (correct when BASE_SALARY is the sole NAPSA component)
      napsaEarnings += previous.grossPay.minorUnits;
    }
    if (paye < 0n)
      throw new ApiError(
        400,
        `${label}: cumulative PAYE is negative; review imported tax balances.`,
      );
    return {
      details,
      context: {
        taxableIncomeBeforePeriod: money(taxable),
        payeBeforePeriod: money(paye),
        napsaEmployeeContributionBeforePeriod: money(napsaEmployee),
        napsaEmployerContributionBeforePeriod: money(napsaEmployer),
        napsaEarningsBeforePeriod: money(napsaEarnings),
      },
    };
  }
}
