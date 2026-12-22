import { audit, withMeta } from "../../../core/audit/audit.js";
import { AppError } from "../../../core/errors/AppError.js";
import { villaWorkStoppedError } from "../../../core/errors/villaWorkStopped.js";
import { t } from "../../../core/i18n/index.js";
import type { Actor, RequestContext } from "../../../core/middleware/requestContext.js";
import { buildMeta, toPagination } from "../../../shared/query/pagination.js";
import { parseSort } from "../../../shared/query/sort.js";
import { locationOf } from "../../villas/mapper/villas.mapper.js";
import {
  MONTHLY_PROGRESS_SORT_FIELDS,
  isMonthlyProgressSortField,
  type MonthlyContractorDueDto,
  type MonthlyProgressItemDto,
  type MonthlyProgressResult,
  type MonthlyProgressSort,
  type MonthlyProgressSortField,
  type ProgressPaymentDto,
  type VillaPaymentHistoryDto,
  type VillaPaymentHistoryItemDto,
  type DonePaymentGroupDto,
  type DonePaymentMonthDto,
  type DonePaymentsDto,
  type OwedByMonthDto,
  type OwedMonthGroupDto,
} from "../dto/monthly-progress.dto.js";
import { MonthlyProgressRepository, type PaymentRow } from "../repository/monthly-progress.repository.js";
import type {
  ManualPaymentBody,
  MonthlyProgressQuery,
  OwedByMonthQuery,
} from "../validators/monthly-progress.validators.js";
import { ProgressHistory } from "./progress-history-cache.js";
import { addMonths, MAX_OWED_MONTHS, owedMonths, type OwedMonth } from "./owed-months.js";
import {
  fillPaymentApplication,
  fillPaymentApplicationWorkbook,
  type PaymentApplicationData,
} from "./payment-application.js";
import { drawPaymentApplicationPdf } from "./payment-application-pdf.js";
import JSZip from "jszip";
import {
  PREVIOUS_PAYMENT_TEMPLATE,
  PREVIOUS_PAYMENT_TITLES,
  previousPaymentsImportDefinition,
} from "./previous-payments-import.js";
import {
  IMPORT_TRANSACTION_TIMEOUT_MS,
  ImportBatchRepository,
  ImportRunner,
  type ImportOutcome,
} from "../../../core/imports/index.js";
import { buildTemplate, villaNumberChoices } from "../../../shared/import/index.js";
import { envDeadlinePolicy } from "../../../core/config/deadlinePolicy.js";
import {
  type DeadlinePolicy,
  localDayOf,
  startOfLocalDay,
  zoneToday,
} from "../../../shared/utils/deadline.js";
import { formatDate } from "../../../shared/export/format.js";
import {
  CONTENT_TYPES,
  type ExportDocument,
  type ExportRow,
  type ExportWriter,
} from "../../../shared/export/types.js";
import { writeXlsx as writeXlsxFile } from "../../../shared/export/xlsx.js";

// A file ready to send: its name and type, and how to write it.
export type PreparedExport = {
  filename: string;
  contentType: string;
  write: (out: Parameters<ExportWriter>[1]) => Promise<{ rows: number }>;
};

const H = {
  paidAt: "Paid At (UTC)",
  contractor: "Contractor",
  from: "From (%)",
  to: "To (%)",
  covered: "Progress Covered (%)",
  amount: "Amount (KWD)",
  workOrder: "Work Order Value (KWD)",
  paidBy: "Recorded By",
} as const;

const HISTORY_COLUMNS = [
  { key: H.paidAt, title: H.paidAt, kind: "datetime" },
  { key: H.contractor, title: H.contractor, kind: "text" },
  { key: H.from, title: H.from, kind: "decimal" },
  { key: H.to, title: H.to, kind: "decimal" },
  { key: H.covered, title: H.covered, kind: "decimal" },
  { key: H.amount, title: H.amount, kind: "decimal" },
  { key: H.workOrder, title: H.workOrder, kind: "decimal" },
  { key: H.paidBy, title: H.paidBy, kind: "text" },
] as const satisfies ExportDocument["columns"];

const historyRow = (item: VillaPaymentHistoryItemDto): ExportRow => ({
  [H.paidAt]: new Date(item.paidAt),
  [H.contractor]: item.contractor?.name ?? "No contractor",
  [H.from]: item.fromRatio,
  [H.to]: item.ratio,
  [H.covered]: Math.round((item.ratio - item.fromRatio) * 10) / 10,
  [H.amount]: item.amountMinor / 1000,
  [H.workOrder]: item.workOrderMinor / 1000,
  [H.paidBy]: item.paidBy?.name ?? "",
});

const DEFAULT_SORT: MonthlyProgressSort = { field: "villaNumber", direction: "asc" };

const villaNotFound = (ctx: RequestContext) =>
  new AppError(404, t(ctx.locale, "errors.villaNotFound"), "VILLA_NOT_FOUND");
const nothingToPay = (ctx: RequestContext) =>
  new AppError(409, t(ctx.locale, "errors.nothingToPay"), "NOTHING_TO_PAY");
