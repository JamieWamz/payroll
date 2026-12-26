import type { ImportField } from './fields.js';
import type { SheetCell } from './workbook.js';

export type MatchConfidence = 'high' | 'medium' | 'low';
export type MatchReason = 'saved' | 'exact' | 'similar' | 'typo' | 'content';

export interface ColumnSuggestion {
  readonly field: ImportField;
  readonly confidence: MatchConfidence;
  readonly reason: MatchReason;
  readonly score: number;
}

/**
 * Why a column is not matched to a field. `allowance` and `deduction` are
 * suggested as monthly pay items (ADR 0038); `varies` changes every month
 * and stays a one-off amount in each payroll; the rest ZamPayroll works out.
 */
export type ColumnNote =
  | 'gross'
  | 'net'
  | 'total'
  | 'allowance'
  | 'deduction'
  | 'varies'
  | 'deduction-amount'
  | 'row-number';

/** Lowercase, punctuation-free header text with "number" forms unified. */
export function normalizeHeader(header: string): string {
  return header
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/#/g, ' no ')
    .replace(/[\u00a0\u200b-\u200d\ufeff]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(?:number|num|nbr|nos?)\b/g, 'no')
    .replace(/\s+/g, ' ')
    .trim();
}

const synonyms: Readonly<Record<ImportField, readonly string[]>> = {
  employeeNumber: [
    'employee no',
    'emp no',
    'man no',
    'staff no',
    'payroll no',
    'employee id',
    'emp id',
    'staff id',
    'employee code',
    'emp code',
    'staff code',
    'personnel no',
    'pf no',
    'works no',
    'payroll id',
    'employee ref',
    'staff ref',
    'employeenumber',
    'empno',
    'manno',
  ],
  fullName: [
    'name',
    'names',
    'full name',
    'full names',
    'employee name',
    'employee names',
    'staff name',
    'name of employee',
    'employee',
    'employee full name',
    // Word and PDF staff lists (ADR 0022).
    'names in full',
    'full names of employee',
    'surname and other names',
    'surname and first name',
    'surname and first names',
    'name of staff',
    'staff names',
  ],
  givenName: [
    'first name',
    'first names',
    'given name',
    'given names',
    'other names',
    'other name',
    'christian names',
    'christian name',
    'forename',
    'forenames',
    'firstname',
    'givenname',
  ],
  familyName: ['surname', 'last name', 'family name', 'lastname', 'familyname'],
  positionTitle: [
    'position',
    'job title',
    'designation',
    'title',
    'job',
    'role',
    'occupation',
    'post',
    'position title',
    'positiontitle',
    'job position',
  ],
  startsOn: [
    'start date',
    'date engaged',
    'date of employment',
    'doj',
    'date joined',
    'joining date',
    'engagement date',
    'date of engagement',
    'employment date',
    'hire date',
    'date hired',
    'starts on',
    'startson',
    'commencement date',
    'date of appointment',
    'date of first appointment',
    'first appointment date',
    'appointment date',
    'date of joining',
    'start',
  ],
  salary: [
    'basic',
    'basic pay',
    'basic salary',
    'salary',
    'monthly salary',
    'base salary',
    'basic monthly salary',
    'monthly basic',
    'monthly basic pay',
    'basic monthly pay',
    'monthly basic salary',
  ],
  nrc: [
    'nrc',
    'nrc no',
    'national id',
    'national id no',
    'national registration card',
    'national registration card no',
    'national registration no',
    'nrc nos',
  ],
  tpin: [
    'tpin',
    'tpin no',
    'zra tpin',
    'tax pin',
    'taxpayer identification no',
    'tax id',
    'zra tpin no',
    'tax payer identification no',
  ],
  napsaNumber: [
    'napsa no',
    'ssn',
    'ss no',
    'social security no',
    'napsa membership no',
    'napsa ssn',
    'napsa member no',
    'napsanumber',
    'social security',
  ],
  nhimaNumber: [
    'nhima no',
    'nhima membership no',
    'nhima member no',
    'nhimanumber',
    'nhis no',
  ],
  email: ['email', 'email address', 'e mail', 'e mail address'],
  accountName: [
    'account name',
    'acc name',
    'a c name',
    'account holder',
    'account holder name',
    'accountname',
    'acct name',
  ],
  accountNumber: [
    'account no',
    'acc no',
    'a c no',
    'account',
    'bank account',
    'bank account no',
    'bank acc no',
    'acct no',
    'accountnumber',
    'bank a c no',
    'account nos',
  ],
  bankName: ['bank', 'bank name', 'bankers', 'banker', 'bankname'],
  branchCode: [
    'branch code',
    'branch',
    'sort code',
    'branch sort code',
    'branchcode',
  ],
  bankCode: [
    'bank code',
    'swift',
    'swift code',
    'routing code',
    'bank sort code',
    'bankcode',
  ],
  openingTaxableIncome: [
    'ytd taxable',
    'ytd taxable income',
    'cumulative taxable',
    'cumulative taxable income',
    'taxable income to date',
    'taxable ytd',
    'cum taxable',
    'opening taxable income',
    'openingtaxableincome',
    'taxable income ytd',
    'cum taxable income',
  ],
  openingPaye: [
    'ytd paye',
    'paye ytd',
    'cumulative paye',
    'cum paye',
    'tax paid to date',
    'paye to date',
    'paye paid to date',
    'opening paye',
    'openingpaye',
    'ytd tax',
    'paye paid ytd',
  ],
};

