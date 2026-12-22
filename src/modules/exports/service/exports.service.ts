import { env } from "../../../core/config/env.js";
import { localDayOf } from "../../../shared/utils/deadline.js";
import { MewInspectionReportsService, type MewReportDto } from "../../mew-inspection-reports/index.js";
import {
  MonthlyProgressService,
  type MonthlyProgressItemDto,
  type MonthlyProgressQuery,
} from "../../monthly-progress/index.js";
import type { Writable } from "node:stream";
import { audit, withMeta } from "../../../core/audit/audit.js";
import { prisma } from "../../../core/database/prisma.js";
import { AppError } from "../../../core/errors/AppError.js";
import { t } from "../../../core/i18n/index.js";
import type { Actor, RequestContext } from "../../../core/middleware/requestContext.js";
import {
  formatBoolean,
  formatDate,
  formatDecimal,
  formatMoney,
  formatPercent,
  moneyCell,
} from "../../../shared/export/format.js";
import {
  COLUMN_TITLES,
  EXPORT_NAMES,
  PARTY_STATUS_LABELS,
  PRIORITY_LABELS,
  REPORT,
  SITE_REPORT_TYPE_LABELS,
  SMALL_WORK_STATUS_LABELS,
  STORE_CATEGORY_LABELS,
  STORE_MOVEMENT_KIND_LABELS,
  SUMMARY_LABELS,
  WEATHER_LABELS,
  WORK_STATUS_LABELS,
} from "../../../shared/export/labels.js";
import { writePdf } from "../../../shared/export/pdf.js";
import {
  CONTENT_TYPES,
  EXPORT_MAX_ROWS,
  type ColumnKind,
  type ExportColumn,
  type ExportDocument,
  type ExportFormat,
  type ExportRow,
  type ExportWriter,
} from "../../../shared/export/types.js";
import { writeXlsx } from "../../../shared/export/xlsx.js";
import { itemNameColor } from "../../../shared/export/item-color.js";
import { MAX_LIMIT } from "../../../shared/query/pagination.js";
import { AreasService, type AreaDto, type ListAreasQuery } from "../../areas/index.js";
import {
  StoreService,
  type StoreReportQuery,
  type StoreUsageItemDto,
  type StoreUsageVillaDto,
  type ListStoreItemsQuery,
  type ListStoreMovementsQuery,
  type StoreItemDto,
  type StoreMovementDto,
} from "../../store/index.js";
import {
  actionLabel,
  AuditService,
  entityLabel,
  type AuditLogListItemDto,
  type ListAuditLogsQuery,
} from "../../audit/index.js";
import {
  CivilEngineersService,
  type CivilEngineerDto,
  type ListCivilEngineersQuery,
} from "../../civil-engineers/index.js";
import {
  CONTRACTOR_IGNORED_COLUMNS,
  CONTRACTOR_IMPORT_COLUMNS,
  ContractorsService,
  type ContractorDto,
  type ContractorSummaryQuery,
} from "../../contractors/index.js";
import type { ListContractorsQuery } from "../../contractors/index.js";
import {
  ElectricalEngineersService,
  type ElectricalEngineerDto,
  type ListElectricalEngineersQuery,
} from "../../electrical-engineers/index.js";
import {
  DAILY_LABOUR_IGNORED_COLUMNS,
  DAILY_LABOUR_IMPORT_COLUMNS,
  DailyLabourService,
  type DailyLabourDto,
  type ListDailyLabourQuery,
} from "../../daily-labour/index.js";
import {
  DAILY_REPORT_IGNORED_COLUMNS,
  DAILY_REPORT_IMPORT_COLUMNS,
  DailyReportsService,
  type DailyReportDto,
  type ListDailyReportsQuery,
} from "../../daily-reports/index.js";
import {
  OPEN_WORK_IGNORED_COLUMNS,
  OPEN_WORK_IMPORT_COLUMNS,
  OpenWorksService,
  type ListOpenWorksQuery,
  type OpenWorkDto,
} from "../../open-works/index.js";
import {
  SITE_REPORT_IGNORED_COLUMNS,
  SITE_REPORT_IMPORT_COLUMNS,
  SiteReportsService,
  type ListSiteReportsQuery,
  type SiteReportDto,
} from "../../site-reports/index.js";
import {
  SMALL_WORK_IGNORED_COLUMNS,
  SMALL_WORK_IMPORT_COLUMNS,
  SmallWorksService,
  type ListSmallWorksQuery,
  type SmallWorkDto,
} from "../../small-works/index.js";
import {
  VILLA_IGNORED_COLUMNS,
  VILLA_IMPORT_COLUMNS,
  VillasService,
  type ListVillasQuery,
  type VillaListItemDto,
  type VillaReferences,
} from "../../villas/index.js";
import type { ParsedExport } from "../validators/exports.validators.js";
import { appliedFilters, describeFilters } from "./filters.js";
import { chooseColumns, describeColumns, type ColumnChoice } from "../../../shared/export/columns.js";

// A file ready to be written: the headers' values, and the function that streams it.
export type ExportResult = {
  filename: string;
  contentType: string;
  write: (out: Writable) => Promise<{ rows: number }>;
  // Set for describe=columns: the titles of the file's columns; nothing is written.
  columns?: string[];
};

type Page<Item, Extra = undefined> = { items: Item[]; total: number; extra: Extra };

type Definition<Item, Extra = undefined> = {
  names: { title: string; sheet: string; file: string };
  action: string;
  entity: string;
  entityId?: string;
  columns: ExportColumn[];
  filters: string[];
  applied: Record<string, unknown>;
  // The PDF of a resource that has an import shows its own, shorter columns (the workbook has those of the import).
  pdf?: { columns: ExportColumn[]; toRow: (item: Item) => ExportRow };
  // One page of the list, at the list's own biggest size, from the module's own list service.
  fetch: (page: number) => Promise<Page<Item, Extra>>;
  toRow: (item: Item) => ExportRow;
  summary?: (first: Page<Item, Extra>) => [string, string][];
};

const column = (key: string, title: string, kind: ColumnKind): ExportColumn => ({ key, title, kind });

const asDate = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));

// The workbook of a resource that has an import: the columns of the import first (its template), then the ones the import
// reads past. A column's key is its header, so a row is written under the header the import reads it from. An empty cell is
// null.
const sheetColumns = (
  importable: readonly { header: string; kind: ColumnKind }[],
  ignored: readonly { header: string; kind: ColumnKind }[],
): ExportColumn[] => [...importable, ...ignored].map(({ header, kind }) => column(header, header, kind));

const H = COLUMN_TITLES;
const orNull = (text: string | null | undefined): string | null => text ?? null;

