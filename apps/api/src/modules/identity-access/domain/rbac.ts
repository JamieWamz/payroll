// Central role and permission catalogue (ADR 0017). This mirrors
// app.permission_catalogue, app.standard_roles and
// app.standard_role_permissions; an integration test fails if they differ.

export const permissions = [
  'company.view',
  'company.edit',
  'users.manage',
  'users.manage-admins',
  'billing.manage',
  'audit.view',
  'employee.view',
  'employee.edit',
  'employee.sensitive.view',
  'employee.invite',
  'compensation.view',
  'compensation.edit',
  'payroll.view',
  'payroll.create',
  'payroll.approve',
  'payroll.finalize',
  'payroll.reverse',
  'reports.view',
  'payments.export',
  'statutory.view',
  'statutory.verify',
  'leave.view',
  'leave.approve',
  'documents.upload',
  'documents.view',
  'self.profile.view',
  'self.profile.edit',
  'self.payslips.view',
  'self.leave.request',
  'self.documents.view',
  'self.notifications.view',
] as const;

export type Permission = (typeof permissions)[number];

export const roleCodes = [
  'owner',
  'administrator',
  'hr-manager',
  'payroll-manager',
  'manager',
  'accountant',
  'employee',
] as const;

export type StandardRoleCode = (typeof roleCodes)[number];

const selfService: readonly Permission[] = [
  'self.profile.view',
  'self.profile.edit',
  'self.payslips.view',
  'self.leave.request',
  'self.documents.view',
  'self.notifications.view',
];

interface StandardRole {
  readonly name: string;
  /** Permission an actor needs to grant or remove this role. */
  readonly grantPermission: Permission;
  readonly requiresMfa: boolean;
  readonly permissions: readonly Permission[];
}

export const standardRoles: Readonly<Record<StandardRoleCode, StandardRole>> = {
  owner: {
    name: 'Owner',
    grantPermission: 'users.manage-admins',
    requiresMfa: true,
    permissions,
  },
  administrator: {
    name: 'Administrator',
    grantPermission: 'users.manage-admins',
    requiresMfa: true,
    permissions: permissions.filter(
      (key) => key !== 'billing.manage' && key !== 'users.manage-admins',
    ),
  },
  'hr-manager': {
    name: 'HR Manager',
    grantPermission: 'users.manage',
    requiresMfa: false,
    permissions: [
      'company.view',
      'employee.view',
      'employee.edit',
      'employee.sensitive.view',
      'employee.invite',
      'compensation.view',
      'leave.view',
      'leave.approve',
      'documents.upload',
      'documents.view',
      ...selfService,
    ],
  },
  'payroll-manager': {
    name: 'Payroll Manager',
    grantPermission: 'users.manage',
    requiresMfa: false,
    permissions: [
      'company.view',
      'employee.view',
      'employee.edit',
      'employee.sensitive.view',
      'employee.invite',
      'compensation.view',
      'compensation.edit',
      'payroll.view',
      'payroll.create',
      'payroll.approve',
      'payroll.finalize',
      'reports.view',
      'payments.export',
      'statutory.view',
      ...selfService,
    ],
  },
  manager: {
    name: 'Manager',
    grantPermission: 'users.manage',
    requiresMfa: false,
    permissions: ['leave.view', 'leave.approve', ...selfService],
  },
  accountant: {
    name: 'Accountant',
    grantPermission: 'users.manage',
    requiresMfa: false,
    permissions: [
      'company.view',
      'payroll.view',
      'reports.view',
      'statutory.view',
      ...selfService,
    ],
  },
  employee: {
    name: 'Employee',
    grantPermission: 'employee.invite',
    requiresMfa: false,
    permissions: selfService,
  },
};

/** Roles that can be offered when inviting staff (Owner is never invited). */
export const invitableStaffRoles = [
  'administrator',
  'hr-manager',
  'payroll-manager',
  'manager',
  'accountant',
] as const satisfies readonly StandardRoleCode[];

export function isRoleCode(value: string): value is StandardRoleCode {
  return (roleCodes as readonly string[]).includes(value);
}

/**
 * Whether someone holding `actorPermissions` may grant `role`: they need the
 * role's grant permission, and every permission the role carries, so nobody
 * can hand out more access than they have. `app.can_grant_role` applies the
 * same rule in the database.
 */
export function canGrantRole(
  actorPermissions: readonly string[],
  role: StandardRoleCode,
): boolean {
  const definition = standardRoles[role];
  return (
    actorPermissions.includes(definition.grantPermission) &&
    definition.permissions.every((permission) =>
      actorPermissions.includes(permission),
    )
  );
}
