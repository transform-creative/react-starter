import { describe, it, expect } from "vitest";
import {
  experimentTag,
  formatExperimentCookieValue,
  parseExperimentCookieValue,
  readExperimentCookie,
} from "./Experiments";

/******************************
 * Experiments — cookie format round-trip and rejection of anything malformed
 */
describe("parseExperimentCookieValue", () => {
  it("round-trips a formatted value", () => {
    const value = formatExperimentCookieValue(
      "new-hero",
      "b",
    );
    expect(
      parseExperimentCookieValue(value),
    ).toEqual({
      experiment: "new-hero",
      variant: "b",
    });
  });

  it.each([
    [null],
    [""],
    ["new-hero"],
    [".a"],
    ["new-hero.c"],
    ["New_Hero.a"],
    [`${"x".repeat(41)}.a`],
  ])("rejects %s", (value) => {
    expect(
      parseExperimentCookieValue(value),
    ).toBeNull();
  });
});

describe("readExperimentCookie", () => {
  it("finds the ab cookie among others", () => {
    expect(
      readExperimentCookie(
        "foo=1; ab=checkout-copy.a; bar=2",
      ),
    ).toEqual({
      experiment: "checkout-copy",
      variant: "a",
    });
  });

  it("ignores cookies whose name merely contains 'ab'", () => {
    expect(
      readExperimentCookie("tab=x.a; abc=y.b"),
    ).toBeNull();
  });

  it("returns null with no cookie header", () => {
    expect(
      readExperimentCookie(undefined),
    ).toBeNull();
  });
});

describe("experimentTag", () => {
  it("tags a visitor in a test", () => {
    expect(experimentTag("ab=new-hero.b")).toBe(
      "new-hero:b",
    );
  });

  it("is null outside a test", () => {
    expect(experimentTag("foo=bar")).toBeNull();
  });
});
