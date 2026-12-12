// Plain-language role names and descriptions. The server decides what each
// role can do (ADR 0017); this file only explains it.

export const roleLabels: Readonly<Record<string, string>> = {
  owner: 'Owner',
  administrator: 'Administrator',
  'hr-manager': 'HR Manager',
  'payroll-manager': 'Payroll Manager',
  manager: 'Manager',
  accountant: 'Accountant',
  employee: 'Employee',
};

export const roleDescriptions: Readonly<Record<string, string>> = {
  owner: 'Everything, including billing and who can be an Administrator.',
  administrator:
    'Everything except billing and granting Owner or Administrator access.',
  'hr-manager':
    'Employee records, leave and documents. Can see pay and bank details, but can’t change pay or run payroll.',
  'payroll-manager':
    'Employees and pay, and runs payroll from start to finish: prepare, approve and finalize.',
  manager: 'Leave for the people who report to them, and their own records.',
  accountant:
    'Reads payroll, reports and statutory rules. Can’t change anything.',
  employee: 'Their own payslips, leave, documents and notifications only.',
};

/** Roles offered when inviting staff, in display order. */
export const staffRoles = [
  'administrator',
  'hr-manager',
  'payroll-manager',
  'manager',
  'accountant',
] as const;

/**
 * Roles that must use two-step sign-in, because they can see pay or bank data.
 * Mirrors `requiresMfa` in the API's rbac.ts; the server enforces it.
 */
export const twoStepRoles: readonly string[] = [
  'owner',
  'administrator',
  'hr-manager',
  'payroll-manager',
  'accountant',
];

/** Roles that only an Owner may grant or remove. */
export const ownerGrantedRoles: readonly string[] = ['owner', 'administrator'];
