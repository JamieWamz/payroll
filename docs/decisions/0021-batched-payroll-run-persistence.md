# ADR 0021: Batched payroll run persistence

- Status: Accepted
- Date: 2026-12-08

## Context

Owner decision P13 raises the per-run employee limit from 1,000 to 5,000.
Each payroll step read and wrote one employee at a time: about 13 statements
per employee to calculate and 5 to approve or finalize, plus one upsert per
component line, each firing two row triggers. At 2,000 employees calculation
took 40 s in one transaction (`docs/archive/workstreams/payroll-run-scale.md`); at
5,000 it would have passed Nginx's 60 s proxy timeout while holding the
company payroll lock and one pooled connection.

## Decision

- Keep ADR 0006 unchanged: one transaction per lifecycle step, all of it or
  nothing; immutable snapshots and component lines; exactly one result per
  selected employee with matching references and reconciled totals; the
  calculator stays pure.
- The run limit is `maximumEmployeesPerPayrollRun` (5,000) in
  `modules/payroll/application/run-limits.ts`. The domain still allows up to
  10,000.
- Creation, preparation and calculation work in chunks of
  `payrollBatchSize` (500) employees. Each chunk is one set-based read per
  input kind (`= ANY($1)` or `unnest($1)`), and one multi-row statement each
  for run employees, snapshot updates, zeroing earlier lines and the
  component upsert (`INSERT … SELECT FROM unnest(…)`). The number of
  statements per step depends on the number of chunks, not employees.
- Preparation keeps its per-employee checks in selection order, so the first
  problem reported is the one it was before. Reads that join from the
  selected ids drive from `unnest($1)`, so a plan stays one index probe per
  employee even when statistics are stale just after a bulk import.
- Component lifecycle rules (cancelled evidence, finalized immutability,
  calculated employee required) move from `BEFORE INSERT OR UPDATE` row
  triggers to `AFTER` statement triggers over the transition table, with the
  same errors, messages and constraint names, checked in the same order
  (migration `20261223000000`). They first find the runs or run employees
  that break a rule from the distinct ids written, then match them to the
  written rows. Identity changes are still rejected per row by the original
  functions, now fired only when an identity column changes (`WHEN`).
  One deliberate difference: `INSERT … ON CONFLICT DO NOTHING` onto a
  finalized or cancelled run's lines now succeeds without writing anything,
  where the old row trigger rejected it; no stored row can change either way. Run
  employee and run triggers stay per row: they fire once per employee, not
  once per line.
- The run view and `loadRun` decode each snapshot once and only when needed.

## Consequences

- At 5,000 employees every step stays far below the 5 s statement timeout
  and the 60 s proxy timeout (measurements in `docs/performance.md`). The
  web Nginx and the example host proxy allow 120 s for slower hosts.
- A bad row still rejects the whole statement, and so the whole step;
  `payroll-run.integration.test.ts` proves it for multi-row statements.
- `payroll-run-batching.integration.test.ts` keeps the batching honest: a
  10- and a 50-employee run must send the same number of statements per step.
- A step still holds one transaction, the company payroll lock and one
  connection for its whole duration. Splitting a step across transactions
  would need resumable run states and is not done.
