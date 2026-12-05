-- Overdue to-do reminders: once a day, every open to-do past its due date (in APP_TIMEZONE) gets one notification, seen by
-- the admins and by who may read to-dos (never a user linked to an electrical engineer). In the app only, never emailed.
-- The unique key (to-do, kind, day) makes the hourly job safe to rerun and to race; a notification is still about exactly
-- one thing (CHECK).

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'TODO_OVERDUE';

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN "todoId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Notification_todoId_kind_endDate_key" ON "Notification"("todoId", "kind", "endDate");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_todoId_fkey" FOREIGN KEY ("todoId") REFERENCES "Todo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Notification" DROP CONSTRAINT "Notification_subject_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_subject_check"
  CHECK (num_nonnulls("smallWorkId", "workItemId", "ownerNoteId", "foremanMissionId", "paymentId", "storeItemId", "todoId") = 1);
