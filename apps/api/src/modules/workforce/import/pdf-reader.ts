import { isExactHeader, isKnownHeader } from './column-matching.js';
import { ImportFileError, importLimits } from './limits.js';
import type { ParsedWorkbook, SheetCell } from './workbook.js';

/*
 * Reads an employee table from a PDF (ADR 0022). A PDF has no table
 * structure, only text drawn at positions, so the table is rebuilt:
 *
 * 1. Text pieces are grouped into lines by their vertical position, and the
 *    pieces of a line into cells wherever there is a wide gap.
 * 2. The heading line is the one with the most headings the wizard
 *    recognises (column-matching.ts). Its cells set the columns.
 * 3. Every later line becomes a row, each cell placed under the heading it
 *    overlaps most. A heading repeated on a later page is skipped, as is a
 *    "Page 2 of 3" line. A line with nothing in the first column and no
 *    digits anywhere is a wrapped name or job title and joins the row
 *    above; a line with digits is never joined, so amounts are never moved
 *    between rows, and it stays a row of its own for the review to flag.
 *
 * PDF.js 6 has no eval path (its isEvalSupported option is gone; checked in
 * ADR 0022). It runs with fonts, XFA forms and network access off,
 * inside the import worker's memory and time limits. Every value is kept as
 * the text the PDF shows; cleaning decides what it means.
 */

interface Piece {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
}

