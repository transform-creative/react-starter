import { supabase } from "./SupabaseClient";
import { logError } from "./Auth";

/******************************
 * Fetch.tsx
 * All SELECT queries live here. Components must NEVER call `supabase.from(...)`
 * directly — wrap every query in a function exported from this file so query
 * shapes can be audited in one place and so RLS errors land in `logError()`.
 *
 * Example:
 *
 *   export async function fetchProfile(id: string) {
 *     const { data, error } = await supabase
 *       .from("profiles")
 *       .select("*")
 *       .eq("id", id)
 *       .maybeSingle();
 *     if (error) {
 *       logError(error, ["fetchProfile"]);
 *       throw error;
 *     }
 *     return data;
 *   }
 */

export interface FunnelActionCount {
  action: string;
  sessions: number;
  visitors: number;
}

/******************************
 * fetchActivityFunnel
 * Distinct sessions and visitors per analytics action in [from, to), via the
 * admin-only `get_activity_funnel` RPC (app/setup/SqlFunctions). Feed the
 * result to `buildFunnel` / `<FunnelChart>`.
 * @param eventType e.g. PAYMENT_EVENT_TYPE from ~/data/Analytics
 * @param from ISO timestamp, inclusive
 * @param to ISO timestamp, exclusive
 */
export async function fetchActivityFunnel(
  eventType: string,
  from: string,
  to: string,
): Promise<FunnelActionCount[]> {
  const { data, error } = await supabase.rpc(
    "get_activity_funnel",
    {
      p_event_type: eventType,
      p_from: from,
      p_to: to,
    },
  );
  if (error) {
    logError(error, ["fetchActivityFunnel"]);
    throw error;
  }
  return (
    (data ?? []) as FunnelActionCount[]
  ).map((row) => ({
    action: row.action,
    sessions: Number(row.sessions) || 0,
    visitors: Number(row.visitors) || 0,
  }));
}