const workOrderMissing = (ctx: RequestContext) =>
  new AppError(422, t(ctx.locale, "errors.workOrderMissing"), "WORK_ORDER_MISSING");
const paymentNotFound = (ctx: RequestContext) =>
  new AppError(404, t(ctx.locale, "errors.progressPaymentNotFound"), "PROGRESS_PAYMENT_NOT_FOUND");
const contractorNotFound = (ctx: RequestContext) =>
  new AppError(404, t(ctx.locale, "errors.contractorNotFound"), "CONTRACTOR_NOT_FOUND");
const paidDateInFuture = (ctx: RequestContext) =>
  new AppError(422, t(ctx.locale, "errors.paidDateInFuture"), "PAID_DATE_IN_FUTURE");
// The message names the ratios the payment has to fit between.
const ratioMessage = (ctx: RequestContext, from: number, to: number | null): string =>
  to === null
    ? t(ctx.locale, "errors.paidRatioAfter").replace("{{from}}", String(from))
    : t(ctx.locale, "errors.paidRatioBetween")
        .replace("{{from}}", String(from))
        .replace("{{to}}", String(to));
const ratioOutOfOrder = (ctx: RequestContext, from: number, to: number | null) =>
  new AppError(409, ratioMessage(ctx, from, to), "PAID_RATIO_OUT_OF_ORDER");
const notLatest = (ctx: RequestContext) =>
  new AppError(409, t(ctx.locale, "errors.progressPaymentNotLatest"), "PROGRESS_PAYMENT_NOT_LATEST");

// YYYY-MM of the month after / before `month`.
export function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (m - 1) + by;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// One decimal, halves up.
const round1 = (value: number): number => Math.round(value * 10) / 10;

// Natural order of villa numbers ("V-2" before "V-10").
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

// The unpaid progress times the Work Order Value, rounded to the fils.
export const dueOf = (unpaidProgress: number, workOrderMinor: number | null): number =>
  workOrderMinor === null || unpaidProgress <= 0 ? 0 : Math.round((workOrderMinor * unpaidProgress) / 100);

export function toPaymentDto(row: PaymentRow): ProgressPaymentDto {
  return {
    id: row.id,
    ratio: row.ratioTenths / 10,
    amountMinor: Number(row.amountMinor),
    workOrderMinor: Number(row.workOrderMinor),
    paidAt: row.paidAt.toISOString(),
    contractor: row.contractor,
    paidBy: row.paidBy,
    manual: row.manual,
    note: row.note,
    workMonth: row.workMonth,
  };
}

// The step up of the owed months together: from the progress paid to the last month's.
const unpaidOf = (paid: number, months: readonly OwedMonth[]): number =>
  months.length === 0 ? 0 : Math.round((months[months.length - 1]!.toRatio - paid) * 10) / 10;

const dueOfMonths = (months: readonly OwedMonth[]): number =>
  months.reduce((sum, month) => sum + month.dueMinor, 0);

type MonthProgress = { thisMonth: string; progressAt: (villaId: string, month: string) => number };

function valueOf(
  item: MonthlyProgressItemDto,
  field: Exclude<MonthlyProgressSortField, "villaNumber">,
): number {
  if (field === "current") return item.currentProgress;
  return field === "unpaid" ? item.unpaidProgress : item.dueMinor;
}

function compare(a: MonthlyProgressItemDto, b: MonthlyProgressItemDto, sort: MonthlyProgressSort): number {
  const byNumber = collator.compare(a.villa.villaNumber, b.villa.villaNumber);
  if (sort.field === "villaNumber") return sort.direction === "asc" ? byNumber : -byNumber;
  const diff = (valueOf(a, sort.field) - valueOf(b, sort.field)) * (sort.direction === "asc" ? 1 : -1);
  return diff !== 0 ? diff : byNumber;
}

// Each contractor with something owed, the most first; the villas with no contractor together, last. A villa whose work
// is stopped is left out: paying the contractor skips it.
function contractorDues(items: readonly MonthlyProgressItemDto[]): MonthlyContractorDueDto[] {
  const byContractor = new Map<string, MonthlyContractorDueDto>();
  for (const item of items) {
    if (item.unpaidProgress <= 0 || item.workStopped) continue;
    const key = item.contractor?.id ?? "";
    const entry = byContractor.get(key) ?? { contractor: item.contractor, villaCount: 0, dueMinor: 0 };
    entry.villaCount += 1;
    entry.dueMinor += item.dueMinor;
    byContractor.set(key, entry);
  }
  return [...byContractor.values()].sort((a, b) => {
    if (!a.contractor !== !b.contractor) return a.contractor ? -1 : 1;
    return b.dueMinor - a.dueMinor || collator.compare(a.contractor?.name ?? "", b.contractor?.name ?? "");
  });
}

export type ApplicationFormat = "xlsx" | "pdf";

// A ZIP of forms is made in memory: it stops at this many villas.
const MAX_APPLICATIONS = 500;

