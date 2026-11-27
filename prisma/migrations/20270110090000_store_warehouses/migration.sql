-- Two stores, Mutlaa and Khitan, each with its own stock of every item, and transfers between them.
--
--   * The items stay one list. An item's stock is kept per store (StoreStock), never below zero (CHECK); a missing row is a
--     stock of zero. Its minimum applies in each store.
--   * Every movement belongs to a store, and its balance is that store's stock after it. A transfer is two movements with
--     the same transferId: out of one store and into the other.
--   * Everything that was in the store so far was in Mutlaa: the stock and the movements move there.

-- AlterEnum
ALTER TYPE "StoreMovementKind" ADD VALUE 'TRANSFER';

-- CreateTable
CREATE TABLE "StoreWarehouse" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreWarehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreStock" (
    "itemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "quantity" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreStock_pkey" PRIMARY KEY ("itemId","warehouseId")
);

CREATE UNIQUE INDEX "StoreWarehouse_name_lower_key" ON "StoreWarehouse" (lower("name"));
INSERT INTO "StoreWarehouse" ("id", "name", "sortOrder", "updatedAt") VALUES
    (gen_random_uuid()::text, 'Mutlaa', 1, CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Khitan', 2, CURRENT_TIMESTAMP);

-- The stock so far, and the movements so far, are Mutlaa's.
INSERT INTO "StoreStock" ("itemId", "warehouseId", "quantity", "updatedAt")
SELECT i."id", w."id", i."quantity", CURRENT_TIMESTAMP
FROM "StoreItem" i CROSS JOIN "StoreWarehouse" w
WHERE w."name" = 'Mutlaa' AND i."quantity" <> 0;

ALTER TABLE "StoreMovement" ADD COLUMN "transferId" TEXT,
ADD COLUMN "warehouseId" TEXT;
UPDATE "StoreMovement" SET "warehouseId" = (SELECT "id" FROM "StoreWarehouse" WHERE "name" = 'Mutlaa');
ALTER TABLE "StoreMovement" ALTER COLUMN "warehouseId" SET NOT NULL;

-- AlterTable
ALTER TABLE "StoreItem" DROP CONSTRAINT "StoreItem_quantity_check";
ALTER TABLE "StoreItem" DROP COLUMN "quantity";

-- DropIndex
DROP INDEX "StoreMovement_itemId_createdAt_idx";

-- CreateIndex
CREATE INDEX "StoreStock_warehouseId_idx" ON "StoreStock"("warehouseId");

-- CreateIndex
CREATE INDEX "StoreMovement_itemId_warehouseId_createdAt_idx" ON "StoreMovement"("itemId", "warehouseId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "StoreMovement_warehouseId_idx" ON "StoreMovement"("warehouseId");

-- CreateIndex
CREATE INDEX "StoreMovement_transferId_idx" ON "StoreMovement"("transferId");

-- AddForeignKey
ALTER TABLE "StoreStock" ADD CONSTRAINT "StoreStock_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "StoreItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreStock" ADD CONSTRAINT "StoreStock_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "StoreWarehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "StoreWarehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StoreStock" ADD CONSTRAINT "StoreStock_quantity_check" CHECK ("quantity" >= 0);

-- Its import permission (the seed adds the same row).
INSERT INTO "Permission" ("id", "code") VALUES (gen_random_uuid()::text, 'store:import')
ON CONFLICT ("code") DO NOTHING;
