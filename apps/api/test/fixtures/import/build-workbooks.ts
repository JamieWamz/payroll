/*
 * Builds .xlsx workbooks for tests from plain descriptions, so no binary
 * fixtures are committed. All names and numbers are fake.
 */
import { strToU8, zipSync, type Zippable } from 'fflate';

export type FixtureCell =
  | string
  | number
  | null
  | { readonly date: number }
  | { readonly padded: number }
  | { readonly money: number }
  | { readonly formula: string; readonly cached?: string | number }
  | { readonly error: string }
  | { readonly inline: string }
  | { readonly rich: readonly string[] }
  | { readonly bool: boolean };

export interface FixtureSheet {
  readonly name: string;
  readonly hidden?: boolean;
  readonly rows: readonly (readonly FixtureCell[])[];
  readonly merges?: readonly string[];
  /** Write rows from this zero-based index (leaves blank rows above). */
  readonly startRow?: number;
}

export interface WorkbookOptions {
  readonly sheets: readonly FixtureSheet[];
  readonly date1904?: boolean;
  readonly extra?: Readonly<Record<string, string | Uint8Array>>;
  readonly contentTypeOverride?: string;
  readonly omitContentTypes?: boolean;
  readonly sheetXmlPrefix?: string;
  readonly level?: number;
}

const escapeXml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const columnName = (index: number) => {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

/** Style indexes in the generated styles.xml. */
const STYLE = { date: 1, padded: 2, customDate: 3, money: 4 } as const;

export function buildXlsx(options: WorkbookOptions): Uint8Array {
  const shared: string[] = [];
  const sharedIndex = new Map<string, number>();
  const stringRef = (text: string) => {
    let index = sharedIndex.get(text);
    if (index === undefined) {
      index = shared.length;
      shared.push(text);
      sharedIndex.set(text, index);
    }
    return index;
  };
  const richRefs: string[] = [];

  const cellXml = (cell: FixtureCell, ref: string): string => {
    if (cell === null) return '';
    if (typeof cell === 'string')
      return `<c r="${ref}" t="s"><v>${stringRef(cell)}</v></c>`;
    if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
    if ('date' in cell)
      return `<c r="${ref}" s="${STYLE.date}"><v>${cell.date}</v></c>`;
    if ('padded' in cell)
      return `<c r="${ref}" s="${STYLE.padded}"><v>${cell.padded}</v></c>`;
    if ('money' in cell)
      return `<c r="${ref}" s="${STYLE.money}"><v>${cell.money}</v></c>`;
    if ('formula' in cell)
      return cell.cached === undefined
        ? `<c r="${ref}"><f>${escapeXml(cell.formula)}</f></c>`
        : typeof cell.cached === 'string'
          ? `<c r="${ref}" t="str"><f>${escapeXml(cell.formula)}</f><v>${escapeXml(cell.cached)}</v></c>`
          : `<c r="${ref}"><f>${escapeXml(cell.formula)}</f><v>${cell.cached}</v></c>`;
    if ('error' in cell)
      return `<c r="${ref}" t="e"><v>${escapeXml(cell.error)}</v></c>`;
    if ('inline' in cell)
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell.inline)}</t></is></c>`;
    if ('bool' in cell)
      return `<c r="${ref}" t="b"><v>${cell.bool ? 1 : 0}</v></c>`;
    const position = richRefs.length;
    richRefs.push(
      `<si>${cell.rich.map((t) => `<r><rPr><b/></rPr><t xml:space="preserve">${escapeXml(t)}</t></r>`).join('')}<rPh sb="0" eb="1"><t>PHONETIC</t></rPh></si>`,
    );
    return `<c r="${ref}" t="s"><v>RICH${position}</v></c>`;
  };

  const sheetXml = options.sheets.map((sheet) => {
    const start = sheet.startRow ?? 0;
    const rows = sheet.rows
      .map((cells, r) => {
        const rowNumber = start + r + 1;
        const body = cells
          .map((cell, c) => cellXml(cell, `${columnName(c)}${rowNumber}`))
          .join('');
        return `<row r="${rowNumber}">${body}</row>`;
      })
      .join('');
    const merges = sheet.merges?.length
      ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
      : '';
    return `${options.sheetXmlPrefix ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData>${merges}</worksheet>`;
  });
  // Rich-text shared strings come after the plain ones.
  const fixedSheets = sheetXml.map((xml) =>
    xml.replace(/RICH(\d+)/g, (_, n: string) =>
      String(shared.length + Number(n)),
    ),
  );

  const main =
    options.contentTypeOverride ??
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
  const files: Zippable = {
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr${options.date1904 ? ' date1904="1"' : ''}/><sheets>${options.sheets
        .map(
          (s, i) =>
            `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`,
        )
        .join('')}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${options.sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join(
          '',
        )}<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rIdT" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdX" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="https://example.invalid/book.xlsx" TargetMode="External"/></Relationships>`,
    ),
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="0000000000"/></numFmts><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="165"/><xf numFmtId="164"/><xf numFmtId="4"/></cellXfs></styleSheet>',
    ),
    'xl/sharedStrings.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length + richRefs.length}">${shared
        .map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`)
        .join('')}${richRefs.join('')}</sst>`,
    ),
  };
  fixedSheets.forEach((xml, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(xml);
  });
  if (!options.omitContentTypes)
    files['[Content_Types].xml'] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${main}"/>${options.sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join('')}</Types>`,
    );
  for (const [name, content] of Object.entries(options.extra ?? {}))
    files[name] = typeof content === 'string' ? strToU8(content) : content;
  return zipSync(files, { level: (options.level ?? 6) as 6 });
}

