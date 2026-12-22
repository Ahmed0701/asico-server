import { t } from "../i18n/index.js";
import type { LocaleCode } from "../../shared/constants/enums.js";
import { AppError } from "./AppError.js";

// The database refuses work or a payment on a stopped villa with "VILLA_WORK_STOPPED:<villa number>" (the
// villa_work_stopped_guard trigger). The driver wraps it, so it is looked for in the error's message and its causes.
// The number runs to the end of the line or to the quote the driver puts around the message (a villa number may hold
// spaces).
const MARKER = /VILLA_WORK_STOPPED:(.+?)(?:[`"']|\\n|$)/m;

/** The number of the stopped villa a database error is about; null when it is another error. */
export function stoppedVillaOf(err: unknown, depth = 0): string | null {
  if (depth > 5 || typeof err !== "object" || err === null) {
    return null;
  }
  const { message, cause, meta } = err as { message?: unknown; cause?: unknown; meta?: unknown };
  if (typeof message === "string") {
    const found = MARKER.exec(message);
    if (found) {
      return found[1]!;
    }
  }
  if (meta && typeof meta === "object") {
    const found = MARKER.exec(JSON.stringify(meta));
    if (found) {
      return found[1]!;
    }
  }
  return stoppedVillaOf(cause, depth + 1);
}

/** The 409 the client gets for it: the villa's work is stopped, so nothing can be added to it. */
export function villaWorkStoppedError(locale: LocaleCode, villaNumber: string): AppError {
  return new AppError(
    409,
    t(locale, "errors.villaWorkStopped").replace("{villa}", villaNumber),
    "VILLA_WORK_STOPPED",
  );
}
