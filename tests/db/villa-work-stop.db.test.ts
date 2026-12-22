import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openScratch, type ScratchDatabase } from "./scratch.js";
import { scratchHolder } from "./scratch-prisma.js";

// Stopping the work on a villa on a real PostgreSQL (scratch schema): while it is stopped the database refuses new or
// changed work and payments on it (the villa_work_stopped_guard trigger), the API answers those with a 409 that names
// the villa, the Monthly Payments neither pay it nor count it in a contractor's dues, and its notes stay open. Started
// again, everything works as before.

const RUN = process.env.ASICO_DB_TESTS === "1";

vi.mock(
  "../../src/core/database/prisma.js",
  async () => (await import("./scratch-prisma.js")).scratchPrismaModule,
);

import { AppError } from "../../src/core/errors/AppError.js";
import { errorHandler } from "../../src/core/errors/errorHandler.js";
import { stoppedVillaOf } from "../../src/core/errors/villaWorkStopped.js";
import { MonthlyProgressRepository } from "../../src/modules/monthly-progress/repository/monthly-progress.repository.js";
import { MonthlyProgressService } from "../../src/modules/monthly-progress/service/monthly-progress.service.js";
import { OpenWorksRepository } from "../../src/modules/open-works/repository/open-works.repository.js";
import { OpenWorksService } from "../../src/modules/open-works/service/open-works.service.js";
import { VillasService } from "../../src/modules/villas/service/villas.service.js";

const ctx = { locale: "en", requestId: "db-test", ip: "127.0.0.1", userAgent: "vitest" } as never;
const admin = { id: "admin", role: "ADMIN" } as never;
const PH = "00000000-0000-4000-8000-0000000000c3";
const PH2 = "00000000-0000-4000-8000-0000000000c4";

// What the API answers for an error, through the real error handler.
function answerOf(err: unknown): { status: number; body: { code: string; message: string } } {
  let status = 0;
  let body = { code: "", message: "" };
  const res = {
    headersSent: false,
    setHeader: () => undefined,
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: { code: string; message: string }) {
      body = payload;
      return this;
    },
  };
  errorHandler(
    err,
    { locale: "en", requestId: "r", method: "POST", path: "/x" } as never,
    res as never,
    () => {},
  );
  return { status, body };
}

