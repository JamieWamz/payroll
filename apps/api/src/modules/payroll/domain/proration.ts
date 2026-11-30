import { DomainError } from '../../../shared/domain/domain-error.js';

/**
 * Partial-month proration (ADR 0018). Pure: ISO `YYYY-MM-DD` strings in,
 * bigint minor units out, no clock and no JS Date.
 *
 * For each compensation code, every effective interval is clipped to the pay
 * period and the employment, its covered days are counted with the company's
 * method, and the code's amount is
 *
 *   Σ (monthly amount × covered days) ÷ basis days
 *
 * rounded half-up to the ngwee once per code. A code covering every basis
 * day with one interval therefore keeps its monthly amount exactly.
 */
export const prorationMethods = ['calendar-days', 'working-days'] as const;
export type ProrationMethod = (typeof prorationMethods)[number];
export const defaultProrationMethod: ProrationMethod = 'calendar-days';

export function parseProrationMethod(value: unknown): ProrationMethod {
  if (
    typeof value !== 'string' ||
    !prorationMethods.includes(value as ProrationMethod)
  )
    throw invalidProration('unsupported_proration_method');
  return value as ProrationMethod;
}

const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Days since 1970-01-01 (proleptic Gregorian), from Howard Hinnant's algorithm. */
export function dayNumber(date: string): number {
  const match = isoDate.exec(date);
  if (!match) throw invalidProration('invalid_date');
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** ISO date for a day number (inverse of dayNumber). */
export function fromDayNumber(days: number): string {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36524) -
      Math.floor(doe / 146096)) /
      365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: string): number {
  return (((dayNumber(date) + 4) % 7) + 7) % 7;
}

/**
 * Inclusive count of days from `startsOn` to `endsOn` under `method`.
 * Working days are Monday to Friday; public holidays are not modelled.
 */