const safeName = (text: string): string => text.replace(/[^A-Za-z0-9_-]+/g, "_");

// A name a file can carry on Windows and elsewhere: Arabic and spaces kept, the characters a path forbids dropped.
const fileSafe = (text: string): string =>
  Array.from(text)
    .map((char) => (char < " " || '<>:"/\\|?*'.includes(char) ? " " : char))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100) || "Payments";

// The villas with no contractor share one file.
const NO_CONTRACTOR = "No contractor";

// "December 2026": the month of the payments, in the file's name.
const MONTH_NAME = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

// One form of a ZIP, with the name of its tab.
type ApplicationForm = { title: string; data: PaymentApplicationData };

const renderApplication = (data: PaymentApplicationData, format: ApplicationFormat): Promise<Buffer> =>
  format === "pdf" ? drawPaymentApplicationPdf(data) : fillPaymentApplication(data);

export class MonthlyProgressService {
  constructor(
    private readonly repository = new MonthlyProgressRepository(),
    private readonly history = new ProgressHistory(repository),
    private readonly writeXlsx: ExportWriter = writeXlsxFile,
    private readonly now: () => Date = () => new Date(),
    private readonly policy: Pick<DeadlinePolicy, "timeZone"> = envDeadlinePolicy(),
    private readonly runner = new ImportRunner(new ImportBatchRepository(), (work) =>
      repository.transaction(work, { timeout: IMPORT_TRANSACTION_TIMEOUT_MS }),
    ),
  ) {}

  // The Excel template for payments made before the system, with the villas and the contractors to choose from.
  async importTemplate(): Promise<{ fileName: string; bytes: Buffer }> {
    const [villas, contractors] = await Promise.all([
      this.repository.importVillas(),
      this.repository.importContractors(),
    ]);
    return {
      fileName: PREVIOUS_PAYMENT_TEMPLATE.fileName,
      bytes: await buildTemplate({
        ...PREVIOUS_PAYMENT_TEMPLATE,
        lists: {
          [PREVIOUS_PAYMENT_TITLES.villaNumber]: villaNumberChoices(villas),
          [PREVIOUS_PAYMENT_TITLES.contractor]: [...new Set(contractors.map((c) => c.name))].sort(),
        },
      }),
    };
  }

  // Imports payments made before the system, for any villas, from an Excel file: each is entered like one added by hand.
  importPrevious(
    actor: Actor,
    file: { name: string; bytes: Buffer },
    dryRun: boolean,
    ctx: RequestContext,
  ): Promise<ImportOutcome> {
    const today = zoneToday(this.now(), this.policy.timeZone);
    return this.runner.run(previousPaymentsImportDefinition(this.repository, today, actor.id), {
      file,
      dryRun,
      actor,
      ctx,
    });
  }

  // The current month (APP_TIMEZONE) and every villa's progress at the end of each month of the window (the current
  // month: as of now), rebuilt from the open works' history. The owed months are worked out from it.
  private async monthProgress(): Promise<MonthProgress> {
    const timeZone = this.policy.timeZone;
    const thisMonth = localDayOf(this.now(), timeZone).slice(0, 7);
    const past = Array.from({ length: MAX_OWED_MONTHS - 1 }, (_, i) =>
      addMonths(thisMonth, i - (MAX_OWED_MONTHS - 1)),
    );
    const ends = past.map((month) => startOfLocalDay(`${addMonths(month, 1)}-01`, timeZone));
    const [atEnds, current] = await Promise.all([this.history.at(ends), this.history.current()]);
    const byMonth = new Map(past.map((month, i) => [month, atEnds[i]!]));
    byMonth.set(thisMonth, current);
    return { thisMonth, progressAt: (villaId, month) => byMonth.get(month)?.get(villaId) ?? 0 };
  }

  // What a villa owes month by month, from its last payment: each month the progress finished in it. The months start at
  // the last payment's work month (the month it was paid in, for an older or hand-entered one), or the villa's month.
  private owedOf(
    villaId: string,
    last: { ratioTenths: number; workMonth: string | null; paidAt: Date } | null | undefined,
    createdAt: Date,
    workOrderMinor: number | null,
    months: MonthProgress,
  ): OwedMonth[] {
    const timeZone = this.policy.timeZone;
    const startMonth = last
      ? (last.workMonth ?? localDayOf(last.paidAt, timeZone).slice(0, 7))
      : localDayOf(createdAt, timeZone).slice(0, 7);
    return owedMonths({
      paid: last ? last.ratioTenths / 10 : 0,
      startMonth,
      thisMonth: months.thisMonth,
      progressAt: (month) => months.progressAt(villaId, month),
      workOrderMinor,
    });
  }

