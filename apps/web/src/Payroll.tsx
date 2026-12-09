import { useId, useMemo, useState } from 'react';
import { download, request } from './api';
import { ActionButton, DataTable, EntryForm, Loading } from './components';
import { BackButton } from './ui/BackButton';
import { Button } from './ui/Button';
import { DataList } from './ui/DataList';
import { EmptyState, Notice } from './ui/Feedback';
import { PageActions } from './ui/Layout';
import { ExplainNetPay } from './ExplainNetPay';
import { PayInputs } from './PayInputs';
import { PayslipDelivery } from './PayslipDelivery';
import { PayrollComparison } from './PayrollComparison';
import { ProrationSetting } from './ProrationSetting';
import {
  currency,
  date,
  type Employee,
  type Money,
  type Run,
  type RunDetail,
} from './payroll-types';
import { longDate, monthName, type Period } from './readiness';
import { StatusIcon, type StatusKind } from './ui/StatusIcon';
import './ui/payroll.css';
import { useRemote } from './useRemote';
import type { CompanyProps, Configuration, Page } from './Workspace';

type Navigate = ((page: Page) => void) | undefined;

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

function runStatus(run: Run): { label: string; kind: StatusKind } {
  if (run.cancelledAt) return { label: 'Cancelled', kind: 'info' };
  if (run.reversedAt) return { label: 'Reversed', kind: 'info' };
  switch (run.status) {
    case 'draft':
      return { label: 'Draft', kind: 'info' };
    case 'calculated':
      return { label: 'Ready for review', kind: 'warning' };
    case 'approved':
      return { label: 'Approved, not final', kind: 'warning' };
    default:
      return { label: 'Finalized', kind: 'success' };
  }
}

function RunStatus({ run }: { run: Run }) {
  const status = runStatus(run);
  return (
    <span className={`status-badge status-badge--${status.kind}`}>
      <StatusIcon kind={status.kind} />
      {status.label}
    </span>
  );
}

export function Payroll({
  base,
  csrf,
  navigate,
  permissions,
}: CompanyProps & { navigate?: Navigate }) {
  const can = (permission: string) =>
    !permissions || permissions.includes(permission);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState('');
  const [preparing, setPreparing] = useState(false);
  const { data, error } = useRemote<{ items: Run[] }>(
    `${base}/payroll-runs?limit=100`,
    revision,
  );
  if (selected)
    return (
      <PayrollRun
        key={selected}
        base={base}
        csrf={csrf}
        runId={selected}
        can={can}
        navigate={navigate}
        back={() => {
          setSelected('');
          setRevision((v) => v + 1);
        }}
      />
    );
  if (preparing && data)
    return (
      <PreparePayroll
        base={base}
        csrf={csrf}
        runs={data.items}
        navigate={navigate}
        cancel={() => setPreparing(false)}
        done={(id) => {
          setPreparing(false);
          setSelected(id);
        }}
      />
    );
  return (
    <div className="payroll">
      {can('payroll.create') && (
        <PageActions>
          <Button onClick={() => setPreparing(true)}>Run payroll</Button>
        </PageActions>
      )}
      <p className="page-lede">
        Pay one month at a time: create a draft, calculate, review and approve,
        then finalize.
      </p>
      {data ? (
        <DataList
          caption="Payroll runs"
          rows={data.items}
          rowKey={(r) => r.id}
          empty={
            <EmptyState title="No payrolls yet" headingLevel={2}>
              <p>Choose Run payroll to start your first month.</p>
            </EmptyState>
          }
          columns={[
            {
              key: 'month',
              header: 'Month',
              primary: true,
              cell: (r) => (
                <button
                  type="button"
                  className="row-link"
                  aria-label={`Open ${monthName(r.startsOn)} payroll`}
                  onClick={() => setSelected(r.id)}
                >
                  {monthName(r.startsOn)}
                </button>
              ),
            },
            {
              key: 'paid',
              header: 'Pay date',
              cell: (r) => date(r.paymentDate),
            },
            {
              key: 'rules',
              header: 'Rules',
              phoneHidden: true,
              cell: (r) => r.configurationVersion,
            },
            {
              key: 'status',
              header: 'Status',
              cell: (r) => <RunStatus run={r} />,
            },
          ]}
        />
      ) : (
        <Loading error={error} />
      )}
      {/* A setting, not the page's task: its save button is secondary. */}
      <div className="quiet-actions">
        <ProrationSetting
          base={base}
          csrf={csrf}
          canView={can('company.view')}
          canEdit={can('compensation.edit')}
        />
      </div>
    </div>
  );
}