describe.skipIf(!RUN)("stopping a villa's work on a real database (scratch schema)", () => {
  let scratch: ScratchDatabase;
  const q = (text: string, values?: unknown[]) => scratch.q(text, values);
  const villas = new VillasService();
  const works = new OpenWorksService(new OpenWorksRepository());
  const payments = new MonthlyProgressService(new MonthlyProgressRepository());
  // A done open work of the villa under a phase (one open work a phase).
  const newWork = (elecPhaseId: string) =>
    works.create(admin, { villaId: "v1", elecPhaseId, progress: 100, status: "DONE" } as never, ctx);

  beforeAll(async () => {
    scratch = await openScratch("scratchworkstop", 3);
    scratchHolder.client = scratch.prisma as unknown as Record<string | symbol, unknown>;
    await q(
      `INSERT INTO "User" ("id","name","email","passwordHash","role","isActive","updatedAt") VALUES ('admin','Root','a@x.test','x','ADMIN',true,now())`,
    );
    await q(`INSERT INTO "CivilEngineer" ("id","name","phone","updatedAt") VALUES ('eng','Eng','012',now())`);
    await q(`INSERT INTO "Area" ("id","name","city","updatedAt") VALUES ('area','Sabah','Kuwait',now())`);
    await q(
      `INSERT INTO "Contractor" ("id","name","phone","status","updatedAt") VALUES ('c1','Nile Builders','0100','ACTIVE',now())`,
    );
    await q(`UPDATE "ElecPhase" SET "status" = 'INACTIVE'`);
    await q(
      `INSERT INTO "ElecPhase" ("id","name","sortOrder","progressRatio","status","updatedAt") VALUES
       ('${PH}','Stop A',901,60,'ACTIVE',now()), ('${PH2}','Stop B',902,40,'ACTIVE',now())`,
    );
    await q(
      `INSERT INTO "Villa" ("id","villaNumber","block","plot","civilEngineerId","createdById","areaId","contractorId","updatedAt") VALUES
       ('v1','V-1','B1','1','eng','admin','area','c1',now())`,
    );
    await q(
      `INSERT INTO "VillaFinance" ("villaId","workOrderMinor","updatedAt") VALUES ('v1',10000000,now())`,
    );
    // Phase A is done before the villa is stopped: its contractor is owed for it.
    await newWork(PH);
  }, 180_000);

  afterAll(async () => {
    await scratch?.dispose();
  });

  it("stops the villa with a reason, and refuses a second stop", async () => {
    const stopped = await villas.stopWork(admin, "v1", { reason: "The owner has not paid" }, ctx);
    expect(stopped.workStop).toMatchObject({
      reason: "The owner has not paid",
      by: { id: "admin", name: "Root" },
    });
    await expect(villas.stopWork(admin, "v1", { reason: "Again" }, ctx)).rejects.toMatchObject({
      code: "VILLA_ALREADY_WORK_STOPPED",
    });
    const { rows } = await q(
      `SELECT "action" FROM "AuditLog" WHERE "entityId" = 'v1' AND "action" = 'villa.work_stop'`,
    );
    expect(rows).toHaveLength(1);
  });

  it("refuses new work on it, and the API answers 409 VILLA_WORK_STOPPED naming the villa", async () => {
    const err = await newWork(PH2).catch((e: unknown) => e);
    expect(err).toBeTruthy();
    expect(stoppedVillaOf(err)).toBe("V-1");
    const answer = answerOf(err);
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe("VILLA_WORK_STOPPED");
    expect(answer.body.message).toContain("V-1");
  });

  it("refuses payments and variation orders on it in the database, and keeps its notes open", async () => {
    await expect(
      q(
        `INSERT INTO "VariationOrder" ("id","villaId","voNumber","amountMinor","dateAdded","updatedAt") VALUES ('vo','v1','VO-1',1,'2026-11-15',now())`,
      ),
    ).rejects.toThrow(/VILLA_WORK_STOPPED:V-1/);
    await expect(
      q(
        `INSERT INTO "ProgressPayment" ("id","villaId","ratioTenths","amountMinor","workOrderMinor","paidById") VALUES ('pp','v1',500,1,1,'admin')`,
      ),
    ).rejects.toThrow(/VILLA_WORK_STOPPED:V-1/);
    await q(
      `INSERT INTO "VillaNote" ("id","villaId","text","createdById","updatedAt") VALUES ('n1','v1','Waiting for the owner','admin',now())`,
    );
  });

  it("shows it stopped in the Monthly Payments, refuses to pay it, and leaves it out of the contractor's dues", async () => {
    const list = await payments.list({ page: 1, limit: 20 } as never);
    const item = list.items.find((row) => row.villa.id === "v1")!;
    expect(item.workStopped).toBe(true);
    expect(item.dueMinor).toBeGreaterThan(0);
    expect(list.summary.contractors).toEqual([]);

    const byMonth = await payments.owedByMonth({} as never);
    const rows = byMonth.months.flatMap((month) => month.rows);
    expect(rows.every((row) => row.workStopped && !row.payableNow)).toBe(true);

    const err = await payments.pay(admin, "v1", ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 409, code: "VILLA_WORK_STOPPED" });
    await expect(payments.payContractor(admin, "c1", ctx)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("works again once started: new work and the payment go through", async () => {
    const resumed = await villas.resumeWork(admin, "v1", ctx);
    expect(resumed.workStop).toBeNull();
    await expect(villas.resumeWork(admin, "v1", ctx)).rejects.toMatchObject({
      code: "VILLA_NOT_WORK_STOPPED",
    });
    await newWork(PH2);
    const paid = await payments.pay(admin, "v1", ctx);
    expect(paid.amountMinor).toBeGreaterThan(0);
  });
});
