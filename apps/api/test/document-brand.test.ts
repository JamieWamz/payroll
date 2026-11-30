import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { loadDocumentBrand } from '../src/config/brand.js';

const write = (content: string) => {
  const file = join(mkdtempSync(join(tmpdir(), 'brand-')), 'brand.config.json');
  writeFileSync(file, content);
  return pathToFileURL(file);
};

describe('document branding', () => {
  it('reads the shared config, which brands employer documents', () => {
    const brand = loadDocumentBrand();
    expect(brand.productName).toBe('ZamPayroll');
    expect(brand.attribution).toBe(
      'ZamPayroll is a product of Telos Technologies',
    );
    expect(brand.documentAttribution).toBe(true);
    expect(brand.documentFooter).toBe('ZamPayroll, by Telos Technologies');
  });

  it('keeps documents unbranded without an explicit config', () => {
    expect(loadDocumentBrand(write('{}'))).toMatchObject({
      documentAttribution: false,
      documentFooter: 'ZamPayroll, by Telos Technologies',
    });
  });

  it('only enables attribution for an explicit true flag', () => {
    expect(
      loadDocumentBrand(write('{"documentAttribution":"yes"}'))
        .documentAttribution,
    ).toBe(false);
    expect(
      loadDocumentBrand(write('{"documentAttribution":true}'))
        .documentAttribution,
    ).toBe(true);
  });

  it('falls back to safe defaults when the file is missing or invalid', () => {
    expect(loadDocumentBrand(write('not json'))).toMatchObject({
      productName: 'ZamPayroll',
      documentAttribution: false,
    });
    expect(
      loadDocumentBrand(new URL('file:///nonexistent/brand.config.json'))
        .productName,
    ).toBe('ZamPayroll');
  });
});
