import { DataTable } from './components';
import { currency } from './payroll-types';

export interface Contribution {
  employeeRatePercent: string;
  employerRatePercent: string;
  employeeMonthlyCap: string | null;
  employerMonthlyCap: string | null;
}
export interface MonthlyRates {
  paye: { bands: { upTo: string | null; ratePercent: string }[] };
  napsa: Contribution;
  nhima: Contribution;
}
interface MonthlyRules extends MonthlyRates {
  componentTreatments: Record<
    string,
    { paye: string; napsa: string; nhima: string }
  >;
}

type Shape = Record<string, (value: unknown) => boolean>;
const text = (value: unknown) => typeof value === 'string';
const textOrNull = (value: unknown) => value === null || text(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** Exactly these keys, each of the right kind: nothing extra is hidden. */
const matches = (value: unknown, shape: Shape) =>
  isRecord(value) &&
  Object.keys(value).length === Object.keys(shape).length &&
  Object.entries(shape).every(
    ([key, check]) => key in value && check(value[key]),
  );
const isContribution = (value: unknown) =>
  matches(value, {
    employeeRatePercent: text,
    employerRatePercent: text,
    employeeMonthlyCap: textOrNull,
    employerMonthlyCap: textOrNull,
  });

function isMonthlyRules(
  value: Record<string, unknown>,
): value is Record<string, unknown> & MonthlyRules {
  return matches(value, {
    schemaVersion: (v) => v === 'ZAMBIA-MONTHLY-1',
    paye: (v) =>
      matches(v, {
        bands: (bands) =>
          Array.isArray(bands) &&
          bands.every((band) =>
            matches(band, { upTo: textOrNull, ratePercent: text }),
          ),
      }),
    napsa: isContribution,
    nhima: isContribution,
    componentTreatments: (v) =>
      isRecord(v) &&
      Object.values(v).every((treatment) =>
        matches(treatment, { paye: text, napsa: text, nhima: text }),
      ),
  });
}

const kwacha = (amount: string) =>
  currency({ amount, currency: 'ZMW', scale: 2 });
const capitalised = (word: string) =>
  word.charAt(0).toUpperCase() + word.slice(1);
const contribution = (rate: string, cap: string | null) =>
  cap === null
    ? `${rate}%, no monthly limit`
    : `${rate}%, at most ${kwacha(cap)} a month`;

function bandRange(bands: MonthlyRules['paye']['bands'], index: number) {
  const from = bands[index - 1]?.upTo;
  const to = bands[index]!.upTo;
  if (!from) return to === null ? 'All taxable pay' : `Up to ${kwacha(to)}`;
  return to === null
    ? `Above ${kwacha(from)}`
    : `Above ${kwacha(from)}, up to ${kwacha(to)}`;
}

const listed = new Intl.ListFormat('en-GB');

/** One line per authority, from the published reference the API serves. */
export function RatesByAuthority({
  caption,
  rates: { paye, napsa, nhima },
}: {
  caption: string;
  rates: MonthlyRates;
}) {
  const limits = paye.bands.flatMap((band) =>
    band.upTo === null ? [] : [kwacha(band.upTo)],
  );
  return (
    <DataTable
      caption={caption}
      columns={['Authority', 'Employee pays', 'Employer pays', 'Worked out on']}
      rows={[
        [
          'ZRA (PAYE)',
          listed.format(paye.bands.map((band) => `${band.ratePercent}%`)),
          'Nothing',
          `Taxable pay, in bands ending at ${listed.format(limits)} a month`,
        ],
        [
          'NAPSA',
          contribution(napsa.employeeRatePercent, napsa.employeeMonthlyCap),
          contribution(napsa.employerRatePercent, napsa.employerMonthlyCap),
          'Gross earnings',
        ],
        [
          'NHIMA',
          contribution(nhima.employeeRatePercent, nhima.employeeMonthlyCap),
          contribution(nhima.employerRatePercent, nhima.employerMonthlyCap),
          'Basic salary',
        ],
      ]}
    />
  );
}

/**
 * The stored rules as a reviewer checks them against the official sources.
 * Rules this page doesn't fully recognise are shown exactly as stored, so
 * nobody attests to something that was left out.
 */
export function RuleSummary({
  parameters,
}: {
  parameters: Record<string, unknown>;
}) {
  if (!isMonthlyRules(parameters))
    return (
      <div className="rule-parameters">
        <h3>Rates and treatments as stored</h3>
        <p className="muted">
          These rules use a format this page can’t lay out, so they are shown
          exactly as they were saved.
        </p>
        <pre>{JSON.stringify(parameters, null, 2)}</pre>
      </div>
    );
  const { paye, napsa, nhima, componentTreatments } = parameters;
  return (
    <div className="rule-parameters">
      <h3>PAYE</h3>
      <p className="muted">
        Bands for one month. Tax is worked out over the tax year so far.
      </p>
      <DataTable
        caption="PAYE bands for one month"
        columns={['Taxable pay in the month', 'Rate']}
        rows={paye.bands.map((band, index) => [
          bandRange(paye.bands, index),
          `${band.ratePercent}%`,
        ])}
      />
      <h3>NAPSA and NHIMA</h3>
      <DataTable
        caption="NAPSA and NHIMA rates"
        columns={['Authority', 'Employee pays', 'Employer pays']}
        rows={(
          [
            ['NAPSA', napsa],
            ['NHIMA', nhima],
          ] as const
        ).map(([name, rates]) => [
          name,
          contribution(rates.employeeRatePercent, rates.employeeMonthlyCap),
          contribution(rates.employerRatePercent, rates.employerMonthlyCap),
        ])}
      />
      <h3>Earnings treatment</h3>
      <DataTable
        caption="Treatment of each earning"
        columns={['Earning', 'PAYE', 'NAPSA', 'NHIMA']}
        rows={Object.entries(componentTreatments).map(([code, treatment]) => [
          code === 'BASE_SALARY' ? 'Basic salary (BASE_SALARY)' : code,
          capitalised(treatment.paye),
          capitalised(treatment.napsa),
          capitalised(treatment.nhima),
        ])}
      />
    </div>
  );
}
