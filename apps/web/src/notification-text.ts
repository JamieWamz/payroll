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
    default:
      return 'You have a new update.';
  }
}