const VILLA_COLUMNS = {
  villaNumber: column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  ownerName: column("ownerName", COLUMN_TITLES.ownerName, "text"),
  area: column("area", COLUMN_TITLES.area, "text"),
  block: column("block", COLUMN_TITLES.block, "text"),
  plot: column("plot", COLUMN_TITLES.plot, "text"),
  civilEngineer: column("civilEngineer", COLUMN_TITLES.civilEngineer, "text"),
  electricalEngineer: column("electricalEngineer", COLUMN_TITLES.electricalEngineer, "text"),
  contractor: column("contractor", COLUMN_TITLES.contractor, "text"),
  startDate: column("startDate", COLUMN_TITLES.startDate, "date"),
  targetDate: column("targetDate", COLUMN_TITLES.targetDate, "date"),
  budget: column("budget", COLUMN_TITLES.budget, "text"),
  // Text, like the budget: the export has no decimal column kind.
  progress: column("progress", COLUMN_TITLES.progress, "text"),
  // Yes or No, and the day it was marked (empty when it is not).
  createdAt: column("createdAt", COLUMN_TITLES.createdAt, "datetime"),
};

const VILLAS_PDF_COLUMNS = Object.values(VILLA_COLUMNS);
// The budget is shown with the decimals of the currency in its own row.
const VILLAS_SHEET_COLUMNS = sheetColumns(VILLA_IMPORT_COLUMNS, VILLA_IGNORED_COLUMNS).map((column) =>
  column.key === H.budget ? { ...column, currencyKey: H.currency } : column,
);

// The villas that passed the MEW inspection: the columns of the MEW Inspection Passed page, the same in the workbook and
// the PDF (this file is not imported back).
const MEW_STATE_TEXT: Record<VillaListItemDto["mewAcState"], string> = {
  NOT_SUBMITTED: "Not submitted",
  RUNNING: "Running",
  APPROVED: "Approved",
};
const MEW_PASSED_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("ownerName", COLUMN_TITLES.ownerName, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("mewAcState", COLUMN_TITLES.mewAcState, "text"),
  column("mewElecState", COLUMN_TITLES.mewElecState, "text"),
  column("mewInspectionDate", COLUMN_TITLES.mewInspectionDate, "date"),
  column("mewPassedAt", COLUMN_TITLES.mewPassedAt, "datetime"),
  column("mewPassedBy", COLUMN_TITLES.mewPassedBy, "text"),
  column("electricityConnectionDate", COLUMN_TITLES.electricityConnectionDate, "date"),
];

// The MEW follow-up list: where each villa's MEW file stands. The stage is the page's: waiting for an approval, both
// approved and ready for inspection, or already on the inspection list.
const MEW_FOLLOW_UP_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("ownerName", COLUMN_TITLES.ownerName, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("contractor", COLUMN_TITLES.contractor, "text"),
  column("progress", COLUMN_TITLES.progress, "text"),
  column("mewAcState", COLUMN_TITLES.mewAcState, "text"),
  column("mewElecState", COLUMN_TITLES.mewElecState, "text"),
  column("mewInspectionDate", COLUMN_TITLES.mewInspectionDate, "date"),
  column("mewStage", COLUMN_TITLES.mewStage, "text"),
  column("mewFollowUpSince", COLUMN_TITLES.mewFollowUpSince, "datetime"),
  column("mewFollowUpBy", COLUMN_TITLES.mewFollowUpBy, "text"),
];

function mewStageText(item: VillaListItemDto): string {
  if (item.mewInspection) return "On MEW inspection";
  return item.mewAcState === "APPROVED" && item.mewElecState === "APPROVED"
    ? "Ready for inspection"
    : "Waiting for approval";
}

function mewFollowUpRow(item: VillaListItemDto): ExportRow {
  const mark = item.mewFollowUp;
  return {
    villaNumber: item.villaNumber,
    ownerName: item.ownerName ?? "",
    location: item.location,
    contractor: item.contractor?.name ?? "",
    progress: formatPercent(item.progress),
    mewAcState: MEW_STATE_TEXT[item.mewAcState],
    mewElecState: MEW_STATE_TEXT[item.mewElecState],
    mewInspectionDate: asDate(item.mewInspectionDate),
    mewStage: mewStageText(item),
    mewFollowUpSince: mark ? new Date(mark.at) : null,
    mewFollowUpBy: mark?.by?.name ?? "",
  };
}

// The MEW inspection list: each villa's approvals, the inspection day and how far it is, its report, and when it was put on
// the list (and by whom).
const MEW_INSPECTION_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("ownerName", COLUMN_TITLES.ownerName, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("contractor", COLUMN_TITLES.contractor, "text"),
  column("mewAcState", COLUMN_TITLES.mewAcState, "text"),
  column("mewElecState", COLUMN_TITLES.mewElecState, "text"),
  column("mewInspectionDate", COLUMN_TITLES.mewInspectionDate, "date"),
  column("mewInspectionDue", COLUMN_TITLES.mewInspectionDue, "text"),
  column("mewReport", COLUMN_TITLES.mewReport, "text"),
  column("mewReportUploadedAt", COLUMN_TITLES.mewReportUploadedAt, "datetime"),
  column("mewInspectionSince", COLUMN_TITLES.mewFollowUpSince, "datetime"),
  column("mewInspectionBy", COLUMN_TITLES.mewFollowUpBy, "text"),
];

type VillaWithReport = VillaListItemDto & { report: MewReportDto | null };

// How far the inspection day is from today (a day of APP_TIMEZONE), as the page says it.
function inspectionDue(day: string | null, today: string): string {
  if (day === null) return "Not scheduled";
  const days = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  if (days === 0) return "Today";
  if (days > 0) return days === 1 ? "In 1 day" : `In ${days} days`;
  return days === -1 ? "1 day late" : `${-days} days late`;
}

function mewInspectionRow(item: VillaWithReport, today: string): ExportRow {
  const mark = item.mewInspection;
  return {
    villaNumber: item.villaNumber,
    ownerName: item.ownerName ?? "",
    location: item.location,
    contractor: item.contractor?.name ?? "",
    mewAcState: MEW_STATE_TEXT[item.mewAcState],
    mewElecState: MEW_STATE_TEXT[item.mewElecState],
    mewInspectionDate: asDate(item.mewInspectionDate),
    mewInspectionDue: inspectionDue(item.mewInspectionDate, today),
    mewReport: item.report?.name ?? "",
    mewReportUploadedAt: item.report ? new Date(item.report.uploadedAt) : null,
    mewInspectionSince: mark ? new Date(mark.at) : null,
    mewInspectionBy: mark?.by?.name ?? "",
  };
}

function mewPassedRow(item: VillaListItemDto): ExportRow {
  const passed = item.mewInspectionPassed;
  return {
    villaNumber: item.villaNumber,
    ownerName: item.ownerName ?? "",
    location: item.location,
    mewAcState: MEW_STATE_TEXT[item.mewAcState],
    mewElecState: MEW_STATE_TEXT[item.mewElecState],
    mewInspectionDate: asDate(item.mewInspectionDate),
    mewPassedAt: passed ? new Date(passed.at) : null,
    mewPassedBy: passed?.by?.name ?? "",
    electricityConnectionDate: asDate(item.electricityConnectionDate),
  };
}

