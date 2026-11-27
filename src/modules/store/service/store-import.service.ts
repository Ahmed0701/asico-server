import { AppError } from "../../../core/errors/AppError.js";
import { t } from "../../../core/i18n/index.js";
import {
  IMPORT_TRANSACTION_TIMEOUT_MS,
  ImportBatchRepository,
  ImportRunner,
  type ImportDefinition,
  type ImportOutcome,
} from "../../../core/imports/index.js";
import type { Actor, RequestContext } from "../../../core/middleware/requestContext.js";
import { prisma } from "../../../core/database/prisma.js";
import { STORE_CATEGORIES, type StoreCategoryValue } from "../../../shared/constants/enums.js";
import { COLUMN_TITLES, STORE_CATEGORY_LABELS } from "../../../shared/export/labels.js";
import {
  decimalCell,
  enumCell,
  enumSpec,
  normalizeText,
  RowParser,
  textCell,
  type CellIssue,
  type ImportColumn,
  type RawCell,
} from "../../../shared/import/index.js";
import { z } from "zod";
import { StoreRepository, type Db } from "../repository/store.repository.js";
import { StoreService } from "./store.service.js";

// The units the app offers for an item; a new item without one is counted in pieces.
export const STORE_UNITS = ["Set", "Roll", "Pcs"] as const;

// One row of the file: an item the store has (found by its name) or a new one, and the stock of it to receive.
type StoreImportRow = {
  name: string;
  // The item already in the list, or null for a new one (which needs its category, its factory if any, and its unit).
  existingId: string | null;
  category: StoreCategoryValue;
  factoryId: string | null;
  unit: string;
  minQuantity: number | null;
  notes: string | null;
  quantity: number | null;
};

type Lookups = {
  items: ReadonlyMap<string, { id: string; category: StoreCategoryValue; active: boolean }>;
  factories: ReadonlyMap<string, string>;
};

const CATEGORY = enumSpec(STORE_CATEGORIES, STORE_CATEGORY_LABELS);
const UNIT = enumSpec(STORE_UNITS, { Set: "Set", Roll: "Roll", Pcs: "Pcs" });
const factoryKey = (category: string, name: string) => `${category}|${normalizeText(name)}`;

const itemName = z.string().trim().min(1, { error: "validation.storeItemNameLength" }).max(120, {
  error: "validation.storeItemNameLength",
});
const factoryName = z.string().trim().min(1).max(80);
const notes = z.string().trim().max(1000, { error: "validation.storeTextLength" });

// The columns of the file, in the order of the template.
export const STORE_IMPORT_COLUMNS = [
  {
    header: COLUMN_TITLES.item,
    kind: "text",
    required: true,
    description:
      "The item's name, up to 120 characters. An item already in the store is found by its name (case does not matter); any other name adds a new item.",
    example: "Cable 4mm",
  },
  {
    header: COLUMN_TITLES.category,
    kind: "text",
    required: false,
    description: "Needed for a new item: Wire, Box or Other. Not read for an item already in the list.",
    example: "Wire",
    values: STORE_CATEGORIES.map((category) => STORE_CATEGORY_LABELS[category]),
  },
  {
    header: COLUMN_TITLES.factory,
    kind: "text",
    required: false,
    description:
      "Needed for a new wire: the name of one of the wire factories (KWT Wires or Gulf Wires). Empty for a box or anything else.",
    example: "KWT Wires",
  },
  {
    header: COLUMN_TITLES.unit,
    kind: "text",
    required: false,
    description: "For a new item: Set, Roll or Pcs. Leave it empty for Pcs.",
    example: "Roll",
    values: STORE_UNITS,
  },
  {
    header: COLUMN_TITLES.minimumStock,
    kind: "decimal",
    required: false,
    description:
      "For a new item: the minimum in each store, more than 0 with up to 2 decimals. Empty for none.",
    example: "10",
  },
  {
    header: COLUMN_TITLES.quantity,
    kind: "decimal",
    required: false,
    description:
      "How much of it to receive into the store chosen for the import, more than 0 with up to 2 decimals. Empty to add the item without stock.",
    example: "25",
  },
  {
    header: COLUMN_TITLES.notes,
    kind: "text",
    required: false,
    description: "For a new item: notes, up to 1,000 characters.",
    example: "Red and black",
  },
] as const satisfies readonly ImportColumn[];

