import { randomUUID } from "node:crypto";
import { audit, withMeta } from "../../../core/audit/audit.js";
import { env } from "../../../core/config/env.js";
import { assertVersion, versionConflict } from "../../../core/concurrency/version.js";
import { AppError } from "../../../core/errors/AppError.js";
import { t } from "../../../core/i18n/index.js";
import type { Actor, RequestContext } from "../../../core/middleware/requestContext.js";
import { Prisma } from "../../../generated/prisma/client.js";
import type { StoreCategoryValue } from "../../../shared/constants/enums.js";
import { buildMeta, toPagination } from "../../../shared/query/pagination.js";
import { parseSort } from "../../../shared/query/sort.js";
import { localDayOf } from "../../../shared/utils/deadline.js";
import { isUniqueViolation } from "../../auth/repository/auth.repository.js";
import {
  STORE_ITEM_SORT_FIELDS,
  isStoreItemSortField,
  type StoreFactoryDto,
  type StoreSupplierDto,
  type StoreUsageItemDto,
  type StoreUsageVillaDto,
  type StoreItemDto,
  type StoreItemListResult,
  type StoreItemNameDto,
  type StoreItemOptionDto,
  type StoreItemSort,
  type StoreMovementDto,
  type StoreCountResultDto,
  type StoreMovementListResult,
  type StoreVillaValueDto,
  type StoreWarehouseDto,
} from "../dto/store.dto.js";
import {
  toStoreFactoryDto,
  toStoreFactorySnapshot,
  toStoreSupplierDto,
  toStoreSupplierSnapshot,
  toStoreItemDto,
  toStoreItemSnapshot,
  toStoreMovementDto,
  toStoreMovementSnapshot,
} from "../mapper/store.mapper.js";
import {
  StoreRepository,
  type Db,
  type StoreItemRow,
  type StoreMovementRow,
} from "../repository/store.repository.js";
import type {
  CreateStoreFactoryInput,
  CreateStoreSupplierInput,
  StoreReportQuery,
  UpdateStoreSupplierInput,
  UpdateStoreFactoryInput,
  CreateStoreItemInput,
  CreateStoreCountInput,
  CreateStoreItemNameInput,
  UpdateStoreItemNameInput,
  CreateStoreMovementInput,
  ListStoreItemsQuery,
  ListStoreMovementsQuery,
  UpdateStoreItemInput,
} from "../validators/store.validators.js";

const DEFAULT_SORT: StoreItemSort = { field: "name", direction: "asc" };

const fail = (ctx: RequestContext, status: number, key: Parameters<typeof t>[1], code: string) =>
  new AppError(status, t(ctx.locale, key), code);
const itemNotFound = (ctx: RequestContext) =>
  fail(ctx, 404, "errors.storeItemNotFound", "STORE_ITEM_NOT_FOUND");
const nameTaken = (ctx: RequestContext) =>
  fail(ctx, 409, "errors.storeItemNameTaken", "STORE_ITEM_NAME_TAKEN");
const villaNotFound = (ctx: RequestContext) => fail(ctx, 404, "errors.villaNotFound", "VILLA_NOT_FOUND");
const warehouseNotFound = (ctx: RequestContext) =>
  fail(ctx, 404, "errors.storeWarehouseNotFound", "STORE_WAREHOUSE_NOT_FOUND");
const factoryNotFound = (ctx: RequestContext) =>
  fail(ctx, 404, "errors.storeFactoryNotFound", "STORE_FACTORY_NOT_FOUND");
const factoryNameTaken = (ctx: RequestContext) =>
  fail(ctx, 409, "errors.storeFactoryNameTaken", "STORE_FACTORY_NAME_TAKEN");
const factoryInUse = (ctx: RequestContext) =>
  fail(ctx, 409, "errors.storeFactoryInUse", "STORE_FACTORY_IN_USE");
const supplierNotFound = (ctx: RequestContext) =>
  fail(ctx, 404, "errors.storeSupplierNotFound", "STORE_SUPPLIER_NOT_FOUND");
const supplierNameTaken = (ctx: RequestContext) =>
  fail(ctx, 409, "errors.storeSupplierNameTaken", "STORE_SUPPLIER_NAME_TAKEN");
