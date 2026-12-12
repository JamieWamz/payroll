import { download } from './api';
import { brand } from './brand';
import { ActionButton, Loading } from './components';
import { MyDetails } from './MyDetails';
import { MyDocuments } from './Documents';
import { MyLeave } from './MyLeave';
import { MyPayslips } from './MyPayslips';
import { EmptyState, Notice } from './ui/Feedback';
import { PageActions } from './ui/Layout';
import { useRemote } from './useRemote';
import type { CompanyProps } from './Workspace';
import type { Me } from './me';

/**
 * "My Work": what an employee sees about themselves. The server returns only
 * the caller's own records; nothing here is filtered in the browser.
 */
export function MyWork({ base, csrf }: CompanyProps) {
  const { data, error } = useRemote<Me>(`${base}/me`);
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
  return (
    <div className="my-work">
      <div className="my-work-greeting">
        <h2>
          Hello, {employee.givenName} {employee.familyName}
        </h2>
        <p>Employee number {employee.employeeNumber}</p>
      </div>
      <PageActions>
        <ActionButton
          action={() => download(`${base}/me/data-export`, 'my-data.json')}
        >
          Download my data
        </ActionButton>
      </PageActions>
      {employee.status !== 'active' && (
        <Notice tone="info">
          Your employment here has ended. You can still see and download your
          past payslips until your employer closes this login.
        </Notice>
      )}
      {data.permissions.includes('self.payslips.view') && (
        <MyPayslips base={base} />
      )}
      {data.permissions.includes('self.leave.request') && (
        <MyLeave base={base} csrf={csrf} />
      )}
      {data.permissions.includes('self.documents.view') && (
        <MyDocuments base={base} csrf={csrf} />
      )}
      {data.permissions.includes('self.profile.view') && (
        <MyDetails base={base} csrf={csrf} />
      )}
    </div>
  );
}
