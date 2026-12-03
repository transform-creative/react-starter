import { describe, it, expect } from "vitest";
import {
  render,
  screen,
} from "@testing-library/react";
import { FunnelChart } from "./FunnelChart";

const STEPS = [
  { action: "open", label: "Opened form" },
  { action: "paid", label: "Paid" },
];

/******************************
 * FunnelChart — renders steps, conversion and the empty state
 */
describe("FunnelChart", () => {
  it("renders each step with its count and overall conversion", () => {
    render(
      <FunnelChart
        steps={STEPS}
        counts={[
          { action: "open", sessions: 1200 },
          { action: "paid", sessions: 300 },
        ]}
      />,
    );
    expect(
      screen.getByText("Opened form"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("1,200"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("900 dropped off"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("25%"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", {
        name: "Paid",
      }),
    ).toHaveAttribute("aria-valuenow", "25");
  });

  it("shows the empty text when nothing was logged", () => {
    render(
      <FunnelChart
        steps={STEPS}
        counts={[]}
        emptyText="Nothing yet"
      />,
    );
    expect(
      screen.getByText("Nothing yet"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("progressbar"),
    ).toBeNull();
  });
});
