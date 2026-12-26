/*
 * Pay item columns in an import (ADR 0038): allowances and deductions that
 * are the same every month become each person's monthly pay items. The
 * import never decides how PAYE, NAPSA or NHIMA treat them; that is chosen
 * in the verified statutory rules.
 */

export type PayItemKind = 'allowance' | 'deduction';

/** What the person importing chose for one column. */
export interface PayItemColumn {
  readonly kind: PayItemKind;
  readonly code: string;
  readonly name: string;
}

/** A pay item amount read from one row. */
export interface RowPayItem {
  readonly column: number;
  readonly kind: PayItemKind;
  readonly code: string;
  readonly name: string;
  /** Exact decimal amount, two places, more than zero. */
  readonly amount: string;
  readonly display: string;
}

/** Codes the payroll calculator uses for itself. */
export const reservedPayItemCodes: readonly string[] = [
  'BASE_SALARY',
  'PAYE',
  'NAPSA',
  'NHIMA',
  'NAPSA-EMPLOYEE',
  'NAPSA-EMPLOYER',
  'NHIMA-EMPLOYEE',
  'NHIMA-EMPLOYER',
];

export const payItemCodePattern = /^[A-Z0-9]+(?:[_-][A-Z0-9]+)*$/;
export const payItemCodeLength = 32;
export const payItemNameLength = 80;

/** "Housing Allow." → HOUSING_ALLOW; never longer than a code may be. */
export function codeFromHeader(header: string): string {
  const words = header
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  let code = '';
  for (const word of words) {
    const next = code ? `${code}_${word}` : word;
    if (next.length > payItemCodeLength) break;
    code = next;
  }
  return code || (words[0] ?? '').slice(0, payItemCodeLength) || 'PAY_ITEM';
}

/** A readable name for a pay item from its column heading. */
export function nameFromHeader(header: string): string {
  return (
    header
      .replace(/\p{Cc}/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, payItemNameLength)
      .trim() || 'Pay item'
  );
}

/** Makes codes unique within a kind by adding _2, _3… */
export function uniqueCodes(
  items: readonly (PayItemColumn | null)[],
): (PayItemColumn | null)[] {
  const used = new Set<string>();
  return items.map((item) => {
    if (!item) return null;
    let code = item.code;
    for (let n = 2; used.has(`${item.kind}:${code}`); n++) {
      const suffix = `_${n}`;
      code = `${item.code.slice(0, payItemCodeLength - suffix.length)}${suffix}`;
    }
    used.add(`${item.kind}:${code}`);
    return { ...item, code };
  });
}

/** Problems with the chosen pay item columns, in plain words. */
export function payItemProblems(
  items: readonly (PayItemColumn | null)[],
  headers: readonly string[],
): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  items.forEach((item, column) => {
    if (!item) return;
    const where = `Column ${headers[column] ? `"${headers[column]}"` : column + 1}`;
    if (
      !payItemCodePattern.test(item.code) ||
      item.code.length > payItemCodeLength
    )
      problems.push(
        `${where}: the code can use capital letters, numbers, - and _ only, up to ${payItemCodeLength} characters (for example HOUSING_ALLOWANCE).`,
      );
    else if (reservedPayItemCodes.includes(item.code))
      problems.push(
        `${where}: ${item.code} is used by ZamPayroll itself. Choose another code.`,
      );
    const name = item.name.trim();
    if (!name || name.length > payItemNameLength || /\p{Cc}/u.test(item.name))
      problems.push(
        `${where}: give the pay item a name of up to ${payItemNameLength} characters.`,
      );
    const key = `${item.kind}:${item.code}`;
    const earlier = seen.get(key);
    if (earlier !== undefined)
      problems.push(
        `${where} and column "${headers[earlier] ?? earlier + 1}" have the same code, ${item.code}. Give each ${item.kind} its own code.`,
      );
    else seen.set(key, column);
  });
  return problems;
}

/** Exact ngwee for a cleaned two-place amount ("1500.00"). */
export function toNgwee(amount: string): bigint {
  const [whole = '0', fraction = ''] = amount.split('.');
  return BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
}

/** Two-place decimal text for ngwee. */
export function fromNgwee(ngwee: bigint): string {
  const negative = ngwee < 0n;
  const value = negative ? -ngwee : ngwee;
  return `${negative ? '-' : ''}${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

/** The decision key for a pay item on an existing employee. */
export const payItemField = (kind: PayItemKind, code: string) =>
  `payItem:${kind}:${code}` as const;

export type PayItemField = ReturnType<typeof payItemField>;

export const payItemFieldPattern =
  /^payItem:(allowance|deduction):([A-Z0-9]+(?:[_-][A-Z0-9]+)*)$/;

export function parsePayItemField(
  field: string,
): { kind: PayItemKind; code: string } | undefined {
  const match = payItemFieldPattern.exec(field);
  return match ? { kind: match[1] as PayItemKind, code: match[2]! } : undefined;
}
