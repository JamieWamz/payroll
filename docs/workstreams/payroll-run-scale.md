# Workstream S: payroll runs up to 5,000 employees

Branch `feature/payroll-run-scale`. Owner decision P13: raise the per-run
employee limit from 1,000 to 5,000, with batched processing and performance
tests at 2,000 and 5,000 employees.

## 1. Measured before any change (2,000 employees)

`scripts/perf/payroll-run-scale.mjs --sizes 2000 --profile` against the code
at `3b662e5`, with only the run limit lifted locally to allow 2,000. The
machine is the one in `docs/performance.md` (4 × i5-7200U, 7.3 GB), and it
was busier than on 2026-11-30: two other agents' test suites and builds were
queued on the same lock, and about 0.8 GB of memory was free. One fictional
company, 2,000 employees imported through the wizard, one January 2026 run.
Each employee has a basic salary only, so six component lines.

| Step      | Time   | Statements | Database wait | Node CPU |
| --------- | ------ | ---------- | ------------- | -------- |
| Create    | 3.5 s  | 4,009      | 3.4 s         | 0.9 s    |
| Calculate | 40.4 s | 26,024     | 37.5 s        | 8.6 s    |
| Approve   | 16.0 s | 10,026     | 12.7 s        | 5.9 s    |
| Finalize  | 12.4 s | 10,026     | 8.9 s         | 5.8 s    |

(Database wait and Node CPU overlap, so they do not add up to the time.)

Where the time went:

- **Per-employee round trips.** Every per-employee statement cost
  0.5–0.9 ms even when it returned one row or none. Creation sent two per
  employee (employment check, insert). Preparation sent five per employee
  (employment, salaries, components, payroll details, tax history), and it
  runs in calculate, approve and finalize alike: about 6.5 s of each step.
- **Tax history read.** Its `employee_id` filter has no leading index, so
  every per-employee read scanned the company's run-employee rows, including
  the 2,000 of the run itself: 4.5 s in calculate and 2.6–6.3 s in approve
  and finalize, although a January run has no history at all.
- **Component line inserts.** One upsert per line: 12,000 statements and
  15.9 s, the largest single cost. Each fires two row triggers (lifecycle and
  cancellation guard), which look up the run and the run employee by primary
  key.
- **Zeroing earlier lines** before a recalculation: one statement per
  employee, 6.3 s, even when there were no earlier lines.
- **Snapshot updates.** One statement per employee: 4.5 s.
- **Fingerprinting and JSON.** Node CPU is 3–4 ms per employee per step:
  the calculator, deep-freezing each snapshot, encoding and decoding JSON
  snapshots (`decode` round-trips through `JSON.stringify`), and the review
  fingerprint on approve and finalize (stored and fresh inputs). After each
  step the whole run is loaded and serialized again for the response.
- **Domain checks** compared the run's employee list with `includes` (O(n²))
  and serialized the statutory configuration twice per employee.
- **Documents** are CPU-bound in Node, not in the database: register PDF
  6.6 s, whole-run payslips PDF 4.7 s, register CSV 1.7 s, run view 1.7 s
  (each loads and decodes every snapshot once, about 0.2 s of database time).

The fixed per-request cost (session, membership, permissions, audit) is
about 10 statements and is not a factor.
