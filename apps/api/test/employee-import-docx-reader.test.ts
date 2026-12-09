import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { readDocxDocument } from '../src/modules/workforce/import/docx-reader.js';
import {
  ImportFileError,
  importLimits,
} from '../src/modules/workforce/import/limits.js';
import { readXlsxWorkbook } from '../src/modules/workforce/import/xlsx-reader.js';
import {
  buildDocx,
  documentXml,
  type DocxCell,
} from './fixtures/import/build-documents.js';

const code = (read: () => unknown) => {
  try {
    read();
    return 'read';
  } catch (error) {
    return error instanceof ImportFileError ? error.code : 'other';
  }
};

const values = (rows: ({ v: string } | null | undefined)[][]) =>
  rows.map((row) => Array.from(row, (cell) => cell?.v ?? ''));

const staff: DocxCell[][] = [
  ['Man No.', 'Names', 'Designation', 'Basic Pay'],
  ['K-001', 'Chanda Banda', 'Farm\nsupervisor', '9,500.00'],
  ['K-002', 'Mutale Zulu', 'Clerk', '6,250.00'],
];

describe('Word (.docx) employee tables', () => {
  it('reads a table as a sheet, joining paragraphs in a cell', () => {
    const workbook = readDocxDocument(buildDocx({ tables: [staff] }));
    expect(workbook.kind).toBe('docx');
    expect(workbook.sheets).toHaveLength(1);
    const [sheet] = workbook.sheets;
    expect(sheet!.name).toBe('Table 1');
    expect(values(sheet!.rows)).toEqual([
      ['Man No.', 'Names', 'Designation', 'Basic Pay'],
      ['K-001', 'Chanda Banda', 'Farm supervisor', '9,500.00'],
      ['K-002', 'Mutale Zulu', 'Clerk', '6,250.00'],
    ]);
    // Amounts stay text exactly as written: cleaning decides, never the reader.
    expect(sheet!.rows[1]![3]).toEqual({ v: '9,500.00' });
  });

  it('keeps each table separate and leaves out empty ones', () => {
    const workbook = readDocxDocument(
      buildDocx({
        tables: [[['Company', 'Kafue Fixture Farm']], [['', '']], staff],
      }),
    );
    expect(workbook.sheets.map((sheet) => sheet.name)).toEqual([
      'Table 1',
      'Table 3',
    ]);
  });

  it('turns merged headings into merge ranges', () => {
    const workbook = readDocxDocument(
      buildDocx({
        tables: [
          [
            [
              { text: 'Employee', vMerge: 'restart' },
              { text: 'Pay (ZMW)', span: 2 },
            ],
            [{ vMerge: 'continue' }, 'Basic', 'Housing'],
            ['K-001', '9500', '1500'],
          ],
        ],
      }),
    );
    const [sheet] = workbook.sheets;
    expect(values(sheet!.rows)).toEqual([
      ['Employee', 'Pay (ZMW)', ''],
      ['', 'Basic', 'Housing'],
      ['K-001', '9500', '1500'],
    ]);
    expect(sheet!.merges).toEqual(
      expect.arrayContaining([
        { r1: 0, c1: 1, r2: 0, c2: 2 },
        { r1: 0, c1: 0, r2: 1, c2: 0 },
      ]),
    );
  });

  it('skips deleted text and field codes, and keeps field results', () => {
    const workbook = readDocxDocument(
      buildDocx({
        tables: [
          [
            ['Names', 'Basic Pay'],
            [
              {
                runs: '<w:r><w:t>Chanda </w:t></w:r><w:del w:id="1"><w:r><w:delText>Mwila </w:delText></w:r></w:del><w:r><w:t>Banda</w:t></w:r>',
              },
              {
                runs: '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> =SUM(ABOVE) </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>9500</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>',
              },
            ],
          ],
        ],
      }),
    );
    expect(values(workbook.sheets[0]!.rows)[1]).toEqual([
      'Chanda Banda',
      '9500',
    ]);
  });

  it('skips hidden text and empty content-control placeholders', () => {
    const workbook = readDocxDocument(
      buildDocx({
        tables: [
          [
            ['Names', 'Designation'],
            [
              {
                runs: '<w:r><w:t>Chanda </w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>(do not print) </w:t></w:r><w:r><w:t>Banda</w:t></w:r>',
              },
              {
                runs: '<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>Click or tap here to enter text.</w:t></w:r></w:sdtContent></w:sdt>',
              },
            ],
            [
              'Mutale Zulu',
              {
                runs: '<w:sdt><w:sdtPr/><w:sdtContent><w:r><w:t>Clerk</w:t></w:r></w:sdtContent></w:sdt>',
              },
            ],
          ],
        ],
      }),
    );
    expect(values(workbook.sheets[0]!.rows).slice(1)).toEqual([
      ['Chanda Banda', ''],
      ['Mutale Zulu', 'Clerk'],
    ]);
  });

  it('keeps text of a nested table as text of its cell', () => {
    const workbook = readDocxDocument(
      buildDocx({
        tables: [
          [
            ['Names', 'Bank'],
            [
              'Chanda Banda',
              {
                text: 'Fixture Bank',
                nested: [['Branch', '001'], ['Senior'], ['Clerk']],
              },
            ],
          ],
        ],
      }),
    );
    expect(workbook.sheets).toHaveLength(1);
    expect(values(workbook.sheets[0]!.rows)[1]).toEqual([
      'Chanda Banda',
      'Fixture Bank Branch 001 Senior Clerk',
    ]);
  });

  it('stops at the row and table limits', () => {
    const rows: DocxCell[][] = [['Names']];
    for (let i = 0; i < importLimits.storedRowsPerSheet + 5; i++)
      rows.push([`Person ${i}`]);
    const [sheet] = readDocxDocument(buildDocx({ tables: [rows] })).sheets;
    expect(sheet!.rows).toHaveLength(importLimits.storedRowsPerSheet);
    expect(sheet!.truncatedRows).toBe(true);
    const many = Array.from({ length: importLimits.docxTables + 1 }, () => [
      ['Names'],
      ['A'],
    ]);
    expect(code(() => readDocxDocument(buildDocx({ tables: many })))).toBe(
      'TOO_MANY_TABLES',
    );
    expect(
      readDocxDocument(
        buildDocx({ tables: many.slice(0, importLimits.docxTables) }),
      ).sheets,
    ).toHaveLength(importLimits.docxTables);
  });

  it('refuses macros, legacy files, DOCTYPEs, workbooks and documents without tables', () => {
    expect(
      code(() =>
        readDocxDocument(buildDocx({ tables: [staff], macroEnabled: true })),
      ),
    ).toBe('DOCX_MACRO_ENABLED');
    expect(
      code(() =>
        readDocxDocument(
          new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        ),
      ),
    ).toBe('DOCX_LEGACY_OR_ENCRYPTED');
    expect(
      code(() =>
        readDocxDocument(
          buildDocx({
            tables: [],
            documentXml: documentXml({ tables: [staff] }).replace(
              '<w:document',
              '<!DOCTYPE w [<!ENTITY x "x">]><w:document',
            ),
          }),
        ),
      ),
    ).toBe('XML_DOCTYPE');
    expect(
      code(() => readDocxDocument(buildDocx({ tables: [], before: '<w:p/>' }))),
    ).toBe('NO_TABLES');
    expect(code(() => readDocxDocument(strToU8('Names,Basic\n')))).toBe(
      'NOT_DOCX',
    );
    // An Excel workbook is not a Word document, and the reverse.
    const workbookLike = zipSync({
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      ),
    });
    expect(code(() => readDocxDocument(workbookLike))).toBe('NOT_DOCX');
    expect(code(() => readXlsxWorkbook(buildDocx({ tables: [staff] })))).toBe(
      'NOT_XLSX',
    );
  });

  it('refuses a document that inflates far beyond its size', () => {
    const bomb = zipSync(
      {
        '[Content_Types].xml': strToU8(
          '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        ),
        'word/document.xml': strToU8(
          documentXml({ tables: [staff] }).replace(
            '<w:sectPr/>',
            `<w:p>${' '.repeat(30 * 1024 * 1024)}</w:p><w:sectPr/>`,
          ),
        ),
      },
      { level: 9 },
    );
    expect(['ZIP_RATIO', 'ZIP_TOO_LARGE']).toContain(
      code(() => readDocxDocument(bomb)),
    );
  });
});
