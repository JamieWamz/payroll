import { ImportFileError, importLimits } from './limits.js';
import {
  attribute,
  isOleFile,
  openPackage,
  parseXml,
  resolvePart,
  u32,
} from './ooxml-package.js';
import type {
  MergeRange,
  ParsedSheet,
  ParsedWorkbook,
  SheetCell,
} from './workbook.js';

/*
 * A deliberately small, read-only .docx reader (ADR 0022). It reads the
 * tables in the main document part and nothing else: no macros, embedded
 * objects, images, headers, footers, comments or external links. Each
 * top-level table becomes one "sheet" for the import wizard, with merged
 * cells as merge ranges. Deleted text and field codes are skipped; text in
 * a nested table is kept as text of the cell that holds it.
 */

function textCell(value: string): SheetCell | null {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  return text.length > importLimits.cellCharacters
    ? { v: text.slice(0, importLimits.cellCharacters), k: 'l' }
    : { v: text };
}

interface TableBuilder {
  rows: (SheetCell | null)[][];
  merges: MergeRange[];
  truncatedRows: boolean;
  truncatedColumns: boolean;
  /** Vertical merge marks per stored row, by column. */
  vertical: Map<number, 'restart' | 'continue'>[];
}

/** Turns per-row vertical merge marks into merge ranges. */
function verticalMerges(builder: TableBuilder): MergeRange[] {
  const merges: MergeRange[] = [];
  builder.vertical.forEach((marks, r1) => {
    for (const [column, mark] of marks) {
      if (mark !== 'restart') continue;
      let r2 = r1;
      while (builder.vertical[r2 + 1]?.get(column) === 'continue') r2++;
      if (r2 > r1) merges.push({ r1, c1: column, r2, c2: column });
    }
  });
  return merges;
}

/** Reads the tables of word/document.xml as sheets named "Table 1", … */
export function readDocxTables(xml: Uint8Array): ParsedSheet[] {
  const tables: TableBuilder[] = [];
  let table: TableBuilder | undefined;
  let depth = 0;
  let row: (SheetCell | null)[] | undefined;
  let column = 0;
  let cellText: string[] | undefined;
  let span = 1;
  let vMerge: 'restart' | 'continue' | undefined;
  let inText = false;
  /** Inside deleted or moved-away text, or an alternative rendering. */
  let skip = 0;
  let paragraphInCell = 0;
  /** The current run is hidden text (w:vanish). */
  let runHidden = false;
  /** Content controls: whether each open one shows placeholder text. */
  const placeholders: boolean[] = [];

  let rowMarks: Map<number, 'restart' | 'continue'> | undefined;

  parseXml(xml, {
    open(name, attributes) {
      if (name === 'del' || name === 'moveFrom' || name === 'Fallback') {
        skip++;
        return;
      }
      // Hidden text and a content control's placeholder ("Click or tap
      // here to enter text") are not part of the table's data.
      if (name === 'r') runHidden = false;
      else if (name === 'vanish')
        runHidden = !/^(?:0|false|off)$/i.test(
          attribute(attributes, 'val') ?? 'true',
        );
      else if (name === 'sdt') placeholders.push(false);
      else if (name === 'showingPlcHdr' && placeholders.length)
        placeholders[placeholders.length - 1] = !/^(?:0|false|off)$/i.test(
          attribute(attributes, 'val') ?? 'true',
        );
      else if (name === 'sdtContent' && placeholders.at(-1)) skip++;
      if (name === 'tbl') {
        depth++;
        if (depth === 1) {
          if (tables.length >= importLimits.docxTables)
            throw new ImportFileError('TOO_MANY_TABLES');
          table = {
            rows: [],
            merges: [],
            truncatedRows: false,
            truncatedColumns: false,
            vertical: [],
          };
          tables.push(table);
        }
        return;
      }
      if (depth !== 1 || !table) {
        if (depth > 1 && (name === 'tc' || name === 'p') && cellText)
          cellText.push(' ');
        if (depth > 1 && name === 't' && !skip && !runHidden) inText = true;
        if (depth > 1 && (name === 'tab' || name === 'br') && cellText)
          cellText.push(' ');
        return;
      }
      switch (name) {
        case 'tr':
          row = [];
          rowMarks = new Map();
          column = 0;
          break;
        case 'gridBefore':
          column += Math.max(0, Number(attribute(attributes, 'val') ?? 0) || 0);
          break;
        case 'tc':
          cellText = [];
          span = 1;
          vMerge = undefined;
          paragraphInCell = 0;
          break;
        case 'gridSpan':
          span = Math.min(
            importLimits.columns,
            Math.max(1, Number(attribute(attributes, 'val') ?? 1) || 1),
          );
          break;
        case 'vMerge':
          vMerge =
            attribute(attributes, 'val') === 'restart' ? 'restart' : 'continue';
          break;
        case 'p':
          if (cellText && paragraphInCell++ > 0) cellText.push(' ');
          break;
        case 't':
          if (!skip && !runHidden) inText = true;
          break;
        case 'tab':
        case 'br':
        case 'cr':
          if (cellText && !skip) cellText.push(' ');
          break;
      }
    },
    text(value) {
      if (inText && cellText && !skip) cellText.push(value);
    },
    close(name) {
      if (name === 'del' || name === 'moveFrom' || name === 'Fallback') {
        skip = Math.max(0, skip - 1);
        return;
      }
      if (name === 'sdtContent' && placeholders.at(-1))
        skip = Math.max(0, skip - 1);
      if (name === 'sdt') placeholders.pop();
      if (name === 't') {
        inText = false;
        return;
      }
      if (name === 'tbl') {
        if (depth === 1 && table) {
          table.merges.push(...verticalMerges(table));
          table = undefined;
        }
        depth = Math.max(0, depth - 1);
        return;
      }
      if (depth !== 1 || !table) return;
      if (name === 'tc' && row && cellText) {
        const rowIndex = table.rows.length;
        if (column >= importLimits.columns) {
          table.truncatedColumns = true;
        } else {
          const value =
            vMerge === 'continue' ? null : textCell(cellText.join(''));
          row[column] = value;
          for (let extra = 1; extra < span; extra++)
            if (column + extra < importLimits.columns)
              row[column + extra] = null;
          if (span > 1)
            table.merges.push({
              r1: rowIndex,
              c1: column,
              r2: rowIndex,
              c2: Math.min(column + span, importLimits.columns) - 1,
            });
          if (vMerge) rowMarks?.set(column, vMerge);
        }
        column += span;
        cellText = undefined;
        return;
      }
      if (name === 'tr' && row) {
        if (table.rows.length >= importLimits.storedRowsPerSheet) {
          table.truncatedRows = true;
        } else {
          table.rows.push(row);
          table.vertical.push(rowMarks ?? new Map());
        }
        row = undefined;
        rowMarks = undefined;
      }
    },
  });

  return tables
    .map((built, index) => ({
      name: `Table ${index + 1}`,
      hidden: false,
      rows: built.rows,
      truncatedRows: built.truncatedRows,
      truncatedColumns: built.truncatedColumns,
      merges: built.merges,
    }))
    .filter((sheet) => sheet.rows.some((r) => r.some((cell) => cell)));
}

