import { buildXlsx } from '../fixtures/import/build-workbooks.js';

export const xlsx =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * A clean fictional import workbook of `count` employees, each with a basic
 * salary, statutory numbers and bank details. `marker` keeps names unique.
 */
export function employeeWorkbook(marker: string, count: number) {
  const rows: (string | number)[][] = [
    [
      'Man No.',
      'Names',
      'NRC No',
      'Designation',
      'Date Engaged',
      'Basic Pay',
      'TPIN',
      'Bank',
      'Account Name',
      'A/C No',
      'NAPSA No',
      'NHIMA No',
    ],
  ];
  for (let i = 0; i < count; i++)
    rows.push([
      `B-${String(i + 1).padStart(4, '0')}`,
      `Given${i} Batch${marker}`,
      `${String(600000 + i).slice(-6)}/${String(10 + (i % 80)).padStart(2, '0')}/1`,
      'Clerk',
      '1 Mar 2020',
      String(3500 + (i % 40) * 375),
      `4${String(i).padStart(9, '0')}`,
      'Fixture Bank',
      `Given${i} Batch${marker}`,
      String(8000000000 + i),
      `BATCH-NAPSA-${i}`,
      `BATCH-NHIMA-${i}`,
    ]);
  return buildXlsx({ sheets: [{ name: 'Staff', rows }] });
}
