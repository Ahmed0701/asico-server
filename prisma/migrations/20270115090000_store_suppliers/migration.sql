-- The suppliers the store buys from, and the supplier of a receipt.
--
--   * A supplier's name is unique whatever its case.
--   * A receipt keeps the supplier's name in "party" too, so deleting a supplier leaves its receipts with the name
--     (SET NULL).

-- AlterTable
ALTER TABLE "StoreMovement" ADD COLUMN     "supplierId" TEXT;

-- CreateTable
CREATE TABLE "StoreSupplier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreSupplier_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreMovement_supplierId_idx" ON "StoreMovement"("supplierId");

-- AddForeignKey
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "StoreSupplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "StoreSupplier_name_lower_key" ON "StoreSupplier" (lower("name"));