// The Monthly Payments page: each villa's progress now, its last payment, and what its contractor is owed, with the
// months the owed work was finished in. Amounts are KWD, written as numbers with three decimals in a workbook.
const MONTHLY_PAYMENT_COLUMNS: ExportColumn[] = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("contractor", COLUMN_TITLES.contractor, "text"),
  column("progressNow", COLUMN_TITLES.progressNow, "text"),
  column("lastUpdate", COLUMN_TITLES.lastUpdate, "datetime"),
  column("paidProgress", COLUMN_TITLES.paidProgress, "text"),
  column("lastPaymentDate", COLUMN_TITLES.lastPaymentDate, "datetime"),
  { ...column("lastPaymentAmount", COLUMN_TITLES.lastPaymentAmount, "amount"), currencyKey: "currency" },
  column("unpaidProgress", COLUMN_TITLES.unpaidProgress, "text"),
  column("owedMonths", COLUMN_TITLES.owedMonths, "text"),
  { ...column("workOrderValue", COLUMN_TITLES.workOrderValue, "amount"), currencyKey: "currency" },
  { ...column("owedNow", COLUMN_TITLES.owedNow, "amount"), currencyKey: "currency" },
];

function monthlyPaymentRow(item: MonthlyProgressItemDto): ExportRow {
  return {
    villaNumber: item.villa.villaNumber,
    location: item.villa.location,
    contractor: item.contractor?.name ?? "",
    progressNow: formatPercent(item.currentProgress),
    lastUpdate: item.lastUpdatedAt === null ? null : new Date(item.lastUpdatedAt),
    paidProgress: formatPercent(item.paidProgress),
    lastPaymentDate: item.lastPayment ? new Date(item.lastPayment.paidAt) : null,
    lastPaymentAmount: item.lastPayment ? moneyCell(item.lastPayment.amountMinor, "KWD") : null,
    unpaidProgress: formatPercent(item.unpaidProgress),
    // "2026-11 +40%, 2026-12 +20%": each month and the progress finished in it.
    owedMonths: item.months
      .map(
        (month) =>
          `${month.month} +${formatPercent(Math.round((month.toRatio - month.fromRatio) * 10) / 10)}`,
      )
      .join(", "),
    workOrderValue: moneyCell(item.workOrderMinor, "KWD"),
    owedNow: moneyCell(item.dueMinor, "KWD"),
    // Not a column: the currency the amounts are shown in.
    currency: "KWD",
  };
}

function villaPdfRow(item: VillaListItemDto): ExportRow {
  return {
    villaNumber: item.villaNumber,
    ownerName: item.ownerName ?? "",
    area: item.area,
    block: item.block,
    plot: item.plot,
    civilEngineer: item.civilEngineer.name,
    electricalEngineer: item.electricalEngineer?.name ?? "",
    contractor: item.contractor?.name ?? "",
    startDate: asDate(item.startDate),
    targetDate: asDate(item.targetDate),
    budget: formatMoney(item.budgetMinor, item.currency),
    progress: formatPercent(item.progress),
    createdAt: new Date(item.createdAt),
  };
}

// The areas and the parties are written as the import reads them (see VillaReferences). The budget is a number in major units.
function villaSheetRow(item: VillaListItemDto, references: VillaReferences): ExportRow {
  return {
    [H.villaNumber]: item.villaNumber,
    [H.ownerName]: orNull(item.ownerName),
    [H.area]: references.area({ id: item.areaId, name: item.area }),
    [H.block]: item.block,
    [H.plot]: item.plot,
    [H.contractor]: item.contractor === null ? null : references.party("contractor", item.contractor),
    [H.electricalEngineer]:
      item.electricalEngineer === null
        ? null
        : references.party("electricalEngineer", item.electricalEngineer),
    [H.civilEngineer]: references.party("civilEngineer", item.civilEngineer),
    [H.startDate]: asDate(item.startDate),
    [H.targetDate]: asDate(item.targetDate),
    [H.budget]: moneyCell(item.budgetMinor, item.currency),
    [H.currency]: item.budgetMinor === null ? null : item.currency,
    [H.progress]: formatPercent(item.progress),
    [H.createdAt]: new Date(item.createdAt),
  };
}

const PEOPLE_COLUMNS = [
  column("name", COLUMN_TITLES.name, "text"),
  column("phone", COLUMN_TITLES.phone, "text"),
  column("email", COLUMN_TITLES.email, "text"),
  column("status", COLUMN_TITLES.status, "text"),
  column("villaCount", COLUMN_TITLES.villaCount, "integer"),
  column("createdAt", COLUMN_TITLES.createdAt, "datetime"),
];

function personRow(item: ContractorDto | CivilEngineerDto | ElectricalEngineerDto): ExportRow {
  return {
    name: item.name,
    phone: item.phone,
    email: item.email ?? "",
    status: PARTY_STATUS_LABELS[item.status],
    villaCount: item.villaCount,
    createdAt: new Date(item.createdAt),
  };
}

const CONTRACTOR_SHEET_COLUMNS = sheetColumns(CONTRACTOR_IMPORT_COLUMNS, CONTRACTOR_IGNORED_COLUMNS);

function contractorSheetRow(item: ContractorDto): ExportRow {
  return {
    [H.name]: item.name,
    [H.phone]: item.phone,
    [H.email]: orNull(item.email),
    [H.status]: PARTY_STATUS_LABELS[item.status],
    [H.villaCount]: item.villaCount,
    [H.createdAt]: new Date(item.createdAt),
  };
}

const AREA_COLUMNS = [
  column("name", COLUMN_TITLES.name, "text"),
  column("city", COLUMN_TITLES.city, "text"),
  column("villaCount", COLUMN_TITLES.villaCount, "integer"),
  column("createdAt", COLUMN_TITLES.createdAt, "datetime"),
];

function areaRow(item: AreaDto): ExportRow {
  return {
    name: item.name,
    city: item.city,
    villaCount: item.villaCount,
    createdAt: new Date(item.createdAt),
  };
}

// One row per item and store: the stock of every item in every store (or in the store the list was filtered to).
const STORE_ITEM_COLUMNS = [
  column("store", COLUMN_TITLES.store, "text"),
  { ...column("item", COLUMN_TITLES.item, "text"), textColor: itemNameColor },
  column("category", COLUMN_TITLES.category, "text"),
  column("factory", COLUMN_TITLES.factory, "text"),
  column("unit", COLUMN_TITLES.unit, "text"),
  column("stock", COLUMN_TITLES.stock, "decimal"),
  column("minimumStock", COLUMN_TITLES.minimumStock, "decimal"),
  column("unitPrice", COLUMN_TITLES.unitPrice, "decimal"),
  column("stockValue", COLUMN_TITLES.stockValue, "decimal"),
  column("stockStatus", COLUMN_TITLES.stockStatus, "text"),
  column("active", COLUMN_TITLES.active, "boolean"),
  column("lastMovement", COLUMN_TITLES.lastMovement, "datetime"),
  column("notes", COLUMN_TITLES.notes, "text"),
  column("createdAt", COLUMN_TITLES.createdAt, "datetime"),
];

type StoreStockLine = { item: StoreItemDto; stock: StoreItemDto["stocks"][number] };

// Where an item stands in a store, as the page shows it: inactive, out of stock, low (at or below its minimum), or nothing.
const storeStockStatus = ({ item, stock }: StoreStockLine): string | null =>
  !item.active ? "Inactive" : stock.quantity === 0 ? "Out of stock" : stock.low ? "Low" : null;

