-- An entry of the items reference list carries what an item added from it gets: its factory (a wire's, from the wire
-- factories; none for anything else, checked by the service) and its unit. A factory that an entry names is not deleted.

-- AlterTable
ALTER TABLE "StoreItemName" ADD COLUMN     "factoryId" TEXT,
ADD COLUMN     "unit" TEXT NOT NULL DEFAULT 'Pcs';

-- CreateIndex
CREATE INDEX "StoreItemName_factoryId_idx" ON "StoreItemName"("factoryId");

-- AddForeignKey
ALTER TABLE "StoreItemName" ADD CONSTRAINT "StoreItemName_factoryId_fkey" FOREIGN KEY ("factoryId") REFERENCES "StoreFactory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