const ignoredHeaders: readonly [RegExp, ColumnNote][] = [
  // A running count of rows ("S/No", "Serial No"), common in Word and PDF
  // lists. A bare "No" or "#" is not ignored: it may be the employee number.
  [/^(?:s no|sno|serial no|item no)$/, 'row-number'],
  [/^(?:total )?gross(?: pay| salary| earnings| income| amount)?$/, 'gross'],
  [/^(?:total )?net(?: pay| salary| amount| earnings)?$/, 'net'],
  [
    /^(?:total (?:allowances|earnings|deductions|pay)|deductions|total)$/,
    'total',
  ],
  // A running balance ("Loan balance") is not a monthly amount.
  [/\b(?:balance|balances|bal)\b/, 'total'],
  [
    /^(?:paye|napsa|nhima|napsa employee|napsa employer|nhima employee|nhima employer|napsa 5|nhima 1|tax|income tax)$/,
    'deduction-amount',
  ],
  // Amounts that change from month to month: one-off pay in each payroll.
  [
    /\b(?:overtime|ot|bonus|bonuses|commission|commissions|arrears|leave pay|gratuity|advance|back pay|backpay|incentive|incentives)\b/,
    'varies',
  ],
  // Deductions that repeat every month.
  [
    /\b(?:loan|loans|union|insurance|funeral|welfare|savings|pension fund|provident fund|medical aid|club|subscription|subscriptions)\b/,
    'deduction',
  ],
  // Allowances that repeat every month.
  [
    /\b(?:allowance|allowances|allow|housing|house|transport|lunch|meal|meals|medical|responsibility|acting|education|utility|utilities|fuel|airtime|talktime|rural|hardship|uniform|risk)\b/,
    'allowance',
  ],
];

/** Units that may accompany a header without changing its meaning. */
const unitTokens = new Set([
  'zmw',
  'k',
  'kwacha',
  'amount',
  'value',
  'in',
  'of',
  'the',
]);

