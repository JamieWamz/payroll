import { DataTable, Loading } from './components';
import { currency, date, type Run } from './payroll-types';
import {
  longDate,
  monthName,
  nextOpenPeriod,
  primaryAction,
  readinessChecks,
  type OverviewData,
  type Period,
  type SetupData,
} from './readiness';
import { StatusBadge } from './ui/Feedback';
import { StatusIcon } from './ui/StatusIcon';
import './ui/overview.css';
import { useRemote } from './useRemote';
import type { CompanyProps, Page } from './Workspace';

const statusText: Record<Run['status'], string> = {
  draft: 'Draft',
  calculated: 'Calculated',
  approved: 'Approved',
  finalized: 'Finalized',
};

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

export function Overview({
  base,
  navigate,
  permissions,
}: CompanyProps & { navigate: (page: Page) => void }) {
  const can = (permission: string) =>
    !permissions || permissions.includes(permission);
  const overview = useRemote<OverviewData>(`${base}/payroll-overview`);
  const setup = useRemote<SetupData>(
    can('company.edit') ? `${base}/setup` : '',
  );
  const periods = useRemote<{ items: Period[] }>(
    can('payroll.view') ? `${base}/payroll-periods?kind=regular&limit=100` : '',
  );
  // Wait for every check's source, so the checklist never shows a false gap.
  const failed = overview.error || setup.error || periods.error;
  const pending =
    !overview.data ||
    (can('company.edit') && !setup.data) ||
    (can('payroll.view') && !periods.data);
  if (failed || pending)
    return (
      <Loading
        error={
          failed ? `We couldn't load your payroll readiness. ${failed}` : ''
        }
      />
    );
  if (!overview.data) return null;
  const data = overview.data;
  const runs = Array.isArray(data.runs) ? data.runs : [];
  const steps = Array.isArray(setup.data?.steps) ? setup.data : undefined;
  const open = nextOpenPeriod(
    Array.isArray(periods.data?.items) ? periods.data.items : [],
    runs,
  );
  const checks = readinessChecks(data, steps, open, can);
  const action = primaryAction(data, checks, open, can);
  const ready = checks.filter((c) => c.status === 'ready').length;
  const latest = data.latest;
  const active = latest && !latest.cancelledAt && latest.status !== 'finalized';
  const heroMonth = active
    ? monthName(latest.startsOn)
    : open
      ? monthName(open.startsOn)
      : undefined;
  const finalized = latest?.status === 'finalized' ? latest : undefined;
  const lastFinalizedRun = runs.find((r) => r.status === 'finalized');

  return (
    <div className="overview">
      <section className="payday" aria-labelledby="payday-title">
        <h2 id="payday-title" className="payday-month">
          {heroMonth ? `${heroMonth} payroll` : 'Your first payroll'}
        </h2>
        <p className="payday-detail">{action.detail}</p>
        {action.page ? (
          <button
            type="button"
            className="payday-action"
            onClick={() => navigate(action.page!)}
          >
            {action.label}
          </button>
        ) : (
          <p className="payday-status">
            <StatusIcon kind="info" />
            {action.label}
          </p>
        )}

        <div className="readiness">
          <div className="readiness-heading">
            <h3>Ready to pay</h3>
            <p>
              {ready} of {checks.length} checks ready
            </p>
          </div>
          <ul className="checklist">
            {checks.map((check) => (
              <li key={check.id} className={`check check--${check.status}`}>
                <StatusIcon
                  kind={check.status === 'ready' ? 'success' : 'warning'}
                />
                <div className="check-text">
                  <strong>
                    {check.label}
                    <span className="visually-hidden">
                      {check.status === 'ready' ? ': ready' : ': needs action'}
                    </span>
                  </strong>
                  <span>{check.detail}</span>
                </div>
                {check.fix && (
                  <button
                    type="button"
                    className="text-button check-fix"
                    onClick={() => navigate(check.fix!.page)}
                  >
                    {check.fix.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="last-payroll" aria-labelledby="last-payroll-title">
        <h2 id="last-payroll-title">Last payroll</h2>
        {finalized ? (
          <>
            <p className="last-payroll-lead">
              <span className="last-payroll-amount">
                {currency(finalized.totals.netPay)}
              </span>{' '}
              net pay to {people(finalized.employees.length)} for{' '}
              {monthName(finalized.startsOn)}, paid on{' '}
              {longDate(finalized.paymentDate)}.
            </p>
            <dl className="last-payroll-figures">
              <div>
                <dt>Gross pay</dt>
                <dd>{currency(finalized.totals.grossPay)}</dd>
              </div>
              <div>
                <dt>Cost to the business</dt>
                <dd>{currency(finalized.totals.employerCost)}</dd>
              </div>
            </dl>
            {can('reports.view') && (
              <div className="last-payroll-links">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => navigate('Reports')}
                >
                  Payslips and reports
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => navigate('ZRA returns')}
                >
                  Filings
                </button>
              </div>
            )}
          </>
        ) : lastFinalizedRun ? (
          <p>
            {monthName(lastFinalizedRun.startsOn)} was finalized
            {lastFinalizedRun.finalizedAt
              ? ` on ${date(lastFinalizedRun.finalizedAt)}`
              : ''}
            .
          </p>
        ) : (
          <p className="muted">No payroll has been finalized yet.</p>
        )}
      </section>

      {runs.length > 0 && (
        <section className="recent-runs" aria-labelledby="recent-runs-title">
          <h2 id="recent-runs-title">Recent payrolls</h2>
          <DataTable
            caption="Recent payrolls"
            columns={['Month', 'Pay date', 'Status']}
            rows={runs
              .slice(0, 6)
              .map((r) => [
                monthName(r.startsOn),
                date(r.paymentDate),
                r.cancelledAt ? (
                  <StatusBadge>Cancelled</StatusBadge>
                ) : (
                  <StatusBadge
                    tone={r.status === 'finalized' ? 'success' : 'info'}
                  >
                    {statusText[r.status]}
                  </StatusBadge>
                ),
              ])}
          />
        </section>
      )}
    </div>
  );
}
