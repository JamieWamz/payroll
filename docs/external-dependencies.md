# External dependencies (unresolved)

What blocks work that cannot be finished inside the codebase, and who can
unblock it. Updated 9 December 2026. Details are in docs/open-questions.md.

## Authorities and advisers

| Item          | Blocks                                               | Who                              | Status                                                                                                               |
| ------------- | ---------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| S1, S2        | Weekly and fortnightly payroll                       | ZRA, NAPSA                       | No official current tables found. Monthly only.                                                                      |
| S3, S4        | 2027 configuration                                   | NAPSA, ZRA (Finance Act)         | **Blocks payroll for 2027.** Proposed, not enacted (checked 26 December 2026). Calculator ready (extra band tested). |
| S5, S7        | NAPSA/NHIMA treatment of allowances, bonus, overtime | NHIMA, NAPSA, accountant         | Configured per code by each company. PAYE treatment of bonus/overtime confirmed (ZRA guide).                         |
| S6            | Arrears that relate back (s21(4))                    | ZRA, accountant                  | Arrears taxed when paid; relate-back not supported.                                                                  |
| S8            | Official annual tax certificate                      | ZRA                              | Working paper only.                                                                                                  |
| S9            | PAYE, NAPSA, NHIMA upload files                      | ZRA, NAPSA, NHIMA portals        | Templates only inside portals; review schedules only.                                                                |
| S10           | Other employer costs on the employer-cost report     | Accountant                       | Statutory only.                                                                                                      |
| S11           | Statutory leave entitlements; unpaid leave and pay   | Labour office, lawyer            | Company-defined leave; HR deducts unpaid leave as a one-off amount.                                                  |
| S12           | Required payslip fields                              | ZRA, labour office               | Current payslip unchanged.                                                                                           |
| S13, S14, S15 | Partial-month statutory details, public holidays     | NAPSA, NHIMA, ZRA, labour office | As in ADR 0018.                                                                                                      |

## Owner decisions and accounts

| Item                                                                         | Needed for                                     | Status                                                                                                                                |
| ---------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Hosting accounts (OCI, Neon), domain, TLS                                    | Staging and production                         | Architecture chosen (DEPLOYMENT.md); nothing provisioned.                                                                             |
| P2 SMTP provider and DNS records                                             | Email in production                            | Not chosen.                                                                                                                           |
| GitHub administration                                                        | Branch protection, environments, pull requests | `gh` is not installed or authenticated on this machine; commands are in docs/production-readiness.md.                                 |
| P6 Data Protection Commissioner registration and hosting region              | Lawful processing                              | Owner and lawyer. **Blocks real employee data on hosting outside Zambia:** the Act is reported to require storage in Zambia (see P6). |
| P5 audit and payroll retention periods, P9 former employees, P18 breach duty | Retention beyond ADR 0031                      | Owner and lawyer.                                                                                                                     |
| P21, P22, P38 bank-change and next-of-kin policy                             | Profile requests                               | Owner.                                                                                                                                |
| P39 OCR for scanned staff lists                                              | Imports of scans                               | Owner.                                                                                                                                |
| Bank file specifications beyond FNB                                          | More bank formats                              | Each bank's approved specification; none supplied. The universal payment schedule works for any bank's manual upload.                 |
| Payment APIs or aggregators                                                  | Paying from ZamPayroll                         | Deliberately not built.                                                                                                               |
| Virus scanning for uploaded documents                                        | ADR 0027                                       | Needs a scanner choice and its own ADR.                                                                                               |
