import { describe, expect, it, vi } from "vitest";
import { alertText, ErrorAlerts } from "../../../src/core/monitoring/errorAlerts.js";

const URL = "https://hooks.example.com/abc";

function setup(url: string | undefined = URL) {
  let now = 1_000_000;
  const sent: { url: string; body: { text: string; content: string } }[] = [];
  const send = vi.fn(async (to: string, body: string) => {
    sent.push({ url: to, body: JSON.parse(body) });
  });
  const alerts = new ErrorAlerts(url, 60_000, send, () => now, "production");
  return { alerts, sent, send, advance: (ms: number) => (now += ms) };
}

describe("error alerts", () => {
  it("sends nothing when no webhook is set", async () => {
    const { alerts, send } = setup("");
    alerts.report({ kind: "unhandled error", err: new Error("boom") });
    await alerts.flush();
    expect(alerts.enabled).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("posts one line with the error, the route and the request id, for Slack and Discord alike", async () => {
    const { alerts, sent } = setup();
    alerts.report({
      kind: "unhandled error",
      err: new TypeError("x is undefined"),
      requestId: "req-1",
      method: "GET",
      path: "/api/v1/store/items",
    });
    await alerts.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(URL);
    expect(sent[0]!.body.text).toBe(
      "[asico-server production] unhandled error: TypeError: x is undefined (GET /api/v1/store/items, request req-1)",
    );
    expect(sent[0]!.body.content).toBe(sent[0]!.body.text);
  });

  it("sends at most one alert per interval, and the next one counts the errors in between", async () => {
    const { alerts, sent, advance } = setup();
    alerts.report({ kind: "unhandled error", err: new Error("first") });
    for (let i = 0; i < 5; i++) alerts.report({ kind: "unhandled error", err: new Error("again") });
    advance(59_000);
    alerts.report({ kind: "unhandled error", err: new Error("still inside") });
    advance(2_000);
    alerts.report({ kind: "uncaught exception", err: new Error("later") });
    await alerts.flush();
    expect(sent.map((s) => s.body.text)).toEqual([
      "[asico-server production] unhandled error: Error: first",
      "[asico-server production] uncaught exception: Error: later [+6 more since the last alert]",
    ]);
  });

  it("never throws when the webhook fails", async () => {
    const send = vi.fn(async () => {
      throw new Error("webhook answered 500");
    });
    const alerts = new ErrorAlerts(URL, 60_000, send, () => 0, "production");
    expect(() => alerts.report({ kind: "unhandled error", err: new Error("boom") })).not.toThrow();
    await expect(alerts.flush()).resolves.toBeUndefined();
  });

  it("drops the query string, cuts a long message, and names a thrown value that is not an error", () => {
    const long = "y".repeat(400);
    const text = alertText(
      { kind: "unhandled error", err: new Error(long), method: "GET", path: "/a?token=secret" },
      0,
      "production",
    );
    expect(text).not.toContain("secret");
    expect(text).toContain("(GET /a)");
    expect(text.length).toBeLessThan(400);
    expect(alertText({ kind: "unhandled rejection", err: { a: 1 } }, 0, "test")).toBe(
      "[asico-server test] unhandled rejection: non-error value thrown",
    );
  });
});
