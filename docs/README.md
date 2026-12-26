# Documentation

Where to find what. The [README](../README.md) covers what ZamPayroll does and
how to run it locally; [CONTRIBUTING.md](../CONTRIBUTING.md) covers branches,
checks and reviews.

## Deploy and operate

- [DEPLOYMENT.md](../DEPLOYMENT.md): where to start; links to everything below.
- [deployment-oci.md](deployment-oci.md): the OCI ARM64 VM: architecture,
  ARM64 compatibility, resources, cost estimate, provisioning, TLS, releases,
  rollback and monitoring.
- [backup-and-recovery.md](backup-and-recovery.md): pgBackRest backups, RPO
  and RTO, key management, restores and the drill record.
- [staging-environment.md](staging-environment.md): the staging VM and
  release rehearsal.
- [production-security-checklist.md](production-security-checklist.md):
  what must be true before real data, and how each secret is handled.
- [production-readiness.md](production-readiness.md): branches, release flow
  and what must be true before production.
- [operations-runbook.md](operations-runbook.md): key and password rotation,
  incidents, email and the worker, retention, billing, company export and
  closure.
- [performance.md](performance.md): measured baselines and how to rerun them.
- [SECURITY.md](../SECURITY.md): reporting a vulnerability and the security
  controls in place.

## How the product works

- [architecture.md](architecture.md): modules, the tenant boundary, database
  roles and the main flows.
- [payroll-workflows.md](payroll-workflows.md): what each screen and workflow
  supports today, and its limits.
- [invite-only-access.md](invite-only-access.md): sign-up, invitations,
  passwords and two-step sign-in.
- [decisions/](decisions/): the architecture decision records (ADRs). Each
  amendment is dated inside its record.

## Compliance and evidence

- [data-protection.md](data-protection.md): personal data held, why, and the
  Data Protection Act 2021 proposals for the owner and a lawyer.
- [statutory-source-register.md](statutory-source-register.md): the ZRA, NAPSA
  and NHIMA sources behind statutory rules.
- [integration-source-register.md](integration-source-register.md) and
  [bank-integration-research.md](bank-integration-research.md): bank and
  TaxOnline research. No live integration exists.

## Open items

- [open-questions.md](open-questions.md): facts that must come from an
  authority or the owner before related work ships.
- [external-dependencies.md](external-dependencies.md): what blocks work
  outside the codebase, and who can unblock it.

## Design

- [product-design-guidelines.md](product-design-guidelines.md): the product
  and UX principles every screen follows.
- [design/README.md](design/README.md): the login concept and CDN
  photography rules.

## Archive

[archive/](archive/) keeps dated working notes from earlier build phases: the
engineering roadmap, phase plans, UI audits and redesign briefs, workstream
briefs, the overnight work log and the log of decisions taken without the
owner. They record why things are the way they are; the documents above
describe how things are now.