function storeItemRow(line: StoreStockLine): ExportRow {
  const { item, stock } = line;
  return {
    store: stock.warehouse.name,
    item: item.name,
    category: STORE_CATEGORY_LABELS[item.category],
    factory: item.factory?.name ?? null,
    unit: item.unit,
    stock: stock.quantity,
    minimumStock: item.minQuantity,
    unitPrice: item.unitPriceMinor === null ? null : item.unitPriceMinor / 1000,
    stockValue: item.unitPriceMinor === null ? null : Math.round(stock.quantity * item.unitPriceMinor) / 1000,
    stockStatus: storeStockStatus(line),
    active: item.active,
    lastMovement: asDate(item.lastMovementAt),
    notes: orNull(item.notes),
    createdAt: new Date(item.createdAt),
  };
}

const STORE_MOVEMENT_COLUMNS = [
  column("movementDate", COLUMN_TITLES.movementDate, "date"),
  column("store", COLUMN_TITLES.store, "text"),
  { ...column("item", COLUMN_TITLES.item, "text"), textColor: itemNameColor },
  column("category", COLUMN_TITLES.category, "text"),
  column("movement", COLUMN_TITLES.movement, "text"),
  column("change", COLUMN_TITLES.change, "decimal"),
  column("unit", COLUMN_TITLES.unit, "text"),
  column("stockAfter", COLUMN_TITLES.stockAfter, "decimal"),
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("party", COLUMN_TITLES.party, "text"),
  column("reference", COLUMN_TITLES.reference, "text"),
  column("notes", COLUMN_TITLES.notes, "text"),
  column("createdBy", COLUMN_TITLES.createdBy, "text"),
  column("createdAt", COLUMN_TITLES.createdAt, "datetime"),
];

// The usage report by item: what came in and went out in the period, and its value.
const STORE_USAGE_ITEM_COLUMNS = [
  { ...column("item", COLUMN_TITLES.item, "text"), textColor: itemNameColor },
  column("factory", COLUMN_TITLES.factory, "text"),
  column("unit", COLUMN_TITLES.unit, "text"),
  column("received", COLUMN_TITLES.received, "decimal"),
  column("issued", COLUMN_TITLES.issued, "decimal"),
  column("receivedValue", COLUMN_TITLES.receivedValue, "decimal"),
  column("issuedValue", COLUMN_TITLES.issuedValue, "decimal"),
  column("unpricedMovements", COLUMN_TITLES.unpricedMovements, "integer"),
];

const fils = (minor: number): number => minor / 1000;

function storeUsageItemRow(item: StoreUsageItemDto): ExportRow {
  return {
    item: item.name,
    factory: item.factory,
    unit: item.unit,
    received: item.received,
    issued: item.issued,
    receivedValue: fils(item.receivedValueMinor),
    issuedValue: fils(item.issuedValueMinor),
    unpricedMovements: item.unpriced,
  };
}

// The usage report by villa: how many issues went to each villa in the period, and their value.
const STORE_USAGE_VILLA_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("issues", COLUMN_TITLES.issues, "integer"),
  column("issuedValue", COLUMN_TITLES.issuedValue, "decimal"),
  column("unpricedMovements", COLUMN_TITLES.unpricedMovements, "integer"),
];

function storeUsageVillaRow(item: StoreUsageVillaDto): ExportRow {
  return {
    villaNumber: item.villaNumber,
    issues: item.issues,
    issuedValue: fils(item.issuedValueMinor),
    unpricedMovements: item.unpriced,
  };
}

// A transfer names the other store where a receipt names its supplier: "To Khitan" out of Mutlaa, "From Mutlaa" into Khitan.
const storeMovementParty = (item: StoreMovementDto): string | null =>
  item.transfer ? `${item.change < 0 ? "To" : "From"} ${item.transfer.warehouse.name}` : orNull(item.party);

function storeMovementRow(item: StoreMovementDto): ExportRow {
  return {
    movementDate: asDate(item.movedOn),
    store: item.warehouse.name,
    item: item.item.name,
    category: STORE_CATEGORY_LABELS[item.item.category],
    movement: STORE_MOVEMENT_KIND_LABELS[item.kind],
    change: item.change,
    unit: item.item.unit,
    stockAfter: item.balanceAfter,
    villaNumber: item.villa?.villaNumber ?? null,
    party: storeMovementParty(item),
    reference: orNull(item.reference),
    notes: orNull(item.note),
    createdBy: item.createdBy?.name ?? null,
    createdAt: new Date(item.createdAt),
  };
}

const AUDIT_COLUMNS = [
  column("time", COLUMN_TITLES.time, "datetime"),
  column("actorName", COLUMN_TITLES.actorName, "text"),
  column("actorEmail", COLUMN_TITLES.actorEmail, "text"),
  column("action", COLUMN_TITLES.action, "text"),
  column("entity", COLUMN_TITLES.entity, "text"),
  column("entityId", COLUMN_TITLES.entityId, "text"),
  column("ip", COLUMN_TITLES.ip, "text"),
  column("userAgent", COLUMN_TITLES.userAgent, "text"),
  column("requestId", COLUMN_TITLES.requestId, "text"),
];

function auditRow(item: AuditLogListItemDto): ExportRow {
  return {
    time: new Date(item.createdAt),
    actorName: item.actor?.name ?? REPORT.system,
    actorEmail: item.actor?.email ?? "",
    // The words a person reads, in English like the rest of the file, from the stored codes (not from the list item,
    // whose labels follow the language of whoever asked).
    action: actionLabel(item.action, "en"),
    entity: entityLabel(item.entityCode, "en"),
    entityId: item.entityId ?? "",
    ip: item.ip ?? "",
    userAgent: item.userAgent ?? "",
    requestId: item.requestId ?? "",
  };
}

const OPEN_WORK_PDF_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("elecPhase", COLUMN_TITLES.elecPhase, "text"),
  column("status", COLUMN_TITLES.status, "text"),
  column("priority", COLUMN_TITLES.priority, "text"),
  column("progress", COLUMN_TITLES.progress, "text"),
  column("contractor", COLUMN_TITLES.contractor, "text"),
  column("startDate", COLUMN_TITLES.startDate, "date"),
  column("endDate", COLUMN_TITLES.endDate, "date"),
  column("overdue", COLUMN_TITLES.overdue, "text"),
  column("overdueDays", COLUMN_TITLES.overdueDays, "integer"),
  column("createdBy", COLUMN_TITLES.createdBy, "text"),
  column("createdAt", COLUMN_TITLES.createdAt, "datetime"),
  column("updatedAt", COLUMN_TITLES.updatedAt, "datetime"),
];

const OPEN_WORK_SHEET_COLUMNS = sheetColumns(OPEN_WORK_IMPORT_COLUMNS, OPEN_WORK_IGNORED_COLUMNS);

