import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openScratch, type ScratchDatabase } from "./scratch.js";
import { scratchHolder } from "./scratch-prisma.js";

// The important notes of a villa on a real PostgreSQL (a scratch schema), through the real app on a real HTTP port: who may
// read and change them, the audit, the order, the villa scope of an electrical engineer, and what happens when the villa
// or the user who wrote a note is deleted.

const RUN = process.env.ASICO_DB_TESTS === "1";

vi.mock(
  "../../src/core/database/prisma.js",
  async () => (await import("./scratch-prisma.js")).scratchPrismaModule,
);

import { createApp } from "../../src/app.js";
import { withVillaScope } from "../../src/core/scope/villa-scope.js";
import { signAccessToken } from "../../src/core/security/jwt.js";

describe.skipIf(!RUN)("villa important notes on a real database (real HTTP, scratch schema)", () => {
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
  async function newVilla(engineer: string | null = null): Promise<string> {
    seq += 1;
    const id = randomUUID();
    await q(
      `INSERT INTO "Villa" ("id","villaNumber","block","plot","civilEngineerId","electricalEngineerId","createdById","areaId","updatedAt")
       VALUES ($1, $2, 'B', $3, 'eng', $4, 'admin', 'area', now())`,
      [id, `N-${seq}`, String(seq), engineer],
    );
    return id;
  }

  beforeAll(async () => {
    scratch = await openScratch("scratchvillanotes", 3);
    // The client the app uses: every model query carries the villa scope.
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
      `INSERT INTO "Permission" ("id","code") VALUES (gen_random_uuid()::text,'villas:detail'), (gen_random_uuid()::text,'villas:update') ON CONFLICT ("code") DO NOTHING`,
    );
    await q(
      `INSERT INTO "UserPermission" ("userId","permissionId")
       SELECT 'viewer', "id" FROM "Permission" WHERE "code" = 'villas:detail'
       UNION ALL SELECT 'editor', "id" FROM "Permission" WHERE "code" IN ('villas:detail','villas:update')
       UNION ALL SELECT 'elec', "id" FROM "Permission" WHERE "code" IN ('villas:detail','villas:update')`,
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

  it("reads with villas:detail and changes with villas:update", async () => {
    const villa = await newVilla();
    expect((await as(null).get(`/villas/${villa}/notes`)).status).toBe(401);
    expect((await as("none").get(`/villas/${villa}/notes`)).status).toBe(403);
    expect((await as("viewer").get(`/villas/${villa}/notes`)).status).toBe(200);
    expect((await as("viewer").post(`/villas/${villa}/notes`).send({ text: "x" })).status).toBe(403);
    const created = await as("editor").post(`/villas/${villa}/notes`).send({ text: "Keep the gate locked" });
    expect(created.status).toBe(201);
    expect(
      (await as("viewer").patch(`/villa-notes/${created.body.data.id}`).send({ text: "y" })).status,
    ).toBe(403);
    expect((await as("viewer").delete(`/villa-notes/${created.body.data.id}`)).status).toBe(403);
  });

  it("adds, lists the newest first, edits and deletes a note, each audited", async () => {
    const villa = await newVilla();
    const first = await as("admin").post(`/villas/${villa}/notes`).send({ text: "  Owner travels in May  " });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({
      villaId: villa,
      text: "Owner travels in May",
      createdBy: { id: "admin", name: "Root" },
    });
    await new Promise((done) => setTimeout(done, 5));
    const second = await as("editor").post(`/villas/${villa}/notes`).send({ text: "Call before visiting" });

    const list = await as("viewer").get(`/villas/${villa}/notes`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((note: { text: string }) => note.text)).toEqual([
      "Call before visiting",
      "Owner travels in May",
    ]);

    const edited = await as("editor")
      .patch(`/villa-notes/${first.body.data.id}`)
      .send({ text: "Owner travels in June" });
    expect(edited.status).toBe(200);
    expect(edited.body.data.text).toBe("Owner travels in June");

    expect((await as("editor").delete(`/villa-notes/${second.body.data.id}`)).status).toBe(204);
    expect((await as("editor").delete(`/villa-notes/${second.body.data.id}`)).status).toBe(404);
    expect((await as("viewer").get(`/villas/${villa}/notes`)).body.data).toHaveLength(1);

    const actions = (
      await q(
        `SELECT "action" FROM "AuditLog" WHERE "entity" = 'VillaNote' AND "entityId" = ANY($1) ORDER BY "createdAt"`,
        [[first.body.data.id, second.body.data.id]],
      )
    ).rows.map((row) => row.action);
    expect(actions).toEqual([
      "villa_note.create",
      "villa_note.create",
      "villa_note.update",
      "villa_note.delete",
    ]);
  });

  it("refuses an empty or too long text, and a villa or a note that does not exist", async () => {
    const villa = await newVilla();
    expect((await as("admin").post(`/villas/${villa}/notes`).send({ text: "   " })).status).toBe(400);
    expect(
      (
        await as("admin")
          .post(`/villas/${villa}/notes`)
          .send({ text: "x".repeat(2001) })
      ).status,
    ).toBe(400);
    const missing = randomUUID();
    expect((await as("admin").get(`/villas/${missing}/notes`)).body.code).toBe("VILLA_NOT_FOUND");
    expect((await as("admin").post(`/villas/${missing}/notes`).send({ text: "x" })).body.code).toBe(
      "VILLA_NOT_FOUND",
    );
    const gone = await as("admin").patch(`/villa-notes/${missing}`).send({ text: "x" });
    expect(gone.status).toBe(404);
    expect(gone.body.code).toBe("VILLA_NOTE_NOT_FOUND");
  });

  it("keeps an electrical engineer to its own villas", async () => {
    const own = await newVilla("ee");
    const other = await newVilla();
    const note = await as("admin").post(`/villas/${other}/notes`).send({ text: "Not yours" });

    expect((await as("elec").post(`/villas/${own}/notes`).send({ text: "Mine" })).status).toBe(201);
    expect((await as("elec").get(`/villas/${other}/notes`)).status).toBe(404);
    expect((await as("elec").post(`/villas/${other}/notes`).send({ text: "x" })).status).toBe(404);
    expect((await as("elec").patch(`/villa-notes/${note.body.data.id}`).send({ text: "x" })).status).toBe(
      404,
    );
    expect((await as("elec").delete(`/villa-notes/${note.body.data.id}`)).status).toBe(404);
  });

  it("goes with its villa, and keeps its text when the user who wrote it is deleted", async () => {
    const villa = await newVilla();
    // The writer's link is SET NULL, the villa's CASCADE.
    const rules = (
      await q(
        `SELECT conname, confdeltype FROM pg_constraint WHERE conrelid = '"VillaNote"'::regclass AND contype = 'f' ORDER BY conname`,
      )
    ).rows;
    expect(rules).toEqual([
      { conname: "VillaNote_createdById_fkey", confdeltype: "n" },
      { conname: "VillaNote_villaId_fkey", confdeltype: "c" },
    ]);
    const note = await as("editor").post(`/villas/${villa}/notes`).send({ text: "Written by someone gone" });
    await q(`UPDATE "VillaNote" SET "createdById" = NULL WHERE "id" = $1`, [note.body.data.id]);
    expect((await as("admin").get(`/villas/${villa}/notes`)).body.data[0]).toMatchObject({
      text: "Written by someone gone",
      createdBy: null,
    });

    await q(`DELETE FROM "Villa" WHERE "id" = $1`, [villa]);
    expect((await q(`SELECT 1 FROM "VillaNote" WHERE "id" = $1`, [note.body.data.id])).rowCount).toBe(0);
  });
});
