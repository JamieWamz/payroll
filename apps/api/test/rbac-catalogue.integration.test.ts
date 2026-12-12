import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  permissions,
  roleCodes,
  standardRoles,
} from '../src/modules/identity-access/domain/rbac.js';

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)('central role and permission catalogue (ADR 0017)', () => {
  let runtime: Pool;
  beforeAll(() => {
    runtime = new Pool({ connectionString: url, max: 1 });
  });
  afterAll(async () => {
    await runtime.end();
  });

  it('matches rbac.ts exactly', async () => {
    const stored = await runtime.query<{ key: string }>(
      'SELECT key FROM app.permission_catalogue ORDER BY key',
    );
    expect(stored.rows.map((row) => row.key)).toEqual([...permissions].sort());

    const roles = await runtime.query<{
      code: string;
      name: string;
      grantPermission: string;
      requiresMfa: boolean;
      permissions: string[];
    }>(`
      SELECT role.code, role.name, role.grant_permission AS "grantPermission",
        role.requires_mfa AS "requiresMfa",
        array_agg(permission.permission_key::text ORDER BY permission.permission_key)
          AS permissions
      FROM app.standard_roles AS role
      JOIN app.standard_role_permissions AS permission
        ON permission.role_code = role.code
      GROUP BY role.code, role.display_order
      ORDER BY role.display_order
    `);
    expect(roles.rows).toEqual(
      roleCodes.map((code) => ({
        code,
        name: standardRoles[code].name,
        grantPermission: standardRoles[code].grantPermission,
        requiresMfa: standardRoles[code].requiresMfa,
        permissions: [...standardRoles[code].permissions].sort(),
      })),
    );
  });

  it('is read-only for the runtime role', async () => {
    await expect(
      runtime.query(
        "INSERT INTO app.standard_role_permissions VALUES ('employee', 'payroll.view')",
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('UPDATE app.standard_roles SET requires_mfa = false'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('DELETE FROM app.permission_catalogue'),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('role matrix', () => {
  it('keeps employees to their own records', () => {
    expect(
      standardRoles.employee.permissions.every((key) =>
        key.startsWith('self.'),
      ),
    ).toBe(true);
    expect(
      standardRoles.manager.permissions.filter(
        (key) => !key.startsWith('self.'),
      ),
    ).toEqual(['leave.view', 'leave.approve']);
  });

  it('gives accountants read-only payroll and reports', () => {
    const company = standardRoles.accountant.permissions.filter(
      (key) => !key.startsWith('self.'),
    );
    expect(company).toEqual([
      'company.view',
      'payroll.view',
      'reports.view',
      'statutory.view',
    ]);
  });

  it('lets the payroll manager run payroll end to end but not settings', () => {
    const granted = standardRoles['payroll-manager'].permissions;
    for (const key of [
      'payroll.create',
      'payroll.approve',
      'payroll.finalize',
    ] as const)
      expect(granted).toContain(key);
    for (const key of [
      'company.edit',
      'users.manage',
      'billing.manage',
      'statutory.verify',
    ] as const)
      expect(granted).not.toContain(key);
  });

  it('lets HR see but not change pay', () => {
    const granted = standardRoles['hr-manager'].permissions;
    expect(granted).toContain('compensation.view');
    expect(granted).toContain('employee.sensitive.view');
    expect(granted).not.toContain('compensation.edit');
    expect(granted).not.toContain('payroll.create');
  });

  it('requires two-step sign-in for every role that can see pay or bank data', async () => {
    const payData = [
      'compensation.view',
      'employee.sensitive.view',
      'payroll.view',
      'reports.view',
    ];
    const needTwoStep = roleCodes.filter((code) =>
      standardRoles[code].permissions.some((key) => payData.includes(key)),
    );
    for (const code of roleCodes)
      expect(standardRoles[code].requiresMfa, code).toBe(
        needTwoStep.includes(code),
      );
    // The web app's explanation lists the same roles (apps/web/src/roles.ts).
    const web = await readFile(
      new URL('../../web/src/roles.ts', import.meta.url),
      'utf8',
    );
    const listed = /twoStepRoles[^=]*=\s*\[([^\]]*)\]/.exec(web)?.[1] ?? '';
    expect(
      [...listed.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort(),
    ).toEqual([...needTwoStep].sort());
  });

  it('reserves billing and admin grants for the Owner', () => {
    for (const code of roleCodes.filter((code) => code !== 'owner')) {
      expect(standardRoles[code].permissions).not.toContain('billing.manage');
      expect(standardRoles[code].permissions).not.toContain(
        'users.manage-admins',
      );
    }
  });
});
