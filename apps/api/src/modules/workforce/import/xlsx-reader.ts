import { Inflate } from 'fflate';
import { SaxesParser } from 'saxes';

import { ImportFileError, importLimits } from './limits.js';
import {
  excelNumberText,
  type MergeRange,
  type ParsedSheet,
  type ParsedWorkbook,
  type SheetCell,
} from './workbook.js';

/*
 * A deliberately small, read-only .xlsx reader. It never evaluates formulas
 * (only cached <v> values are read), never reads macros, external links,
 * drawings or embedded objects, rejects any DOCTYPE, and counts real
 * inflated bytes instead of trusting sizes declared inside the ZIP.
 */

interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly declaredSize: number;
  readonly localOffset: number;
}

interface InflateBudget {
  total: number;
}

const u16 = (data: Uint8Array, offset: number) =>
  data[offset]! | (data[offset + 1]! << 8);
const u32 = (data: Uint8Array, offset: number) =>
  (data[offset]! |
    (data[offset + 1]! << 8) |
    (data[offset + 2]! << 16) |
    (data[offset + 3]! << 24)) >>>
  0;

function assertRange(data: Uint8Array, start: number, length: number) {
  if (start < 0 || length < 0 || start + length > data.length)
    throw new ImportFileError('ZIP_INVALID');
}

