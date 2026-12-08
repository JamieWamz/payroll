/**
 * The most employees one payroll run may select (owner decision P13). One
 * run per period is allowed, so this is also the largest company that can be
 * paid. Creation, calculation, approval and finalization each run in one
 * transaction with set-based reads and chunked multi-row writes, so the cost
 * per step grows by statements per chunk, not per employee (ADR 0006,
 * docs/performance.md). The domain allows more (`payroll-run.ts`); this is
 * the operational limit measured on the reference machine.
 */
export const maximumEmployeesPerPayrollRun = 5_000;
