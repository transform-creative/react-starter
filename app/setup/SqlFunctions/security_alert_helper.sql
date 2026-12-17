-- =============================================================================
-- send_security_alert(): shared sink for every security alert trigger
-- -----------------------------------------------------------------------------
-- Apply this file FIRST: admin_role_change_alert.sql, security_ddl_alert.sql,
-- security_mass_delete_alert.sql and security_cron_net_alert.sql all call it.
--
-- Needs, before it is applied:
--   * public.is_admin()                      (is_admin.sql)
--   * the email queue the `email-handler` edge function drains:
--       select pgmq.create('general_email_queue');
--
-- REPLACE BEFORE SHIPPING: c_recipient and c_app in send_security_alert().
-- While c_recipient is still the <SECURITY_ALERT_EMAIL> placeholder, alerts are
-- recorded but NOT emailed, and every call raises a WARNING saying so.
--
-- Every call does two things in one transaction:
--   1. inserts a row into public.security_alerts (the record; admins can read
--      it, nobody but service_role/postgres can write it)
--   2. puts an `error.logged` message on general_email_queue, which
--      email-handler renders with ErrorLogEmail and sends to c_recipient
--
-- NO de-duplication, on purpose. Any "have I already emailed about this?"
-- check has to read state an attacker with service-role or postgres access can
-- write (a row, a session setting), so they could pre-seed it and silence the
-- alerts for their own changes. The cost is noise: applying a 40-statement SQL
-- file sends 40 DDL emails.
--
-- The recipient is a constant in the function body for the same reason: a
-- settings row or Vault secret could be repointed silently, while replacing
-- this function is DDL and so emails the OLD recipient (security_ddl_alert.sql).
--
-- p_email => false records without emailing. It is used only by the
-- outbound-request alert's loop guard (see security_cron_net_alert.sql).
--
-- It does not catch its own errors: callers decide. The admin trigger lets a
-- failure roll the admin change back; the others catch and RAISE WARNING so
-- they never block normal work.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.security_alerts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- 'admin' | 'ddl' | 'delete' | 'cron' | 'net' (free text so a project can add its own)
  category   text NOT NULL,
  event_type text NOT NULL,
  message    text NOT NULL,
  emailed    boolean NOT NULL DEFAULT true,
  -- Who did it and what changed. No foreign key to auth.users on purpose: the
  -- record must outlive the account, and a reference would block deleting it.
  details    jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_security_alerts_created_at
  ON public.security_alerts (created_at DESC);

ALTER TABLE public.security_alerts ENABLE ROW LEVEL SECURITY;

-- Read-only for admins. There is deliberately no INSERT/UPDATE/DELETE policy:
-- rows are written by send_security_alert() (SECURITY DEFINER) and nothing
-- signed-in can change or remove them.
DROP POLICY IF EXISTS "Admins can view security alerts" ON public.security_alerts;
CREATE POLICY "Admins can view security alerts"
  ON public.security_alerts
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

REVOKE ALL ON public.security_alerts FROM anon, authenticated;
GRANT SELECT ON public.security_alerts TO authenticated;

CREATE OR REPLACE FUNCTION public.send_security_alert(
  p_category   text,
  p_event_type text,
  p_message    text,
  p_details    jsonb DEFAULT '{}'::jsonb,
  p_email      boolean DEFAULT true
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  -- REPLACE BEFORE SHIPPING. The developer/security inbox, and the app name
  -- shown in the email heading.
  c_recipient constant text := '<SECURITY_ALERT_EMAIL>';
  c_app       constant text := '<APP_NAME>';
  c_queue     constant text := 'general_email_queue';
  v_headers jsonb;
  v_details jsonb;
  v_email   boolean := p_email;
BEGIN
  -- Only present when the statement came through PostgREST.
  BEGIN
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN
    v_headers := NULL;
  END;

  v_details := jsonb_build_object(
    'actor_user_id', auth.uid(),
    'actor_jwt_role', auth.role(),
    -- session_user, not current_user: inside SECURITY DEFINER current_user is
    -- the function owner. session_user is who connected (authenticator =
    -- PostgREST, supabase_auth_admin = Auth API / dashboard user management,
    -- postgres = SQL editor or pg_cron, supabase_admin = platform).
    'actor_db_role', session_user,
    'actor_ip', v_headers ->> 'x-forwarded-for',
    'application_name', current_setting('application_name', true),
    'txid', txid_current()
  ) || coalesce(p_details, '{}'::jsonb);

  IF v_email AND c_recipient LIKE '<%' THEN
    v_email := false;
    RAISE WARNING 'send_security_alert: c_recipient is still a placeholder, alert recorded but NOT emailed';
  END IF;

  INSERT INTO public.security_alerts (category, event_type, message, emailed, details)
  VALUES (p_category, p_event_type, p_message, v_email, v_details);

  IF v_email THEN
    -- The shape email-handler's `error.logged` branch expects. `message`,
    -- `event_type` and `created_at` are what ErrorLogEmail renders per item.
    PERFORM pgmq_public.send(
      c_queue,
      jsonb_build_object(
        'type', 'error.logged',
        'recipient_email', c_recipient,
        'subject', left('Security alert: ' || p_message, 150),
        'app', c_app,
        'count', 1,
        'items', jsonb_build_array(
          jsonb_build_object(
            'message', 'SECURITY: ' || p_message,
            'event_type', p_category || ' · ' || p_event_type,
            'created_at', now()
          )
        )
      )
    );
  END IF;
END;
$$;

-- Not callable by anon or signed-in users; service_role and postgres still
-- can. Explicit, because default privileges grant EXECUTE on new functions to
-- anon.
REVOKE ALL ON FUNCTION public.send_security_alert(text, text, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated;