/** Optimal-string-alignment distance, bounded to short header strings. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 3) return 99;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) =>
      i === 0 ? j : j === 0 ? i : 0,
    ),
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  return d[a.length]![b.length]!;
}

export function ignoredColumnNote(header: string): ColumnNote | undefined {
  const normalized = normalizeHeader(header);
  return ignoredHeaders.find(([pattern]) => pattern.test(normalized))?.[1];
}

function headerScore(
  normalized: string,
): { field: ImportField; score: number; reason: MatchReason }[] {
  if (!normalized) return [];
  const tokens = normalized.split(' ').filter((t) => !unitTokens.has(t));
  const core = tokens.join(' ');
  const results: { field: ImportField; score: number; reason: MatchReason }[] =
    [];
  for (const [field, list] of Object.entries(synonyms) as [
    ImportField,
    readonly string[],
  ][]) {
    let best: { score: number; reason: MatchReason } | undefined;
    for (const synonym of list) {
      let candidate: { score: number; reason: MatchReason } | undefined;
      if (normalized === synonym || core === synonym)
        candidate = { score: 0.95, reason: 'exact' };
      else {
        const wanted = synonym.split(' ');
        const extra = tokens.filter((t) => !wanted.includes(t)).length;
        if (
          wanted.every((t) => tokens.includes(t)) &&
          extra <= 1 &&
          wanted.length >= 1
        )
          candidate = {
            score: wanted.length > 1 ? 0.82 : 0.76,
            reason: 'similar',
          };
        else if (core.length >= 4 && synonym.length >= 4) {
          const distance = editDistance(core, synonym);
          const similarity =
            1 - distance / Math.max(core.length, synonym.length);
          if (similarity >= 0.85) candidate = { score: 0.7, reason: 'typo' };
        }
      }
      if (candidate && (!best || candidate.score > best.score))
        best = candidate;
    }
    if (best) results.push({ field, ...best });
  }
  return results;
}

/**
 * True only when a header is exactly one of the known names (after units
 * such as "(K)" are dropped), or a known non-imported column. Used to split
 * headings a PDF joined together (ADR 0022).
 */
export function isExactHeader(header: string): boolean {
  return (
    headerScore(normalizeHeader(header)).some((r) => r.reason === 'exact') ||
    ignoredColumnNote(header) !== undefined
  );
}

/** True when a header names any import field or a known non-imported column. */
export function isKnownHeader(header: string): boolean {
  const normalized = normalizeHeader(header);
  return (
    headerScore(normalized).length > 0 ||
    ignoredColumnNote(header) !== undefined
  );
}

const nrcPattern = /^\d{6}\s*\/\s*\d{2}\s*\/\s*\d$/;
const datePattern =
  /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{2,4})$/;

function contentShare(
  values: readonly SheetCell[],
  test: (cell: SheetCell) => boolean,
) {
  return values.length ? values.filter(test).length / values.length : 0;
}

/** Adjusts header scores with what the column actually contains. */
function contentAdjustment(
  field: ImportField,
  values: readonly SheetCell[],
): number {
  if (!values.length) return 0;
  const numeric = contentShare(
    values,
    (c) => c.k === 'n' || /^[\sKZMW,.\d]+$/i.test(c.v),
  );
  switch (field) {
    case 'salary':
    case 'openingTaxableIncome':
    case 'openingPaye':
      return numeric >= 0.8 ? 0.05 : numeric < 0.3 ? -0.3 : 0;
    case 'startsOn':
      return contentShare(
        values,
        (c) => c.k === 'd' || datePattern.test(c.v.trim()),
      ) >= 0.6
        ? 0.05
        : -0.25;
    case 'nrc':
      return contentShare(values, (c) => nrcPattern.test(c.v)) >= 0.6
        ? 0.05
        : 0;
    case 'tpin':
      return contentShare(values, (c) =>
        /^\d{10}$/.test(c.v.replace(/[\s-]/g, '')),
      ) >= 0.6
        ? 0.05
        : 0;
    case 'positionTitle':
      // A "Title" column often holds Mr/Mrs/Dr rather than a job title.
      if (
        contentShare(values, (c) =>
          /^(?:mr|mrs|ms|miss|dr|rev|prof|sir|madam)\.?$/i.test(c.v.trim()),
        ) >= 0.5
      )
        return -0.6;
      return numeric >= 0.8 ? -0.4 : 0;
    case 'fullName':
    case 'givenName':
    case 'familyName':
      return numeric >= 0.8 ? -0.4 : 0;
    default:
      return 0;
  }
}

