import { describe, expect, it } from 'vitest';
import {
  listLabels,
  monthEnd,
  rulesCoverMonth,
  thisMonth,
} from './import-wizard';

describe('import wizard helpers', () => {
  it('takes this month from the Zambian calendar', () => {
    expect(thisMonth(new Date('2026-12-14T10:00:00Z'))).toBe('2026-12');
    // 22:30 UTC on 31 December is already New Year in Lusaka (UTC+2).
    expect(thisMonth(new Date('2026-12-31T22:30:00Z'))).toBe('2027-01');
  });

  it('finds the last day of a month, leap years included', () => {
    expect(monthEnd('2026-12')).toBe('2026-12-31');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthEnd('2027-02')).toBe('2027-02-28');
  });

  it('needs one set of rules to cover the whole month', () => {
    const year2026 = { effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31' };
    expect(rulesCoverMonth('2026-12', [year2026])).toBe(true);
    expect(rulesCoverMonth('2027-01', [year2026])).toBe(false);
    expect(rulesCoverMonth('2025-12', [year2026])).toBe(false);
    expect(
      rulesCoverMonth('2030-06', [
        { effectiveFrom: '2027-01-01', effectiveTo: null },
      ]),
    ).toBe(true);
    // Rules that start or stop partway through leave part of the month bare.
    expect(
      rulesCoverMonth('2027-01', [
        { effectiveFrom: '2027-01-15', effectiveTo: null },
      ]),
    ).toBe(false);
    expect(
      rulesCoverMonth('2026-12', [
        { effectiveFrom: '2026-01-01', effectiveTo: '2026-12-30' },
      ]),
    ).toBe(false);
    expect(rulesCoverMonth('2026-12', [])).toBe(false);
  });

  it('lists labels in plain English', () => {
    expect(listLabels([])).toBe('');
    expect(listLabels(['TPIN'])).toBe('TPIN');
    expect(listLabels(['TPIN', 'NHIMA number'])).toBe('TPIN and NHIMA number');
    expect(listLabels(['TPIN', 'NAPSA number', 'NHIMA number'], 'or')).toBe(
      'TPIN, NAPSA number or NHIMA number',
    );
  });
});
