import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openScratch, type ScratchDatabase } from "./scratch.js";
import { scratchHolder } from "./scratch-prisma.js";

// The store on a real PostgreSQL (a scratch schema), through the real app on a real HTTP port: the items and their stock in
// each of the two stores (Mutlaa and Khitan), receiving, issuing, counting and transferring it, the low-stock counts, taking
// a movement back, importing items and stock, and the races and constraints that keep the stock right.

const RUN = process.env.ASICO_DB_TESTS === "1";

vi.mock(
  "../../src/core/database/prisma.js",
  async () => (await import("./scratch-prisma.js")).scratchPrismaModule,
);

import { createApp } from "../../src/app.js";
import { signAccessToken } from "../../src/core/security/jwt.js";
import { SmallWorksAlertsService } from "../../src/modules/notifications/service/small-works-alerts.service.js";

describe.skipIf(!RUN)("the store on a real database (real HTTP, scratch schema)", () => {
  let scratch: ScratchDatabase;
  let server: http.Server;
  let base: string;
  const tokens: Record<string, string> = {};
  const q = (text: string, values?: unknown[]) => scratch.q(text, values);
  const one = async (text: string, values?: unknown[]) => (await q(text, values)).rows[0];

  const as = (who: string | null, language = "en") => {
    const agent = request(base);
    const auth = (r: request.Test) =>
      (who ? r.set("Authorization", `Bearer ${tokens[who]}`) : r).set("Accept-Language", language);
    return {
      get: (path: string) => auth(agent.get(`/api/v1${path}`)),
      post: (path: string) => auth(agent.post(`/api/v1${path}`)),
      patch: (path: string) => auth(agent.patch(`/api/v1${path}`)),
      delete: (path: string) => auth(agent.delete(`/api/v1${path}`)),
    };
  };
  const admin = () => as("admin");

  let seq = 0;
  // A wire factory (from the migration) and a box factory (added below): every wire or box needs one.
  const factories: Record<string, string> = {};
  // The two stores, from the migration: M is Mutlaa, K is Khitan. Opening stock and movements go to Mutlaa unless a test says.
  const stores: Record<"M" | "K", string> = { M: "", K: "" };
  async function newItem(body: Record<string, unknown> = {}) {
    seq += 1;
    const category = String(body.category ?? "WIRE");
    // Only a wire has a factory.
    const factory = category === "WIRE" ? { factoryId: factories.WIRE } : {};
    const opening = body.openingQuantity === undefined ? {} : { openingWarehouseId: stores.M };
    const res = await admin()
      .post("/store/items")
      .send({ name: `Item ${seq}`, category: "WIRE", unit: "m", ...factory, ...opening, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; version: number; quantity: number };
  }
  async function newVilla(): Promise<string> {
    seq += 1;
    const id = randomUUID();
    await q(
      `INSERT INTO "Villa" ("id","villaNumber","block","plot","civilEngineerId","createdById","areaId","updatedAt")
       VALUES ($1, $2, 'B', $3, 'eng', 'admin', 'area', now())`,
      [id, `S-${seq}`, String(seq)],
    );
    return id;
  }
  const move = (body: Record<string, unknown>, who = "admin") =>
    as(who)
      .post("/store/movements")
      .send({ warehouseId: stores.M, ...body });
  const stockOf = async (id: string, store: "M" | "K" = "M") =>
    Number(
      (
        await one(
          `SELECT COALESCE((SELECT "quantity" FROM "StoreStock" WHERE "itemId" = $1 AND "warehouseId" = $2), 0) AS quantity`,
          [id, stores[store]],
        )
      ).quantity,
    );

  beforeAll(async () => {
    scratch = await openScratch("scratchstore", 3);
    scratchHolder.client = scratch.prisma as unknown as Record<string | symbol, unknown>;
    await q(
      `INSERT INTO "User" ("id","name","email","passwordHash","role","isActive","updatedAt") VALUES
       ('admin','Root','a@x.test','x','ADMIN',true,now()),
       ('reader','Reader','r@x.test','x','EMPLOYEE',true,now()),
       ('keeper','Keeper','k@x.test','x','EMPLOYEE',true,now()),
       ('none','Nobody','n@x.test','x','EMPLOYEE',true,now())`,
    );
    await q(
      `INSERT INTO "UserPermission" ("userId","permissionId")
       SELECT 'reader', "id" FROM "Permission" WHERE "code" = 'store:read'
       UNION ALL SELECT 'keeper', "id" FROM "Permission" WHERE "code" IN ('store:read','store:update')`,
    );
    await q(`INSERT INTO "CivilEngineer" ("id","name","phone","updatedAt") VALUES ('eng','Eng','012',now())`);
    await q(`INSERT INTO "Area" ("id","name","city","updatedAt") VALUES ('area','Sabah','Kuwait',now())`);
    for (const id of ["admin", "reader", "keeper", "none"]) {
      tokens[id] = await signAccessToken({ id, role: id === "admin" ? "ADMIN" : "EMPLOYEE" });
    }
    server = http.createServer(createApp()).listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    factories.WIRE = (await one(`SELECT "id" FROM "StoreFactory" WHERE "name" = 'KWT Wires'`)).id;
    // The migrations leave one store, Mutlaa. These tests add a second one themselves, so moving stock between stores
    // stays covered.
    storesFromMigrations = (
      await q(`SELECT "name" FROM "StoreWarehouse" ORDER BY "sortOrder", "name"`)
    ).rows.map((row) => row.name);
    stores.M = (await one(`SELECT "id" FROM "StoreWarehouse" WHERE "name" = 'Mutlaa'`)).id;
    stores.K = (
      await one(
        `INSERT INTO "StoreWarehouse" ("id","name","sortOrder","updatedAt") VALUES (gen_random_uuid()::text,'Khitan',2,now()) RETURNING "id"`,
      )
    ).id;
    factories.BOX = (
      await one(
        `INSERT INTO "StoreFactory" ("id","name","category","updatedAt") VALUES (gen_random_uuid()::text,'Box Co','BOX',now()) RETURNING "id"`,
      )
    ).id;
  }, 180_000);

  let storesFromMigrations: string[] = [];

  it("has one store after the migrations, Mutlaa", () => {
    expect(storesFromMigrations).toEqual(["Mutlaa"]);
  });

  it("moves a Khitan store's stock and movements into Mutlaa, then deletes it (the single store migration)", async () => {
    const item = await newItem({ openingQuantity: 3 });
    try {
      // The test's own second store stands aside, so the migration finds the one made here.
      await q(`UPDATE "StoreWarehouse" SET "name" = 'Second' WHERE "id" = $1`, [stores.K]);
      const old = (
        await one(
          `INSERT INTO "StoreWarehouse" ("id","name","sortOrder","updatedAt") VALUES ('old-khitan','Khitan',9,now()) RETURNING "id"`,
        )
      ).id;
      await q(
        `INSERT INTO "StoreStock" ("itemId","warehouseId","quantity","updatedAt") VALUES ($1,$2,4,now())`,
        [item.id, old],
      );
      await q(
        `INSERT INTO "StoreMovement" ("id","itemId","warehouseId","kind","change","balanceAfter","movedOn","createdAt")
         VALUES (gen_random_uuid()::text,$1,$2,'RECEIVE',4,4,CURRENT_DATE,now())`,
        [item.id, old],
      );
      const sql = readFileSync(
        new URL("../../prisma/migrations/20270119090000_single_store/migration.sql", import.meta.url),
        "utf8",
      );
      await q(sql);

      expect(await stockOf(item.id, "M")).toBe(7);
      expect((await q(`SELECT 1 FROM "StoreWarehouse" WHERE "id" = 'old-khitan'`)).rowCount).toBe(0);
      expect((await q(`SELECT 1 FROM "StoreMovement" WHERE "warehouseId" = 'old-khitan'`)).rowCount).toBe(0);
      expect(
        (
          await q(`SELECT 1 FROM "StoreMovement" WHERE "itemId" = $1 AND "warehouseId" = $2`, [
            item.id,
            stores.M,
          ])
        ).rowCount,
      ).toBe(2);
    } finally {
      await q(`DELETE FROM "StoreMovement" WHERE "warehouseId" = 'old-khitan'`);
      await q(`DELETE FROM "StoreStock" WHERE "warehouseId" = 'old-khitan'`);
      await q(`DELETE FROM "StoreWarehouse" WHERE "id" = 'old-khitan'`);
      await q(`UPDATE "StoreWarehouse" SET "name" = 'Khitan' WHERE "id" = $1`, [stores.K]);
    }
  });

  afterAll(async () => {
    await new Promise<void>((done) => server?.close(() => done()));
    await scratch?.dispose();
  });

  it("needs the store permissions: reading with store:read, moving stock with store:update, adding items with store:create", async () => {
    expect((await as(null).get("/store/items")).status).toBe(401);
    expect((await as("none").get("/store/items")).status).toBe(403);
    expect((await as("reader").get("/store/items")).status).toBe(200);
    expect(
      (await as("reader").post("/store/items").send({ name: "X", category: "BOX", unit: "pcs" })).status,
    ).toBe(403);
    const item = await newItem({ openingQuantity: 5 });
    expect((await move({ itemId: item.id, kind: "RECEIVE", quantity: 1 }, "reader")).status).toBe(403);
    expect((await move({ itemId: item.id, kind: "RECEIVE", quantity: 1 }, "keeper")).status).toBe(201);
    expect(
      (await as("keeper").post("/store/items").send({ name: "Y", category: "BOX", unit: "pcs" })).status,
    ).toBe(403);
  });

  it("adds an item with its opening stock as a first receipt, audited; a name is taken whatever its case", async () => {
    const res = await admin().post("/store/items").send({
      name: "Cable 4mm",
      category: "WIRE",
      unit: "m",
      factoryId: factories.WIRE,
      minQuantity: 100,
      openingQuantity: 250.5,
      openingWarehouseId: stores.M,
    });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: "Cable 4mm",
      category: "WIRE",
      unit: "m",
      quantity: 250.5,
      minQuantity: 100,
      active: true,
    });
    // In Mutlaa it has plenty; Khitan has none, so it is low there (the minimum is in each store).
    expect(res.body.data.stocks).toEqual([
      { warehouse: { id: stores.M, name: "Mutlaa" }, quantity: 250.5, low: false },
      { warehouse: { id: stores.K, name: "Khitan" }, quantity: 0, low: true },
    ]);
    const movements = await admin().get(`/store/movements?itemId=${res.body.data.id}`);
    expect(movements.body.data).toEqual([
      expect.objectContaining({
        kind: "RECEIVE",
        change: 250.5,
        quantity: 250.5,
        balanceAfter: 250.5,
        note: "Opening stock",
      }),
    ]);
    const actions = (
      await q(`SELECT "action" FROM "AuditLog" WHERE "entityId" IN ($1, $2) ORDER BY "createdAt"`, [
        res.body.data.id,
        movements.body.data[0].id,
      ])
    ).rows.map((row: { action: string }) => row.action);
    expect(actions).toEqual(["store_item.create", "store.receive"]);

    const taken = await admin().post("/store/items").send({ name: "cable 4MM", category: "WIRE", unit: "m" });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("STORE_ITEM_NAME_TAKEN");
  });

  it("validates items and movements", async () => {
    const bad = async (path: string, body: object) => (await admin().post(path).send(body)).status;
    expect(await bad("/store/items", { name: "Z", category: "CABLE", unit: "m" })).toBe(400);
    expect(await bad("/store/items", { name: "Z", category: "BOX", unit: "m", minQuantity: -1 })).toBe(400);
    expect(await bad("/store/items", { name: "Z", category: "BOX", unit: "m", openingQuantity: 1.005 })).toBe(
      400,
    );
    // Opening stock is in a store.
    expect(await bad("/store/items", { name: "Z", category: "OTHER", unit: "m", openingQuantity: 3 })).toBe(
      400,
    );
    const item = await newItem({ openingQuantity: 10 });
    // A movement is in a store; a transfer goes to the other one, and only a transfer goes to another store.
    expect(await bad("/store/movements", { itemId: item.id, kind: "RECEIVE", quantity: 1 })).toBe(400);
    const inMutlaa = { itemId: item.id, warehouseId: stores.M };
    expect(await bad("/store/movements", { ...inMutlaa, kind: "TRANSFER", quantity: 1 })).toBe(400);
    expect(
      await bad("/store/movements", { ...inMutlaa, kind: "TRANSFER", quantity: 1, toWarehouseId: stores.M }),
    ).toBe(400);
    expect(
      await bad("/store/movements", { ...inMutlaa, kind: "RECEIVE", quantity: 1, toWarehouseId: stores.K }),
    ).toBe(400);
    expect(
      (await move({ itemId: item.id, warehouseId: randomUUID(), kind: "RECEIVE", quantity: 1 })).body.code,
    ).toBe("STORE_WAREHOUSE_NOT_FOUND");
    expect(await bad("/store/movements", { ...inMutlaa, kind: "ISSUE", quantity: 1 })).toBe(400);
    expect(await bad("/store/movements", { ...inMutlaa, kind: "RECEIVE", quantity: 0 })).toBe(400);
    expect(await bad("/store/movements", { ...inMutlaa, kind: "TAKE", quantity: 1 })).toBe(400);
    expect(
      await bad("/store/movements", { ...inMutlaa, kind: "RECEIVE", quantity: 1, villaId: randomUUID() }),
    ).toBe(400);
  });

  it("receives, issues to a villa or a person, and corrects a count; each movement keeps the stock after it", async () => {
    const villa = await newVilla();
    const item = await newItem({ openingQuantity: 20 });

    const received = await move({
      itemId: item.id,
      kind: "RECEIVE",
      quantity: 30,
      party: "Gulf Cables",
      reference: "INV-9",
    });
    const toVilla = await move({ itemId: item.id, kind: "ISSUE", quantity: 12.25, villaId: villa });
    const toPerson = await move({ itemId: item.id, kind: "ISSUE", quantity: 3, party: "Foreman Ali" });
    const counted = await move({ itemId: item.id, kind: "ADJUST", quantity: 34, note: "Monthly count" });

    expect([received.status, toVilla.status, toPerson.status, counted.status]).toEqual([201, 201, 201, 201]);
    expect(toVilla.body.data).toMatchObject({
      kind: "ISSUE",
      change: -12.25,
      quantity: 12.25,
      balanceAfter: 37.75,
    });
    expect(toVilla.body.data.villa).toMatchObject({ id: villa });
    expect(counted.body.data).toMatchObject({ kind: "ADJUST", change: -0.75, balanceAfter: 34 });
    expect(await stockOf(item.id)).toBe(34);

    const villaIssues = await admin().get(`/store/movements?villaId=${villa}`);
    expect(villaIssues.body.data.map((m: { quantity: number }) => m.quantity)).toEqual([12.25]);

    const same = await move({ itemId: item.id, kind: "ADJUST", quantity: 34 });
    expect(same.status).toBe(422);
    expect(same.body.code).toBe("STORE_ADJUST_NO_CHANGE");
  });

  it("never issues more than is in stock, and says how much is left, in the request's language", async () => {
    const item = await newItem({ unit: "pcs", openingQuantity: 4 });

    const res = await as("admin", "ar")
      .post("/store/movements")
      .send({ itemId: item.id, warehouseId: stores.M, kind: "ISSUE", quantity: 5, party: "Site" });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "STORE_STOCK_INSUFFICIENT",
      message: "الكمية غير كافية: المتبقي 4 pcs فقط",
    });
    expect(await stockOf(item.id)).toBe(4);
  });

  it("lets exactly as many of 20 simultaneous issues through as there is stock, and never goes below zero", async () => {
    const item = await newItem({ openingQuantity: 10 });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => move({ itemId: item.id, kind: "ISSUE", quantity: 1, party: "Crew" })),
    );

    const statuses = results.map((res) => res.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(10);
    expect(statuses.filter((s) => s === 409)).toHaveLength(10);
    expect(await stockOf(item.id)).toBe(0);
    const check = await one(
      `SELECT sum("change")::float AS total, min("balanceAfter")::float AS lowest, count(DISTINCT "balanceAfter")::int AS balances
       FROM "StoreMovement" WHERE "itemId" = $1`,
      [item.id],
    );
    // The changes add up to the stock, and each balance is different (no two moves read the same stock).
    expect(check).toEqual({ total: 0, lowest: 0, balances: 11 });
  });

  it("counts the low and the out-of-stock items in a store and in any store, and filters the list by them", async () => {
    await q(`DELETE FROM "StoreMovement"`);
    await q(`DELETE FROM "StoreItem"`);
    const box = await newItem({
      name: "Box 3x3",
      category: "BOX",
      unit: "pcs",
      minQuantity: 10,
      openingQuantity: 5,
    });
    await newItem({ name: "Wire 2mm", category: "WIRE", minQuantity: 10, openingQuantity: 50 });
    await newItem({ name: "Gland", category: "OTHER", unit: "pcs" });
    const off = await newItem({ name: "Old box", category: "BOX", unit: "pcs", minQuantity: 5 });
    await admin().patch(`/store/items/${off.id}`).send({ active: false });

    // In Mutlaa, where the stock went: the box is low (5, minimum 10) and the gland is out of stock.
    const all = await admin().get(`/store/items?warehouseId=${stores.M}`);
    expect(all.body.summary).toEqual({ itemCount: 3, lowCount: 1, outCount: 1, valueMinor: 0 });
    expect(all.body.data.map((i: { name: string }) => i.name)).toEqual([
      "Box 3x3",
      "Gland",
      "Old box",
      "Wire 2mm",
    ]);
    expect(all.body.data.find((i: { id: string }) => i.id === box.id)).toMatchObject({ low: true });

    const low = await admin().get(`/store/items?low=true&warehouseId=${stores.M}`);
    expect(low.body.data.map((i: { name: string }) => i.name)).toEqual(["Box 3x3"]);
    expect(low.body.meta.total).toBe(1);
    // In any store: Khitan has none of the wire, so it is low there too (its minimum is in each store).
    const anyStore = await admin().get("/store/items?low=true");
    expect(anyStore.body.data.map((i: { name: string }) => i.name)).toEqual(["Box 3x3", "Wire 2mm"]);
    expect(anyStore.body.summary).toEqual({ itemCount: 3, lowCount: 2, outCount: 1, valueMinor: 0 });
    const khitan = await admin().get(`/store/items?warehouseId=${stores.K}`);
    expect(khitan.body.summary).toEqual({ itemCount: 3, lowCount: 2, outCount: 3, valueMinor: 0 });
    expect((await admin().get("/store/items?category=WIRE")).body.data).toHaveLength(1);
    expect((await admin().get("/store/items?search=box&active=true")).body.data).toHaveLength(1);
    const byStock = await admin().get(`/store/items?sort=quantity:desc&warehouseId=${stores.M}`);
    expect(byStock.body.data[0].name).toBe("Wire 2mm");
  });

  it("takes back only an item's last movement, and its stock goes back", async () => {
    const item = await newItem({ openingQuantity: 10 });
    const first = await move({ itemId: item.id, kind: "ISSUE", quantity: 4, party: "Crew" });
    const second = await move({ itemId: item.id, kind: "RECEIVE", quantity: 7 });

    const list = await admin().get(`/store/movements?itemId=${item.id}`);
    expect(list.body.data.map((m: { latest: boolean }) => m.latest)).toEqual([true, false, false]);

    const early = await admin().delete(`/store/movements/${first.body.data.id}`);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe("STORE_MOVEMENT_NOT_LATEST");

    expect((await admin().delete(`/store/movements/${second.body.data.id}`)).status).toBe(204);
    expect(await stockOf(item.id)).toBe(6);
    expect((await admin().delete(`/store/movements/${first.body.data.id}`)).status).toBe(204);
    expect(await stockOf(item.id)).toBe(10);
    expect((await admin().delete(`/store/movements/${first.body.data.id}`)).status).toBe(404);
  });

  it("keeps an item with movements (deactivate it instead), refuses moving an inactive item, deletes one never moved", async () => {
    const moved = await newItem({ openingQuantity: 3 });
    const removed = await admin().delete(`/store/items/${moved.id}`);
    expect(removed.status).toBe(409);
    expect(removed.body.code).toBe("STORE_ITEM_HAS_MOVEMENTS");

    await admin().patch(`/store/items/${moved.id}`).send({ active: false });
    const refused = await move({ itemId: moved.id, kind: "RECEIVE", quantity: 1 });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("STORE_ITEM_INACTIVE");
    expect(
      (await admin().get("/store/items/options")).body.data.some((o: { id: string }) => o.id === moved.id),
    ).toBe(false);

    const fresh = await newItem();
    expect((await admin().delete(`/store/items/${fresh.id}`)).status).toBe(204);
    expect((await admin().get(`/store/items/${fresh.id}`)).status).toBe(404);
  });

  it("changes an item's details but never its stock directly, with If-Match", async () => {
    const item = await newItem({ openingQuantity: 8 });
    const stale = await admin()
      .patch(`/store/items/${item.id}`)
      .set("If-Match", '"99"')
      .send({ unit: "roll" });
    expect(stale.status).toBe(409);
    const changed = await admin().patch(`/store/items/${item.id}`).send({ unit: "roll", minQuantity: 2 });
    expect(changed.body.data).toMatchObject({ unit: "roll", minQuantity: 2, quantity: 8 });
    expect((await admin().patch(`/store/items/${item.id}`).send({ quantity: 100 })).status).toBe(400);
  });

  it("keeps a deleted villa's issues as history, without the villa; the database never lets the stock go below zero", async () => {
    const villa = await newVilla();
    const item = await newItem({ openingQuantity: 5 });
    const issue = await move({ itemId: item.id, kind: "ISSUE", quantity: 2, villaId: villa });

    await q(`DELETE FROM "Villa" WHERE "id" = $1`, [villa]);

    const kept = await admin().get(`/store/movements?itemId=${item.id}`);
    expect(kept.body.data.find((m: { id: string }) => m.id === issue.body.data.id)).toMatchObject({
      villa: null,
      quantity: 2,
    });
    await expect(
      q(`UPDATE "StoreStock" SET "quantity" = -1 WHERE "itemId" = $1`, [item.id]),
    ).rejects.toMatchObject({
      code: "23514",
    });
  });

  it("starts with the two wire factories, adds one per category (a name taken whatever its case), and deletes one no item uses", async () => {
    const listed = await as("reader").get("/store/factories");
    expect(listed.status).toBe(200);
    expect(
      listed.body.data
        .filter((f: { category: string }) => f.category === "WIRE")
        .map((f: { name: string }) => f.name),
    ).toEqual(["Gulf Wires", "KWT Wires"]);

    expect((await as("reader").post("/store/factories").send({ name: "X", category: "BOX" })).status).toBe(
      403,
    );
    expect((await as("keeper").post("/store/factories").send({ name: "X", category: "BOX" })).status).toBe(
      403,
    );
    expect((await admin().post("/store/factories").send({ name: "X", category: "OTHER" })).status).toBe(400);

    // Only a wire has a factory: a box factory is not added any more.
    expect(
      (await admin().post("/store/factories").send({ name: "Al Babtain Boxes", category: "BOX" })).status,
    ).toBe(400);
    const added = await admin().post("/store/factories").send({ name: "Al Babtain Wires", category: "WIRE" });
    expect(added.status).toBe(201);
    expect(added.body.data).toMatchObject({ name: "Al Babtain Wires", category: "WIRE", itemCount: 0 });
    const taken = await admin().post("/store/factories").send({ name: "al babtain WIRES", category: "WIRE" });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("STORE_FACTORY_NAME_TAKEN");

    const wireFactory = await admin()
      .post("/store/factories")
      .send({ name: "Spare Wires", category: "WIRE" });
    await newItem({ category: "WIRE", factoryId: wireFactory.body.data.id });
    const inUse = await admin().delete(`/store/factories/${wireFactory.body.data.id}`);
    expect(inUse.status).toBe(409);
    expect(inUse.body.code).toBe("STORE_FACTORY_IN_USE");

    const spare = await admin().post("/store/factories").send({ name: "Spare", category: "WIRE" });
    expect((await as("keeper").delete(`/store/factories/${spare.body.data.id}`)).status).toBe(403);
    expect((await admin().delete(`/store/factories/${spare.body.data.id}`)).status).toBe(204);
    expect((await admin().delete(`/store/factories/${spare.body.data.id}`)).status).toBe(404);
    const actions = (
      await q(`SELECT "action" FROM "AuditLog" WHERE "entityId" = $1 ORDER BY "createdAt"`, [
        spare.body.data.id,
      ])
    ).rows.map((row: { action: string }) => row.action);
    expect(actions).toEqual(["store_factory.create", "store_factory.delete"]);
  });

  it("reports the usage in a period, by item and by villa, at the price each movement was made at", async () => {
    const villa = await newVilla();
    const priced = await newItem({ unitPriceMinor: 2000 });
    const unpriced = await newItem();
    expect(
      (await move({ itemId: priced.id, kind: "RECEIVE", quantity: 10, movedOn: "2031-03-02" })).status,
    ).toBe(201);
    expect(
      (await move({ itemId: priced.id, kind: "ISSUE", quantity: 4, villaId: villa, movedOn: "2031-03-05" }))
        .status,
    ).toBe(201);
    expect(
      (await move({ itemId: unpriced.id, kind: "RECEIVE", quantity: 3, movedOn: "2031-03-06" })).status,
    ).toBe(201);
    expect(
      (await move({ itemId: unpriced.id, kind: "ISSUE", quantity: 1, villaId: villa, movedOn: "2031-03-07" }))
        .status,
    ).toBe(201);
    // Outside the period: not counted.
    expect(
      (await move({ itemId: priced.id, kind: "ISSUE", quantity: 1, villaId: villa, movedOn: "2031-04-01" }))
        .status,
    ).toBe(201);

    const period = "from=2031-03-01&to=2031-03-31";
    const items = await admin().get(`/store/reports/items?${period}&warehouseId=${stores.M}`);
    expect(items.status, JSON.stringify(items.body)).toBe(200);
    const rows = items.body.data as { itemId: string }[];
    expect(rows.find((row) => row.itemId === priced.id)).toMatchObject({
      received: 10,
      issued: 4,
      receivedValueMinor: 20000,
      issuedValueMinor: 8000,
      unpriced: 0,
    });
    expect(rows.find((row) => row.itemId === unpriced.id)).toMatchObject({
      received: 3,
      issued: 1,
      issuedValueMinor: 0,
      unpriced: 2,
    });
    // The most issued value first.
    expect(rows.findIndex((row) => row.itemId === priced.id)).toBeLessThan(
      rows.findIndex((row) => row.itemId === unpriced.id),
    );

    const villas = await admin().get(`/store/reports/villas?${period}`);
    expect(villas.status).toBe(200);
    expect(villas.body.data.find((row: { villaId: string }) => row.villaId === villa)).toMatchObject({
      issues: 2,
      issuedValueMinor: 8000,
      unpriced: 1,
    });
    // The other store had none of it.
    const khitan = await admin().get(`/store/reports/items?${period}&warehouseId=${stores.K}`);
    expect(khitan.body.data.some((row: { itemId: string }) => row.itemId === priced.id)).toBe(false);
    expect((await admin().get("/store/reports/items?from=nope")).status).toBe(400);
    expect((await as(null).get("/store/reports/villas")).status).toBe(401);
  });

  it("keeps a suppliers list, names a receipt's supplier, and keeps its name when the supplier is deleted", async () => {
    const added = await admin()
      .post("/store/suppliers")
      .send({ name: "Al Mulla Trading", phone: "99887766" });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(added.body.data).toMatchObject({
      name: "Al Mulla Trading",
      phone: "99887766",
      notes: null,
      receiptCount: 0,
    });
    const supplierId = added.body.data.id as string;
    const taken = await admin().post("/store/suppliers").send({ name: "al mulla TRADING" });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("STORE_SUPPLIER_NAME_TAKEN");
    expect((await as("keeper").post("/store/suppliers").send({ name: "No" })).status).toBe(403);

    const renamed = await admin().patch(`/store/suppliers/${supplierId}`).send({ notes: "Cables" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({ name: "Al Mulla Trading", notes: "Cables" });

    const item = await newItem();
    const receipt = await move({ itemId: item.id, kind: "RECEIVE", quantity: 10, supplierId });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    expect(receipt.body.data.supplier).toEqual({ id: supplierId, name: "Al Mulla Trading" });
    expect(receipt.body.data.party).toBe("Al Mulla Trading");
    const wrongKind = await move({ itemId: item.id, kind: "ADJUST", quantity: 3, supplierId });
    expect(wrongKind.status).toBe(400);
    const unknown = await move({ itemId: item.id, kind: "RECEIVE", quantity: 1, supplierId: randomUUID() });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("STORE_SUPPLIER_NOT_FOUND");

    const list = await admin().get("/store/suppliers");
    expect(list.body.data.find((s: { id: string }) => s.id === supplierId).receiptCount).toBe(1);

    expect((await admin().delete(`/store/suppliers/${supplierId}`)).status).toBe(204);
    expect((await admin().delete(`/store/suppliers/${supplierId}`)).status).toBe(404);
    const kept = await one(`SELECT "supplierId", "party" FROM "StoreMovement" WHERE "id" = $1`, [
      receipt.body.data.id,
    ]);
    expect(kept).toEqual({ supplierId: null, party: "Al Mulla Trading" });
    const actions = (
      await q(`SELECT "action" FROM "AuditLog" WHERE "entityId" = $1 ORDER BY "createdAt"`, [supplierId])
    ).rows.map((row: { action: string }) => row.action);
    expect(actions).toEqual(["store_supplier.create", "store_supplier.update", "store_supplier.delete"]);
  });

  it("gives a wire one of the wire factories, and a box or anything else none", async () => {
    const post = (body: object) =>
      admin()
        .post("/store/items")
        .send({ unit: "Pcs", ...body });

    const missing = await post({ name: "Wire no factory", category: "WIRE" });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe("STORE_FACTORY_REQUIRED");
    // A box has no factory: one given is refused, none is fine.
    const boxWithFactory = await post({ name: "Box wrong", category: "BOX", factoryId: factories.WIRE });
    expect(boxWithFactory.status).toBe(422);
    expect(boxWithFactory.body.code).toBe("STORE_FACTORY_WRONG_CATEGORY");
    const box = await post({ name: "Box plain", category: "BOX" });
    expect(box.status).toBe(201);
    expect(box.body.data.factory).toBeNull();
    const other = await post({ name: "Gland wrong", category: "OTHER", factoryId: factories.WIRE });
    expect(other.body.code).toBe("STORE_FACTORY_WRONG_CATEGORY");
    expect((await post({ name: "Wire ghost", category: "WIRE", factoryId: randomUUID() })).body.code).toBe(
      "STORE_FACTORY_NOT_FOUND",
    );
    // A box factory is not a wire's.
    expect((await post({ name: "Wire boxed", category: "WIRE", factoryId: factories.BOX })).body.code).toBe(
      "STORE_FACTORY_WRONG_CATEGORY",
    );

    const wire = await post({ name: "Cable 16mm", category: "WIRE", factoryId: factories.WIRE });
    expect(wire.status).toBe(201);
    expect(wire.body.data.factory).toMatchObject({ id: factories.WIRE, name: "KWT Wires" });

    const byFactory = await admin().get(`/store/items?factoryId=${factories.WIRE}&search=16mm`);
    expect(byFactory.body.data.map((i: { name: string }) => i.name)).toEqual(["Cable 16mm"]);

    // Moving it to a box drops its factory; back to a wire needs a wire factory.
    const toBox = await admin().patch(`/store/items/${wire.body.data.id}`).send({ category: "BOX" });
    expect(toBox.body.data).toMatchObject({ category: "BOX", factory: null });
    const toWire = await admin().patch(`/store/items/${wire.body.data.id}`).send({ category: "WIRE" });
    expect(toWire.body.code).toBe("STORE_FACTORY_REQUIRED");
    const rewired = await admin()
      .patch(`/store/items/${wire.body.data.id}`)
      .send({ category: "WIRE", factoryId: factories.WIRE });
    expect(rewired.body.data.factory).toMatchObject({ name: "KWT Wires" });

    // An item added before factories existed is still edited without one, until its category or factory changes.
    const old = await post({ name: "Old wire", category: "OTHER" });
    await q(`UPDATE "StoreItem" SET "category" = 'WIRE' WHERE "id" = $1`, [old.body.data.id]);
    const renamed = await admin().patch(`/store/items/${old.body.data.id}`).send({ minQuantity: 3 });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({ category: "WIRE", factory: null, minQuantity: 3 });
  });

  it("transfers stock from one store to the other, never more than it has, and takes a transfer back as one", async () => {
    const item = await newItem({ unit: "Roll", openingQuantity: 10 });

    const sent = await move({
      itemId: item.id,
      kind: "TRANSFER",
      quantity: 4,
      toWarehouseId: stores.K,
      reference: "TR-1",
    });
    expect(sent.status).toBe(201);
    expect(sent.body.data).toMatchObject({
      kind: "TRANSFER",
      change: -4,
      balanceAfter: 6,
      warehouse: { id: stores.M, name: "Mutlaa" },
      transfer: { warehouse: { id: stores.K, name: "Khitan" } },
      latest: true,
    });
    expect([await stockOf(item.id, "M"), await stockOf(item.id, "K")]).toEqual([6, 4]);

    const inKhitan = await admin().get(`/store/movements?warehouseId=${stores.K}&itemId=${item.id}`);
    expect(inKhitan.body.data).toEqual([
      expect.objectContaining({
        kind: "TRANSFER",
        change: 4,
        balanceAfter: 4,
        reference: "TR-1",
        latest: true,
      }),
    ]);
    expect(inKhitan.body.data[0].transfer.warehouse.name).toBe("Mutlaa");

    const listed = await admin().get(
      `/store/items?warehouseId=${stores.K}&search=${encodeURIComponent("Item")}`,
    );
    const row = listed.body.data.find((i: { id: string }) => i.id === item.id);
    expect(row.quantity).toBe(4);
    expect(
      row.stocks.map((s: { warehouse: { name: string }; quantity: number }) => [
        s.warehouse.name,
        s.quantity,
      ]),
    ).toEqual([
      ["Mutlaa", 6],
      ["Khitan", 4],
    ]);

    const tooMuch = await move({ itemId: item.id, kind: "TRANSFER", quantity: 7, toWarehouseId: stores.K });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.code).toBe("STORE_STOCK_INSUFFICIENT");

    // Taken back from either store, both movements go and both stocks are as before.
    expect((await admin().delete(`/store/movements/${inKhitan.body.data[0].id}`)).status).toBe(204);
    expect([await stockOf(item.id, "M"), await stockOf(item.id, "K")]).toEqual([10, 0]);
    expect(
      Number((await one(`SELECT count(*) FROM "StoreMovement" WHERE "itemId" = $1`, [item.id])).count),
    ).toBe(1);
    const actions = (
      await q(`SELECT "action" FROM "AuditLog" WHERE "entityId" = $1 ORDER BY "createdAt"`, [
        sent.body.data.id,
      ])
    ).rows.map((r: { action: string }) => r.action);
    expect(actions).toEqual(["store.transfer"]);
  });

  it("keeps each store's movements apart: a movement in Khitan does not stop Mutlaa's last one being taken back", async () => {
    const item = await newItem({ openingQuantity: 5 });
    const inMutlaa = await move({ itemId: item.id, kind: "ISSUE", quantity: 2, party: "Crew" });
    await move({ itemId: item.id, warehouseId: stores.K, kind: "RECEIVE", quantity: 9 });

    expect((await admin().delete(`/store/movements/${inMutlaa.body.data.id}`)).status).toBe(204);
    expect([await stockOf(item.id, "M"), await stockOf(item.id, "K")]).toEqual([5, 9]);
    // A transfer whose other movement is no longer the last in its store cannot be taken back.
    const sent = await move({ itemId: item.id, kind: "TRANSFER", quantity: 1, toWarehouseId: stores.K });
    await move({ itemId: item.id, warehouseId: stores.K, kind: "ISSUE", quantity: 1, party: "Site" });
    const list = await admin().get(`/store/movements?itemId=${item.id}&warehouseId=${stores.M}`);
    expect(list.body.data[0]).toMatchObject({ id: sent.body.data.id, latest: false });
    expect((await admin().delete(`/store/movements/${sent.body.data.id}`)).body.code).toBe(
      "STORE_MOVEMENT_NOT_LATEST",
    );
  });

  it("never deadlocks or loses stock when transfers go both ways at once", async () => {
    const item = await newItem({ openingQuantity: 5 });
    await move({ itemId: item.id, warehouseId: stores.K, kind: "RECEIVE", quantity: 5 });

    const results = await Promise.all(
      Array.from({ length: 16 }, (_, n) =>
        move({
          itemId: item.id,
          warehouseId: n % 2 === 0 ? stores.M : stores.K,
          toWarehouseId: n % 2 === 0 ? stores.K : stores.M,
          kind: "TRANSFER",
          quantity: 1,
        }),
      ),
    );

    expect(results.every((res) => res.status === 201 || res.status === 409)).toBe(true);
    const mutlaa = await stockOf(item.id, "M");
    const khitan = await stockOf(item.id, "K");
    expect(mutlaa + khitan).toBe(10);
    expect(Math.min(mutlaa, khitan)).toBeGreaterThanOrEqual(0);
  });

  it("imports items and their stock into one store, checks every row first, and loads a file once per store", async () => {
    const workbook = async (rows: (string | number | null)[][]) => {
      const book = new ExcelJS.Workbook();
      const sheet = book.addWorksheet("Stock Items");
      sheet.addRow(["Item", "Category", "Factory", "Unit", "Minimum Stock", "Quantity", "Notes"]);
      for (const row of rows) sheet.addRow(row);
      return Buffer.from(await book.xlsx.writeBuffer());
    };
    const upload = (file: Buffer, store: string, dryRun = false) =>
      admin()
        .post(`/store/import?warehouseId=${store}&dryRun=${dryRun}`)
        .set("Idempotency-Key", randomUUID())
        .attach("file", file, {
          filename: "stock.xlsx",
          contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
    const existing = await newItem({ name: "Cable 6mm", openingQuantity: 2 });

    const template = await admin().get("/store/import/template");
    expect(template.status).toBe(200);
    expect((await as("keeper").get("/store/import/template")).status).toBe(403);

    const bad = await workbook([
      ["Cable 70mm", "Wire", null, "Roll", null, 3, null],
      ["Cable 50mm", "Wire", "Nobody Wires", "Roll", null, 1, null],
      ["Tape", "Other", "KWT Wires", null, null, null, null],
      ["Cable 6mm", null, null, null, null, 1, null],
      ["cable 6MM", null, null, null, null, 1, null],
    ]);
    const refused = await upload(bad, stores.K);
    expect(refused.status).toBe(422);
    expect(
      refused.body.data.errors.map((e: { row: number; column: string; code: string }) => [
        e.row,
        e.column,
        e.code,
      ]),
    ).toEqual([
      [2, "Factory", "REQUIRED"],
      [3, "Factory", "REFERENCE_NOT_FOUND"],
      [4, "Factory", "INVALID_VALUE"],
      [6, "Item", "DUPLICATE_IN_FILE"],
    ]);

    const file = await workbook([
      ["Cable 6mm", null, null, null, null, 5, null],
      ["Cable 25mm", "Wire", "gulf wires", "Roll", 2, 3, "Black"],
      ["Tape", "Other", null, null, null, null, null],
    ]);
    const dry = await upload(file, stores.K, true);
    expect(dry.status).toBe(200);
    expect(dry.body.data).toMatchObject({ ok: true, total: 3, imported: 0 });
    expect(Number((await one(`SELECT count(*) FROM "StoreItem" WHERE "name" = 'Tape'`)).count)).toBe(0);

    const done = await upload(file, stores.K);
    expect(done.status).toBe(201);
    expect(done.body.data).toMatchObject({ ok: true, total: 3, imported: 3 });
    const added = await one(
      `SELECT i."id", i."unit", f."name" AS factory FROM "StoreItem" i JOIN "StoreFactory" f ON f."id" = i."factoryId" WHERE i."name" = 'Cable 25mm'`,
    );
    expect(added).toMatchObject({ unit: "Roll", factory: "Gulf Wires" });
    expect([await stockOf(existing.id, "M"), await stockOf(existing.id, "K")]).toEqual([2, 5]);
    expect(await stockOf(added.id, "K")).toBe(3);

    expect((await upload(file, stores.K)).body.code).toBe("FILE_ALREADY_IMPORTED");
    expect((await upload(file, stores.M)).status).toBe(201);
    expect(await stockOf(existing.id, "M")).toBe(7);
  });

  it("keeps a list of item names by category: one name per category whatever its case, and an item keeps its name when it leaves", async () => {
    expect(
      (await as("reader").post("/store/item-names").send({ name: "Cable 4mm", category: "WIRE" })).status,
    ).toBe(403);
    const added = await admin()
      .post("/store/item-names")
      .send({ name: "Cable 10mm", category: "WIRE", factoryId: factories.WIRE, unit: "Roll" });
    expect(added.status).toBe(201);
    expect(added.body.data).toMatchObject({
      name: "Cable 10mm",
      category: "WIRE",
      factory: { id: factories.WIRE, name: "KWT Wires" },
      unit: "Roll",
    });
    // Like an item: a wire entry needs a wire factory, a box entry has none.
    expect(
      (await admin().post("/store/item-names").send({ name: "Cable 99mm", category: "WIRE" })).body.code,
    ).toBe("STORE_FACTORY_REQUIRED");
    expect(
      (
        await admin()
          .post("/store/item-names")
          .send({ name: "Box 9x9", category: "BOX", factoryId: factories.WIRE })
      ).body.code,
    ).toBe("STORE_FACTORY_WRONG_CATEGORY");
    const taken = await admin()
      .post("/store/item-names")
      .send({ name: "cable 10MM", category: "WIRE", factoryId: factories.WIRE });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("STORE_LIST_NAME_TAKEN");
    expect(
      (await admin().post("/store/item-names").send({ name: "Cable 10mm", category: "BOX" })).status,
    ).toBe(201);
    expect((await admin().post("/store/item-names").send({ name: "", category: "BOX" })).status).toBe(400);

    const listed = await as("reader").get("/store/item-names");
    expect(listed.status).toBe(200);
    expect(
      listed.body.data.map((n: { name: string; category: string }) => `${n.category} ${n.name}`),
    ).toEqual(expect.arrayContaining(["WIRE Cable 10mm", "BOX Cable 10mm"]));

    const item = await newItem({ name: "Cable 10mm" });
    expect((await as("keeper").delete(`/store/item-names/${added.body.data.id}`)).status).toBe(403);
    expect((await admin().delete(`/store/item-names/${added.body.data.id}`)).status).toBe(204);
    expect((await admin().delete(`/store/item-names/${added.body.data.id}`)).status).toBe(404);
    expect((await admin().get(`/store/items/${item.id}`)).body.data.name).toBe("Cable 10mm");
    const actions = (
      await q(`SELECT "action" FROM "AuditLog" WHERE "entityId" = $1 ORDER BY "createdAt"`, [
        added.body.data.id,
      ])
    ).rows.map((row: { action: string }) => row.action);
    expect(actions).toEqual(["store_item_name.create", "store_item_name.delete"]);
  });

  it("changes an item of the items list with the same rules as adding it; items already added keep what they had", async () => {
    const entry = await admin()
      .post("/store/item-names")
      .send({ name: "Cable 35mm", category: "WIRE", factoryId: factories.WIRE, unit: "Roll" });
    await admin()
      .post("/store/item-names")
      .send({ name: "Cable 50mm", category: "WIRE", factoryId: factories.WIRE });
    const id = entry.body.data.id;

    expect((await as("reader").patch(`/store/item-names/${id}`).send({ unit: "Set" })).status).toBe(403);
    expect((await admin().patch(`/store/item-names/${id}`).send({})).status).toBe(400);
    const taken = await admin().patch(`/store/item-names/${id}`).send({ name: "cable 50MM" });
    expect(taken.body.code).toBe("STORE_LIST_NAME_TAKEN");

    const renamed = await as("keeper")
      .patch(`/store/item-names/${id}`)
      .send({ name: "Cable 35 mm", unit: "Set" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({
      name: "Cable 35 mm",
      unit: "Set",
      factory: { name: "KWT Wires" },
    });

    // To a box: the factory goes. Back to a wire: one is needed.
    const boxed = await admin().patch(`/store/item-names/${id}`).send({ category: "BOX" });
    expect(boxed.body.data).toMatchObject({ category: "BOX", factory: null });
    expect((await admin().patch(`/store/item-names/${id}`).send({ category: "WIRE" })).body.code).toBe(
      "STORE_FACTORY_REQUIRED",
    );
    expect((await admin().patch(`/store/item-names/${randomUUID()}`).send({ unit: "Set" })).body.code).toBe(
      "STORE_LIST_NAME_NOT_FOUND",
    );
    const actions = (
      await q(`SELECT "action" FROM "AuditLog" WHERE "entityId" = $1 ORDER BY "createdAt"`, [id])
    ).rows.map((row: { action: string }) => row.action);
    expect(actions).toEqual(["store_item_name.create", "store_item_name.update", "store_item_name.update"]);
  });

  it("keeps a factory that an entry of the items list names", async () => {
    const factory = await admin().post("/store/factories").send({ name: "Listed Wires", category: "WIRE" });
    await admin()
      .post("/store/item-names")
      .send({ name: "Cable 120mm", category: "WIRE", factoryId: factory.body.data.id });

    const refused = await admin().delete(`/store/factories/${factory.body.data.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("STORE_FACTORY_IN_USE");
  });

  it("renames a factory, keeping its category and a name unique within it; its items show the new name", async () => {
    const factory = await admin().post("/store/factories").send({ name: "Old Name Wires", category: "WIRE" });
    const id = factory.body.data.id;
    const item = await newItem({ category: "WIRE", factoryId: id });

    expect((await as("reader").patch(`/store/factories/${id}`).send({ name: "X" })).status).toBe(403);
    expect((await admin().patch(`/store/factories/${id}`).send({ name: "" })).status).toBe(400);
    expect((await admin().patch(`/store/factories/${id}`).send({ category: "BOX" })).status).toBe(400);
    expect((await admin().patch(`/store/factories/${id}`).send({ name: "kwt WIRES" })).body.code).toBe(
      "STORE_FACTORY_NAME_TAKEN",
    );

    const renamed = await as("keeper").patch(`/store/factories/${id}`).send({ name: "New Name Wires" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({ name: "New Name Wires", category: "WIRE", itemCount: 1 });
    expect((await admin().get(`/store/items/${item.id}`)).body.data.factory).toMatchObject({
      name: "New Name Wires",
    });
    expect((await admin().patch(`/store/factories/${randomUUID()}`).send({ name: "Y" })).body.code).toBe(
      "STORE_FACTORY_NOT_FOUND",
    );
  });

  it("gives a wire's factory with the item in the pickers and in its movements", async () => {
    const wire = await newItem({ name: "Cable 240mm Red", category: "WIRE", openingQuantity: 3 });
    const gland = await newItem({ name: "Gland 32mm", category: "OTHER", openingQuantity: 3 });

    const options = (await admin().get("/store/items/options")).body.data;
    expect(options.find((o: { id: string }) => o.id === wire.id).factory).toMatchObject({
      name: "KWT Wires",
    });
    expect(options.find((o: { id: string }) => o.id === gland.id).factory).toBeNull();
    const moves = (await admin().get(`/store/movements?itemId=${wire.id}`)).body.data;
    expect(moves[0].item.factory).toMatchObject({ name: "KWT Wires" });
  });

  it("imports the items list from a spreadsheet, checking every row first", async () => {
    const workbook = async (rows: (string | number | null)[][]) => {
      const book = new ExcelJS.Workbook();
      const sheet = book.addWorksheet("Items");
      sheet.addRow(["Item", "Category", "Factory", "Unit"]);
      for (const row of rows) sheet.addRow(row);
      return Buffer.from(await book.xlsx.writeBuffer());
    };
    const upload = (file: Buffer, dryRun = false, who = "admin") =>
      as(who)
        .post(`/store/item-names/import?dryRun=${dryRun}`)
        .set("Idempotency-Key", randomUUID())
        .attach("file", file, {
          filename: "items.xlsx",
          contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
    await admin().post("/store/item-names").send({ name: "Gland 20mm", category: "OTHER" });

    expect((await admin().get("/store/item-names/import/template")).status).toBe(200);
    expect((await upload(await workbook([["X", "Other", null, null]]), false, "keeper")).status).toBe(403);

    const bad = await upload(
      await workbook([
        ["Cable 1.5mm Red", "Wire", null, "Roll"],
        ["Cable 2.5mm Red", "Wire", "Nobody Wires", "Roll"],
        ["Box 4x4", "Box", "KWT Wires", null],
        ["gland 20MM", "Other", null, null],
        ["Tape", "Other", null, null],
        ["tape", "Other", null, null],
      ]),
    );
    expect(bad.status).toBe(422);
    expect(
      bad.body.data.errors.map((e: { row: number; column: string; code: string }) => [
        e.row,
        e.column,
        e.code,
      ]),
    ).toEqual([
      [2, "Factory", "REQUIRED"],
      [3, "Factory", "REFERENCE_NOT_FOUND"],
      [4, "Factory", "INVALID_VALUE"],
      [5, "Item", "DUPLICATE_EXISTING"],
      [7, "Item", "DUPLICATE_IN_FILE"],
    ]);

    const good = await workbook([
      ["Cable 1.5mm Red", "Wire", "gulf wires", "Roll"],
      ["Box 4x4", "Box", null, null],
    ]);
    expect((await upload(good, true)).body.data).toMatchObject({ ok: true, total: 2, imported: 0 });
    const done = await upload(good);
    expect(done.status).toBe(201);
    expect(done.body.data).toMatchObject({ ok: true, imported: 2 });
    const listed = (await admin().get("/store/item-names")).body.data;
    expect(listed.find((n: { name: string }) => n.name === "Cable 1.5mm Red")).toMatchObject({
      category: "WIRE",
      unit: "Roll",
      factory: { name: "Gulf Wires" },
    });
    expect(listed.find((n: { name: string }) => n.name === "Box 4x4")).toMatchObject({
      factory: null,
      unit: "Pcs",
    });
  });

  it("reminds who may read the store, once a day, of an item low in a store, until it is restocked", async () => {
    const item = await newItem({ name: "Cable 300mm Blue", minQuantity: 10, openingQuantity: 4 });
    const silent = { info: () => {}, warn: () => {}, error: () => {} } as never;
    const mailer = () => ({ send: async () => {} }) as never;
    const alerts = new SmallWorksAlertsService(undefined, undefined, undefined, mailer, silent);

    const first = await alerts.run();
    expect(first.raised.storeLowStock).toBeGreaterThanOrEqual(1);
    expect((await alerts.run()).raised.storeLowStock).toBe(0);

    const find = async (who: string) =>
      (await as(who).get("/notifications?limit=100")).body.data.find(
        (n: { entity: { type: string; id: string } }) =>
          n.entity.type === "STORE_ITEM" && n.entity.id === item.id,
      );
    const seen = await find("reader");
    expect(seen).toMatchObject({ kind: "STORE_LOW_STOCK" });
    expect(seen.body.en).toBe("Cable 300mm Blue is low: Mutlaa 4, Khitan 0 (minimum 10 m)");
    expect(await find("none")).toBeUndefined();

    // Restocked in both stores: no longer low anywhere, so the reminder leaves the list.
    await move({ itemId: item.id, kind: "RECEIVE", quantity: 20 });
    await move({ itemId: item.id, warehouseId: stores.K, kind: "RECEIVE", quantity: 20 });
    expect(await find("reader")).toBeUndefined();
  });

  it("counts a whole store in one go: corrects every item that differs, leaves the rest, and refuses a bad sheet", async () => {
    const a = await newItem({ name: "Count A", openingQuantity: 10 });
    const b = await newItem({ name: "Count B", openingQuantity: 5 });
    const c = await newItem({ name: "Count C", category: "OTHER" });
    const count = (body: object, who = "admin") => as(who).post("/store/counts").send(body);

    expect(
      (await count({ warehouseId: stores.M, lines: [{ itemId: a.id, counted: 1 }] }, "reader")).status,
    ).toBe(403);
    expect((await count({ warehouseId: stores.M, lines: [] })).status).toBe(400);
    expect(
      (
        await count({
          warehouseId: stores.M,
          lines: [
            { itemId: a.id, counted: 1 },
            { itemId: a.id, counted: 2 },
          ],
        })
      ).status,
    ).toBe(400);

    const done = await count(
      {
        warehouseId: stores.M,
        note: "November count",
        lines: [
          { itemId: a.id, counted: 8 },
          { itemId: b.id, counted: 5 },
          { itemId: c.id, counted: 3 },
        ],
      },
      "keeper",
    );
    expect(done.status).toBe(201);
    expect(done.body.data).toEqual({ adjusted: 2, unchanged: 1 });
    expect([await stockOf(a.id), await stockOf(b.id), await stockOf(c.id)]).toEqual([8, 5, 3]);
    const moves = (await admin().get(`/store/movements?itemId=${a.id}`)).body.data;
    expect(moves[0]).toMatchObject({ kind: "ADJUST", change: -2, note: "November count" });
    // Khitan was not counted: nothing changed there.
    expect(await stockOf(a.id, "K")).toBe(0);

    // One line that cannot be saved (an item that does not exist) saves nothing.
    const refused = await count({
      warehouseId: stores.M,
      lines: [
        { itemId: a.id, counted: 1 },
        { itemId: randomUUID(), counted: 1 },
      ],
    });
    expect(refused.status).toBe(404);
    expect(await stockOf(a.id)).toBe(8);
  });

  it("prices an item, values its stock and each movement at the price it was made at, and adds up a villa's issues", async () => {
    const villa = await newVilla();
    const item = await newItem({ name: "Priced Cable", unitPriceMinor: 1500, openingQuantity: 10 });
    expect(item).toMatchObject({ unitPriceMinor: 1500, valueMinor: 15000 });
    expect(
      (
        await admin()
          .post("/store/items")
          .send({ name: "Bad price", category: "OTHER", unit: "Pcs", unitPriceMinor: -1 })
      ).status,
    ).toBe(400);

    const issue = await move({ itemId: item.id, kind: "ISSUE", quantity: 2, villaId: villa });
    expect(issue.body.data).toMatchObject({ unitPriceMinor: 1500, valueMinor: 3000 });

    // A new price values the stock from now on; the issue keeps the price it was made at.
    await admin().patch(`/store/items/${item.id}`).send({ unitPriceMinor: 2000 });
    await move({ itemId: item.id, kind: "ISSUE", quantity: 1, villaId: villa });
    const value = await admin().get(`/store/villas/${villa}/value`);
    expect(value.body.data).toEqual({ valueMinor: 5000, unpriced: 0 });
    expect((await as("none").get(`/store/villas/${villa}/value`)).status).toBe(403);

    const listed = await admin().get(`/store/items?warehouseId=${stores.M}&search=Priced`);
    expect(listed.body.data[0]).toMatchObject({ quantity: 7, valueMinor: 14000 });
    expect(listed.body.summary.valueMinor).toBeGreaterThanOrEqual(14000);
  });
});
