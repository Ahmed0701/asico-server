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
export type StoreSummaryDto = { itemCount: number; lowCount: number; outCount: number };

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
  transfer: { id: string; warehouse: StoreWarehouseDto } | null;
  villa: { id: string; villaNumber: string } | null;
  party: string | null;
  reference: string | null;
  note: string | null;
  movedOn: string;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  latest: boolean;
};

export type StoreMovementListResult = { items: StoreMovementDto[]; meta: PageMeta };
