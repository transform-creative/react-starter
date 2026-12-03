import { DateTime } from "luxon";
import type { Session } from "@supabase/supabase-js";
import { experimentTag } from "~/data/Experiments";
import { insertLog } from "~/database/Auth";

/******************************************
 * First-party product analytics, written to `audit_logs` through the existing
 * `insert-logs` edge function. No third-party tracker, no cookie banner: ids are
 * random UUIDs in first-party storage and nothing personal is recorded.
 *
 * Every row carries a `visitor_id` (localStorage, survives visits) and a
 * `session_id` (sessionStorage, one tab visit), so a funnel can be counted per
 * session and joined across visits.
 *
 * Nothing is written in development: `insertLog` only `console.info`s there,
 * so an empty `audit_logs` in dev is expected.
 */

/** `audit_logs.event_type` for donation/checkout funnel rows. Keep stable — queries filter on it. */
export const PAYMENT_EVENT_TYPE =
  "payment_activity";

/** `mode` for a visitor who isn't in an A/B test (see `~/data/Experiments`). */
export const ACTIVITY_MODE_DEFAULT = "default";

const VISITOR_KEY = "tc_visitor_id";
const SESSION_KEY = "tc_session_id";

/**
 * Stable action codes for funnel events. Use these at call sites, never
 * free text, so queries stay reliable.
 */
export const PAYMENT_ACTION = {
  STEPPER_OPEN: "stepper.open",
  STEPPER_STEP_CHANGE: "stepper.step_change",
  /** Left the amount step with a valid amount. */
  STEPPER_AMOUNT_SUBMIT: "stepper.amount_submit",
  STEPPER_FREQ_CHANGE: "stepper.freq_change",
  STEPPER_COVERAGE_TOGGLE:
    "stepper.coverage_toggle",
  /** Submitted their details and reached the card form. */
  STEPPER_IDENTITY_SUBMIT:
    "stepper.identity_submit",
  STEPPER_CLOSE: "stepper.close",
  PAYMENT_SUCCESS: "payment.success",
} as const;

export type PaymentAction =
  (typeof PAYMENT_ACTION)[keyof typeof PAYMENT_ACTION];

/** Readable labels for admin views. Fall back to the raw code for anything unlisted. */
export const PAYMENT_ACTION_LABELS: Record<
  string,
  string
> = {
  [PAYMENT_ACTION.STEPPER_OPEN]:
    "Opened donation form",
  [PAYMENT_ACTION.STEPPER_STEP_CHANGE]:
    "Changed step",
  [PAYMENT_ACTION.STEPPER_AMOUNT_SUBMIT]:
    "Chose an amount",
  [PAYMENT_ACTION.STEPPER_FREQ_CHANGE]:
    "Changed frequency",
  [PAYMENT_ACTION.STEPPER_COVERAGE_TOGGLE]:
    "Toggled fee coverage",
  [PAYMENT_ACTION.STEPPER_IDENTITY_SUBMIT]:
    "Reached card form",
  [PAYMENT_ACTION.STEPPER_CLOSE]:
    "Closed donation form",
  [PAYMENT_ACTION.PAYMENT_SUCCESS]:
    "Payment completed",
};

/**
 * The default donation funnel, in order. Each step is one action; a session
 * counts toward a step if it logged that action at least once. Pass to
 * `buildFunnel` / `<FunnelChart>`.
 */
export const PAYMENT_FUNNEL_STEPS: readonly {
  action: string;
  label: string;
}[] = [
  PAYMENT_ACTION.STEPPER_OPEN,
  PAYMENT_ACTION.STEPPER_AMOUNT_SUBMIT,
  PAYMENT_ACTION.STEPPER_IDENTITY_SUBMIT,
  PAYMENT_ACTION.PAYMENT_SUCCESS,
].map((action) => ({
  action,
  label: PAYMENT_ACTION_LABELS[action],
}));

