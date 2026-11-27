import type { Response } from "express";
import { AppError } from "../../core/errors/AppError.js";
import { t } from "../../core/i18n/index.js";
import type { LocaleCode } from "../constants/enums.js";
import type { ExportColumn } from "./types.js";

// What the caller chose about the columns of an export: `columns`, the titles to keep (all of them when absent), in the
// file's own order; `describe`, only list the titles the file would have, and make no file.
export type ColumnChoice = { columns?: string[] | undefined; describe?: boolean | undefined };

// The answer to `describe=columns`, in the shape of a prepared file so every export keeps one return type.
export function describeColumns<File extends { filename: string; contentType: string }>(
  columns: readonly ExportColumn[],
): File & { columns: string[] } {
  return {
    filename: "",
    contentType: "application/json",
    write: async () => ({ rows: 0 }),
    columns: columns.map((column) => column.title),
  } as unknown as File & { columns: string[] };
}

// The columns to write: the chosen titles, kept in the file's own order. A title the file does not have is refused, so a
// typing mistake never silently drops a column.
export function chooseColumns(
  columns: readonly ExportColumn[],
  chosen: readonly string[] | undefined,
  locale: LocaleCode,
): ExportColumn[] {
  if (chosen === undefined) return [...columns];
  const titles = new Set(columns.map((column) => column.title));
  const unknown = chosen.filter((title) => !titles.has(title));
  if (unknown.length > 0) {
    throw new AppError(
      400,
      t(locale, "errors.exportColumnsUnknown"),
      "EXPORT_COLUMNS_UNKNOWN",
      unknown.map((title) => ({ path: "columns", message: title })),
    );
  }
  const keep = new Set(chosen);
  return columns.filter((column) => keep.has(column.title));
}

// Sends the column list of `describe=columns` as JSON, when the prepared export is one. Answers whether it did.
export function sendIfColumns(res: Response, prepared: object): boolean {
  const columns = "columns" in prepared ? (prepared as { columns?: unknown }).columns : undefined;
  if (!Array.isArray(columns)) return false;
  res.status(200).setHeader("Cache-Control", "private, no-store");
  res.json({ data: { columns } });
  return true;
}
