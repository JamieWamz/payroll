-- Up Migration
-- ADR 0039: verified statutory rules can be replaced from a chosen month.
-- Until now a retired version still blocked any other version covering its
-- dates, so a pay item added after a year's rules were verified (ADR 0038)
-- could never be given a PAYE, NAPSA and NHIMA treatment for that year.
-- Now only verified versions may not overlap: retire the current version,
-- then verify a successor from the month it should apply. Finalized payroll
-- keeps the version it pinned; nothing about it changes.
--
-- app.enforce_statutory_configuration_lifecycle() is copied from its live
-- definition (1788482316518) with only the overlap check changed. It is a
-- SECURITY INVOKER trigger function; CREATE OR REPLACE keeps its existing
-- privileges, and no grants change.

CREATE OR REPLACE FUNCTION app.enforce_statutory_configuration_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      NEW.company_id::text || ':statutory-configuration',
      0
    )
  );

  IF TG_OP = 'INSERT' AND NEW.status <> 'draft' THEN
    RAISE EXCEPTION 'statutory configuration must be created as a draft'
      USING ERRCODE = '23514',
            CONSTRAINT = 'statutory_configurations_create_draft';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id THEN
      RAISE EXCEPTION 'statutory configuration identity is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_identity_immutable';
    END IF;

    IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'verified') THEN
      RAISE EXCEPTION 'draft configuration may only be verified'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_status_transition';
    ELSIF OLD.status = 'verified' AND NEW.status <> 'retired' THEN
      RAISE EXCEPTION 'verified configuration may only be retired'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_status_transition';
    ELSIF OLD.status = 'retired' THEN
      RAISE EXCEPTION 'retired configuration is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_immutable';
    END IF;

    IF OLD.status <> 'draft' OR NEW.status <> 'draft' THEN
      IF NEW.configuration_version IS DISTINCT FROM OLD.configuration_version
        OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
        OR NEW.effective_to IS DISTINCT FROM OLD.effective_to
        OR NEW.parameters IS DISTINCT FROM OLD.parameters
        OR (
          OLD.status <> 'draft'
          AND (
            NEW.verified_by_membership_id
              IS DISTINCT FROM OLD.verified_by_membership_id
            OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
          )
        )
      THEN
        RAISE EXCEPTION 'verified statutory evidence is immutable'
          USING ERRCODE = '23514',
                CONSTRAINT = 'statutory_configurations_evidence_immutable';
      END IF;
    END IF;
  END IF;

  IF NEW.status = 'verified' AND (
    TG_OP = 'INSERT'
    OR OLD.status IS DISTINCT FROM 'verified'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM app.company_memberships AS membership
      WHERE membership.company_id = NEW.company_id
        AND membership.id = NEW.verified_by_membership_id
        AND membership.status = 'active'
    ) THEN
      RAISE EXCEPTION 'verification requires an active company membership'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_active_verifier';
    END IF;

    IF EXISTS (
      SELECT required.authority
      FROM unnest(ARRAY['zra', 'napsa', 'nhima']) AS required(authority)
      EXCEPT
      SELECT source.authority
      FROM app.statutory_sources AS source
      WHERE source.company_id = NEW.company_id
        AND source.statutory_configuration_id = NEW.id
    ) THEN
      RAISE EXCEPTION 'verification requires evidence from ZRA, NAPSA, and NHIMA'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_complete_sources';
    END IF;
  END IF;

  -- ADR 0039: only verified rules may not overlap. Retired rules stay
  -- pinned to the payroll that used them and no longer block a successor.
  IF NEW.status = 'verified' AND EXISTS (
    SELECT 1
    FROM app.statutory_configurations AS configuration
    WHERE configuration.company_id = NEW.company_id
      AND configuration.id <> NEW.id
      AND configuration.status = 'verified'
      AND pg_catalog.daterange(
        configuration.effective_from,
        COALESCE(configuration.effective_to, DATE 'infinity'),
        '[]'
      ) && pg_catalog.daterange(
        NEW.effective_from,
        COALESCE(NEW.effective_to, DATE 'infinity'),
        '[]'
      )
  ) THEN
    RAISE EXCEPTION 'applicable statutory configuration periods cannot overlap'
      USING ERRCODE = '23P01',
            CONSTRAINT = 'statutory_configurations_no_overlap';
  END IF;

  RETURN NEW;
