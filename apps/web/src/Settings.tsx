import { Fragment, useState } from 'react';
import { request } from './api';
import { PayrollLayoutSetting } from './PayrollLayout';
import { ProrationSetting } from './ProrationSetting';
import { ActionButton, DataTable, EntryForm, Loading } from './components';
import { date } from './payroll-types';
import {
  RatesByAuthority,
  RuleSummary,
  type MonthlyRates,
} from './RuleSummary';
import { useRemote } from './useRemote';
import type { CompanyProps, Configuration } from './Workspace';
import { Button } from './ui/Button';
import { StatusBadge } from './ui/Feedback';
import { PageActions, Section } from './ui/Layout';

const ruleTone: Readonly<Record<string, 'success' | 'info' | 'neutral'>> = {
  verified: 'success',
  draft: 'info',
};

export function Settings({ base, csrf, permissions }: CompanyProps) {
  const can = (permission: string) =>
    !permissions || permissions.includes(permission);
  const [revision, setRevision] = useState(0);
  const company = useRemote<{ name: string; code: string; version: number }>(
    base,
    revision,
  );
  const settings = useRemote<{
    details: Record<string, string>;
    version: number;
  }>(`${base}/payroll-settings`, revision);
  return (
    <div className="settings-stack">
      <p className="page-lede">
        Business identity and statutory registrations appear on payroll
        documents. Save these before calculating payroll.
      </p>
      {company.data ? (
        <EntryForm
          key={`company:${revision}`}
          variant="plain"
          submitVariant="secondary"
          description={`Workspace code: ${company.data.code}`}
          title="Business details"
          submit="Save business name"
          fields={[
            {
              name: 'name',
              label: 'Registered business name',
              defaultValue: company.data.name,
            },
          ]}
          action={async (values) => {
            await request(base, {
              csrf,
              method: 'PATCH',
              body: { ...values, expectedVersion: company.data!.version },
            });
            setRevision((v) => v + 1);
            return 'Business name saved.';
          }}
        />
      ) : (
        <Loading error={company.error} />
      )}
      {settings.data ? (
        <EntryForm
          key={`settings:${revision}`}
          variant="plain"
          columns
          description="Printed on payslips and statutory schedules."
          title="Statutory registrations and contact"
          submit="Save payroll settings"
          fields={[
            ['tpin', 'Employer TPIN'],
            ['napsaNumber', 'NAPSA employer number'],
            ['nhimaNumber', 'NHIMA employer number'],
            ['address', 'Business address'],
            ['contactEmail', 'Payroll contact email'],
          ].map(([name, label]) => ({
            name: name!,
            label: label!,
            optional: true,
            defaultValue: settings.data!.details[name!] ?? '',
            ...(name === 'contactEmail' ? { type: 'email' } : {}),
          }))}
          action={async (values) => {
            const details = Object.fromEntries(
              [
                'tpin',
                'napsaNumber',
                'nhimaNumber',
                'address',
                'contactEmail',
              ].map((k) => [k, values[k] ?? '']),
            );
            await request(`${base}/payroll-settings`, {
              csrf,
              method: 'PUT',
              body: { details, expectedVersion: settings.data!.version },
            });
            setRevision((v) => v + 1);
            return 'Payroll settings saved.';
          }}
        />
      ) : (
        <Loading error={settings.error} />
      )}
      <ProrationSetting
        base={base}
        csrf={csrf}
        canView={can('company.view')}
        canEdit={can('compensation.edit')}
      />
      {can('reports.view') && (
        <PayrollLayoutSetting
          base={base}
          csrf={csrf}
          canEdit={can('company.edit')}
        />
      )}
    </div>
  );
}
interface Rule extends Configuration {
  rowVersion: number;
  parameters: Record<string, unknown>;
  sources: {
    authority: string;
    title: string;
    uri: string;
    accessedOn: string;
  }[];
  verification: {
    verifiedAt: string;
    /** Only when one version is opened; the name needs team access. */
    verifiedByYou?: boolean;
    verifiedByName?: string | null;
  } | null;
}
interface MonthlyReference {
  version: string;
  effectiveFrom: string;
  effectiveTo: string;
  reviewedOn: string;
  parameters: MonthlyRates;
  sources: Rule['sources'];
}
export function StatutoryRules({ base, csrf }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  // A blank form, the 2026 starting rates, or a copy of a version (ADR 0039).
  const [creating, setCreating] = useState<'manual' | '2026' | Rule | null>(
    null,
  );
  const reference = useRemote<MonthlyReference>(
    `${base}/statutory-configurations/references/zambia-2026`,
  );
  const [selected, setSelected] = useState('');
  const { data, error } = useRemote<{ items: Rule[] }>(
    `${base}/statutory-configurations?limit=100`,
    revision,
  );
  return (
    <>
      <PageActions>
        <Button
          variant={creating ? 'secondary' : 'primary'}
          onClick={() => setCreating(creating ? null : 'manual')}
        >
          {creating ? 'Close rule form' : 'Add statutory rules'}
        </Button>
      </PageActions>
      <p className="page-lede">
        Versioned PAYE, NAPSA and NHIMA rules, with source evidence and recorded
        reviewer verification.
      </p>
      {reference.data && (
        <Section
          title="Monthly statutory rates"
          description="January–December 2026"
          className="statutory-reference"
          actions={
            <Button variant="secondary" onClick={() => setCreating('2026')}>
              Use 2026 rates
            </Button>
          }
        >
          <RatesByAuthority
            caption="2026 rates by authority"
            rates={reference.data.parameters}
          />
          <p className="muted">
            Checked on {date(reference.data.reviewedOn)} against:{' '}
            {reference.data.sources.map((source, index) => (
              <Fragment key={source.uri}>
                {index > 0 && '; '}
                <a href={source.uri} target="_blank" rel="noreferrer">
                  {source.title}
                </a>
              </Fragment>
            ))}
            .
          </p>
          <p className="muted">
            Creates a reviewable draft for your company. Existing payroll and
            verified versions retain their original rules.
          </p>
        </Section>
      )}
      {reference.error && <Loading error={reference.error} />}
      <p className="notice">
        Use authoritative rules applicable to the payroll dates. No current-year
        rates are activated automatically. Verification records your review; it
        is not regulatory certification.
      </p>
      {creating && (
        <CreateRules
          key={typeof creating === 'string' ? creating : creating.id}
          base={base}
          csrf={csrf}
          preset={
            creating === '2026' ? (reference.data ?? undefined) : undefined
          }
          from={typeof creating === 'string' ? undefined : creating}
          done={() => {
            setCreating(null);
            setRevision((v) => v + 1);
          }}
        />
      )}
      <Section title="Statutory configuration register" variant="plain">
        {data ? (
          <DataTable
            caption="Statutory rule versions"
            columns={[
              'Version',
              'Effective from',
              'Effective to',
              'Status',
              '',
            ]}
            rows={data.items.map((r) => [
              r.version,
              date(r.effectiveFrom),
              r.effectiveTo ? date(r.effectiveTo) : 'Open-ended',
              <StatusBadge tone={ruleTone[r.status] ?? 'neutral'}>
                {r.status.charAt(0).toUpperCase() + r.status.slice(1)}
              </StatusBadge>,
              <button
                className="text-button"
                onClick={() => setSelected(selected === r.id ? '' : r.id)}
              >
                Review evidence
              </button>,
            ])}
            empty="Add sourced rules, review their parameters and verify a version before preparing payroll."
          />
        ) : (
          <Loading error={error} />
        )}
      </Section>
      {selected && (
        <RuleDetail
          key={`${selected}:${revision}`}
          base={base}
          csrf={csrf}
          id={selected}
          changed={() => setRevision((v) => v + 1)}
          copy={(rule) => setCreating(rule)}
        />
      )}
    </>
  );
}
interface Treatment {
  code: string;
  paye: string;
  napsa: string;
  nhima: string;
}
/** A treatment nobody has chosen yet (ADR 0038). */
const unchosen = { paye: '', napsa: '', nhima: '' };
interface PayItemInUse {
  kind: 'allowance' | 'deduction';
  code: string;
  name: string;
  people: number;
}
interface RuleParameters extends MonthlyRates {
  componentTreatments?: Record<string, Omit<Treatment, 'code'>>;
}

