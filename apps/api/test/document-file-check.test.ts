import { deflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  checkDocument,
  documentLimits,
  safeFileName,
} from '../src/modules/documents/domain/file-check.js';

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'));

describe('employee document checks', () => {
  it('identifies PDF, PNG and JPEG by content', () => {
    expect(
      checkDocument(bytes('%PDF-1.7\n1 0 obj << /Type /Catalog >>')),
    ).toEqual({
      ok: true,
      contentType: 'application/pdf',
    });
    expect(
      checkDocument(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      ),
    ).toEqual({ ok: true, contentType: 'image/png' });
    expect(checkDocument(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]))).toEqual({
      ok: true,
      contentType: 'image/jpeg',
    });
  });

  it('refuses other files, empty files and files over 5 MB', () => {
    expect(checkDocument(bytes('PK\u0003\u0004 a docx'))).toEqual({
      ok: false,
      problem: 'unsupported-type',
    });
    expect(checkDocument(bytes('<html><script>'))).toMatchObject({ ok: false });
    expect(checkDocument(new Uint8Array())).toEqual({
      ok: false,
      problem: 'empty',
    });
    const big = new Uint8Array(documentLimits.bytes + 1);
    big.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    expect(checkDocument(big)).toEqual({ ok: false, problem: 'too-large' });
  });

  it('refuses PDFs with scripts, launch actions, attachments or forms', () => {
    for (const name of [
      '/JavaScript',
      '/JS (app.alert(1))',
      '/Launch',
      '/EmbeddedFiles',
      '/RichMedia',
      '/XFA',
    ])
      expect(checkDocument(bytes(`%PDF-1.4\n<< ${name} >>`)), name).toEqual({
        ok: false,
        problem: 'active-content',
      });
    // A name that merely starts the same is fine.
    expect(
      checkDocument(bytes('%PDF-1.4\n<< /JSON 1 /Launcher 2 >>')),
    ).toMatchObject({ ok: true });
  });

  it('finds active names written with #xx escapes', () => {
    for (const name of [
      '/J#61vaScript',
      '/#4AavaScript',
      '/L#61unch',
      '/X#46A',
    ])
      expect(checkDocument(bytes(`%PDF-1.4\n<< ${name} >>`)), name).toEqual({
        ok: false,
        problem: 'active-content',
      });
  });

  /** A PDF whose only dictionary sits in a Flate-compressed object stream. */
  const withStream = (content: Buffer, extra = '') =>
    new Uint8Array(
      Buffer.concat([
        Buffer.from(
          `%PDF-1.5\n1 0 obj << /Type /ObjStm /Filter /FlateDecode${extra} >>\nstream\n`,
          'latin1',
        ),
        content,
        Buffer.from('\nendstream\nendobj\n', 'latin1'),
      ]),
    );

  it('looks inside compressed object streams', () => {
    expect(
      checkDocument(
        withStream(deflateSync('<< /S /JavaScript /JS (app.alert(1)) >>')),
      ),
    ).toEqual({ ok: false, problem: 'active-content' });
    expect(
      checkDocument(
        withStream(deflateSync('<< /Type /Page /Contents 4 0 R >>')),
      ),
    ).toEqual({ ok: true, contentType: 'application/pdf' });
  });

  it('checks what inflated before a stream turned corrupt', () => {
    const good = deflateSync('<< /OpenAction << /S /Launch /F (x.exe) >> >>');
    const corrupt = Buffer.concat([
      good.subarray(0, good.length - 4),
      Buffer.from([1, 2, 3, 4]),
    ]);
    expect(checkDocument(withStream(corrupt))).toEqual({
      ok: false,
      problem: 'active-content',
    });
  });

  it('refuses a stream that inflates past the budget, or LZW', () => {
    const bomb = deflateSync(Buffer.alloc(documentLimits.inflatedBytes + 1));
    expect(bomb.length).toBeLessThan(documentLimits.bytes);
    expect(checkDocument(withStream(bomb))).toEqual({
      ok: false,
      problem: 'too-complex',
    });
    const lzw = new Uint8Array(
      Buffer.from(
        '%PDF-1.4\n1 0 obj << /Filter /LZWDecode >>\nstream\nxx\nendstream\nendobj',
        'latin1',
      ),
    );
    expect(checkDocument(lzw)).toEqual({ ok: false, problem: 'too-complex' });
  });

  it('cleans file names', () => {
    expect(safeFileName('..%2F..%2Fetc%2Fpasswd', 'application/pdf')).toBe(
      '....etcpasswd',
    );
    expect(safeFileName('', 'image/png')).toBe('document.png');
    expect(safeFileName('Contract "2026".pdf', 'application/pdf')).toBe(
      'Contract 2026.pdf',
    );
  });
});
