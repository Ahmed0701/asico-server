import { z } from "zod";
import { STORE_CATEGORIES, STORE_MOVEMENT_KINDS } from "../../../shared/constants/enums.js";
import { importQuerySchema } from "../../../shared/import/query.js";
import { paginationQuerySchema } from "../../../shared/query/pagination.js";
import { calendarDateField } from "../../../shared/validation/dates.js";
import { hasAnyField, required } from "../../../shared/validation/fields.js";
import { STORE_ITEM_SORT_FIELDS } from "../dto/store.dto.js";

const id = z.string(required).pipe(z.uuid({ error: "validation.idInvalid" }));
const queryId = z.uuid({ error: "validation.idInvalid" });
const category = z.enum(STORE_CATEGORIES, { error: "validation.storeCategoryInvalid" });
const kind = z.enum(STORE_MOVEMENT_KINDS, { error: "validation.storeKindInvalid" });
const booleanQuery = z
  .enum(["true", "false"], { error: "validation.booleanInvalid" })
  .transform((value) => value === "true");
const sortPattern = new RegExp(`^(${STORE_ITEM_SORT_FIELDS.join("|")})(:(asc|desc))?$`);

const text = (max: number, error: string) => z.string(required).trim().min(1, { error }).max(max, { error });
// Optional free text: empty or null is none.
const optionalText = (max: number) =>
  z
    .string({ error: "validation.storeTextLength" })
    .trim()
    .max(max, { error: "validation.storeTextLength" })
    .nullable()
    .optional()
    .transform((value) => (value === undefined ? undefined : value || null));

// At most two decimals, below 10 billion (DECIMAL(12,2)); `positive`: more than zero, otherwise zero or more.
const amount = (positive: boolean, error: string) =>
  z
    .number({ error })
    .refine(
      (value) =>
        Number.isFinite(value) &&
        (positive ? value > 0 : value >= 0) &&
        value < 1e10 &&
        Math.round(value * 100) === value * 100,
      { error },
    );

const name = text(120, "validation.storeItemNameLength");
const unit = text(20, "validation.unitLength");
const minQuantity = amount(false, "validation.minQuantityInvalid").nullable().optional();
// A unit price in KWD fils: a whole number, 0 or more (null: not priced).
const unitPriceMinor = z
  .number({ error: "validation.storePriceInvalid" })
  .int({ error: "validation.storePriceInvalid" })
  .min(0, { error: "validation.storePriceInvalid" })
  .max(2_000_000_000, { error: "validation.storePriceInvalid" })
  .nullable()
  .optional();

export const listStoreItemsQuerySchema = paginationQuerySchema.extend({
  sort: z.string().regex(sortPattern, { error: "validation.sortStoreItemsInvalid" }).optional(),
  // Looks in the name and the notes.
  search: z.string().trim().max(100, { error: "validation.searchTooLong" }).optional(),
  category: category.optional(),
  // The store whose stock `quantity`, `low`, the sort by quantity, the low filter and the summary are about. Missing: all
  // the stores together.
  warehouseId: queryId.optional(),
  // The items of this factory.
  factoryId: queryId.optional(),
  // true: only the active items at or below their minimum.
  low: booleanQuery.optional(),
  // true: only the active items; false: only the inactive ones. Missing: all of them.
  active: booleanQuery.optional(),
});

// `openingQuantity`: the stock already in a store (`openingWarehouseId`), recorded there as the item's first receipt.
export const createStoreItemSchema = z
  .strictObject({
    name,
    category,
    unit,
    minQuantity,
    unitPriceMinor,
    // Required for a wire (one of the wire factories); none for a box or anything else.
    factoryId: id.nullable().optional(),
    notes: optionalText(1000),
    openingQuantity: amount(false, "validation.quantityInvalid").optional(),
    openingWarehouseId: id.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.openingQuantity !== undefined && value.openingQuantity > 0 && !value.openingWarehouseId) {
      ctx.addIssue({
        code: "custom",
        message: "validation.storeOpeningWarehouse",
        path: ["openingWarehouseId"],
      });
    }
  });

// The stock is not changed here: only by a movement.
export const updateStoreItemSchema = z
  .strictObject({
    name: name.optional(),
    category: category.optional(),
    unit: unit.optional(),
    minQuantity,
    unitPriceMinor,
    factoryId: id.nullable().optional(),
    notes: optionalText(1000),
    active: z.boolean({ error: "validation.booleanInvalid" }).optional(),
  })
  .refine(hasAnyField, { error: "validation.atLeastOneField" });

export const createStoreFactorySchema = z.strictObject({
  name: text(80, "validation.storeFactoryNameLength"),
  // Only a wire has a factory now: a new factory is a wire factory. (Box factories added before stay, unused.)
  category: z.enum(["WIRE"], { error: "validation.storeFactoryCategoryInvalid" }),
});

// A supplier the store buys from. The name is unique whatever its case.
export const createStoreSupplierSchema = z.strictObject({
  name: text(120, "validation.storeSupplierNameLength"),
  phone: optionalText(40),
  notes: optionalText(1000),
});

// Changes a supplier: only the fields sent.
export const updateStoreSupplierSchema = createStoreSupplierSchema.partial();

// Renames a factory. Its category stays: the items and the list entries that come from it depend on it.
export const updateStoreFactorySchema = z.strictObject({
  name: text(80, "validation.storeFactoryNameLength"),
});

// A name for the list items are named from.
// An entry of the items reference list: what an item added from it is called, its category, its factory (a wire's) and
// its unit.
export const createStoreItemNameSchema = z.strictObject({
  name,
  category,
  factoryId: id.nullable().optional(),
  unit: unit.optional(),
});

