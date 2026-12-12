/**
 * Leave rules (ADR 0026). Pure: no clock, database or HTTP.
 *
 * Amounts are whole half-days (one working day = 2), so nothing is rounded
 * except monthly accrual, which is explicitly rounded down to a half-day.
 * Entitlements are the company's own: no statutory defaults are assumed
 * until S11 (Employment Code Act entitlements) is answered.
 */
import { DomainError } from '../../../shared/domain/domain-error.js';

export type LeaveAccrual = 'yearly' | 'monthly';

export interface LeaveTypeRule {
  readonly entitlementHalfDays: number | null;
  readonly accrual: LeaveAccrual;
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

function utc(date: string): Date {
  if (!isoDate.test(date))
    throw new DomainError(
      'INVALID_LEAVE_REQUEST',
      'Dates must be YYYY-MM-DD',
      {},
    );
  const parsed = new Date(`${date}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  )
    throw new DomainError(
      'INVALID_LEAVE_REQUEST',
      'Dates must be real calendar dates',
      {},
    );
  return parsed;
}

/**
 * Half-days of leave a request uses: two for each Monday to Friday in the
 * range, or one for a half day on a single weekday. Public holidays are not
 * taken into account (S15).
 */
export function requestHalfDays(
  startsOn: string,
  endsOn: string,
  halfDay = false,
): number {
  const start = utc(startsOn);
  const end = utc(endsOn);
  if (end < start)
    throw new DomainError(
      'INVALID_LEAVE_REQUEST',
      'Leave must end on or after it starts',
      {},
    );
  if (startsOn.slice(0, 4) !== endsOn.slice(0, 4))
    throw new DomainError(
      'INVALID_LEAVE_REQUEST',
      'Leave must start and end in the same calendar year',
      {},
    );
  let days = 0;
  for (
    const day = new Date(start);
    day <= end;
    day.setUTCDate(day.getUTCDate() + 1)
  ) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) days += 1;
  }
  if (halfDay) {
    if (startsOn !== endsOn)
      throw new DomainError(
        'INVALID_LEAVE_REQUEST',
        'A half day is a single day',
        {},
      );
    return days === 1 ? 1 : 0;
  }
  return days * 2;
}

/** Months of the year (1-12) between two dates, inclusive of both months. */
function monthsInYear(year: number, from: string, to: string): number {
  const start = from.slice(0, 4) < String(year) ? 1 : Number(from.slice(5, 7));
  const end = to.slice(0, 4) > String(year) ? 12 : Number(to.slice(5, 7));
  if (from.slice(0, 4) > String(year) || to.slice(0, 4) < String(year))
    return 0;
  return Math.max(0, end - start + 1);
}

/**
 * Entitlement earned for `year` by `asOf`. Yearly types grant the whole
 * entitlement for any year the person is employed in. Monthly types accrue
 * one twelfth for each calendar month employed up to and including the month
 * of `asOf`, rounded down to a half-day.
 */
export function accruedHalfDays(
  rule: LeaveTypeRule,
  year: number,
  employment: { startsOn: string; endsOn: string | null },
  asOf: string,
): number | null {
  if (rule.entitlementHalfDays === null) return null;
  const yearEnd = `${year}-12-31`;
  const employedTo =
    employment.endsOn && employment.endsOn < yearEnd
      ? employment.endsOn
      : yearEnd;
  if (employment.startsOn > yearEnd || employedTo < `${year}-01-01`) return 0;
  if (rule.accrual === 'yearly') return rule.entitlementHalfDays;
  const until = asOf < employedTo ? asOf : employedTo;
  const months = monthsInYear(year, employment.startsOn, until);
  return Math.floor((rule.entitlementHalfDays * months) / 12);
}

export interface LeaveBalance {
  /** The type's full yearly entitlement, or null when unlimited. */
  readonly entitlement: number | null;
  readonly accrued: number | null;
  readonly adjustments: number;
  readonly taken: number;
  readonly pending: number;
  /** accrued + adjustments - taken; null when the type is unlimited. */
  readonly available: number | null;
}

export function leaveBalance(input: {
  rule: LeaveTypeRule;
  accrued: number | null;
  adjustments: readonly number[];
  approved: readonly number[];
  pending: readonly number[];
}): LeaveBalance {
  const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
  const adjustments = sum(input.adjustments);
  const taken = sum(input.approved);
  return {
    entitlement: input.rule.entitlementHalfDays,
    accrued: input.accrued,
    adjustments,
    taken,
    pending: sum(input.pending),
    available:
      input.accrued === null ? null : input.accrued + adjustments - taken,
  };
}

/** "2", "2.5", "-1" days to half-days; anything else is refused. */
export function parseDays(text: string): number {
  const match = /^(-)?(\d{1,3})(?:\.(0|5))?$/.exec(text.trim());
  if (!match)
    throw new DomainError(
      'INVALID_LEAVE_DAYS',
      'Enter whole or half days, like 2 or 2.5',
      {},
    );
  const half = Number(match[2]) * 2 + (match[3] === '5' ? 1 : 0);
  return match[1] ? -half : half;
}

/** Half-days as "2", "2.5" or "-1". */
export function formatDays(halfDays: number): string {
  const sign = halfDays < 0 ? '-' : '';
  const absolute = Math.abs(halfDays);
  return `${sign}${Math.floor(absolute / 2)}${absolute % 2 ? '.5' : ''}`;
}
