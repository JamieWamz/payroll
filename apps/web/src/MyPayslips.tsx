import { useRef, useState } from 'react';

import { PayslipView } from './PayslipView';
import { byYear, deduction, zmw, type PayslipSummary } from './payslip-types';
import { longDate, monthName } from './readiness';
import { useRemote } from './useRemote';
import './ui/my-work.css';

/**
 * The employee's own payslips: what they were last paid, then every
 * finalized month. The server decides whose payslips these are.
 */
export function MyPayslips({ base }: { base: string }) {
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState<string>();
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const { data, error } = useRemote<{ items: PayslipSummary[] }>(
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
      <section className="card" aria-labelledby="payslips-heading">
        <h2 id="payslips-heading">Payslips</h2>
        <p className="notice error" role="alert">
          {error}
        </p>
        <button
          className="secondary"
          onClick={() => setRevision((value) => value + 1)}
        >
          Try again
        </button>
      </section>
    );
  if (!data)
    return (
      <section className="card" aria-labelledby="payslips-heading">
        <h2 id="payslips-heading">Payslips</h2>
        <p className="empty" role="status">
          Loading your payslips…
        </p>
      </section>
    );
  const latest = data.items[0];
  if (!latest)
    return (
      <section className="card" aria-labelledby="payslips-heading">
        <h2 id="payslips-heading">No payslips yet</h2>
        <p className="muted">
          Your payslip appears here once your payroll team finalizes the month.
        </p>
      </section>
    );

  return (
    <>
      <section className="card latest-pay" aria-labelledby="latest-pay-heading">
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
        <button className="secondary" onClick={() => setOpen(latest.id)}>
          View payslip
        </button>
      </section>

      <section className="card" aria-labelledby="payslips-heading">
        <h2 id="payslips-heading">Payslips</h2>
        {byYear(data.items).map((group) => (
          <div key={group.year} className="payslip-year">
            <h3>{group.year}</h3>
            <ul className="payslip-list">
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
          </div>
        ))}
      </section>
    </>
  );
}
