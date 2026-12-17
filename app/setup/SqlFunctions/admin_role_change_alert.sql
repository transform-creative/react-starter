-- =============================================================================
-- Admin role change alert
-- -----------------------------------------------------------------------------
-- Emails the security inbox the moment an auth user gains or loses admin
-- (raw_app_meta_data->>'role' = 'admin', the same claim public.is_admin()
-- checks), via send_security_alert() (security_alert_helper.sql, apply first).
--
-- Fires on:
--   * INSERT of a user who is already admin
--   * UPDATE that changes the role in either direction
--   * DELETE of a user who was admin (covers "create admin, use it, delete it")
--
-- Strict on purpose: if the alert can't be written, the admin change rolls
-- back with it, so no admin change goes unrecorded. Ordinary sign-ups, logins
-- and token refreshes never reach this function (see the WHEN clauses), so
-- they can't be blocked by it.
--
-- Limits: anyone holding the service-role key or the postgres role can drop
-- this trigger before acting. security_ddl_alert.sql emails on that DROP.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.log_admin_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_was_admin boolean := false;
  v_is_admin  boolean := false;
  v_subject   uuid;
  v_email     text;
  v_change    text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_was_admin := coalesce(OLD.raw_app_meta_data ->> 'role', '') = 'admin';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_is_admin := coalesce(NEW.raw_app_meta_data ->> 'role', '') = 'admin';
  END IF;

  IF v_was_admin = v_is_admin THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_subject := OLD.id;
    v_email   := OLD.email;
    v_change  := 'admin_account_deleted';
  ELSE
    v_subject := NEW.id;
    v_email   := NEW.email;
    v_change  := CASE WHEN v_is_admin THEN 'admin_granted' ELSE 'admin_revoked' END;
  END IF;

  -- Deliberately NOT wrapped in an exception handler (see header).
  PERFORM public.send_security_alert(
    'admin',
    v_change,
    format(
      '%s for %s (%s)',
      replace(v_change, '_', ' '),
      coalesce(v_email, 'no email'),
      v_subject
    ),
    jsonb_build_object(
      'subject_user_id', v_subject,
      'subject_email', v_email,
      'operation', TG_OP,
      'old_role', CASE WHEN TG_OP <> 'INSERT' THEN OLD.raw_app_meta_data ->> 'role' END,
      'new_role', CASE WHEN TG_OP <> 'DELETE' THEN NEW.raw_app_meta_data ->> 'role' END
    )
  );

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.log_admin_role_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_admin_role_insert ON auth.users;
DROP TRIGGER IF EXISTS on_admin_role_update ON auth.users;
DROP TRIGGER IF EXISTS on_admin_role_delete ON auth.users;

-- The WHEN clauses keep the function from running on every login/token
-- refresh, which also UPDATE auth.users.
CREATE TRIGGER on_admin_role_insert
  AFTER INSERT ON auth.users
  FOR EACH ROW
  WHEN (NEW.raw_app_meta_data ->> 'role' = 'admin')
  EXECUTE FUNCTION public.log_admin_role_change();

CREATE TRIGGER on_admin_role_update
  AFTER UPDATE ON auth.users
  FOR EACH ROW
  WHEN (
    (OLD.raw_app_meta_data ->> 'role') IS DISTINCT FROM (NEW.raw_app_meta_data ->> 'role')
  )
  EXECUTE FUNCTION public.log_admin_role_change();

CREATE TRIGGER on_admin_role_delete
  AFTER DELETE ON auth.users
  FOR EACH ROW
  WHEN (OLD.raw_app_meta_data ->> 'role' = 'admin')
  EXECUTE FUNCTION public.log_admin_role_change();
