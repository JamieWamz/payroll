import { Unzlib } from 'fflate';

/**
 * Employee document uploads (ADR 0027). Pure: identifies the file by its
 * content, never by name or declared type, and refuses PDFs that declare
 * active content. This is a filter, not a virus scan: no scanning service is
 * connected, so documents are only ever downloaded as attachments.
 */
export const documentLimits = Object.freeze({
  bytes: 5 * 1024 * 1024,
  /** Total inflated size of a PDF's Flate streams that will be checked. */
  inflatedBytes: 40 * 1024 * 1024,
});

export type DocumentContentType =
  'application/pdf' | 'image/png' | 'image/jpeg';

export type DocumentProblem =
  'empty' | 'too-large' | 'unsupported-type' | 'active-content' | 'too-complex';

const startsWith = (bytes: Uint8Array, signature: readonly number[]) =>
  signature.every((byte, index) => bytes[index] === byte);

/** PDF names that run code, launch programs or carry hidden files. */
const activePdfNames = [
  '/JavaScript',
  '/JS',
  '/Launch',
  '/EmbeddedFile',
  '/EmbeddedFiles',
  '/RichMedia',
  '/XFA',
];

const activeNamePatterns = activePdfNames.map(
  (name) => new RegExp(`${name.replace('/', '\\/')}(?![A-Za-z0-9])`),
);

/** PDF names may spell any character as #xx: /J#61vaScript is /JavaScript. */
function hasActiveName(text: string): boolean {
  const decoded = text.replace(/#([0-9A-Fa-f]{2})/g, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return activeNamePatterns.some((pattern) => pattern.test(decoded));
}

const latin1 = new TextDecoder('latin1');

/**
 * Every Flate stream, inflated, as latin1 text; undefined when together they
 * inflate past the budget or a stream uses LZW (unbounded, and unused by
 * current PDF writers).
 */
function inflatedStreams(bytes: Uint8Array): string[] | undefined {
  const text = latin1.decode(bytes);
  const out: string[] = [];
  let total = 0;
  let from = 0;
  for (;;) {
    const keyword = text.indexOf('stream', from);
    if (keyword < 0) break;
    from = keyword + 6;
    if (text.slice(keyword - 3, keyword) === 'end') continue;
    let start = keyword + 6;
    if (text[start] === '\r') start++;
    if (text[start] !== '\n') continue;
    start++;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    from = end + 9;
    const objectStart = text.lastIndexOf(' obj', keyword);
    const dictionary = text.slice(objectStart < 0 ? 0 : objectStart, keyword);
    const filter = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dictionary);
    const filters = filter
      ? [...filter[1]!.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]!)
      : [];
    if (filters.some((f) => f === 'LZWDecode' || f === 'LZW')) return undefined;
    if (filters[0] !== 'FlateDecode' && filters[0] !== 'Fl') continue;
    const chunks: Uint8Array[] = [];
    let overBudget = false;
    const inflater = new Unzlib((chunk) => {
      total += chunk.length;
      if (total > documentLimits.inflatedBytes) overBudget = true;
      else chunks.push(chunk);
    });
    try {
      const data = bytes.subarray(start, end);
      for (let at = 0; at < data.length && !overBudget; at += 65_536)
        inflater.push(data.subarray(at, at + 65_536), false);
      if (!overBudget) inflater.push(new Uint8Array(), true);
    } catch {
      // Readers use what inflated before a stream turned corrupt, so that
      // part is checked too.
    }
    if (overBudget) return undefined;
    out.push(chunks.map((chunk) => latin1.decode(chunk)).join(''));
  }
  return out;
}

export function checkDocument(
  bytes: Uint8Array,
):
  | { ok: true; contentType: DocumentContentType }
  | { ok: false; problem: DocumentProblem } {
  if (bytes.length === 0) return { ok: false, problem: 'empty' };
  if (bytes.length > documentLimits.bytes)
    return { ok: false, problem: 'too-large' };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return { ok: true, contentType: 'image/png' };
  if (startsWith(bytes, [0xff, 0xd8, 0xff]))
    return { ok: true, contentType: 'image/jpeg' };
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    // latin1 keeps one character per byte, so names are found anywhere.
    const text = Buffer.from(bytes).toString('latin1');
    const inflated = inflatedStreams(bytes);
    if (inflated === undefined) return { ok: false, problem: 'too-complex' };
    // Dictionaries can sit inside compressed object streams, so the inflated
    // streams are checked as well as the file itself.
    for (const part of [text, ...inflated])
      if (hasActiveName(part)) return { ok: false, problem: 'active-content' };
    return { ok: true, contentType: 'application/pdf' };
  }
  return { ok: false, problem: 'unsupported-type' };
}

export const documentProblemMessages: Readonly<
  Record<DocumentProblem, string>
> = {
  empty: 'This file is empty.',
  'too-large':
    'Documents can be at most 5 MB. Scan at a lower resolution or split the file.',
  'unsupported-type': 'Upload a PDF, PNG or JPEG file.',
  'active-content':
    'This PDF contains scripts, attachments or interactive forms, which are not accepted. Print it to a new PDF and upload that.',
  'too-complex':
    'This PDF is too complex to check. Print it to a new PDF and upload that.',
};

/** File name safe for storage and a Content-Disposition header. */
export function safeFileName(
  raw: string,
  contentType: DocumentContentType,
): string {
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    name = '';
  }
  name = name
    .replace(/[\p{Cc}\\/:*?"<>|]/gu, '')
    .trim()
    .slice(0, 150);
  const extension =
    contentType === 'application/pdf'
      ? '.pdf'
      : contentType === 'image/png'
        ? '.png'
        : '.jpg';
  if (!name) name = `document${extension}`;
  return name;
}