  // Every villa as the Monthly Payments list shows it, with its progress now, its last payment and what its contractor
  // is owed, month by month (each month the progress finished in it, times the Work Order Value); searched, filtered
  // and sorted, not paged.
  private async filtered(query: MonthlyProgressQuery): Promise<MonthlyProgressItemDto[]> {
    const [villas, months, payments, updates] = await Promise.all([
      this.repository.villas(),
      this.monthProgress(),
      this.repository.latestPayments(),
      this.repository.lastUpdates(),
    ]);

    const term = query.search?.toLocaleLowerCase();
    const all: MonthlyProgressItemDto[] = [];
    for (const villa of villas) {
      if (query.contractorId && villa.contractor?.id !== query.contractorId) continue;
      const location = locationOf(villa.area.name, villa.block, villa.plot);
      if (
        term &&
        ![villa.villaNumber, location, villa.contractor?.name ?? ""].some((text) =>
          text.toLocaleLowerCase().includes(term),
        )
      ) {
        continue;
      }
      const currentProgress = round1(months.progressAt(villa.id, months.thisMonth));
      const payment = payments.get(villa.id);
      const paidProgress = payment ? payment.ratioTenths / 10 : 0;
      const workOrder = villa.finance?.workOrderMinor;
      const workOrderMinor = workOrder === null || workOrder === undefined ? null : Number(workOrder);
      const owed = this.owedOf(villa.id, payment, villa.createdAt, workOrderMinor, months);
      const unpaidProgress = unpaidOf(paidProgress, owed);
      if (query.owed && unpaidProgress <= 0) continue;
      all.push({
        villa: { id: villa.id, villaNumber: villa.villaNumber, location },
        contractor: villa.contractor,
        currentProgress,
        lastUpdatedAt: updates.get(villa.id)?.toISOString() ?? null,
        lastPayment: payment ? toPaymentDto(payment) : null,
        paidProgress,
        unpaidProgress,
        workOrderMinor,
        dueMinor: dueOfMonths(owed),
        months: owed,
        workStopped: villa.workStoppedAt !== null,
      });
    }

    const requested = parseSort(query.sort, MONTHLY_PROGRESS_SORT_FIELDS);
    const sort: MonthlyProgressSort =
      requested && isMonthlyProgressSortField(requested.field)
        ? { field: requested.field, direction: requested.direction }
        : DEFAULT_SORT;
    all.sort((a, b) => compare(a, b, sort));

    return all;
  }

  // The Monthly Payments page: the list paged, with the totals over the filters.
  async list(query: MonthlyProgressQuery): Promise<MonthlyProgressResult> {
    const all = await this.filtered(query);
    const { page, limit, skip, take } = toPagination(query);
    const owed = all.filter((item) => item.unpaidProgress > 0);
    return {
      items: all.slice(skip, skip + take),
      meta: buildMeta(page, limit, all.length),
      summary: {
        villaCount: all.length,
        owedCount: owed.length,
        totalDueMinor: owed.reduce((sum, item) => sum + item.dueMinor, 0),
        missingWorkOrderCount: owed.filter((item) => item.workOrderMinor === null).length,
        contractors: contractorDues(all),
      },
    };
  }

  // What is owed, grouped by the month the work was finished in, the oldest month first: each month its villas (by villa
  // number) with the progress finished in it and what that is worth, and its total. Only a villa's oldest month is
  // payable now: the later ones are paid after it, in order.
  async owedByMonth(query: OwedByMonthQuery): Promise<OwedByMonthDto> {
    const items = await this.filtered({ ...query, owed: true, page: 1, limit: 1 });
    const groups = new Map<string, OwedMonthGroupDto>();
    for (const item of items) {
      item.months.forEach((owed, index) => {
        const group = groups.get(owed.month) ?? { month: owed.month, villaCount: 0, dueMinor: 0, rows: [] };
        group.villaCount += 1;
        group.dueMinor += owed.dueMinor;
        group.rows.push({
          villa: item.villa,
          contractor: item.contractor,
          fromRatio: owed.fromRatio,
          toRatio: owed.toRatio,
          dueMinor: owed.dueMinor,
          workOrderMinor: item.workOrderMinor,
          payableNow: index === 0 && !item.workStopped,
          workStopped: item.workStopped,
        });
        groups.set(owed.month, group);
      });
    }
    const months = [...groups.values()].sort((a, b) => a.month.localeCompare(b.month));
    for (const group of months) {
      group.rows.sort((a, b) => collator.compare(a.villa.villaNumber, b.villa.villaNumber));
    }
    return { months, totalDueMinor: months.reduce((sum, group) => sum + group.dueMinor, 0) };
  }

