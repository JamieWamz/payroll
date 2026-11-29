import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import {
  importLimits,
  ImportFileError,
} from '../src/modules/workforce/import/limits.js';
import {
  readUpload,
  readXlsxInWorker,
} from '../src/modules/workforce/import/read-upload.js';
import {
  excelNumberText,
  plainDecimal,
  readCsvWorkbook,
} from '../src/modules/workforce/import/workbook.js';
import {
  describeNumberFormat,
  readXlsxWorkbook,
} from '../src/modules/workforce/import/xlsx-reader.js';
import {
  buildXlsx,
  messyPayrollWorkbook,
  type FixtureCell,
} from './fixtures/import/build-workbooks.js';

const code = (action: () => unknown) => {
  try {
    action();
  } catch (error) {
    if (error instanceof ImportFileError) return error.code;
    throw error;
  }
  return 'no error';
};

/** Rewrites one entry's declared size and/or flags, as a hostile file would. */
function patchEntry(
  bytes: Uint8Array,
  name: string,
  patch: { declaredSize?: number; flags?: number },
) {
  const copy = bytes.slice();
  const view = new DataView(copy.buffer);
  const encoded = strToU8(name);
  for (let offset = 0; offset < copy.length - 46; offset++) {
    const signature = view.getUint32(offset, true);
    const central = signature === 0x02014b50;
    const local = signature === 0x04034b50;
    if (!central && !local) continue;
    const nameOffset = offset + (central ? 46 : 30);
    const nameLength = view.getUint16(offset + (central ? 28 : 26), true);
    if (
      nameLength !== encoded.length ||
      !encoded.every((b, i) => copy[nameOffset + i] === b)
    )
      continue;
    if (patch.declaredSize !== undefined)
      view.setUint32(offset + (central ? 24 : 22), patch.declaredSize, true);
    if (patch.flags !== undefined)
      view.setUint16(offset + (central ? 8 : 6), patch.flags, true);
  }
  return copy;
}

const simple = (
  rows: FixtureCell[][],
  extra: Parameters<typeof buildXlsx>[0] = { sheets: [] },
) => buildXlsx({ ...extra, sheets: [{ name: 'Staff', rows }] });

describe('xlsx reader values', () => {
  it('reads shared, inline and rich text without phonetic runs', () => {
    const workbook = readXlsxWorkbook(
      simple([['Man No.', { inline: 'Names' }, { rich: ['Basic ', 'Pay'] }]]),
    );
    expect(workbook.kind).toBe('xlsx');
    expect(workbook.sheets[0]!.rows[0]).toEqual([
      { v: 'Man No.' },
      { v: 'Names' },
      { v: 'Basic Pay' },
    ]);
  });

  it('keeps Excel display precision, dates, padding, errors, formulas and booleans', () => {
    const [row] = readXlsxWorkbook(
      simple([
        [
          12500.349999999999,
          { date: 45352 },
          { padded: 1234567 },
          { error: '#REF!' },
          { formula: 'A1*2' },
          { formula: 'A1*2', cached: 25000.7 },
          { formula: 'B1&""', cached: 'text result' },
          { bool: true },
          { money: 15000 },
        ],
      ]),
    ).sheets[0]!.rows;
    expect(row).toEqual([
      { v: '12500.35', k: 'n' },
      { v: '45352', k: 'd' },
      { v: '1234567', k: 'n', z: 10 },
      { v: '#REF!', k: 'e' },
      { v: '', k: 'f' },
      { v: '25000.7', k: 'n' },
      { v: 'text result' },
      { v: 'TRUE', k: 'b' },
      { v: '15000', k: 'n' },
    ]);
  });

  it('keeps row positions, hidden sheets, merges and the 1904 date system', () => {
    const workbook = readXlsxWorkbook(
      buildXlsx({
        date1904: true,
        sheets: [
          {
            name: 'March',
            rows: [['Title'], [], ['Man No.', 'Names']],
            merges: ['A1:F1'],
          },
          { name: 'Old', hidden: true, rows: [['x']], startRow: 4 },
        ],
      }),
    );
    expect(workbook.date1904).toBe(true);
    expect(workbook.sheets.map((s) => [s.name, s.hidden])).toEqual([
      ['March', false],
      ['Old', true],
    ]);
    expect(workbook.sheets[0]!.rows[2]).toEqual([
      { v: 'Man No.' },
      { v: 'Names' },
    ]);
    expect(workbook.sheets[0]!.merges).toEqual([
      { r1: 0, c1: 0, r2: 0, c2: 5 },
    ]);
    expect(workbook.sheets[1]!.rows[4]).toEqual([{ v: 'x' }]);
  });

  it('reads the messy payroll fixture', () => {
    const workbook = readXlsxWorkbook(messyPayrollWorkbook(12));
    expect(workbook.sheets.map((s) => s.name)).toEqual([
      'Summary',
      'March 2026',
      'Old staff',
    ]);
    expect(workbook.sheets[1]!.rows[2]![0]).toEqual({ v: 'Man No.' });
  });

  it('describes date and zero-padded number formats', () => {
    expect(describeNumberFormat(14)).toEqual({ date: true });
    expect(describeNumberFormat(4)).toEqual({ date: false });
    expect(describeNumberFormat(170, '[$-409]d-mmm-yy;@')).toEqual({
      date: true,
    });
    expect(describeNumberFormat(171, '"K"#,##0.00')).toEqual({ date: false });
    expect(describeNumberFormat(172, '000000')).toEqual({
      date: false,
      pad: 6,
    });
  });

  it('formats numbers without floating-point noise', () => {
    expect(excelNumberText('1.2345678901234E+16')).toBe('12345678901234000');
    expect(excelNumberText('0.1')).toBe('0.1');
    expect(excelNumberText('3.3333333333333335')).toBe('3.33333333333333');
    expect(excelNumberText('abc')).toBeUndefined();
    expect(plainDecimal('1.5e-3')).toBe('0.0015');
  });
});

