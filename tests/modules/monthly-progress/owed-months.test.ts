import { describe, expect, it } from "vitest";
import {
  addMonths,
  MAX_OWED_MONTHS,
  owedMonths,
} from "../../../src/modules/monthly-progress/service/owed-months.js";

// Each month owes the progress finished in it: the step up from the highest progress before it to its own end.
const run = (
  ends: Record<string, number>,
  options: { paid?: number; startMonth?: string; thisMonth?: string; workOrderMinor?: number | null } = {},
) =>
  owedMonths({
    paid: options.paid ?? 0,
    startMonth: options.startMonth ?? "2026-09",
    thisMonth: options.thisMonth ?? "2026-12",
    progressAt: (month) => ends[month] ?? 0,
    workOrderMinor: options.workOrderMinor === undefined ? 1_000_000 : options.workOrderMinor,
  });

describe("owedMonths", () => {
  it("gives each month the progress finished in it, and skips a month where nothing was finished", () => {
    expect(run({ "2026-09": 0, "2026-10": 40, "2026-11": 40, "2026-12": 70 })).toEqual([
      { month: "2026-10", fromRatio: 0, toRatio: 40, dueMinor: 400_000 },
      { month: "2026-12", fromRatio: 40, toRatio: 70, dueMinor: 300_000 },
    ]);
  });

  it("starts from the progress already paid, in the month of the last payment", () => {
    // Paid up to 40% in November; 60% by the end of November, 100% now.
    expect(run({ "2026-11": 60, "2026-12": 100 }, { paid: 40, startMonth: "2026-11" })).toEqual([
      { month: "2026-11", fromRatio: 40, toRatio: 60, dueMinor: 200_000 },
      { month: "2026-12", fromRatio: 60, toRatio: 100, dueMinor: 400_000 },
    ]);
    expect(run({ "2026-11": 40, "2026-12": 40 }, { paid: 40, startMonth: "2026-11" })).toEqual([]);
  });

  it("owes nothing again for progress that fell back and came back", () => {
    expect(run({ "2026-10": 60, "2026-11": 40, "2026-12": 60 })).toEqual([
      { month: "2026-10", fromRatio: 0, toRatio: 60, dueMinor: 600_000 },
    ]);
  });

  it("owes no money without a Work Order Value, but still lists the months", () => {
    expect(run({ "2026-12": 40 }, { workOrderMinor: null })).toEqual([
      { month: "2026-12", fromRatio: 0, toRatio: 40, dueMinor: 0 },
    ]);
  });

  it("counts older unpaid work in the first month of the window", () => {
    const earliest = addMonths("2026-12", -(MAX_OWED_MONTHS - 1));
    expect(run({ [earliest]: 40, "2026-12": 40 }, { startMonth: "2020-01" })).toEqual([
      { month: earliest, fromRatio: 0, toRatio: 40, dueMinor: 400_000 },
    ]);
  });

  it("steps months across a year", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
  });
});
