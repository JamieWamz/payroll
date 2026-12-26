import { brand } from './brand';
import { useId, useState } from 'react';
import { TextField } from './ui/Field';
import { request, download } from './api';
import { ActionButton, DataTable, EntryForm, Loading } from './components';
import { EmployeeImportWizard } from './EmployeeImportWizard';
import { EmployeeDocuments } from './Documents';
import {
  EmployeeContactPanel,
  ProfileReview,
  ProfileReviewQueue,
} from './ProfileReviews';
import './ui/people.css';
import { BackButton } from './ui/BackButton';
import { Button } from './ui/Button';
import { DataList } from './ui/DataList';
import { EmptyState, Notice, StatusBadge } from './ui/Feedback';
import { PageActions, Section } from './ui/Layout';
import { useRemote } from './useRemote';
import type { CompanyProps } from './Workspace';
import {
  currency,
  date,
  type Employee,
  type Employment,
  type Money,
  type Run,
} from './payroll-types';

export function Employees({ base, csrf, permissions = [] }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('active');
  const [sort, setSort] = useState('name');
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState('');
  const [reviewing, setReviewing] = useState('');
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(0);
  const ids = useId();
  const { data, error } = useRemote<{ items: Employee[] }>(
    `${base}/employees?limit=25&offset=${offset}&search=${encodeURIComponent(search)}&sort=${sort}${status ? `&status=${status}` : ''}`,
    revision,
  );
  const canReview = permissions.includes('employee.edit');
  if (reviewing)
    return (
      <ProfileReview
        key={reviewing}
        base={base}
        csrf={csrf}
        requestId={reviewing}
        back={(changed) => {
          const id = reviewing;
          setReviewing('');
          if (changed) setRevision((v) => v + 1);
          // Back to the same row, or (once it has been decided and left
          // the queue) to the page heading.
          window.requestAnimationFrame(() =>
            (
              document.querySelector<HTMLElement>(`[data-review="${id}"]`) ??
              document.querySelector<HTMLElement>('h1[tabindex]')
            )?.focus(),
          );
        }}
      />
    );
  if (selected)
    return (
      <EmployeeProfile
        key={selected}
        base={base}
        csrf={csrf}
        permissions={permissions}
        employeeId={selected}
        back={() => {
          setSelected('');
          setRevision((v) => v + 1);
        }}
      />
    );
  return (
    <>
      <PageActions>
        <Button
          variant="secondary"
          aria-expanded={importing}
          onClick={() => {
            setImporting(!importing);
            setAdding(false);
          }}
        >
          {importing ? 'Close import' : 'Import employees'}
        </Button>
        <Button
          aria-expanded={adding}
          onClick={() => {
            setAdding(!adding);
            setImporting(false);
          }}
        >
          {adding ? 'Close employee form' : 'Add employee'}
        </Button>
      </PageActions>
      <p className="page-lede">
        Employee records, employment history and payroll details in one place.
      </p>
      {canReview && (
        <ProfileReviewQueue
          base={base}
          revision={revision}
          onOpen={setReviewing}
        />
      )}
      {imported > 0 && (
        <Notice tone="success" role="status">
          {imported} employees and their monthly salaries imported. Open each
          profile to review tax and banking details.
        </Notice>
      )}
      {importing && (
        <EmployeeImportWizard
          base={base}
          csrf={csrf}
          permissions={permissions}
          done={(count) => {
            setImported(count);
            setImporting(false);
            setRevision((v) => v + 1);
          }}
        />
      )}
      {adding && (
        <EntryForm
          title="Add an employee"
          submit="Save employee"
          columns
          fields={[
            { name: 'givenName', label: 'First name' },
            { name: 'familyName', label: 'Last name' },
            { name: 'employeeNumber', label: 'Employee number' },
            { name: 'positionTitle', label: 'Job title' },
            { name: 'startsOn', label: 'Employment start', type: 'date' },
            {
              name: 'endsOn',
              label: 'Contract end (optional)',
              type: 'date',
              optional: true,
            },
          ]}
          action={async ({
            positionTitle,
            startsOn,
            endsOn,
            employeeNumber,
            ...names
          }) => {
            const employee = await request<{ id: string }>(
              `${base}/employees`,
              {
                csrf,
                body: {
                  employeeNumber,
                  ...names,
                  employment: {
                    positionTitle,
                    startsOn,
                    ...(endsOn ? { endsOn } : {}),
                  },
                },
              },
            );
            setSelected(employee.id);
            return 'Employee saved.';
          }}
        />
      )}
      <section className="directory" aria-label="Employee directory">
        <div className="toolbar">
          <div className="field toolbar-search">
            <label htmlFor={`${ids}-search`}>Search employees</label>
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
            <label htmlFor={`${ids}-status`}>Status</label>
            <select
              id={`${ids}-status`}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setOffset(0);
              }}
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              <option value="">All employees</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${ids}-sort`}>Sort by</label>
            <select
              id={`${ids}-sort`}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value);
                setOffset(0);
              }}
            >
              <option value="name">Name</option>
              <option value="number">Employee number</option>
            </select>
          </div>
        </div>
        {data ? (
          <>
            <DataList
              caption="Employees"
              rows={data.items}
              rowKey={(e) => e.id}
              empty={
                <EmptyState
                  headingLevel={3}
                  title={
                    search || status !== 'active'
                      ? 'Nobody matches'
                      : 'No employees yet'
                  }
                >
                  <p>
                    {search
                      ? 'No employees match this search. Change the name or filters.'
                      : 'No employees in this view. Add an employee to prepare payroll.'}
                  </p>
                </EmptyState>
              }
              columns={[
                {
                  key: 'person',
                  header: 'Name',
                  primary: true,
                  cell: (e) => (
                    <button
                      type="button"
                      className="employee-link"
                      onClick={() => setSelected(e.id)}
                    >
                      <span className="avatar" aria-hidden="true">
                        {e.givenName[0]}
                        {e.familyName[0]}
                      </span>
                      <span className="person-cell">
                        <strong>
                          {e.givenName} {e.familyName}
                        </strong>
                        {e.employments?.[0]?.positionTitle && (
                          <small>{e.employments[0].positionTitle}</small>
                        )}
                      </span>
                    </button>
                  ),
                },
                {
                  key: 'number',
                  header: 'Employee number',
                  cell: (e) => e.employeeNumber,
                },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (e) => <EmployeeStatus status={e.status} />,
                },
              ]}
            />
            <div className="pagination">
              <span>
                {data.items.length
                  ? `${offset + 1}–${offset + data.items.length}`
                  : '0'}{' '}
                employees shown
              </span>
              <div className="pagination-buttons">
                <Button
                  variant="secondary"
                  disabled={offset === 0}
                  onClick={() => setOffset((v) => Math.max(0, v - 25))}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  disabled={data.items.length < 25}
                  onClick={() => setOffset((v) => v + 25)}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        ) : (
          <Loading error={error} />
        )}
      </section>
    </>
  );
}

function EmployeeStatus({ status }: { status: string }) {
  return (
    <StatusBadge tone={status === 'active' ? 'success' : 'neutral'}>
      {status === 'active'
        ? 'Active'
        : status === 'archived'
          ? 'Archived'
          : status}
    </StatusBadge>
  );
}

function EmployeeProfile({
  base,
  csrf,
  permissions = [],
  employeeId,
  back,
}: CompanyProps & { employeeId: string; back: () => void }) {
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState('Personal');
  const employee = useRemote<Employee>(
    `${base}/employees/${employeeId}`,
    revision,
  );
  const seesLogin = permissions.includes('employee.invite');
  const [loginRevision, setLoginRevision] = useState(0);
  const login = useRemote<EmployeeLoginState>(
    seesLogin ? `${base}/employees/${employeeId}/login` : '',
    loginRevision,
  );
  const reload = () => setRevision((v) => v + 1);
  if (!employee.data) return <Loading error={employee.error} />;
  const e = employee.data;
  // An invitation to send, or a login left open after someone leaves, is
  // something to do, so it comes first. Otherwise it follows the details.
  const loginSettled =
    e.status === 'active' &&
    (login.data?.status === 'active' || login.data?.status === 'disabled');
  const loginPanel = seesLogin && (
    <EmployeeLogin
      base={base}
      csrf={csrf}
      employeeId={e.id}
      employeeNumber={e.employeeNumber}
      employeeActive={e.status === 'active'}
      name={e.givenName}
      login={login.data}
      error={login.error}
      changed={() => setLoginRevision((v) => v + 1)}
    />
  );
  return (
    <>
      <BackButton onClick={back}>All people</BackButton>
      <section className="profile-heading" aria-labelledby="profile-name">
        <span className="avatar large" aria-hidden="true">
          {e.givenName[0]}
          {e.familyName[0]}
        </span>
        <div className="profile-heading-text">
          <h2 id="profile-name">
            {e.givenName} {e.familyName}
          </h2>
          <p>
            {e.employeeNumber} ·{' '}
            {e.employments[0]?.positionTitle ?? 'No employment recorded'}
          </p>
        </div>
        <EmployeeStatus status={e.status} />
      </section>
      {!loginSettled && loginPanel}
      <div className="tabs" role="tablist" aria-label="Employee sections">
        {[
          'Personal',
          'Employment',
          'Compensation',
          'Tax & banking',
          'Payroll history',
          ...(permissions.includes('documents.view') ? ['Documents'] : []),
        ].map((t) => (
          <button
            role="tab"
            aria-selected={tab === t}
            key={t}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === 'Personal' && (
        <>
          <EntryForm
            key={revision}
            variant="plain"
            columns
            title="Personal information"
            submit="Save changes"
            fields={[
              {
                name: 'givenName',
                label: 'First name',
                defaultValue: e.givenName,
              },
              {
                name: 'familyName',
                label: 'Last name',
                defaultValue: e.familyName,
              },
              {
                name: 'employeeNumber',
                label: 'Employee number',
                defaultValue: e.employeeNumber,
              },
            ]}
            action={async (values) => {
              await request(`${base}/employees/${e.id}`, {
                csrf,
                method: 'PATCH',
                body: { ...values, expectedVersion: e.version },
              });
              reload();
              return 'Employee details saved.';
            }}
          />
          {permissions.includes('employee.sensitive.view') && (
            <EmployeeContactPanel base={base} employeeId={e.id} />
          )}
          {loginSettled && loginPanel}
        </>
      )}
      {tab === 'Employment' && (
        <>
          <Section title="Employment history" variant="plain">
            <DataTable
              caption="Jobs held"
              columns={['Position', 'Start', 'End']}
              rows={e.employments.map((j) => [
                j.positionTitle,
                date(j.startsOn),
                j.endsOn ? date(j.endsOn) : 'Ongoing',
              ])}
            />
          </Section>
          {e.employments
            .filter((j) => !j.endsOn)
            .map((j) => (
              <EntryForm
                key={j.id}
                variant="plain"
                submitVariant="secondary"
                title={`End employment · ${j.positionTitle}`}
                submit="Record employment end"
                fields={[
                  {
                    name: 'endsOn',
                    label: 'Last day of employment',
                    type: 'date',
                  },
                ]}
                action={async (values) => {
                  await request(
                    `${base}/employees/${e.id}/employments/${j.id}`,
                    {
                      csrf,
                      method: 'PATCH',
                      body: { ...values, expectedVersion: j.version },
                    },
                  );
                  reload();
                  return 'Employment end recorded.';
                }}
              >
                <p className="muted">
                  End salary and component histories first. Previous finalized
                  payroll remains available.
                </p>
              </EntryForm>
            ))}
          {e.status === 'active' && (
            <EntryForm
              variant="plain"
              columns
              submitVariant="secondary"
              title="Add employment"
              submit="Save employment"
              fields={[
                { name: 'positionTitle', label: 'Job title' },
                { name: 'startsOn', label: 'Start date', type: 'date' },
                {
                  name: 'endsOn',
                  label: 'Contract end',
                  type: 'date',
                  optional: true,
                },
              ]}
              action={async (values) => {
                await request(`${base}/employees/${e.id}/employments`, {
                  csrf,
                  body: values,
                });
                reload();
                return 'Employment saved.';
              }}
            />
          )}
          <ActionButton
            disabled={
              e.status === 'archived' || e.employments.some((j) => !j.endsOn)
            }
            action={async () => {
              await request(`${base}/employees/${e.id}`, {
                csrf,
                method: 'PATCH',
                body: { status: 'archived', expectedVersion: e.version },
              });
              reload();
            }}
          >
            Archive employee
          </ActionButton>
          <p className="muted">
            Archiving requires all employment records to have an end date.
          </p>
        </>
      )}
      {tab === 'Compensation' && (
        <>
          {e.employments.length ? (
            e.employments.map((j) => (
              <Compensation key={j.id} base={base} csrf={csrf} employment={j} />
            ))
          ) : (
            <EmptyState title="No employment yet" headingLevel={3}>
              <p>Add employment before setting a salary.</p>
            </EmptyState>
          )}
        </>
      )}
      {tab === 'Tax & banking' && (
        <EmployeeDetails base={base} csrf={csrf} employeeId={e.id} />
      )}
      {tab === 'Documents' && (
        <EmployeeDocuments
          base={base}
          csrf={csrf}
          employeeId={e.id}
          canUpload={permissions.includes('documents.upload')}
        />
      )}
      {tab === 'Payroll history' && (
        <EmployeeHistory base={base} employeeId={e.id} />
      )}
    </>
  );
}
interface CompensationItem {
  id: string;
  amount: Money;
  startsOn: string;
  endsOn: string | null;
  version: number;
  code?: string;
  kind?: string;
  name?: string;
}
function Compensation({
  base,
  csrf,
  employment,
}: CompanyProps & { employment: Employment }) {
  const [revision, setRevision] = useState(0);
  const [ending, setEnding] = useState<{
    item: CompensationItem;
    kind: string;
  } | null>(null);
  const path = `${base}/employments/${employment.id}`;
  const { data, error } = useRemote<{
    salaries: CompensationItem[];
    components: CompensationItem[];
  }>(`${path}/compensation`, revision);
  const reload = () => setRevision((v) => v + 1);
  if (!data) return <Loading error={error} />;
  return (
    <>
      <Section
        title={`${employment.positionTitle} · Compensation`}
        variant="plain"
        description="Effective dates preserve salary history. End an existing salary before adding a replacement."
      >
        <DataTable
          caption={`Pay items for ${employment.positionTitle}`}
          columns={[
            'Component',
            'Amount / month',
            'Effective from',
            'Until',
            '',
          ]}
          rows={[
            ...data.salaries.map((i) => ({ item: i, kind: 'salaries' })),
            ...data.components.map((i) => ({ item: i, kind: 'components' })),
          ].map(({ item: i, kind }) => [
            i.name ?? 'Basic salary',
            currency(i.amount),
            date(i.startsOn),
            i.endsOn ? date(i.endsOn) : 'Ongoing',
            <button
              className="text-button"
              disabled={!!i.endsOn}
              onClick={() => setEnding({ item: i, kind })}
            >
              End / replace
            </button>,
          ])}
          empty="No salary set. Add basic pay below so this employee can be included in payroll."
        />
      </Section>
      {ending && (
        <EntryForm
          key={ending.item.id}
          title="End compensation period"
          submit="Save end date"
          fields={[
            { name: 'endsOn', label: 'Last applicable date', type: 'date' },
          ]}
          action={async (values) => {
            await request(`${path}/${ending.kind}/${ending.item.id}/end`, {
              csrf,
              body: { ...values, expectedVersion: ending.item.version },
            });
            setEnding(null);
            reload();
            return 'End date saved.';
          }}
        >
          <button
            className="secondary"
            type="button"
            onClick={() => setEnding(null)}
          >
            Cancel
          </button>
        </EntryForm>
      )}
      <div className="split-grid">
        <EntryForm
          title="Set monthly basic salary"
          submit="Save salary"
          fields={[
            {
              name: 'amount',
              label: 'Monthly basic pay (ZMW)',
              hint: 'Use a decimal amount, for example 8500.00.',
            },
            {
              name: 'startsOn',
              label: 'Effective from',
              type: 'date',
              defaultValue: employment.startsOn,
            },
            {
              name: 'endsOn',
              label: 'Effective until (optional)',
              type: 'date',
              optional: true,
            },
          ]}
          action={async (values) => {
            await request(`${path}/salaries`, { csrf, body: values });
            reload();
            return 'Salary saved.';
          }}
        />
        <EntryForm
          submitVariant="secondary"
          title="Add allowance or deduction"
          submit="Save component"
          fields={[
            {
              name: 'kind',
              label: 'Type',
              options: [
                { value: 'allowance', label: 'Allowance' },
                { value: 'deduction', label: 'Deduction' },
              ],
            },
            {
              name: 'code',
              label: 'Code',
              hint: 'Allowances need a matching treatment in statutory rules.',
            },
            { name: 'name', label: 'Description' },
            { name: 'amount', label: 'Amount per period (ZMW)' },
            { name: 'startsOn', label: 'Effective from', type: 'date' },
            {
              name: 'endsOn',
              label: 'Effective until (optional)',
              type: 'date',
              optional: true,
            },
          ]}
          action={async (values) => {
            await request(`${path}/components`, { csrf, body: values });
            reload();
            return 'Component saved.';
          }}
        />
      </div>
    </>
  );
}
function EmployeeDetails({
  base,
  csrf,
  employeeId,
}: CompanyProps & { employeeId: string }) {
  const [revision, setRevision] = useState(0);
  const path = `${base}/employees/${employeeId}/payroll-details`;
  const { data, error } = useRemote<{
    details: Record<string, string>;
    version: number;
    sensitiveHidden?: boolean;
  }>(path, revision);
  if (!data) return <Loading error={error} />;
  if (data.sensitiveHidden)
    return (
      <EmptyState title="Tax and bank details are hidden">
        <p>
          Your role can’t see NRC, TPIN, NAPSA, NHIMA or bank details. Ask your
          company’s Owner if you need them.
        </p>
      </EmptyState>
    );
  const groups = [
    {
      title: 'Tax & statutory identifiers',
      fields: [
        ['tpin', 'Employee TPIN'],
        ['napsaNumber', 'NAPSA number'],
        ['nhimaNumber', 'NHIMA number'],
        ['nrc', 'NRC / identity reference'],
        ['email', 'Email'],
      ],
    },
    {
      title: 'Banking instructions',
      fields: [
        ['bankName', 'Bank name'],
        ['accountName', 'Account holder'],
        ['accountNumber', 'Account number'],
        ['branchCode', 'Branch code'],
        ['bankCode', 'Bank routing code'],
      ],
    },
    {
      title: 'Opening statutory & tax balances',
      fields: [
        ['openingAsOf', 'Balances through'],
        ['openingTaxableIncome', 'Taxable income to date (ZMW)'],
        ['openingPaye', 'PAYE deducted to date (ZMW)'],
        ['openingNapsaEmployee', 'NAPSA employee contribution to date (ZMW)'],
        ['openingNapsaEmployer', 'NAPSA employer contribution to date (ZMW)'],
        ['openingNapsaEarnings', 'NAPSA subject earnings to date (ZMW)'],
      ],
    },
  ];
  return (
    <>
      <Notice tone="info">
        NRC, tax and bank details are personal data. Each time someone opens
        this tab, your company’s activity log records who it was.
      </Notice>
      {groups.map((group) => (
        <EntryForm
          key={`${group.title}:${revision}`}
          variant="plain"
          columns
          submitVariant="secondary"
          title={group.title}
          submit="Save details"
          fields={group.fields.map(([name, label]) => ({
            name: name!,
            label: label!,
            optional:
              name !== 'openingTaxableIncome' &&
              name !== 'openingPaye' &&
              name !== 'openingNapsaEmployee' &&
              name !== 'openingNapsaEmployer' &&
              name !== 'openingNapsaEarnings',
            defaultValue: data.details[name!] ?? '',
            ...(name === 'openingAsOf'
              ? {
                  type: 'date',
                  hint: 'Month-end date before the first payroll in this system. Enter reviewed zero balances explicitly when applicable.',
                }
              : name === 'email'
                ? { type: 'email' }
                : {}),
          }))}
          action={async (values) => {
            const next = { ...data.details };
            for (const [name] of group.fields)
              next[name!] = values[name!] ?? '';
            await request(path, {
              csrf,
              method: 'PUT',
              body: { expectedVersion: data.version, details: next },
            });
            setRevision((v) => v + 1);
            return 'Payroll details saved.';
          }}
        >
          {group.title === 'Opening tax balances' && (
            <p className="notice">
              Confirm these cumulative amounts against prior payroll records for
              the same tax year. They are used in PAYE calculations. Do not
              include payroll already finalized here.
            </p>
          )}
        </EntryForm>
      ))}
    </>
  );
}
function EmployeeHistory({
  base,
  employeeId,
}: {
  base: string;
  employeeId: string;
}) {
  const { data, error } = useRemote<{ items: Run[] }>(
    `${base}/payroll-runs?employeeId=${employeeId}&limit=100`,
  );
  return (
    <Section title="Payroll history and payslips" variant="plain">
      {data ? (
        <DataTable
          caption="Payslips by pay period"
          columns={['Period', 'Pay date', 'Status', 'Payslip']}
          rows={data.items.map((r) => [
            r.code,
            date(r.paymentDate),
            <StatusBadge
              tone={
                r.cancelledAt
                  ? 'neutral'
                  : r.status === 'finalized'
                    ? 'success'
                    : 'info'
              }
            >
              {r.cancelledAt
                ? 'Cancelled'
                : r.status.charAt(0).toUpperCase() + r.status.slice(1)}
            </StatusBadge>,
            <ActionButton
              disabled={r.status !== 'finalized'}
              action={() =>
                download(
                  `${base}/payroll-runs/${r.id}/documents/payslips?employeeId=${employeeId}`,
                  `payslip-${r.code}.pdf`,
                )
              }
            >
              Download PDF
            </ActionButton>,
          ])}
          empty="No payroll includes this employee yet. Prepare a payroll run after setting their salary."
        />
      ) : (
        <Loading error={error} />
      )}
    </Section>
  );
}

/** Invites an employee to sign in and see their own payslips and records. */
interface EmployeeLoginState {
  status: 'none' | 'invited' | 'active' | 'disabled';
  staff: boolean;
  invitationExpiresAt: string | null;
}

/**
 * The employee's own login, from HR's side: invite them, see that an
 * invitation is waiting, or disable the login when they leave. A former
 * employee keeps read-only access to their past payslips until then.
 */
function EmployeeLogin({
  base,
  csrf,
  employeeId,
  employeeNumber,
  employeeActive,
  name,
  login: data,
  error,
  changed,
}: {
  base: string;
  csrf: string;
  employeeId: string;
  employeeNumber: string;
  employeeActive: boolean;
  name: string;
  login: EmployeeLoginState | undefined;
  error: string;
  /** Reads the login again after an invitation or a change. */
  changed: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (error)
    return (
      <Notice tone="danger" role="alert">
        {error}
      </Notice>
    );
  if (!data) return null;
  if (data.status === 'none')
    return employeeActive ? (
      <SelfServiceInvite
        base={base}
        csrf={csrf}
        employeeId={employeeId}
        employeeNumber={employeeNumber}
        name={name}
        onInvited={changed}
      />
    ) : null;
  if (data.status === 'invited')
    return (
      <div className="self-service-invite">
        <StatusBadge tone="info">Invited</StatusBadge>
        <span>
          {name} has an invitation waiting
          {data.invitationExpiresAt
            ? `, which expires ${date(data.invitationExpiresAt)}`
            : ''}
          .
        </span>
      </div>
    );
  if (data.status === 'disabled')
    return (
      <div className="self-service-invite">
        <StatusBadge tone="neutral">Login disabled</StatusBadge>
        <span>{name} can’t sign in to this company.</span>
      </div>
    );
  return (
    <section className="employee-login" aria-labelledby="employee-login">
      <h3 id="employee-login">
        {name}’s login <StatusBadge tone="success">Can sign in</StatusBadge>
      </h3>
      <p>
        {employeeActive
          ? `${name} can sign in and see their own payslips.`
          : `${name} has left, but can still sign in to see their past payslips. Disable the login when they no longer need it.`}
      </p>
      {data.staff ? (
        <p className="muted">
          This login also has staff access. An Owner or Administrator can change
          it from Team.
        </p>
      ) : confirming ? (
        <div className="form-actions">
          <ActionButton
            className="danger"
            action={async () => {
              await request(`${base}/employees/${employeeId}/login/disable`, {
                csrf,
                body: {},
              });
              setConfirming(false);
              changed();
            }}
          >
            Disable {name}’s login
          </ActionButton>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Keep the login
          </Button>
        </div>
      ) : (
        <Button variant="secondary" onClick={() => setConfirming(true)}>
          Disable login
        </Button>
      )}
    </section>
  );
}

function SelfServiceInvite({
  base,
  csrf,
  employeeId,
  employeeNumber,
  name,
  onInvited,
}: {
  base: string;
  csrf: string;
  employeeId: string;
  employeeNumber: string;
  name: string;
  onInvited: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState('');
  if (link)
    return (
      <Section
        title="Invitation link created"
        className="invitation-result"
        region={false}
      >
        <p>
          We’ve emailed this link to {name}, and you can also send it yourself.
          It works once and expires in 48 hours. When {name} accepts, they see
          only their own records.
        </p>
        <p>
          {name} will also need their employee number,{' '}
          <strong>{employeeNumber}</strong>. Tell them separately, not in the
          same message as the link.
        </p>
        <div className="invitation-link">
          <TextField
            label="Invitation link"
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
          />
          <div className="form-actions">
            <ActionButton
              action={async () => {
                await navigator.clipboard.writeText(link);
              }}
            >
              Copy invitation link
            </ActionButton>
            <Button
              variant="ghost"
              onClick={() => {
                setLink('');
                onInvited();
              }}
            >
              Done
            </Button>
          </div>
        </div>
      </Section>
    );
  if (!open)
    return (
      <div className="self-service-invite">
        <StatusBadge tone="neutral">No login</StatusBadge>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Invite to {brand.productName}
        </Button>
      </div>
    );
  return (
    <EntryForm
      variant="plain"
      title={`Invite ${name} to ${brand.productName}`}
      submit="Create invitation link"
      fields={[{ name: 'email', label: `${name}’s email`, type: 'email' }]}
      action={async (values) => {
        const result = await request<{ token: string }>(
          `${base}/employees/${employeeId}/invitations`,
          { csrf, body: values },
        );
        setLink(`${window.location.origin}/#invite=${result.token}`);
        setOpen(false);
        return '';
      }}
    >
      <p className="muted">
        {name} will be able to see their own payslips, leave and documents, and
        nothing about anyone else.
      </p>
    </EntryForm>
  );
}
