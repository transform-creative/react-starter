import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
} from "vitest";
import type { Session } from "@supabase/supabase-js";

const insertLog = vi.fn();
vi.mock("~/database/Auth", () => ({
  insertLog: (...args: unknown[]) =>
    insertLog(...args),
}));

import {
  ACTIVITY_MODE_DEFAULT,
  PAYMENT_ACTION,
  PAYMENT_ACTION_LABELS,
  PAYMENT_EVENT_TYPE,
  PAYMENT_FUNNEL_STEPS,
  activityMode,
  getTrackingIds,
  logPaymentActivity,
  readAllowedSource,
  resetTrackingIdsForTest,
} from "./Analytics";

/******************************
 * In-memory Storage — jsdom's can be a bare object, and tests need to control it
 */
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) =>
      void data.set(k, String(v)),
  };
}

beforeEach(() => {
  insertLog.mockReset();
  resetTrackingIdsForTest();
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal(
    "sessionStorage",
    memoryStorage(),
  );
  document.cookie = "ab=; max-age=0";
});

describe("getTrackingIds", () => {
  it("creates ids once and reuses them from storage", () => {
    const first = getTrackingIds();
    expect(first.visitor_id).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    expect(first.session_id).not.toBe(
      first.visitor_id,
    );

    resetTrackingIdsForTest();
    expect(getTrackingIds()).toEqual(first);
  });

  it("falls back to in-memory ids when storage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    const ids = getTrackingIds();
    expect(ids.visitor_id).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});

describe("activityMode", () => {
  it("is the default outside a test", () => {
    expect(activityMode()).toBe(
      ACTIVITY_MODE_DEFAULT,
    );
  });

  it("reads the experiment cookie", () => {
    document.cookie = "ab=new-hero.b";
    expect(activityMode()).toBe("new-hero:b");
  });
});

describe("logPaymentActivity", () => {
  const context = {
    session: {
      user: { id: "user-1" },
    } as unknown as Session,
    brandConfig: { origin_site: "starter" },
  };

  it("writes a flat row with the actor block", () => {
    logPaymentActivity(
      PAYMENT_ACTION.STEPPER_OPEN,
      context,
      {
        open_source: "navbar",
        amount_cents: 2500,
      },
    );

    expect(insertLog).toHaveBeenCalledTimes(1);
    const [eventType, severity, meta] =
      insertLog.mock.calls[0];
    expect(eventType).toBe(PAYMENT_EVENT_TYPE);
    expect(severity).toBe("info");
    expect(meta).toMatchObject({
      action: "stepper.open",
      open_source: "navbar",
      amount_cents: 2500,
      user_id: "user-1",
      origin_site: "starter",
      mode: ACTIVITY_MODE_DEFAULT,
      page_url: "/",
    });
    expect(meta.session_id).toBeTruthy();
    expect(meta.visitor_id).toBeTruthy();
  });

  it("does not let extra fields overwrite the action or ids", () => {
    logPaymentActivity(
      PAYMENT_ACTION.PAYMENT_SUCCESS,
      null,
      {
        action: "forged",
        session_id: "forged",
      } as unknown as Parameters<
        typeof logPaymentActivity
      >[2],
    );
    const meta = insertLog.mock.calls[0][2];
    expect(meta.action).toBe("payment.success");
    expect(meta.session_id).not.toBe("forged");
    expect(meta.user_id).toBeNull();
  });

  it("never throws when the log write rejects or throws", async () => {
    insertLog.mockRejectedValueOnce(
      new Error("offline"),
    );
    expect(() =>
      logPaymentActivity(
        PAYMENT_ACTION.STEPPER_CLOSE,
        null,
      ),
    ).not.toThrow();

    insertLog.mockImplementationOnce(() => {
      throw new Error("sync");
    });
    expect(() =>
      logPaymentActivity(
        PAYMENT_ACTION.STEPPER_CLOSE,
        null,
      ),
    ).not.toThrow();
  });
});

describe("readAllowedSource", () => {
  const allowed = ["newsletter", "qr"];

  it("returns an allow-listed value", () => {
    expect(
      readAllowedSource(
        new URLSearchParams("src=qr"),
        allowed,
      ),
    ).toBe("qr");
  });

  it("ignores anything off the list", () => {
    expect(
      readAllowedSource(
        new URLSearchParams("src=<script>"),
        allowed,
      ),
    ).toBeNull();
    expect(
      readAllowedSource(
        new URLSearchParams(""),
        allowed,
      ),
    ).toBeNull();
  });

  it("reads a custom param", () => {
    expect(
      readAllowedSource(
        new URLSearchParams(
          "utm_source=newsletter",
        ),
        allowed,
        "utm_source",
      ),
    ).toBe("newsletter");
  });
});

describe("PAYMENT_FUNNEL_STEPS", () => {
  it("is labelled and ends at payment success", () => {
    for (const step of PAYMENT_FUNNEL_STEPS)
      expect(step.label).toBe(
        PAYMENT_ACTION_LABELS[step.action],
      );
    expect(
      PAYMENT_FUNNEL_STEPS.at(-1)?.action,
    ).toBe(PAYMENT_ACTION.PAYMENT_SUCCESS);
  });
});
