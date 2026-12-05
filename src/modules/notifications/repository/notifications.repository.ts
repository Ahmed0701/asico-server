import { prisma } from "../../../core/database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";

export type Db = Prisma.TransactionClient;

const select = {
  readAt: true,
  createdAt: true,
  notification: {
    select: {
      id: true,
      kind: true,
      data: true,
      smallWork: { select: { id: true, villaId: true } },
      workItem: { select: { id: true, villaId: true } },
      ownerNote: { select: { id: true, villaId: true } },
      foremanMission: { select: { id: true, villaId: true } },
      payment: { select: { id: true, villaId: true } },
      storeItem: { select: { id: true } },
      todo: { select: { id: true, villaId: true } },
    },
  },
} satisfies Prisma.NotificationRecipientSelect;

export type RecipientRow = Prisma.NotificationRecipientGetPayload<{ select: typeof select }>;

// A notification whose subject is finished leaves the list and the unread count: a small work or an open work that is done,
// an owner note, a foreman mission or a to-do marked done, a payment paid, a store item no longer low in any store (or inactive). It is
// hidden, not deleted, so reopening the subject brings it back. `lowItemIds`: the store items low right now.
const stillOpen = (lowItemIds: readonly string[]): Prisma.NotificationRecipientWhereInput => ({
  notification: {
    NOT: {
      OR: [
        { smallWork: { is: { status: "DONE" } } },
        { workItem: { is: { status: "DONE" } } },
        { ownerNote: { is: { doneAt: { not: null } } } },
        { foremanMission: { is: { doneAt: { not: null } } } },
        { payment: { is: { status: "PAID" } } },
        { todo: { is: { doneAt: { not: null } } } },
        { AND: [{ storeItemId: { not: null } }, { storeItemId: { notIn: [...lowItemIds] } }] },
      ],
    },
  },
});

// The active store items at or below their minimum in some store (a store with none of an item counts as zero).
async function lowStoreItemIds(db: Db): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT i."id" FROM "StoreItem" i
    CROSS JOIN "StoreWarehouse" w
    LEFT JOIN "StoreStock" st ON st."itemId" = i."id" AND st."warehouseId" = w."id"
    WHERE i."active" AND i."minQuantity" IS NOT NULL AND COALESCE(st."quantity", 0) <= i."minQuantity"
    GROUP BY i."id"`;
  return rows.map((row) => row.id);
}

// A user's own notifications: every query is scoped by the user, so nobody reads or marks another user's.
export class NotificationsRepository {
  async list(
    userId: string,
    { unread, skip, take }: { unread: boolean; skip: number; take: number },
    db: Db = prisma,
  ): Promise<{ rows: RecipientRow[]; total: number; unreadCount: number }> {
    const open = stillOpen(await lowStoreItemIds(db));
    const where: Prisma.NotificationRecipientWhereInput = {
      userId,
      ...(unread ? { readAt: null } : {}),
      ...open,
    };
    const [rows, total, unreadCount] = await Promise.all([
      db.notificationRecipient.findMany({
        where,
        select,
        // The copies of one run share a moment, so the id breaks the tie and pages never repeat or skip.
        orderBy: [{ createdAt: "desc" }, { notificationId: "asc" }],
        skip,
        take,
      }),
      db.notificationRecipient.count({ where }),
      db.notificationRecipient.count({ where: { userId, readAt: null, ...open } }),
    ]);
    return { rows, total, unreadCount };
  }

  // Marks the user's copy read (once: a second call keeps the first time) and returns it. Null: the user has no such
  // notification.
  async markRead(
    userId: string,
    notificationId: string,
    now: Date,
    db: Db = prisma,
  ): Promise<RecipientRow | null> {
    await db.notificationRecipient.updateMany({
      where: { userId, notificationId, readAt: null },
      data: { readAt: now },
    });
    return db.notificationRecipient.findUnique({
      where: { notificationId_userId: { notificationId, userId } },
      select,
    });
  }

  // Marks every unread notification of the user read. Returns how many it changed.
  async markAllRead(userId: string, now: Date, db: Db = prisma): Promise<number> {
    const { count } = await db.notificationRecipient.updateMany({
      where: { userId, readAt: null },
      data: { readAt: now },
    });
    return count;
  }
}
