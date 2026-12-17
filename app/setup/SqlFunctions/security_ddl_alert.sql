-- =============================================================================
-- Schema change (DDL) alert
-- -----------------------------------------------------------------------------
-- Emails via send_security_alert() (security_alert_helper.sql, apply first)
-- whenever anyone creates, alters or drops a table, function, trigger, policy,
-- view, extension, schema, or runs GRANT/REVOKE: the usual ways an intruder
-- plants a backdoor or switches off an alert. One email per DDL statement
-- (category 'ddl').
--
-- Expect a burst of emails every time YOU apply a SQL file or migration (one
-- per statement). That's the point: an email you can't account for is the
-- signal.
--
-- Ignored, because they're routine and frequent:
--   * temporary objects (functions that use CREATE TEMP TABLE)
--   * REFRESH MATERIALIZED VIEW (scheduled refresh jobs)
--   * objects created inside an extension (the CREATE EXTENSION itself alerts)
--
-- Blind spots, by Postgres design:
--   * CREATE/ALTER/DROP EVENT TRIGGER never fires event triggers, so
--     `ALTER EVENT TRIGGER security_ddl_alert DISABLE` is silent.
--   * Role-level commands (CREATE ROLE, ALTER ROLE ... PASSWORD) are global
--     and don't fire them either.
--
-- Never blocks DDL: a failure here is a WARNING, because a broken alert must
-- not stop Supabase's own platform upgrades.
--
-- Event triggers need Supabase's supautils support for the postgres role
-- (available on current hosted projects; the DO block at the bottom warns and
-- skips if not).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.alert_on_ddl_command()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_commands jsonb;
  v_first    text;
BEGIN
  SELECT
    jsonb_agg(jsonb_build_object(
      'command_tag', c.command_tag,
      'object_type', c.object_type,
      'object_identity', c.object_identity
    )),
    (array_agg(c.command_tag || ' ' || coalesce(c.object_identity, '')))[1]
  INTO v_commands, v_first
  FROM pg_event_trigger_ddl_commands() c
  WHERE NOT c.in_extension
    AND c.command_tag <> 'REFRESH MATERIALIZED VIEW'
    AND coalesce(c.schema_name, '') NOT LIKE 'pg\_temp%';

  IF v_commands IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    PERFORM public.send_security_alert(
      'ddl',
      'schema_changed',
      format('schema change: %s', v_first),
      jsonb_build_object('commands', v_commands, 'tag', tg_tag)
    );
  EXCEPTION WHEN others THEN
    RAISE WARNING 'alert_on_ddl_command failed: %', SQLERRM;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.alert_on_ddl_drop()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_objects jsonb;
  v_first   text;
BEGIN
  SELECT
    jsonb_agg(jsonb_build_object(
      'object_type', d.object_type,
      'object_identity', d.object_identity
    )),
    (array_agg(d.object_type || ' ' || d.object_identity))[1]
  INTO v_objects, v_first
  FROM pg_event_trigger_dropped_objects() d
  WHERE d.original
    AND NOT d.is_temporary;

  IF v_objects IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    PERFORM public.send_security_alert(
      'ddl',
      'schema_object_dropped',
      format('dropped %s', v_first),
      jsonb_build_object('dropped', v_objects, 'tag', tg_tag)
    );
  EXCEPTION WHEN others THEN
    RAISE WARNING 'alert_on_ddl_drop failed: %', SQLERRM;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.alert_on_ddl_command() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.alert_on_ddl_drop() FROM PUBLIC, anon, authenticated;

DO $do$
BEGIN
  DROP EVENT TRIGGER IF EXISTS security_ddl_alert;
  DROP EVENT TRIGGER IF EXISTS security_ddl_drop_alert;

  CREATE EVENT TRIGGER security_ddl_alert
    ON ddl_command_end
    EXECUTE FUNCTION public.alert_on_ddl_command();

  CREATE EVENT TRIGGER security_ddl_drop_alert
    ON sql_drop
    EXECUTE FUNCTION public.alert_on_ddl_drop();
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'Event triggers are not permitted for this role; DDL alerts NOT installed: %', SQLERRM;
END;
$do$;
