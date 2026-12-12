# ADR 0027: Employee documents

- Status: Accepted
- Date: 2026-12-09
- Builds on: ADR 0016 (no new datastores without an ADR), ADR 0017

## Context

HR keeps contracts, letters and certificates with each employee and wants to
share some of them with the employee, sometimes asking them to confirm they
read them. docs/archive/phase-2-plan.md left storage, size limits, scanning and
retention to an ADR.

## Decision

1. **Storage: PostgreSQL `bytea`.** No object store or new service (ADR
   0016). At most 5 MB per file keeps rows and backups manageable for the
   target customers (8-40 staff). Revisit with an object store if volumes
   grow; the API is the only reader, so moving storage changes no route.
2. **Only PDF, PNG and JPEG, identified by content** (magic bytes), never by
   name or declared type. PDFs that name `/JavaScript`, `/JS`, `/Launch`,
   `/EmbeddedFile(s)`, `/RichMedia` or `/XFA` are refused.
3. **No virus scanning is connected.** This is a filter, not a scan. Files
   are only ever served as downloads: `Content-Disposition: attachment`,
   `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`,
   `Cache-Control: no-store`. The app never renders them inline. Adding a
   scanner (for example ClamAV as a sidecar) needs its own ADR.
4. **Access.** `documents.view` lists and downloads (HR Manager,
   Administrator, Owner); `documents.upload` adds and removes; employees
   (`self.documents.view`) see only their own documents that HR shared and
   that are not removed, and may acknowledge each one once. Enforced in
   routes, by restrictive RLS policies and by a trigger that allows only
   removal or acknowledgement after upload. HR routes refuse the caller's
   own record (separation of duties); people see their own documents only
   when shared, in My Work.
5. **Removal and retention.** Removing clears the content and records who
   and when; the metadata stays (no runtime DELETE). How long documents are
   kept after employment ends is part of P5/P16.
6. **Audit and notification.** Uploads (with the category), downloads,
   removals and acknowledgements are audited; a shared document notifies the
   employee in the app.

## Amendment (12 December 2026): a harder PDF filter

The active-content check now decodes `#xx` escapes in PDF names
(`/J#61vaScript` is `/JavaScript`) and also checks every Flate stream after
inflating it, because a PDF 1.5 file can keep its dictionaries inside a
compressed object stream where the old byte scan could not see them. What
inflated before a corrupt stream ends is checked too, since readers use it.
Streams may inflate to 40 MB in total; past that, or with LZW, the file is
refused as too complex to check. It is still a filter, not a virus scan:
documents are only ever downloaded as sandboxed attachments.