function openWorkSheetRow(item: OpenWorkDto): ExportRow {
  return {
    [H.villaNumber]: item.villa.villaNumber,
    [H.elecPhase]: item.elecPhase.name,
    [H.status]: WORK_STATUS_LABELS[item.status],
    [H.priority]: PRIORITY_LABELS[item.priority],
    [H.progress]: item.progress,
    [H.contractor]: item.contractor?.name ?? null,
    [H.startDate]: asDate(item.startDate),
    [H.endDate]: asDate(item.endDate),
    [H.location]: item.villa.location,
    [H.overdue]: formatBoolean(item.overdue),
    [H.overdueDays]: item.overdue ? item.overdueDays : null,
    [H.createdBy]: item.createdBy?.name ?? null,
    [H.createdAt]: new Date(item.createdAt),
    [H.updatedAt]: new Date(item.updatedAt),
  };
}

function openWorkPdfRow(item: OpenWorkDto): ExportRow {
  return {
    villaNumber: item.villa.villaNumber,
    location: item.villa.location,
    elecPhase: item.elecPhase.name,
    status: WORK_STATUS_LABELS[item.status],
    priority: PRIORITY_LABELS[item.priority],
    // A whole number of percent, unlike a villa's average.
    progress: `${item.progress}%`,
    contractor: item.contractor?.name ?? "",
    startDate: asDate(item.startDate),
    endDate: asDate(item.endDate),
    overdue: formatBoolean(item.overdue),
    overdueDays: item.overdue ? item.overdueDays : null,
    createdBy: item.createdBy?.name ?? "",
    createdAt: new Date(item.createdAt),
    updatedAt: new Date(item.updatedAt),
  };
}

const DAILY_REPORT_PDF_COLUMNS = [
  column("reportDate", COLUMN_TITLES.reportDate, "date"),
  column("contractor", COLUMN_TITLES.contractor, "text"),
  column("electricalEngineer", COLUMN_TITLES.electricalEngineer, "text"),
  column("weather", COLUMN_TITLES.weather, "text"),
  column("workersCount", COLUMN_TITLES.workersCount, "integer"),
  column("notes", COLUMN_TITLES.notes, "text"),
];

const DAILY_REPORT_SHEET_COLUMNS = sheetColumns(DAILY_REPORT_IMPORT_COLUMNS, DAILY_REPORT_IGNORED_COLUMNS);

// The contractor and the engineer are written as the import reads them (see VillaReferences): the name, or the phone when another
// record of the kind has that name.
function dailyReportSheetRow(item: DailyReportDto, references: VillaReferences): ExportRow {
  return {
    [H.reportDate]: asDate(item.reportDate),
    [H.contractor]: references.party("contractor", item.contractor),
    [H.electricalEngineer]: references.party("electricalEngineer", item.preparedBy),
    [H.weather]: WEATHER_LABELS[item.weather],
    [H.workersCount]: item.workersCount,
    // The whole text, however long.
    [H.notes]: orNull(item.notes),
  };
}

function dailyReportPdfRow(item: DailyReportDto): ExportRow {
  return {
    reportDate: asDate(item.reportDate),
    contractor: item.contractor.name,
    electricalEngineer: item.preparedBy.name,
    weather: WEATHER_LABELS[item.weather],
    workersCount: item.workersCount,
    // The whole text, however long: the spreadsheet keeps all of it and the PDF wraps it to a few lines.
    notes: item.notes ?? "",
  };
}

const SMALL_WORK_PDF_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("startDate", COLUMN_TITLES.startDate, "date"),
  column("endDate", COLUMN_TITLES.endDate, "date"),
  column("description", COLUMN_TITLES.description, "text"),
  column("contractor", COLUMN_TITLES.contractor, "text"),
  column("status", COLUMN_TITLES.status, "text"),
  column("deadline", COLUMN_TITLES.deadline, "datetime"),
  column("dueStatus", COLUMN_TITLES.dueStatus, "text"),
  column("createdBy", COLUMN_TITLES.createdBy, "text"),
  column("createdAt", COLUMN_TITLES.createdAt, "datetime"),
  column("updatedAt", COLUMN_TITLES.updatedAt, "datetime"),
];

// Where a work stands against its deadline, as the list shows it: overdue, due soon, or nothing (on time, or done).
const smallWorkDue = (item: SmallWorkDto): string =>
  item.overdue ? "Overdue" : item.dueSoon ? "Due soon" : "";

const SMALL_WORK_SHEET_COLUMNS = sheetColumns(SMALL_WORK_IMPORT_COLUMNS, SMALL_WORK_IGNORED_COLUMNS);

// The contractor is written as the import reads it (see VillaReferences): its name, or its phone when another contractor has
// that name.
function smallWorkSheetRow(item: SmallWorkDto, references: VillaReferences): ExportRow {
  return {
    [H.villaNumber]: item.villa.villaNumber,
    [H.startDate]: asDate(item.startDate),
    [H.endDate]: asDate(item.endDate),
    [H.description]: item.description,
    [H.contractor]: references.party("contractor", item.contractor),
    [H.status]: SMALL_WORK_STATUS_LABELS[item.status],
    [H.location]: item.villa.location,
    [H.deadline]: new Date(item.deadlineAt),
    [H.dueStatus]: smallWorkDue(item) || null,
    [H.createdBy]: item.createdBy?.name ?? null,
    [H.createdAt]: new Date(item.createdAt),
    [H.updatedAt]: new Date(item.updatedAt),
  };
}

function smallWorkPdfRow(item: SmallWorkDto): ExportRow {
  return {
    villaNumber: item.villa.villaNumber,
    location: item.villa.location,
    startDate: asDate(item.startDate),
    endDate: asDate(item.endDate),
    description: item.description,
    contractor: item.contractor.name,
    status: SMALL_WORK_STATUS_LABELS[item.status],
    deadline: new Date(item.deadlineAt),
    dueStatus: smallWorkDue(item),
    createdBy: item.createdBy?.name ?? "",
    createdAt: new Date(item.createdAt),
    updatedAt: new Date(item.updatedAt),
  };
}

const SITE_REPORT_PDF_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("visitDate", COLUMN_TITLES.visitDate, "date"),
  column("title", COLUMN_TITLES.title, "text"),
  column("type", COLUMN_TITLES.type, "text"),
  column("rating", COLUMN_TITLES.rating, "integer"),
  column("inspector", COLUMN_TITLES.inspector, "text"),
  column("findings", COLUMN_TITLES.findings, "text"),
  column("recommendations", COLUMN_TITLES.recommendations, "text"),
];

const SITE_REPORT_SHEET_COLUMNS = sheetColumns(SITE_REPORT_IMPORT_COLUMNS, SITE_REPORT_IGNORED_COLUMNS);

function siteReportSheetRow(item: SiteReportDto): ExportRow {
  return {
    [H.villaNumber]: item.villa.villaNumber,
    [H.title]: item.title,
    [H.visitDate]: asDate(item.visitDate),
    [H.inspector]: item.inspector,
    [H.type]: SITE_REPORT_TYPE_LABELS[item.type],
    [H.rating]: item.rating,
    // The whole text, however long.
    [H.findings]: item.findings,
    [H.recommendations]: orNull(item.recommendations),
    [H.location]: item.villa.location,
  };
}