interface Segment {
  x0: number;
  x1: number;
  text: string;
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let library: Promise<PdfJs> | undefined;

function pdfjs(): Promise<PdfJs> {
  library ??= (async () => {
    const loaded = await import('pdfjs-dist/legacy/build/pdf.mjs');
    // Without a Worker global, PDF.js runs its parser in this thread (its
    // "fake worker"), which is already the import worker.
    loaded.GlobalWorkerOptions.workerSrc = import.meta
      .resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    return loaded;
  })();
  return library;
}

const pageLine = /^(?:page\s*)?\d+\s*(?:of|\/)\s*\d+$|^page\s*\d+$/i;

function splitPadded(piece: Piece): Piece[] {
  if (!/\S\s{2,}\S/.test(piece.text)) return [piece];
  const perCharacter = piece.width / Math.max(piece.text.length, 1);
  const parts: Piece[] = [];
  for (const match of piece.text.matchAll(/\S+(?: \S+)*/g))
    parts.push({
      ...piece,
      x: piece.x + match.index * perCharacter,
      width: match[0].length * perCharacter,
      text: match[0],
    });
  return parts;
}

/** Groups pieces into lines (top to bottom) and each line into segments. */
export function linesOf(pieces: readonly Piece[]): Segment[][] {
  // PDF.js adds space items that span the gap between columns; they carry
  // no text and would glue neighbouring columns together. Some PDFs draw a
  // whole row as one string padded with spaces: split it at runs of two or
  // more spaces, placing each part in proportion to its characters.
  const sorted = pieces
    .flatMap(splitPadded)
    .filter((piece) => piece.text.trim() !== '')
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Piece[][] = [];
  for (const piece of sorted) {
    const line = lines.at(-1);
    const reference = line?.[0];
    if (
      reference &&
      Math.abs(reference.y - piece.y) <=
        Math.max(2, 0.4 * Math.max(reference.height, piece.height))
    )
      line.push(piece);
    else lines.push([piece]);
  }
  return lines.map((line) => {
    const segments: Segment[] = [];
    for (const piece of [...line].sort((a, b) => a.x - b.x)) {
      const last = segments.at(-1);
      const gap = last ? piece.x - last.x1 : Infinity;
      const height = Math.max(piece.height, 1);
      // Wider than a word space (about a quarter of the text height) starts
      // a new cell.
      if (last && gap < Math.max(3, 0.45 * height)) {
        last.text += (gap > 0.15 * height ? ' ' : '') + piece.text;
        last.x1 = Math.max(last.x1, piece.x + piece.width);
      } else
        segments.push({
          x0: piece.x,
          x1: piece.x + piece.width,
          text: piece.text,
        });
    }
    for (const segment of segments)
      segment.text = segment.text.replace(/\s+/g, ' ').trim();
    return segments.filter((segment) => segment.text !== '');
  });
}

/** Splits a segment's text into parts, placing each by its characters. */
function splitAt(segment: Segment, cuts: readonly number[]): Segment[] {
  const perCharacter =
    (segment.x1 - segment.x0) / Math.max(segment.text.length, 1);
  const parts: Segment[] = [];
  let start = 0;
  for (const cut of [...cuts, segment.text.length]) {
    const text = segment.text.slice(start, cut).trim();
    if (text)
      parts.push({
        x0: segment.x0 + start * perCharacter,
        x1: segment.x0 + cut * perCharacter,
        text,
      });
    start = cut + 1;
  }
  return parts;
}

/**
 * PDF.js joins text that sits close together on a line into one item, so
 * two headings can arrive as one ("TPIN Bank"). When a heading is not
 * exactly a known name but its words split into consecutive groups that
 * each are, split it there.
 */
export function splitHeadings(line: readonly Segment[]): Segment[] {
  return line.flatMap((segment) => {
    if (isExactHeader(segment.text)) return [segment];
    const words = segment.text.split(' ');
    if (words.length < 2 || words.length > 12) return [segment];
    // Fewest groups that are all known headings (dynamic programming).
    const best: (number[] | undefined)[] = [[]];
    for (let end = 1; end <= words.length; end++)
      for (let start = 0; start < end; start++) {
        const before = best[start];
        if (!before) continue;
        if (!isExactHeader(words.slice(start, end).join(' '))) continue;
        const candidate = [...before, end];
        if (!best[end] || candidate.length < best[end]!.length)
          best[end] = candidate;
      }
    const ends = best[words.length];
    if (!ends || ends.length < 2) return [segment];
    const cuts = ends
      .slice(0, -1)
      .map((end) => words.slice(0, end).join(' ').length);
    return splitAt(segment, cuts);
  });
}

/**
 * Cuts a data segment that runs across the start of another column at the
 * space nearest that column's start (PDF.js joined the cells).
 */
function splitAcrossColumns(
  segment: Segment,
  columns: readonly Segment[],
): Segment[] {
  const perCharacter =
    (segment.x1 - segment.x0) / Math.max(segment.text.length, 1);
  const spaces = [...segment.text.matchAll(/ /g)].map((m) => m.index);
  if (!spaces.length) return [segment];
  const cuts: number[] = [];
  for (const column of columns) {
    if (
      column.x0 <= segment.x0 + 2 * perCharacter ||
      column.x0 >= segment.x1 - perCharacter
    )
      continue;
    let nearest: number | undefined;
    let distance = Infinity;
    for (const space of spaces) {
      const d = Math.abs(segment.x0 + (space + 0.5) * perCharacter - column.x0);
      if (d < distance) {
        distance = d;
        nearest = space;
      }
    }
    if (
      nearest !== undefined &&
      distance <= Math.max(3 * perCharacter, 8) &&
      !cuts.includes(nearest)
    )
      cuts.push(nearest);
  }
  return cuts.length
    ? splitAt(
        segment,
        cuts.sort((a, b) => a - b),
      )
    : [segment];
}

const headingScore = (line: readonly Segment[]) =>
  line.filter((segment) => isKnownHeader(segment.text)).length;

/** The column a segment sits under: most overlap, else the nearest centre. */
function columnOf(segment: Segment, columns: readonly Segment[]): number {
  let best = -1;
  let bestOverlap = 0;
  columns.forEach((column, index) => {
    const overlap =
      Math.min(column.x1, segment.x1) - Math.max(column.x0, segment.x0);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = index;
    }
  });
  if (best >= 0) return best;
  const centre = (segment.x0 + segment.x1) / 2;
  let nearest = 0;
  let distance = Infinity;
  columns.forEach((column, index) => {
    const d = Math.abs((column.x0 + column.x1) / 2 - centre);
    if (d < distance) {
      distance = d;
      nearest = index;
    }
  });
  return nearest;
}

function cell(text: string): SheetCell | null {
  if (text === '') return null;
  return text.length > importLimits.cellCharacters
    ? { v: text.slice(0, importLimits.cellCharacters), k: 'l' }
    : { v: text };
}

