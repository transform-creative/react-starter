-- Funnel counts for the admin dashboard: distinct sessions and visitors per
-- analytics action in a time window. Reads the rows `logPaymentActivity`
-- (app/data/Analytics.ts) writes to audit_logs via the insert-logs function.
--
-- Admin-only: audit_logs has RLS with no SELECT policy, so this SECURITY
-- DEFINER function is the only read path, and it checks is_admin() itself.
-- Requires create_audit_logs.sql and is_admin.sql.

CREATE INDEX IF NOT EXISTS idx_audit_logs_event_type_ts
  ON public.audit_logs (event_type, timestamp DESC);

CREATE OR REPLACE FUNCTION public.get_activity_funnel(
  p_event_type text,
  p_from timestamptz,
  p_to timestamptz
)
RETURNS TABLE (action text, sessions bigint, visitors bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    l.metadata ->> 'action',
    count(DISTINCT l.metadata ->> 'session_id'),
    count(DISTINCT l.metadata ->> 'visitor_id')
  FROM public.audit_logs AS l
  WHERE l.event_type = p_event_type
    AND l.timestamp >= p_from
    AND l.timestamp < p_to
    AND l.metadata ? 'action'
  GROUP BY 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_activity_funnel(text, timestamptz, timestamptz)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_activity_funnel(text, timestamptz, timestamptz)
  TO authenticated;

--TESTING
--select * from public.get_activity_funnel('payment_activity', now() - interval '30 days', now());
