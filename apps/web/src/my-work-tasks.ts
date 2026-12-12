// What an employee should do next, worked out from their own records. Shown
// on the My work home page; every item links to the page where it is done.
import { dateRange, dayCount, type LeaveRequest } from './leave-format';
import { sectionNames, type OwnProfile } from './profile-types';

export interface MyTask {
  id: string;
  /** warning: something to do; info: waiting on someone else. */
  kind: 'warning' | 'info';
  label: string;
  detail: string;
  fix?: {
    label: string;
    page: 'My pay' | 'My leave' | 'My documents' | 'My details';
  };
}

export interface MyDocumentSummary {
  id: string;
  title: string;
  acknowledgementRequired: boolean;
  acknowledgedAt: string | null;
}

const empty = (values: Record<string, string>) =>
  Object.values(values).every((value) => !value);

export function myTasks({
  documents,
  profile,
  leaveRequests,
}: {
  documents?: readonly MyDocumentSummary[];
  profile?: OwnProfile;
  leaveRequests?: readonly LeaveRequest[];
}): MyTask[] {
  const tasks: MyTask[] = [];
  for (const document of documents ?? [])
    if (document.acknowledgementRequired && !document.acknowledgedAt)
      tasks.push({
        id: `document:${document.id}`,
        kind: 'warning',
        label: `Read and confirm “${document.title}”`,
        detail: 'HR asked you to confirm you have read this document.',
        fix: { label: 'Open documents', page: 'My documents' },
      });

  if (profile?.linked) {
    const waiting = new Set(
      profile.requests
        .filter((request) => request.status === 'pending')
        .map((request) => request.section),
    );
    const missing = [
      {
        section: 'bank' as const,
        values: profile.bank,
        label: 'Add the bank account your pay goes to',
        detail: 'HR checks it before your next pay.',
      },
      {
        section: 'next_of_kin' as const,
        values: profile.nextOfKin,
        label: 'Add your next of kin',
        detail: 'Who HR should contact in an emergency.',
      },
      {
        section: 'contact' as const,
        values: profile.contact,
        label: 'Add your contact details',
        detail: 'A personal phone number and address.',
      },
    ];
    if (profile.canSuggest)
      for (const item of missing)
        if (empty(item.values) && !waiting.has(item.section))
          tasks.push({
            id: `profile:${item.section}`,
            kind: 'warning',
            label: item.label,
            detail: item.detail,
            fix: { label: 'Add details', page: 'My details' },
          });
    for (const section of waiting)
      tasks.push({
        id: `profile-waiting:${section}`,
        kind: 'info',
        label: `Your change to your ${sectionNames[section]} is with HR`,
        detail: 'It is saved once HR approves it.',
      });
  }

  for (const request of leaveRequests ?? [])
    if (request.status === 'pending')
      tasks.push({
        id: `leave:${request.id}`,
        kind: 'info',
        label: `${request.typeName} waiting for approval`,
        detail: `${dateRange(request.startsOn, request.endsOn)}, ${dayCount(request.days)}.`,
        fix: { label: 'See leave', page: 'My leave' },
      });
  return tasks;
}
