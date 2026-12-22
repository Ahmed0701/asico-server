import type { PageMeta } from "../../../shared/query/pagination.js";

export const MONTHLY_PROGRESS_SORT_FIELDS = ["villaNumber", "current", "unpaid", "due"] as const;
export type MonthlyProgressSortField = (typeof MONTHLY_PROGRESS_SORT_FIELDS)[number];

export function isMonthlyProgressSortField(value: string): value is MonthlyProgressSortField {
  return (MONTHLY_PROGRESS_SORT_FIELDS as readonly string[]).includes(value);
}

export type MonthlyProgressSort = { field: MonthlyProgressSortField; direction: "asc" | "desc" };

// A payment to a villa's contractor for its progress. `ratio` is the progress paid up to (0 to 100, one decimal).
export type ProgressPaymentDto = {
  id: string;
  ratio: number;
  amountMinor: number;
  workOrderMinor: number;
  paidAt: string;
  contractor: { id: string; name: string } | null;
  paidBy: { id: string; name: string } | null;
  // Entered by hand (a payment made before the system).
  manual: boolean;
  note: string | null;
  // The month whose finished work it paid for ("2026-11"); null for older and hand-entered payments.
  workMonth: string | null;
};

// One month a villa's contractor is owed for: the progress finished in it (from the progress paid before it up to the
// progress at the end of the month, or now for the current month) and what that is worth, KWD fils.
export type OwedMonthDto = { month: string; fromRatio: number; toRatio: number; dueMinor: number };

// One payment in a villa's payment history: also the progress it was paid from (the payment before it's, 0 for the
// first).
export type VillaPaymentHistoryItemDto = ProgressPaymentDto & { fromRatio: number };

// A villa's payments together, and where the villa stands now.
export type VillaPaymentHistorySummaryDto = {
  count: number;
  // KWD fils, every payment together.
  totalPaidMinor: number;
  // The progress paid up to (the latest payment's), 0 without one.
  paidProgress: number;
  currentProgress: number;
  // The progress not paid yet, all months together.
  unpaidProgress: number;
  // KWD fils; null when not entered on the Villa Budget.
  workOrderMinor: number | null;
  // What the contractor is owed, all months together, KWD fils.
  dueMinor: number;
  // What is owed month by month, the oldest first: each is paid on its own, in order.
  months: OwedMonthDto[];
};

export type VillaPaymentHistoryDto = {
  villaNumber: string;
  items: VillaPaymentHistoryItemDto[];
  summary: VillaPaymentHistorySummaryDto;
};

// One villa on the Monthly Payments page: its progress now and when its open works last changed, its last payment, and
// what its contractor is owed month by month: each month the progress finished in it, times the Work Order Value.
export type MonthlyProgressItemDto = {
  villa: { id: string; villaNumber: string; location: string };
  contractor: { id: string; name: string } | null;
  // 0 to 100, one decimal, from the villa's open works as they are now.
  currentProgress: number;
  // When one of its open works last changed; null when it has none.
  lastUpdatedAt: string | null;
  lastPayment: ProgressPaymentDto | null;
  // The progress paid up to (the last payment's), 0 without one.
  paidProgress: number;
  // The progress not paid yet, all owed months together: the last owed month's progress minus paid; 0 when none.
  unpaidProgress: number;
  // The villa's Work Order Value, KWD fils; null when not entered on its Villa Budget.
  workOrderMinor: number | null;
  // What the contractor is owed, all months together, KWD fils; 0 without a Work Order Value.
  dueMinor: number;
  // What is owed month by month, the oldest first: each is paid on its own, in order.
  months: OwedMonthDto[];
  // The villa's work is stopped: nothing can be paid on it until it is started again (409 VILLA_WORK_STOPPED).
  workStopped: boolean;
};

// The Done Payments page: the months with payments (the latest first), and one month's payments grouped by
// contractor (by name; the villas with no contractor last), each group by villa number.
export type DonePaymentMonthDto = { month: string; count: number; totalMinor: number };

export type DonePaymentDto = {
  id: string;
  villa: { id: string; villaNumber: string; location: string };
  // The progress it covered: from the villa's payment before it, up to its own.
  fromRatio: number;
  ratio: number;
  amountMinor: number;
  workOrderMinor: number;
  paidAt: string;
  paidBy: { id: string; name: string } | null;
  manual: boolean;
  note: string | null;
};

export type DonePaymentGroupDto = {
  contractor: { id: string; name: string } | null;
  count: number;
  totalMinor: number;
  payments: DonePaymentDto[];
};

export type DonePaymentsDto = {
  months: DonePaymentMonthDto[];
  // The month shown ("2026-12"); null when no payment was ever made.
  month: string | null;
  totalMinor: number;
  groups: DonePaymentGroupDto[];
};

// One contractor: its villas with something owed, and the total.
export type MonthlyContractorDueDto = {
  contractor: { id: string; name: string } | null;
  villaCount: number;
  dueMinor: number;
};

// Across every villa the filters match (not only this page).
export type MonthlyProgressSummaryDto = {
  villaCount: number;
  // Villas with unpaid progress, and what is owed for them all together.
  owedCount: number;
  totalDueMinor: number;
  // Villas with unpaid progress but no Work Order Value: nothing can be worked out for them until it is entered.
  missingWorkOrderCount: number;
  // Each contractor with something owed, the most first (the villas without a contractor together, last).
  contractors: MonthlyContractorDueDto[];
};

// One villa in a month of the owed-by-month view: the progress finished in that month and what it is worth.
export type OwedByMonthRowDto = {
  villa: { id: string; villaNumber: string; location: string };
  contractor: { id: string; name: string } | null;
  fromRatio: number;
  toRatio: number;
  // KWD fils; 0 without a Work Order Value.
  dueMinor: number;
  // KWD fils; null when not entered on the Villa Budget.
  workOrderMinor: number | null;
  // The villa's oldest owed month, on a villa whose work is not stopped: the one paying the villa pays now (the later
  // ones wait for it).
  payableNow: boolean;
  // The villa's work is stopped: none of its months can be paid until it is started again.
  workStopped: boolean;
};

// One work month of what is owed: its villas (by villa number) and their total.
export type OwedMonthGroupDto = {
  month: string;
  villaCount: number;
  dueMinor: number;
  rows: OwedByMonthRowDto[];
};

export type OwedByMonthDto = {
  // The months with something owed, the oldest first.
  months: OwedMonthGroupDto[];
  totalDueMinor: number;
};

export type MonthlyProgressResult = {
  items: MonthlyProgressItemDto[];
  meta: PageMeta;
  summary: MonthlyProgressSummaryDto;
};
