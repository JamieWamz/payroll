import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { csv } from '../src/modules/payroll/application/documents.js';
import {
  neutraliseFormula,
  xlsx,
} from '../src/modules/payroll/application/spreadsheet.js';

describe('minimal .xlsx writer', () => {
  const files = (buffer: Buffer) => unzipSync(new Uint8Array(buffer));
  const sheetOf = (buffer: Buffer) =>
    strFromU8(files(buffer)['xl/worksheets/sheet1.xml']!);

  it('writes every cell as an inline string, amounts included', () => {
    const sheet = sheetOf(
      xlsx('Schedule', [
        [{ bold: 'Account' }, { bold: 'Amount' }],
        ['0012345678', { amount: '1234.50' }],
        [null, { bold: { amount: '0.00' } }],
      ]),
    );
    expect(sheet).toContain(
      '<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">Account</t></is></c>',
    );
    // Leading zeros survive; amounts are the exact decimal text.
    expect(sheet).toContain(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">0012345678</t></is></c>',
    );
    expect(sheet).toContain(
      '<c r="B2" t="inlineStr" s="2"><is><t xml:space="preserve">1234.50</t></is></c>',
    );
    expect(sheet).toContain(
      '<row r="3"><c r="B3" t="inlineStr" s="3"><is><t xml:space="preserve">0.00</t></is></c></row>',
    );
    // No formula or numeric value element is ever written.
    expect(sheet).not.toContain('<f');
    expect(sheet).not.toContain('<v>');
  });

  it('neutralises text a spreadsheet could read as a formula', () => {
    const sheet = sheetOf(
      xlsx('S', [
        ['=HYPERLINK("x")', '+1', '-1', '@SUM(A1)', ' =x', '\tx', 'A-1'],
      ]),
    );
    for (const value of [
      "'=HYPERLINK(&quot;x&quot;)",
      "'+1",
      "'-1",
      "'@SUM(A1)",
      "' =x",
      "'\tx",
      '>A-1<',
    ])
      expect(sheet).toContain(value);
  });

  it('escapes markup and drops characters XML cannot hold', () => {
    const sheet = sheetOf(xlsx('S', [['<b>&\u0001"</b>￾']]));
    expect(sheet).toContain('&lt;b&gt;&amp;&quot;&lt;/b&gt;');
    expect(sheet).not.toContain('\u0001');
    expect(sheet).not.toContain('￾');
  });

  it('refuses amounts that are not exact two-place decimal strings', () => {
    for (const amount of [
      '1.5',
      '1e3',
      '01.00',
      '--1.00',
      '-01.00',
      '+1.00',
      '1,000.00',
      '',
    ])
      expect(() => xlsx('S', [[{ amount }]]), amount).toThrow();
  });

  it('writes a negative difference as exact right-aligned text (ADR 0023)', () => {
    const sheet = sheetOf(xlsx('S', [[{ amount: '-0.50' }]]));
    expect(sheet).toContain('s="2"');
    expect(sheet).toContain('>-0.50<');
  });

  it('is a complete, deterministic package with no external links', () => {
    const one = xlsx('Pay: [1]', [['a']]);
    const parts = files(one);
    expect(Object.keys(parts).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    for (const content of Object.values(parts))
      expect(strFromU8(content)).not.toContain('TargetMode');
    // Characters Excel forbids in sheet names are replaced.
    expect(strFromU8(parts['xl/workbook.xml']!)).toContain('name="Pay   1 "');
    expect(xlsx('Pay: [1]', [['a']]).equals(one)).toBe(true);
  });
});

describe('formula guard shared with CSV', () => {
  it('matches the CSV writer', () => {
    for (const text of ['=1', ' +1', '-1', '@x', '\tx', '\rx', 'x=1', '1-2'])
      expect(csv([[text]])).toBe(
        `"${neutraliseFormula(text).replaceAll('"', '""')}"\r\n`,
      );
    expect(neutraliseFormula('x=1')).toBe('x=1');
    expect(neutraliseFormula('\rx')).toBe("'\rx");
  });
});
