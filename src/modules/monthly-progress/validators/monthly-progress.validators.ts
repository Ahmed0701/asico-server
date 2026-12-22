import { z } from "zod";
import { calendarDateField } from "../../../shared/validation/dates.js";
import { paginationQuerySchema } from "../../../shared/query/pagination.js";
import { MONTHLY_PROGRESS_SORT_FIELDS } from "../dto/monthly-progress.dto.js";

// "due", "due:desc" or "villaNumber:asc", for the whitelisted fields only.
const sortPattern = new RegExp(`^(${MONTHLY_PROGRESS_SORT_FIELDS.join("|")})(:(asc|desc))?$`);
const uuid = z.uuid({ error: "validation.idInvalid" });

export const monthlyProgressQuerySchema = paginationQuerySchema.extend({
  // Looks in the villa number, the location and the contractor's name.
  search: z.string().trim().max(100, { error: "validation.searchTooLong" }).optional(),
  // true: only the villas with unpaid progress (something owed, or a Work Order Value missing).
  owed: z
    .enum(["true", "false"], { error: "validation.booleanInvalid" })
    .transform((value) => value === "true")
    .optional(),
  // The villas of one contractor.
  contractorId: uuid.optional(),
  sort: z.string().regex(sortPattern, { error: "validation.sortMonthlyProgressInvalid" }).optional(),
});

// A payment made before the system: its day, the progress it paid up to (0.1 to 100, one decimal), the amount (KWD
// fils), the contractor (the villa's own when left out) and a note.
export const manualPaymentSchema = z.strictObject({
  paidOn: calendarDateField,
  ratio: z
    .number({ error: "validation.paidRatioInvalid" })
    .refine((value) => value >= 0.1 && value <= 100 && Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, {
      error: "validation.paidRatioInvalid",
    }),
  amountMinor: z
    .number({ error: "validation.paymentAmountInvalid" })
    .refine((value) => Number.isSafeInteger(value) && value >= 0 && value <= 999_999_999_999, {
      error: "validation.paymentAmountInvalid",
    }),
  contractorId: uuid.nullable().optional(),
  note: z
    .string({ error: "validation.paymentNotesLength" })
    .trim()
    .max(2000, { error: "validation.paymentNotesLength" })
    .transform((value) => (value.length === 0 ? null : value))
    .nullable()
    .optional(),
});

export const villaPaymentParams = z.strictObject({ villaId: uuid });
export const contractorPaymentParams = z.strictObject({ contractorId: uuid });
export const paymentParams = z.strictObject({ id: uuid });

// The file a Payment Application form comes as: Excel (the default) or PDF.
const applicationFormat = z.enum(["xlsx", "pdf"], { error: "validation.formatInvalid" });

export const applicationQuerySchema = z.strictObject({ format: applicationFormat.default("xlsx") });

// The Monthly Payments list's search and filters (no paging: every villa it finds), and the file format.
export const applicationsQuerySchema = monthlyProgressQuerySchema
  .omit({ page: true, limit: true })
  .extend({ format: applicationFormat.default("xlsx") });

// The Done Payments page: the month to show ("2026-12"); the latest with payments when it is left out.
export const donePaymentsQuerySchema = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, { error: "validation.monthInvalid" })
    .optional(),
});

// What is owed, grouped by work month: the same search and contractor as the list, never paged.
export const owedByMonthQuerySchema = monthlyProgressQuerySchema
  .pick({ search: true, contractorId: true })
  .strict();

export type DonePaymentsQuery = z.output<typeof donePaymentsQuerySchema>;
export type OwedByMonthQuery = z.output<typeof owedByMonthQuerySchema>;
export type ApplicationQuery = z.output<typeof applicationQuerySchema>;
export type ApplicationsQuery = z.output<typeof applicationsQuerySchema>;
export type ManualPaymentBody = z.output<typeof manualPaymentSchema>;
export type MonthlyProgressQuery = z.output<typeof monthlyProgressQuerySchema>;