const listNameTaken = (ctx: RequestContext) =>
  fail(ctx, 409, "errors.storeListNameTaken", "STORE_LIST_NAME_TAKEN");
const toItemNameDto = (row: {
  id: string;
  name: string;
  category: StoreCategoryValue;
  factory: { id: string; name: string } | null;
  unit: string;
  createdAt: Date;
}): StoreItemNameDto => ({ ...row, createdAt: row.createdAt.toISOString() });
const notLatest = (ctx: RequestContext) =>
  fail(ctx, 409, "errors.storeMovementNotLatest", "STORE_MOVEMENT_NOT_LATEST");
// A foreign key stopped the change: an item was given the factory while it was being deleted.
const isForeignKeyViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003";

// The audit action of a movement: each on its own line, so the check that every action has a label finds it.
function actionOf(kind: "RECEIVE" | "ISSUE" | "ADJUST"): string {
  let action = "store.adjust";
  if (kind === "RECEIVE") action = "store.receive";
  if (kind === "ISSUE") action = "store.issue";
  return action;
}

// What a movement asks for, whoever asks (the movement route, an item's opening stock, an import).
export type MovementRequest = Pick<CreateStoreMovementInput, "itemId" | "warehouseId" | "kind" | "quantity"> &
  Partial<
    Pick<
      CreateStoreMovementInput,
      "toWarehouseId" | "villaId" | "supplierId" | "party" | "reference" | "note" | "movedOn"
    >
  >;

