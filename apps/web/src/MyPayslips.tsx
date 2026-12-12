import { useRef, useState } from 'react';

import { download } from './api';
import { ActionButton } from './components';
import { PayslipView } from './PayslipView';
import {
  byYear,
  deduction,
  statutoryLabel,
  zmw,
  type PayYear,
  type PayslipList,
  type PayslipSummary,
} from './payslip-types';
import { longDate, monthName } from './readiness';
import { useRemote } from './useRemote';
import { Button } from './ui/Button';
import { EmptyState, ErrorState, LoadingState } from './ui/Feedback';
import { Section } from './ui/Layout';
import './ui/my-work.css';

/**
 * One tax year's totals as a ruled statement: what was earned, each
 * statutory deduction (employee shares only) and what was paid out. Every
 * figure is the API's own sum.
 */
export function PayYearFigures({ year }: { year: PayYear }) {
  const rows: [string, string][] = [
    ['Gross pay', zmw(year.grossPay)],
    [statutoryLabel('PAYE', year.paye), zmw(year.paye)],
    [statutoryLabel('NAPSA', year.napsa), zmw(year.napsa)],
    [statutoryLabel('NHIMA', year.nhima), zmw(year.nhima)],
  ];
  if (year.otherDeductions !== '0.00')
    rows.push(['Other deductions', zmw(year.otherDeductions)]);
  return (
    <dl className="pay-year-figures">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      <div className="pay-year-net">
        <dt>Net pay</dt>
        <dd>{zmw(year.netPay)}</dd>
      </div>
    </dl>
  );
}

/** The most recent payslip: the one figure an employee looks for first. */
export function LatestPay({
  latest,
  onOpen,
  onAll,
}: {
  latest: PayslipSummary | undefined;
  onOpen: (id: string) => void;
  onAll?: () => void;
}) {
  if (!latest)
    return (
      <section className="latest-pay" aria-labelledby="latest-pay-heading">
        <h2 id="latest-pay-heading">No payslips yet</h2>
        <p className="muted">
          Your payslip appears here once your payroll team finalizes the month.
        </p>
      </section>
    );
  return (
    <section className="latest-pay" aria-labelledby="latest-pay-heading">
      <h2 id="latest-pay-heading">
        Your pay for {monthName(latest.periodStartsOn)}
      </h2>
      <p className="latest-pay-net">
        <span>Net pay</span>
        <strong>{zmw(latest.netPay)}</strong>
      </p>
      <p className="muted">Paid on {longDate(latest.paymentDate)}</p>
      <dl className="latest-pay-lines">
        <div>
          <dt>Gross pay</dt>
          <dd>{zmw(latest.grossPay)}</dd>
        </div>
        <div>
          <dt>Deductions</dt>
          <dd>{deduction(latest.totalDeductions)}</dd>
        </div>
      </dl>
      <div className="latest-pay-actions">
        <Button onClick={() => onOpen(latest.id)}>View payslip</Button>
        {onAll && (
          <Button variant="secondary" onClick={onAll}>
            All payslips
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * "My pay": every finalized payslip, grouped by tax year with that year's
 * totals. The server decides whose payslips these are.
 */
export function MyPayslips({ base }: { base: string }) {
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState<string>();
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const { data, error } = useRemote<PayslipList>(
    `${base}/me/payslips`,
    revision,
  );

  if (open)
    return (
      <PayslipView
        base={base}
        payslipId={open}
        onBack={() => {
          setOpen(undefined);
          // Back where they were in the list.
          window.requestAnimationFrame(() => rows.current.get(open)?.focus());
        }}
      />
    );
  if (error)
    return (
      <Section title="Payslips" variant="plain">
        <ErrorState
          message={error}
          onRetry={() => setRevision((value) => value + 1)}
        />
      </Section>
    );
  if (!data)
    return (
      <Section title="Payslips" variant="plain">
        <LoadingState label="Loading your payslips…" />
      </Section>
    );
  if (!data.items.length)
    return (
      <EmptyState title="No payslips yet">
        <p>
          Your payslip appears here once your payroll team finalizes the month.
        </p>
      </EmptyState>
    );

  return (
    <div className="my-pay">
      {byYear(data.items).map((group) => {
        const totals = data.years.find((year) => year.year === group.year);
        return (
          <section
            key={group.year}
            className="pay-year"
            aria-labelledby={`pay-year-${group.year}`}
          >
            <div className="pay-year-head">
              <h2 id={`pay-year-${group.year}`}>Tax year {group.year}</h2>
              <p>
                {group.items.length}{' '}
                {group.items.length === 1 ? 'payslip' : 'payslips'}
              </p>
            </div>
            {totals && <PayYearFigures year={totals} />}
            <div className="pay-year-actions">
              <ActionButton
                action={() =>
                  download(
                    `${base}/me/pay-years/${group.year}/pdf`,
                    `pay-summary-${group.year}.pdf`,
                  )
                }
              >
                Download {group.year} summary (PDF)
              </ActionButton>
            </div>
            <ul
              className="payslip-list"
              aria-label={`Payslips in ${group.year}`}
            >
              {group.items.map((item) => (
                <li key={item.id}>
                  <button
                    ref={(element) => {
                      if (element) rows.current.set(item.id, element);
                      else rows.current.delete(item.id);
                    }}
                    onClick={() => setOpen(item.id)}
                  >
                    <span>
                      <strong>{monthName(item.periodStartsOn)}</strong>
                      <small>Paid {longDate(item.paymentDate)}</small>
                    </span>
                    <span className="payslip-list-net">
                      {zmw(item.netPay)}
                      <small>net</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