function readZipDirectory(data: Uint8Array): Map<string, ZipEntry> {
  let eocd = -1;
  for (
    let offset = data.length - 22;
    offset >= Math.max(0, data.length - 22 - 65_535);
    offset--
  ) {
    if (u32(data, offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new ImportFileError('ZIP_INVALID');
  const count = u16(data, eocd + 10);
  const directorySize = u32(data, eocd + 12);
  const directoryOffset = u32(data, eocd + 16);
  // ZIP64 markers: a real employee workbook never needs ZIP64.
  if (
    count === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff
  )
    throw new ImportFileError('ZIP_INVALID');
  if (count > importLimits.zipEntries)
    throw new ImportFileError('ZIP_TOO_MANY_ENTRIES');
  assertRange(data, directoryOffset, directorySize);

  const entries = new Map<string, ZipEntry>();
  const names = new TextDecoder('utf-8');
  let offset = directoryOffset;
  for (let index = 0; index < count; index++) {
    assertRange(data, offset, 46);
    if (u32(data, offset) !== 0x02014b50)
      throw new ImportFileError('ZIP_INVALID');
    const flags = u16(data, offset + 8);
    const nameLength = u16(data, offset + 28);
    const extraLength = u16(data, offset + 30);
    const commentLength = u16(data, offset + 32);
    assertRange(data, offset + 46, nameLength);
    const name = names.decode(
      data.subarray(offset + 46, offset + 46 + nameLength),
    );
    if (flags & 0x1) throw new ImportFileError('ZIP_ENCRYPTED');
    if (entries.has(name)) throw new ImportFileError('ZIP_INVALID');
    entries.set(name, {
      name,
      method: u16(data, offset + 10),
      compressedSize: u32(data, offset + 20),
      declaredSize: u32(data, offset + 24),
      localOffset: u32(data, offset + 42),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function inflateEntry(
  data: Uint8Array,
  entry: ZipEntry,
  budget: InflateBudget,
): Uint8Array {
  const local = entry.localOffset;
  assertRange(data, local, 30);
  if (u32(data, local) !== 0x04034b50) throw new ImportFileError('ZIP_INVALID');
  const start = local + 30 + u16(data, local + 26) + u16(data, local + 28);
  assertRange(data, start, entry.compressedSize);
  const compressed = data.subarray(start, start + entry.compressedSize);
  const limit = Math.min(
    importLimits.entryInflatedBytes,
    Math.max(entry.compressedSize, 1) * importLimits.compressionRatio,
  );
  const count = (length: number, produced: number) => {
    budget.total += length;
    if (produced > importLimits.entryInflatedBytes)
      throw new ImportFileError('ZIP_TOO_LARGE');
    if (produced > limit) throw new ImportFileError('ZIP_RATIO');
    if (budget.total > importLimits.totalInflatedBytes)
      throw new ImportFileError('ZIP_TOO_LARGE');
  };

  if (entry.method === 0) {
    count(compressed.length, compressed.length);
    return compressed.slice();
  }
  if (entry.method !== 8) throw new ImportFileError('ZIP_INVALID');
  if (entry.declaredSize > importLimits.entryInflatedBytes)
    throw new ImportFileError('ZIP_TOO_LARGE');
  if (entry.declaredSize > limit) throw new ImportFileError('ZIP_RATIO');

  const chunks: Uint8Array[] = [];
  let produced = 0;
  const inflater = new Inflate((chunk) => {
    produced += chunk.length;
    count(chunk.length, produced);
    chunks.push(chunk.slice());
  });
  try {
    const step = importLimits.inflateChunkBytes;
    if (!compressed.length) inflater.push(new Uint8Array(0), true);
    for (let at = 0; at < compressed.length; at += step)
      inflater.push(
        compressed.subarray(at, Math.min(at + step, compressed.length)),
        at + step >= compressed.length,
      );
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    throw new ImportFileError('ZIP_INVALID');
  }
  const output = new Uint8Array(produced);
  let at = 0;
  for (const chunk of chunks) {
    output.set(chunk, at);
    at += chunk.length;
  }
  return output;
}

type XmlAttributes = Readonly<Record<string, string>>;

interface XmlHandlers {
  open?: (name: string, attributes: XmlAttributes) => void;
  text?: (text: string) => void;
  close?: (name: string) => void;
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

function attribute(attributes: XmlAttributes, name: string) {
  if (name in attributes) return attributes[name];
  for (const [key, value] of Object.entries(attributes))
    if (localName(key) === name) return value;
  return undefined;
}

function parseXml(bytes: Uint8Array, handlers: XmlHandlers) {
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ImportFileError('XML_INVALID');
  }
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml))
    throw new ImportFileError('XML_DOCTYPE');
  const parser = new SaxesParser({ xmlns: false, position: false });
  parser.on('doctype', () => {
    throw new ImportFileError('XML_DOCTYPE');
  });
  parser.on('error', () => {
    throw new ImportFileError('XML_INVALID');
  });
  parser.on('opentag', (tag) =>
    handlers.open?.(
      localName(tag.name),
      tag.attributes as Record<string, string>,
    ),
  );
  if (handlers.text) {
    const text = handlers.text;
    parser.on('text', text);
    parser.on('cdata', text);
  }
  parser.on('closetag', (tag) => handlers.close?.(localName(tag.name)));
  try {
    parser.write(xml).close();
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    throw new ImportFileError('XML_INVALID');
  }
}

function resolvePart(base: string, target: string) {
  const parts = (
    target.startsWith('/') ? target.slice(1) : `${base}/${target}`
  ).split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '..') resolved.pop();
    else if (part && part !== '.') resolved.push(part);
  }
  return resolved.join('/');
}

const builtinDateFormats = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

interface CellStyle {
  readonly date: boolean;
  readonly pad?: number;
}

export function describeNumberFormat(id: number, code?: string): CellStyle {
  if (code === undefined) return { date: builtinDateFormats.has(id) };
  const stripped = code
    .split(';')[0]!
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();
  if (/^0{2,}$/.test(stripped)) return { date: false, pad: stripped.length };
  return { date: /[dy]/i.test(stripped) };
}

function readStyles(bytes: Uint8Array | undefined): CellStyle[] {
  if (!bytes) return [];
  const codes = new Map<number, string>();
  const styles: CellStyle[] = [];
  let inCellXfs = false;
  parseXml(bytes, {
    open(name, attributes) {
      if (name === 'numFmt') {
        const id = Number(attribute(attributes, 'numFmtId'));
        const code = attribute(attributes, 'formatCode');
        if (Number.isInteger(id) && code !== undefined) codes.set(id, code);
      } else if (name === 'cellXfs') inCellXfs = true;
      else if (name === 'xf' && inCellXfs) {
        const id = Number(attribute(attributes, 'numFmtId') ?? 0);
        styles.push(describeNumberFormat(id, codes.get(id)));
      }
    },
    close(name) {
      if (name === 'cellXfs') inCellXfs = false;
    },
  });
  return styles;
}

function readSharedStrings(bytes: Uint8Array | undefined): string[] {
  if (!bytes) return [];
  const strings: string[] = [];
  let current: string[] | undefined;
  let inText = false;
  let phoneticDepth = 0;
  parseXml(bytes, {
    open(name) {
      if (name === 'si') current = [];
      else if (name === 'rPh') phoneticDepth++;
      else if (name === 't' && current && !phoneticDepth) inText = true;
    },
    text(text) {
      if (inText && current) current.push(text);
    },
    close(name) {
      if (name === 't') inText = false;
      else if (name === 'rPh') phoneticDepth--;
      else if (name === 'si' && current) {
        strings.push(current.join(''));
        current = undefined;
        if (strings.length > importLimits.sharedStrings)
          throw new ImportFileError('TOO_MANY_SHARED_STRINGS');
      }
    },
  });
  return strings;
}

function cellReference(reference: string | undefined) {
  const match = reference ? /^([A-Z]{1,3})(\d+)$/.exec(reference) : null;
  if (!match) return undefined;
  let column = 0;
  for (const letter of match[1]!)
    column = column * 26 + letter.charCodeAt(0) - 64;
  return { column: column - 1, row: Number(match[2]) - 1 };
}

function textCell(value: string): SheetCell | null {
  if (value === '') return null;
  return value.length > importLimits.cellCharacters
    ? { v: value.slice(0, importLimits.cellCharacters), k: 'l' }
    : { v: value };
}

function readWorksheet(
  bytes: Uint8Array,
  name: string,
  hidden: boolean,
  strings: readonly string[],
  styles: readonly CellStyle[],
): ParsedSheet {
  const rows: (SheetCell | null)[][] = [];
  const merges: MergeRange[] = [];
  let truncatedRows = false;
  let truncatedColumns = false;
  let rowIndex = -1;
  let columnIndex = -1;
  let cell:
    | {
        type: string;
        style: number;
        value: string[];
        inline: string[];
        formula: boolean;
      }
    | undefined;
  let capture: 'v' | 't' | undefined;
  let phoneticDepth = 0;

  const store = (row: number, column: number, value: SheetCell | null) => {
    if (value === null) return;
    if (row >= importLimits.storedRowsPerSheet) {
      truncatedRows = true;
      return;
    }
    if (column >= importLimits.columns) {
      truncatedColumns = true;
      return;
    }
    while (rows.length <= row) rows.push([]);
    const target = rows[row]!;
    while (target.length < column) target.push(null);
    target[column] = value;
  };

  parseXml(bytes, {
    open(tag, attributes) {
      if (tag === 'row') {
        const number = Number(attribute(attributes, 'r'));
        rowIndex =
          Number.isInteger(number) && number > 0 ? number - 1 : rowIndex + 1;
        columnIndex = -1;
      } else if (tag === 'c') {
        const reference = cellReference(attribute(attributes, 'r'));
        if (reference) {
          rowIndex = reference.row;
          columnIndex = reference.column;
        } else columnIndex++;
        cell = {
          type: attribute(attributes, 't') ?? 'n',
          style: Number(attribute(attributes, 's') ?? 0),
          value: [],
          inline: [],
          formula: false,
        };
      } else if (cell && tag === 'v') capture = 'v';
      else if (cell && tag === 'f') cell.formula = true;
      else if (cell && tag === 'rPh') phoneticDepth++;
      else if (cell && tag === 't' && !phoneticDepth) capture = 't';
      else if (tag === 'mergeCell') {
        const [from, to] = (attribute(attributes, 'ref') ?? '').split(':');
        const a = cellReference(from);
        const b = cellReference(to ?? from);
        if (a && b && merges.length < importLimits.mergedRanges)
          merges.push({ r1: a.row, c1: a.column, r2: b.row, c2: b.column });
      }
    },
    text(text) {
      if (!cell) return;
      if (capture === 'v') cell.value.push(text);
      else if (capture === 't') cell.inline.push(text);
    },
    close(tag) {
      if (tag === 'v' || tag === 't') capture = undefined;
      else if (tag === 'rPh') phoneticDepth--;
      else if (tag === 'c' && cell) {
        store(rowIndex, columnIndex, toSheetCell(cell, strings, styles));
        cell = undefined;
      }
    },
  });
  return { name, hidden, rows, truncatedRows, truncatedColumns, merges };
}

function toSheetCell(
  cell: {
    type: string;
    style: number;
    value: string[];
    inline: string[];
    formula: boolean;
  },
  strings: readonly string[],
  styles: readonly CellStyle[],
): SheetCell | null {
  const raw = cell.value.join('');
  switch (cell.type) {
    case 's': {
      if (raw === '') return null;
      const text = strings[Number(raw)];
      return text === undefined ? { v: '#VALUE!', k: 'e' } : textCell(text);
    }
    case 'inlineStr':
      return textCell(cell.inline.join(''));
    case 'str':
      return textCell(raw);
    case 'b':
      return raw === '' ? null : { v: raw === '1' ? 'TRUE' : 'FALSE', k: 'b' };
    case 'e':
      return { v: raw || '#ERROR', k: 'e' };
    case 'd':
      return textCell(raw);
    default: {
      if (raw === '') return cell.formula ? { v: '', k: 'f' } : null;
      const style = styles[cell.style];
      if (style?.date) return { v: raw.trim(), k: 'd' };
      const number = excelNumberText(raw);
      if (number === undefined) return { v: '#VALUE!', k: 'e' };
      return style?.pad
        ? { v: number, k: 'n', z: style.pad }
        : { v: number, k: 'n' };
    }
  }
}

export function readXlsxWorkbook(input: Uint8Array): ParsedWorkbook {
  if (input.length === 0) throw new ImportFileError('EMPTY_FILE');
  if (input.length > importLimits.uploadBytes)
    throw new ImportFileError('FILE_TOO_LARGE');
  if (
    input.length >= 4 &&
    input[0] === 0xd0 &&
    input[1] === 0xcf &&
    input[2] === 0x11 &&
    input[3] === 0xe0
  )
    throw new ImportFileError('LEGACY_OR_ENCRYPTED');
  if (input.length < 4 || u32(input, 0) !== 0x04034b50)
    throw new ImportFileError('NOT_XLSX');

  const entries = readZipDirectory(input);
  const budget: InflateBudget = { total: 0 };
  const read = (name: string) => {
    const entry = entries.get(name);
    return entry ? inflateEntry(input, entry, budget) : undefined;
  };

  const contentTypes = read('[Content_Types].xml');
  if (!contentTypes) throw new ImportFileError('NOT_XLSX');
  let spreadsheet = false;
  let macros = entries.has('xl/vbaProject.bin');
  parseXml(contentTypes, {
    open(name, attributes) {
      if (name !== 'Override' && name !== 'Default') return;
      const type = attribute(attributes, 'ContentType') ?? '';
      if (/macroEnabled/i.test(type)) macros = true;
      if (type.includes('spreadsheetml.sheet.main+xml')) spreadsheet = true;
    },
  });
  if (macros) throw new ImportFileError('MACRO_ENABLED');
  if (!spreadsheet) throw new ImportFileError('NOT_XLSX');

  const workbookXml = read('xl/workbook.xml');
  const relationsXml = read('xl/_rels/workbook.xml.rels');
  if (!workbookXml || !relationsXml) throw new ImportFileError('NOT_XLSX');

  const relations = new Map<string, { type: string; target: string }>();
  parseXml(relationsXml, {
    open(name, attributes) {
      if (name !== 'Relationship') return;
      const id = attribute(attributes, 'Id');
      const target = attribute(attributes, 'Target');
      if (id && target && attribute(attributes, 'TargetMode') !== 'External')
        relations.set(id, {
          type: attribute(attributes, 'Type') ?? '',
          target: resolvePart('xl', target),
        });
    },
  });

  let date1904 = false;
  const sheetRefs: { name: string; hidden: boolean; part: string }[] = [];
  parseXml(workbookXml, {
    open(name, attributes) {
      if (name === 'workbookPr') {
        const value = attribute(attributes, 'date1904');
        date1904 = value === '1' || value === 'true';
      } else if (name === 'sheet') {
        const relation = relations.get(attribute(attributes, 'id') ?? '');
        if (!relation?.type.endsWith('/worksheet')) return;
        const state = attribute(attributes, 'state');
        sheetRefs.push({
          name: (attribute(attributes, 'name') ?? 'Sheet').slice(0, 64),
          hidden: state === 'hidden' || state === 'veryHidden',
          part: relation.target,
        });
      }
    },
  });
  if (sheetRefs.length > importLimits.sheets)
    throw new ImportFileError('TOO_MANY_SHEETS');
  if (!sheetRefs.length) throw new ImportFileError('NO_SHEETS');

  const partOf = (suffix: string) =>
    [...relations.values()].find((r) => r.type.endsWith(suffix))?.target;
  const strings = readSharedStrings(
    read(partOf('/sharedStrings') ?? 'xl/sharedStrings.xml'),
  );
  const styles = readStyles(read(partOf('/styles') ?? 'xl/styles.xml'));

  const sheets = sheetRefs.flatMap((ref) => {
    const bytes = read(ref.part);
    return bytes
      ? [readWorksheet(bytes, ref.name, ref.hidden, strings, styles)]
      : [];
  });
  if (!sheets.length) throw new ImportFileError('NO_SHEETS');
  return { kind: 'xlsx', date1904, sheets };
}
