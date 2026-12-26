# ADR 0039: Replacing verified statutory rules from a month

- Status: Accepted
- Date: 2026-12-14
- Amends: ADR 0005 and ADR 0012 (statutory configuration lifecycle)

## Context

Verified statutory rules are immutable, and a re-evaluation is a new
version (ADR 0012). But verified and retired versions were both forbidden
to overlap: once a year's rules were verified, no other version could ever
cover any day of that year, even after retiring the first. A pay item added
mid-year (ADR 0038), such as a housing allowance imported in December,
could therefore never be given its PAYE, NAPSA and NHIMA treatment until the
next year's rules, and couldn't be paid.

## Decision

1. **Only verified versions may not overlap.** In the domain
   (`assertStatutoryConfigurationSchedule`) and in
   `app.enforce_statutory_configuration_lifecycle()` (migration
   20261231001500), the overlap check now applies between verified versions
   only. A retired version no longer blocks a successor.
2. **Replace by retiring first.** To change rules from a month, retire the
   current version, then verify a new version from that month. Verifying a
   version whose dates overlap verified rules is refused with a message that
   names the version to retire.
3. **Payroll in progress keeps its rules.** Retiring is refused while a
   draft, calculated or approved payroll uses the version; finalize or
   cancel it first. Finalized payroll keeps the version it pinned, and
   nothing about it changes.
4. **Start from the current rules.** "New version from these rules" opens a
   draft with the version's rates, sources and treatments, plus any
   allowances people get that still need a treatment, with nothing chosen
   for them. The start date is left empty for the reviewer to choose, and
   verifying needs the usual attestation and complete ZRA, NAPSA and NHIMA
   sources.

## Consequences

- A company can add a pay item's treatment, or correct rules, from a given
  month without waiting for the next tax year.
- For a stretch of dates, the rules that apply are the verified version
  covering them; a retired version only explains payroll that already used
  it. If a reviewer retires a version without verifying a successor, the
  months it covered have no rules until one is verified, and payroll for
  them can't be started.