// A change of an entry of the items reference list: any of its fields, at least one.
export const updateStoreItemNameSchema = z
  .strictObject({
    name: name.optional(),
    category: category.optional(),
    factoryId: id.nullable().optional(),
    unit: unit.optional(),
  })
  .refine(hasAnyField, { error: "validation.atLeastOneField" });

export const villaIssueValueParams = z.strictObject({ villaId: id });

// The usage reports: what came in and went out in a period (both days included), in one store or in both.
export const storeReportQuerySchema = z.object({
  warehouseId: queryId.optional(),
  from: calendarDateField.optional(),
  to: calendarDateField.optional(),
});

export const listStoreMovementsQuerySchema = paginationQuerySchema.extend({
  // The movements of this store.
  warehouseId: queryId.optional(),
  itemId: queryId.optional(),
  villaId: queryId.optional(),
  kind: kind.optional(),
  // The day it happened, from and to (both included).
  from: calendarDateField.optional(),
  to: calendarDateField.optional(),
  // Looks in the item name, the villa number, the supplier or receiver, the reference and the note.
  search: z.string().trim().max(100, { error: "validation.searchTooLong" }).optional(),
});

// In the store `warehouseId`. RECEIVE and ISSUE: `quantity` is how much came in or went out (more than zero). ADJUST:
// `quantity` is what was counted (zero or more); the stock is set to it. TRANSFER: `quantity` (more than zero) goes from
// `warehouseId` to `toWarehouseId`. An issue goes to a villa, or to someone named in `party`.
export const createStoreMovementSchema = z
  .strictObject({
    itemId: id,
    warehouseId: id,
    toWarehouseId: id.nullable().optional(),
    kind,
    quantity: amount(false, "validation.quantityInvalid"),
    villaId: id.nullable().optional(),
    party: optionalText(120),
    // A receipt's supplier, from the suppliers list (its name goes in `party`).
    supplierId: id.nullable().optional(),
    reference: optionalText(60),
    note: optionalText(1000),
    movedOn: calendarDateField.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind !== "ADJUST" && !(value.quantity > 0)) {
      ctx.addIssue({ code: "custom", message: "validation.quantityInvalid", path: ["quantity"] });
    }
    if (value.kind === "ISSUE" && !value.villaId && !value.party) {
      ctx.addIssue({ code: "custom", message: "validation.storeIssueTarget", path: ["villaId"] });
    }
    if (value.kind !== "RECEIVE" && value.supplierId) {
      ctx.addIssue({
        code: "custom",
        message: "validation.storeSupplierOnlyForReceive",
        path: ["supplierId"],
      });
    }
    if (value.kind !== "ISSUE" && value.villaId) {
      ctx.addIssue({ code: "custom", message: "validation.storeVillaOnlyForIssue", path: ["villaId"] });
    }
    if (value.kind === "TRANSFER" && (!value.toWarehouseId || value.toWarehouseId === value.warehouseId)) {
      ctx.addIssue({ code: "custom", message: "validation.storeTransferTarget", path: ["toWarehouseId"] });
    }
    if (value.kind !== "TRANSFER" && value.toWarehouseId) {
      ctx.addIssue({ code: "custom", message: "validation.storeTransferOnly", path: ["toWarehouseId"] });
    }
  });

// An import of items and their stock goes into one store.
// A stock count of one store: what was counted of each item. Each item once; the ones that differ are corrected to it.
export const createStoreCountSchema = z
  .strictObject({
    warehouseId: id,
    movedOn: calendarDateField.optional(),
    note: optionalText(1000),
    lines: z
      .array(
        z.strictObject({
          itemId: id,
          counted: amount(false, "validation.quantityInvalid"),
        }),
        { error: "validation.invalid" },
      )
      .min(1, { error: "validation.storeCountLines" })
      .max(5000, { error: "validation.storeCountLines" }),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.lines.forEach((line, index) => {
      if (seen.has(line.itemId)) {
        ctx.addIssue({
          code: "custom",
          message: "validation.storeCountDuplicate",
          path: ["lines", index, "itemId"],
        });
      }
      seen.add(line.itemId);
    });
  });

export const storeImportQuerySchema = importQuerySchema.extend({
  warehouseId: z.string(required).pipe(z.uuid({ error: "validation.idInvalid" })),
});

export type ListStoreItemsQuery = z.output<typeof listStoreItemsQuerySchema>;
export type CreateStoreItemInput = z.output<typeof createStoreItemSchema>;
export type UpdateStoreItemInput = z.output<typeof updateStoreItemSchema>;
export type CreateStoreFactoryInput = z.output<typeof createStoreFactorySchema>;
export type CreateStoreItemNameInput = z.output<typeof createStoreItemNameSchema>;
export type UpdateStoreItemNameInput = z.output<typeof updateStoreItemNameSchema>;
export type UpdateStoreFactoryInput = z.output<typeof updateStoreFactorySchema>;
export type ListStoreMovementsQuery = z.output<typeof listStoreMovementsQuerySchema>;
export type CreateStoreMovementInput = z.output<typeof createStoreMovementSchema>;
export type CreateStoreSupplierInput = z.output<typeof createStoreSupplierSchema>;
export type UpdateStoreSupplierInput = z.output<typeof updateStoreSupplierSchema>;
export type StoreReportQuery = z.output<typeof storeReportQuerySchema>;
export type CreateStoreCountInput = z.output<typeof createStoreCountSchema>;
export type StoreImportQuery = z.output<typeof storeImportQuerySchema>;
