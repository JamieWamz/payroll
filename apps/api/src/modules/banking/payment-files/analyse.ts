import { parse } from 'csv-parse/sync';
import {
  canonicalFieldLabels,
  type BankFormatColumn,
  type BankFormatDefinition,
  type CanonicalField,
  type DateFormat,
} from './definition.js';

/**
 * Reads an uploaded bank CSV template (blank or with sample rows) and
 * suggests a definition. Everything happens in memory: the file is never
 * written to disk or stored, and only the structure leaves this function.
 * Sample cell values are reduced to a shape ("digits with leading zeros",
 * "date DD/MM/YYYY") and then dropped.
 */

export const templateLimits = {
  bytes: 256 * 1024,
  rows: 2_000,
  columns: 60,
} as const;

export class TemplateRejected extends Error {}

export type ColumnShape =
  | 'empty'
  | 'digits'
  | 'digits_leading_zero'
  | 'amount_dot'
  | 'amount_comma'
  | 'date'
  | 'currency_code'
  | 'text';

export interface AnalysedColumn {
  index: number;
  header: string;
  duplicateHeader: boolean;
  shape: ColumnShape;
  suggestion: {
    field?: CanonicalField;
    confidence: 'high' | 'medium' | 'low' | 'none';
    reason: string;
  };
}

export interface TemplateAnalysis {
  encoding: BankFormatDefinition['encoding'];
  delimiter: BankFormatDefinition['delimiter'];
  lineEnding: BankFormatDefinition['lineEnding'];
  headerRow: boolean;
  sampleRows: number;
  columns: AnalysedColumn[];
  issues: { severity: 'error' | 'warning'; message: string }[];
  definition: BankFormatDefinition;
}

const signatures: [number[], string][] = [
  [[0x50, 0x4b, 0x03, 0x04], 'an Excel or Word file'],
  [[0x25, 0x50, 0x44, 0x46], 'a PDF'],
  [[0xd0, 0xcf, 0x11, 0xe0], 'an older Excel file'],
];

export function decodeTemplate(bytes: Uint8Array): {
  text: string;
  encoding: BankFormatDefinition['encoding'];
} {
  if (bytes.length === 0) throw new TemplateRejected('The file is empty.');
  if (bytes.length > templateLimits.bytes)
    throw new TemplateRejected(
      'The template is larger than 256 KB. Upload the bank’s blank template or a few sample rows.',
    );
  for (const [signature, kind] of signatures)
    if (signature.every((byte, i) => bytes[i] === byte))
      throw new TemplateRejected(
        `This is ${kind}, not a CSV. Open it and save it as “CSV UTF-8”, then upload that.`,
      );
  if (
    (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xfe && bytes[1] === 0xff)
  )
    throw new TemplateRejected(
      'This CSV is saved as UTF-16. Save it as “CSV UTF-8” and upload it again.',
    );
  if (bytes.includes(0))
    throw new TemplateRejected('This file is not a text CSV.');
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      bytes,
    );
  } catch {
    throw new TemplateRejected(
      'This CSV is not UTF-8. Save it as “CSV UTF-8” and upload it again.',
    );
  }
  return { text, encoding: bom ? 'utf-8-bom' : 'utf-8' };
}

function readRecords(text: string, delimiter: string): string[][] | undefined {
  try {
    return parse(text, {
      delimiter,
      relax_column_count: true,
      relax_quotes: false,
      skip_empty_lines: true,
      trim: false,
      to: templateLimits.rows + 1,
    }) as string[][];
  } catch {
    return undefined;
  }
}

function widthOf(record: readonly string[]): number {
  let width = record.length;
  while (width > 0 && record[width - 1]!.trim() === '') width--;
  return width;
}

/** Choose the separator whose rows agree on a width greater than one. */
function chooseDelimiter(text: string) {
  const options = ([',', ';'] as const).map((delimiter) => {
    const records = readRecords(text, delimiter);
    if (!records?.length) return { delimiter, records, score: -1 };
    const widths = records.slice(0, 50).map((r) => r.length);
    const mode = [...new Set(widths)]
      .map((w) => [w, widths.filter((x) => x === w).length] as const)
      .toSorted((a, b) => b[1] - a[1] || b[0] - a[0])[0]!;
    return {
      delimiter,
      records,
      score: mode[0] > 1 ? mode[1] * 1000 + mode[0] : -1,
    };
  });
  const best = options.toSorted((a, b) => b.score - a.score)[0]!;
  if (best.score < 0 || !best.records)
    throw new TemplateRejected(
      'No comma- or semicolon-separated columns were found. Check that this is the bank’s CSV template.',
    );
  return { delimiter: best.delimiter, records: best.records };
}