const issue = (
  column: string,
  key: string,
  value: RawCell,
  code: CellIssue["code"] = "REQUIRED",
): CellIssue => ({
  column,
  code,
  key,
  value,
});

export function storeImportDefinition(
  repository: StoreRepository,
  service: StoreService,
  warehouseId: string,
  actor: Actor,
  ctx: RequestContext,
): ImportDefinition<StoreImportRow, Lookups, false> {
  return {
    entity: "StoreItem",
    action: "store.import",
    batchEntity: `StoreItem:${warehouseId}`,
    sheetName: "Stock Items",
    plural: "stock items",
    fileName: "stock-items-import-template.xlsx",
    columns: STORE_IMPORT_COLUMNS,

    loadLookups: async (db) => {
      const { items, factories } = await repository.importLookups(db);
      return {
        items: new Map(items.map((item) => [normalizeText(item.name), item])),
        factories: new Map(
          factories.map((factory) => [factoryKey(factory.category, factory.name), factory.id]),
        ),
      };
    },

    parseRow: (cells, lookups) => {
      const cell = (header: string) => cells[header] ?? null;
      const parser = new RowParser();
      const name = parser.take(
        COLUMN_TITLES.item,
        cell(COLUMN_TITLES.item),
        textCell(cell(COLUMN_TITLES.item), itemName, { required: true }),
      );
      const category = parser.take(
        COLUMN_TITLES.category,
        cell(COLUMN_TITLES.category),
        enumCell(cell(COLUMN_TITLES.category), CATEGORY, { required: false }),
      );
      const factory = parser.take(
        COLUMN_TITLES.factory,
        cell(COLUMN_TITLES.factory),
        textCell(cell(COLUMN_TITLES.factory), factoryName, { required: false }),
      );
      const unit = parser.take(
        COLUMN_TITLES.unit,
        cell(COLUMN_TITLES.unit),
        enumCell(cell(COLUMN_TITLES.unit), UNIT, { required: false }),
      );
      const minQuantity = parser.take(
        COLUMN_TITLES.minimumStock,
        cell(COLUMN_TITLES.minimumStock),
        decimalCell(cell(COLUMN_TITLES.minimumStock), {
          required: false,
          scale: 2,
          max: 9_999_999_999.99,
          key: "validation.minQuantityInvalid",
        }),
      );
      const quantity = parser.take(
        COLUMN_TITLES.quantity,
        cell(COLUMN_TITLES.quantity),
        decimalCell(cell(COLUMN_TITLES.quantity), {
          required: false,
          scale: 2,
          max: 9_999_999_999.99,
          key: "validation.quantityInvalid",
        }),
      );
      const note = parser.take(
        COLUMN_TITLES.notes,
        cell(COLUMN_TITLES.notes),
        textCell(cell(COLUMN_TITLES.notes), notes, { required: false }),
      );
      if (!parser.ok || name === undefined) return { value: undefined, issues: parser.issues };

      const existing = lookups.items.get(normalizeText(name));
      if (existing) {
        // An item in the list keeps its details: only the stock is read. An inactive one does not move.
        if (!existing.active) {
          return {
            value: undefined,
            issues: [
              issue(
                COLUMN_TITLES.item,
                "import.storeItemInactive",
                cell(COLUMN_TITLES.item),
                "INVALID_VALUE",
              ),
            ],
          };
        }
        return {
          value: {
            name,
            existingId: existing.id,
            category: existing.category,
            factoryId: null,
            unit: "Pcs",
            minQuantity: null,
            notes: null,
            quantity: quantity ?? null,
          },
          issues: [],
        };
      }

      // A new item: its category, and the factory of a wire or a box (one of that category's).
      if (category === undefined) {
        return {
          value: undefined,
          issues: [issue(COLUMN_TITLES.category, "import.storeCategoryForNew", cell(COLUMN_TITLES.category))],
        };
      }
      let factoryId: string | null = null;
      if (category === "WIRE") {
        if (factory === undefined) {
          return {
            value: undefined,
            issues: [issue(COLUMN_TITLES.factory, "import.storeFactoryForNew", cell(COLUMN_TITLES.factory))],
          };
        }
        const found = lookups.factories.get(factoryKey(category, factory));
        if (found === undefined) {
          return {
            value: undefined,
            issues: [
              issue(
                COLUMN_TITLES.factory,
                "import.referenceNotFound",
                cell(COLUMN_TITLES.factory),
                "REFERENCE_NOT_FOUND",
              ),
            ],
          };
        }
        factoryId = found;
      } else if (factory !== undefined) {
        return {
          value: undefined,
          issues: [
            issue(
              COLUMN_TITLES.factory,
              "import.storeFactoryOnlyWireBox",
              cell(COLUMN_TITLES.factory),
              "INVALID_VALUE",
            ),
          ],
        };
      }
      return {
        value: {
          name,
          existingId: null,
          category,
          factoryId,
          unit: unit ?? "Pcs",
          minQuantity: minQuantity ?? null,
          notes: note ?? null,
          quantity: quantity ?? null,
        },
        issues: [],
      };
    },

    // The same item twice in the file would be received twice: each item is on one row.
    checkRows: async (rows) => {
      const seen = new Set<string>();
      const problems: { row: number; issue: CellIssue }[] = [];
      for (const entry of rows) {
        const key = normalizeText(entry.value.name);
        if (seen.has(key)) {
          problems.push({
            row: entry.row,
            issue: issue(
              COLUMN_TITLES.item,
              "import.storeItemDuplicateInFile",
              entry.cells[COLUMN_TITLES.item] ?? null,
              "DUPLICATE_IN_FILE",
            ),
          });
        }
        seen.add(key);
      }
      return problems;
    },

    // Each row in turn: the new item added, then its quantity received into the store. Returns the items, one per row.
    insert: async (rows, db) => {
      const note = t(ctx.locale, "store.importNote");
      const ids: string[] = [];
      for (const row of rows) {
        const itemId =
          row.existingId ??
          (
            await service.addItem(
              actor,
              {
                name: row.name,
                category: row.category,
                unit: row.unit,
                minQuantity: row.minQuantity,
                factoryId: row.factoryId,
                notes: row.notes,
              },
              null,
              ctx,
              db,
            )
          ).id;
        if (row.quantity !== null) {
          await service.moveIn(
            actor,
            { itemId, warehouseId, kind: "RECEIVE", quantity: row.quantity, note },
            ctx,
            db,
          );
        }
        ids.push(itemId);
      }
      return ids;
    },
  };
}

