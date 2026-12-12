import { useState } from 'react';

import { download } from './api';
import { brand } from './brand';
import { ActionButton, Loading } from './components';
import { MyDetails } from './MyDetails';
import { MyDocuments } from './Documents';
import { MyLeave } from './MyLeave';
import { LatestPay, MyPayslips, PayYearFigures } from './MyPayslips';
import { PayslipView } from './PayslipView';
import { longDate } from './readiness';
import { dayCount, type LeaveBalance, type LeaveRequest } from './leave-format';
import { myTasks, type MyDocumentSummary } from './my-work-tasks';
import type { PayslipList } from './payslip-types';
import type { OwnProfile } from './profile-types';
import { Button } from './ui/Button';
import { EmptyState, ErrorState, LoadingState, Notice } from './ui/Feedback';
import { PageActions } from './ui/Layout';
import { StatusIcon } from './ui/StatusIcon';
import { useRemote } from './useRemote';
import type { CompanyProps, Page } from './Workspace';
import type { Me } from './me';
import './ui/my-work.css';
import './ui/overview.css';

interface MyLeaveSummary {
  year: number;
  types: { id: string }[];
  balances: LeaveBalance[];
  requests: LeaveRequest[];
}

/**
 * "My work": an employee's home. Their latest pay leads; then the tax year
 * so far, what needs doing and their leave. Each part links to its own page.
 * The server returns only the caller's own records; nothing here is
 * filtered in the browser.
 */
