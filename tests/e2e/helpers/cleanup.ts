import { Pool } from 'pg';

/** Removes a synthetic test company and its users (migration role only). */
export async function cleanUpCompany(
  companyId: string,
  userIds: readonly string[],
): Promise<void> {
  const pool = new Pool({
    connectionString: process.env['TEST_DATABASE_MIGRATION_URL'],
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const table of [
      'bank_payment_exports',
      'bank_payment_configurations',
      'bank_format_submissions',
      'billing_receipts',
      'billing_invoices',
      'company_subscriptions',
      'payslip_deliveries',
      'payroll_comparisons',
      'company_payroll_layouts',
      'payroll_pay_inputs',
      'leave_requests',
      'leave_adjustments',
      'leave_types',
      'employee_documents',
      'notifications',
      'email_outbox',
      'company_invitations',
      'payroll_filing_events',
      'payroll_run_components',
      'payroll_run_employees',
      'payroll_runs',
      'payroll_periods',
      'employee_import_column_memory',
      'employee_import_batch_items',
      'employee_import_batches',
      'employee_import_drafts',
      'employee_profile_requests',
      'employee_contact_details',
      'employee_payroll_details',
      'compensation_components',
      'salaries',
      'gratuity_policies',
      'operations_settings',
      'company_payroll_settings',
      'statutory_sources',
      'statutory_configurations',
      'audit_events',
      // Memberships go after everything that names a member, and before the
      // employees they may be linked to.
      'membership_roles',
      'company_memberships',
      'employments',
      'employees',
      'role_permissions',
      'roles',
    ])
      await client.query(`DELETE FROM app.${table} WHERE company_id = $1`, [
        companyId,
      ]);
    await client.query(
      'DELETE FROM app.audit_events WHERE actor_user_account_id = ANY($1::uuid[])',
      [userIds],
    );
    await client.query(
      'DELETE FROM app.email_outbox WHERE company_id IS NULL AND to_address IN (SELECT email FROM app.user_accounts WHERE id = ANY($1::uuid[]))',
      [userIds],
    );
    for (const table of [
      'mfa_remembered_devices',
      'mfa_recovery_codes',
      'mfa_totp_credentials',
      'password_reset_requests',
      'sessions',
      'password_credentials',
    ])
      await client.query(
        `DELETE FROM app.${table} WHERE user_account_id = ANY($1::uuid[])`,
        [userIds],
      );
    await client.query(
      'DELETE FROM app.workspace_invitation_events WHERE invitation_id IN (SELECT id FROM app.workspace_invitations WHERE accepted_company_id = $1)',
      [companyId],
    );
    await client.query(
      'DELETE FROM app.workspace_invitations WHERE accepted_company_id = $1',
      [companyId],
    );
    await client.query('DELETE FROM app.companies WHERE id = $1', [companyId]);
    await client.query(
      'DELETE FROM app.user_accounts WHERE id = ANY($1::uuid[])',
      [userIds],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}