  // A villa's payments, the latest first, each with the progress it was paid from and up to; and where the villa stands
  // now: its progress, and what is owed month by month (each month the progress finished in it).
  async villaHistory(villaId: string, ctx: RequestContext): Promise<VillaPaymentHistoryDto> {
    const villa = await this.repository.villaForHistory(villaId);
    if (!villa) throw villaNotFound(ctx);
    const workOrder = villa.workOrderMinor;
    const [rows, months] = await Promise.all([
      this.repository.paymentsOfVilla(villaId),
      this.monthProgress(),
    ]);
    const items = rows.map((row, index) => ({
      ...toPaymentDto(row),
      fromRatio: (rows[index + 1]?.ratioTenths ?? 0) / 10,
    }));
    const currentProgress = round1(months.progressAt(villaId, months.thisMonth));
    const paidProgress = items[0]?.ratio ?? 0;
    const workOrderMinor = workOrder === null ? null : Number(workOrder);
    const owed = this.owedOf(villaId, rows[0], villa.createdAt, workOrderMinor, months);
    const unpaidProgress = unpaidOf(paidProgress, owed);
    return {
      villaNumber: villa.villaNumber,
      items,
      summary: {
        count: items.length,
        totalPaidMinor: items.reduce((sum, item) => sum + item.amountMinor, 0),
        paidProgress,
        currentProgress,
        unpaidProgress,
        workOrderMinor,
        dueMinor: dueOfMonths(owed),
        months: owed,
      },
    };
  }

