import { zraPublishedMonthlyPayeReference } from '../../src/modules/payroll/calculation/zra-paye-reference.js';

/**
 * Synthetic, historical TEST rules for integration tests that need a verified
 * configuration to exist (for example, to create a draft payroll run). These
 * are test fixtures only; they are never served as defaults.
 */
export function testStatutoryConfiguration(version: string, year: string) {
  return {
    version,
    effectiveFrom: `${year}-01-01`,
    effectiveTo: `${year}-12-31`,
    parameters: {
      schemaVersion: 'ZAMBIA-MONTHLY-1',
      componentTreatments: {
        BASE_SALARY: { paye: 'taxable', napsa: 'included', nhima: 'included' },
      },
      paye: { bands: zraPublishedMonthlyPayeReference.bands },
      napsa: {
        employeeRatePercent: '5',
        employerRatePercent: '5',
        employeeMonthlyCap: '1708.20',
        employerMonthlyCap: '1708.20',
      },
      nhima: {
        employeeRatePercent: '1',
        employerRatePercent: '1',
        employeeMonthlyCap: null,
        employerMonthlyCap: null,
      },
    },
    sources: [
      {
        authority: 'zra',
        title: 'Test evidence: published bands',
        uri: 'https://www.zra.org.zm/paye-calculator/',
        accessedOn: `${year}-01-01`,
      },
      {
        authority: 'napsa',
        title: 'Test evidence: contribution ceiling',
        uri: 'https://www.napsa.co.zm/revision-in-contribution-ceiling-for-the-year-2025/',
        accessedOn: `${year}-01-01`,
      },
      {
        authority: 'nhima',
        title: 'Test evidence: contributions',
        uri: 'https://www.nhima.co.zm/elementor-1783/',
        accessedOn: `${year}-01-01`,
      },
    ],
  };
}
