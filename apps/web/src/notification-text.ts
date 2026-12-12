import { monthName } from './readiness';

const profileSections: Record<string, string> = {
  contact: 'contact details',
  next_of_kin: 'next of kin',
  bank: 'bank account',
};
const profileSectionName = (section: string | undefined) =>
  profileSections[section ?? ''] ?? 'details';

export interface NotificationItem {
  id: string;
  kind: string;
  params: Record<string, string>;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationList {
  items: NotificationItem[];
  unread: number;
}

/** Plain-language text for each notification kind. */
export function notificationText(item: NotificationItem): string {
  const month = item.params['periodStartsOn']
    ? monthName(item.params['periodStartsOn'])
    : 'A';
  switch (item.kind) {
    case 'payroll.approved':
      return `${month} payroll was approved and is ready to finalize.`;
    case 'payroll.finalized':
      return `${month} payroll was finalized. Payslips and reports are ready.`;
    case 'profile.change-requested':
      return `Someone asked to change their ${profileSectionName(item.params['section'])}. Review it in People.`;
    case 'profile.change-approved':
      return `Your change to your ${profileSectionName(item.params['section'])} was approved.`;
    case 'profile.change-rejected':
      return `Your change to your ${profileSectionName(item.params['section'])} was not approved. See the reason in My Work.`;
    case 'leave.requested':
      return 'Someone asked for leave. Review it in Leave.';
    case 'leave.approved':
      return 'Your leave request was approved.';
    case 'leave.rejected':
      return 'Your leave request was not approved. See the reason in My Work.';
    case 'leave.cancelled':
      return 'Leave that was approved for you was cancelled. See the reason in My Work.';
    case 'document.shared':
      return 'HR shared a document with you. Open it in My Work.';
    case 'payslip.ready':
      return `Your ${month === 'A' ? '' : `${month} `}payslip is ready in My Work.`;
    default:
      return 'You have a new update.';
  }
}
