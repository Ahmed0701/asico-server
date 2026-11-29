import { toDay } from "../../../shared/utils/day.js";
import type {
  StoreFactoryCategory,
  StoreFactoryDto,
  StoreItemDto,
  StoreMovementDto,
  StoreStockDto,
  StoreSupplierDto,
  StoreWarehouseDto,
} from "../dto/store.dto.js";
import type { StoreItemRow, StoreMovementRow, StoreSupplierRow } from "../repository/store.repository.js";

const num = (value: { toNumber(): number }): number => value.toNumber();

// An item's stock in every store, in the stores' order: a store it has no stock row in holds none.
export function stocksOf(row: StoreItemRow, warehouses: readonly StoreWarehouseDto[]): StoreStockDto[] {
  const minQuantity = row.minQuantity === null ? null : num(row.minQuantity);
  return warehouses.map((warehouse) => {
    const stock = row.stocks.find((entry) => entry.warehouseId === warehouse.id);
    const quantity = stock ? num(stock.quantity) : 0;
    return { warehouse, quantity, low: row.active && minQuantity !== null && quantity <= minQuantity };
  });
}

// `warehouseId`: the store `quantity` and `low` are about; without one, all the stores together (low in any of them).
export function toStoreItemDto(
  row: StoreItemRow,
  warehouses: readonly StoreWarehouseDto[],
  warehouseId?: string,
): StoreItemDto {
  const stocks = stocksOf(row, warehouses);
  const chosen =
    warehouseId === undefined ? stocks : stocks.filter((stock) => stock.warehouse.id === warehouseId);
  const last = row.movements[0];
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    unit: row.unit,
    factory: row.factory,
    quantity: Math.round(chosen.reduce((total, stock) => total + stock.quantity, 0) * 100) / 100,
    minQuantity: row.minQuantity === null ? null : num(row.minQuantity),
    unitPriceMinor: row.unitPriceMinor,
    valueMinor:
      row.unitPriceMinor === null
        ? null
        : Math.round(chosen.reduce((total, stock) => total + stock.quantity, 0) * row.unitPriceMinor),
    low: chosen.some((stock) => stock.low),
    stocks,
    active: row.active,
    notes: row.notes,
    lastMovementAt: last ? last.createdAt.toISOString() : null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// What the audit entries keep about an item (its stock is in its movements' entries).
export const toStoreItemSnapshot = (row: StoreItemRow) => ({
  name: row.name,
  category: row.category,
  unit: row.unit,
  factory: row.factory?.name ?? null,
  minQuantity: row.minQuantity === null ? null : num(row.minQuantity),
  unitPriceMinor: row.unitPriceMinor,
  active: row.active,
  notes: row.notes,
});

export const toStoreSupplierDto = (row: StoreSupplierRow): StoreSupplierDto => ({
  id: row.id,
  name: row.name,
  phone: row.phone,
  notes: row.notes,
  receiptCount: row._count.movements,
  createdAt: row.createdAt.toISOString(),
});

// What the audit entries keep about a supplier.
export const toStoreSupplierSnapshot = (row: StoreSupplierRow) => ({
  name: row.name,
  phone: row.phone,
  notes: row.notes,
});

type FactoryRow = {
  id: string;
  name: string;
  category: string;
  createdAt: Date;
  _count: { items: number };
};

export const toStoreFactoryDto = (row: FactoryRow): StoreFactoryDto => ({
  id: row.id,
  name: row.name,
  category: row.category as StoreFactoryCategory,
  itemCount: row._count.items,
  createdAt: row.createdAt.toISOString(),
});

// What the audit entries keep about a factory.
export const toStoreFactorySnapshot = (row: FactoryRow) => ({ name: row.name, category: row.category });

// `other`: for a transfer, its movement in the other store.
export function toStoreMovementDto(
  row: StoreMovementRow,
  latest: boolean,
  other?: StoreMovementRow,
): StoreMovementDto {
  const change = num(row.change);
  return {
    id: row.id,
    item: row.item,
    warehouse: row.warehouse,
    kind: row.kind,
    change,
    quantity: Math.abs(change),
    balanceAfter: num(row.balanceAfter),
    unitPriceMinor: row.unitPriceMinor,
    valueMinor: row.unitPriceMinor === null ? null : Math.round(Math.abs(change) * row.unitPriceMinor),
    transfer: row.transferId !== null && other ? { id: row.transferId, warehouse: other.warehouse } : null,
    villa: row.villa,
    supplier: row.supplier,
    party: row.party,
    reference: row.reference,
    note: row.note,
    movedOn: toDay(row.movedOn),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    latest,
  };
}

// What the audit entries keep about a movement.
export const toStoreMovementSnapshot = (row: StoreMovementRow) => ({
  item: row.item.name,
  store: row.warehouse.name,
  kind: row.kind,
  change: num(row.change),
  balanceAfter: num(row.balanceAfter),
  villa: row.villa?.villaNumber ?? null,
  party: row.party,
  reference: row.reference,
  movedOn: toDay(row.movedOn),
});