  // The villa's payment history as a workbook: one row per payment, the latest first, with where the villa stands now
  // above the table. Audited before the file is made.
  async exportVillaHistory(villaId: string, actor: Actor, ctx: RequestContext): Promise<PreparedExport> {
    const history = await this.villaHistory(villaId, ctx);
    const { summary } = history;
    await this.repository.transaction((tx) =>
      audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "export.progress-payments",
          entity: "Villa",
          entityId: villaId,
          after: { format: "xlsx", villaNumber: history.villaNumber, rowCount: history.items.length },
        }),
      ),
    );
    const generatedAt = this.now();
    const kwd = (minor: number | null) =>
      minor === null ? "Not entered" : `${(minor / 1000).toFixed(3)} KWD`;
    const document: ExportDocument = {
      title: `Payment history, villa ${history.villaNumber}`,
      sheetName: "Payments",
      generatedAt,
      filters: [`Villa Number: ${history.villaNumber}`],
      summary: [
        ["Villa Number", history.villaNumber],
        ["Work Order Value", kwd(summary.workOrderMinor)],
        ["Progress now", `${summary.currentProgress}%`],
        ["Paid up to", `${summary.paidProgress}%`],
        ["Owed now", kwd(summary.dueMinor)],
        ["Payments", String(summary.count)],
        ["Total paid", kwd(summary.totalPaidMinor)],
      ],
      columns: HISTORY_COLUMNS,
      rows: (async function* () {
        yield history.items.map(historyRow);
      })(),
    };
    const safeNumber = history.villaNumber.replace(/[^A-Za-z0-9_-]+/g, "_");
    return {
      filename: `elecico-payment-history-${safeNumber}-${formatDate(generatedAt)}.xlsx`,
      contentType: CONTENT_TYPES.xlsx,
      write: (out) => this.writeXlsx(document, out),
    };
  }

  // One payment on the company's Payment Application form, as Excel or PDF: the villa, its contractor (with its Civil
  // ID) and area, the Work Order Value and the progress the payment was paid up to, and what the payments before it
  // paid. Audited before the file is made.
  async paymentApplication(
    id: string,
    format: ApplicationFormat,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<PreparedExport> {
    const payment = await this.repository.findPayment(id);
    if (!payment) throw paymentNotFound(ctx);
    const [facts, payments, paidTo] = await Promise.all([
      this.repository.applicationFacts([payment.villaId]),
      this.repository.paymentsOfVilla(payment.villaId),
      payment.contractor ? this.repository.contractorForForm(payment.contractor.id) : Promise.resolve(null),
    ]);
    const villa = facts.get(payment.villaId);
    if (!villa) throw paymentNotFound(ctx);
    // The payments come the latest first: the ones after this one in the list were made before it.
    const index = payments.findIndex((row) => row.id === id);
    const earlier = index < 0 ? [] : payments.slice(index + 1);
    const data: PaymentApplicationData = {
      orderNumber: earlier.length + 1,
      date: payment.paidAt,
      villaNumber: villa.villaNumber,
      plot: villa.plot,
      areaName: villa.areaName,
      workOrderNumber: villa.workOrderNumber,
      // The form writes the contractor's full name (its short name until one is entered).
      contractorName: payment.contractor
        ? (paidTo?.fullName ?? paidTo?.name ?? payment.contractor.name)
        : villa.contractor
          ? (villa.contractor.fullName ?? villa.contractor.name)
          : null,
      civilId: payment.contractor ? (paidTo?.civilId ?? null) : (villa.contractor?.civilId ?? null),
      workOrderMinor: Number(payment.workOrderMinor),
      ratio: payment.ratioTenths / 10,
      previousPaidMinor: earlier.reduce((sum, row) => sum + Number(row.amountMinor), 0),
      note: payment.note,
    };
    await this.auditApplication(actor, ctx, "export.payment-application", payment.villaId, {
      format,
      villaNumber: villa.villaNumber,
      paymentId: id,
      orderNumber: data.orderNumber,
      toRatio: data.ratio,
    });
    const bytes = await renderApplication(data, format);
    return {
      filename: `elecico-payment-application-${safeName(villa.villaNumber)}-${data.orderNumber}.${format}`,
      contentType: CONTENT_TYPES[format],
      write: async (out) => {
        out.end(bytes);
        return { rows: 1 };
      },
    };
  }

  // The Monthly Payments list (its search and filters) as Payment Application forms: one per owed month of each villa, in
  // order (each paid up to the progress at the end of its month, less everything paid before it), or one at the villa's
  // progress now when nothing is owed. Excel or PDF files, in one ZIP. A villa without a Work Order Value has no amount,
  // so it has no form.
  async paymentApplications(
    query: MonthlyProgressQuery,
    format: ApplicationFormat,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<PreparedExport> {
    const items = (await this.filtered(query)).filter((item) => item.workOrderMinor !== null);
    if (items.length > MAX_APPLICATIONS) {
      throw new AppError(422, t(ctx.locale, "errors.tooManyApplications"), "TOO_MANY_APPLICATIONS");
    }
    const facts = await this.repository.applicationFacts(items.map((item) => item.villa.id));
    const date = this.now();
    await this.auditApplication(actor, ctx, "export.payment-applications", null, {
      format,
      villaCount: items.length,
      filters: {
        search: query.search ?? null,
        owed: query.owed ?? null,
        contractorId: query.contractorId ?? null,
      },
    });
    // One file per contractor, named after it and the month: one tab (or one PDF page) per form, in the list's order.
    const groups = new Map<string, { contractor: string; forms: ApplicationForm[] }>();
    for (const item of items) {
      const villa = facts.get(item.villa.id);
      if (!villa) continue;
      const key = villa.contractor?.id ?? "";
      const group = groups.get(key) ?? { contractor: villa.contractor?.name ?? NO_CONTRACTOR, forms: [] };
      const steps = item.months.length > 0 ? item.months : [null];
      let previousPaidMinor = villa.paidMinor;
      steps.forEach((month, index) => {
        group.forms.push({
          // A villa owed for several months has one tab per month.
          title: month && item.months.length > 1 ? `${villa.villaNumber} ${month.month}` : villa.villaNumber,
          data: {
            orderNumber: villa.paymentCount + 1 + index,
            date,
            villaNumber: villa.villaNumber,
            plot: villa.plot,
            areaName: villa.areaName,
            workOrderNumber: villa.workOrderNumber,
            contractorName: villa.contractor ? (villa.contractor.fullName ?? villa.contractor.name) : null,
            civilId: villa.contractor?.civilId ?? null,
            workOrderMinor: item.workOrderMinor ?? 0,
            ratio: month ? month.toRatio : item.currentProgress,
            previousPaidMinor,
            note: null,
          },
        });
        previousPaidMinor += month?.dueMinor ?? 0;
      });
      groups.set(key, group);
    }
    const zip = new JSZip();
    for (const file of await this.contractorFiles(groups, date, format)) zip.file(file.name, file.bytes);
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    return {
      filename: `elecico-payment-applications-${formatDate(date)}.zip`,
      contentType: "application/zip",
      write: async (out) => {
        out.end(bytes);
        return { rows: items.length };
      },
    };
  }

  // Each contractor's file of forms, named after it and the month: its villas one tab (or one PDF page) each.
  private async contractorFiles(
    groups: Map<string, { contractor: string; forms: ApplicationForm[] }>,
    date: Date,
    format: ApplicationFormat,
  ): Promise<{ name: string; bytes: Buffer }[]> {
    const month = MONTH_NAME.format(date);
    const usedNames = new Set<string>();
    const files: { name: string; bytes: Buffer }[] = [];
    for (const { contractor, forms } of groups.values()) {
      let name = `${fileSafe(contractor)} - ${month}`;
      for (let n = 2; usedNames.has(name.toLowerCase()); n += 1)
        name = `${fileSafe(contractor)} (${n}) - ${month}`;
      usedNames.add(name.toLowerCase());
      const bytes =
        format === "pdf"
          ? await drawPaymentApplicationPdf(forms.map((form) => form.data))
          : await fillPaymentApplicationWorkbook(forms);
      files.push({ name: `${name}.${format}`, bytes });
    }
    return files;
  }

  private auditApplication(
    actor: Actor,
    ctx: RequestContext,
    action: "export.payment-application" | "export.payment-applications",
    villaId: string | null,
    after: Record<string, unknown>,
  ): Promise<unknown> {
    return this.repository.transaction((tx) =>
      audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action,
          entity: "Villa",
          ...(villaId !== null && { entityId: villaId }),
          after,
        }),
      ),
    );
  }

  // Pays the villa's contractor for the oldest month it is owed: the progress finished in that month times the Work
  // Order Value, recorded with that month. The months after it are paid one by one, in order. The villa is locked, so two
  // payments of it take turns and the second pays the next month, or finds nothing left to pay.
  async pay(actor: Actor, villaId: string, ctx: RequestContext): Promise<ProgressPaymentDto> {
    const months = await this.monthProgress();
    const row = await this.repository.transaction(async (tx) => {
      const outcome = await this.payVilla(actor, villaId, months, "oldest", ctx, tx);
      if (outcome === "no-villa") throw villaNotFound(ctx);
      if (outcome === "no-work-order") throw workOrderMissing(ctx);
      if (outcome === "nothing") throw nothingToPay(ctx);
      if (outcome.kind === "stopped") throw villaWorkStoppedError(ctx.locale, outcome.villaNumber);
      return outcome.rows[0]!;
    });
    return toPaymentDto(row);
  }

  // The Done Payments page: the months that have payments, the latest first, and the payments of one month (the latest
  // when none is asked for), grouped by contractor, then by villa number. The month follows the app's time zone.
  async donePayments(month: string | undefined): Promise<DonePaymentsDto> {
    const rows = await this.repository.donePayments(this.policy.timeZone);
    const byMonth = new Map<string, DonePaymentMonthDto>();
    for (const row of rows) {
      const entry = byMonth.get(row.month) ?? { month: row.month, count: 0, totalMinor: 0 };
      entry.count += 1;
      entry.totalMinor += Number(row.amountMinor);
      byMonth.set(row.month, entry);
    }
    const months = [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
    const shown = month ?? months[0]?.month ?? null;
    const groups = new Map<string, DonePaymentGroupDto>();
    for (const row of rows) {
      if (row.month !== shown) continue;
      const key = row.contractorId ?? "";
      const group = groups.get(key) ?? {
        contractor: row.contractorId ? { id: row.contractorId, name: row.contractorName ?? "" } : null,
        count: 0,
        totalMinor: 0,
        payments: [],
      };
      group.count += 1;
      group.totalMinor += Number(row.amountMinor);
      group.payments.push({
        id: row.id,
        villa: {
          id: row.villaId,
          villaNumber: row.villaNumber,
          location: locationOf(row.areaName, row.block, row.plot),
        },
        fromRatio: row.fromTenths / 10,
        ratio: row.ratioTenths / 10,
        amountMinor: Number(row.amountMinor),
        workOrderMinor: Number(row.workOrderMinor),
        paidAt: row.paidAt.toISOString(),
        paidBy: row.paidById ? { id: row.paidById, name: row.paidByName ?? "" } : null,
        manual: row.manual,
        note: row.note,
      });
      groups.set(key, group);
    }
    const sorted = [...groups.values()].sort((a, b) => {
      if (!a.contractor !== !b.contractor) return a.contractor ? -1 : 1;
      return collator.compare(a.contractor?.name ?? "", b.contractor?.name ?? "");
    });
    for (const group of sorted) {
      group.payments.sort(
        (a, b) =>
          collator.compare(a.villa.villaNumber, b.villa.villaNumber) || a.paidAt.localeCompare(b.paidAt),
      );
    }
    return {
      months,
      month: shown,
      totalMinor: sorted.reduce((sum, group) => sum + group.totalMinor, 0),
      groups: sorted,
    };
  }

  // Pays every villa of one contractor everything it is owed, in one go: one payment per owed month of each villa, in
  // order, each the same payment (and audit entry) as when it is paid alone. A villa with nothing owed, or without a Work
  // Order Value, is left out. All or nothing: the villas are locked and paid in one transaction. Nothing owed at all is
  // NOTHING_TO_PAY.
  async payContractor(
    actor: Actor,
    contractorId: string,
    ctx: RequestContext,
  ): Promise<{ count: number; totalMinor: number; payments: ProgressPaymentDto[] }> {
    if (!(await this.repository.contractorExists(contractorId))) {
      throw new AppError(404, t(ctx.locale, "errors.contractorNotFound"), "CONTRACTOR_NOT_FOUND");
    }
    const months = await this.monthProgress();
    const villaIds = await this.repository.villaIdsOfContractor(contractorId);
    const rows = await this.repository.transaction(async (tx) => {
      const paidRows: PaymentRow[] = [];
      for (const villaId of villaIds) {
        const outcome = await this.payVilla(actor, villaId, months, "all", ctx, tx);
        if (typeof outcome !== "string" && outcome.kind === "paid") paidRows.push(...outcome.rows);
      }
      if (paidRows.length === 0) throw nothingToPay(ctx);
      return paidRows;
    });
    const payments = rows.map(toPaymentDto);
    return {
      count: payments.length,
      totalMinor: payments.reduce((sum, payment) => sum + payment.amountMinor, 0),
      payments,
    };
  }

  // A villa's payments, inside the caller's transaction: its oldest owed month, or every owed month in order, each the
  // progress finished in that month times its Work Order Value, recorded with that month and audited. Or why there is
  // nothing to record.
  private async payVilla(
    actor: Actor,
    villaId: string,
    months: MonthProgress,
    which: "oldest" | "all",
    ctx: RequestContext,
    tx: Parameters<Parameters<MonthlyProgressRepository["transaction"]>[0]>[0],
  ): Promise<
    | { kind: "paid"; rows: PaymentRow[] }
    | { kind: "stopped"; villaNumber: string }
    | "no-villa"
    | "no-work-order"
    | "nothing"
  > {
    const villa = await this.repository.lockVillaForPayment(villaId, tx);
    if (!villa) return "no-villa";
    // A villa whose work is stopped is not paid: paying the contractor skips it, paying it alone is refused.
    if (villa.workStopped) return { kind: "stopped", villaNumber: villa.villaNumber };
    if (villa.workOrderMinor === null) return "no-work-order";
    const workOrderMinor = Number(villa.workOrderMinor);
    const last = await this.repository.latestPayment(villaId, tx);
    const owed = this.owedOf(villaId, last, villa.createdAt, workOrderMinor, months);
    if (owed.length === 0) return "nothing";
    const created: PaymentRow[] = [];
    for (const month of which === "oldest" ? owed.slice(0, 1) : owed) {
      const row = await this.repository.createPayment(
        {
          villaId,
          contractorId: villa.contractorId,
          ratioTenths: Math.round(month.toRatio * 10),
          amountMinor: BigInt(month.dueMinor),
          workOrderMinor: villa.workOrderMinor,
          paidById: actor.id,
          workMonth: month.month,
        },
        tx,
      );
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "progress_payment.create",
          entity: "Villa",
          entityId: villaId,
          after: {
            villaNumber: villa.villaNumber,
            workMonth: month.month,
            fromRatio: month.fromRatio,
            toRatio: month.toRatio,
            amountMinor: Number(row.amountMinor),
            workOrderMinor,
            contractor: row.contractor?.name ?? null,
          },
        }),
      );
      created.push(row);
    }
    return { kind: "paid", rows: created };
  }

  // Enters a payment made before the system: its day (not after today), the progress it paid up to and the amount paid.
  // By date it must fit between the villa's payments: more than the one before it, less than the one after it.
  async addManual(
    actor: Actor,
    villaId: string,
    body: ManualPaymentBody,
    ctx: RequestContext,
  ): Promise<ProgressPaymentDto> {
    if (body.paidOn.getTime() > zoneToday(this.now(), this.policy.timeZone).getTime())
      throw paidDateInFuture(ctx);
    const ratioTenths = Math.round(body.ratio * 10);
    const row = await this.repository.transaction(async (tx) => {
      const villa = await this.repository.lockVillaForPayment(villaId, tx);
      if (!villa) throw villaNotFound(ctx);
      if (villa.workStopped) throw villaWorkStoppedError(ctx.locale, villa.villaNumber);
      if (villa.workOrderMinor === null) throw workOrderMissing(ctx);
      let contractorId = villa.contractorId;
      if (body.contractorId !== undefined) {
        if (body.contractorId !== null && !(await this.repository.contractorExists(body.contractorId, tx))) {
          throw contractorNotFound(ctx);
        }
        contractorId = body.contractorId;
      }
      const { before, after } = await this.repository.neighbours(villaId, body.paidOn, tx);
      const from = before?.ratioTenths ?? 0;
      if (ratioTenths <= from || (after && ratioTenths >= after.ratioTenths)) {
        throw ratioOutOfOrder(ctx, from / 10, after ? after.ratioTenths / 10 : null);
      }
      const created = await this.repository.createPayment(
        {
          villaId,
          contractorId,
          ratioTenths,
          amountMinor: BigInt(body.amountMinor),
          workOrderMinor: villa.workOrderMinor,
          paidById: actor.id,
          paidAt: body.paidOn,
          manual: true,
          note: body.note ?? null,
        },
        tx,
      );
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "progress_payment.create",
          entity: "Villa",
          entityId: villaId,
          after: {
            villaNumber: villa.villaNumber,
            manual: true,
            paidOn: body.paidOn.toISOString().slice(0, 10),
            fromRatio: from / 10,
            toRatio: ratioTenths / 10,
            amountMinor: body.amountMinor,
            contractor: created.contractor?.name ?? null,
            note: body.note ?? null,
          },
        }),
      );
      return created;
    });
    return toPaymentDto(row);
  }

  // Takes back a villa's latest payment (one recorded by mistake); an older one is not, or the amounts after it would be
  // wrong.
  async undo(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    await this.repository.transaction(async (tx) => {
      const payment = await this.repository.findPayment(id, tx);
      if (!payment) throw paymentNotFound(ctx);
      const villa = await this.repository.lockVillaForPayment(payment.villaId, tx);
      if (!villa) throw paymentNotFound(ctx);
      const latest = await this.repository.latestPayment(payment.villaId, tx);
      // A payment entered by hand may be removed at any time; one the system recorded only while it is the latest.
      if (!payment.manual && latest?.id !== id) throw notLatest(ctx);
      await this.repository.deletePayment(id, tx);
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "progress_payment.delete",
          entity: "Villa",
          entityId: payment.villaId,
          before: {
            villaNumber: villa.villaNumber,
            toRatio: payment.ratioTenths / 10,
            amountMinor: Number(payment.amountMinor),
            paidAt: payment.paidAt.toISOString(),
          },
        }),
      );
    });
  }
}
