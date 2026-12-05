import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openScratch, type ScratchDatabase } from "./scratch.js";
import { scratchHolder } from "./scratch-prisma.js";

// The team's to-dos on a real PostgreSQL (a scratch schema), through the real app on a real HTTP port: who may read and
// change them, the open and done lists, overdue, the audit, the version check, and what happens when the villa or the
// user who wrote one is deleted.

const RUN = process.env.ASICO_DB_TESTS === "1";

vi.mock(
  "../../src/core/database/prisma.js",
  async () => (await import("./scratch-prisma.js")).scratchPrismaModule,
);

import { createApp } from "../../src/app.js";
import { withVillaScope } from "../../src/core/scope/villa-scope.js";
import { signAccessToken } from "../../src/core/security/jwt.js";
import { DashboardRepository } from "../../src/modules/dashboard/repository/dashboard.repository.js";
import { SmallWorksAlertsRepository } from "../../src/modules/notifications/repository/small-works-alerts.repository.js";

type Todo = { id: string; text: string; done: boolean; overdue: boolean; version: number };

describe.skipIf(!RUN)("to-dos on a real database (real HTTP, scratch schema)", () => {
  let scratch: ScratchDatabase;
  let server: http.Server;
  let base: string;
  const tokens: Record<string, string> = {};
  const q = (text: string, values?: unknown[]) => scratch.q(text, values);

  const as = (who: string | null) => {
    const agent = request(base);
    const auth = (r: request.Test) => (who ? r.set("Authorization", `Bearer ${tokens[who]}`) : r);
    return {
      get: (path: string) => auth(agent.get(`/api/v1${path}`)),
      post: (path: string) => auth(agent.post(`/api/v1${path}`)),
      patch: (path: string) => auth(agent.patch(`/api/v1${path}`)),
      delete: (path: string) => auth(agent.delete(`/api/v1${path}`)),
    };
  };

  let seq = 0;
  async function newVilla(): Promise<string> {
    seq += 1;
    const id = randomUUID();
    await q(
      `INSERT INTO "Villa" ("id","villaNumber","block","plot","civilEngineerId","createdById","areaId","updatedAt")
       VALUES ($1, $2, 'B', $3, 'eng', 'admin', 'area', now())`,
      [id, `T-${seq}`, String(seq)],
    );
    return id;
  }

  const titles = (items: Todo[]) => items.map((todo) => todo.text);

  beforeAll(async () => {
    scratch = await openScratch("scratchtodos", 3);
    scratchHolder.client = withVillaScope(scratch.prisma as never) as unknown as Record<
      string | symbol,
      unknown
    >;
    await q(
      `INSERT INTO "User" ("id","name","email","passwordHash","role","isActive","updatedAt") VALUES
       ('admin','Root','a@x.test','x','ADMIN',true,now()),
       ('viewer','Viewer','v@x.test','x','EMPLOYEE',true,now()),
       ('editor','Editor','e@x.test','x','EMPLOYEE',true,now()),
       ('elec','Elec','el@x.test','x','EMPLOYEE',true,now()),
       ('none','Nobody','n@x.test','x','EMPLOYEE',true,now())`,
    );
    await q(
      `INSERT INTO "UserPermission" ("userId","permissionId")
       SELECT 'viewer', "id" FROM "Permission" WHERE "code" = 'todos:read'
       UNION ALL SELECT 'editor', "id" FROM "Permission" WHERE "code" LIKE 'todos:%'
       UNION ALL SELECT 'elec', "id" FROM "Permission" WHERE "code" LIKE 'todos:%'`,
    );
    await q(`INSERT INTO "CivilEngineer" ("id","name","phone","updatedAt") VALUES ('eng','Eng','012',now())`);
    await q(
      `INSERT INTO "ElectricalEngineer" ("id","name","phone","userId","updatedAt") VALUES ('ee','Elec Eng','013','elec',now())`,
    );
    await q(`INSERT INTO "Area" ("id","name","city","updatedAt") VALUES ('area','Sabah','Kuwait',now())`);
    for (const id of ["admin", "viewer", "editor", "elec", "none"]) {
      tokens[id] = await signAccessToken({ id, role: id === "admin" ? "ADMIN" : "EMPLOYEE" });
    }
    server = http.createServer(createApp()).listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((done) => server?.close(() => done()));
    await scratch?.dispose();
  });

  it("the migration adds the four to-do permissions", async () => {
    const codes = (await q(`SELECT "code" FROM "Permission" WHERE "code" LIKE 'todos:%' ORDER BY "code"`))
      .rows;
    expect(codes.map((row) => row.code)).toEqual([
      "todos:create",
      "todos:delete",
      "todos:read",
      "todos:update",
    ]);
  });

  it("reads with todos:read, changes with the other codes, and never lets an electrical engineer in", async () => {
    expect((await as(null).get("/todos")).status).toBe(401);
    expect((await as("none").get("/todos")).status).toBe(403);
    expect((await as("viewer").get("/todos")).status).toBe(200);
    expect((await as("viewer").post("/todos").send({ text: "x" })).status).toBe(403);
    expect((await as("elec").get("/todos")).status).toBe(403);
    expect((await as("elec").post("/todos").send({ text: "x" })).status).toBe(403);
    const created = await as("editor").post("/todos").send({ text: "Order cables" });
    expect(created.status).toBe(201);
    expect((await as("viewer").patch(`/todos/${created.body.data.id}`).send({ done: true })).status).toBe(
      403,
    );
    expect((await as("viewer").delete(`/todos/${created.body.data.id}`)).status).toBe(403);
  });

  it("adds a to-do with a villa, a due date, and a priority, and defaults the priority", async () => {
    const villa = await newVilla();
    const full = await as("admin").post("/todos").send({
      text: "  Call the owner  ",
      villaId: villa,
      dueDate: "2030-01-15",
      priority: "HIGH",
    });
    expect(full.status).toBe(201);
    expect(full.body.data).toMatchObject({
      text: "Call the owner",
      villa: { id: villa },
      dueDate: "2030-01-15",
      priority: "HIGH",
      done: false,
      doneAt: null,
      overdue: false,
      createdBy: { id: "admin", name: "Root" },
      version: 1,
    });
    const bare = await as("admin").post("/todos").send({ text: "General" });
    expect(bare.body.data).toMatchObject({ villa: null, dueDate: null, priority: "MEDIUM" });
  });

  it("refuses a bad text, priority, villa or field, and answers TODO_NOT_FOUND", async () => {
    expect((await as("admin").post("/todos").send({ text: "   " })).status).toBe(400);
    expect(
      (
        await as("admin")
          .post("/todos")
          .send({ text: "x".repeat(4001) })
      ).status,
    ).toBe(400);
    expect((await as("admin").post("/todos").send({ text: "x", priority: "URGENT" })).status).toBe(400);
    expect((await as("admin").post("/todos").send({ text: "x", extra: 1 })).status).toBe(400);
    expect((await as("admin").post("/todos").send({ text: "x", dueDate: "2030-02-30" })).status).toBe(400);
    const noVilla = await as("admin").post("/todos").send({ text: "x", villaId: randomUUID() });
    expect(noVilla.status).toBe(404);
    expect(noVilla.body.code).toBe("VILLA_NOT_FOUND");
    const gone = await as("admin").get(`/todos/${randomUUID()}`);
    expect(gone.status).toBe(404);
    expect(gone.body.code).toBe("TODO_NOT_FOUND");
    const created = await as("admin").post("/todos").send({ text: "Nothing to change" });
    expect((await as("admin").patch(`/todos/${created.body.data.id}`).send({})).status).toBe(400);
  });

  it("checks a to-do as done and back, moving it between the open and done lists, each audited", async () => {
    const villa = await newVilla();
    const todo = (await as("editor").post("/todos").send({ text: "Fix the meter", villaId: villa })).body
      .data as Todo;

    const done = await as("editor").patch(`/todos/${todo.id}`).send({ done: true });
    expect(done.status).toBe(200);
    expect(done.body.data.done).toBe(true);
    expect(done.body.data.doneAt).toEqual(expect.any(String));
    const doneList = (await as("viewer").get(`/todos?done=true&villaId=${villa}`)).body.data as Todo[];
    expect(titles(doneList)).toEqual(["Fix the meter"]);
    expect((await as("viewer").get(`/todos?done=false&villaId=${villa}`)).body.data).toEqual([]);

    const undone = await as("editor").patch(`/todos/${todo.id}`).send({ done: false });
    expect(undone.body.data).toMatchObject({ done: false, doneAt: null });
    expect(titles((await as("viewer").get(`/todos?done=false&villaId=${villa}`)).body.data)).toEqual([
      "Fix the meter",
    ]);

    await as("editor").patch(`/todos/${todo.id}`).send({ text: "Fix the meter today" });
    expect((await as("editor").delete(`/todos/${todo.id}`)).status).toBe(204);
    expect((await as("editor").delete(`/todos/${todo.id}`)).status).toBe(404);

    const actions = (
      await q(
        `SELECT "action" FROM "AuditLog" WHERE "entity" = 'Todo' AND "entityId" = $1 ORDER BY "createdAt"`,
        [todo.id],
      )
    ).rows.map((row) => row.action);
    expect(actions).toEqual(["todo.create", "todo.done", "todo.done_undo", "todo.update", "todo.delete"]);
  });

  it("marks the open ones past their due day as overdue, lists the soonest due first, and filters", async () => {
    const villa = await newVilla();
    const add = async (title: string, dueDate: string | null, priority = "MEDIUM") =>
      (await as("admin").post("/todos").send({ text: title, villaId: villa, dueDate, priority })).body
        .data as Todo;
    const late = await add("Late", "2020-01-01", "LOW");
    await add("Later", "2099-06-01", "HIGH");
    await add("Soon", "2099-01-01");
    await add("Whenever", null);
    const lateDone = await add("Late but done", "2020-02-01");
    await as("admin").patch(`/todos/${lateDone.id}`).send({ done: true });

    const open = (await as("viewer").get(`/todos?done=false&villaId=${villa}`)).body.data as Todo[];
    expect(titles(open)).toEqual(["Late", "Soon", "Later", "Whenever"]);
    expect(open.find((todo) => todo.id === late.id)!.overdue).toBe(true);
    expect(open.filter((todo) => todo.overdue)).toHaveLength(1);

    expect(titles((await as("viewer").get(`/todos?villaId=${villa}&overdue=true`)).body.data)).toEqual([
      "Late",
    ]);
    expect(titles((await as("viewer").get(`/todos?villaId=${villa}&priority=HIGH`)).body.data)).toEqual([
      "Later",
    ]);
    expect(titles((await as("viewer").get(`/todos?villaId=${villa}&search=whene`)).body.data)).toEqual([
      "Whenever",
    ]);
    expect((await as("viewer").get(`/todos?sort=bogus`)).status).toBe(400);
  });

  it("refuses a stale version", async () => {
    const todo = (await as("admin").post("/todos").send({ text: "Versioned" })).body.data as Todo;
    const first = await as("admin")
      .patch(`/todos/${todo.id}`)
      .set("If-Match", '"1"')
      .send({ priority: "LOW" });
    expect(first.status).toBe(200);
    const stale = await as("admin")
      .patch(`/todos/${todo.id}`)
      .set("If-Match", '"1"')
      .send({ priority: "HIGH" });
    expect(stale.status).toBe(409);
    expect((await as("admin").delete(`/todos/${todo.id}`).set("If-Match", '"1"')).status).toBe(409);
  });

  it("goes with its villa, and stays when the user who wrote it is deleted", async () => {
    const rules = (
      await q(
        `SELECT conname, confdeltype FROM pg_constraint WHERE conrelid = '"Todo"'::regclass AND contype = 'f' ORDER BY conname`,
      )
    ).rows;
    expect(rules).toEqual([
      { conname: "Todo_createdById_fkey", confdeltype: "n" },
      { conname: "Todo_villaId_fkey", confdeltype: "c" },
    ]);
    const villa = await newVilla();
    const todo = (await as("editor").post("/todos").send({ text: "Orphan", villaId: villa })).body
      .data as Todo;
    await q(`UPDATE "Todo" SET "createdById" = NULL WHERE "id" = $1`, [todo.id]);
    expect((await as("admin").get(`/todos/${todo.id}`)).body.data.createdBy).toBeNull();
    await q(`DELETE FROM "Villa" WHERE "id" = $1`, [villa]);
    expect((await q(`SELECT 1 FROM "Todo" WHERE "id" = $1`, [todo.id])).rowCount).toBe(0);
  });
  it("reminds the open overdue to-dos once a day, to who may read to-dos but not to an electrical engineer, and counts them", async () => {
    const alerts = new SmallWorksAlertsRepository();
    const db = scratch.prisma as never;
    const today = "2030-06-10";
    // Only the to-dos made here are past 2030-06-10's day before: the others are due long after or long before.
    const villa = await newVilla();
    const add = async (text: string, dueDate: string | null, villaId: string | null = villa) =>
      (await as("admin").post("/todos").send({ text, villaId, dueDate })).body.data as Todo;
    const late = await add("Late with a villa", "2030-06-01");
    const general = await add("Late and general", "2030-06-09", null);
    await add("Due today", "2030-06-10");
    const doneLate = await add("Late but done", "2030-06-02");
    await as("admin").patch(`/todos/${doneLate.id}`).send({ done: true });

    const due = (await alerts.findTodosToRemind(today, db)).filter((one) =>
      [late.id, general.id, doneLate.id].includes(one.id),
    );
    expect(due.map((one) => [one.id, one.villaNumber])).toEqual([
      [late.id, expect.stringMatching(/^T-/)],
      [general.id, "-"],
    ]);

    const recipients = await alerts.recipientIds(db, "todos:read", true);
    expect(recipients).toEqual(expect.arrayContaining(["admin", "viewer", "editor"]));
    expect(recipients).not.toContain("elec");
    expect(recipients).not.toContain("none");

    expect(await alerts.createTodoNotifications(due, today, recipients, db)).toBe(2);
    // The same day again: nothing new.
    const again = (await alerts.findTodosToRemind(today, db)).filter((one) =>
      [late.id, general.id].includes(one.id),
    );
    expect(again).toEqual([]);
    const saved = (
      await q(`SELECT "data" FROM "Notification" WHERE "todoId" = $1 AND "kind" = 'TODO_OVERDUE'`, [
        general.id,
      ])
    ).rows[0].data;
    expect(saved).toEqual({
      villaNumber: "-",
      description: "Late and general",
      contractorName: "-",
      endDate: "2030-06-09",
    });

    const counts = await new DashboardRepository().todoCounters(today, db);
    const expected = (
      await q(
        `SELECT count(*) FILTER (WHERE "doneAt" IS NULL) AS open,
                count(*) FILTER (WHERE "doneAt" IS NULL AND "dueDate" < '2030-06-10') AS overdue,
                count(*) FILTER (WHERE "doneAt" IS NOT NULL) AS done FROM "Todo"`,
      )
    ).rows[0];
    expect(counts).toEqual({
      open: BigInt(expected.open),
      overdue: BigInt(expected.overdue),
      done: BigInt(expected.done),
    });
    expect(Number(counts.overdue)).toBeGreaterThanOrEqual(2);
  });
});