/** PAYE taxable or exempt; NAPSA or NHIMA included or excluded. */
function TreatmentSelect({
  kind,
  value,
  onChange,
}: {
  kind: 'paye' | 'napsa' | 'nhima';
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <select required value={value} onChange={(e) => onChange(e.target.value)}>
      {!value && <option value="">Choose…</option>}
      {(kind === 'paye' ? ['taxable', 'exempt'] : ['included', 'excluded']).map(
        (v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ),
      )}
    </select>
  );
}

function CreateRules({
  base,
  csrf,
  done,
  preset: reference,
  from,
}: CompanyProps & {
  done: () => void;
  preset?: MonthlyReference | undefined;
  /** An existing version to start from (ADR 0039). */
  from?: Rule | undefined;
}) {
  const copied = from?.parameters as RuleParameters | undefined;
  // The start date is left for the reviewer: it says from when this applies.
  const preset: MonthlyReference | undefined =
    from && copied
      ? {
          version: `${from.version}-2`,
          effectiveFrom: '',
          effectiveTo: from.effectiveTo ?? '',
          reviewedOn: from.sources[0]?.accessedOn ?? '',
          parameters: {
            paye: copied.paye,
            napsa: copied.napsa,
            nhima: copied.nhima,
          },
          sources: from.sources,
        }
      : reference;
  const [bands, setBands] = useState(
    preset
      ? preset.parameters.paye.bands.map((b) => ({ ...b, upTo: b.upTo ?? '' }))
      : [
          { upTo: '', ratePercent: '' },
          { upTo: '', ratePercent: '' },
          { upTo: '', ratePercent: '' },
          { upTo: '', ratePercent: '' },
        ],
  );
  const [treatments, setTreatments] = useState<Treatment[]>(
    copied?.componentTreatments
      ? Object.entries(copied.componentTreatments).map(([code, t]) => ({
          code,
          ...t,
        }))
      : [
          {
            code: 'BASE_SALARY',
            paye: 'taxable',
            napsa: 'included',
            nhima: 'included',
          },
        ],
  );
  // ADR 0038: allowances people get must each have a treatment chosen by
  // the reviewer. Nothing is chosen for them.
  const payItems = useRemote<{ items: PayItemInUse[] }>(`${base}/pay-items`);
  const [payChoices, setPayChoices] = useState<
    Record<string, Omit<Treatment, 'code'>>
  >({});
  const unlisted = (payItems.data?.items ?? []).filter(
    (item) =>
      item.kind === 'allowance' &&
      !treatments.some((t) => t.code === item.code),
  );
  const payItemName = (code: string) => {
    const item = payItems.data?.items.find(
      (i) => i.kind === 'allowance' && i.code === code,
    );
    return item
      ? `${item.name} · ${item.people} ${item.people === 1 ? 'person' : 'people'}`
      : undefined;
  };
  const defaults: Record<string, string> = preset
    ? {
        version: preset.version,
        effectiveFrom: preset.effectiveFrom,
        effectiveTo: preset.effectiveTo,
        accessedOn: preset.reviewedOn,
        ...Object.fromEntries(
          (['napsa', 'nhima'] as const).flatMap((a) => [
            [`${a}EmployeeRate`, preset.parameters[a].employeeRatePercent],
            [`${a}EmployerRate`, preset.parameters[a].employerRatePercent],
            [`${a}EmployeeCap`, preset.parameters[a].employeeMonthlyCap ?? ''],
            [`${a}EmployerCap`, preset.parameters[a].employerMonthlyCap ?? ''],
          ]),
        ),
        ...Object.fromEntries(
          preset.sources.flatMap((s) => [
            [`${s.authority}SourceTitle`, s.title],
            [`${s.authority}SourceUri`, s.uri],
          ]),
        ),
      }
    : {};
  const fields = [
    {
      name: 'version',
      label: 'Version name',
      hint: 'For example ZM-2026-REVIEW-1.',
    },
    { name: 'effectiveFrom', label: 'Effective from', type: 'date' },
    {
      name: 'effectiveTo',
      label: 'Effective to (optional)',
      type: 'date',
      optional: true,
    },
    ...['napsa', 'nhima'].flatMap((a) => [
      {
        name: `${a}EmployeeRate`,
        label: `${a.toUpperCase()} employee rate (%)`,
      },
      {
        name: `${a}EmployerRate`,
        label: `${a.toUpperCase()} employer rate (%)`,
      },
      {
        name: `${a}EmployeeCap`,
        label: `${a.toUpperCase()} employee monthly cap (ZMW)`,
        optional: true,
        hint: 'Leave blank only if the reviewed rule is uncapped.',
      },
      {
        name: `${a}EmployerCap`,
        label: `${a.toUpperCase()} employer monthly cap (ZMW)`,
        optional: true,
      },
    ]),
    { name: 'accessedOn', label: 'Evidence accessed on', type: 'date' },
    ...['zra', 'napsa', 'nhima'].flatMap((a) => [
      { name: `${a}SourceTitle`, label: `${a.toUpperCase()} source title` },
      {
        name: `${a}SourceUri`,
        label: `${a.toUpperCase()} evidence URL`,
        type: 'url',
      },
    ]),
  ];
  return (
    <EntryForm
      title="Create a sourced rule version"
      submit="Save draft rules"
      fields={fields.map((f) => ({
        ...f,
        defaultValue: defaults[f.name] ?? '',
      }))}
      action={async (values) => {
        const parameters = {
          schemaVersion: 'ZAMBIA-MONTHLY-1',
          paye: {
            bands: bands.map((b, i) => ({
              upTo: i === bands.length - 1 ? null : b.upTo,
              ratePercent: b.ratePercent,
            })),
          },
          ...Object.fromEntries(
            ['napsa', 'nhima'].map((a) => [
              a,
              {
                employeeRatePercent: values[`${a}EmployeeRate`],
                employerRatePercent: values[`${a}EmployerRate`],
                employeeMonthlyCap: values[`${a}EmployeeCap`] ?? null,
                employerMonthlyCap: values[`${a}EmployerCap`] ?? null,
              },
            ]),
          ),
          componentTreatments: Object.fromEntries([
            ...treatments.map(({ code, ...t }) => [code, t]),
            ...unlisted.map((item) => [
              item.code,
              payChoices[item.code] ?? unchosen,
            ]),
          ]),
        };
        if (new Set(treatments.map((t) => t.code)).size !== treatments.length)
          throw new Error('Component codes must be unique.');
        const chosen = Object.values(
          parameters.componentTreatments as Record<
            string,
            Omit<Treatment, 'code'>
          >,
        );
        if (chosen.some((t) => !t.paye || !t.napsa || !t.nhima))
          throw new Error(
            'Choose the PAYE, NAPSA and NHIMA treatment for every earning, allowances included.',
          );
        await request(`${base}/statutory-configurations`, {
          csrf,
          body: {
            version: values.version,
            effectiveFrom: values.effectiveFrom,
            ...(values.effectiveTo ? { effectiveTo: values.effectiveTo } : {}),
            parameters,
            sources: ['zra', 'napsa', 'nhima'].map((a) => ({
              authority: a,
              title: values[`${a}SourceTitle`],
              uri: values[`${a}SourceUri`],
              accessedOn: values.accessedOn,
            })),
          },
        });
        done();
        return 'Draft rules saved.';
      }}
    >
      <div className="full-width">
        <h3>Monthly PAYE bands</h3>
        <p className="muted">
          Enter cumulative upper bounds in ascending order. The last band has no
          upper limit.
        </p>
        {bands.map((b, i) => (
          <div className="mapping-row" key={i}>
            <label>
              Band {i + 1} upper bound (ZMW)
              <input
                required={i !== bands.length - 1}
                disabled={i === bands.length - 1}
                value={i === bands.length - 1 ? 'Unlimited' : b.upTo}
                onChange={(e) =>
                  setBands((items) =>
                    items.map((x, j) =>
                      j === i ? { ...x, upTo: e.target.value } : x,
                    ),
                  )
                }
              />
            </label>
            <label>
              Band {i + 1} rate (%)
              <input
                required
                value={b.ratePercent}
                onChange={(e) =>
                  setBands((items) =>
                    items.map((x, j) =>
                      j === i ? { ...x, ratePercent: e.target.value } : x,
                    ),
                  )
                }
              />
            </label>
            <button
              type="button"
              className="secondary"
              disabled={bands.length === 1}
              onClick={() =>
                setBands((items) => items.filter((_, j) => j !== i))
              }
            >
              Remove band
            </button>
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          disabled={bands.length >= 20}
          onClick={() =>
            setBands((items) => [...items, { upTo: '', ratePercent: '' }])
          }
        >
          Add band
        </button>
        <h3 className="spaced-heading">Earnings treatment</h3>
        <p className="muted">
          Review the treatment for basic salary and every allowance code used by
          the business. Allowances people get are listed with nothing chosen:
          choose each one from the official sources.
        </p>
        {treatments.map((t, i) => (
          <div className="treatment-row" key={i}>
            <label>
              Component code
              <input
                required
                value={t.code}
                onChange={(e) =>
                  setTreatments((items) =>
                    items.map((x, j) =>
                      j === i ? { ...x, code: e.target.value } : x,
                    ),
                  )
                }
              />
              {payItemName(t.code) && (
                <span className="muted">{payItemName(t.code)}</span>
              )}
            </label>
            {(['paye', 'napsa', 'nhima'] as const).map((key) => (
              <label key={key}>
                {key.toUpperCase()}
                <TreatmentSelect
                  kind={key}
                  value={t[key]}
                  onChange={(value) =>
                    setTreatments((items) =>
                      items.map((x, j) =>
                        j === i ? { ...x, [key]: value } : x,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <button
              type="button"
              className="secondary"
              disabled={i === 0}
              onClick={() =>
                setTreatments((items) => items.filter((_, j) => j !== i))
              }
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() =>
            setTreatments((items) => [...items, { code: '', ...unchosen }])
          }
        >
          Add allowance treatment
        </button>
        {unlisted.map((item) => (
          <div className="treatment-row" key={`pay-${item.code}`}>
            <p className="treatment-code">
              <strong>{item.code}</strong>
              <span className="muted">{payItemName(item.code)}</span>
            </p>
            {(['paye', 'napsa', 'nhima'] as const).map((key) => (
              <label key={key}>
                {key.toUpperCase()} for {item.name}
                <TreatmentSelect
                  kind={key}
                  value={payChoices[item.code]?.[key] ?? ''}
                  onChange={(value) =>
                    setPayChoices((choices) => ({
                      ...choices,
                      [item.code]: {
                        ...(choices[item.code] ?? unchosen),
                        [key]: value,
                      },
                    }))
                  }
                />
              </label>
            ))}
          </div>
        ))}
      </div>
    </EntryForm>
  );
}
function RuleDetail({
  base,
  csrf,
  id,
  changed,
  copy,
}: CompanyProps & {
  id: string;
  changed: () => void;
  copy: (rule: Rule) => void;
}) {
  const { data, error } = useRemote<Rule>(
    `${base}/statutory-configurations/${id}`,
  );
  const [attested, setAttested] = useState(false);
  const [retiring, setRetiring] = useState(false);
  if (!data) return <Loading error={error} />;
  return (
    <section className="card">
      <h2>Review {data.version}</h2>
      <DataTable
        caption="Evidence sources"
        columns={['Authority', 'Evidence', 'Accessed']}
        rows={data.sources.map((s) => [
          s.authority.toUpperCase(),
          <a href={s.uri} target="_blank" rel="noreferrer">
            {s.title} ↗
          </a>,
          date(s.accessedOn),
        ])}
      />
      <RuleSummary parameters={data.parameters} />
      {data.verification && (
        <p className="muted">
          Verified on {date(data.verification.verifiedAt)}
          {data.verification.verifiedByYou
            ? ' by you'
            : data.verification.verifiedByName
              ? ` by ${data.verification.verifiedByName}`
              : ''}
          .
        </p>
      )}
      {data.status === 'draft' && (
        <>
          <label className="review-confirmation">
            <input
              type="checkbox"
              checked={attested}
              onChange={(e) => setAttested(e.target.checked)}
            />
            I reviewed the official sources, effective dates, rates, caps,
            component treatments and rounding for this version.
          </label>
          <ActionButton
            disabled={!attested}
            className="primary"
            action={async () => {
              await request(`${base}/statutory-configurations/${id}/verify`, {
                csrf,
                body: {
                  expectedRowVersion: data.rowVersion,
                  evidenceAttestation: true,
                },
              });
              changed();
            }}
          >
            Verify statutory rules
          </ActionButton>
        </>
      )}
      {data.status === 'verified' &&
        (retiring ? (
          <div className="rule-retire">
            <p>
              Retire {data.version}? New payroll can’t use it afterwards, and it
              can’t be made active again. Payroll already finalized keeps the
              rules it used.
            </p>
            <div className="form-actions">
              <ActionButton
                className="danger"
                action={async () => {
                  await request(
                    `${base}/statutory-configurations/${id}/retire`,
                    { csrf, body: { expectedRowVersion: data.rowVersion } },
                  );
                  changed();
                }}
              >
                Retire {data.version}
              </ActionButton>
              <Button variant="ghost" onClick={() => setRetiring(false)}>
                Keep it active
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setRetiring(true)}>
            Retire version
          </Button>
        ))}
      {data.status !== 'draft' && (
        <div className="rule-copy">
          <Button variant="secondary" onClick={() => copy(data)}>
            New version from these rules
          </Button>
          <p className="muted">
            Starts a draft with these rates, sources and treatments, plus any
            allowances that need one. To replace this version from a month,
            retire it first, then verify the new one from that month. Payroll
            already finalized keeps the rules it used.
          </p>
        </div>
      )}
    </section>
  );
}
