import { Unzlib } from 'fflate';

import { ImportFileError, importLimits } from './limits.js';

/*
 * A pre-check before PDF.js sees a file (ADR 0022). PDF.js decodes streams
 * into memory outside the worker's V8 heap limit, so a small PDF holding a
 * Flate "bomb" could grow the API process by gigabytes. This scan inflates
 * every plain Flate stream itself, chunk by chunk, against one total budget,
 * as the Excel and Word readers do for ZIP entries. LZW, which can expand
 * without bound and is not used by current PDF writers, is refused.
 *
 * Streams it cannot check (encrypted ones, or Flate behind another filter)
 * are left to the memory watchdog in read-upload.ts, which stops the worker
 * when the process grows past its budget.
 */

const latin1 = new TextDecoder('latin1');

function filtersOf(dictionary: string): string[] {
  const match = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dictionary);
  if (!match) return [];
  return [...match[1]!.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]!);
}

/** Throws TOO_COMPLEX when the PDF's Flate streams inflate past the budget. */
export function checkPdfStreams(input: Uint8Array): void {
  const text = latin1.decode(input);
  let total = 0;
  let from = 0;
  for (;;) {
    const keyword = text.indexOf('stream', from);
    if (keyword < 0) break;
    from = keyword + 6;
    // Only "stream" followed by an end of line starts stream data, and not
    // the "stream" at the end of "endstream".
    if (text.slice(keyword - 3, keyword) === 'end') continue;
    let start = keyword + 6;
    if (text[start] === '\r') start++;
    if (text[start] !== '\n') continue;
    start++;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    from = end + 9;
    const objectStart = text.lastIndexOf(' obj', keyword);
    const filters = filtersOf(
      text.slice(objectStart < 0 ? 0 : objectStart, keyword),
    );
    if (filters.some((f) => f === 'LZWDecode' || f === 'LZW'))
      throw new ImportFileError('TOO_COMPLEX');
    if (filters[0] !== 'FlateDecode' && filters[0] !== 'Fl') continue;

    // PDF Flate data is zlib (a two-byte header, then deflate).
    const inflater = new Unzlib((chunk) => {
      total += chunk.length;
      if (total > importLimits.pdfInflatedBytes)
        throw new ImportFileError('TOO_COMPLEX');
    });
    const data = input.subarray(start, end);
    const step = importLimits.inflateChunkBytes;
    try {
      for (let at = 0; at < data.length; at += step)
        inflater.push(
          data.subarray(at, Math.min(at + step, data.length)),
          at + step >= data.length,
        );
    } catch (error) {
      if (error instanceof ImportFileError) throw error;
      // Encrypted or damaged data: left to PDF.js and the watchdog.
    }
  }
}
