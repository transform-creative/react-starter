-- =============================================================================
-- Scheduled-job and outbound-request alerts
-- -----------------------------------------------------------------------------
-- Emails via send_security_alert() (security_alert_helper.sql, apply first):
--
--   * category 'cron': any job scheduled, changed or removed in cron.job.
--     A pg_cron job is how an intruder keeps access after being kicked out,
--     and cron.schedule() is a plain INSERT, so the DDL alert never sees it.
--
--   * category 'net': any outbound pg_net request (net.http_request_queue) to a
--     host NOT in c_allowed_hosts below. pg_net is how data leaves the database
--     without any client connection at all. Database Webhooks use pg_net too,
--     so every webhook target must be on the list.
--
-- REPLACE BEFORE SHIPPING: c_allowed_hosts in alert_on_outbound_request().
-- Expect a few alerts in the first days naming legitimate hosts (webhooks and
-- cron jobs set up in the dashboard): add each one to c_allowed_hosts and
-- re-apply.
--
-- Both tables are owned by supabase_admin. On a hosted Supabase project
-- (checked 2026-12) the postgres role was REFUSED a trigger on cron.job
-- ("permission denied for table job") but ALLOWED to create one on
-- net.http_request_queue (not to drop it: removing it later needs
-- supabase_admin, e.g. via support). Each block warns and skips if refused, so
-- the cron part is inert unless Supabase changes that; watching the Postgres
-- logs is what covers cron changes then. Never blocks a job or a request:
-- failures are WARNINGs.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.alert_on_cron_job_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name    text;
  v_command text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_name    := OLD.jobname;
    v_command := OLD.command;
  ELSE
    v_name    := NEW.jobname;
    v_command := NEW.command;
  END IF;

  BEGIN
    PERFORM public.send_security_alert(
      'cron',
      'cron_job_' || lower(TG_OP),
      format('cron job %s: %s', lower(TG_OP), coalesce(v_name, '(unnamed)')),
      jsonb_build_object(
        'jobname', v_name,
        'schedule', CASE WHEN TG_OP = 'DELETE' THEN OLD.schedule ELSE NEW.schedule END,
        'command', left(v_command, 2000),
        'old_command', CASE WHEN TG_OP = 'UPDATE' THEN left(OLD.command, 2000) END,
        'active', CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.active END
      )
    );
  EXCEPTION WHEN others THEN
    RAISE WARNING 'alert_on_cron_job_change failed: %', SQLERRM;
  END;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.alert_on_outbound_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- Every host the database is allowed to call. Keep in step with Database
  -- Webhooks (Dashboard -> Integrations -> Webhooks) and any net.http_* calls.
  c_allowed_hosts constant text[] := ARRAY[
    '<PROJECT_REF>.supabase.co',
    '<PROJECT_REF>.functions.supabase.co'
  ];
  c_scheme constant text := '^[a-zA-Z][a-zA-Z0-9+.-]*://';
  v_authority text;
  v_hostport  text;
  v_host      text;
  v_email     boolean;
BEGIN
  -- Everything between "scheme://" and the first / ? or #, then with any
  -- "user:pass@" removed, then without the port.
  v_authority := substring(NEW.url FROM c_scheme || '([^/?#]*)');
  v_hostport  := regexp_replace(v_authority, '^.*@', '');
  v_host      := lower(regexp_replace(v_hostport, ':[0-9]*$', ''));

  -- An authority holding userinfo, a backslash or whitespace is never approved,
  -- whatever host it parses to: "https://allowed.host:443@evil.example/" reads
  -- as the allowed host up to the colon but is sent to evil.example, and URL
  -- parsers disagree about the other two.
  IF v_authority !~ '[@\\[:space:]]' AND v_host = ANY (c_allowed_hosts) THEN
    RETURN NULL;
  END IF;

  -- LOOP GUARD. If the email queue is drained by a pg_net Database Webhook, the
  -- alert email is itself sent by pg_net. If that webhook's host were missing from
  -- c_allowed_hosts, its request would raise an alert, whose email would fire
  -- the webhook again, recursing inside one transaction.
  --
  -- So: email only when this trigger is the outermost one (depth 1), i.e.
  -- someone called net.http_* directly. A request made from inside another
  -- trigger (every Database Webhook) is recorded but not emailed, which breaks
  -- the loop. Writing data alone can't reach this path, but someone able to run
  -- DDL can: a trigger on a TEMP table makes the request at depth 2, and the
  -- DDL alert ignores temporary objects. The request is still recorded in
  -- security_alerts (emailed = false), just not emailed.
  v_email := pg_trigger_depth() <= 1;

  BEGIN
    PERFORM public.send_security_alert(
      'net',
      'outbound_request_unknown_host',
      format('database sent a %s request to unapproved host %s', NEW.method, coalesce(v_host, '(unparseable)')),
      jsonb_build_object(
        'host', v_host,
        'method', NEW.method,
        -- Scheme, host, port and path only: userinfo, the query string, the
        -- fragment and the body may carry the stolen data or a token, and
        -- this record is emailed. A secret embedded in the path itself is
        -- still recorded.
        'url_without_query',
          substring(NEW.url FROM c_scheme) || v_hostport
            || substring(NEW.url FROM c_scheme || '[^/?#]*([^?#]*)'),
        'body_bytes', octet_length(NEW.body)
      ),
      v_email
    );
  EXCEPTION WHEN others THEN
    RAISE WARNING 'alert_on_outbound_request failed: %', SQLERRM;
  END;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.alert_on_cron_job_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.alert_on_outbound_request() FROM PUBLIC, anon, authenticated;

DO $do$
BEGIN
  DROP TRIGGER IF EXISTS security_cron_job_alert ON cron.job;
  CREATE TRIGGER security_cron_job_alert
    AFTER INSERT OR UPDATE OR DELETE ON cron.job
    FOR EACH ROW
    EXECUTE FUNCTION public.alert_on_cron_job_change();
EXCEPTION WHEN insufficient_privilege OR undefined_table OR invalid_schema_name THEN
  RAISE WARNING 'cron.job alert NOT installed: %', SQLERRM;
END;
$do$;

-- Create-if-missing, never DROP: the postgres role may CREATE a trigger here
-- (TRIGGER privilege) but DROP needs ownership, so a drop-and-recreate fails on
-- every re-run. The trigger calls the function by name, so re-applying this
-- file still updates its behaviour.
DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'security_outbound_request_alert'
      AND tgrelid = 'net.http_request_queue'::regclass
  ) THEN
    CREATE TRIGGER security_outbound_request_alert
      AFTER INSERT ON net.http_request_queue
      FOR EACH ROW
      EXECUTE FUNCTION public.alert_on_outbound_request();
  END IF;
EXCEPTION WHEN insufficient_privilege OR undefined_table OR invalid_schema_name THEN
  RAISE WARNING 'outbound request alert NOT installed: %', SQLERRM;
END;
$do$;