describe('xlsx reader limits and hostile files', () => {
  it('rejects legacy, encrypted, macro-enabled and non-workbook files', () => {
    expect(
      code(() =>
        readXlsxWorkbook(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0])),
      ),
    ).toBe('LEGACY_OR_ENCRYPTED');
    expect(code(() => readXlsxWorkbook(strToU8('hello, world')))).toBe(
      'NOT_XLSX',
    );
    expect(code(() => readXlsxWorkbook(new Uint8Array()))).toBe('EMPTY_FILE');
    expect(
      code(() =>
        readXlsxWorkbook(
          simple([['a']], {
            sheets: [],
            contentTypeOverride:
              'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
            extra: { 'xl/vbaProject.bin': new Uint8Array([1, 2, 3]) },
          }),
        ),
      ),
    ).toBe('MACRO_ENABLED');
    expect(
      code(() =>
        readXlsxWorkbook(
          simple([['a']], {
            sheets: [],
            contentTypeOverride:
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
          }),
        ),
      ),
    ).toBe('NOT_XLSX');
    expect(
      code(() =>
        readXlsxWorkbook(
          patchEntry(simple([['a']]), 'xl/workbook.xml', { flags: 1 }),
        ),
      ),
    ).toBe('ZIP_ENCRYPTED');
  });

  it('rejects DOCTYPE and entity declarations (XXE and billion laughs)', () => {
    const doctype = simple([['a']], {
      sheets: [],
      sheetXmlPrefix:
        '<?xml version="1.0"?><!DOCTYPE w [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]>',
    });
    expect(code(() => readXlsxWorkbook(doctype))).toBe('XML_DOCTYPE');
    const external = simple([['a']], {
      sheets: [],
      sheetXmlPrefix:
        '<?xml version="1.0"?><!DOCTYPE w SYSTEM "file:///etc/passwd">',
    });
    expect(code(() => readXlsxWorkbook(external))).toBe('XML_DOCTYPE');
  });

  it('rejects damaged and truncated archives', () => {
    const bytes = simple([['a']]);
    expect(
      code(() => readXlsxWorkbook(bytes.subarray(0, bytes.length - 40))),
    ).toBe('ZIP_INVALID');
    // Break the central directory's first record signature.
    const corrupt = bytes.slice();
    const view = new DataView(corrupt.buffer);
    const directory = [...corrupt.keys()].find(
      (i) => i < corrupt.length - 4 && view.getUint32(i, true) === 0x02014b50,
    )!;
    corrupt[directory] = 0;
    expect(code(() => readXlsxWorkbook(corrupt))).toBe('ZIP_INVALID');
    // Corrupt compressed workbook XML is reported, not thrown raw.
    const broken = patchEntry(bytes, 'xl/workbook.xml', {});
    const local = [...broken.keys()].find(
      (i) =>
        i < broken.length - 4 &&
        view.getUint32(i, true) === 0x04034b50 &&
        new TextDecoder().decode(broken.subarray(i + 30, i + 45)) ===
          'xl/workbook.xml',
    )!;
    const dataStart =
      local +
      30 +
      new DataView(broken.buffer).getUint16(local + 26, true) +
      new DataView(broken.buffer).getUint16(local + 28, true);
    for (let i = 0; i < 8; i++) broken[dataStart + i] = 0xff;
    expect(['ZIP_INVALID', 'XML_INVALID']).toContain(
      code(() => readXlsxWorkbook(broken)),
    );
  });

  it('enforces the entry-count limit at its boundary', () => {
    const entries = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          `docProps/extra${i}.xml`,
          '<x/>',
        ]),
      );
    const base = 7; // parts in a one-sheet fixture
    expect(
      code(() =>
        readXlsxWorkbook(
          simple([['a']], {
            sheets: [],
            extra: entries(importLimits.zipEntries - base),
          }),
        ),
      ),
    ).toBe('no error');
    expect(
      code(() =>
        readXlsxWorkbook(
          simple([['a']], {
            sheets: [],
            extra: entries(importLimits.zipEntries - base + 1),
          }),
        ),
      ),
    ).toBe('ZIP_TOO_MANY_ENTRIES');
  });

  it('stops zip bombs by declared ratio and by counting real inflated bytes', () => {
    const repetitive =
      `<c r="A1" t="inlineStr"><is><t>${'A'.repeat(900)}</t></is></c>`.repeat(
        3000,
      );
    const bomb = buildXlsx({
      sheets: [{ name: 'Bomb', rows: [] }],
      extra: {
        'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1">${repetitive}</row></sheetData></worksheet>`,
      },
      level: 9,
    });
    expect(code(() => readXlsxWorkbook(bomb))).toBe('ZIP_RATIO');
    // A file that lies about its size is still stopped while inflating.
    expect(
      code(() =>
        readXlsxWorkbook(
          patchEntry(bomb, 'xl/worksheets/sheet1.xml', { declaredSize: 1000 }),
        ),
      ),
    ).toBe('ZIP_RATIO');
  });

  it('rejects workbooks with too many sheets', () => {
    const sheets = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ name: `S${i}`, rows: [['a']] }));
    expect(
      code(() =>
        readXlsxWorkbook(buildXlsx({ sheets: sheets(importLimits.sheets) })),
      ),
    ).toBe('no error');
    expect(
      code(() =>
        readXlsxWorkbook(
          buildXlsx({ sheets: sheets(importLimits.sheets + 1) }),
        ),
      ),
    ).toBe('TOO_MANY_SHEETS');
  });

  it('flags long and wide sheets and over-long cells instead of reading them', () => {
    const rows = Array.from(
      { length: importLimits.storedRowsPerSheet + 1 },
      (_, i) => [`r${i}`],
    );
    const long = readXlsxWorkbook(simple(rows)).sheets[0]!;
    expect(long.truncatedRows).toBe(true);
    expect(long.rows).toHaveLength(importLimits.storedRowsPerSheet);
    const exact = readXlsxWorkbook(
      simple(rows.slice(0, importLimits.storedRowsPerSheet)),
    ).sheets[0]!;
    expect(exact.truncatedRows).toBe(false);

    const wide = readXlsxWorkbook(
      simple([
        Array.from({ length: importLimits.columns + 1 }, (_, i) => `c${i}`),
      ]),
    ).sheets[0]!;
    expect(wide.truncatedColumns).toBe(true);
    expect(wide.rows[0]).toHaveLength(importLimits.columns);

    const cell = readXlsxWorkbook(
      simple([['x'.repeat(importLimits.cellCharacters + 1)]]),
    ).sheets[0]!.rows[0]![0];
    expect(cell).toEqual({
      v: 'x'.repeat(importLimits.cellCharacters),
      k: 'l',
    });
  });

  it('enforces the upload size limit before parsing', async () => {
    await expect(
      readUpload(new Uint8Array(importLimits.uploadBytes + 1), 'xlsx'),
    ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    await expect(readUpload(new Uint8Array(), 'csv')).rejects.toMatchObject({
      code: 'EMPTY_FILE',
    });
  });
});

