# ZamPayroll

**Payroll software built for Zambian statutory rules: PAYE, NAPSA and NHIMA.**
Multi-tenant SaaS for SMEs and accounting firms, from employee records to
finalized payslips and statutory schedules.

[![CI](https://github.com/JamieWamz/payroll/actions/workflows/ci.yml/badge.svg)](https://github.com/JamieWamz/payroll/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6)
![Fastify](https://img.shields.io/badge/Fastify-5-000000)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-336791)
![License](https://img.shields.io/badge/license-Apache--2.0-green)

---

## What it does

| Area | Implemented |
| --- | --- |
| **Payroll engine** | Deterministic monthly calculator: cumulative progressive PAYE, separately capped employee/employer NAPSA, NHIMA, signed PAYE refunds, exact integer rounding |
| **Payroll lifecycle** | Draft → calculated → finalized runs, with review recalculation, cancellation/replacement, change detection after calculation, and immutable finalized history |
| **Statutory rules** | Effective-dated rule versions that require ZRA/NAPSA/NHIMA source evidence and a named reviewer before activation. No rate is hard-coded into the engine |
| **Workforce** | Employees, effective-dated employment, salaries, allowances and deductions; validated CSV import with review and duplicate protection |
| **Outputs** | PDF payslips and registers from finalized snapshots, CSV earnings and statutory schedules, payment instructions, annual tax working papers, FNB Zambia bank review file |
| **Teams** | Expiring invitations, fixed roles, suspension/restoration, audited filing register |

## Engineering highlights

- **Tenant isolation in the database.** PostgreSQL row-level security is forced on
  every tenant table, with composite cross-company foreign keys. A transaction-scoped
  adapter sets and clears the company context, so one tenant's query cannot read
  another's rows even if application code is wrong.
- **Least-privilege roles.** Migrations run as `zampayroll_migrator`, and the API
  runs as a restricted `zampayroll_app` role that cannot touch credential, session or
  audit tables directly.
- **Auth done properly.** Argon2id hashing, throttling with bounded lockout,
  server-side opaque sessions with idle/absolute expiry, HttpOnly SameSite cookies,
  and double-submit CSRF tokens on every mutation.
- **Auditability.** Mutations write append-only audit events in the same
  transaction. Records are never hard-deleted at runtime. Optimistic versioning
  handles concurrent edits.
- **Documented decisions.** 14 Architecture Decision Records in
  [`docs/decisions`](docs/decisions) cover the boundaries, security model and
  statutory-evidence design.

## Architecture

```text
React 19 + Vite  ──/api──▶  Fastify 5 API  ──▶  PostgreSQL 18 (forced RLS)
  (Nginx in prod)            Zod validation        tenant + identity schema
                             Argon2id sessions     append-only audit log
                             PDFKit payslips       versioned SQL migrations
```

TypeScript npm workspace (`apps/api`, `apps/web`), Docker Compose with segmented
networks, and CI gates for formatting, lint, types, tests and build.

## Run it locally

Requires Node.js 24, npm 11 and Docker with Compose v2.

```sh
git clone https://github.com/JamieWamz/payroll.git && cd payroll
npm ci
cp .env.example .env   # replace the three placeholder passwords first
npm run db:up && npm run db:migrate
npm run dev            # http://127.0.0.1:5173
```

Full stack in containers: `docker compose --env-file .env up --detach --build`
(serves on <http://127.0.0.1:8080>).

Quality gate: `npm run check` (format, lint, typecheck, unit/integration tests, build).

## Status and limits

The monthly workflow is complete up to finalized payslips and reports. These are
**not** connected yet: live bank payments (all 15 bank connections are disabled
until onboarding), direct ZRA TaxOnline submission, partial-month allocations,
corrections to finalized runs, and certified P9 formats. Details are in
[payroll operations](docs/payroll-workflows.md) and the
[product audit](docs/product-audit.md).

## Documentation

- [Technical reference](docs/REFERENCE.md): endpoints, environment variables, migrations, Compose workflows
- [Architecture](docs/architecture.md) · [Decisions (ADRs)](docs/decisions) · [Statutory source register](docs/statutory-source-register.md) · [Integration source register](docs/integration-source-register.md)
- [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)

## Author

Built by **Mundia Wamuyuwa**, a software engineer in Kitwe, Zambia. Open to
contract work on payroll, fintech and compliance systems for African markets.
Contact: [wamuyuwamundia@gmail.com](mailto:wamuyuwamundia@gmail.com)

## License

[Apache License 2.0](LICENSE). Copyright 2026 Mundia Wamuyuwa.
