-- Up Migration
-- Two-step sign-in becomes required for every role that can see pay or bank
-- data: HR Manager, Payroll Manager and Accountant join Owner and
-- Administrator (ADR 0007 amendment, December 2026).
--
-- Passwords may now be 8 complex characters, so a password alone is no longer
-- enough for people who can read salaries, NRC/TPIN and bank accounts or
-- download payment files. Manager (leave only) and Employee (own records) are
-- unchanged.
--
-- Effect: the next company request from a member with one of these roles is
-- refused with the two-step message until they set up an authenticator app,
-- exactly as for Owners and Administrators. app.resolve_company_authorization
-- and app.account_requires_mfa already read standard_roles.requires_mfa, so no
-- function changes.
--
-- Grants: none change. standard_roles stays read-only for zampayroll_app.

UPDATE app.standard_roles
SET requires_mfa = true
WHERE code IN ('hr-manager', 'payroll-manager', 'accountant');

-- Down Migration

UPDATE app.standard_roles
SET requires_mfa = false
WHERE code IN ('hr-manager', 'payroll-manager', 'accountant');
