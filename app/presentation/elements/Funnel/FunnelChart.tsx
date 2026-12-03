import { formatNumber } from "~/data/Objects";
import {
  buildFunnel,
  formatShare,
  overallConversion,
  type FunnelCount,
  type FunnelStepDef,
} from "./FunnelBL";

export interface FunnelChartProps {
  /** Ordered steps, e.g. PAYMENT_FUNNEL_STEPS from ~/data/Analytics. */
  steps: readonly FunnelStepDef[];
  /** Sessions per action, e.g. from fetchActivityFunnel. */
  counts: readonly FunnelCount[];
  title?: string;
  /** Shown instead of the bars when the first step has no sessions. */
  emptyText?: string;
}

/******************************
 * FunnelChart component
 * Conversion funnel for an admin dashboard: one full-width bar per step, sized
 * against the first step, with the count, share of the previous step and
 * drop-off. Plain CSS bars stack cleanly at phone width, unlike a chart axis.
 */
export function FunnelChart({
  steps,
  counts,
  title = "Donation funnel",
  emptyText = "No activity in this period yet.",
}: FunnelChartProps) {
  const funnel = buildFunnel(steps, counts);
  const overall = overallConversion(funnel);
  const isEmpty = (funnel[0]?.count ?? 0) === 0;

  return (
    <section
      className="col gap-10 w-100"
      aria-label={title}
    >
      <div className="row between middle wrap gap-5">
        <h3>{title}</h3>
        {!isEmpty && (
          <p>
            <strong>
              {formatShare(overall)}
            </strong>{" "}
            complete
          </p>
        )}
      </div>

      {isEmpty ? (
        <p>{emptyText}</p>
      ) : (
        <ol
          className="col gap-10 w-100"
          style={{ listStyle: "none" }}
        >
          {funnel.map((step, i) => (
            <li
              key={step.action}
              className="col gap-5 w-100"
            >
              <div className="row between middle wrap gap-5">
                <p>{step.label}</p>
                <p>
                  <strong>
                    {formatNumber(step.count)}
                  </strong>
                  {i > 0 &&
                    ` · ${formatShare(step.ofPrevious)}`}
                </p>
              </div>
              <div
                className="bar-track w-100"
                role="progressbar"
                aria-label={step.label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(
                  (step.ofFirst ?? 0) * 100,
                )}
              >
                <div
                  className="bar-fill"
                  style={{
                    width: `${(step.ofFirst ?? 0) * 100}%`,
                  }}
                />
              </div>
              {i > 0 && step.dropOff > 0 && (
                <p
                  style={{
                    fontSize: "var(--text-xsm)",
                  }}
                >
                  {formatNumber(step.dropOff)}{" "}
                  dropped off
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
