import { prisma } from "../../../core/database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";

export type Db = Prisma.TransactionClient;

const select = {
  id: true,
  text: true,
  createdAt: true,
  updatedAt: true,
  villa: { select: { id: true, villaNumber: true } },
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.VillaNoteSelect;

export type VillaNoteRow = Prisma.VillaNoteGetPayload<{ select: typeof select }>;

export class VillaNotesRepository {
  transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    return prisma.$transaction(work);
  }

  // The villa scope applies: a villa the caller may not see does not exist for it.
  async villaExists(id: string, db: Db = prisma): Promise<boolean> {
    return (await db.villa.findUnique({ where: { id }, select: { id: true } })) !== null;
  }

  // The newest first; `id` breaks ties.
  listByVilla(villaId: string, db: Db = prisma): Promise<VillaNoteRow[]> {
    return db.villaNote.findMany({
      where: { villaId },
      select,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    });
  }

  findById(id: string, db: Db = prisma): Promise<VillaNoteRow | null> {
    return db.villaNote.findUnique({ where: { id }, select });
  }

  create(
    data: { villaId: string; text: string; createdById: string },
    db: Db = prisma,
  ): Promise<VillaNoteRow> {
    return db.villaNote.create({ data, select });
  }

  update(id: string, text: string, db: Db = prisma): Promise<VillaNoteRow> {
    return db.villaNote.update({ where: { id }, data: { text }, select });
  }

  async delete(id: string, db: Db = prisma): Promise<void> {
    await db.villaNote.delete({ where: { id } });
  }
}
