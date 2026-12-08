// Employee profile change requests (ADR 0020): shared types and labels.

export type ProfileSection = 'contact' | 'next_of_kin' | 'bank';
export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type SectionValues = Record<string, string>;

export interface OwnRequest {
  id: string;
  section: ProfileSection;
  status: RequestStatus;
  proposed: SectionValues;
  reviewNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/** GET /me/profile */
export type OwnProfile =
  | { linked: false }
  | {
      linked: true;
      canSuggest: boolean;
      contact: SectionValues;
      nextOfKin: SectionValues;
      bank: SectionValues;
      requests: OwnRequest[];
    };

export interface QueueItem {
  id: string;
  section: ProfileSection;
  status: RequestStatus;
  createdAt: string;
  employee: { id: string; employeeNumber: string; name: string };
}

export interface RequestDetail extends QueueItem {
  reviewNote: string | null;
  decidedAt: string | null;
  current: SectionValues;
  proposed: SectionValues;
  ownRequest: boolean;
  openRuns: number;
  /** Version of the record the change applies to; sent back on approval. */
  version: number;
}

/** GET /employees/:id/contact-details (HR, audited). */
export interface EmployeeContactDetails {
  contact: SectionValues;
  nextOfKin: SectionValues;
  version: number;
}

export const sectionTitles: Record<ProfileSection, string> = {
  contact: 'Contact details',
  next_of_kin: 'Next of kin',
  bank: 'Bank account for pay',
};

/** Lower-case section names for sentences. */
export const sectionNames: Record<ProfileSection, string> = {
  contact: 'contact details',
  next_of_kin: 'next of kin',
  bank: 'bank account',
};

export interface FieldSpec {
  name: string;
  label: string;
  type?: 'tel' | 'email' | 'text';
  /** Needed whenever the section is sent. */
  required?: boolean;
  inputMode?: 'numeric' | 'tel' | 'email' | 'text';
  pattern?: string;
  patternMessage?: string;
  hint?: string;
  autoComplete?: string;
}

const phonePattern = '\\+?[0-9 ]{7,20}';
const phoneMessage =
  'Enter a phone number using digits, like +260 97 000 0000.';

export const sectionFields: Record<ProfileSection, readonly FieldSpec[]> = {
  contact: [
    {
      name: 'phone',
      label: 'Personal phone',
      type: 'tel',
      inputMode: 'tel',
      pattern: phonePattern,
      patternMessage: phoneMessage,
      autoComplete: 'tel',
    },
    {
      name: 'personalEmail',
      label: 'Personal email',
      type: 'email',
      inputMode: 'email',
      autoComplete: 'email',
    },
    {
      name: 'address',
      label: 'Home address',
      autoComplete: 'street-address',
    },
    { name: 'town', label: 'Town', autoComplete: 'address-level2' },
    { name: 'province', label: 'Province', autoComplete: 'address-level1' },
  ],
  next_of_kin: [
    { name: 'kin1Name', label: 'Full name', required: true },
    {
      name: 'kin1Relationship',
      label: 'Relationship to you',
      required: true,
      hint: 'For example sister, husband or father.',
    },
    {
      name: 'kin1Phone',
      label: 'Phone',
      type: 'tel',
      inputMode: 'tel',
      required: true,
      pattern: phonePattern,
      patternMessage: phoneMessage,
    },
    { name: 'kin2Name', label: 'Second person: full name (optional)' },
    {
      name: 'kin2Relationship',
      label: 'Second person: relationship (optional)',
    },
    {
      name: 'kin2Phone',
      label: 'Second person: phone (optional)',
      type: 'tel',
      inputMode: 'tel',
      pattern: phonePattern,
      patternMessage: phoneMessage,
    },
  ],
  bank: [
    { name: 'bankName', label: 'Bank', required: true },
    { name: 'branchCode', label: 'Branch or branch code (optional)' },
    { name: 'accountName', label: 'Name on the account', required: true },
    {
      name: 'accountNumber',
      label: 'Account number',
      required: true,
      inputMode: 'numeric',
      pattern: '[0-9]{5,20}',
      patternMessage: 'Enter 5 to 20 digits, with no spaces or dashes.',
      autoComplete: 'off',
    },
  ],
};

export const statusText: Record<RequestStatus, string> = {
  pending: 'Waiting for HR review',
  approved: 'Approved',
  rejected: 'Not approved',
  withdrawn: 'Withdrawn',
};