export class StoreService {
  constructor(
    private readonly repository = new StoreRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---- stores

  warehouses(db?: Db): Promise<StoreWarehouseDto[]> {
    return this.repository.warehouses(db);
  }

  // ---- items

  async listItems(query: ListStoreItemsQuery): Promise<StoreItemListResult> {
    const requested = parseSort(query.sort, STORE_ITEM_SORT_FIELDS);
    const sort: StoreItemSort =
      requested && isStoreItemSortField(requested.field)
        ? { field: requested.field, direction: requested.direction }
        : DEFAULT_SORT;
    const { page, limit, skip, take } = toPagination(query);
    const [{ rows, total }, summary, warehouses] = await Promise.all([
      this.repository.listItems({
        search: query.search,
        category: query.category,
        factoryId: query.factoryId,
        low: query.low,
        active: query.active,
        warehouseId: query.warehouseId,
        sort,
        skip,
        take,
      }),
      this.repository.summary(query.warehouseId),
      this.repository.warehouses(),
    ]);
    return {
      items: rows.map((row) => toStoreItemDto(row, warehouses, query.warehouseId)),
      meta: buildMeta(page, limit, total),
      summary,
    };
  }

  async options(): Promise<StoreItemOptionDto[]> {
    const rows = await this.repository.options();
    return rows.map(({ stocks, ...row }) => ({
      ...row,
      stocks: stocks.map((stock) => ({
        warehouseId: stock.warehouseId,
        quantity: stock.quantity.toNumber(),
      })),
    }));
  }

  async getItem(id: string, ctx: RequestContext): Promise<StoreItemDto> {
    const [row, warehouses] = await Promise.all([this.repository.findItem(id), this.repository.warehouses()]);
    if (!row) throw itemNotFound(ctx);
    return toStoreItemDto(row, warehouses);
  }

  // Adds an item; stock already in a store (`openingQuantity`) is recorded there as its first receipt.
  async createItem(actor: Actor, input: CreateStoreItemInput, ctx: RequestContext): Promise<StoreItemDto> {
    try {
      const created = await this.repository.transaction((tx) =>
        this.addItem(actor, input, t(ctx.locale, "store.openingStock"), ctx, tx),
      );
      return toStoreItemDto(created, await this.repository.warehouses());
    } catch (err) {
      // Two requests with the same name can both pass the check: the unique index decides.
      if (isUniqueViolation(err)) throw nameTaken(ctx);
      throw err;
    }
  }

  // Adds an item inside a transaction (an import adds many in one). `openingNote` is the note of its opening receipt.
  async addItem(
    actor: Actor,
    input: CreateStoreItemInput,
    openingNote: string | null,
    ctx: RequestContext,
    tx: Db,
  ): Promise<StoreItemRow> {
    if (await this.repository.nameTaken(input.name, null, tx)) throw nameTaken(ctx);
    const factoryId = await this.factoryFor(input.category, input.factoryId ?? null, ctx, tx);
    const row = await this.repository.createItem(
      {
        name: input.name,
        category: input.category,
        unit: input.unit,
        minQuantity: input.minQuantity ?? null,
        unitPriceMinor: input.unitPriceMinor ?? null,
        factoryId,
        notes: input.notes ?? null,
      },
      tx,
    );
    await audit.record(
      tx,
      withMeta(ctx, {
        actorId: actor.id,
        action: "store_item.create",
        entity: "StoreItem",
        entityId: row.id,
        after: toStoreItemSnapshot(row),
      }),
    );
    if (input.openingQuantity !== undefined && input.openingQuantity > 0 && input.openingWarehouseId) {
      await this.moveIn(
        actor,
        {
          itemId: row.id,
          warehouseId: input.openingWarehouseId,
          kind: "RECEIVE",
          quantity: input.openingQuantity,
          note: openingNote,
        },
        ctx,
        tx,
      );
      return (await this.repository.findItem(row.id, tx))!;
    }
    return row;
  }

  async updateItem(
    actor: Actor,
    id: string,
    input: UpdateStoreItemInput,
    ctx: RequestContext,
    expectedVersion?: number,
  ): Promise<StoreItemDto> {
    try {
      const updated = await this.repository.transaction(async (tx) => {
        const target = await this.lock(id, expectedVersion, ctx, tx);
        if (input.name !== undefined && (await this.repository.nameTaken(input.name, id, tx))) {
          throw nameTaken(ctx);
        }
        // The factory is checked when the category or the factory changes: an item added before factories existed can
        // still be edited without one. Moving to a box or "other" drops the factory; a wire keeps it.
        const factoryTouched = input.category !== undefined || input.factoryId !== undefined;
        const category = input.category ?? target.category;
        const factoryId = factoryTouched
          ? await this.factoryFor(
              category,
              input.factoryId !== undefined
                ? input.factoryId
                : category !== "WIRE"
                  ? null
                  : (target.factory?.id ?? null),
              ctx,
              tx,
            )
          : undefined;
        const row = await this.repository.updateItem(
          id,
          target.version,
          {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.category !== undefined && { category: input.category }),
            ...(input.unit !== undefined && { unit: input.unit }),
            ...(input.minQuantity !== undefined && { minQuantity: input.minQuantity }),
            ...(input.unitPriceMinor !== undefined && { unitPriceMinor: input.unitPriceMinor }),
            ...(factoryId !== undefined && { factoryId }),
            ...(input.notes !== undefined && { notes: input.notes }),
            ...(input.active !== undefined && { active: input.active }),
          },
          tx,
        );
        if (!row)
          throw versionConflict(ctx.locale, (await this.repository.lockItem(id, tx)) ?? target.version);
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_item.update",
            entity: "StoreItem",
            entityId: id,
            before: toStoreItemSnapshot(target),
            after: toStoreItemSnapshot(row),
          }),
        );
        return row;
      });
      return toStoreItemDto(updated, await this.repository.warehouses());
    } catch (err) {
      if (isUniqueViolation(err)) throw nameTaken(ctx);
      throw err;
    }
  }

  // An item whose stock ever moved keeps its history: it is deactivated, not deleted.
  async removeItem(actor: Actor, id: string, ctx: RequestContext, expectedVersion?: number): Promise<void> {
    await this.repository.transaction(async (tx) => {
      const target = await this.lock(id, expectedVersion, ctx, tx);
      if ((await this.repository.movementCount(id, tx)) > 0) {
        throw fail(ctx, 409, "errors.storeItemHasMovements", "STORE_ITEM_HAS_MOVEMENTS");
      }
      if (!(await this.repository.deleteItem(id, target.version, tx))) {
        throw versionConflict(ctx.locale, (await this.repository.lockItem(id, tx)) ?? target.version);
      }
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "store_item.delete",
          entity: "StoreItem",
          entityId: id,
          before: toStoreItemSnapshot(target),
        }),
      );
    });
  }

  // ---- movements

  async listMovements(query: ListStoreMovementsQuery): Promise<StoreMovementListResult> {
    const { page, limit, skip, take } = toPagination(query);
    const { rows, total } = await this.repository.listMovements({
      warehouseId: query.warehouseId,
      itemId: query.itemId,
      villaId: query.villaId,
      kind: query.kind,
      from: query.from,
      to: query.to,
      search: query.search,
      skip,
      take,
    });
    return { items: await this.withLatest(rows), meta: buildMeta(page, limit, total) };
  }

  // Receives, issues, counts or transfers an item's stock, in one transaction with the stock rows locked, so two moves never
  // read the same stock. An issue or a transfer never takes more than the store has.
  async move(actor: Actor, input: CreateStoreMovementInput, ctx: RequestContext): Promise<StoreMovementDto> {
    const created = await this.repository.transaction(async (tx) => {
      if (input.villaId && !(await this.repository.villaExists(input.villaId, tx))) throw villaNotFound(ctx);
      return this.moveIn(actor, input, ctx, tx);
    });
    return (await this.withLatest([created]))[0]!;
  }

  // A stock count of a whole store, in one transaction: every item whose stock differs from what was counted is corrected
  // to it (a count movement each, audited as one), the others are left. The items are locked in one order, so two counts
  // and the movements of the day never wait on each other in a circle.
  async count(actor: Actor, input: CreateStoreCountInput, ctx: RequestContext): Promise<StoreCountResultDto> {
    return this.repository.transaction(async (tx) => {
      const warehouse = await this.repository.findWarehouse(input.warehouseId, tx);
      if (!warehouse) throw warehouseNotFound(ctx);
      const lines = [...input.lines].sort((a, b) => a.itemId.localeCompare(b.itemId));
      let adjusted = 0;
      for (const line of lines) {
        const stock = await this.repository.lockStock(line.itemId, input.warehouseId, tx).catch(() => null);
        if (stock === null) throw itemNotFound(ctx);
        if (stock.equals(line.counted)) continue;
        await this.moveIn(
          actor,
          {
            itemId: line.itemId,
            warehouseId: input.warehouseId,
            kind: "ADJUST",
            quantity: line.counted,
            note: input.note ?? t(ctx.locale, "store.countNote"),
            ...(input.movedOn && { movedOn: input.movedOn }),
          },
          ctx,
          tx,
        );
        adjusted += 1;
      }
      const result = { adjusted, unchanged: lines.length - adjusted };
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "store.count",
          entity: "StoreWarehouse",
          entityId: warehouse.id,
          after: { store: warehouse.name, counted: lines.length, ...result },
        }),
      );
      return result;
    }, 120_000);
  }

  // Takes back an item's last movement in its store (both movements of a transfer): the stock goes back to what it was.
  async undoMovement(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    await this.repository.transaction(async (tx) => {
      const found = await this.repository.findMovement(id, tx);
      if (!found) throw fail(ctx, 404, "errors.storeMovementNotFound", "STORE_MOVEMENT_NOT_FOUND");
      const legs = found.transferId ? await this.repository.transferLegs([found.transferId], tx) : [found];
      // In the same order as a transfer locks them, so an undo and a transfer never wait on each other.
      const ordered = [...legs].sort((a, b) => a.warehouseId.localeCompare(b.warehouseId));
      const stocks = new Map<string, Prisma.Decimal>();
      for (const leg of ordered) {
        stocks.set(leg.id, await this.repository.lockStock(leg.itemId, leg.warehouseId, tx));
      }
      const latest = await this.repository.latestMovementIds(legs, tx);
      if (!legs.every((leg) => latest.has(leg.id))) throw notLatest(ctx);
      const restored = new Map(legs.map((leg) => [leg.id, stocks.get(leg.id)!.minus(leg.change)]));
      if ([...restored.values()].some((quantity) => quantity.isNegative())) {
        throw fail(ctx, 409, "errors.storeStockInsufficient", "STORE_STOCK_INSUFFICIENT");
      }
      await this.repository.deleteMovements(
        legs.map((leg) => leg.id),
        tx,
      );
      for (const leg of legs) {
        await this.repository.setStock(leg.itemId, leg.warehouseId, restored.get(leg.id)!, tx);
      }
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "store.undo",
          entity: "StoreMovement",
          entityId: id,
          before: toStoreMovementSnapshot(found),
          after: Object.fromEntries(
            legs.map((leg) => [leg.warehouse.name, restored.get(leg.id)!.toNumber()]),
          ),
        }),
      );
    });
  }

  // One movement (two for a transfer), inside a transaction. Returns the movement in `warehouseId`.
  async moveIn(actor: Actor, input: MovementRequest, ctx: RequestContext, tx: Db): Promise<StoreMovementRow> {
    const item = await this.repository.findItem(input.itemId, tx);
    if (!item) throw itemNotFound(ctx);
    if (!item.active) throw fail(ctx, 409, "errors.storeItemInactive", "STORE_ITEM_INACTIVE");
    if (!(await this.repository.findWarehouse(input.warehouseId, tx))) throw warehouseNotFound(ctx);
    const movedOn = input.movedOn ?? new Date(`${localDayOf(this.now(), env.APP_TIMEZONE)}T00:00:00.000Z`);
    const quantity = new Prisma.Decimal(input.quantity);
    // A receipt's supplier: its row is shared-locked, so it is not deleted before the receipt is saved; its name is kept
    // in `party` (unless the receipt names someone there itself).
    let supplierName: string | null = null;
    if (input.supplierId) {
      if (!(await this.repository.lockSupplier(input.supplierId, tx))) throw supplierNotFound(ctx);
      supplierName = (await this.repository.findSupplier(input.supplierId, tx))!.name;
    }
    const details = {
      unitPriceMinor: item.unitPriceMinor,
      villaId: input.villaId ?? null,
      supplierId: input.supplierId ?? null,
      party: input.party ?? supplierName,
      reference: input.reference ?? null,
      note: input.note ?? null,
      movedOn,
      createdById: actor.id,
    };

    if (input.kind === "TRANSFER") {
      const to = input.toWarehouseId!;
      if (!(await this.repository.findWarehouse(to, tx))) throw warehouseNotFound(ctx);
      // Both rows locked, always in the same order, so two transfers the other way round never wait on each other.
      const [first, second] = [input.warehouseId, to].sort() as [string, string];
      const locked = new Map<string, Prisma.Decimal>();
      locked.set(first, await this.repository.lockStock(item.id, first, tx));
      locked.set(second, await this.repository.lockStock(item.id, second, tx));
      const fromStock = locked.get(input.warehouseId)!;
      const fromBalance = fromStock.minus(quantity);
      if (fromBalance.isNegative()) throw this.insufficient(item, fromStock, ctx);
      const toBalance = locked.get(to)!.plus(quantity);
      const transferId = randomUUID();
      const out = await this.repository.createMovement(
        {
          itemId: item.id,
          warehouseId: input.warehouseId,
          transferId,
          kind: "TRANSFER",
          change: quantity.negated(),
          balanceAfter: fromBalance,
          ...details,
        },
        tx,
      );
      const into = await this.repository.createMovement(
        {
          itemId: item.id,
          warehouseId: to,
          transferId,
          kind: "TRANSFER",
          change: quantity,
          balanceAfter: toBalance,
          ...details,
        },
        tx,
      );
      await this.repository.setStock(item.id, input.warehouseId, fromBalance, tx);
      await this.repository.setStock(item.id, to, toBalance, tx);
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "store.transfer",
          entity: "StoreMovement",
          entityId: out.id,
          after: {
            ...toStoreMovementSnapshot(out),
            to: into.warehouse.name,
            toBalanceAfter: toBalance.toNumber(),
          },
        }),
      );
      return out;
    }

    const stock = await this.repository.lockStock(item.id, input.warehouseId, tx);
    let change: Prisma.Decimal;
    if (input.kind === "RECEIVE") change = quantity;
    else if (input.kind === "ISSUE") change = quantity.negated();
    else change = quantity.minus(stock);
    if (change.isZero()) {
      throw fail(ctx, 422, "errors.storeAdjustNoChange", "STORE_ADJUST_NO_CHANGE");
    }
    const balance = stock.plus(change);
    if (balance.isNegative()) throw this.insufficient(item, stock, ctx);
    const movement = await this.repository.createMovement(
      {
        itemId: item.id,
        warehouseId: input.warehouseId,
        transferId: null,
        kind: input.kind,
        change,
        balanceAfter: balance,
        ...details,
      },
      tx,
    );
    await this.repository.setStock(item.id, input.warehouseId, balance, tx);
    await audit.record(
      tx,
      withMeta(ctx, {
        actorId: actor.id,
        action: actionOf(input.kind),
        entity: "StoreMovement",
        entityId: movement.id,
        after: toStoreMovementSnapshot(movement),
      }),
    );
    return movement;
  }

  private insufficient(item: StoreItemRow, available: Prisma.Decimal, ctx: RequestContext): AppError {
    return new AppError(
      409,
      t(ctx.locale, "errors.storeStockInsufficient")
        .replace("{{available}}", available.toString())
        .replace("{{unit}}", item.unit),
      "STORE_STOCK_INSUFFICIENT",
    );
  }

  // The movements as the list shows them: each transfer with its other store, and which ones can be undone (an item's
  // last movement in its store; for a transfer, when its other movement is too).
  private async withLatest(rows: readonly StoreMovementRow[]): Promise<StoreMovementDto[]> {
    const transferIds = [
      ...new Set(rows.map((row) => row.transferId).filter((id): id is string => id !== null)),
    ];
    const legs = await this.repository.transferLegs(transferIds);
    const latest = await this.repository.latestMovementIds([...rows, ...legs]);
    return rows.map((row) => {
      if (row.transferId === null) return toStoreMovementDto(row, latest.has(row.id));
      const other = legs.find((leg) => leg.transferId === row.transferId && leg.id !== row.id);
      return toStoreMovementDto(row, latest.has(row.id) && (other ? latest.has(other.id) : false), other);
    });
  }

  // What the store issued to a villa, in value.
  usageByItem(query: StoreReportQuery): Promise<StoreUsageItemDto[]> {
    return this.repository.usageByItem(query);
  }

  usageByVilla(query: StoreReportQuery): Promise<StoreUsageVillaDto[]> {
    return this.repository.usageByVilla(query);
  }

  villaIssueValue(villaId: string): Promise<StoreVillaValueDto> {
    return this.repository.villaIssueValue(villaId);
  }

  // ---- item names

  async listItemNames(): Promise<StoreItemNameDto[]> {
    return (await this.repository.listItemNames()).map(toItemNameDto);
  }

  async createItemName(
    actor: Actor,
    input: CreateStoreItemNameInput,
    ctx: RequestContext,
  ): Promise<StoreItemNameDto> {
    try {
      const row = await this.repository.transaction(async (tx) => {
        if (await this.repository.itemNameListed(input.category, input.name, tx)) throw listNameTaken(ctx);
        // The same rule as an item: a wire names one of the wire factories, anything else none.
        const factoryId = await this.factoryFor(input.category, input.factoryId ?? null, ctx, tx);
        const created = await this.repository.createItemName(
          { name: input.name, category: input.category, factoryId, unit: input.unit ?? "Pcs" },
          tx,
        );
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_item_name.create",
            entity: "StoreItemName",
            entityId: created.id,
            after: {
              name: created.name,
              category: created.category,
              factory: created.factory?.name ?? null,
              unit: created.unit,
            },
          }),
        );
        return created;
      });
      return toItemNameDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw listNameTaken(ctx);
      throw err;
    }
  }

  // Changes an entry of the list. The items already added from it keep what they were given. The factory is checked as on
  // adding: a wire needs a wire factory; moving to a box or "other" drops it.
  async updateItemName(
    actor: Actor,
    id: string,
    input: UpdateStoreItemNameInput,
    ctx: RequestContext,
  ): Promise<StoreItemNameDto> {
    try {
      const row = await this.repository.transaction(async (tx) => {
        if (!(await this.repository.lockItemName(id, tx))) {
          throw fail(ctx, 404, "errors.storeListNameNotFound", "STORE_LIST_NAME_NOT_FOUND");
        }
        const target = (await this.repository.findItemName(id, tx))!;
        const category = input.category ?? target.category;
        const name = input.name ?? target.name;
        if (
          (input.name !== undefined || input.category !== undefined) &&
          (await this.repository.itemNameListed(category, name, tx, id))
        ) {
          throw listNameTaken(ctx);
        }
        const factoryTouched = input.category !== undefined || input.factoryId !== undefined;
        const factoryId = factoryTouched
          ? await this.factoryFor(
              category,
              input.factoryId !== undefined
                ? input.factoryId
                : category === "WIRE"
                  ? (target.factory?.id ?? null)
                  : null,
              ctx,
              tx,
            )
          : undefined;
        const updated = await this.repository.updateItemName(
          id,
          {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.category !== undefined && { category: input.category }),
            ...(factoryId !== undefined && { factoryId }),
            ...(input.unit !== undefined && { unit: input.unit }),
          },
          tx,
        );
        const snapshot = (entry: typeof target) => ({
          name: entry.name,
          category: entry.category,
          factory: entry.factory?.name ?? null,
          unit: entry.unit,
        });
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_item_name.update",
            entity: "StoreItemName",
            entityId: id,
            before: snapshot(target),
            after: snapshot(updated),
          }),
        );
        return updated;
      });
      return toItemNameDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw listNameTaken(ctx);
      throw err;
    }
  }

  // A name leaves the list; the items already named with it keep their name.
  async removeItemName(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    await this.repository.transaction(async (tx) => {
      const target = await this.repository.findItemName(id, tx);
      if (!target || !(await this.repository.deleteItemName(id, tx))) {
        throw fail(ctx, 404, "errors.storeListNameNotFound", "STORE_LIST_NAME_NOT_FOUND");
      }
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "store_item_name.delete",
          entity: "StoreItemName",
          entityId: id,
          before: { name: target.name, category: target.category },
        }),
      );
    });
  }

  // ---- suppliers

  async listSuppliers(): Promise<StoreSupplierDto[]> {
    return (await this.repository.listSuppliers()).map(toStoreSupplierDto);
  }

  async createSupplier(
    actor: Actor,
    input: CreateStoreSupplierInput,
    ctx: RequestContext,
  ): Promise<StoreSupplierDto> {
    try {
      const row = await this.repository.transaction(async (tx) => {
        if (await this.repository.supplierNameTaken(input.name, tx)) throw supplierNameTaken(ctx);
        const created = await this.repository.createSupplier(
          { name: input.name, phone: input.phone ?? null, notes: input.notes ?? null },
          tx,
        );
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_supplier.create",
            entity: "StoreSupplier",
            entityId: created.id,
            after: toStoreSupplierSnapshot(created),
          }),
        );
        return created;
      });
      return toStoreSupplierDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw supplierNameTaken(ctx);
      throw err;
    }
  }

  // Changes a supplier. The receipts made before keep the name they were made with.
  async updateSupplier(
    actor: Actor,
    id: string,
    input: UpdateStoreSupplierInput,
    ctx: RequestContext,
  ): Promise<StoreSupplierDto> {
    try {
      const row = await this.repository.transaction(async (tx) => {
        if (!(await this.repository.lockSupplierForUpdate(id, tx))) throw supplierNotFound(ctx);
        const target = (await this.repository.findSupplier(id, tx))!;
        if (input.name !== undefined && (await this.repository.supplierNameTaken(input.name, tx, id)))
          throw supplierNameTaken(ctx);
        const changed = await this.repository.updateSupplier(
          id,
          {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.phone !== undefined && { phone: input.phone }),
            ...(input.notes !== undefined && { notes: input.notes }),
          },
          tx,
        );
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_supplier.update",
            entity: "StoreSupplier",
            entityId: id,
            before: toStoreSupplierSnapshot(target),
            after: toStoreSupplierSnapshot(changed),
          }),
        );
        return changed;
      });
      return toStoreSupplierDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw supplierNameTaken(ctx);
      throw err;
    }
  }

  // A deleted supplier's receipts stay, with its name.
  async removeSupplier(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    await this.repository.transaction(async (tx) => {
      if (!(await this.repository.lockSupplierForUpdate(id, tx))) throw supplierNotFound(ctx);
      const target = (await this.repository.findSupplier(id, tx))!;
      await this.repository.deleteSupplier(id, tx);
      await audit.record(
        tx,
        withMeta(ctx, {
          actorId: actor.id,
          action: "store_supplier.delete",
          entity: "StoreSupplier",
          entityId: id,
          before: toStoreSupplierSnapshot(target),
        }),
      );
    });
  }

  // ---- factories

  async listFactories(): Promise<StoreFactoryDto[]> {
    return (await this.repository.listFactories()).map(toStoreFactoryDto);
  }

  async createFactory(
    actor: Actor,
    input: CreateStoreFactoryInput,
    ctx: RequestContext,
  ): Promise<StoreFactoryDto> {
    try {
      const row = await this.repository.transaction(async (tx) => {
        if (await this.repository.factoryNameTaken(input.category, input.name, tx))
          throw factoryNameTaken(ctx);
        const created = await this.repository.createFactory(input, tx);
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_factory.create",
            entity: "StoreFactory",
            entityId: created.id,
            after: toStoreFactorySnapshot(created),
          }),
        );
        return created;
      });
      return toStoreFactoryDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw factoryNameTaken(ctx);
      throw err;
    }
  }

  // Renames a factory; the items and the list entries that come from it show the new name.
  async renameFactory(
    actor: Actor,
    id: string,
    input: UpdateStoreFactoryInput,
    ctx: RequestContext,
  ): Promise<StoreFactoryDto> {
    try {
      const row = await this.repository.transaction(async (tx) => {
        if (!(await this.repository.lockFactory(id, tx))) throw factoryNotFound(ctx);
        const target = (await this.repository.findFactory(id, tx))!;
        const category = target.category as "WIRE" | "BOX";
        if (await this.repository.factoryNameTaken(category, input.name, tx, id)) throw factoryNameTaken(ctx);
        const renamed = await this.repository.renameFactory(id, input.name, tx);
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_factory.update",
            entity: "StoreFactory",
            entityId: id,
            before: toStoreFactorySnapshot(target),
            after: toStoreFactorySnapshot(renamed),
          }),
        );
        return renamed;
      });
      return toStoreFactoryDto(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw factoryNameTaken(ctx);
      throw err;
    }
  }

  // A factory that items come from stays: give them another factory first.
  async removeFactory(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    try {
      await this.repository.transaction(async (tx) => {
        if (!(await this.repository.lockFactory(id, tx))) throw factoryNotFound(ctx);
        const target = (await this.repository.findFactory(id, tx))!;
        if ((await this.repository.factoryItemCount(id, tx)) > 0) throw factoryInUse(ctx);
        await this.repository.deleteFactory(id, tx);
        await audit.record(
          tx,
          withMeta(ctx, {
            actorId: actor.id,
            action: "store_factory.delete",
            entity: "StoreFactory",
            entityId: id,
            before: toStoreFactorySnapshot(target),
          }),
        );
      });
    } catch (err) {
      if (isForeignKeyViolation(err)) throw factoryInUse(ctx);
      throw err;
    }
  }

  // The factory an item of `category` may have: one of the wire factories for a wire (required), none for a box or anything
  // else. The factory's row is locked, so it cannot be deleted before the item is saved.
  private async factoryFor(
    category: StoreCategoryValue,
    factoryId: string | null,
    ctx: RequestContext,
    tx: Db,
  ): Promise<string | null> {
    if (category !== "WIRE") {
      if (factoryId !== null) {
        throw fail(ctx, 422, "errors.storeFactoryWrongCategory", "STORE_FACTORY_WRONG_CATEGORY");
      }
      return null;
    }
    if (factoryId === null) throw fail(ctx, 422, "errors.storeFactoryRequired", "STORE_FACTORY_REQUIRED");
    if (!(await this.repository.lockFactory(factoryId, tx))) throw factoryNotFound(ctx);
    const factory = (await this.repository.findFactory(factoryId, tx))!;
    if (factory.category !== category) {
      throw fail(ctx, 422, "errors.storeFactoryWrongCategory", "STORE_FACTORY_WRONG_CATEGORY");
    }
    return factoryId;
  }

  private async lock(id: string, expectedVersion: number | undefined, ctx: RequestContext, tx: Db) {
    const version = await this.repository.lockItem(id, tx);
    if (version === null) throw itemNotFound(ctx);
    assertVersion(ctx.locale, expectedVersion, version);
    const row = await this.repository.findItem(id, tx);
    if (!row) throw itemNotFound(ctx);
    return row;
  }
}