const normalise = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const synonyms: Record<CanonicalField, string[]> = {
  beneficiaryName: [
    'beneficiary name',
    'recipient name',
    'payee name',
    'account name',
    'beneficiary',
    'payee',
    'name',
    'employee name',
    'full name',
    'account holder',
    'creditor name',
  ],
  accountNumber: [
    'account number',
    'beneficiary account',
    'recipient account',
    'account no',
    'acc no',
    'a c no',
    'ac no',
    'account',
    'credit account',
    'beneficiary account number',
    'iban',
    'creditor account',
  ],
  bankName: ['bank name', 'beneficiary bank', 'bank', 'recipient bank'],
  bankCode: [
    'bank code',
    'swift',
    'swift code',
    'bic',
    'bank id',
    'bank identifier',
    'institution code',
  ],
  branchCode: [
    'branch code',
    'branchcode',
    'sort code',
    'routing code',
    'branch',
    'branch sort code',
    'routing number',
  ],
  amount: [
    'amount',
    'payment amount',
    'net pay',
    'net salary',
    'value',
    'transfer amount',
    'amount zmw',
    'credit amount',
  ],
  currency: ['currency', 'ccy', 'currency code', 'cur'],
  reference: [
    'reference',
    'payment reference',
    'narration',
    'narrative',
    'description',
    'recipient reference',
    'beneficiary reference',
    'remarks',
    'payment details',
    'own reference',
    'details',
  ],
  paymentDate: [
    'payment date',
    'value date',
    'action date',
    'effective date',
    'date',
    'transfer date',
    'execution date',
  ],
  employeeNumber: [
    'employee number',
    'employee no',
    'staff number',
    'staff no',
    'emp no',
    'man no',
    'employee id',
    'staff id',
  ],
};

function matchHeader(header: string) {
  const text = normalise(header);
  if (!text) return undefined;
  let best:
    | { field: CanonicalField; confidence: 'high' | 'medium'; length: number }
    | undefined;
  for (const [field, words] of Object.entries(synonyms) as [
    CanonicalField,
    string[],
  ][])
    for (const word of words) {
      const confidence =
        text === word
          ? 'high'
          : ` ${text} `.includes(` ${word} `)
            ? 'medium'
            : undefined;
      if (!confidence) continue;
      const rank = (confidence === 'high' ? 1000 : 0) + word.length;
      const current = best
        ? (best.confidence === 'high' ? 1000 : 0) + best.length
        : -1;
      if (rank > current) best = { field, confidence, length: word.length };
    }
  return best;
}

