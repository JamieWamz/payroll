import { z } from 'zod';

// Employee profile change requests (ADR 0020). An employee suggests a change
// to one section of their own details; HR reviews it. These schemas are the
// API's rules; the database checks the field names, types and sizes again.

export const profileSections = ['contact', 'next_of_kin', 'bank'] as const;
export type ProfileSection = (typeof profileSections)[number];

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\p{Cc}]*$/u, 'must not contain control characters');

/** Digits with an optional leading +, spaces allowed: 7–15 digits. */
const phone = z
  .string()
  .trim()
  .max(32)
  .refine(
    (value) =>
      value === '' ||
      (/^\+?[0-9 ]+$/.test(value) &&
        value.replace(/\D/g, '').length >= 7 &&
        value.replace(/\D/g, '').length <= 15),
    'must be a phone number of 7 to 15 digits',
  );

export const contactChangeSchema = z
  .object({
    phone: phone.default(''),
    personalEmail: z
      .union([z.literal(''), z.email().max(254)])
      .default('')
      .transform((value) => value.toLowerCase()),
    address: text(300).default(''),
    town: text(80).default(''),
    province: text(80).default(''),
  })
  .strict()
  .refine(
    (value) => Object.values(value).some((field) => field !== ''),
    'Fill in at least one contact detail.',
  );

const kinFields = (n: 1 | 2) => ({
  [`kin${n}Name`]: text(160).default(''),
  [`kin${n}Relationship`]: text(80).default(''),
  [`kin${n}Phone`]: phone.default(''),
});

export const nextOfKinChangeSchema = z
  .object({
    kin1Name: text(160),
    kin1Relationship: text(80),
    kin1Phone: phone,
    ...kinFields(2),
  })
  .strict()
  .superRefine((value, context) => {
    const record = value as Record<string, string>;
    for (const n of [1, 2] as const) {
      const fields = [
        `kin${n}Name`,
        `kin${n}Relationship`,
        `kin${n}Phone`,
      ] as const;
      const filled = fields.filter((field) => record[field] !== '');
      if (n === 1 ? filled.length < 3 : filled.length > 0 && filled.length < 3)
        context.addIssue({
          code: 'custom',
          message:
            n === 1
              ? 'Give the name, relationship and phone number of your next of kin.'
              : 'Give the name, relationship and phone number of the second person, or leave all three empty.',
          path: [fields.find((field) => record[field] === '') ?? fields[0]],
        });
    }
  });

/**
 * Bank-neutral: no bank-specific formats are assumed (ADR 0019). An account
 * number is 5 to 20 digits.
 */
export const bankChangeSchema = z
  .object({
    bankName: text(160).min(2, 'Give the bank name.'),
    branchCode: text(40).default(''),
    accountName: text(160).min(2, 'Give the name on the account.'),
    accountNumber: z
      .string()
      .trim()
      .regex(/^\d{5,20}$/, 'must be 5 to 20 digits'),
  })
  .strict();

export const profileChangeSchemas = {
  contact: contactChangeSchema,
  next_of_kin: nextOfKinChangeSchema,
  bank: bankChangeSchema,
} as const satisfies Record<ProfileSection, z.ZodType>;

export type ProposedChange = Readonly<Record<string, string>>;

/** Validates a proposal for a section; field errors name the field. */
export function parseProposedChange(
  section: ProfileSection,
  proposed: unknown,
): { ok: true; value: ProposedChange } | { ok: false; message: string } {
  const result = profileChangeSchemas[section].safeParse(proposed);
  if (result.success)
    return { ok: true, value: result.data as unknown as ProposedChange };
  return {
    ok: false,
    message: result.error.issues
      .map((issue) =>
        issue.path.length
          ? `${issue.path.join('.')}: ${issue.message}`
          : issue.message,
      )
      .join('; '),
  };
}

/** The last four digits, for showing an account number without revealing it. */
export function maskAccountNumber(accountNumber: string): string {
  const digits = accountNumber.trim();
  if (digits === '') return '';
  return `•••• ${digits.slice(-4)}`;
}

/** Masks the account number inside a bank section's values. */
export function maskBankValues(values: ProposedChange): ProposedChange {
  return 'accountNumber' in values
    ? {
        ...values,
        accountNumber: maskAccountNumber(values['accountNumber'] ?? ''),
      }
    : values;
}

export interface ContactDetailsRow {
  phone: string;
  personal_email: string;
  address: string;
  town: string;
  province: string;
  kin1_name: string;
  kin1_relationship: string;
  kin1_phone: string;
  kin2_name: string;
  kin2_relationship: string;
  kin2_phone: string;
  version: number;
}

export function contactSection(row: ContactDetailsRow | undefined) {
  return {
    phone: row?.phone ?? '',
    personalEmail: row?.personal_email ?? '',
    address: row?.address ?? '',
    town: row?.town ?? '',
    province: row?.province ?? '',
  };
}

export function nextOfKinSection(row: ContactDetailsRow | undefined) {
  return {
    kin1Name: row?.kin1_name ?? '',
    kin1Relationship: row?.kin1_relationship ?? '',
    kin1Phone: row?.kin1_phone ?? '',
    kin2Name: row?.kin2_name ?? '',
    kin2Relationship: row?.kin2_relationship ?? '',
    kin2Phone: row?.kin2_phone ?? '',
  };
}

export function bankSection(details: Record<string, unknown> | undefined) {
  const read = (key: string) =>
    typeof details?.[key] === 'string' ? (details[key] as string) : '';
  return {
    bankName: read('bankName'),
    branchCode: read('branchCode'),
    accountName: read('accountName'),
    accountNumber: read('accountNumber'),
  };
}
