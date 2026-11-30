import { explainNetPay } from './explain-net-pay';
import {
  currency,
  type Money,
  type Outcome,
  type Proration,
} from './payroll-types';
import { monthName } from './readiness';
import { Drawer } from './ui/Drawer';
import './ui/explain.css';

const negative = (money: Money) => money.amount.startsWith('-');
const absolute = (money: Money): Money => ({
  ...money,
  amount: money.amount.replace(/^-/, ''),
});

/** "− K 525.00" for a deduction, "+ K 120.00" for a refund. */
function deductionText(money: Money) {
  return negative(money)
    ? `+ ${currency(absolute(money))}`
    : `− ${currency(money)}`;
}

export function ExplainNetPay({
  open,
  onClose,
  name,
  startsOn,
  outcome,
  proration,
  rulesVersion,
}: {
  open: boolean;
  onClose: () => void;
  name: string;
  startsOn: string;
  outcome: Outcome | null;
  proration?: Proration | null;
  rulesVersion: string;
}) {
  const explained = outcome ? explainNetPay(outcome, proration) : undefined;
  return (
    <Drawer
      title={`${name}, ${monthName(startsOn)}`}
      open={open}
      onClose={onClose}
    >
      {explained && (
        <div className="explain">
          <p className="explain-net">
            <span>Net pay</span>
            <strong>{currency(explained.netPay)}</strong>
          </p>

          <h3>Earnings</h3>
          <dl className="explain-lines">
            {explained.earnings.map((line, index) => (
              <div key={index}>
                <dt>
                  {line.label}
                  {line.note && <small>{line.note}</small>}
                </dt>
                <dd>{currency(line.amount)}</dd>
              </div>
            ))}
            <div className="explain-total">
              <dt>Gross pay</dt>
              <dd>{currency(explained.grossPay)}</dd>
            </div>
            <div className="explain-aside">
              <dt>Taxable income this month</dt>
              <dd>{currency(explained.taxableIncome)}</dd>
            </div>
          </dl>

          <h3>Deductions</h3>
          <dl className="explain-lines">
            {explained.deductions.map((line, index) => (
              <div key={index}>
                <dt>
                  {line.label}
                  {line.note && <small>{line.note}</small>}
                </dt>
                <dd>{deductionText(line.amount)}</dd>
              </div>
            ))}
            <div className="explain-total explain-total--net">
              <dt>Net pay</dt>
              <dd>{currency(explained.netPay)}</dd>
            </div>
          </dl>

          {explained.employer.length > 0 && (
            <>
              <h3>The business also pays</h3>
              <p className="muted">
                These are not taken from pay; they are paid on top of salary.
              </p>
              <dl className="explain-lines">
                {explained.employer.map((line, index) => (
                  <div key={index}>
                    <dt>{line.label}</dt>
                    <dd>{currency(line.amount)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}

          <p className="explain-source">
            Calculated with your verified rules, version {rulesVersion}.
          </p>
        </div>
      )}
    </Drawer>
  );
}
