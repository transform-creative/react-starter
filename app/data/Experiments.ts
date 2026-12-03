/******************************************
 * A/B experiment tagging — reads which experiment and variant this visitor is
 * in, so analytics rows can be split by variant afterwards.
 *
 * The starter ships no router. Whatever assigns visitors (a Vercel middleware
 * serving two builds, a feature flag, a server loader) sets the `ab` cookie to
 * `<experiment-key>.<a|b>`; the app only reads it. With no cookie, nothing is
 * tagged and every row carries the default mode.
 *
 * Keep this file free of imports so a middleware can load it unbundled.
 */

/** Holds `<experiment key>.<a|b>`. Readable by the app on purpose — not HttpOnly. */
export const EXPERIMENT_COOKIE = "ab";

export type ExperimentVariant = "a" | "b";

export interface ExperimentAssignment {
  experiment: string;
  variant: ExperimentVariant;
}

// Lowercase letters, digits and hyphens only. The `.` separator is safe
// because a key can never contain one.
const KEY_PATTERN = /^[a-z0-9-]{1,40}$/;

/******************************************
 * formatExperimentCookieValue
 * The cookie value for one assignment.
 */
export function formatExperimentCookieValue(
  experiment: string,
  variant: ExperimentVariant,
): string {
  return `${experiment}.${variant}`;
}

/******************************************
 * parseExperimentCookieValue
 * Reads `<key>.<a|b>` back. A hand-edited or unknown value is null, never a
 * guess.
 */
export function parseExperimentCookieValue(
  value: string | null | undefined,
): ExperimentAssignment | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot < 1) return null;

  const experiment = value.slice(0, dot);
  const variant = value.slice(dot + 1);
  if (!KEY_PATTERN.test(experiment)) return null;
  if (variant !== "a" && variant !== "b")
    return null;

  return { experiment, variant };
}

/******************************************
 * readExperimentCookie
 * Finds the assignment in a `Cookie` request header, or in `document.cookie`,
 * which has the same shape.
 */
export function readExperimentCookie(
  cookieHeader: string | null | undefined,
): ExperimentAssignment | null {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (
      part.slice(0, eq).trim() !==
      EXPERIMENT_COOKIE
    )
      continue;
    return parseExperimentCookieValue(
      part.slice(eq + 1).trim(),
    );
  }
  return null;
}

/******************************************
 * experimentTag
 * `<experiment>:<variant>` while the visitor is in a test, otherwise null.
 * Analytics rows store this in `mode`.
 */
export function experimentTag(
  cookieHeader: string | null | undefined,
): string | null {
  const assignment =
    readExperimentCookie(cookieHeader);
  return assignment
    ? `${assignment.experiment}:${assignment.variant}`
    : null;
}
