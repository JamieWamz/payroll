import { strToU8, zipSync } from 'fflate';

/**
 * Spreadsheet-injection guard shared by the CSV and `.xlsx` writers. Text a
 * spreadsheet could read as a formula (leading `=`, `+`, `-` or `@`, after
 * optional whitespace, or a leading tab or carriage return) gets a leading
 * apostrophe, so it stays text when opened, copied or re-saved.
 */
export function neutraliseFormula(text: string): string {
  return /^(?:\s*[=+@-]|[\t\r])/u.test(text) ? `'${text}` : text;
}

/**
 * Minimal SpreadsheetML (.xlsx) writer for review schedules. One sheet, no
 * shared strings, no formulas, no external relationships. Every cell is an
 * inline string, so account numbers keep their leading zeros and nothing is
 * ever evaluated. Amounts are text too: an exact two-place decimal string,
 * never a binary number (no floats anywhere, including in Excel).
 */
export type SheetCell =
  | string
  | { amount: string }
  | { bold: string }
  | { bold: { amount: string } }
  | null;

const xmlInvalid =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/gu;
const amountPattern = /^-?(?:0|[1-9]\d*)\.\d{2}$/u;

function escapeXml(value: string): string {
  return value
    .replace(xmlInvalid, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function amountText(value: { amount: string }): string {
  if (!amountPattern.test(value.amount))
    throw new Error('Spreadsheet amounts must be two-place decimal strings');
  return value.amount;
}

function cell(value: SheetCell, reference: string): string {
  if (value === null) return '';
  const bold = typeof value === 'object' && 'bold' in value;
  const content: string | { amount: string } =
    typeof value === 'object' && 'bold' in value ? value.bold : value;
  const text =
    typeof content === 'string'
      ? neutraliseFormula(content)
      : amountText(content);
  // Style 1 is bold, style 2 right-aligns amounts, style 3 is both.
  const style =
    (bold ? 1 : 0) + (typeof content === 'string' ? 0 : 2) || undefined;
  return `<c r="${reference}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

export function xlsx(sheetName: string, rows: readonly SheetCell[][]): Buffer {
  const sheetRows = rows
    .map(
      (row, r) =>
        `<row r="${r + 1}">${row.map((value, c) => cell(value, `${columnName(c)}${r + 1}`)).join('')}</row>`,
    )
    .join('');
  const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel =
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageRel =
    'http://schemas.openxmlformats.org/package/2006/relationships';
  const files: Record<string, string> = {
    '[Content_Types].xml': `${header}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `${header}<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${header}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${escapeXml(sheetName.replace(/[[\]:*?/\\]/gu, ' ').slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${header}<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${header}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': `${header}<worksheet xmlns="${main}"><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  return Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, content]) => [
          name,
          strToU8(content),
        ]),
      ),
      { level: 6, mtime: new Date('2026-01-01T00:00:00Z') },
    ),
  );
}
