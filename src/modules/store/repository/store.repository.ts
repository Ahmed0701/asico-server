import { lockVersion } from "../../../core/concurrency/version.js";
import { prisma } from "../../../core/database/prisma.js";
import { Prisma } from "../../../generated/prisma/client.js";
import type { StoreCategoryValue, StoreMovementKindValue } from "../../../shared/constants/enums.js";
import { escapeLike } from "../../../shared/query/where.js";
import type { StoreFactoryCategory, StoreItemSort } from "../dto/store.dto.js";

export type Db = Prisma.TransactionClient;

const itemSelect = {
  id: true,
  name: true,
  category: true,
  unit: true,
  factory: { select: { id: true, name: true } },
  minQuantity: true,
  unitPriceMinor: true,
  active: true,
  notes: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  stocks: { select: { warehouseId: true, quantity: true } },
  movements: { select: { createdAt: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
} satisfies Prisma.StoreItemSelect;

export type StoreItemRow = Prisma.StoreItemGetPayload<{ select: typeof itemSelect }>;

const warehouseSelect = { id: true, name: true } satisfies Prisma.StoreWarehouseSelect;

const movementSelect = {
  id: true,
  itemId: true,
  warehouseId: true,
  transferId: true,
  kind: true,
  change: true,
  balanceAfter: true,
  unitPriceMinor: true,
  party: true,
  reference: true,
  note: true,
  movedOn: true,
  createdAt: true,
  item: {
    select: {
      id: true,
      name: true,
      unit: true,
      category: true,
      factory: { select: { id: true, name: true } },
    },
  },
  warehouse: { select: warehouseSelect },
  villa: { select: { id: true, villaNumber: true } },
  supplier: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.StoreMovementSelect;

export type StoreMovementRow = Prisma.StoreMovementGetPayload<{ select: typeof movementSelect }>;

const supplierSelect = {
  id: true,
  name: true,
  phone: true,
  notes: true,
  createdAt: true,
  _count: { select: { movements: true } },
} satisfies Prisma.StoreSupplierSelect;

export type StoreSupplierRow = Prisma.StoreSupplierGetPayload<{ select: typeof supplierSelect }>;

const factorySelect = {
  id: true,
  name: true,
  category: true,
  createdAt: true,
  _count: { select: { items: true } },
} satisfies Prisma.StoreFactorySelect;

export type StoreItemFields = {
  name?: string;
  category?: StoreCategoryValue;
  unit?: string;
  minQuantity?: number | null;
  unitPriceMinor?: number | null;
  factoryId?: string | null;
  notes?: string | null;
  active?: boolean;
};

type ItemFilters = {
  search?: string | undefined;
  category?: StoreCategoryValue | undefined;
  factoryId?: string | undefined;
  low?: boolean | undefined;
  active?: boolean | undefined;
  // The store the stock, the low filter and the sort by quantity are about; undefined: all the stores together.
  warehouseId?: string | undefined;
};

type ItemListParams = ItemFilters & { sort: StoreItemSort; skip: number; take: number };

type MovementListParams = {
  warehouseId?: string | undefined;
  itemId?: string | undefined;
  villaId?: string | undefined;
  kind?: StoreMovementKindValue | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  search?: string | undefined;
  skip: number;
  take: number;
};

const SORT_COLUMNS: Record<StoreItemSort["field"], Prisma.Sql> = {
  name: Prisma.sql`s."name"`,
  category: Prisma.sql`s."category"`,
  quantity: Prisma.sql`s."qty"`,
  createdAt: Prisma.sql`s."createdAt"`,
};

// Each item with its stock in the store asked for (or all the stores together), and whether it is low in it (or in any
// store): a store an item has no stock row in holds none of it. The filters that do not need the stock are applied here.
function itemStock({ search, category, factoryId, active, warehouseId }: ItemFilters): Prisma.Sql {
  const term = search ? `%${escapeLike(search)}%` : undefined;
  const conditions = [
    Prisma.sql`TRUE`,
    ...(category ? [Prisma.sql`i."category" = ${category}::"StoreCategory"`] : []),
    ...(factoryId ? [Prisma.sql`i."factoryId" = ${factoryId}`] : []),
    ...(active !== undefined ? [Prisma.sql`i."active" = ${active}`] : []),
    ...(term ? [Prisma.sql`(i."name" ILIKE ${term} OR i."notes" ILIKE ${term})`] : []),
  ];
  const store = warehouseId ?? null;
  return Prisma.sql`
    SELECT i."id", i."name", i."category", i."createdAt", i."active", i."unitPriceMinor",
      COALESCE(SUM(st."quantity"), 0) AS "qty",
      COALESCE(BOOL_OR(i."minQuantity" IS NOT NULL AND COALESCE(st."quantity", 0) <= i."minQuantity"), FALSE) AS "low"
    FROM "StoreItem" i
    CROSS JOIN (SELECT "id" FROM "StoreWarehouse" WHERE ${store}::text IS NULL OR "id" = ${store}::text) w
    LEFT JOIN "StoreStock" st ON st."itemId" = i."id" AND st."warehouseId" = w."id"
    WHERE ${Prisma.join(conditions, " AND ")}
    GROUP BY i."id"`;
}

export class StoreRepository {
  // `timeout`: how long the transaction may run (a stock count of a whole store moves many items in one).
  transaction<T>(work: (tx: Db) => Promise<T>, timeout?: number): Promise<T> {
    return timeout === undefined
      ? prisma.$transaction(work)
      : prisma.$transaction(work, { timeout, maxWait: 10_000 });
  }

  // ---- stores

  warehouses(db: Db = prisma) {
    return db.storeWarehouse.findMany({
      select: warehouseSelect,
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    });
  }

  findWarehouse(id: string, db: Db = prisma) {
    return db.storeWarehouse.findUnique({ where: { id }, select: warehouseSelect });
  }

  // ---- items

  async listItems(params: ItemListParams, db: Db = prisma): Promise<{ rows: StoreItemRow[]; total: number }> {
    const { sort, skip, take, low } = params;
    const lowOnly = low === true ? Prisma.sql`s."active" AND s."low"` : Prisma.sql`TRUE`;
    const direction = Prisma.raw(sort.direction === "desc" ? "DESC" : "ASC");
    const base = itemStock(params);
    const [page, counted] = await Promise.all([
      db.$queryRaw<{ id: string }[]>`
        SELECT s."id" FROM (${base}) s WHERE ${lowOnly}
        ORDER BY ${SORT_COLUMNS[sort.field]} ${direction}, s."name" ASC, s."id" ASC
        OFFSET ${skip} LIMIT ${take}`,
      db.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS "total" FROM (${base}) s WHERE ${lowOnly}`,
    ]);
    const ids = page.map((row) => row.id);
    const rows =
      ids.length === 0 ? [] : await db.storeItem.findMany({ where: { id: { in: ids } }, select: itemSelect });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      rows: ids.map((id) => byId.get(id)).filter((row): row is StoreItemRow => row !== undefined),
      total: Number(counted[0]?.total ?? 0),
    };
  }

  async summary(
    warehouseId: string | undefined,
    db: Db = prisma,
  ): Promise<{ itemCount: number; lowCount: number; outCount: number; valueMinor: number }> {
    const [row] = await db.$queryRaw<
      { itemCount: bigint; lowCount: bigint; outCount: bigint; valueMinor: Prisma.Decimal | null }[]
    >`
      SELECT
        count(*) FILTER (WHERE s."active") AS "itemCount",
        count(*) FILTER (WHERE s."active" AND s."low") AS "lowCount",
        count(*) FILTER (WHERE s."active" AND s."qty" = 0) AS "outCount",
        ROUND(COALESCE(SUM(s."qty" * s."unitPriceMinor") FILTER (WHERE s."active"), 0)) AS "valueMinor"
      FROM (${itemStock({ warehouseId })}) s`;
    return {
      itemCount: Number(row?.itemCount ?? 0),
      lowCount: Number(row?.lowCount ?? 0),
      outCount: Number(row?.outCount ?? 0),
      valueMinor: Number(row?.valueMinor ?? 0),
    };
  }

  // Every active item, by name, with its stock in each store, for a picker.
  options(db: Db = prisma) {
    return db.storeItem.findMany({
      where: { active: true },
      select: {
        id: true,
        name: true,
        unit: true,
        category: true,
        factory: { select: { id: true, name: true } },
        stocks: { select: { warehouseId: true, quantity: true } },
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  findItem(id: string, db: Db = prisma): Promise<StoreItemRow | null> {
    return db.storeItem.findUnique({ where: { id }, select: itemSelect });
  }

  // Another item with this name, whatever the case (`except`: the item being changed).
  async nameTaken(name: string, except: string | null, db: Db): Promise<boolean> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "StoreItem" WHERE lower("name") = lower(${name}) LIMIT 2`;
    return rows.some((row) => row.id !== except);
  }

  createItem(
    data: {
      name: string;
      category: StoreCategoryValue;
      unit: string;
      minQuantity: number | null;
      unitPriceMinor: number | null;
      factoryId: string | null;
      notes: string | null;
    },
    db: Db,
  ): Promise<StoreItemRow> {
    return db.storeItem.create({ data, select: itemSelect });
  }

  lockItem(id: string, db: Db): Promise<number | null> {
    return lockVersion(db, "StoreItem", id);
  }

  // Compare-and-set on the version; null when it moved on.
  async updateItem(id: string, version: number, data: StoreItemFields, db: Db): Promise<StoreItemRow | null> {
    const { count } = await db.storeItem.updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    return count === 1 ? this.findItem(id, db) : null;
  }

  movementCount(itemId: string, db: Db): Promise<number> {
    return db.storeMovement.count({ where: { itemId } });
  }

  async deleteItem(id: string, version: number, db: Db): Promise<boolean> {
    const { count } = await db.storeItem.deleteMany({ where: { id, version } });
    return count === 1;
  }

  // ---- stock

  // An item's stock in a store, its row locked until the transaction ends, so two movements never read the same stock.
  // The row is made (at zero) the first time the item moves in that store.
  async lockStock(itemId: string, warehouseId: string, db: Db): Promise<Prisma.Decimal> {
    await db.$executeRaw`
      INSERT INTO "StoreStock" ("itemId", "warehouseId", "quantity", "updatedAt")
      VALUES (${itemId}, ${warehouseId}, 0, now())
      ON CONFLICT ("itemId", "warehouseId") DO NOTHING`;
    const [row] = await db.$queryRaw<{ quantity: Prisma.Decimal }[]>`
      SELECT "quantity" FROM "StoreStock" WHERE "itemId" = ${itemId} AND "warehouseId" = ${warehouseId} FOR UPDATE`;
    return new Prisma.Decimal(row!.quantity);
  }

  async setStock(itemId: string, warehouseId: string, quantity: Prisma.Decimal, db: Db): Promise<void> {
    await db.storeStock.update({
      where: { itemId_warehouseId: { itemId, warehouseId } },
      data: { quantity },
    });
  }

  // ---- movements

  async listMovements(
    { warehouseId, itemId, villaId, kind, from, to, search, skip, take }: MovementListParams,
    db: Db = prisma,
  ): Promise<{ rows: StoreMovementRow[]; total: number }> {
    const term = search ? escapeLike(search) : undefined;
    const where: Prisma.StoreMovementWhereInput = {
      ...(warehouseId && { warehouseId }),
      ...(itemId && { itemId }),
      ...(villaId && { villaId }),
      ...(kind && { kind }),
      ...((from || to) && { movedOn: { ...(from && { gte: from }), ...(to && { lte: to }) } }),
      ...(term && {
        OR: [
          { item: { name: { contains: term, mode: "insensitive" } } },
          { villa: { villaNumber: { contains: term, mode: "insensitive" } } },
          { party: { contains: term, mode: "insensitive" } },
          { reference: { contains: term, mode: "insensitive" } },
          { note: { contains: term, mode: "insensitive" } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      db.storeMovement.findMany({
        where,
        select: movementSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
      }),
      db.storeMovement.count({ where }),
    ]);
    return { rows, total };
  }

  // Both movements of each of these transfers.
  transferLegs(transferIds: readonly string[], db: Db = prisma): Promise<StoreMovementRow[]> {
    if (transferIds.length === 0) return Promise.resolve([]);
    return db.storeMovement.findMany({
      where: { transferId: { in: [...transferIds] } },
      select: movementSelect,
    });
  }

  // The last movement of each of these items in each of these stores (the one that can be undone).
  async latestMovementIds(
    pairs: readonly { itemId: string; warehouseId: string }[],
    db: Db = prisma,
  ): Promise<Set<string>> {
    if (pairs.length === 0) return new Set();
    const items = [...new Set(pairs.map((pair) => pair.itemId))];
    const rows = await db.$queryRaw<{ id: string; itemId: string; warehouseId: string }[]>`
      SELECT DISTINCT ON ("itemId", "warehouseId") "id", "itemId", "warehouseId" FROM "StoreMovement"
      WHERE "itemId" IN (${Prisma.join(items)})
      ORDER BY "itemId", "warehouseId", "createdAt" DESC, "id" DESC`;
    const wanted = new Set(pairs.map((pair) => `${pair.itemId}|${pair.warehouseId}`));
    return new Set(rows.filter((row) => wanted.has(`${row.itemId}|${row.warehouseId}`)).map((row) => row.id));
  }

  findMovement(id: string, db: Db = prisma): Promise<StoreMovementRow | null> {
    return db.storeMovement.findUnique({ where: { id }, select: movementSelect });
  }

  createMovement(
    data: {
      itemId: string;
      warehouseId: string;
      transferId: string | null;
      kind: StoreMovementKindValue;
      change: Prisma.Decimal;
      balanceAfter: Prisma.Decimal;
      unitPriceMinor: number | null;
      villaId: string | null;
      supplierId: string | null;
      party: string | null;
      reference: string | null;
      note: string | null;
      movedOn: Date;
      createdById: string;
    },
    db: Db,
  ): Promise<StoreMovementRow> {
    return db.storeMovement.create({ data, select: movementSelect });
  }

  async deleteMovements(ids: readonly string[], db: Db): Promise<void> {
    await db.storeMovement.deleteMany({ where: { id: { in: [...ids] } } });
  }

  villaExists(id: string, db: Db): Promise<boolean> {
    return db.villa.count({ where: { id } }).then((count) => count > 0);
  }

  // ---- suppliers

  // Every supplier, by name, with how many receipts name it.
  listSuppliers(db: Db = prisma) {
    return db.storeSupplier.findMany({ select: supplierSelect, orderBy: [{ name: "asc" }, { id: "asc" }] });
  }

  findSupplier(id: string, db: Db = prisma) {
    return db.storeSupplier.findUnique({ where: { id }, select: supplierSelect });
  }

  // Another supplier with this name, whatever the case. `except`: the supplier being changed.
  async supplierNameTaken(name: string, db: Db, except: string | null = null): Promise<boolean> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "StoreSupplier" WHERE lower("name") = lower(${name}) LIMIT 2`;
    return rows.some((row) => row.id !== except);
  }

  createSupplier(data: { name: string; phone: string | null; notes: string | null }, db: Db) {
    return db.storeSupplier.create({ data, select: supplierSelect });
  }

  updateSupplier(id: string, data: { name?: string; phone?: string | null; notes?: string | null }, db: Db) {
    return db.storeSupplier.update({ where: { id }, data, select: supplierSelect });
  }

  // Locks the supplier's row, so a receipt does not name it while it is being deleted or renamed.
  async lockSupplier(id: string, db: Db): Promise<boolean> {
    const rows = await db.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "StoreSupplier" WHERE "id" = ${id} FOR SHARE`;
    return rows.length > 0;
  }

  async lockSupplierForUpdate(id: string, db: Db): Promise<boolean> {
    const rows = await db.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "StoreSupplier" WHERE "id" = ${id} FOR UPDATE`;
    return rows.length > 0;
  }

  async deleteSupplier(id: string, db: Db): Promise<void> {
    await db.storeSupplier.delete({ where: { id } });
  }

  // ---- factories

  // Every factory, wires first, by name, with how many items come from it.
  listFactories(db: Db = prisma) {
    return db.storeFactory.findMany({
      select: factorySelect,
      orderBy: [{ category: "asc" }, { name: "asc" }, { id: "asc" }],
    });
  }

  findFactory(id: string, db: Db = prisma) {
    return db.storeFactory.findUnique({ where: { id }, select: factorySelect });
  }

  // Another factory of this category with this name, whatever the case.
  // `except`: the factory being renamed.
  async factoryNameTaken(
    category: StoreFactoryCategory,
    name: string,
    db: Db,
    except: string | null = null,
  ): Promise<boolean> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "StoreFactory"
      WHERE "category" = ${category}::"StoreCategory" AND lower("name") = lower(${name}) LIMIT 2`;
    return rows.some((row) => row.id !== except);
  }

  renameFactory(id: string, name: string, db: Db) {
    return db.storeFactory.update({ where: { id }, data: { name }, select: factorySelect });
  }

  createFactory(data: { name: string; category: StoreFactoryCategory }, db: Db) {
    return db.storeFactory.create({ data, select: factorySelect });
  }

  // Locks the factory's row, so no item is given it while it is being deleted (and the reverse).
  async lockFactory(id: string, db: Db): Promise<boolean> {
    const rows = await db.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "StoreFactory" WHERE "id" = ${id} FOR UPDATE`;
    return rows.length > 0;
  }

  // What comes from the factory: the store's items and the entries of the items list.
  async factoryItemCount(id: string, db: Db): Promise<number> {
    const [items, names] = await Promise.all([
      db.storeItem.count({ where: { factoryId: id } }),
      db.storeItemName.count({ where: { factoryId: id } }),
    ]);
    return items + names;
  }

  async deleteFactory(id: string, db: Db): Promise<void> {
    await db.storeFactory.delete({ where: { id } });
  }

  // ---- item names

  // The list, by category and then by name.
  listItemNames(db: Db = prisma) {
    return db.storeItemName.findMany({
      select: {
        id: true,
        name: true,
        category: true,
        unit: true,
        createdAt: true,
        factory: { select: { id: true, name: true } },
      },
      orderBy: [{ category: "asc" }, { name: "asc" }, { id: "asc" }],
    });
  }

  // Another name of this category, whatever the case.
  // `except`: the entry being changed.
  async itemNameListed(
    category: StoreCategoryValue,
    name: string,
    db: Db,
    except: string | null = null,
  ): Promise<boolean> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "StoreItemName"
      WHERE "category" = ${category}::"StoreCategory" AND lower("name") = lower(${name}) LIMIT 2`;
    return rows.some((row) => row.id !== except);
  }

  // Locks the entry's row, so two changes of it are made one after the other.
  async lockItemName(id: string, db: Db): Promise<boolean> {
    const rows = await db.$queryRaw<
      { id: string }[]
    >`SELECT "id" FROM "StoreItemName" WHERE "id" = ${id} FOR UPDATE`;
    return rows.length > 0;
  }

  updateItemName(
    id: string,
    data: { name?: string; category?: StoreCategoryValue; factoryId?: string | null; unit?: string },
    db: Db,
  ) {
    return db.storeItemName.update({
      where: { id },
      data,
      select: {
        id: true,
        name: true,
        category: true,
        unit: true,
        createdAt: true,
        factory: { select: { id: true, name: true } },
      },
    });
  }

  createItemName(
    data: { name: string; category: StoreCategoryValue; factoryId: string | null; unit: string },
    db: Db,
  ) {
    return db.storeItemName.create({
      data,
      select: {
        id: true,
        name: true,
        category: true,
        unit: true,
        createdAt: true,
        factory: { select: { id: true, name: true } },
      },
    });
  }

  findItemName(id: string, db: Db = prisma) {
    return db.storeItemName.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        category: true,
        unit: true,
        createdAt: true,
        factory: { select: { id: true, name: true } },
      },
    });
  }

  async deleteItemName(id: string, db: Db): Promise<boolean> {
    const { count } = await db.storeItemName.deleteMany({ where: { id } });
    return count === 1;
  }

  // What the store issued to a villa, in value: the issues' quantities at the price each was made at (fils), and how many
  // of them had no price.
  async villaIssueValue(villaId: string, db: Db = prisma): Promise<{ valueMinor: number; unpriced: number }> {
    const [row] = await db.$queryRaw<{ valueMinor: Prisma.Decimal | null; unpriced: bigint }[]>`
      SELECT ROUND(COALESCE(SUM(-m."change" * m."unitPriceMinor"), 0)) AS "valueMinor",
        count(*) FILTER (WHERE m."unitPriceMinor" IS NULL) AS "unpriced"
      FROM "StoreMovement" m
      WHERE m."villaId" = ${villaId} AND m."kind" = 'ISSUE'`;
    return { valueMinor: Number(row?.valueMinor ?? 0), unpriced: Number(row?.unpriced ?? 0) };
  }

  // ---- usage reports

  private reportFilters(query: {
    warehouseId?: string | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
  }): Prisma.Sql[] {
    return [
      ...(query.warehouseId ? [Prisma.sql`m."warehouseId" = ${query.warehouseId}`] : []),
      ...(query.from ? [Prisma.sql`m."movedOn" >= ${query.from}`] : []),
      ...(query.to ? [Prisma.sql`m."movedOn" <= ${query.to}`] : []),
    ];
  }

  // Each item that was received or issued in the period: the quantities and their value, most issued value first.
  async usageByItem(
    query: { warehouseId?: string | undefined; from?: Date | undefined; to?: Date | undefined },
    db: Db = prisma,
  ) {
    const where = Prisma.join(
      [Prisma.sql`m."kind" IN ('RECEIVE', 'ISSUE')`, ...this.reportFilters(query)],
      " AND ",
    );
    const rows = await db.$queryRaw<
      {
        itemId: string;
        name: string;
        unit: string;
        factory: string | null;
        received: Prisma.Decimal;
        issued: Prisma.Decimal;
        receivedValueMinor: Prisma.Decimal;
        issuedValueMinor: Prisma.Decimal;
        unpriced: bigint;
      }[]
    >`
      SELECT i."id" AS "itemId", i."name", i."unit", f."name" AS "factory",
        COALESCE(SUM(m."change") FILTER (WHERE m."kind" = 'RECEIVE'), 0) AS "received",
        COALESCE(SUM(-m."change") FILTER (WHERE m."kind" = 'ISSUE'), 0) AS "issued",
        ROUND(COALESCE(SUM(m."change" * m."unitPriceMinor") FILTER (WHERE m."kind" = 'RECEIVE'), 0)) AS "receivedValueMinor",
        ROUND(COALESCE(SUM(-m."change" * m."unitPriceMinor") FILTER (WHERE m."kind" = 'ISSUE'), 0)) AS "issuedValueMinor",
        count(*) FILTER (WHERE m."unitPriceMinor" IS NULL) AS "unpriced"
      FROM "StoreMovement" m
      JOIN "StoreItem" i ON i."id" = m."itemId"
      LEFT JOIN "StoreFactory" f ON f."id" = i."factoryId"
      WHERE ${where}
      GROUP BY i."id", i."name", i."unit", f."name"
      ORDER BY "issuedValueMinor" DESC, "issued" DESC, lower(i."name"), i."id"`;
    return rows.map((row) => ({
      itemId: row.itemId,
      name: row.name,
      unit: row.unit,
      factory: row.factory,
      received: Number(row.received),
      issued: Number(row.issued),
      receivedValueMinor: Number(row.receivedValueMinor),
      issuedValueMinor: Number(row.issuedValueMinor),
      unpriced: Number(row.unpriced),
    }));
  }

  // Each villa that the store issued to in the period: how many issues and their value, most value first.
  async usageByVilla(
    query: { warehouseId?: string | undefined; from?: Date | undefined; to?: Date | undefined },
    db: Db = prisma,
  ) {
    const where = Prisma.join([Prisma.sql`m."kind" = 'ISSUE'`, ...this.reportFilters(query)], " AND ");
    const rows = await db.$queryRaw<
      {
        villaId: string;
        villaNumber: string;
        issues: bigint;
        issuedValueMinor: Prisma.Decimal;
        unpriced: bigint;
      }[]
    >`
      SELECT v."id" AS "villaId", v."villaNumber",
        count(*) AS "issues",
        ROUND(COALESCE(SUM(-m."change" * m."unitPriceMinor"), 0)) AS "issuedValueMinor",
        count(*) FILTER (WHERE m."unitPriceMinor" IS NULL) AS "unpriced"
      FROM "StoreMovement" m
      JOIN "Villa" v ON v."id" = m."villaId"
      WHERE ${where}
      GROUP BY v."id", v."villaNumber"
      ORDER BY "issuedValueMinor" DESC, "issues" DESC, v."villaNumber", v."id"`;
    return rows.map((row) => ({
      villaId: row.villaId,
      villaNumber: row.villaNumber,
      issues: Number(row.issues),
      issuedValueMinor: Number(row.issuedValueMinor),
      unpriced: Number(row.unpriced),
    }));
  }

  // ---- import

  // Every item, by its lower-case name, and every factory, for an import to find the ones its rows name.
  async importLookups(db: Db) {
    const [items, factories] = await Promise.all([
      db.storeItem.findMany({ select: { id: true, name: true, category: true, active: true } }),
      db.storeFactory.findMany({ select: { id: true, name: true, category: true } }),
    ]);
    return { items, factories };
  }
}