describe('csv uploads', () => {
  it('reads CSV text, including Windows-1252 bytes, as one text-only sheet', () => {
    const utf8 = readCsvWorkbook(
      strToU8('Man No,Names\r\n007,"Banda, Jane"\r\n'),
    );
    expect(utf8.sheets[0]!.rows).toEqual([
      [{ v: 'Man No' }, { v: 'Names' }],
      [{ v: '007' }, { v: 'Banda, Jane' }],
    ]);
    const latin = readCsvWorkbook(
      new Uint8Array([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0x4a, 0x6f, 0xeb, 0x6c]),
    );
    expect(latin.sheets[0]!.rows[1]).toEqual([{ v: 'Joël' }]);
    expect(code(() => readCsvWorkbook(strToU8('a\n"open')))).toBe(
      'CSV_INVALID',
    );
  });
});

describe('worker isolation', () => {
  it('parses in a worker and refuses work beyond the concurrency limit', async () => {
    const bytes = messyPayrollWorkbook(5);
    const parses = Array.from(
      { length: importLimits.concurrentParses + 1 },
      () =>
        readXlsxInWorker(bytes).then(
          (workbook) => workbook.sheets.length,
          (error: ImportFileError) => error.code,
        ),
    );
    const results = await Promise.all(parses);
    expect(results.filter((r) => r === 3)).toHaveLength(
      importLimits.concurrentParses,
    );
    expect(results).toContain('BUSY');
    await expect(readXlsxInWorker(strToU8('not a zip'))).rejects.toMatchObject({
      code: 'NOT_XLSX',
    });
  }, 30_000);

  it('passes only error codes out of the worker', async () => {
    const doctype = zipSync({
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><!DOCTYPE t SYSTEM "file:///etc/passwd"><Types/>',
      ),
    });
    await expect(readXlsxInWorker(doctype)).rejects.toEqual(
      new ImportFileError('XML_DOCTYPE'),
    );
  }, 30_000);
});
