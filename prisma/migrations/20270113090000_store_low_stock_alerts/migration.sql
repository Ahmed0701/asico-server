-- Low stock alerts: once a day, every active store item at or below its minimum in a store gets one notification, seen by
-- the admins and by who may read the store. In the app only, never emailed. The unique key (item, kind, day) makes the
-- hourly job safe to rerun and to race; a notification is still about exactly one thing (CHECK).

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'STORE_LOW_STOCK';

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN "storeItemId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Notification_storeItemId_kind_endDate_key" ON "Notification"("storeItemId", "kind", "endDate");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_storeItemId_fkey" FOREIGN KEY ("storeItemId") REFERENCES "StoreItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Notification" DROP CONSTRAINT "Notification_subject_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_subject_check"
  CHECK (num_nonnulls("smallWorkId", "workItemId", "ownerNoteId", "foremanMissionId", "paymentId", "storeItemId") = 1);
