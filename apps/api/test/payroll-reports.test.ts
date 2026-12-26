import { describe, expect, it } from 'vitest';

import type { DocumentEntry } from '../src/modules/payroll/application/documents.js';
import {
  employerCost,
  employerCostCsv,
  employerCostPdf,
  paymentSchedule,
} from '../src/modules/payroll/application/reports.js';
import { pdfText } from './helpers/pdf-text.js';

const zmw = (minorUnits: bigint) => ({ minorUnits, currency: 'ZMW', scale: 2 });

/** Just the snapshot fields the reports read; fictional values. */
function entry(
  employeeNumber: string,
  gross: bigint,
  net: bigint,
  contributions: [string, bigint][],
  bank: Partial<Record<'bankName' | 'branchCode' | 'accountNumber', string>> = {
    bankName: 'Fixture Bank',
    branchCode: '001',
    accountNumber: `62${employeeNumber.replace(/\D/g, '').padStart(8, '0')}`,
  },
): DocumentEntry {
  return {
    input: {
      employee: { companyId: 'c', employeeId: `e-${employeeNumber}` },
      period: { periodId: 'p' },
      identity: {
        employeeNumber,
        name: `Fixture ${employeeNumber}`,
        details: { bankName: '', branchCode: '', accountNumber: '', ...bank },
      },
    },
    outcome: {
      grossPay: zmw(gross),
      netPay: zmw(net),
      employerContributions: contributions.map(([code, amount]) => ({
        code,
        amount: zmw(amount),
      })),
    },
  } as unknown as DocumentEntry;
}

describe('employer-cost report', () => {
  it('takes contribution columns from the snapshots, not a fixed list', () => {
    const report = employerCost([
      entry('B-2', 200_000n, 0n, [
        ['NAPSA-EMPLOYER', 10_000n],
        ['NHIMA-EMPLOYER', 2_000n],
      ]),
      entry('A-1', 100_000n, 0n, [
        ['NAPSA-EMPLOYER', 5_000n],
        ['FUTURE-EMPLOYER', 1n],
      ]),
    ]);
    expect(report.codes).toEqual([
      'NAPSA-EMPLOYER',
      'NHIMA-EMPLOYER',
      'FUTURE-EMPLOYER',
    ]);
    // Sorted by employee number; a code an employee lacks is zero.
    expect(report.rows.map((row) => row.employeeNumber)).toEqual([
      'A-1',
      'B-2',
    ]);
    expect(report.rows[0]!.contributions).toEqual([5_000n, 0n, 1n]);
    expect(report.rows[0]!.total).toBe(105_001n);
    expect(report.totals).toEqual({
      gross: 300_000n,
      contributions: [15_000n, 2_000n, 1n],
      total: 317_001n,
    });
  });

  it('writes exact decimal strings with a total row and the note on other costs', () => {
    const rows = employerCostCsv([
      entry('A-1', 100_005n, 0n, [['NAPSA-EMPLOYER', 5_000n]]),
    ]).split('\r\n');
    expect(rows[0]).toBe(
      '"Employee number","Employee name","Gross pay (ZMW)","NAPSA employer (ZMW)","Total employer cost (ZMW)"',
    );
    expect(rows[1]).toBe('"A-1","Fixture A-1","1000.05","50.00","1050.05"');
    expect(rows[2]).toBe('"Total","1 employee","1000.05","50.00","1050.05"');
    expect(rows[4]).toContain('skills development levy');
    expect(rows[4]).toContain('not yet been confirmed with an accountant');
    expect(rows[4]).not.toMatch(/open question|\bS\d+\b/);
  });

  it('handles a run without employer contributions', () => {
    const report = employerCost([entry('A-1', 100n, 100n, [])]);
    expect(report.codes).toEqual([]);
    expect(report.totals.total).toBe(100n);
  });
});

describe('employer-cost PDF', () => {
  it('repeats the column headings on every page of a long run', async () => {
    const entries = Array.from({ length: 120 }, (_, index) =>
      entry(`L-${String(index + 1).padStart(3, '0')}`, 100_000n, 90_000n, [
        ['NAPSA-EMPLOYER', 5_000n],
      ]),
    );
    const text = pdfText(await employerCostPdf(entries, 'JAN-2026'));
    const headings = text.split('Gross pay (ZMW)').length - 1;
    // 120 rows need more than one landscape A4 page; each page has headings.
    expect(headings).toBeGreaterThan(1);
    expect(text).toContain('L-120');
  });
});

describe('payment schedule', () => {
  it('splits employees missing any of bank, branch or account, and reconciles', () => {
    const schedule = paymentSchedule([
      entry('A-1', 0n, 1_000n, []),
      entry('B-2', 0n, 2_000n, [], { bankName: 'Fixture Bank' }),
      entry('C-3', 0n, 4_000n, [], {
        bankName: 'Fixture Bank',
        branchCode: ' ',
        accountNumber: '6200000003',
      }),
    ]);
    expect(schedule.payable.map((row) => row.employeeNumber)).toEqual(['A-1']);
    expect(schedule.missing.map((row) => row.employeeNumber)).toEqual([
      'B-2',
      'C-3',
    ]);
    // Partial details are shown as they are, never completed.
    expect(schedule.missing[1]).toMatchObject({
      bank: 'Fixture Bank',
      branch: '',
      account: '6200000003',
    });
    expect(schedule.payableTotal + schedule.missingTotal).toBe(schedule.total);
    expect(schedule.total).toBe(7_000n);
    // The reference is deterministic and identical for equal inputs.
    expect(schedule.payable[0]!.reference).toMatch(/^ZP[0-9A-F]{18}$/);
    expect(
      paymentSchedule([entry('A-1', 0n, 1n, [])]).payable[0]!.reference,
    ).toBe(schedule.payable[0]!.reference);
  });
});