const datePatterns: [RegExp, DateFormat][] = [
  [/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD'],
  [/^\d{2}\/\d{2}\/\d{4}$/, 'DD/MM/YYYY'],
  [/^\d{2}-\d{2}-\d{4}$/, 'DD-MM-YYYY'],
  [/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/, 'YYYYMMDD'],
];

function shapeOf(values: readonly string[]): {
  shape: ColumnShape;
  dateFormat?: DateFormat;
  monthFirst?: boolean;
} {
  const present = values.map((v) => v.trim()).filter(Boolean);
  if (!present.length) return { shape: 'empty' };
  for (const [pattern, format] of datePatterns)
    if (present.every((v) => pattern.test(v))) {
      // 12/31/2026 cannot be day-first: the bank writes month first.
      const monthFirst =
        format === 'DD/MM/YYYY' &&
        present.some((v) => Number(v.slice(3, 5)) > 12);
      return { shape: 'date', dateFormat: monthFirst ? 'MM/DD/YYYY' : format };
    }
  if (present.every((v) => /^\d+$/.test(v)))
    return {
      shape: present.some((v) => v.length > 1 && v.startsWith('0'))
        ? 'digits_leading_zero'
        : 'digits',
    };
  if (present.every((v) => /^\d+\.\d{2}$/.test(v)))
    return { shape: 'amount_dot' };
  if (present.every((v) => /^\d+,\d{2}$/.test(v)))
    return { shape: 'amount_comma' };
  if (present.every((v) => /^[A-Z]{3}$/.test(v)))
    return { shape: 'currency_code' };
  return { shape: 'text' };
}

const shapeHints: Partial<Record<ColumnShape, CanonicalField>> = {
  amount_dot: 'amount',
  amount_comma: 'amount',
  date: 'paymentDate',
  currency_code: 'currency',
  digits_leading_zero: 'accountNumber',
};

function looksLikeHeading(record: readonly string[]): boolean {
  const cells = record.map((c) => c.trim()).filter(Boolean);
  return (
    cells.length > 0 &&
    cells.every((cell) => !/^[\d.,/\- ]+$/.test(cell) && cell.length <= 100)
  );
}

export function analyseTemplate(bytes: Uint8Array): TemplateAnalysis {
  const { text, encoding } = decodeTemplate(bytes);
  const { delimiter, records } = chooseDelimiter(text);
  if (records.length > templateLimits.rows)
    throw new TemplateRejected(
      `Upload at most ${templateLimits.rows.toLocaleString('en')} rows. A blank template or a few sample rows is enough.`,
    );
  const issues: TemplateAnalysis['issues'] = [];
  const width = Math.max(...records.map(widthOf));
  if (width > templateLimits.columns)
    throw new TemplateRejected(
      `The template has more than ${templateLimits.columns} columns.`,
    );
  // The heading is the first row that is as wide as the table. Rows above it
  // (batch headers, control totals) cannot be reproduced generically.
  const headingAt = records.findIndex((r) => widthOf(r) === width);
  if (headingAt > 0)
    issues.push({
      severity: 'error',
      message: `The template has ${headingAt} row${headingAt === 1 ? '' : 's'} above the column headings (such as a batch header or control total). Generic bank files cannot reproduce them yet; ask us to add a dedicated format for this bank.`,
    });
  const first = records[headingAt] ?? [];
  const headerRow = looksLikeHeading(first);
  if (!headerRow)
    issues.push({
      severity: 'warning',
      message:
        'The first row looks like data, not headings. The file will be written without a heading row; map each column by its sample values.',
    });
  const headers = Array.from({ length: width }, (_, i) =>
    headerRow ? (first[i] ?? '').trim() : '',
  );
  const data = records.slice(headerRow ? headingAt + 1 : headingAt);
  const seen = new Map<string, number>();
  for (const header of headers) {
    const key = normalise(header);
    if (key) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  let dateFormat: DateFormat = 'YYYY-MM-DD';
  const shapes = headers.map((_, i) => {
    const shape = shapeOf(data.map((row) => row[i] ?? ''));
    if (shape.dateFormat) dateFormat = shape.dateFormat;
    return shape.shape;
  });
  // Suggestions: headings first, then sample shapes; each field goes to the
  // single most convincing column, and the others are told why not.
  const candidates = headers.map((header, index) => {
    const byHeader = matchHeader(header);
    if (byHeader)
      return {
        index,
        field: byHeader.field,
        confidence: byHeader.confidence,
        reason: `Heading matches ${canonicalFieldLabels[byHeader.field]}.`,
      };
    const hinted = shapeHints[shapes[index]!];
    if (hinted)
      return {
        index,
        field: hinted,
        confidence: 'low' as const,
        reason: `Sample values look like ${canonicalFieldLabels[hinted].toLowerCase()}.`,
      };
    return undefined;
  });
  const rank = { high: 3, medium: 2, low: 1 } as const;
  const winner = new Map<CanonicalField, number>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const current = winner.get(candidate.field);
    if (
      current === undefined ||
      rank[candidate.confidence] > rank[candidates[current]!.confidence]
    )
      winner.set(candidate.field, candidate.index);
  }
  const columns: AnalysedColumn[] = headers.map((header, index) => {
    const candidate = candidates[index];
    const duplicateHeader = !!header && (seen.get(normalise(header)) ?? 0) > 1;
    if (!candidate)
      return {
        index,
        header,
        duplicateHeader,
        shape: shapes[index]!,
        suggestion: {
          confidence: 'none',
          reason: 'No match. Choose a field or leave it empty.',
        },
      };
    if (winner.get(candidate.field) !== index)
      return {
        index,
        header,
        duplicateHeader,
        shape: shapes[index]!,
        suggestion: {
          confidence: 'none',
          reason: `Also looks like ${canonicalFieldLabels[candidate.field]}, which another column matches better.`,
        },
      };
    return {
      index,
      header,
      duplicateHeader,
      shape: shapes[index]!,
      suggestion: {
        field: candidate.field,
        confidence: candidate.confidence,
        reason: candidate.reason,
      },
    };
  });
  if (columns.some((c) => c.duplicateHeader))
    issues.push({
      severity: 'warning',
      message:
        'Some headings appear more than once. Check which of them receives each value.',
    });
  const amountShape = shapes[winner.get('amount') ?? -1];
  const commaDecimals = amountShape === 'amount_comma';
  if (commaDecimals && delimiter === ',')
    issues.push({
      severity: 'error',
      message: 'Amounts use comma decimals in a comma-separated file.',
    });
  if (amountShape === 'digits')
    issues.push({
      severity: 'warning',
      message:
        'Sample amounts have no decimals. Check whether the bank expects whole ngwee (for example 250000 for K2,500.00) or kwacha with two decimals.',
    });
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const allQuoted = new RegExp(
    `^"[^"]*"(${delimiter === ';' ? ';' : ','}"[^"]*")*$`,
  ).test(firstLine.trim());
  const definitionColumns: BankFormatColumn[] = columns.map((column) => ({
    header: column.header,
    source: column.suggestion.field
      ? { kind: 'field', field: column.suggestion.field }
      : { kind: 'blank' },
    required:
      !!column.suggestion.field &&
      ['beneficiaryName', 'accountNumber', 'amount', 'reference'].includes(
        column.suggestion.field,
      ),
    characters: 'any',
  }));
  return {
    encoding,
    delimiter,
    lineEnding: /\r\n/.test(text) ? 'crlf' : 'lf',
    headerRow,
    sampleRows: data.length,
    columns,
    issues,
    definition: {
      delimiter,
      encoding,
      lineEnding: /\r\n/.test(text) ? 'crlf' : 'lf',
      headerRow,
      quoting: allQuoted ? 'all' : 'as_needed',
      amount: { style: 'decimal', decimalSeparator: commaDecimals ? ',' : '.' },
      dateFormat,
      columns: definitionColumns,
    },
  };
}