export function countDays(
  method: ProrationMethod,
  startsOn: string,
  endsOn: string,
): number {
  const first = dayNumber(startsOn);
  const last = dayNumber(endsOn);
  if (last < first) return 0;
  if (method === 'calendar-days') return last - first + 1;
  let count = 0;
  for (let day = first; day <= last; day++) {
    const dow = (((day + 4) % 7) + 7) % 7;
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}

export interface ProrationInterval {
  readonly id: string;
  readonly code: string;
  readonly kind: 'earning' | 'deduction';
  /** Monthly amount in minor units. */
  readonly amount: bigint;
  readonly startsOn: string;
  readonly endsOn: string | null;
}

export interface ProrationLine {
  readonly componentId: string;
  readonly code: string;
  readonly kind: 'earning' | 'deduction';
  readonly monthlyAmount: bigint;
  /** Covered dates inside the period and employment; null when none. */
  readonly coveredFrom: string | null;
  readonly coveredTo: string | null;
  readonly coveredDays: number;
}

export interface ProratedComponent {
  readonly code: string;
  readonly kind: 'earning' | 'deduction';
  /** The interval in force at the end of the covered days. */
  readonly componentId: string;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly amount: bigint;
  readonly coveredDays: number;
  /** False only when one interval covers every basis day. */
  readonly prorated: boolean;
}

export interface ProrationResult {
  readonly method: ProrationMethod;
  readonly periodStartsOn: string;
  readonly periodEndsOn: string;
  /** Days in the period under the method: the divisor. */
  readonly basisDays: number;
  readonly employment: {
    readonly coveredFrom: string | null;
    readonly coveredTo: string | null;
    readonly coveredDays: number;
  };
  readonly lines: readonly ProrationLine[];
  /** One per code with covered days, in input order of first appearance. */
  readonly components: readonly ProratedComponent[];
}

interface Span {
  startsOn: string;
  endsOn: string | null;
}

function clip(span: Span, ...limits: Span[]): [string, string] | null {
  let from = span.startsOn;
  let to = span.endsOn;
  for (const limit of limits) {
    if (limit.startsOn > from) from = limit.startsOn;
    if (limit.endsOn !== null && (to === null || limit.endsOn < to))
      to = limit.endsOn;
  }
  if (to === null || to < from) return null;
  return [from, to];
}

/** Half-up division of a non-negative numerator by a positive divisor. */
export function divideHalfUp(numerator: bigint, divisor: bigint): bigint {
  if (numerator < 0n || divisor <= 0n)
    throw invalidProration('invalid_allocation');
  return (numerator * 2n + divisor) / (divisor * 2n);
}

export function prorate(value: {
  method: ProrationMethod;
  period: { startsOn: string; endsOn: string };
  employment: Span;
  intervals: readonly ProrationInterval[];
}): ProrationResult {
  const { method } = value;
  const period: Span = value.period;
  const basisDays = countDays(
    method,
    value.period.startsOn,
    value.period.endsOn,
  );
  if (basisDays <= 0) throw invalidProration('period_without_basis_days');
  const employment = clip(value.employment, period);
  const employmentDays = employment
    ? countDays(method, employment[0], employment[1])
    : 0;
  const lines: ProrationLine[] = value.intervals.map((interval) => {
    if (interval.amount < 0n) throw invalidProration('negative_amount');
    const covered = clip(interval, period, value.employment);
    return Object.freeze({
      componentId: interval.id,
      code: interval.code,
      kind: interval.kind,
      monthlyAmount: interval.amount,
      coveredFrom: covered?.[0] ?? null,
      coveredTo: covered?.[1] ?? null,
      coveredDays: covered ? countDays(method, covered[0], covered[1]) : 0,
    });
  });
  const codes = [...new Set(lines.map((line) => line.code))];
  const components: ProratedComponent[] = [];
  for (const code of codes) {
    const forCode = value.intervals
      .map((interval, index) => ({ interval, line: lines[index]! }))
      .filter(({ line }) => line.code === code);
    if (new Set(forCode.map(({ line }) => line.kind)).size !== 1)
      throw invalidProration('code_used_for_earning_and_deduction');
    // Same rule as the database's no-overlap triggers, checked here too so
    // the allocation never counts a day twice for one code.
    for (let i = 0; i < forCode.length; i++)
      for (let j = i + 1; j < forCode.length; j++) {
        const a = forCode[i]!.interval;
        const b = forCode[j]!.interval;
        if (
          (a.endsOn === null || a.endsOn >= b.startsOn) &&
          (b.endsOn === null || b.endsOn >= a.startsOn)
        )
          throw invalidProration('overlapping_intervals');
      }
    const covered = forCode.filter(({ line }) => line.coveredDays > 0);
    if (!covered.length) continue;
    const coveredDays = covered.reduce(
      (s, { line }) => s + line.coveredDays,
      0,
    );
    if (coveredDays > basisDays)
      throw invalidProration('overlapping_intervals');
    const numerator = covered.reduce(
      (s, { line }) => s + line.monthlyAmount * BigInt(line.coveredDays),
      0n,
    );
    const sorted = covered.toSorted((a, b) =>
      a.interval.startsOn.localeCompare(b.interval.startsOn),
    );
    const first = sorted[0]!.interval;
    const last = sorted.at(-1)!.interval;
    components.push(
      Object.freeze({
        code,
        kind: first.kind,
        componentId: last.id,
        startsOn: first.startsOn,
        endsOn: last.endsOn,
        amount: divideHalfUp(numerator, BigInt(basisDays)),
        coveredDays,
        prorated: covered.length !== 1 || coveredDays !== basisDays,
      }),
    );
  }
  return Object.freeze({
    method,
    periodStartsOn: value.period.startsOn,
    periodEndsOn: value.period.endsOn,
    basisDays,
    employment: Object.freeze({
      coveredFrom: employment?.[0] ?? null,
      coveredTo: employment?.[1] ?? null,
      coveredDays: employmentDays,
    }),
    lines: Object.freeze(lines),
    components: Object.freeze(components),
  });
}

/**
 * Calendar dates inside the employment's covered span that no interval of
 * `intervals` covers, as inclusive ranges. Used to require that salary
 * covers every employed day of the period.
 */
export function uncoveredRanges(
  covered: { from: string; to: string },
  intervals: readonly Span[],
): { from: string; to: string }[] {
  const gaps: { from: string; to: string }[] = [];
  let gapStart: number | null = null;
  const last = dayNumber(covered.to);
  for (let day = dayNumber(covered.from); day <= last; day++) {
    const date = fromDayNumber(day);
    const inside = intervals.some(
      (span) =>
        span.startsOn <= date && (span.endsOn === null || span.endsOn >= date),
    );
    if (!inside && gapStart === null) gapStart = day;
    if (inside && gapStart !== null) {
      gaps.push({ from: fromDayNumber(gapStart), to: fromDayNumber(day - 1) });
      gapStart = null;
    }
  }
  if (gapStart !== null)
    gaps.push({ from: fromDayNumber(gapStart), to: covered.to });
  return gaps;
}

function invalidProration(rule: string): DomainError {
  return new DomainError(
    'INVALID_PAYROLL_RUN',
    'Partial-month allocation is not valid',
    { entity: 'PayrollProration', rule },
  );
}
