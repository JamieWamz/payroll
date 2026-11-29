# Open questions

These are things ZamPayroll must not guess. Each one needs an answer from the
named source before the related work ships. When a question is answered, move
it to the relevant ADR or source register and link the evidence.

## Statutory and filing (confirm with ZRA, NAPSA, NHIMA or an accountant)

| #   | Question                                                                                                                                                                 | Who confirms          | Blocks                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ------------------------------- |
| S1  | Weekly and other non-monthly pay periods: which PAYE bands and cumulative method does ZRA prescribe for weekly or fortnightly pay? Does the 2026 Practice Note cover it? | ZRA                   | Phase 1 weekly periods          |
| S2  | NAPSA ceiling for weekly or fortnightly pay: is it a pro-rated monthly ceiling, or a published weekly figure?                                                            | NAPSA                 | Phase 1 weekly periods          |
| S3  | NAPSA contribution ceiling for 2027. Not yet published.                                                                                                                  | NAPSA                 | 2027 configuration              |
| S4  | The 2027 Budget proposes a 39.5% PAYE band above K37,000 per month. Is it enacted, and from what date?                                                                   | ZRA, Finance Act 2027 | 2027 configuration              |
| S5  | NHIMA base: "basic salary" or a defined earnings base? How are allowances treated?                                                                                       | NHIMA                 | Earning-code treatments         |
| S6  | Retroactive pay (arrears for earlier months): is PAYE recalculated in the month paid, or spread back over the months earned?                                             | ZRA, accountant       | Phase 1 retroactive adjustments |
| S7  | Bonuses and overtime: any special PAYE treatment, or ordinary emoluments in the month paid?                                                                              | ZRA, accountant       | Phase 1 bonuses and overtime    |
| S8  | Annual employee tax certificate: the official form name, layout and fields (the code currently calls the working paper "P9 preparation support").                        | ZRA                   | Phase 1 annual certificate      |
| S9  | Monthly PAYE, NAPSA and NHIMA return file formats for upload (ZRA TaxOnline, the NAPSA e-portal, the NHIMA portal). Today's outputs are review schedules only.           | ZRA, NAPSA, NHIMA     | Certified filing files          |
| S10 | Employer-cost report: should it show only statutory employer contributions, or also other employer costs (for example the skills development levy, if applicable)?       | Accountant            | Phase 1 employer-cost report    |
| S11 | Statutory leave entitlements (annual, sick, maternity, paternity, compassionate) under the Employment Code Act 2019, and how unpaid leave affects pay.                   | Labour office, lawyer | Phase 2 leave defaults          |

## Product and security

| #   | Question                                                                                                                                                                                        | Owner                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| P1  | Should a company be able to require that payroll is approved by someone other than the person who calculated it? The roles allow it today, but nothing forces it.                               | Product owner         |
| P2  | Which SMTP provider will production use? Its sending domain also needs SPF, DKIM and DMARC records.                                                                                             | Product owner         |
| P3  | Should MFA setup show a QR code? Phase 0 shows the setup key and an `otpauth://` link to avoid adding a QR library.                                                                             | Product owner         |
| P4  | Field-level encryption for NRC, passport and bank details: which fields, and how will encrypted fields be searched (for example a keyed hash for NRC matching in imports)? Planned for Phase 2. | Engineering           |
| P5  | How long are audit events, notifications and the email outbox kept, given Data Protection Act 2021 duties?                                                                                      | Product owner, lawyer |
| P6  | Data Protection Act 2021: registration as a data controller or processor with the Data Protection Commissioner, and the cross-border transfer position for the chosen hosting region.           | Product owner, lawyer |
| P7  | Account recovery when an Owner loses both their authenticator app and recovery codes: who may reset two-step sign-in, and with what identity check? Today only a database operator can.         | Product owner         |
