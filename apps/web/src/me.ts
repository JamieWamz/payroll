/** GET /companies/:id/me: the caller's own access and linked employee. */
export interface Me {
  membershipId: string;
  roles: string[];
  permissions: string[];
  employee: {
    id: string;
    employeeNumber: string;
    givenName: string;
    middleName: string | null;
    familyName: string;
    status: string;
  } | null;
}

/** Company-wide access starts with company.view (ADR 0017). */
export const hasCompanyAccess = (permissions: readonly string[]) =>
  permissions.includes('company.view');
