import { strToU8, zipSync } from 'fflate';

/**
 * Builds small .docx files in code for import tests (ADR 0022). Fictional
 * data only. A cell is text, or an object with a column span, a vertical
 * merge mark, or raw run XML (to test deleted text and field codes).
 */
export type DocxCell =
  | string
  | {
      text?: string;
      span?: number;
      vMerge?: 'restart' | 'continue';
      /** Raw XML placed inside the cell's paragraph instead of the text. */
      runs?: string;
      /** A nested table, as rows of plain text. */
      nested?: string[][];
    };

export interface DocxOptions {
  readonly tables: DocxCell[][][];
  /** XML placed in the body before the first table. */
  readonly before?: string;
  readonly macroEnabled?: boolean;
  /** Replaces word/document.xml entirely. */
  readonly documentXml?: string;
}

const escape = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const run = (text: string) =>
  `<w:r><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;

function cellXml(cell: DocxCell): string {
  const spec = typeof cell === 'string' ? { text: cell } : cell;
  const properties = [
    spec.span ? `<w:gridSpan w:val="${spec.span}"/>` : '',
    spec.vMerge
      ? spec.vMerge === 'restart'
        ? '<w:vMerge w:val="restart"/>'
        : '<w:vMerge/>'
      : '',
  ].join('');
  const nested = spec.nested
    ? `<w:tbl>${spec.nested
        .map(
          (row) =>
            `<w:tr>${row.map((text) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`).join('')}</w:tr>`,
        )
        .join('')}</w:tbl>`
    : '';
  // A line break inside the text becomes a second paragraph.
  const paragraphs = (spec.text ?? '')
    .split('\n')
    .map((line) => `<w:p>${spec.runs ?? run(line)}</w:p>`)
    .join('');
  return `<w:tc><w:tcPr>${properties}</w:tcPr>${paragraphs}${nested}</w:tc>`;
}

export function documentXml(options: DocxOptions): string {
  const tables = options.tables
    .map(
      (rows) =>
        `<w:tbl><w:tblPr/>${rows
          .map((row) => `<w:tr>${row.map(cellXml).join('')}</w:tr>`)
          .join('')}</w:tbl><w:p/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${options.before ?? ''}${tables}<w:sectPr/></w:body></w:document>`;
}

export function buildDocx(options: DocxOptions): Uint8Array {
  const main = options.macroEnabled
    ? 'application/vnd.ms-word.document.macroEnabled.main+xml'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${main}"/></Types>`,
    ),
    '_rels/.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/document.xml': strToU8(options.documentXml ?? documentXml(options)),
  });
}
