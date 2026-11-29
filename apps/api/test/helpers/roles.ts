import type { Pool } from 'pg';

/**
 * Moves every member holding `fromCode` in a company to the standard role
 * `toCode`. Tests use it to take permissions away, because permissions now
 * come only from the central catalogue (ADR 0017). Needs the migration pool.
 */
export async function reassignRole(
  pool: Pool,
  companyId: string,
  fromCode: string,
  toCode: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO app.roles (id, company_id, code, name)
     SELECT gen_random_uuid(), $1, code, name FROM app.standard_roles WHERE code = $2
     ON CONFLICT (company_id, code) DO NOTHING`,
    [companyId, toCode],
  );
  await pool.query(
    `UPDATE app.membership_roles AS assignment
     SET role_id = target.id
     FROM app.roles AS current, app.roles AS target
     WHERE assignment.company_id = $1
       AND current.company_id = assignment.company_id
       AND current.id = assignment.role_id
       AND current.code = $3
       AND target.company_id = $1
       AND target.code = $2`,
    [companyId, toCode, fromCode],
  );
}