function siteReportPdfRow(item: SiteReportDto): ExportRow {
  return {
    villaNumber: item.villa.villaNumber,
    location: item.villa.location,
    visitDate: asDate(item.visitDate),
    title: item.title,
    type: SITE_REPORT_TYPE_LABELS[item.type],
    rating: item.rating,
    inspector: item.inspector,
    // The whole text, however long: the spreadsheet keeps all of it and the PDF wraps it to a few lines.
    findings: item.findings,
    recommendations: item.recommendations ?? "",
  };
}

const DAILY_LABOUR_PDF_COLUMNS = [
  column("villaNumber", COLUMN_TITLES.villaNumber, "text"),
  column("location", COLUMN_TITLES.location, "text"),
  column("labourDate", COLUMN_TITLES.labourDate, "date"),
  column("contractor", COLUMN_TITLES.contractor, "text"),
  column("labourCount", COLUMN_TITLES.labourCount, "integer"),
  column("notes", COLUMN_TITLES.notes, "text"),
];

const DAILY_LABOUR_SHEET_COLUMNS = sheetColumns(DAILY_LABOUR_IMPORT_COLUMNS, DAILY_LABOUR_IGNORED_COLUMNS);

function dailyLabourSheetRow(item: DailyLabourDto): ExportRow {
  return {
    [H.villaNumber]: item.villa.villaNumber,
    [H.labourDate]: asDate(item.labourDate),
    [H.labourCount]: item.labourCount,
    [H.contractor]: item.contractor.name,
    [H.notes]: orNull(item.notes),
    [H.location]: item.villa.location,
  };
}

function dailyLabourPdfRow(item: DailyLabourDto): ExportRow {
  return {
    villaNumber: item.villa.villaNumber,
    location: item.villa.location,
    labourDate: asDate(item.labourDate),
    contractor: item.contractor.name,
    labourCount: item.labourCount,
    notes: item.notes ?? "",
  };
}

type SummaryVilla = {
  villaNumber: string;
  area: string;
  block: string;
  plot: string;
  startDate: string | null;
  targetDate: string | null;
};

const SUMMARY_COLUMNS = [
  VILLA_COLUMNS.villaNumber,
  VILLA_COLUMNS.area,
  VILLA_COLUMNS.block,
  VILLA_COLUMNS.plot,
  VILLA_COLUMNS.startDate,
  VILLA_COLUMNS.targetDate,
];

function summaryRow(item: SummaryVilla): ExportRow {
  return {
    villaNumber: item.villaNumber,
    area: item.area,
    block: item.block,
    plot: item.plot,
    startDate: asDate(item.startDate),
    targetDate: asDate(item.targetDate),
  };
}

const tooLarge = (ctx: RequestContext): AppError =>
  new AppError(422, t(ctx.locale, "errors.exportTooLarge"), "EXPORT_TOO_LARGE");

const nextTick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

type Writers = Record<ExportFormat, ExportWriter>;

export type ExportDependencies = {
  villas?: VillasService;
  monthlyProgress?: Pick<MonthlyProgressService, "list">;
  mewReports?: Pick<MewInspectionReportsService, "ofVillas">;
  contractors?: ContractorsService;
  civilEngineers?: CivilEngineersService;
  electricalEngineers?: ElectricalEngineersService;
  areas?: AreasService;
  auditLogs?: AuditService;
  openWorks?: OpenWorksService;
  dailyReports?: DailyReportsService;
  smallWorks?: SmallWorksService;
  siteReports?: SiteReportsService;
  dailyLabour?: DailyLabourService;
  store?: Pick<StoreService, "listItems" | "listMovements" | "warehouses" | "usageByItem" | "usageByVilla">;
  writers?: Writers;
  now?: () => Date;
};

// Every export asks the module's own list service for its rows, with the filters the list endpoint was given,
// so an export and its list can never disagree about what matches. The first page doubles as the count: past
// the cap the request is refused before anything is generated.
export class ExportsService {
  private readonly villas: VillasService;
  private readonly monthlyProgress: Pick<MonthlyProgressService, "list">;
  private readonly mewReports: Pick<MewInspectionReportsService, "ofVillas">;
  private readonly contractors: ContractorsService;
  private readonly civilEngineers: CivilEngineersService;
  private readonly electricalEngineers: ElectricalEngineersService;
  private readonly areas: AreasService;
  private readonly auditLogs: AuditService;
  private readonly openWorks: OpenWorksService;
  private readonly dailyReports: DailyReportsService;
  private readonly smallWorks: SmallWorksService;
  private readonly siteReports: SiteReportsService;
  private readonly dailyLabour: DailyLabourService;
  private readonly store: Pick<
    StoreService,
    "listItems" | "listMovements" | "warehouses" | "usageByItem" | "usageByVilla"
  >;
  private readonly writers: Writers;
  private readonly now: () => Date;

  constructor(dependencies: ExportDependencies = {}) {
    this.villas = dependencies.villas ?? new VillasService();
    this.monthlyProgress = dependencies.monthlyProgress ?? new MonthlyProgressService();
    this.mewReports = dependencies.mewReports ?? new MewInspectionReportsService();
    this.contractors = dependencies.contractors ?? new ContractorsService();
    this.civilEngineers = dependencies.civilEngineers ?? new CivilEngineersService();
    this.electricalEngineers = dependencies.electricalEngineers ?? new ElectricalEngineersService();
    this.areas = dependencies.areas ?? new AreasService();
    this.auditLogs = dependencies.auditLogs ?? new AuditService();
    this.openWorks = dependencies.openWorks ?? new OpenWorksService();
    this.dailyReports = dependencies.dailyReports ?? new DailyReportsService();
    this.smallWorks = dependencies.smallWorks ?? new SmallWorksService();
    this.siteReports = dependencies.siteReports ?? new SiteReportsService();
    this.dailyLabour = dependencies.dailyLabour ?? new DailyLabourService();
    this.store = dependencies.store ?? new StoreService();
    this.writers = dependencies.writers ?? { xlsx: writeXlsx, pdf: writePdf };
    this.now = dependencies.now ?? (() => new Date());
  }