const steps = [
  'Create draft',
  'Calculate',
  'Review and approve',
  'Finalize',
  'Payslips and filing',
];

function Stepper({ current }: { current: number }) {
  return (
    <div className="run-stepper">
      <p className="run-step-now" aria-hidden="true">
        {current < steps.length
          ? `Step ${current + 1} of ${steps.length}: ${steps[current]}`
          : 'All steps done'}
      </p>
      <ol className="run-steps" aria-label="Payroll steps">
        {steps.map((label, index) => (
          <li
            key={label}
            className={index < current ? 'done' : ''}
            aria-current={index === current ? 'step' : undefined}
          >
            <span className="run-step-marker" aria-hidden="true">
              {index < current ? <StatusIcon kind="success" /> : index + 1}
            </span>
            <span className="run-step-label">
              {label}
              {index < current && (
                <span className="visually-hidden">, done</span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function PreparePayroll({
  base,
  csrf,
  runs,
  navigate,
  cancel,
  done,
}: CompanyProps & {
  runs: Run[];
  navigate: Navigate;
  cancel: () => void;
  done: (id: string) => void;
}) {
  const formId = useId();
  // Monthly periods and additional (off-cycle) ones for bonuses (ADR 0024).
  const periods = useRemote<{ items: Period[] }>(
    `${base}/payroll-periods?limit=100`,
  );
  const configurations = useRemote<{ items: Configuration[] }>(
    `${base}/statutory-configurations?status=verified&limit=100`,
  );
  // Every active employee in one list (up to the run limit), so the default
  // selection is everyone, not just the first page shown.
  const [employeePage, setEmployeePage] = useState(0);
  const staff = useRemote<{
    items: Employee[];
    limit: number;
    overLimit: boolean;
  }>(`${base}/payroll-run-candidates`);
  const shown = (staff.data?.items ?? []).slice(
    employeePage * 100,
    employeePage * 100 + 100,
  );
  const taken = useMemo(
    () =>
      new Set(
        runs
          .filter((r) => !r.cancelledAt)
          .map((r) => `${r.startsOn}:${r.endsOn}`),
      ),
    [runs],
  );
  const open = useMemo(
    () =>
      (periods.data?.items ?? [])
        .filter((p) => !taken.has(`${p.startsOn}:${p.endsOn}`))
        .sort((a, b) => a.startsOn.localeCompare(b.startsOn)),
    [periods.data, taken],
  );
  const [periodId, setPeriodId] = useState('');
  const period = open.find((p) => p.id === periodId) ?? open[0];
  const covering = (configurations.data?.items ?? []).filter(
    (c) =>
      period &&
      c.effectiveFrom <= period.startsOn &&
      (!c.effectiveTo || c.effectiveTo >= period.endsOn),
  );
  const [configurationId, setConfigurationId] = useState('');
  const configuration =
    covering.find((c) => c.id === configurationId) ?? covering[0];
  // Everyone active is included by default (derived, not stored) until the
  // person changes the selection.
  // An additional payroll pays only one-off amounts, so nobody is chosen
  // until the person picks who gets one.
  const additional = period?.kind === 'off_cycle';
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const chosen =
    picked ??
    new Set(additional ? [] : (staff.data?.items ?? []).map((e) => e.id));
  const setChosen = (update: (current: Set<string>) => Set<string>) =>
    setPicked(update(chosen));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  const loadError = periods.error || configurations.error || staff.error;
  const loading = !periods.data || !configurations.data || !staff.data;

  return (
    <section className="run" aria-labelledby={`${formId}-title`}>
      <BackButton onClick={cancel}>Back to payroll runs</BackButton>
      <h2 id={`${formId}-title`} className="run-title">
        {period
          ? `${monthName(period.startsOn)}${additional ? ' additional' : ''} payroll`
          : 'Run payroll'}
      </h2>
      <Stepper current={0} />
      {loading ? (
        <Loading error={loadError} />
      ) : !open.length ? (
        <div className="notice">
          Every saved month already has a payroll.{' '}
          {navigate && (
            <button
              type="button"
              className="text-button"
              onClick={() => navigate('Payroll periods')}
            >
              Add the next pay month
            </button>
          )}
        </div>
      ) : (
        <form
          className="run-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !period || !configuration) return;
            if (!chosen.size) {
              setFailure('Choose at least one person to pay.');
              return;
            }
            setBusy(true);
            setFailure('');
            void request<{ id: string }>(`${base}/payroll-runs`, {
              csrf,
              body: {
                payrollPeriodId: period.id,
                statutoryConfigurationId: configuration.id,
                employeeIds: [...chosen],
              },
            })
              .then((run) => done(run.id))
              .catch((e: unknown) =>
                setFailure(e instanceof Error ? e.message : String(e)),
              )
              .finally(() => setBusy(false));
          }}
        >
          <div className="form-field">
            <label htmlFor={`${formId}-month`}>Month</label>
            <select
              id={`${formId}-month`}
              value={period?.id ?? ''}
              onChange={(e) => {
                setPeriodId(e.target.value);
                setConfigurationId('');
                setPicked(null);
              }}
            >
              {open.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.kind === 'off_cycle'
                    ? `Additional payroll ${p.code}`
                    : monthName(p.startsOn)}
                  , paid {longDate(p.paymentDate)}
                </option>
              ))}
            </select>
            <small>
              {additional
                ? "An additional payroll pays only one-off amounts, such as a bonus or overtime, after the month's regular payroll is finalized. Choose who gets one, then add the amounts on the next screen."
                : 'Payroll covers the whole month. People who start or leave during it are paid for the days worked.'}
            </small>
          </div>

          <div className="form-field">
            {covering.length > 1 ? (
              <>
                <label htmlFor={`${formId}-rules`}>Statutory rules</label>
                <select
                  id={`${formId}-rules`}
                  value={configuration?.id ?? ''}
                  onChange={(e) => setConfigurationId(e.target.value)}
                >
                  {covering.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.version}, from {longDate(c.effectiveFrom)}
                    </option>
                  ))}
                </select>
              </>
            ) : configuration ? (
              <p className="run-rules">
                <StatusIcon kind="success" />
                <span>
                  Using verified rules {configuration.version}, from{' '}
                  {longDate(configuration.effectiveFrom)}.
                </span>
              </p>
            ) : (
              <div className="notice error">
                No verified statutory rules cover this month.{' '}
                {navigate && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => navigate('Statutory rules')}
                  >
                    Review statutory rules
                  </button>
                )}
              </div>
            )}
          </div>

          <fieldset className="run-people">
            <legend>
              People to pay: {chosen.size} of {staff.data!.items.length} active
            </legend>
            {staff.data!.overLimit && (
              <p className="notice">
                More than {staff.data!.limit.toLocaleString('en-GB')} people are
                active. A payroll run can pay at most{' '}
                {staff.data!.limit.toLocaleString('en-GB')}; the first{' '}
                {staff.data!.limit.toLocaleString('en-GB')} by employee number
                are listed.
              </p>
            )}
            <details>
              <summary>Choose who to include</summary>
              <div className="run-people-actions">
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    setChosen(
                      (current) =>
                        new Set([...current, ...shown.map((e) => e.id)]),
                    )
                  }
                >
                  Include everyone shown
                </button>
              </div>
              <div className="selection-list">
                {shown.map((e) => (
                  <label className="selection-row" key={e.id}>
                    <input
                      type="checkbox"
                      checked={chosen.has(e.id)}
                      onChange={(event) =>
                        setChosen((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(e.id);
                          else next.delete(e.id);
                          return next;
                        })
                      }
                    />
                    <span>
                      <strong>
                        {e.givenName} {e.familyName}
                      </strong>
                      <small>{e.employeeNumber}</small>
                    </span>
                  </label>
                ))}
              </div>
              {staff.data!.items.length > 100 && (
                <div className="pagination">
                  <button
                    type="button"
                    className="secondary"
                    disabled={!employeePage}
                    onClick={() => setEmployeePage((v) => v - 1)}
                  >
                    Previous 100
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={
                      (employeePage + 1) * 100 >= staff.data!.items.length
                    }
                    onClick={() => setEmployeePage((v) => v + 1)}
                  >
                    Next 100
                  </button>
                </div>
              )}
            </details>
          </fieldset>

          {failure && (
            <p className="notice error" role="alert">
              {failure}
            </p>
          )}
          <div className="run-actions">
            <button type="submit" disabled={busy || !configuration}>
              {busy ? 'Creating draft…' : 'Create draft'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Net-pay change from the previous finalized month, from two API responses. */
function netChange(current: Money | undefined, previous: Money | undefined) {
  if (!current || !previous) return undefined;
  const minor = (m: Money) => {
    const [whole = '0', fraction = ''] = m.amount.replace(/^-/, '').split('.');
    const value =
      BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
    return m.amount.startsWith('-') ? -value : value;
  };
  const diff = minor(current) - minor(previous);
  if (diff === 0n) return 'No change';
  const absolute = diff < 0n ? -diff : diff;
  const text = currency({
    amount: `${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`,
    currency: 'ZMW',
    scale: 2,
  });
  return `${diff > 0n ? '+' : '−'} ${text}`;
}

/** People per page on the run screen; the API allows up to 200. */
const runPageSize = 50;

function PayrollRun({
  base,
  csrf,
  runId,
  can,
  back,
  navigate,
}: CompanyProps & {
  runId: string;
  can: (permission: string) => boolean;
  back: () => void;
  navigate: Navigate;
}) {
  const [revision, setRevision] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [explaining, setExplaining] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<RunDetail['page']['sort']>('name');
  const [offset, setOffset] = useState(0);
  const ids = useId();
  const path = `${base}/payroll-runs/${runId}`;
  // One page of people at a time (P30); totals always cover the whole run.
  const { data, error } = useRemote<RunDetail>(
    `${path}?limit=${runPageSize}&offset=${offset}&sort=${sort}&search=${encodeURIComponent(search)}`,
    revision,
  );
  if (!data) return <Loading error={error} />;
  const finalized = data.status === 'finalized';
  const reversed = !!data.reversedAt;
  const cancelled = !!data.cancelledAt;
  const calculated = data.status === 'calculated' && !cancelled;
  const approved = data.status === 'approved' && !cancelled;
  const draft = data.status === 'draft' && !cancelled;
  const current = cancelled
    ? -1
    : draft
      ? 1
      : calculated
        ? 2
        : approved
          ? 3
          : 5;
  const month =
    data.kind === 'off_cycle'
      ? `${monthName(data.startsOn)} additional`
      : monthName(data.startsOn);
  const explained = data.employees.find((e) => e.id === explaining);
  const showChange = !!data.previousRun && data.status !== 'draft';
  const shownTo = Math.min(data.page.offset + runPageSize, data.page.matching);
  const total = (key: string) => currency(data.totals[key]);

  return (
    <section className="run" aria-labelledby="run-title">
      <BackButton onClick={back}>Back to payroll runs</BackButton>
      <div className="run-heading">
        <h2 id="run-title" className="run-title">
          {month} payroll
        </h2>
        <RunStatus run={data} />
      </div>
      <p className="run-meta">
        Paid on {longDate(data.paymentDate)} to {people(data.employeeCount)}.
      </p>
      {!cancelled && <Stepper current={current} />}

      {/* One next step per state */}
      {draft && (
        <div className="run-next">
          <p>
            Calculate to work out pay, PAYE, NAPSA and NHIMA for each person. If
            someone can't be calculated, you'll see why here.
          </p>
          {can('payroll.create') ? (
            <ActionButton
              className="primary"
              action={async () => {
                await request(`${path}/calculate`, {
                  csrf,
                  body: { expectedVersion: data.version },
                });
                setConfirmed(false);
                setRevision((v) => v + 1);
              }}
            >
              Calculate draft
            </ActionButton>
          ) : (
            <p className="run-waiting">
              <StatusIcon kind="info" />A Payroll Manager will calculate it.
            </p>
          )}
        </div>
      )}

      {data.status !== 'draft' && (
        <dl className="run-totals">
          <div className="run-total-net">
            <dt>Net pay</dt>
            <dd>{total('netPay')}</dd>
          </div>
          <div>
            <dt>Gross pay</dt>
            <dd>{total('grossPay')}</dd>
          </div>
          <div>
            <dt>PAYE</dt>
            <dd>{total('paye')}</dd>
          </div>
          <div>
            <dt>NAPSA, employees</dt>
            <dd>{total('napsa')}</dd>
          </div>
          <div>
            <dt>NHIMA, employees</dt>
            <dd>{total('nhima')}</dd>
          </div>
          <div>
            <dt>Other deductions</dt>
            <dd>{total('otherDeductions')}</dd>
          </div>
          <div>
            <dt>Cost to the business</dt>
            <dd>{total('employerCost')}</dd>
          </div>
        </dl>
      )}

      <section className="run-people-list" aria-labelledby="run-people-title">
        <h3 id="run-people-title">People</h3>
        {data.employeeCount > runPageSize && (
          <div className="toolbar">
            <div className="field toolbar-search">
              <label htmlFor={`${ids}-search`}>Find a person</label>
              <input
                id={`${ids}-search`}
                type="search"
                placeholder="Name or employee number"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
              />
            </div>
            <div className="field">
              <label htmlFor={`${ids}-sort`}>Sort by</label>
              <select
                id={`${ids}-sort`}
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value as RunDetail['page']['sort']);
                  setOffset(0);
                }}
              >
                <option value="name">Name</option>
                <option value="number">Employee number</option>
                <option value="net-pay">Net pay, highest first</option>
              </select>
            </div>
          </div>
        )}
        <DataTable
          caption={`People in ${month} payroll`}
          // Phones: person, net pay, change and Explain; the rest is in Explain.
          phoneColumns={showChange ? [0, 6, 7, 8] : [0, 6, 7]}
          numeric={[1, 2, 3, 4, 5, 6, ...(showChange ? [7] : [])]}
          columns={[
            'Person',
            'Gross pay',
            'PAYE',
            'NAPSA',
            'NHIMA',
            'Other',
            'Net pay',
            ...(showChange ? ['Change from last month'] : []),
            '',
          ]}
          // The server sorts (alphabetical by name unless chosen otherwise),
          // so the order is the same every time the run is opened.
          rows={data.employees.map((e) => {
            const name = e.identity?.name ?? 'Employee';
            return [
              <span className="run-person">
                <strong>{name}</strong>
                <small>{e.identity?.employeeNumber}</small>
              </span>,
              currency(e.outcome?.grossPay),
              currency(e.outcome?.paye),
              currency(e.outcome?.napsa),
              currency(e.outcome?.nhima),
              currency(e.outcome?.otherDeductions),
              <strong>{currency(e.outcome?.netPay)}</strong>,
              ...(showChange
                ? [
                    netChange(
                      e.outcome?.netPay,
                      e.previousNetPay ?? undefined,
                    ) ?? 'New this month',
                  ]
                : []),
              <button
                type="button"
                className="text-button"
                disabled={!e.outcome}
                aria-label={`Explain net pay for ${name}`}
                onClick={() => setExplaining(e.id)}
              >
                Explain
              </button>,
            ];
          })}
        />
        {data.page.matching === 0 && data.page.search !== '' && (
          <p className="muted">
            No one in this payroll matches "{data.page.search}".
          </p>
        )}
        {data.page.matching > runPageSize && (
          <div className="pagination">
            <span>
              {data.page.offset + 1}–{shownTo} of {data.page.matching}
            </span>
            <div className="pagination-buttons">
              <Button
                variant="secondary"
                disabled={data.page.offset === 0}
                onClick={() => setOffset((v) => Math.max(0, v - runPageSize))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                disabled={shownTo >= data.page.matching}
                onClick={() => setOffset((v) => v + runPageSize)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </section>

      {calculated && (
        <div className="run-next">
          <h3>Review and approve</h3>
          <p>
            Check each person's pay and deductions, including tax paid earlier
            this year. Approval freezes this calculation so it can be finalized.
          </p>
          {can('payroll.approve') ? (
            <>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                I have reviewed this payroll and its statutory deductions.
              </label>
              <ActionButton
                disabled={!confirmed}
                className="primary"
                action={async () => {
                  await request(`${path}/approve`, {
                    csrf,
                    body: { expectedVersion: data.version, confirmed: true },
                  });
                  setConfirmed(false);
                  setRevision((v) => v + 1);
                }}
              >
                Approve payroll
              </ActionButton>
            </>
          ) : (
            <p className="run-waiting">
              <StatusIcon kind="info" />A Payroll Manager will approve it.
            </p>
          )}
        </div>
      )}

      {approved && (
        <div className="run-next run-next--final">
          <h3>Finalize {month} payroll</h3>
          <p>
            Finalizing locks these amounts permanently and makes payslips and
            reports available. Finalized payroll can't be edited. Correct it
            later with one-off amounts in another payroll, or, if it was not
            filed, an Owner or Administrator can reverse it.
          </p>
          {can('payroll.finalize') ? (
            <>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                I confirm this approved payroll is ready to finalize.
              </label>
              <ActionButton
                disabled={!confirmed}
                className="primary"
                action={async () => {
                  await request(`${path}/finalize`, {
                    csrf,
                    body: { expectedVersion: data.version, confirmed: true },
                  });
                  setRevision((v) => v + 1);
                }}
              >
                Finalize payroll
              </ActionButton>
            </>
          ) : (
            <p className="run-waiting">
              <StatusIcon kind="info" />A Payroll Manager will finalize it.
            </p>
          )}
        </div>
      )}

      {reversed && (
        <div className="run-next">
          <Notice title="Payroll reversed">
            Reversed on {date(data.reversedAt!)}: {data.reversalReason}. It is
            kept as a record and can't be paid, filed or sent as payslips. Run
            this month again to pay the corrected amounts.
          </Notice>
          <ActionButton
            action={() =>
              download(`${path}/documents/register`, 'payroll-register.csv')
            }
          >
            Payroll register CSV
          </ActionButton>
        </div>
      )}

      {finalized && !reversed && can('payroll.reverse') && (
        <details className="run-more">
          <summary>Reverse finalized payroll</summary>
          <p>
            Only for payroll that was not filed with ZRA, NAPSA or NHIMA and
            that no later payroll builds on. Nothing is deleted: this payroll is
            kept and marked reversed, and the month can be run again. If anyone
            was paid, recover the money first.
          </p>
          <EntryForm
            title="Reverse this payroll"
            submit="Reverse payroll"
            fields={[
              {
                name: 'reason',
                label: 'Why is it being reversed? (at least 10 characters)',
                maxLength: 500,
              },
            ]}
            submitVariant="secondary"
            action={async (values) => {
              await request(`${path}/reverse`, {
                csrf,
                body: {
                  expectedVersion: data.version,
                  reason: values.reason,
                  confirmed: true,
                },
              });
              setRevision((v) => v + 1);
              return 'Payroll reversed.';
            }}
          />
        </details>
      )}

      {finalized && !reversed && (
        <div className="run-next">
          <Notice tone="success" title="Payroll finalized">
            Finalized on {date(data.finalizedAt!)}. Paying people and filing
            returns are separate steps.
          </Notice>
          <h3>Payslips and records</h3>
          <div className="run-documents">
            <ActionButton
              className="primary"
              action={() =>
                download(`${path}/documents/payslips`, 'payslips.pdf')
              }
            >
              Download payslips
            </ActionButton>
            <ActionButton
              action={() =>
                download(`${path}/documents/register`, 'payroll-register.csv')
              }
            >
              Payroll register CSV
            </ActionButton>
            {can('payments.export') && (
              <ActionButton
                action={() =>
                  download(
                    `${path}/documents/payments`,
                    'payment-instructions.csv',
                  )
                }
              >
                Payment instructions
              </ActionButton>
            )}
          </div>
          {navigate && (
            <>
              <h3>Next</h3>
              <div className="run-documents">
                <button
                  type="button"
                  className="text-button"
                  onClick={() => navigate('ZRA returns')}
                >
                  Record filings
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => navigate('Bank batches')}
                >
                  Bank files and reconciliation
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => navigate('Reports')}
                >
                  Statutory schedules
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {finalized && !reversed && (
        <PayslipDelivery
          path={path}
          csrf={csrf}
          canResend={can('payroll.finalize')}
        />
      )}

      {!cancelled && data.payrollPeriodId && (
        <PayInputs
          base={base}
          csrf={csrf}
          periodId={data.payrollPeriodId}
          canEdit={!finalized && can('compensation.edit')}
          onChanged={() => setRevision((v) => v + 1)}
          defaultOpen={draft && data.kind === 'off_cycle'}
        />
      )}

      {!draft && !cancelled && (
        <PayrollComparison
          base={base}
          csrf={csrf}
          runId={runId}
          canPrepare={can('payroll.create')}
        />
      )}

      {cancelled && (
        <p className="notice">
          This payroll was cancelled: {data.cancellationReason}. Its records are
          kept. You can run this month again.
        </p>
      )}

      {!finalized && !cancelled && (
        <details className="run-more">
          <summary>More actions</summary>
          {calculated && can('payroll.create') && (
            <ActionButton
              action={async () => {
                await request(`${path}/calculate`, {
                  csrf,
                  body: { expectedVersion: data.version },
                });
                setConfirmed(false);
                setRevision((v) => v + 1);
              }}
            >
              Recalculate
            </ActionButton>
          )}
          <EntryForm
            title="Cancel this payroll"
            submit="Cancel payroll"
            fields={[
              {
                name: 'reason',
                label: 'Reason for cancelling',
                maxLength: 500,
              },
            ]}
            action={async (values) => {
              await request(`${path}/cancel`, {
                csrf,
                body: { reason: values.reason, expectedVersion: data.version },
              });
              setRevision((v) => v + 1);
              return 'Payroll cancelled.';
            }}
          >
            <p className="muted">
              Use this to change who is included or which rules apply. The
              calculation records are kept and you can run the month again.
            </p>
          </EntryForm>
        </details>
      )}

      <ExplainNetPay
        open={!!explained}
        onClose={() => setExplaining('')}
        name={explained?.identity?.name ?? 'Employee'}
        startsOn={data.startsOn}
        outcome={explained?.outcome ?? null}
        proration={explained?.proration ?? null}
        rulesVersion={data.configurationVersion}
      />
    </section>
  );
}
