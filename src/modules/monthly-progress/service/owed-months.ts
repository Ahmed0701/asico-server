// What a villa's contractor is owed, month by month: each month pays the progress finished in it.
//
// The progress at the end of each month comes from the open works' history (the current month: as they are now). From
// the month of the villa's last payment on, every month whose end is above the progress paid so far owes the step up:
// from the highest progress before it to its own. A month where the progress did not rise (or fell back) owes nothing.

/** One month of unpaid work: the progress finished in it and what that is worth. */
export type OwedMonth = {
  // "2026-11"
  month: string;
  fromRatio: number;
  toRatio: number;
  // KWD fils; 0 without a Work Order Value.
  dueMinor: number;
};

// How far back the months go: older unpaid work counts in the first month of the window.
export const MAX_OWED_MONTHS = 24;

// One decimal, halves up.
const round1 = (value: number): number => Math.round(value * 10) / 10;

// The YYYY-MM `by` months after (or before) `month`.
export function addMonths(month: string, by: number): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (m - 1) + by;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// The progress times the Work Order Value, rounded to the fils.
const worth = (progress: number, workOrderMinor: number | null): number =>
  workOrderMinor === null || progress <= 0 ? 0 : Math.round((workOrderMinor * progress) / 100);

/**
 * The months that owe something, the oldest first. `startMonth` is the month of the last payment (or of the villa, before
 * any), kept inside the window that ends at `thisMonth`; `progressAt(month)` is the villa's progress at the end of that
 * month (now, for `thisMonth`).
 */
export function owedMonths(input: {
  paid: number;
  startMonth: string;
  thisMonth: string;
  progressAt: (month: string) => number;
  workOrderMinor: number | null;
}): OwedMonth[] {
  const earliest = addMonths(input.thisMonth, -(MAX_OWED_MONTHS - 1));
  let month = input.startMonth < earliest ? earliest : input.startMonth;
  if (month > input.thisMonth) month = input.thisMonth;
  const owed: OwedMonth[] = [];
  let high = input.paid;
  for (; month <= input.thisMonth; month = addMonths(month, 1)) {
    const progress = round1(input.progressAt(month));
    if (progress <= high) continue;
    owed.push({
      month,
      fromRatio: high,
      toRatio: progress,
      dueMinor: worth(round1(progress - high), input.workOrderMinor),
    });
    high = progress;
  }
  return owed;
}
