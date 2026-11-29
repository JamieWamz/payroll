import { monthName } from './readiness';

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
    default:
      return 'You have a new update.';
  }
}
