-- =============================================================================
-- Mass delete alert
-- -----------------------------------------------------------------------------
-- Emails via send_security_alert() (security_alert_helper.sql, apply first)
-- when a single statement deletes MORE THAN 2 rows from a table that matters.
-- One email per offending statement (category 'delete'), so a cascade that
-- deletes from two watched tables sends two. Any TRUNCATE of those tables
-- always alerts.
--
-- REPLACE BEFORE SHIPPING: c_tables in the DO block at the bottom. It ships
-- watching only audit_logs and security_alerts; add every table whose loss
-- would hurt (profiles, payments/donations, anything holding PII). A table
-- that doesn't exist yet is skipped with a WARNING, so re-apply after adding
-- tables. Rows are sampled by an `id` column when the table has one.
--
-- Statement-level triggers with a transition table, so a 10,000-row wipe costs
-- one function call, not 10,000.
--
-- Expect legitimate emails too: any admin action or cascade that removes 3+
-- rows from a watched table. Those should be rare and are worth knowing about.
--
-- audit_logs is exempt only when the deleted rows are all older than 90 days
-- (the nightly purge-old-audit-logs cron job in create_audit_logs.sql).
-- Deleting a user never deletes their logs (audit_logs.user_id is ON DELETE
-- SET NULL), so one user's recent rows disappearing is someone covering their
-- tracks, and alerts. security_alerts has no purge and no exemption.
--
-- Known limit: the threshold is per statement. Deleting in batches of 1-2 rows
-- never alerts, and counting across statements needs stored state an attacker
-- could reset.
--
-- Never blocks a delete: a failure here is a WARNING.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.alert_on_mass_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- Alert when a single statement deletes MORE than this many rows.
  c_threshold constant int := 2;
  v_count      int;
  v_sample_ids jsonb;
  v_old_only   boolean;
BEGIN
  -- TRUNCATE skips DELETE triggers entirely, so it gets its own trigger and
  -- always alerts. (old_rows doesn't exist for it, hence the early branch.)
  IF TG_OP = 'TRUNCATE' THEN
    BEGIN
      PERFORM public.send_security_alert(
        'delete',
        'table_truncated',
        format('TRUNCATE on %I.%I', TG_TABLE_SCHEMA, TG_TABLE_NAME),
        jsonb_build_object('table', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME)
      );
    EXCEPTION WHEN others THEN
      RAISE WARNING 'alert_on_mass_delete failed on %: %', TG_TABLE_NAME, SQLERRM;
    END;
    RETURN NULL;
  END IF;

  SELECT count(*) INTO v_count FROM old_rows;

  IF v_count <= c_threshold THEN
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'audit_logs' THEN
    SELECT bool_and((to_jsonb(o) ->> 'timestamp')::timestamptz < now() - interval '90 days')
    INTO v_old_only
    FROM old_rows o;

    IF v_old_only THEN
      RETURN NULL;
    END IF;
  END IF;

  SELECT jsonb_agg(s.id)
  INTO v_sample_ids
  FROM (SELECT to_jsonb(o) -> 'id' AS id FROM old_rows o LIMIT 10) s;

  BEGIN
    PERFORM public.send_security_alert(
      'delete',
      'mass_delete',
      format('%s rows deleted from %I.%I in one statement', v_count, TG_TABLE_SCHEMA, TG_TABLE_NAME),
      jsonb_build_object(
        'table', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME,
        'row_count', v_count,
        'sample_ids', v_sample_ids
      )
    );
  EXCEPTION WHEN others THEN
    RAISE WARNING 'alert_on_mass_delete failed on %: %', TG_TABLE_NAME, SQLERRM;
  END;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.alert_on_mass_delete() FROM PUBLIC, anon, authenticated;

DO $do$
DECLARE
  -- REPLACE BEFORE SHIPPING: every public table worth an email when emptied.
  c_tables constant text[] := ARRAY['audit_logs', 'security_alerts'];
  t text;
BEGIN
  FOREACH t IN ARRAY c_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      RAISE WARNING 'mass delete alert NOT installed on public.%: table does not exist', t;
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS security_mass_delete_alert ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER security_mass_delete_alert
         AFTER DELETE ON public.%I
         REFERENCING OLD TABLE AS old_rows
         FOR EACH STATEMENT
         EXECUTE FUNCTION public.alert_on_mass_delete()',
      t
    );
    EXECUTE format('DROP TRIGGER IF EXISTS security_truncate_alert ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER security_truncate_alert
         AFTER TRUNCATE ON public.%I
         FOR EACH STATEMENT
         EXECUTE FUNCTION public.alert_on_mass_delete()',
      t
    );
  END LOOP;
END;
$do$;