export interface TrackingIds {
  visitor_id: string;
  session_id: string;
}

/** The slice of shared context analytics needs. Null when logging outside the outlet. */
export type ActivityContext = {
  session: Session | null;
  brandConfig: { origin_site: string };
} | null;

/**
 * Per-event fields beyond the actor block. Flat, so the GIN index on
 * `audit_logs.metadata` can query inside it.
 */
export interface PaymentActivityExtra {
  from_step?: number;
  to_step?: number;
  /** Minor units of `currency`, not dollars. */
  amount_cents?: number;
  currency?: string;
  freq?: string | null;
  coverage_selected?: boolean;
  is_order?: boolean;
  /** Which button/location opened the stepper — a short stable code like `navbar`. */
  open_source?: string;
  page_url?: string | null;
}

let cachedIds: TrackingIds | null = null;

/********************************************
 * getTrackingIds
 * A persistent visitor id (localStorage) and a per-tab-visit session id
 * (sessionStorage), created on first use. SSR-safe: empty strings with no
 * `window`. Memoised for the life of the page.
 */
export function getTrackingIds(): TrackingIds {
  if (cachedIds) return cachedIds;
  if (typeof window === "undefined") {
    return { visitor_id: "", session_id: "" };
  }

  cachedIds = {
    visitor_id: readOrCreate(
      () => window.localStorage,
      VISITOR_KEY,
    ),
    session_id: readOrCreate(
      () => window.sessionStorage,
      SESSION_KEY,
    ),
  };
  return cachedIds;
}

/** Test-only: forget the memoised ids. */
export function resetTrackingIdsForTest() {
  cachedIds = null;
}

/********************************************
 * readOrCreate
 * Reads an id from storage, creating one if absent. Storage can be missing or
 * throw (private mode, blocked site data) — then an in-memory id keeps this
 * page load internally consistent.
 */
function readOrCreate(
  getStore: () => Storage,
  key: string,
): string {
  try {
    const store = getStore();
    const existing = store.getItem(key);
    if (existing) return existing;
    const id = crypto.randomUUID();
    store.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/********************************************
 * activityMode
 * The experiment and variant this visitor is in, or the default.
 */
export function activityMode(): string {
  if (typeof document === "undefined")
    return ACTIVITY_MODE_DEFAULT;
  return (
    experimentTag(document.cookie) ??
    ACTIVITY_MODE_DEFAULT
  );
}

/********************************************
 * logPaymentActivity
 * Fire-and-forget funnel logging. Never awaited and never throws into the UI —
 * a failed log must not break a donation.
 * @param action One of PAYMENT_ACTION
 * @param context Shared context (for user id + brand), or null outside the outlet
 * @param extra Per-event fields (steps, amounts, source)
 */
export function logPaymentActivity(
  action: PaymentAction,
  context: ActivityContext,
  extra: PaymentActivityExtra = {},
) {
  try {
    const { visitor_id, session_id } =
      getTrackingIds();
    const meta = {
      ...extra,
      action,
      visitor_id,
      session_id,
      user_id: context?.session?.user.id ?? null,
      origin_site:
        context?.brandConfig.origin_site ?? null,
      mode: activityMode(),
      page_url:
        extra.page_url ??
        (typeof window === "undefined"
          ? null
          : window.location.pathname),
      ts: DateTime.now().toISO(),
    };
    void Promise.resolve(
      insertLog(PAYMENT_EVENT_TYPE, "info", meta),
    ).catch(() => {});
  } catch {
    // Analytics must never break the page.
  }
}

/********************************************
 * readAllowedSource
 * Reads an attribution param (e.g. `?src=newsletter`) only when it is on the
 * allow-list, so a hand-typed or guessed value logs nothing.
 */
export function readAllowedSource(
  params: URLSearchParams,
  allowed: readonly string[],
  param = "src",
): string | null {
  const value = params.get(param);
  return value && allowed.includes(value)
    ? value
    : null;
}
