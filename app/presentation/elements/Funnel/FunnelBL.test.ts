import { describe, it, expect } from "vitest";
import {
  buildFunnel,
  formatShare,
  overallConversion,
} from "./FunnelBL";

const STEPS = [
  { action: "open", label: "Opened" },
  { action: "amount", label: "Amount" },
  { action: "paid", label: "Paid" },
];

/******************************
 * buildFunnel — shares, drop-off, and the awkward inputs
 */
describe("buildFunnel", () => {
  it("computes shares and drop-off per step", () => {
    const funnel = buildFunnel(STEPS, [
      { action: "open", sessions: 200 },
      { action: "amount", sessions: 50 },
      { action: "paid", sessions: 10 },
    ]);
    expect(funnel.map((s) => s.count)).toEqual([
      200, 50, 10,
    ]);
    expect(funnel[1].ofFirst).toBe(0.25);
    expect(funnel[2].ofPrevious).toBe(0.2);
    expect(funnel.map((s) => s.dropOff)).toEqual([
      0, 150, 40,
    ]);
    expect(overallConversion(funnel)).toBe(0.05);
  });

  it("treats a missing action as zero and ignores unknown ones", () => {
    const funnel = buildFunnel(STEPS, [
      { action: "open", sessions: 10 },
      { action: "stepper.close", sessions: 99 },
    ]);
    expect(funnel.map((s) => s.count)).toEqual([
      10, 0, 0,
    ]);
    expect(funnel[2].ofPrevious).toBeNull();
  });

  it("clamps shares when a later step outnumbers an earlier one", () => {
    const funnel = buildFunnel(STEPS, [
      { action: "open", sessions: 4 },
      { action: "amount", sessions: 6 },
    ]);
    expect(funnel[1].ofFirst).toBe(1);
    expect(funnel[1].count).toBe(6);
    expect(funnel[1].dropOff).toBe(0);
  });

  it("has no shares when the first step is empty", () => {
    const funnel = buildFunnel(STEPS, []);
    expect(
      funnel.every((s) => s.ofFirst === null),
    ).toBe(true);
    expect(overallConversion(funnel)).toBeNull();
  });

  it("sums duplicate rows and coerces string counts from the RPC", () => {
    const funnel = buildFunnel(STEPS, [
      {
        action: "open",
        sessions: "3" as unknown as number,
      },
      { action: "open", sessions: 2 },
    ]);
    expect(funnel[0].count).toBe(5);
  });
});

describe("formatShare", () => {
  it("formats a share as a percentage", () => {
    expect(formatShare(0.256)).toBe("26%");
  });

  it("shows a dash when unknown", () => {
    expect(formatShare(null)).toBe("–");
    expect(formatShare(NaN)).toBe("–");
  });
});
