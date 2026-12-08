import { describe, expect, it } from 'vitest';

import {
  ImportFileError,
  importLimits,
} from '../src/modules/workforce/import/limits.js';
import {
  linesOf,
  readPdfDocument,
  tableFromPages,
} from '../src/modules/workforce/import/pdf-reader.js';
import { buildPdf } from './fixtures/import/build-pdf.js';

const failure = async (read: () => Promise<unknown>) => {
  try {
    await read();
    return 'read';
  } catch (error) {
    return error instanceof ImportFileError ? error.code : 'other';
  }
};

const values = (rows: ({ v: string } | null | undefined)[][]) =>
  rows.map((row) => Array.from(row, (cell) => cell?.v ?? ''));

const headings = ['Man No', 'Names', 'Designation', 'Basic Pay', 'NAPSA No'];
const columnX = [40, 100, 230, 340, 430];

describe('rebuilding a table from positioned text', () => {
  const piece = (
    x: number,
    y: number,
    text: string,
    width = text.length * 5,
  ) => ({ x, y, width, height: 9, text });
  const heading = (y: number) =>
    headings.map((text, index) => piece(columnX[index]!, y, text));

  it('groups text into lines and cells, and places cells under headings', () => {
    const lines = linesOf([
      ...heading(700),
      piece(40, 686, 'K-001'),
      piece(100, 686, 'Chanda'),
      piece(134, 686, 'Banda'),
      // Right-aligned amount, still under "Basic Pay".
      piece(352, 686, '9,500.00'),
      piece(430, 686.5, 'NAPSA-01'),
    ]);
    const workbook = tableFromPages([lines]);
    expect(values(workbook.sheets[0]!.rows)).toEqual([
      headings,
      ['K-001', 'Chanda Banda', '', '9,500.00', 'NAPSA-01'],
    ]);
  });

  it('joins a wrapped name to its row, but never a line with digits', () => {
    const lines = linesOf([
      ...heading(700),
      piece(40, 686, 'K-001'),
      piece(100, 686, 'Chilufya'),
      piece(352, 686, '9,500.00'),
      // Wrapped surname: nothing in the first column, no digits.
      piece(100, 676, 'Mwansa-Banda'),
      piece(40, 662, 'K-002'),
      piece(100, 662, 'Mutale Zulu'),
      // A stray amount on a line of its own stays its own row.
      piece(352, 652, '1,200.00'),
    ]);
    expect(values(tableFromPages([lines]).sheets[0]!.rows)).toEqual([
      headings,
      ['K-001', 'Chilufya Mwansa-Banda', '', '9,500.00', ''],
      ['K-002', 'Mutale Zulu', '', '', ''],
      ['', '', '', '1,200.00', ''],
    ]);
  });

  it('splits a row drawn as one string padded with spaces', () => {
    const lines = linesOf([
      ...heading(700),
      {
        x: 40,
        y: 686,
        width: 450,
        height: 9,
        text: 'K-001       Chanda Banda              Clerk         9500.00       N-1',
      },
    ]);
    const [row] = values(tableFromPages([lines]).sheets[0]!.rows).slice(1);
    expect(row).toEqual(['K-001', 'Chanda Banda', 'Clerk', '9500.00', 'N-1']);
  });

  it('separates cells and headings that PDF.js joined into one item', () => {
    // Columns at 40, 100, 125 and 160. PDF.js joined "TPIN" and "Bank" in
    // the heading, and three cells in the row, each with a single space.
    const lines = linesOf([
      piece(40, 700, 'Man No'),
      { x: 100, y: 700, width: 45, height: 9, text: 'TPIN Bank' },
      piece(160, 700, 'A/C No'),
      piece(40, 686, 'K-001'),
      {
        x: 100,
        y: 686,
        width: 81,
        height: 9,
        text: '1000000001 Fixture 10000001',
      },
    ]);
    const table = values(tableFromPages([lines]).sheets[0]!.rows);
    expect(table[0]).toEqual(['Man No', 'TPIN', 'Bank', 'A/C No']);
    expect(table[1]).toEqual(['K-001', '1000000001', 'Fixture', '10000001']);
  });

  it('skips repeated headings and page numbers across pages', () => {
    const first = linesOf([
      ...heading(700),
      piece(40, 686, 'K-001'),
      piece(100, 686, 'Chanda Banda'),
      piece(40, 30, 'Page 1 of 2'),
    ]);
    const second = linesOf([
      ...heading(780),
      piece(40, 766, 'K-002'),
      piece(100, 766, 'Mutale Zulu'),
      piece(40, 30, 'Page 2 of 2'),
    ]);
    expect(values(tableFromPages([first, second]).sheets[0]!.rows)).toEqual([
      headings,
      ['K-001', 'Chanda Banda', '', '', ''],
      ['K-002', 'Mutale Zulu', '', '', ''],
    ]);
  });

  it('needs at least two recognised headings', () => {
    expect(() =>
      tableFromPages([
        linesOf([piece(40, 700, 'Quarterly report'), piece(40, 680, 'Text')]),
      ]),
    ).toThrow(ImportFileError);
  });
});

