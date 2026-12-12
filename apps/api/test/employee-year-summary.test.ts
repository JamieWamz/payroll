import { describe, expect, it } from 'vitest';

import { payYearPdf } from '../src/modules/payroll/application/employee-year-summary.js';
import type { PreparedInput } from '../src/modules/payroll/application/preparation.js';
import type { PayrollCalculationOutcome } from '../src/modules/payroll/calculation/types.js';
import { pdfjs } from '../src/modules/workforce/import/pdf-reader.js';

const m = (minorUnits: bigint) => ({ currency: 'ZMW', minorUnits, scale: 2 });

// Fictional snapshot pieces; only the fields the summary reads.
const entry = (startsOn: string, paye: bigint) => ({
  input: {
    period: {
      periodId: startsOn,
      startsOn,
      endsOn: startsOn,
      paymentDate: startsOn,
    },
    identity: {
      employeeNumber: 'TEL-007',
      name: 'Natasha Fixture',
      positionTitle: 'Bursar',
      companyName: 'Telos Fixture School',
      details: { tpin: '1000000001', napsaNumber: '', nhimaNumber: '' },
      employerDetails: { address: 'Plot 1, Fixture Road' },
    },
  } as unknown as PreparedInput,
  outcome: {
    grossPay: m(1_150_000n),
    taxableIncome: m(1_150_000n),
    paye: m(paye),
    napsa: m(57_500n),
    nhima: m(10_000n),
    otherDeductions: m(20_000n),
    netPay: m(1_150_000n - paye - 57_500n - 10_000n - 20_000n),
    employerContributions: [{ code: 'NAPSA-EMPLOYER', amount: m(57_511n) }],
  } as unknown as PayrollCalculationOutcome,
});

async function text(pdf: Buffer) {
  const lib = await pdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(pdf),
    useWasm: false,
    verbosity: lib.VerbosityLevel.ERRORS,
  });
  const document = await task.promise;
  const parts: string[] = [];
  for (let page = 1; page <= document.numPages; page += 1) {
    const content = await (await document.getPage(page)).getTextContent();
    for (const item of content.items) if ('str' in item) parts.push(item.str);
  }
  await task.destroy();
  return parts.join(' ');
}

describe('pay summary PDF for one tax year', () => {
  it('lists that year’s payslips in order with exact totals', async () => {
    const pdf = await payYearPdf('2026', [
      entry('2026-02-01', 250_000n),
      entry('2025-12-01', 250_000n),
      entry('2026-01-01', -12_000n),
    ]);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const words = await text(pdf);
    expect(words).toContain('Tax year 2026');
    expect(words).toContain('Natasha Fixture');
    expect(words.indexOf('January 2026')).toBeLessThan(
      words.indexOf('February 2026'),
    );
    expect(words).not.toContain('December 2025');
    // 2,500.00 + (−120.00) PAYE; net 8,125.00 + 10,745.00.
    expect(words).toContain('2380.00');
    expect(words).toContain('18870.00');
    expect(words).toContain('2 finalized payslips');
    expect(words).toContain('not an official ZRA');
    // Employer contributions never appear on the employee's copy.
    expect(words).not.toContain('575.11');
  });

  it('refuses a year with no payslips', async () => {
    await expect(
      payYearPdf('2024', [entry('2026-01-01', 250_000n)]),
    ).rejects.toThrow('No payslips');
  });
});
