// Pay months in plain language, and the next month to add to the schedule.
import { longDate } from './readiness';

export interface NewPayMonth {
  code: string;
  kind: 'regular';
  startsOn: string;
  endsOn: string;
  paymentDate: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The last Monday–Friday of a month, the usual payday. */
export function lastWeekday(year: number, month: number): string {
  const day = new Date(Date.UTC(year, month, 0));
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6)
    day.setUTCDate(day.getUTCDate() - 1);
  return iso(day);
}

/**
 * The month after the latest regular pay month, or the current month when
 * the schedule is empty. Calendar dates only; no time zone arithmetic.
 */
export function nextPayMonth(
  latestStartsOn: string | undefined,
  today: string,
): NewPayMonth {
  const [y, m] = (latestStartsOn ?? today).split('-').map(Number) as [
    number,
    number,
  ];
  const [year, month] = latestStartsOn
    ? m === 12
      ? [y + 1, 1]
      : [y, m + 1]
    : [y, m];
  const mm = String(month).padStart(2, '0');
  return {
    code: `${year}-${mm}`,
    kind: 'regular',
    startsOn: `${year}-${mm}-01`,
    endsOn: iso(new Date(Date.UTC(year, month, 0))),
    paymentDate: lastWeekday(year, month),
  };
}

/** "1–31 Dec 2026" for a full month, otherwise both dates. */
export function periodRange(startsOn: string, endsOn: string): string {
  const sameMonth = startsOn.slice(0, 7) === endsOn.slice(0, 7);
  return sameMonth
    ? `${Number(startsOn.slice(8, 10))}–${longDate(endsOn)}`
    : `${longDate(startsOn)} – ${longDate(endsOn)}`;
}
