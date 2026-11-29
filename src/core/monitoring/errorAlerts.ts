import { env } from "../config/env.js";
import { logger } from "../config/logger.js";

// Error alerts: a 500 or a crash is posted to a chat webhook (Slack, Discord, Mattermost, Google Chat, or any service that
// takes a JSON POST), so someone hears of it without reading the logs. Off unless ERROR_ALERT_WEBHOOK_URL is set.
//
//   * At most one alert per ERROR_ALERT_INTERVAL_SECONDS: the ones in between are counted, and the next alert says how many,
//     so a storm of errors sends one message, not thousands.
//   * The message holds the error's name and message, the request id, method and path; never a body, a header, a query
//     string or a stack (the request id finds the full log line).
//   * Sending never throws and never holds up the response: a webhook that is down is logged at warn and forgotten.

export type ErrorAlert = {
  kind: "unhandled error" | "unhandled rejection" | "uncaught exception";
  err: unknown;
  requestId?: string;
  method?: string;
  // The path without its query string (a query can hold a search term or a token).
  path?: string;
};

type Sender = (url: string, body: string) => Promise<void>;

const MAX_MESSAGE = 300;

async function post(url: string, body: string): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`webhook answered ${res.status}`);
}

function describe(err: unknown): string {
  const text =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === "string"
        ? err
        : "non-error value thrown";
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}...` : text;
}

export function alertText(alert: ErrorAlert, suppressed: number, environment: string): string {
  const where = [
    alert.method && alert.path ? `${alert.method} ${alert.path.split("?")[0]}` : null,
    alert.requestId ? `request ${alert.requestId}` : null,
  ].filter(Boolean);
  return [
    `[asico-server ${environment}] ${alert.kind}: ${describe(alert.err)}`,
    where.length > 0 ? ` (${where.join(", ")})` : "",
    suppressed > 0 ? ` [+${suppressed} more since the last alert]` : "",
  ].join("");
}

export class ErrorAlerts {
  private lastSentAt: number | null = null;
  private suppressed = 0;
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly url: string | undefined = env.ERROR_ALERT_WEBHOOK_URL,
    private readonly intervalMs: number = env.ERROR_ALERT_INTERVAL_SECONDS * 1000,
    private readonly send: Sender = post,
    private readonly now: () => number = Date.now,
    private readonly environment: string = env.NODE_ENV,
  ) {}

  get enabled(): boolean {
    return Boolean(this.url);
  }

  // Queues the alert (or counts it, inside the interval). Never throws.
  report(alert: ErrorAlert): void {
    if (!this.url) return;
    const at = this.now();
    if (this.lastSentAt !== null && at - this.lastSentAt < this.intervalMs) {
      this.suppressed += 1;
      return;
    }
    this.lastSentAt = at;
    const text = alertText(alert, this.suppressed, this.environment);
    this.suppressed = 0;
    // `text` for Slack, Mattermost and Google Chat; `content` for Discord.
    const body = JSON.stringify({ text, content: text });
    const url = this.url;
    this.pending = this.pending
      .then(() => this.send(url, body))
      .catch((err: unknown) => {
        logger.warn({ err: describe(err) }, "error alert not sent");
      });
  }

  // Waits for the alerts already queued (a crash waits for its alert before the process exits).
  flush(): Promise<void> {
    return this.pending;
  }
}

export const errorAlerts = new ErrorAlerts();
