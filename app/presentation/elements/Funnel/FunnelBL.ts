/******************************************
 * Funnel maths, kept out of the component so it can be tested without a DOM.
 */

export interface FunnelStepDef {
  /** The analytics action that marks a session as reaching this step. */
  action: string;
  label: string;
}

export interface FunnelCount {
  action: string;
  sessions: number;
}

export interface FunnelStep extends FunnelStepDef {
  count: number;
  /** Share of the first step, 0–1. Null when the first step is empty. */
  ofFirst: number | null;
  /** Share of the step before, 0–1. Null on the first step or after an empty one. */
  ofPrevious: number | null;
  /** Sessions lost since the step before. Never negative. */
  dropOff: number;
}

/******************************************
 * buildFunnel
 * Lines up action counts against an ordered list of steps. A step with no row
 * counts as zero. Counts are taken as they come — a later step can exceed an
 * earlier one (a payment completed in a session whose open was never logged),
 * so shares are clamped to 1 for display but the raw count is kept.
 */
export function buildFunnel(
  steps: readonly FunnelStepDef[],
  counts: readonly FunnelCount[],
): FunnelStep[] {
  const byAction = new Map<string, number>();
  for (const row of counts) {
    byAction.set(
      row.action,
      (byAction.get(row.action) ?? 0) +
        (Number(row.sessions) || 0),
    );
  }

  const first =
    byAction.get(steps[0]?.action ?? "") ?? 0;
  let previous: number | null = null;

  return steps.map((step) => {
    const count = byAction.get(step.action) ?? 0;
    const result: FunnelStep = {
      ...step,
      count,
      ofFirst:
        first > 0
          ? Math.min(count / first, 1)
          : null,
      ofPrevious:
        previous && previous > 0
          ? Math.min(count / previous, 1)
          : null,
      dropOff:
        previous === null
          ? 0
          : Math.max(previous - count, 0),
    };
    previous = count;
    return result;
  });
}

/******************************************
 * overallConversion
 * Last step as a share of the first, 0–1, or null when there's nothing to
 * divide by.
 */
export function overallConversion(
  funnel: readonly FunnelStep[],
): number | null {
  if (funnel.length < 2) return null;
  return funnel[funnel.length - 1].ofFirst;
}

/******************************************
 * formatShare
 * A 0–1 share as a whole-number percentage, or an en dash when unknown.
 */
export function formatShare(
  share: number | null,
): string {
  if (share === null || !Number.isFinite(share))
    return "–";
  return `${Math.round(share * 100)}%`;
}
