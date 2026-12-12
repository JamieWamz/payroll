/**
 * Employee document uploads (ADR 0027). Pure: identifies the file by its
 * content, never by name or declared type, and refuses PDFs that declare
 * active content. This is a filter, not a virus scan: no scanning service is
 * connected, so documents are only ever downloaded as attachments.
 */
export const documentLimits = Object.freeze({
  bytes: 5 * 1024 * 1024,
});

export type DocumentContentType =
  'application/pdf' | 'image/png' | 'image/jpeg';

export type DocumentProblem =
  'empty' | 'too-large' | 'unsupported-type' | 'active-content';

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
    for (const name of activePdfNames) {
      const pattern = new RegExp(`${name.replace('/', '\\/')}(?![A-Za-z0-9])`);
      if (pattern.test(text)) return { ok: false, problem: 'active-content' };
    }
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
