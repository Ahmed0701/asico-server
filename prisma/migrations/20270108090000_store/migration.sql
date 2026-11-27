-- The company store: the items it keeps (wires, boxes, anything) with their stock, and every change of that stock
-- (received, issued to a villa or someone, corrected to a count), each with the stock after it.
--
--   * The stock is never below zero, and a minimum is never below zero (CHECK): the service refuses first, the
--     database is the backstop.
--   * A movement changes the stock: its change is never zero.
--   * Two items do not share a name, whatever the case.
--   * A deleted villa leaves its issues as history, without the villa (SET NULL); an item with movements is not deleted.

-- CreateEnum
CREATE TYPE "StoreCategory" AS ENUM ('WIRE', 'BOX', 'OTHER');

-- CreateEnum
CREATE TYPE "StoreMovementKind" AS ENUM ('RECEIVE', 'ISSUE', 'ADJUST');

-- CreateTable
CREATE TABLE "StoreItem" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "StoreCategory" NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'pcs',
    "quantity" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "minQuantity" DECIMAL(12,2),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreMovement" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "kind" "StoreMovementKind" NOT NULL,
    "change" DECIMAL(12,2) NOT NULL,
    "balanceAfter" DECIMAL(12,2) NOT NULL,
    "villaId" TEXT,
    "party" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "movedOn" DATE NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreItem_category_idx" ON "StoreItem"("category");

-- CreateIndex
CREATE INDEX "StoreMovement_itemId_createdAt_idx" ON "StoreMovement"("itemId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "StoreMovement_villaId_idx" ON "StoreMovement"("villaId");

-- CreateIndex
CREATE INDEX "StoreMovement_movedOn_idx" ON "StoreMovement"("movedOn");

-- CreateIndex
CREATE INDEX "StoreMovement_createdById_idx" ON "StoreMovement"("createdById");

-- AddForeignKey
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "StoreItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;



ALTER TABLE "StoreItem" ADD CONSTRAINT "StoreItem_quantity_check" CHECK ("quantity" >= 0);
ALTER TABLE "StoreItem" ADD CONSTRAINT "StoreItem_minQuantity_check" CHECK ("minQuantity" IS NULL OR "minQuantity" >= 0);
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_change_check" CHECK ("change" <> 0);
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_balanceAfter_check" CHECK ("balanceAfter" >= 0);
CREATE UNIQUE INDEX "StoreItem_name_lower_key" ON "StoreItem" (lower("name"));

-- Its permissions, so they can be granted at once (the seed adds the same rows).
INSERT INTO "Permission" ("id", "code") VALUES
    (gen_random_uuid()::text, 'store:read'),
    (gen_random_uuid()::text, 'store:create'),
    (gen_random_uuid()::text, 'store:update'),
    (gen_random_uuid()::text, 'store:delete')
ON CONFLICT ("code") DO NOTHING;
