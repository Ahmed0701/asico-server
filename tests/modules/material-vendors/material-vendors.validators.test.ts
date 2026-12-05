import { describe, expect, it } from "vitest";
import { putVillaVendorsSchema } from "../../../src/modules/material-vendors/validators/material-vendors.validators.js";

describe("putVillaVendorsSchema finishing fittings", () => {
  it("takes BY_OWNER, BY_COMPANY or null alone", () => {
    for (const value of ["BY_OWNER", "BY_COMPANY", null]) {
      expect(putVillaVendorsSchema.safeParse({ finishingFittings: value }).success, String(value)).toBe(true);
    }
  });

  it("refuses any other value with its own message", () => {
    const result = putVillaVendorsSchema.safeParse({ finishingFittings: "BY_CONTRACTOR" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("validation.finishingFittingsInvalid");
  });
});
