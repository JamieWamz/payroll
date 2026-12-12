# ADR 0026: Leave

- Status: Accepted
- Date: 2026-12-09
- Builds on: ADR 0016 (platform modules), ADR 0017 (RBAC), ADR 0020 (self-service)

## Context

Phase 2 slice 2 (docs/archive/phase-2-plan.md): employees ask for leave from My Work,
HR or a manager decides, and everyone sees balances. Statutory entitlements
under the Employment Code Act 2019 (S11) are not confirmed: secondary sources
disagree on sick, paternity and compassionate leave, and some employers are
exempt from the annual leave sections. So no entitlement is prefilled.

## Decision

1. **Company-defined types.** `leave_types`: code, name, paid or unpaid, a
   yearly entitlement or none (no limit), earned at the start of the year or
   month by month. Types are deactivated, never deleted. Managed with
   `employee.edit`.
2. **Half-days.** All amounts are whole half-days (one working day = 2).
   Requests count Monday to Friday; a half day is one weekday. Public
   holidays are not deducted (S15). Monthly accrual is
   `floor(entitlement x months employed this year so far / 12)`, the only
   rounding, always down, to a half-day.
3. **Requests.** An employee asks for themselves only (`self.leave.request`,
   RLS checks the linked employee and membership). A request stays within one
   calendar year and may not overlap another pending or approved request
   (trigger with a per-employee advisory lock). 20 requests per member per day.
4. **Decisions.** pending → approved, rejected or withdrawn; approved →
   cancelled. Only someone with `leave.approve` who is not the employee
   decides (route, RLS and trigger); only the requester withdraws. Approval
   is refused when a limited type's balance (earned by the end month, plus
   adjustments, minus approved leave) is too small; HR adds an adjustment if
   extra days are agreed.
5. **Adjustments.** `leave_adjustments` (insert-only, reason required, with
   `employee.edit`) cover carried-over days, opening balances when moving to
   ZamPayroll and corrections.
6. **Notifications.** Approvers get an in-app notification and an email
   (found through `app.leave_approvers`, a reviewed security-definer
   function, because an employee cannot read other members' roles); the
   employee is told of each decision. Params hold ids and the decision only.
7. **Payroll.** Leave does not change pay automatically. Unpaid leave is
   deducted by HR as a one-off amount (ADR 0024); how unpaid leave affects
   pay under the Employment Code is part of S11.

## Consequences

- An Owner who is the only approver cannot approve their own leave; another
  member with `leave.approve` must (same rule as profile changes, P37).
- No reporting lines exist, so every holder of `leave.approve` sees every
  request. Line-manager routing needs a reporting structure first.
