import { z } from "zod";
import { prisma } from "../../../core/database/prisma.js";
import {
  IMPORT_TRANSACTION_TIMEOUT_MS,
  ImportBatchRepository,
  ImportRunner,
  type ImportDefinition,
  type ImportOutcome,
} from "../../../core/imports/index.js";
import type { Actor, RequestContext } from "../../../core/middleware/requestContext.js";
import { STORE_CATEGORIES, type StoreCategoryValue } from "../../../shared/constants/enums.js";
import { COLUMN_TITLES, STORE_CATEGORY_LABELS } from "../../../shared/export/labels.js";
import {
  enumCell,
  enumSpec,
  joinKey,
  normalizeText,
  RowParser,
  textCell,
  type CellIssue,
  type ImportColumn,
  type RawCell,
} from "../../../shared/import/index.js";
import type { Db } from "../repository/store.repository.js";
import { STORE_UNITS } from "./store-import.service.js";

// One row: an entry of the items list, with its category, a wire's factory, and its unit.
type ItemNameRow = { name: string; category: StoreCategoryValue; factoryId: string | null; unit: string };

type Lookups = { factories: ReadonlyMap<string, string> };

const CATEGORY = enumSpec(STORE_CATEGORIES, STORE_CATEGORY_LABELS);
const UNIT = enumSpec(STORE_UNITS, { Set: "Set", Roll: "Roll", Pcs: "Pcs" });
const itemName = z.string().trim().min(1, { error: "validation.storeItemNameLength" }).max(120, {
  error: "validation.storeItemNameLength",
});
const factoryName = z.string().trim().min(1).max(80);

// The columns of the file, in the order of the template.
export const STORE_ITEM_NAME_IMPORT_COLUMNS = [
  {
    header: COLUMN_TITLES.item,
    kind: "text",
    required: true,
    description:
      "The item's name, up to 120 characters. A name already in the list for its category is refused.",
    example: "Cable 4mm Red",
  },
  {
    header: COLUMN_TITLES.category,
    kind: "text",
    required: true,
    description: "Wire, Box or Other.",
    example: "Wire",
    values: STORE_CATEGORIES.map((category) => STORE_CATEGORY_LABELS[category]),
  },
  {
    header: COLUMN_TITLES.factory,
    kind: "text",
    required: false,
    description:
      "Needed for a wire: the name of one of the wire factories (KWT Wires or Gulf Wires). Empty for anything else.",
    example: "KWT Wires",
  },
  {
    header: COLUMN_TITLES.unit,
    kind: "text",
    required: false,
    description: "Set, Roll or Pcs. Leave it empty for Pcs.",
    example: "Roll",
    values: STORE_UNITS,
  },
] as const satisfies readonly ImportColumn[];

const issue = (column: string, key: string, value: RawCell, code: CellIssue["code"]): CellIssue => ({
  column,
  code,
  key,
  value,
});

// Two entries are the same when they have the same category and the same name, whatever its case and spaces.
const keyOf = (row: Pick<ItemNameRow, "category" | "name">): string =>
  joinKey(row.category, normalizeText(row.name));

export function storeItemNamesImportDefinition(): ImportDefinition<ItemNameRow, Lookups> {
  return {
    entity: "StoreItemName",
    action: "store_item_name.import",
    sheetName: "Items",
    plural: "items",
    fileName: "items-import-template.xlsx",
    columns: STORE_ITEM_NAME_IMPORT_COLUMNS,
    keyColumn: COLUMN_TITLES.item,
    duplicateInFileKey: "import.storeItemNameDuplicateInFile",
    duplicateExistingKey: "import.storeItemNameDuplicateExisting",

    loadLookups: async (db) => {
      const factories = await db.storeFactory.findMany({
        where: { category: "WIRE" },
        select: { id: true, name: true },
      });
      return { factories: new Map(factories.map((factory) => [normalizeText(factory.name), factory.id])) };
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
        enumCell(cell(COLUMN_TITLES.category), CATEGORY, { required: true }),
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
      if (!parser.ok || name === undefined || category === undefined) {
        return { value: undefined, issues: parser.issues };
      }
      // Like an item: a wire names one of the wire factories, anything else none.
      let factoryId: string | null = null;
      if (category === "WIRE") {
        if (factory === undefined) {
          return {
            value: undefined,
            issues: [
              issue(
                COLUMN_TITLES.factory,
                "import.storeFactoryForNew",
                cell(COLUMN_TITLES.factory),
                "REQUIRED",
              ),
            ],
          };
        }
        const found = lookups.factories.get(normalizeText(factory));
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
      return { value: { name, category, factoryId, unit: unit ?? "Pcs" }, issues: [] };
    },

    keyOf,

    findExisting: async (rows, db) => {
      const stored = await db.storeItemName.findMany({
        where: { category: { in: [...new Set(rows.map((row) => row.category))] } },
        select: { name: true, category: true },
      });
      return new Set(stored.map(keyOf));
    },

    insert: async (rows, db) => {
      const created = await db.storeItemName.createManyAndReturn({ data: [...rows], select: { id: true } });
      return created.map((row) => row.id);
    },
  };
}

export class StoreItemNamesImportService {
  private readonly definition: ImportDefinition<ItemNameRow, Lookups>;

  constructor(
    private readonly runner = new ImportRunner(new ImportBatchRepository(), (work) =>
      prisma.$transaction((tx: Db) => work(tx), { timeout: IMPORT_TRANSACTION_TIMEOUT_MS }),
    ),
  ) {
    this.definition = storeItemNamesImportDefinition();
  }

  template(): Promise<{ fileName: string; bytes: Buffer }> {
    return this.runner.template(this.definition);
  }

  importFile(
    actor: Actor,
    file: { name: string; bytes: Buffer },
    dryRun: boolean,
    ctx: RequestContext,
  ): Promise<ImportOutcome> {
    return this.runner.run(this.definition, { file, dryRun, actor, ctx });
  }
}