export function readDocxDocument(input: Uint8Array): ParsedWorkbook {
  if (input.length === 0) throw new ImportFileError('EMPTY_FILE');
  if (input.length > importLimits.uploadBytes)
    throw new ImportFileError('FILE_TOO_LARGE');
  if (isOleFile(input)) throw new ImportFileError('DOCX_LEGACY_OR_ENCRYPTED');
  if (input.length < 4 || u32(input, 0) !== 0x04034b50)
    throw new ImportFileError('NOT_DOCX');

  const { entries, read } = openPackage(input);
  const contentTypes = read('[Content_Types].xml');
  if (!contentTypes) throw new ImportFileError('NOT_DOCX');
  let document = false;
  let macros = entries.has('word/vbaProject.bin');
  parseXml(contentTypes, {
    open(name, attributes) {
      if (name !== 'Override' && name !== 'Default') return;
      const type = attribute(attributes, 'ContentType') ?? '';
      if (/macroEnabled/i.test(type)) macros = true;
      if (type.includes('wordprocessingml.document.main+xml')) document = true;
    },
  });
  if (macros) throw new ImportFileError('DOCX_MACRO_ENABLED');
  if (!document) throw new ImportFileError('NOT_DOCX');

  // The main part is named by the package relationships.
  let main = 'word/document.xml';
  const packageRelations = read('_rels/.rels');
  if (packageRelations)
    parseXml(packageRelations, {
      open(name, attributes) {
        if (name !== 'Relationship') return;
        if (
          (attribute(attributes, 'Type') ?? '').endsWith('/officeDocument') &&
          attribute(attributes, 'TargetMode') !== 'External'
        )
          main = resolvePart('', attribute(attributes, 'Target') ?? main);
      },
    });
  const documentXml = read(main);
  if (!documentXml) throw new ImportFileError('NOT_DOCX');
  const sheets = readDocxTables(documentXml);
  if (!sheets.length) throw new ImportFileError('NO_TABLES');
  return { kind: 'docx', date1904: false, sheets };
}