/** Rebuilds the table from the lines of every page, in order. */
export function tableFromPages(pages: readonly Segment[][][]): ParsedWorkbook {
  const all = pages.flatMap((lines, page) =>
    lines.map((line) => ({ page, line: splitHeadings(line) })),
  );
  let header: { index: number; score: number } | undefined;
  all.forEach(({ line }, index) => {
    const score = headingScore(line);
    if (score >= 2 && (!header || score > header.score))
      header = { index, score };
  });
  if (!header) throw new ImportFileError('PDF_NO_TABLE');

  let columns = all[header.index]!.line;
  const truncatedColumns = columns.length > importLimits.columns;
  columns = columns.slice(0, importLimits.columns);
  const headingText = columns.map((column) => column.text.toLowerCase());
  const rows: (SheetCell | null)[][] = [
    columns.map((column) => cell(column.text)),
  ];
  let truncatedRows = false;
  let previous: string[] | undefined;
  let previousRow = -1;

  for (const { line } of all.slice(header.index + 1)) {
    if (line.length === 1 && pageLine.test(line[0]!.text)) continue;
    // A heading repeated at the top of a later page.
    if (
      headingScore(line) >= Math.max(2, header.score - 1) &&
      line.filter((s) => headingText.includes(s.text.toLowerCase())).length >=
        Math.max(2, header.score - 1)
    )
      continue;
    const values: string[] = columns.map(() => '');
    for (const segment of line.flatMap((part) =>
      splitAcrossColumns(part, columns),
    )) {
      const index = columnOf(segment, columns);
      values[index] = values[index]
        ? `${values[index]} ${segment.text}`
        : segment.text;
    }
    const wrapped =
      previous !== undefined &&
      values[0] === '' &&
      values.every((value) => !/\d/.test(value));
    if (wrapped && previous) {
      values.forEach((value, index) => {
        if (value)
          previous![index] = previous![index]
            ? `${previous![index]} ${value}`
            : value;
      });
      rows[previousRow] = previous.map(cell);
      continue;
    }
    if (rows.length >= importLimits.storedRowsPerSheet) {
      truncatedRows = true;
      continue;
    }
    previous = values;
    previousRow = rows.length;
    rows.push(values.map(cell));
  }

  return {
    kind: 'pdf',
    date1904: false,
    sheets: [
      {
        name: 'PDF table',
        hidden: false,
        rows,
        truncatedRows,
        truncatedColumns,
        merges: [],
      },
    ],
  };
}

export async function readPdfDocument(
  input: Uint8Array,
): Promise<ParsedWorkbook> {
  if (input.length === 0) throw new ImportFileError('EMPTY_FILE');
  if (input.length > importLimits.uploadBytes)
    throw new ImportFileError('FILE_TOO_LARGE');
  const start = new TextDecoder('latin1').decode(input.subarray(0, 1024));
  if (!start.includes('%PDF-')) throw new ImportFileError('NOT_PDF');

  const lib = await pdfjs();
  const task = lib.getDocument({
    data: input.slice(),
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    verbosity: lib.VerbosityLevel.ERRORS,
  });
  try {
    let document: Awaited<typeof task.promise>;
    try {
      document = await task.promise;
    } catch (error) {
      if ((error as { name?: unknown }).name === 'PasswordException')
        throw new ImportFileError('PDF_ENCRYPTED');
      throw new ImportFileError('PDF_INVALID');
    }
    if (document.numPages > importLimits.pdfPages)
      throw new ImportFileError('PDF_TOO_MANY_PAGES');
    const pages: Segment[][][] = [];
    let items = 0;
    let text = false;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const pieces: Piece[] = [];
      for (const item of content.items) {
        if (!('str' in item)) continue;
        if (++items > importLimits.pdfTextItems)
          throw new ImportFileError('TOO_COMPLEX');
        if (item.str.trim()) text = true;
        const [, , , scaleY = 0, x = 0, y = 0] = item.transform as number[];
        pieces.push({
          x,
          y,
          width: item.width,
          height: item.height || Math.abs(scaleY) || 10,
          text: item.str,
        });
      }
      pages.push(linesOf(pieces));
      page.cleanup();
    }
    if (!text) throw new ImportFileError('PDF_NO_TEXT');
    return tableFromPages(pages);
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    throw new ImportFileError('PDF_INVALID');
  } finally {
    await task.destroy();
  }
}
