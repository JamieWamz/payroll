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