/** Content-only hints for columns whose header says nothing useful. */
function contentOnly(
  values: readonly SheetCell[],
): { field: ImportField; score: number } | undefined {
  if (values.length < 2) return undefined;
  if (contentShare(values, (c) => nrcPattern.test(c.v)) >= 0.8)
    return { field: 'nrc', score: 0.62 };
  if (
    contentShare(values, (c) => /^\d{10}$/.test(c.v.replace(/[\s-]/g, ''))) >=
    0.8
  )
    return { field: 'tpin', score: 0.6 };
  return undefined;
}

const confidence = (score: number): MatchConfidence =>
  score >= 0.9 ? 'high' : score >= 0.75 ? 'medium' : 'low';

/**
 * Suggests one field per column and one column per field, best score first.
 * `samples` holds each column's non-empty values below the header row.
 */
/** True when the sampled values count up by one (1, 2, 3 or 1., 2., 3.). */
function isRowCount(values: readonly SheetCell[]): boolean {
  const numbers = values
    .map((cell) => cell.v.trim().replace(/\.$/, ''))
    .filter((text) => text !== '');
  if (!numbers.length || !numbers.every((text) => /^\d{1,4}$/.test(text)))
    return false;
  return numbers.every(
    (text, index) =>
      index === 0 || Number(text) === Number(numbers[index - 1]) + 1,
  );
}

export function suggestMapping(
  headers: readonly string[],
  samples: readonly (readonly SheetCell[])[],
  memory: ReadonlyMap<string, ImportField>,
): {
  suggestions: (ColumnSuggestion | undefined)[];
  notes: (ColumnNote | undefined)[];
} {
  const notes = headers.map((h) => ignoredColumnNote(h));
  const candidates: {
    column: number;
    field: ImportField;
    score: number;
    reason: MatchReason;
  }[] = [];
  headers.forEach((header, column) => {
    const normalized = normalizeHeader(header);
    const remembered = memory.get(normalized);
    if (remembered) {
      candidates.push({ column, field: remembered, score: 1, reason: 'saved' });
      return;
    }
    const values = samples[column] ?? [];
    // "S/No" is a row count only when it counts: 1, 2, 3… Some employers
    // use it for a staff number, which must then be matched as usual.
    if (notes[column] === 'row-number' && !isRowCount(values))
      notes[column] = undefined;
    // A bare "NAPSA"/"NHIMA" header is usually the monthly deduction amount,
    // unless the column clearly holds membership numbers.
    if (/^(?:napsa|nhima)$/.test(normalized)) {
      const identifiers = contentShare(
        values,
        (c) => !/[.,]/.test(c.v) && c.v.replace(/\D/g, '').length >= 6,
      );
      if (identifiers >= 0.8) {
        notes[column] = undefined;
        candidates.push({
          column,
          field: normalized === 'napsa' ? 'napsaNumber' : 'nhimaNumber',
          score: 0.65,
          reason: 'content',
        });
      }
      return;
    }
    if (notes[column]) return;
    const scored = headerScore(normalized).map((s) => ({
      ...s,
      score: s.score + contentAdjustment(s.field, values),
    }));
    if (!scored.length) {
      const hint = contentOnly(values);
      if (hint) scored.push({ ...hint, reason: 'content' });
    }
    for (const s of scored) candidates.push({ column, ...s });
  });

  candidates.sort((a, b) => b.score - a.score || a.column - b.column);
  const suggestions: (ColumnSuggestion | undefined)[] = headers.map(
    () => undefined,
  );
  const usedFields = new Set<ImportField>();
  for (const c of candidates) {
    if (c.score < 0.6 || suggestions[c.column] || usedFields.has(c.field))
      continue;
    suggestions[c.column] = {
      field: c.field,
      score: Math.min(1, Number(c.score.toFixed(2))),
      confidence: c.reason === 'saved' ? 'high' : confidence(c.score),
      reason: c.reason,
    };
    usedFields.add(c.field);
  }
  // A full-name column and separate name columns must not both be used.
  const has = (f: ImportField) => usedFields.has(f);
  if (has('fullName') && (has('givenName') || has('familyName'))) {
    const index = suggestions.findIndex((s) => s?.field === 'fullName');
    if (index >= 0) suggestions[index] = undefined;
  }
  return { suggestions, notes };
}