/** Excel serial for an ISO date in the 1900 date system. */
export const serial = (iso: string) =>
  Math.round(
    (Date.UTC(
      Number(iso.slice(0, 4)),
      Number(iso.slice(5, 7)) - 1,
      Number(iso.slice(8, 10)),
    ) -
      Date.UTC(1899, 11, 30)) /
      86_400_000,
  );

const givenNames = [
  'Chanda',
  'Mwila',
  'Natasha',
  'Bwalya',
  'Mutale',
  'Thandiwe',
  'Kabwe',
  'Lubasi',
  'Nalukui',
  'Chipo',
];
const familyNames = [
  'Phiri',
  'Banda',
  'Mwanza',
  'Tembo',
  'Zulu',
  'Lungu',
  'Mulenga',
  'Sakala',
  'Daka',
  'Ngoma',
];
const titles = [
  'Teacher',
  'Bursar',
  'Driver',
  'Cook',
  'Head Teacher',
  'Librarian',
  'Accounts Clerk',
  'Security Guard',
];

/**
 * A realistic, messy monthly payroll sheet of fake employees: a merged
 * title, a blank row, Zambian-style headers, mixed money and date formats,
 * full names in one column, numbers that lost leading zeros, allowance and
 * gross columns that must not be imported, and a totals row.
 */
export function messyPayrollRows(count: number): FixtureCell[][] {
  const header: FixtureCell[] = [
    'Man No.',
    'Names',
    'NRC No',
    'Designation',
    'Date Engaged',
    'Basic Pay',
    'Housing Allowance',
    'Gross Pay',
    'TPIN',
    'Bank',
    'A/C No',
    'YTD Taxable',
    'YTD PAYE',
  ];
  const rows: FixtureCell[][] = [header];
  for (let i = 0; i < count; i++) {
    const given = givenNames[i % givenNames.length]!;
    const family = familyNames[(i * 3) % familyNames.length]!;
    const basic = 4000 + i * 250;
    const name =
      i % 4 === 0
        ? `${family.toUpperCase()}, ${given}`
        : i % 4 === 1
          ? `${given} ${family.toUpperCase()}`
          : `${given} ${family}`;
    const start = [
      {
        date: serial(
          `20${String(15 + (i % 9)).padStart(2, '0')}-0${(i % 9) + 1}-01`,
        ),
      },
      `0${(i % 9) + 1}/0${(i % 3) + 1}/20${String(15 + (i % 9)).padStart(2, '0')}`,
      `1 Mar 20${String(15 + (i % 9)).padStart(2, '0')}`,
    ][i % 3]!;
    const money = [
      `K${basic.toLocaleString('en-US')}`,
      { money: basic },
      String(basic),
    ][i % 3]!;
    rows.push([
      i % 5 === 0
        ? `emp ${String(i + 1).padStart(3, '0')}`.replace(' ', '-')
        : `EMP-${String(i + 1).padStart(3, '0')}`,
      name,
      `${String(100000 + i * 7919).slice(0, 6)}/${String(10 + (i % 80)).padStart(2, '0')}/1`,
      titles[i % titles.length]!,
      start,
      money,
      { money: 1500 },
      { formula: `F${i + 4}+G${i + 4}`, cached: basic + 1500 },
      `1${String(100000000 + i * 1237).slice(-9)}`,
      i % 2 ? 'Zanaco' : 'FNB Zambia',
      i % 6 === 0 ? 1234567 + i : { padded: 1234567 + i },
      i % 7 === 0 ? null : basic * 10,
      i % 7 === 0 ? null : basic * 2,
    ]);
  }
  rows.push([
    '',
    'TOTAL',
    '',
    '',
    '',
    { formula: `SUM(F4:F${count + 3})`, cached: 0 },
  ]);
  return rows;
}

export function messyPayrollWorkbook(count = 40): Uint8Array {
  return buildXlsx({
    sheets: [
      {
        name: 'Summary',
        rows: [['Payroll summary'], ['Prepared for the bursar']],
      },
      {
        name: 'March 2026',
        startRow: 0,
        rows: [
          ['Kafue Valley Academy: Payroll for March 2026'],
          [],
          ...messyPayrollRows(count),
        ],
        merges: ['A1:M1'],
      },
      {
        name: 'Old staff',
        hidden: true,
        rows: [
          ['Man No.', 'Names'],
          ['X-1', 'Old Person'],
        ],
      },
    ],
  });
}
