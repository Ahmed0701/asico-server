-- The factories the store's wires and boxes come from, and each item's factory.
--
--   * A factory is a wire factory or a box factory, never OTHER (CHECK). Its name is unique within its category,
--     whatever the case.
--   * An item's factory is optional in the table: a wire or a box needs one (the service checks it, with the category),
--     anything else has none. Items added before factories existed have none until they are edited.
--   * A factory that items come from is not deleted (RESTRICT).
--   * The two wire factories the company buys from are there from the start: KWT Wires and Gulf Wires.

-- AlterTable
ALTER TABLE "StoreItem" ADD COLUMN     "factoryId" TEXT;

-- CreateTable
CREATE TABLE "StoreFactory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "StoreCategory" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreFactory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreFactory_category_idx" ON "StoreFactory"("category");

-- CreateIndex
CREATE INDEX "StoreItem_factoryId_idx" ON "StoreItem"("factoryId");

-- AddForeignKey
ALTER TABLE "StoreItem" ADD CONSTRAINT "StoreItem_factoryId_fkey" FOREIGN KEY ("factoryId") REFERENCES "StoreFactory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



ALTER TABLE "StoreFactory" ADD CONSTRAINT "StoreFactory_category_check" CHECK ("category" <> 'OTHER');
CREATE UNIQUE INDEX "StoreFactory_category_name_lower_key" ON "StoreFactory" ("category", lower("name"));

INSERT INTO "StoreFactory" ("id", "name", "category", "updatedAt") VALUES
    (gen_random_uuid()::text, 'KWT Wires', 'WIRE', CURRENT_TIMESTAMP),
    (gen_random_uuid()::text, 'Gulf Wires', 'WIRE', CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
