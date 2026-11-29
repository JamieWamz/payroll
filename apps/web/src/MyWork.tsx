import { brand } from './brand';
import { Loading } from './components';
import { useRemote } from './useRemote';
import type { CompanyProps } from './Workspace';
import type { Me } from './me';

/**
 * "My Work": what an employee sees about themselves. The server returns only
 * the caller's own records; nothing here is filtered in the browser.
 */
export function MyWork({ base }: CompanyProps) {
  const { data, error } = useRemote<Me>(`${base}/me`);
  if (!data) return <Loading error={error} />;
  const employee = data.employee;
  if (!employee)
    return (
      <section className="card">
        <h2>Your login isn’t linked to an employee record</h2>
        <p>
          Ask your HR or payroll team to send you an employee invitation from
          your profile in {brand.productName}.
        </p>
      </section>
    );
  return (
    <>
      <section className="card my-work-identity">
        <h2>
          Hello, {employee.givenName} {employee.familyName}
        </h2>
        <p className="muted">Employee number {employee.employeeNumber}</p>
      </section>
      <section className="card">
        <h2>Coming next</h2>
        <p>
          Your payslips, leave balance and documents will appear here. Until
          then, ask your payroll team for a copy of your payslip.
        </p>
      </section>
    </>
  );
}