END
$function$;

-- Down Migration
-- Restores the 1788482316518 definition. Rules verified while this was in
-- place stay as they are; the restored check applies to later changes.
CREATE OR REPLACE FUNCTION app.enforce_statutory_configuration_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      NEW.company_id::text || ':statutory-configuration',
      0
    )
  );

  IF TG_OP = 'INSERT' AND NEW.status <> 'draft' THEN
    RAISE EXCEPTION 'statutory configuration must be created as a draft'
      USING ERRCODE = '23514',
            CONSTRAINT = 'statutory_configurations_create_draft';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id THEN
      RAISE EXCEPTION 'statutory configuration identity is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_identity_immutable';
    END IF;

    IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'verified') THEN
      RAISE EXCEPTION 'draft configuration may only be verified'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_status_transition';
    ELSIF OLD.status = 'verified' AND NEW.status <> 'retired' THEN
      RAISE EXCEPTION 'verified configuration may only be retired'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_status_transition';
    ELSIF OLD.status = 'retired' THEN
      RAISE EXCEPTION 'retired configuration is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_immutable';
    END IF;

    IF OLD.status <> 'draft' OR NEW.status <> 'draft' THEN
      IF NEW.configuration_version IS DISTINCT FROM OLD.configuration_version
        OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
        OR NEW.effective_to IS DISTINCT FROM OLD.effective_to
        OR NEW.parameters IS DISTINCT FROM OLD.parameters
        OR (
          OLD.status <> 'draft'
          AND (
            NEW.verified_by_membership_id
              IS DISTINCT FROM OLD.verified_by_membership_id
            OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
          )
        )
      THEN
        RAISE EXCEPTION 'verified statutory evidence is immutable'
          USING ERRCODE = '23514',
                CONSTRAINT = 'statutory_configurations_evidence_immutable';
      END IF;
    END IF;
  END IF;

  IF NEW.status = 'verified' AND (
    TG_OP = 'INSERT'
    OR OLD.status IS DISTINCT FROM 'verified'
  ) THEN
    IF NOT EXISTS (
      SELECT 1
      FROM app.company_memberships AS membership
      WHERE membership.company_id = NEW.company_id
        AND membership.id = NEW.verified_by_membership_id
        AND membership.status = 'active'
    ) THEN
      RAISE EXCEPTION 'verification requires an active company membership'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_active_verifier';
    END IF;

    IF EXISTS (
      SELECT required.authority
      FROM unnest(ARRAY['zra', 'napsa', 'nhima']) AS required(authority)
      EXCEPT
      SELECT source.authority
      FROM app.statutory_sources AS source
      WHERE source.company_id = NEW.company_id
        AND source.statutory_configuration_id = NEW.id
    ) THEN
      RAISE EXCEPTION 'verification requires evidence from ZRA, NAPSA, and NHIMA'
        USING ERRCODE = '23514',
              CONSTRAINT = 'statutory_configurations_complete_sources';
    END IF;
  END IF;

  IF NEW.status IN ('verified', 'retired') AND EXISTS (
    SELECT 1
    FROM app.statutory_configurations AS configuration
    WHERE configuration.company_id = NEW.company_id
      AND configuration.id <> NEW.id
      AND configuration.status IN ('verified', 'retired')
      AND pg_catalog.daterange(
        configuration.effective_from,
        COALESCE(configuration.effective_to, DATE 'infinity'),
        '[]'
      ) && pg_catalog.daterange(
        NEW.effective_from,
        COALESCE(NEW.effective_to, DATE 'infinity'),
        '[]'
      )
  ) THEN
    RAISE EXCEPTION 'applicable statutory configuration periods cannot overlap'
      USING ERRCODE = '23P01',
            CONSTRAINT = 'statutory_configurations_no_overlap';
  END IF;

  RETURN NEW;
END
$function$;
