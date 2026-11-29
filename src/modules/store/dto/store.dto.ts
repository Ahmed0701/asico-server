import type { StoreCategoryValue, StoreMovementKindValue } from "../../../shared/constants/enums.js";
import type { PageMeta } from "../../../shared/query/pagination.js";

// The categories that have factories: wires and boxes.
export const STORE_FACTORY_CATEGORIES = ["WIRE", "BOX"] as const;
export type StoreFactoryCategory = (typeof STORE_FACTORY_CATEGORIES)[number];

export const STORE_ITEM_SORT_FIELDS = ["name", "category", "quantity", "createdAt"] as const;
export type StoreItemSortField = (typeof STORE_ITEM_SORT_FIELDS)[number];
export const isStoreItemSortField = (value: string): value is StoreItemSortField =>
  (STORE_ITEM_SORT_FIELDS as readonly string[]).includes(value);
export type StoreItemSort = { field: StoreItemSortField; direction: "asc" | "desc" };

// A store: a place the company keeps stock (Mutlaa, Khitan).
export type StoreWarehouseDto = { id: string; name: string };

// An item's stock in one store. `low`: the item is active, has a minimum, and this stock is at or below it.
export type StoreStockDto = { warehouse: StoreWarehouseDto; quantity: number; low: boolean };

// An item of the store. `stocks` is its stock in every store, in the stores' order. `quantity` and `low` are for the store
// the list was asked for (`warehouseId`), or, without one, the stock of all the stores together and low in any of them.
// `lastMovementAt` is when its stock last changed in any store (null: never). `factory`: where a wire or a box comes from
// (null for anything else, or an item added before factories existed).
export type StoreItemDto = {
  id: string;
  name: string;
  category: StoreCategoryValue;
  unit: string;
  factory: { id: string; name: string } | null;
  quantity: number;
  minQuantity: number | null;
  // The price of one unit (KWD fils), and the value of `quantity` at it (null: not priced).
  unitPriceMinor: number | null;
  valueMinor: number | null;
  low: boolean;
  stocks: StoreStockDto[];
  active: boolean;
  notes: string | null;
  lastMovementAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

// A factory the store's wires or boxes come from. `itemCount`: how many items come from it (it is deleted only at 0).
// A supplier the store buys from. `receiptCount`: how many receipts name it.
export type StoreSupplierDto = {
  id: string;
  name: string;
  phone: string | null;
  notes: string | null;
  receiptCount: number;
  createdAt: string;
};

// One item in the usage report: what was received and issued in the period, and the value of each at the price each
// movement was made at (KWD fils). `unpriced`: how many of those movements had no price (their value is not counted).
export type StoreUsageItemDto = {
  itemId: string;
  name: string;
  unit: string;
  factory: string | null;
  received: number;
  issued: number;
  receivedValueMinor: number;
  issuedValueMinor: number;
  unpriced: number;
};

// One villa in the usage report: how many issues went to it in the period, and their value (KWD fils).
export type StoreUsageVillaDto = {
  villaId: string;
  villaNumber: string;
  issues: number;
  issuedValueMinor: number;
  unpriced: number;
};

export type StoreFactoryDto = {
  id: string;
  name: string;
  category: StoreFactoryCategory;
  itemCount: number;
  createdAt: string;
};

// A name in the list items are named from, with its category.
export type StoreItemNameDto = {
  id: string;
  name: string;
  category: StoreCategoryValue;
  // The factory of a wire (null for anything else) and the unit: what an item added from this entry gets.
  factory: { id: string; name: string } | null;
  unit: string;
  createdAt: string;
};

// Over every active item, whatever the filters, in the store asked for (or, without one: low in any store, and out of
// stock in all of them).
// `valueMinor`: the value of the stock at the items' prices (KWD fils); an item with no price counts for nothing.
export type StoreSummaryDto = { itemCount: number; lowCount: number; outCount: number; valueMinor: number };

// What the store issued to a villa, in value (KWD fils), and how many of those issues had no price.
export type StoreVillaValueDto = { valueMinor: number; unpriced: number };

export type StoreItemListResult = { items: StoreItemDto[]; meta: PageMeta; summary: StoreSummaryDto };

export type StoreItemOptionDto = {
  id: string;
  name: string;
  unit: string;
  category: StoreCategoryValue;
  // A wire's factory, shown beside its name in the pickers (null for anything else).
  factory: { id: string; name: string } | null;
  // Its stock in each store (a store it has none in is 0).
  stocks: { warehouseId: string; quantity: number }[];
};

// One change of an item's stock in one store. `change` is signed (more than zero came in, less than zero went out, either
// for a correction); `quantity` is its size, never negative. `balanceAfter` is that store's stock right after it. `movedOn`
// is the day it happened (YYYY-MM-DD), `createdAt` when it was recorded. A transfer is two movements, one in each store:
// `transfer` names the other store (null for anything else). `latest`: it can be undone (it is its item's last movement in
// its store, and for a transfer, the other one is too).
export type StoreMovementDto = {
  id: string;
  item: {
    id: string;
    name: string;
    unit: string;
    category: StoreCategoryValue;
    factory: { id: string; name: string } | null;
  };
  warehouse: StoreWarehouseDto;
  kind: StoreMovementKindValue;
  change: number;
  quantity: number;
  balanceAfter: number;
  // The price it was made at (KWD fils) and the value of its quantity at it (null: not priced).
  unitPriceMinor: number | null;
  valueMinor: number | null;
  transfer: { id: string; warehouse: StoreWarehouseDto } | null;
  villa: { id: string; villaNumber: string } | null;
  // The supplier a receipt came from (null: none, or it was deleted; its name stays in `party`).
  supplier: { id: string; name: string } | null;
  party: string | null;
  reference: string | null;
  note: string | null;
  movedOn: string;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  latest: boolean;
};

// What a stock count did: how many items it corrected, and how many already had the counted stock.
export type StoreCountResultDto = { adjusted: number; unchanged: number };

export type StoreMovementListResult = { items: StoreMovementDto[]; meta: PageMeta };