export class StoreImportService {
  // The import runs in one transaction: a row that fails (an item added meanwhile with the same name) saves nothing.
  constructor(
    private readonly repository = new StoreRepository(),
    private readonly service = new StoreService(repository),
    private readonly runner = new ImportRunner(new ImportBatchRepository(), (work) =>
      prisma.$transaction((tx: Db) => work(tx), { timeout: IMPORT_TRANSACTION_TIMEOUT_MS }),
    ),
  ) {}

  // The template does not depend on the store: any store and any user give the same file.
  template(actor: Actor, ctx: RequestContext): Promise<{ fileName: string; bytes: Buffer }> {
    return this.runner.template(storeImportDefinition(this.repository, this.service, "", actor, ctx));
  }

  async importFile(
    actor: Actor,
    warehouseId: string,
    file: { name: string; bytes: Buffer },
    dryRun: boolean,
    ctx: RequestContext,
  ): Promise<ImportOutcome> {
    if (!(await this.repository.findWarehouse(warehouseId))) {
      throw new AppError(404, t(ctx.locale, "errors.storeWarehouseNotFound"), "STORE_WAREHOUSE_NOT_FOUND");
    }
    return this.runner.run(storeImportDefinition(this.repository, this.service, warehouseId, actor, ctx), {
      file,
      dryRun,
      actor,
      ctx,
    });
  }
}
