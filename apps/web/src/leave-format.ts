import { longDate } from './readiness';

/** Shapes and wording shared by the leave screens (ADR 0026). */
export interface LeaveBalance {
  leaveTypeId: string;
  code: string;
  name: string;
  paid: boolean;
  entitlement: string | null;
  accrued: string | null;
  adjustments: string;
  taken: string;
  pending: string;
  available: string | null;
}
export interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeNumber: string;
  name: string;
  leaveTypeId: string;
  typeName: string;
  startsOn: string;
  endsOn: string;
  days: string;
  reason: string;
  status: string;
  decisionNote: string;
  version: number;
}
export const leaveStatus: Record<string, string> = {
  pending: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Not approved',
  withdrawn: 'Withdrawn',
  cancelled: 'Cancelled',
};

export const dayCount = (days: string | null) =>
  days === null ? 'No limit' : `${days} ${days === '1' ? 'day' : 'days'}`;

export const dateRange = (from: string, to: string) =>
  from === to ? longDate(from) : `${longDate(from)} to ${longDate(to)}`;
