-- To-dos: the team's list of things to do, each open until someone checks it as done. A to-do may be about a villa (it
-- goes with the villa, CASCADE) or about none; it keeps its text when the user who added it is deleted (SET NULL).

-- CreateTable
CREATE TABLE "Todo" (
    "id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "villaId" TEXT,
    "dueDate" DATE,
    "priority" "Priority" NOT NULL DEFAULT 'MEDIUM',
    "doneAt" TIMESTAMP(3),
    "createdById" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Todo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Todo_villaId_idx" ON "Todo"("villaId");

-- CreateIndex
CREATE INDEX "Todo_doneAt_dueDate_idx" ON "Todo"("doneAt", "dueDate");

-- CreateIndex
CREATE INDEX "Todo_createdById_idx" ON "Todo"("createdById");

-- AddForeignKey
ALTER TABLE "Todo" ADD CONSTRAINT "Todo_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Todo" ADD CONSTRAINT "Todo_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Its permissions, so they can be granted at once (the seed adds the same rows).
INSERT INTO "Permission" ("id", "code") VALUES
    (gen_random_uuid()::text, 'todos:read'),
    (gen_random_uuid()::text, 'todos:create'),
    (gen_random_uuid()::text, 'todos:update'),
    (gen_random_uuid()::text, 'todos:delete')
ON CONFLICT ("code") DO NOTHING;
