-- Up Migration
-- ADR 0029: NRC, TPIN and bank account numbers are sealed by the API
-- (AES-256-GCM, `enc:v1:` prefix) before they reach the database. A bank
-- change request therefore stores its proposed account number sealed, and
-- app.decide_profile_request copies it unchanged into the payroll details.
-- The bank check accepts a sealed value (the API validated the digits before
-- sealing) as well as a plain one written before this change.
--
-- Grants: no tables or functions change; nothing to review.

ALTER TABLE app.employee_profile_requests
  DROP CONSTRAINT employee_profile_requests_bank_check,
  ADD CONSTRAINT employee_profile_requests_bank_check CHECK (
    section <> 'bank' OR (
      proposed ?& ARRAY['bankName', 'branchCode', 'accountName', 'accountNumber']
      AND btrim(proposed->>'bankName') <> ''
      AND btrim(proposed->>'accountName') <> ''
      AND (
        proposed->>'accountNumber' ~ '^[0-9]{5,20}$'
        OR (proposed->>'accountNumber' LIKE 'enc:v1:%'
            AND char_length(proposed->>'accountNumber') <= 400)
      )
    )
  );

-- Down Migration
-- NOT VALID: sealed requests may remain.
ALTER TABLE app.employee_profile_requests
  DROP CONSTRAINT employee_profile_requests_bank_check,
  ADD CONSTRAINT employee_profile_requests_bank_check CHECK (
    section <> 'bank' OR (
      proposed ?& ARRAY['bankName', 'branchCode', 'accountName', 'accountNumber']
      AND btrim(proposed->>'bankName') <> ''
      AND btrim(proposed->>'accountName') <> ''
      AND proposed->>'accountNumber' ~ '^[0-9]{5,20}$'
    )
  ) NOT VALID;
