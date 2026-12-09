import { isExactHeader, isKnownHeader } from './column-matching.js';
import { ImportFileError, importLimits } from './limits.js';
import { checkPdfStreams } from './pdf-budget.js';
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

/** One printed line: its height on the page (top is larger) and cells. */
export interface Line {
  readonly y: number;
  readonly segments: Segment[];
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let library: Promise<PdfJs> | undefined;

/** Loads PDF.js once; the import worker calls it before reading (ADR 0022). */
export function pdfjs(): Promise<PdfJs> {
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
export function linesOf(pieces: readonly Piece[]): Line[] {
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
    return {
      y: line[0]!.y,
      segments: segments.filter((segment) => segment.text !== ''),
    };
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

const overlap = (a: Segment, b: Segment) =>
  Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);

/**
 * The heading a span of data sits under. The heading it overlaps most;
 * failing that, the last heading that starts at or before it (a
 * right-aligned amount under a narrower, left-aligned heading); failing
 * that, the first heading.
 */
function headingFor(span: Segment, columns: readonly Segment[]): number {
  let best = -1;
  let bestOverlap = 0;
  columns.forEach((column, index) => {
    const amount = overlap(column, span);
    if (amount > bestOverlap) {
      bestOverlap = amount;
      best = index;
    }
  });
  if (best >= 0) return best;
  let started = 0;
  columns.forEach((column, index) => {
    if (column.x0 <= span.x0 + 1) started = index;
  });
  return started;
}

/**
 * Column blocks: the horizontal ranges the data itself occupies, separated
 * by gaps that run through every data row. A block that overlaps exactly
 * one heading, or none, belongs to one column; a block spanning several
 * headings (some long value bridged two columns) is decided cell by cell.
 */
function placer(
  data: readonly Segment[],
  columns: readonly Segment[],
): (segment: Segment) => number {
  const blocks: Segment[] = [];
  for (const segment of [...data].sort((a, b) => a.x0 - b.x0)) {
    const last = blocks.at(-1);
    if (last && segment.x0 <= last.x1 + 1.5)
      last.x1 = Math.max(last.x1, segment.x1);
    else blocks.push({ x0: segment.x0, x1: segment.x1, text: '' });
  }
  const blockColumn = blocks.map((block) => {
    const touched = columns.filter((column) => overlap(column, block) > 0);
    return touched.length > 1 ? -1 : headingFor(block, columns);
  });
  return (segment) => {
    const index = blocks.findIndex(
      (block) => segment.x0 >= block.x0 - 0.01 && segment.x1 <= block.x1 + 0.01,
    );
    const column = index >= 0 ? blockColumn[index]! : -1;
    return column >= 0 ? column : headingFor(segment, columns);
  };
}

/**
 * Two values under one heading in one line. Text joins with a space (a
 * name in two pieces); if either holds a digit they are kept apart with
 * " | ", which cleaning rejects, so the row is flagged rather than, say,
 * "12" and "500.00" becoming 12 500.00.
 */
function joinCell(before: string, after: string, wrapped = false): string {
  if (!before) return after;
  if (!after) return before;
  return !wrapped && (/\d/.test(before) || /\d/.test(after))
    ? `${before} | ${after}`
    : `${before} ${after}`;
}

function cell(text: string): SheetCell | null {
  if (text === '') return null;
  return text.length > importLimits.cellCharacters
    ? { v: text.slice(0, importLimits.cellCharacters), k: 'l' }
    : { v: text };
}

/** Rebuilds the table from the lines of every page, in order. */
export function tableFromPages(pages: readonly Line[][]): ParsedWorkbook {
  const all = pages.flatMap((lines, page) =>
    lines.map((line) => ({
      page,
      y: line.y,
      line: splitHeadings(line.segments),
    })),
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

  // The data lines, without page numbers and repeated headings, with any
  // cells PDF.js joined across a column's start cut apart.
  const data = all
    .slice(header.index + 1)
    .filter(
      ({ line }) =>
        !(line.length === 1 && pageLine.test(line[0]!.text)) &&
        !(
          headingScore(line) >= Math.max(2, header!.score - 1) &&
          line.filter((s) => headingText.includes(s.text.toLowerCase()))
            .length >= Math.max(2, header!.score - 1)
        ),
    )
    .map((entry) => ({
      ...entry,
      line: entry.line.flatMap((part) => splitAcrossColumns(part, columns)),
    }));
  const columnOf = placer(
    data.flatMap(({ line }) => line),
    columns,
  );

  const entries = data.map(({ page, y, line }) => {
    const values: string[] = columns.map(() => '');
    for (const segment of line) {
      const index = columnOf(segment);
      values[index] = joinCell(values[index]!, segment.text);
    }
    // A wrapped name or job title: nothing in the first column, no digits.
    const wrapped =
      values[0] === '' && values.every((value) => !/\d/.test(value));
    return { page, y, values, wrapped };
  });

  // Each wrapped line joins the nearer row on its page: the row above (text
  // aligned to the top of its cell) or the row below (aligned to the
  // bottom, Excel's default). Never across a page.
  const rowsOf = entries.map((entry) => (entry.wrapped ? undefined : entry));
  const before = new Map<number, string[]>();
  entries.forEach((entry, index) => {
    if (!entry.wrapped) return;
    let above = index - 1;
    while (above >= 0 && entries[above]!.wrapped) above--;
    let below = index + 1;
    while (below < entries.length && entries[below]!.wrapped) below++;
    const up =
      above >= 0 && entries[above]!.page === entry.page
        ? entries[above]!.y - entry.y
        : Infinity;
    const down =
      below < entries.length && entries[below]!.page === entry.page
        ? entry.y - entries[below]!.y
        : Infinity;
    if (up === Infinity && down === Infinity) {
      rowsOf[index] = entry;
      return;
    }
    if (down < up) {
      const pending = before.get(below) ?? columns.map(() => '');
      entry.values.forEach((value, column) => {
        pending[column] = joinCell(pending[column]!, value, true);
      });
      before.set(below, pending);
    } else {
      const target = entries[above]!;
      entry.values.forEach((value, column) => {
        target.values[column] = joinCell(target.values[column]!, value, true);
      });
    }
  });
  before.forEach((pending, index) => {
    const target = entries[index]!;
    pending.forEach((value, column) => {
      target.values[column] = joinCell(value, target.values[column]!, true);
    });
  });

  const rows: (SheetCell | null)[][] = [
    columns.map((column) => cell(column.text)),
  ];
  let truncatedRows = false;
  for (const entry of rowsOf) {
    if (!entry) continue;
    if (rows.length >= importLimits.storedRowsPerSheet) {
      truncatedRows = true;
      continue;
    }
    rows.push(entry.values.map(cell));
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
  checkPdfStreams(input);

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
    isImageDecoderSupported: false,
    // No WebAssembly compiled from PDF input (PostScript functions, colour
    // spaces), and no large images decoded: only text is needed.
    useWasm: false,
    maxImageSize: 1024 * 1024,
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
    const pages: Line[][] = [];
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
