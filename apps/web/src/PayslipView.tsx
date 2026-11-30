import { useEffect, useRef, useState } from 'react';

import { download } from './api';
import { componentLabel } from './explain-net-pay';
import {
  deduction,
  statutoryLabel,
  zmw,
  type Payslip,
  type PayslipLine,
} from './payslip-types';
import { longDate, monthName } from './readiness';
import { useRemote } from './useRemote';
import './ui/explain.css';
import './ui/my-work.css';

function Lines({
  lines,
  label,
  amount,
}: {
  lines: readonly PayslipLine[];
  label: (line: PayslipLine) => string;
  amount: (line: PayslipLine) => string;
}) {
  return lines.map((line) => (
    <div key={line.code}>
      <dt>{label(line)}</dt>
      <dd>{amount(line)}</dd>
    </div>
  ));
}

/**
 * One of the employee's own payslips, read top to bottom like the printed
 * one: earnings, deductions, net pay. Employer contributions aren't part of
 * the employee's pay and the API never sends them.
 */
export function PayslipView({
  base,
  payslipId,
  onBack,
}: {
  base: string;
  payslipId: string;
  onBack: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const { data, error } = useRemote<Payslip>(
    `${base}/me/payslips/${payslipId}`,
    revision,
  );
  useEffect(() => {
    if (data) heading.current?.focus();
  }, [data]);

  const back = (
    <button className="text-button my-work-back" onClick={onBack}>
      ← Back to payslips
    </button>
  );
  if (error)
    return (
      <section className="card">
        {back}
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
      <section className="card">
        {back}
        <p className="empty" role="status">
          Loading your payslip…
        </p>
      </section>
    );

  const month = monthName(data.periodStartsOn);
  return (
    <section className="card payslip-view" aria-labelledby="payslip-heading">
      {back}
      <h2 id="payslip-heading" ref={heading} tabIndex={-1}>
        {month} payslip
      </h2>
      <p className="muted">
        {data.companyName} · Paid on {longDate(data.paymentDate)}
        <br />
        {data.employee.name}, {data.employee.employeeNumber},{' '}
        {data.employee.positionTitle}
      </p>

      <div className="explain">
        <h3>Earnings</h3>
        <dl className="explain-lines">
          <Lines
            lines={data.earnings}
            label={(line) => componentLabel(line.code)}
            amount={(line) => zmw(line.amount)}
          />
          {data.allowances.length > 0 && (
            <Lines
              lines={data.allowances}
              label={(line) => componentLabel(line.code)}
              amount={(line) => zmw(line.amount)}
            />
          )}
          <div className="explain-total">
            <dt>Gross pay</dt>
            <dd>{zmw(data.grossPay)}</dd>
          </div>
        </dl>

        <h3>Deductions</h3>
        <dl className="explain-lines">
          <Lines
            lines={data.statutoryDeductions}
            label={(line) => statutoryLabel(line.code, line.amount)}
            amount={(line) => deduction(line.amount)}
          />
          <Lines
            lines={data.otherDeductions}
            label={(line) => componentLabel(line.code)}
            amount={(line) => deduction(line.amount)}
          />
          <div className="explain-total">
            <dt>Total deductions</dt>
            <dd>{deduction(data.totalDeductions)}</dd>
          </div>
        </dl>

        <dl className="explain-lines payslip-net">
          <div className="explain-total explain-total--net">
            <dt>Net pay</dt>
            <dd>{zmw(data.netPay)}</dd>
          </div>
        </dl>
      </div>

      <div className="my-work-actions">
        <button
          className="primary"
          disabled={downloading}
          onClick={() => {
            setDownloading(true);
            setDownloadError('');
            void download(
              `${base}/me/payslips/${data.id}/pdf`,
              `payslip-${data.periodStartsOn.slice(0, 7)}.pdf`,
            )
              .catch((failure: unknown) =>
                setDownloadError(
                  failure instanceof Error
                    ? failure.message
                    : 'The download failed. Try again.',
                ),
              )
              .finally(() => setDownloading(false));
          }}
        >
          {downloading ? 'Preparing PDF…' : 'Download PDF'}
        </button>
      </div>
      {downloadError && (
        <p className="notice error" role="alert">
          {downloadError}
        </p>
      )}
      <p className="explain-source">
        Taxable income this month: {zmw(data.taxableIncome)}. Worked out with
        payroll rules {data.rulesVersion}.
      </p>
    </section>
  );
}
