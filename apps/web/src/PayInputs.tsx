import { useId, useState } from 'react';
import { request } from './api';
import { ActionButton, DataTable, Loading } from './components';
import { currency, type Money } from './payroll-types';
import { Notice } from './ui/Feedback';
import { useRemote } from './useRemote';

interface PayInput {
  id: string;
  employeeId: string;
  employeeNumber: string;
  name: string;
  code: string;
  kind: 'earning' | 'deduction';
  amount: Money;
  description: string;
  version: number;
}

/**
 * One-off amounts for this run's period (ADR 0024): a bonus, overtime or a
 * one-off deduction, paid in full this month only.
 */
export function PayInputs({
  base,
  csrf,
  periodId,
  canEdit,
  onChanged,
  defaultOpen = false,
}: {
  base: string;
  csrf: string;
  periodId: string;
  canEdit: boolean;
  onChanged: () => void;
  /** Open at first, for an additional payroll that pays only these. */
  defaultOpen?: boolean;
}) {
  const ids = useId();
  const root = `${base}/payroll-periods/${periodId}/pay-inputs`;
  const [revision, setRevision] = useState(0);
  const { data, error } = useRemote<{ items: PayInput[] }>(root, revision);
  const [search, setSearch] = useState('');
  const matches = useRemote<{
    items: {
      id: string;
      employeeNumber: string;
      givenName: string;
      familyName: string;
    }[];
  }>(
    canEdit && search.trim().length >= 2
      ? `${base}/employees?limit=10&status=active&search=${encodeURIComponent(search.trim())}`
      : '',
  );
  const [code, setCode] = useState('BONUS');
  const [kind, setKind] = useState<'earning' | 'deduction'>('earning');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [failure, setFailure] = useState('');
  const changed = () => {
    setRevision((v) => v + 1);
    onChanged();
  };
  const person = (matches.data?.items ?? []).find(
    (e) =>
      `${e.employeeNumber} ${e.givenName} ${e.familyName}` === search.trim() ||
      e.employeeNumber === search.trim(),
  );

  return (
    <details
      className="run-more"
      open={defaultOpen || (data?.items.length ?? 0) > 0 || undefined}
    >
      <summary id={`${ids}-title`}>
        One-off amounts
        {data?.items.length ? ` (${data.items.length})` : ''}
      </summary>
      <p>
        A bonus, overtime, commission or a one-off deduction for this payroll
        only, paid in full. A payment code such as BONUS or OVERTIME needs its
        PAYE, NAPSA and NHIMA treatment in your verified statutory rules.
        Calculate again after any change.
      </p>
      {!data ? (
        <Loading error={error} />
      ) : (
        <DataTable
          caption="One-off amounts in this payroll"
          empty="No one-off amounts."
          phoneColumns={[0, 1, 2]}
          columns={[
            'Person',
            'Code',
            'Amount',
            'Note',
            ...(canEdit ? [''] : []),
          ]}
          numeric={[2]}
          rows={data.items.map((input) => [
            <span className="run-person">
              <strong>{input.name}</strong>
              <small>{input.employeeNumber}</small>
            </span>,
            `${input.code} (${input.kind === 'earning' ? 'payment' : 'deduction'})`,
            currency(input.amount),
            input.description,
            ...(canEdit
              ? [
                  <ActionButton
                    action={async () => {
                      await request(`${root}/${input.id}/remove`, {
                        csrf,
                        body: { expectedVersion: input.version },
                      });
                      changed();
                    }}
                  >
                    Remove
                  </ActionButton>,
                ]
              : []),
          ])}
        />
      )}
      {canEdit && (
        <form
          className="run-form"
          onSubmit={(event) => {
            event.preventDefault();
            setFailure('');
            if (!person) {
              setFailure('Choose a person from the list.');
              return;
            }
            void request(root, {
              csrf,
              body: {
                employeeId: person.id,
                code,
                kind,
                amount,
                description,
              },
            })
              .then(() => {
                setAmount('');
                setDescription('');
                changed();
              })
              .catch((e: unknown) =>
                setFailure(e instanceof Error ? e.message : String(e)),
              );
          }}
        >
          <div className="form-field">
            <label htmlFor={`${ids}-person`}>Person</label>
            <input
              id={`${ids}-person`}
              list={`${ids}-people`}
              placeholder="Name or employee number"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <datalist id={`${ids}-people`}>
              {(matches.data?.items ?? []).map((e) => (
                <option
                  key={e.id}
                  value={`${e.employeeNumber} ${e.givenName} ${e.familyName}`}
                />
              ))}
            </datalist>
          </div>
          <div className="form-field">
            <label htmlFor={`${ids}-kind`}>Type</label>
            <select
              id={`${ids}-kind`}
              value={kind}
              onChange={(e) =>
                setKind(e.target.value as 'earning' | 'deduction')
              }
            >
              <option value="earning">Payment</option>
              <option value="deduction">Deduction</option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor={`${ids}-code`}>Code</label>
            <input
              id={`${ids}-code`}
              value={code}
              maxLength={64}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          </div>
          <div className="form-field">
            <label htmlFor={`${ids}-amount`}>Amount (ZMW)</label>
            <input
              id={`${ids}-amount`}
              inputMode="decimal"
              placeholder="1500.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor={`${ids}-note`}>Note (optional)</label>
            <input
              id={`${ids}-note`}
              maxLength={200}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          {failure && (
            <Notice tone="danger" role="alert">
              {failure}
            </Notice>
          )}
          <button type="submit" className="secondary">
            Add amount
          </button>
        </form>
      )}
    </details>
  );
}
