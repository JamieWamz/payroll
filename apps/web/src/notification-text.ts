import { monthName } from './readiness';
import type { Page } from './Workspace';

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
      return `Your change to your ${profileSectionName(item.params['section'])} was not approved. HR gave a reason.`;
    case 'leave.requested':
      return 'Someone asked for leave. Review it in Leave.';
    case 'leave.approved':
      return 'Your leave request was approved.';
    case 'leave.rejected':
      return 'Your leave request was not approved. HR gave a reason.';
    case 'leave.cancelled':
      return 'Leave that was approved for you was cancelled. HR gave a reason.';
    case 'document.shared':
      return 'HR shared a document with you.';
    case 'payslip.ready':
      return `Your ${month === 'A' ? '' : `${month} `}payslip is ready.`;
    case 'billing.invoice-issued':
      return `Invoice ${item.params['invoiceNumber'] ?? ''} for your subscription is ready.`;
    case 'billing.payment-received':
      return `Payment received for invoice ${item.params['invoiceNumber'] ?? ''}. Receipt ${item.params['receiptNumber'] ?? ''} is ready.`;
    default:
      return 'You have a new update.';
  }
}

/** Where each notification is acted on, and the button that goes there. */
const links: Readonly<Record<string, { page: Page; label: string }>> = {
  'payroll.approved': { page: 'Payroll', label: 'Open payroll' },
  'payroll.finalized': { page: 'Payroll', label: 'Open payroll' },
  'profile.change-requested': { page: 'People', label: 'Review' },
  'profile.change-approved': { page: 'My details', label: 'See details' },
  'profile.change-rejected': { page: 'My details', label: 'See why' },
  'leave.requested': { page: 'Leave', label: 'Review' },
  'leave.approved': { page: 'My leave', label: 'See leave' },
  'leave.rejected': { page: 'My leave', label: 'See why' },
  'leave.cancelled': { page: 'My leave', label: 'See why' },
  'document.shared': { page: 'My documents', label: 'Open documents' },
  'payslip.ready': { page: 'My pay', label: 'See payslip' },
  'billing.invoice-issued': { page: 'Billing', label: 'Open billing' },
  'billing.payment-received': { page: 'Billing', label: 'Open billing' },
};

export const notificationLink = (kind: string) => links[kind];