  async villasExport(
    { format, query, columns, describe }: ParsedExport<ListVillasQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    // Filtered to the villas that passed the MEW inspection, it is the MEW Inspection Passed list's own file.
    // Filtered to the MEW inspection list (and not to the passed villas), it is that page's own file, with each villa's report.
    if (query.mewInspection === true && query.mewInspectionPassed !== true) {
      const today = localDayOf(this.now(), env.APP_TIMEZONE);
      return this.run<VillaWithReport>(
        {
          names: EXPORT_NAMES.mewInspection,
          action: "export.villas",
          entity: "Villa",
          columns: MEW_INSPECTION_COLUMNS,
          filters: describeFilters(query),
          applied: appliedFilters(query),
          fetch: async (page) => {
            const { items, meta } = await this.villas.list({ ...query, page });
            const reports = await this.mewReports.ofVillas(items.map((item) => item.id));
            const byVilla = new Map(reports.map((report) => [report.villaId, report]));
            return {
              items: items.map((item) => ({ ...item, report: byVilla.get(item.id) ?? null })),
              total: meta.total,
              extra: undefined,
            };
          },
          toRow: (item) => mewInspectionRow(item, today),
        },
        { format, columns, describe },
        actor,
        ctx,
      );
    }
    // Filtered to the MEW follow-up list (and not to the passed villas), it is that page's own file.
    if (query.mewFollowUp === true && query.mewInspectionPassed !== true) {
      return this.run(
        {
          names: EXPORT_NAMES.mewFollowUp,
          action: "export.villas",
          entity: "Villa",
          columns: MEW_FOLLOW_UP_COLUMNS,
          filters: describeFilters(query),
          applied: appliedFilters(query),
          fetch: async (page) => {
            const { items, meta } = await this.villas.list({ ...query, page });
            return { items, total: meta.total, extra: undefined };
          },
          toRow: mewFollowUpRow,
        },
        { format, columns, describe },
        actor,
        ctx,
      );
    }
    if (query.mewInspectionPassed === true) {
      return this.run(
        {
          names: EXPORT_NAMES.mewInspectionPassed,
          action: "export.villas",
          entity: "Villa",
          columns: MEW_PASSED_COLUMNS,
          filters: describeFilters(query),
          applied: appliedFilters(query),
          fetch: async (page) => {
            const { items, meta } = await this.villas.list({ ...query, page });
            return { items, total: meta.total, extra: undefined };
          },
          toRow: mewPassedRow,
        },
        { format, columns, describe },
        actor,
        ctx,
      );
    }
    const references = format === "xlsx" ? await this.villas.referenceBook() : undefined;
    return this.run(
      {
        names: EXPORT_NAMES.villas,
        action: "export.villas",
        entity: "Villa",
        columns: VILLAS_SHEET_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        pdf: { columns: VILLAS_PDF_COLUMNS, toRow: villaPdfRow },
        fetch: async (page) => {
          const { items, meta } = await this.villas.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: (item) => (references === undefined ? villaPdfRow(item) : villaSheetRow(item, references)),
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  // The Monthly Payments page as a file: the same filters and sort, every villa they match, with the totals above.
  monthlyPaymentsExport(
    { format, query, columns, describe }: ParsedExport<MonthlyProgressQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    type Summary = Awaited<ReturnType<MonthlyProgressService["list"]>>["summary"];
    return this.run<MonthlyProgressItemDto, Summary>(
      {
        names: EXPORT_NAMES.monthlyPayments,
        action: "export.monthly-payments",
        entity: "ProgressPayment",
        columns: MONTHLY_PAYMENT_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const { items, meta, summary } = await this.monthlyProgress.list({ ...query, page });
          return { items, total: meta.total, extra: summary };
        },
        toRow: monthlyPaymentRow,
        summary: ({ extra }) => [
          ["Villas", String(extra.villaCount)],
          ["Villas owed money", String(extra.owedCount)],
          ["Owed now, all villas", formatMoney(extra.totalDueMinor, "KWD")],
          ["Owed but no Work Order Value", String(extra.missingWorkOrderCount)],
        ],
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  openWorksExport(
    { format, query, columns, describe }: ParsedExport<ListOpenWorksQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.openWorks,
        action: "export.open-works",
        entity: "WorkItem",
        columns: OPEN_WORK_SHEET_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        pdf: { columns: OPEN_WORK_PDF_COLUMNS, toRow: openWorkPdfRow },
        fetch: async (page) => {
          const { items, meta } = await this.openWorks.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: openWorkSheetRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  async dailyReportsExport(
    { format, query, columns, describe }: ParsedExport<ListDailyReportsQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    const references = format === "xlsx" ? await this.villas.referenceBook() : undefined;
    return this.run(
      {
        names: EXPORT_NAMES.dailyReports,
        action: "export.daily-reports",
        entity: "DailyReport",
        columns: DAILY_REPORT_SHEET_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        pdf: { columns: DAILY_REPORT_PDF_COLUMNS, toRow: dailyReportPdfRow },
        fetch: async (page) => {
          const { items, meta } = await this.dailyReports.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: (item) =>
          references === undefined ? dailyReportPdfRow(item) : dailyReportSheetRow(item, references),
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  async smallWorksExport(
    { format, query, columns, describe }: ParsedExport<ListSmallWorksQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    const references = format === "xlsx" ? await this.villas.referenceBook() : undefined;
    return this.run(
      {
        names: EXPORT_NAMES.smallWorks,
        action: "export.small-works",
        entity: "DailySmallWork",
        columns: SMALL_WORK_SHEET_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        pdf: { columns: SMALL_WORK_PDF_COLUMNS, toRow: smallWorkPdfRow },
        fetch: async (page) => {
          const { items, meta } = await this.smallWorks.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: (item) =>
          references === undefined ? smallWorkPdfRow(item) : smallWorkSheetRow(item, references),
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  siteReportsExport(
    { format, query, columns, describe }: ParsedExport<ListSiteReportsQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.siteReports,
        action: "export.site-reports",
        entity: "SiteReport",
        columns: SITE_REPORT_SHEET_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        pdf: { columns: SITE_REPORT_PDF_COLUMNS, toRow: siteReportPdfRow },
        fetch: async (page) => {
          const { items, meta } = await this.siteReports.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: siteReportSheetRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  dailyLabourExport(
    { format, query, columns, describe }: ParsedExport<ListDailyLabourQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.dailyLabour,
        action: "export.daily-labour",
        entity: "DailyLabour",
        columns: DAILY_LABOUR_SHEET_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        pdf: { columns: DAILY_LABOUR_PDF_COLUMNS, toRow: dailyLabourPdfRow },
        fetch: async (page) => {
          const { items, meta } = await this.dailyLabour.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: dailyLabourSheetRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  contractorsExport(
    { format, query, columns, describe }: ParsedExport<ListContractorsQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.contractors,
        action: "export.contractors",
        entity: "Contractor",
        columns: CONTRACTOR_SHEET_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        pdf: { columns: PEOPLE_COLUMNS, toRow: personRow },
        fetch: async (page) => {
          const { items, meta } = await this.contractors.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: contractorSheetRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  civilEngineersExport(
    { format, query, columns, describe }: ParsedExport<ListCivilEngineersQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.civilEngineers,
        action: "export.civil-engineers",
        entity: "CivilEngineer",
        columns: PEOPLE_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const { items, meta } = await this.civilEngineers.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: personRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  electricalEngineersExport(
    { format, query, columns, describe }: ParsedExport<ListElectricalEngineersQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.electricalEngineers,
        action: "export.electrical-engineers",
        entity: "ElectricalEngineer",
        columns: PEOPLE_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const { items, meta } = await this.electricalEngineers.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: personRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  areasExport(
    { format, query, columns, describe }: ParsedExport<ListAreasQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.areas,
        action: "export.areas",
        entity: "Area",
        columns: AREA_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const { items, meta } = await this.areas.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: areaRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  storeItemsExport(
    { format, query, columns, describe }: ParsedExport<ListStoreItemsQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.storeItems,
        action: "export.store-items",
        entity: "StoreItem",
        columns: STORE_ITEM_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        // A page of items is a row per item and store; the count is of those rows.
        fetch: async (page) => {
          const [{ items, meta }, warehouses] = await Promise.all([
            this.store.listItems({ ...query, page }),
            this.store.warehouses(),
          ]);
          const stores = query.warehouseId === undefined ? warehouses.length : 1;
          const lines = items.flatMap((item) =>
            item.stocks
              .filter((stock) => query.warehouseId === undefined || stock.warehouse.id === query.warehouseId)
              .map((stock) => ({ item, stock })),
          );
          return { items: lines, total: meta.total * stores, extra: undefined };
        },
        toRow: storeItemRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  storeMovementsExport(
    { format, query, columns, describe }: ParsedExport<ListStoreMovementsQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.storeMovements,
        action: "export.store-movements",
        entity: "StoreMovement",
        columns: STORE_MOVEMENT_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const { items, meta } = await this.store.listMovements({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: storeMovementRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  // The store a report is of, by name ("Both stores" without one), for the lines above the table.
  private async storeNameOf(warehouseId: string | undefined): Promise<string> {
    if (warehouseId === undefined) return "Both stores";
    const found = (await this.store.warehouses()).find((warehouse) => warehouse.id === warehouseId);
    return found?.name ?? warehouseId;
  }

  // The usage report has no pages: all of it comes on the first, with the store and the totals above the table.
  storeUsageItemsExport(
    { format, query, columns, describe }: ParsedExport<StoreReportQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    type Extra = { store: string };
    return this.run<StoreUsageItemDto, Extra>(
      {
        names: EXPORT_NAMES.storeUsageItems,
        action: "export.store-usage-items",
        entity: "StoreItem",
        columns: STORE_USAGE_ITEM_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const store = await this.storeNameOf(query.warehouseId);
          const items = page === 1 ? await this.store.usageByItem(query) : [];
          return { items, total: items.length, extra: { store } };
        },
        toRow: storeUsageItemRow,
        summary: ({ items, extra }) => [
          ["Store", extra.store],
          [
            "Received value (KWD)",
            formatDecimal(fils(items.reduce((sum, item) => sum + item.receivedValueMinor, 0))),
          ],
          [
            "Issued value (KWD)",
            formatDecimal(fils(items.reduce((sum, item) => sum + item.issuedValueMinor, 0))),
          ],
        ],
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  storeUsageVillasExport(
    { format, query, columns, describe }: ParsedExport<StoreReportQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    type Extra = { store: string };
    return this.run<StoreUsageVillaDto, Extra>(
      {
        names: EXPORT_NAMES.storeUsageVillas,
        action: "export.store-usage-villas",
        entity: "StoreMovement",
        columns: STORE_USAGE_VILLA_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const store = await this.storeNameOf(query.warehouseId);
          const items = page === 1 ? await this.store.usageByVilla(query) : [];
          return { items, total: items.length, extra: { store } };
        },
        toRow: storeUsageVillaRow,
        summary: ({ items, extra }) => [
          ["Store", extra.store],
          [
            "Issued value (KWD)",
            formatDecimal(fils(items.reduce((sum, item) => sum + item.issuedValueMinor, 0))),
          ],
        ],
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  // The villa count comes from the summary itself and is also the row count.
  contractorSummaryExport(
    contractorId: string,
    { format, query, columns, describe }: ParsedExport<ContractorSummaryQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    type Summary = Awaited<ReturnType<ContractorsService["summary"]>>["summary"];
    return this.run<SummaryVilla, Summary>(
      {
        names: EXPORT_NAMES.contractorSummary,
        action: "export.contractor-summary",
        entity: "Contractor",
        entityId: contractorId,
        columns: SUMMARY_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const { summary, meta } = await this.contractors.summary(contractorId, { ...query, page }, ctx);
          return { items: summary.villas, total: meta.total, extra: summary };
        },
        toRow: summaryRow,
        summary: ({ extra }) => {
          const { contractor, villaCount } = extra;
          return [
            [SUMMARY_LABELS.contractor, contractor.name],
            [SUMMARY_LABELS.phone, contractor.phone],
            [SUMMARY_LABELS.total, String(villaCount)],
          ];
        },
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  auditLogsExport(
    { format, query, columns, describe }: ParsedExport<ListAuditLogsQuery>,
    actor: Actor,
    ctx: RequestContext,
  ) {
    return this.run(
      {
        names: EXPORT_NAMES.auditLogs,
        action: "export.audit-logs",
        entity: "AuditLog",
        columns: AUDIT_COLUMNS,
        filters: describeFilters(query),
        applied: appliedFilters(query),
        fetch: async (page) => {
          const { items, meta } = await this.auditLogs.list({ ...query, page });
          return { items, total: meta.total, extra: undefined };
        },
        toRow: auditRow,
      },
      { format, columns, describe },
      actor,
      ctx,
    );
  }

  private async run<Item, Extra = undefined>(
    definition: Definition<Item, Extra>,
    { format, columns: chosen, describe }: { format: ExportFormat } & ColumnChoice,
    actor: Actor,
    ctx: RequestContext,
  ): Promise<ExportResult> {
    const view = format === "pdf" && definition.pdf !== undefined ? definition.pdf : definition;
    // Only the titles: nothing is read, nothing is audited.
    if (describe) return describeColumns<ExportResult>(view.columns);
    const columns = chooseColumns(view.columns, chosen, ctx.locale);
    const first = await definition.fetch(1);
    if (first.total > EXPORT_MAX_ROWS) {
      throw tooLarge(ctx);
    }

    // Written before the file is, so an export always leaves a trace, whatever happens to the download.
    // It holds the filters, the format and the count, never the rows.
    await prisma.$transaction((tx) =>
      audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: definition.action,
          entity: definition.entity,
          ...(definition.entityId !== undefined && { entityId: definition.entityId }),
          after: {
            format,
            filters: definition.applied,
            rowCount: first.total,
            ...(chosen !== undefined && { columns: columns.map((column) => column.title) }),
          },
        }),
      ),
    );

    const generatedAt = this.now();
    const document: ExportDocument = {
      title: definition.names.title,
      sheetName: definition.names.sheet,
      generatedAt,
      filters: definition.filters,
      columns,
      rows: this.chunks(definition, view.toRow, first),
      ...(definition.summary && { summary: definition.summary(first) }),
    };
    const writer = this.writers[format];
    return {
      filename: `elecico-${definition.names.file}-${formatDate(generatedAt)}.${format}`,
      contentType: CONTENT_TYPES[format],
      write: (out) => writer(document, out),
    };
  }

  // The rows, one page at a time. The loop lets the server handle other requests between pages.
  private async *chunks<Item, Extra>(
    definition: Definition<Item, Extra>,
    toRow: (item: Item) => ExportRow,
    first: Page<Item, Extra>,
  ): AsyncGenerator<ExportRow[]> {
    yield first.items.map(toRow);
    const pages = Math.ceil(first.total / MAX_LIMIT);
    for (let page = 2; page <= pages; page++) {
      await nextTick();
      const next = await definition.fetch(page);
      if (next.items.length === 0) {
        return;
      }
      yield next.items.map(toRow);
    }
  }
}