describe('PDF employee tables', () => {
  it('reads a printed two-page table', async () => {
    const rows = Array.from({ length: 45 }, (_, i) => [
      `K-${String(i + 1).padStart(3, '0')}`,
      `Person${i} Fixture`,
      'Clerk',
      `${(5000 + i * 125).toLocaleString('en-US')}.00`,
      `NAPSA-${i}`,
    ]);
    const bytes = await buildPdf({
      title: 'Kafue Fixture Farm: staff list',
      headings,
      columnX,
      rows,
      rowsPerPage: 30,
    });
    const workbook = await readPdfDocument(bytes);
    expect(workbook.kind).toBe('pdf');
    const table = values(workbook.sheets[0]!.rows);
    expect(table[0]).toEqual(headings);
    expect(table.slice(1)).toEqual(rows);
  });

  it('keeps a wrapped job title with its person', async () => {
    const bytes = await buildPdf({
      headings,
      columnX,
      rows: [
        ['K-001', 'Chanda Banda', 'Senior farm', '9,500.00', 'NAPSA-01'],
        [null, null, 'supervisor', null, null],
        ['K-002', 'Mutale Zulu', 'Clerk', '6,250.00', 'NAPSA-02'],
      ],
    });
    expect(
      values((await readPdfDocument(bytes)).sheets[0]!.rows).slice(1),
    ).toEqual([
      [
        'K-001',
        'Chanda Banda',
        'Senior farm supervisor',
        '9,500.00',
        'NAPSA-01',
      ],
      ['K-002', 'Mutale Zulu', 'Clerk', '6,250.00', 'NAPSA-02'],
    ]);
  });

  it('refuses scans, passwords, too many pages and files that are not PDFs', async () => {
    expect(
      await failure(async () =>
        readPdfDocument(
          await buildPdf({ headings, columnX, rows: [], imageOnly: true }),
        ),
      ),
    ).toBe('PDF_NO_TEXT');
    expect(
      await failure(async () =>
        readPdfDocument(
          await buildPdf({
            headings,
            columnX,
            rows: [['K-001']],
            userPassword: 'fixture',
          }),
        ),
      ),
    ).toBe('PDF_ENCRYPTED');
    expect(
      await failure(async () =>
        readPdfDocument(
          await buildPdf({
            headings,
            columnX,
            rows: [],
            pages: importLimits.pdfPages + 1,
          }),
        ),
      ),
    ).toBe('PDF_TOO_MANY_PAGES');
    expect(
      await failure(async () =>
        readPdfDocument(new TextEncoder().encode('Names,Basic\n')),
      ),
    ).toBe('NOT_PDF');
    expect(
      await failure(async () =>
        readPdfDocument(new TextEncoder().encode('%PDF-1.7\nnot really')),
      ),
    ).toBe('PDF_INVALID');
    expect(
      await failure(async () =>
        readPdfDocument(
          await buildPdf({
            headings: ['Quarterly', 'Report'],
            columnX,
            rows: [['a', 'b']],
          }),
        ),
      ),
    ).toBe('PDF_NO_TABLE');
  });
});

describe('Word and PDF files in the import worker', () => {
  it('reads both through the resource-limited worker', async () => {
    const { readUpload } =
      await import('../src/modules/workforce/import/read-upload.js');
    const { buildDocx } = await import('./fixtures/import/build-documents.js');
    const docx = await readUpload(
      buildDocx({
        tables: [[headings, ['K-001', 'Chanda Banda', 'Clerk', '9500', 'N-1']]],
      }),
      'docx',
    );
    expect(docx.kind).toBe('docx');
    // The largest import: 300 employees over 10 pages, read within the
    // worker's PDF memory and time limits (measured in ADR 0022).
    const rows = Array.from(
      { length: importLimits.employeesPerImport },
      (_, i) => [
        `K-${String(i + 1).padStart(3, '0')}`,
        `Person${i} Fixture`,
        'Clerk',
        `${5000 + i}.00`,
        `NAPSA-${i}`,
      ],
    );
    const started = performance.now();
    const pdf = await readUpload(
      await buildPdf({ headings, columnX, rows, rowsPerPage: 30 }),
      'pdf',
    );
    const elapsed = performance.now() - started;
    expect(pdf.sheets[0]!.rows).toHaveLength(
      importLimits.employeesPerImport + 1,
    );
    expect(elapsed).toBeLessThan(importLimits.pdfWorkerTimeoutMs);
    console.info(`300-row PDF read in the worker in ${Math.round(elapsed)} ms`);
  }, 60_000);
});
