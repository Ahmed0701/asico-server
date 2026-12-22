import { describe, expect, it } from "vitest";
import { stoppedVillaOf, villaWorkStoppedError } from "../../../src/core/errors/villaWorkStopped.js";

describe("a database error about a stopped villa", () => {
  it("names the villa, however the driver wraps the message", () => {
    expect(stoppedVillaOf(new Error("VILLA_WORK_STOPPED:V-1"))).toBe("V-1");
    expect(stoppedVillaOf(new Error("Raw query failed: `VILLA_WORK_STOPPED:V-12`"))).toBe("V-12");
    expect(stoppedVillaOf({ message: "x", cause: new Error('ERROR: "VILLA_WORK_STOPPED:Villa 7 A"') })).toBe(
      "Villa 7 A",
    );
    expect(stoppedVillaOf({ message: "x", meta: { message: "VILLA_WORK_STOPPED:V-3\nCONTEXT: ..." } })).toBe(
      "V-3",
    );
  });

  it("is null for any other error", () => {
    expect(stoppedVillaOf(new Error("Unique constraint failed"))).toBeNull();
    expect(stoppedVillaOf(null)).toBeNull();
    expect(stoppedVillaOf("VILLA_WORK_STOPPED:V-1")).toBeNull();
  });

  it("becomes a 409 VILLA_WORK_STOPPED that names the villa", () => {
    const err = villaWorkStoppedError("ar", "V-9");
    expect(err.statusCode).toBe(409);
    expect(err.code).toBe("VILLA_WORK_STOPPED");
    expect(err.message).toContain("V-9");
    expect(err.message).not.toContain("{villa}");
  });
});