export function MyWork({
  base,
  navigate,
}: CompanyProps & { navigate: (page: Page) => void }) {
  const { data, error } = useRemote<Me>(`${base}/me`);
  const [payRevision, setPayRevision] = useState(0);
  const [open, setOpen] = useState<string>();
  const linked = Boolean(data?.employee);
  const can = (key: string) =>
    linked && Boolean(data?.permissions.includes(key));
  const pay = useRemote<PayslipList>(
    can('self.payslips.view') ? `${base}/me/payslips` : '',
    payRevision,
  );
  const leave = useRemote<MyLeaveSummary>(
    can('self.leave.request') ? `${base}/me/leave` : '',
  );
  const documents = useRemote<{ items: MyDocumentSummary[] }>(
    can('self.documents.view') ? `${base}/me/documents` : '',
  );
  const profile = useRemote<OwnProfile>(
    can('self.profile.view') ? `${base}/me/profile` : '',
  );

  if (!data) return <Loading error={error} />;
  const employee = data.employee;
  if (!employee)
    return (
      <EmptyState title="Your login isn’t linked to an employee record">
        <p>
          Ask your HR or payroll team to send you an employee invitation from
          your profile in {brand.productName}.
        </p>
      </EmptyState>
    );
  if (open)
    return (
      <PayslipView
        base={base}
        payslipId={open}
        onBack={() => setOpen(undefined)}
      />
    );

  // Wait for every source, so "nothing to do" is never shown by mistake.
  const settled = (source: { data?: unknown; error: string }, key: string) =>
    !can(key) || source.data !== undefined || source.error !== '';
  const tasksReady =
    settled(documents, 'self.documents.view') &&
    settled(profile, 'self.profile.view') &&
    settled(leave, 'self.leave.request');
  const tasks = myTasks({
    ...(documents.data ? { documents: documents.data.items } : {}),
    ...(profile.data ? { profile: profile.data } : {}),
    ...(leave.data ? { leaveRequests: leave.data.requests } : {}),
  });
  const thisYear = pay.data?.years[0];

  return (
    <div className="my-home">
      <div className="my-home-greeting">
        <p>Hello, {employee.givenName}.</p>
        <p>Employee number {employee.employeeNumber}</p>
      </div>
      {employee.status !== 'active' && (
        <Notice tone="info">
          Your employment here has ended. You can still see and download your
          past payslips until your employer closes this login.
        </Notice>
      )}
      <div className="my-home-grid">
        {can('self.payslips.view') && (
          <div className="my-home-pay">
            {pay.error ? (
              <section className="latest-pay" aria-label="Your pay">
                <ErrorState
                  message={pay.error}
                  onRetry={() => setPayRevision((value) => value + 1)}
                />
              </section>
            ) : !pay.data ? (
              <section className="latest-pay" aria-label="Your pay">
                <LoadingState label="Loading your pay…" />
              </section>
            ) : (
              <LatestPay
                latest={pay.data.items[0]}
                onOpen={setOpen}
                onAll={() => navigate('My pay')}
              />
            )}
          </div>
        )}

        {thisYear && (
          <section
            className="my-home-year"
            aria-labelledby="my-home-year-heading"
          >
            <h2 id="my-home-year-heading">Tax year {thisYear.year}</h2>
            <PayYearFigures year={thisYear} />
            <p className="muted">
              Added up from your {thisYear.payslips}{' '}
              {thisYear.payslips === 1 ? 'payslip' : 'payslips'} so far. Tax
              years run from January to December.
            </p>
          </section>
        )}

        <section className="my-home-tasks" aria-labelledby="my-tasks-heading">
          <h2 id="my-tasks-heading">Things to do</h2>
          {!tasksReady ? (
            <LoadingState label="Checking what needs doing…" />
          ) : (
            <ul className="checklist">
              {tasks.length === 0 ? (
                <li className="check check--ready">
                  <StatusIcon kind="success" />
                  <div className="check-text">
                    <strong>You’re up to date</strong>
                    <span>Nothing needs your attention right now.</span>
                  </div>
                </li>
              ) : (
                tasks.map((task) => (
                  <li
                    key={task.id}
                    className={`check check--${task.kind === 'warning' ? 'todo' : 'waiting'}`}
                  >
                    <StatusIcon kind={task.kind} />
                    <div className="check-text">
                      <strong>{task.label}</strong>
                      <span>{task.detail}</span>
                    </div>
                    {task.fix && (
                      <button
                        type="button"
                        className="text-button check-fix"
                        onClick={() => navigate(task.fix!.page)}
                      >
                        {task.fix.label}
                      </button>
                    )}
                  </li>
                ))
              )}
            </ul>
          )}
        </section>

        {can('self.leave.request') && (
          <section
            className="my-home-leave"
            aria-labelledby="my-home-leave-heading"
          >
            <h2 id="my-home-leave-heading">
              {leave.data ? `Leave in ${leave.data.year}` : 'Leave'}
            </h2>
            {leave.error ? (
              <Notice tone="danger">{leave.error}</Notice>
            ) : !leave.data ? (
              <LoadingState label="Loading your leave…" />
            ) : leave.data.types.length === 0 ? (
              <p className="muted">Leave types haven’t been set up yet.</p>
            ) : (
              <>
                {leave.data.balances.length > 0 && (
                  <dl className="leave-balances">
                    {leave.data.balances.map((balance) => (
                      <div key={balance.leaveTypeId}>
                        <dt>{balance.name}</dt>
                        <dd>
                          {dayCount(balance.available)}
                          <small>left</small>
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                <Button
                  variant="secondary"
                  onClick={() => navigate('My leave')}
                >
                  Ask for leave
                </Button>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

/** "My pay": every payslip by tax year. */
export function MyPayPage({ base }: CompanyProps) {
  return <MyPayslips base={base} />;
}

/** "My leave": balances, a request form and this year's requests. */
export function MyLeavePage({ base, csrf }: CompanyProps) {
  return <MyLeave base={base} csrf={csrf} />;
}

/** "My documents": what HR has shared, to read and confirm. */
export function MyDocumentsPage({ base, csrf }: CompanyProps) {
  return <MyDocuments base={base} csrf={csrf} />;
}

/**
 * "My details": contact, next of kin and bank details, changed by request,
 * and the Data Protection Act copy of everything held about them.
 */
export function MyDetailsPage({ base, csrf }: CompanyProps) {
  return (
    <>
      <PageActions>
        <ActionButton
          action={() => download(`${base}/me/data-export`, 'my-data.json')}
        >
          Download my data
        </ActionButton>
      </PageActions>
      <YourJob base={base} />
      <MyDetails base={base} csrf={csrf} />
    </>
  );
}

/** The employee's job as HR recorded it; HR changes it, not the employee. */
function YourJob({ base }: { base: string }) {
  const { data } = useRemote<Me>(`${base}/me`);
  if (!data?.employee) return null;
  const { employee, job } = data;
  return (
    <section className="my-job" aria-labelledby="my-job-heading">
      <h2 id="my-job-heading">Your job</h2>
      <dl className="detail-values">
        <div>
          <dt>Employee number</dt>
          <dd>{employee.employeeNumber}</dd>
        </div>
        {job && (
          <>
            <div>
              <dt>Position</dt>
              <dd>{job.positionTitle}</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd>{longDate(job.startsOn)}</dd>
            </div>
            {job.endsOn && (
              <div>
                <dt>Ended</dt>
                <dd>{longDate(job.endsOn)}</dd>
              </div>
            )}
          </>
        )}
      </dl>
      <p className="muted">Ask HR if any of this is wrong.</p>
    </section>
  );
}
