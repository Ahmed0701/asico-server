-- The list of item names, by category: adding an item picks its name from this list instead of typing it.
--
--   * A name is unique within its category, whatever the case.
--   * The list only offers names: an item keeps its name even when the name leaves the list.

-- CreateTable
CREATE TABLE "StoreItemName" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" "StoreCategory" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreItemName_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreItemName_category_idx" ON "StoreItemName"("category");

CREATE UNIQUE INDEX "StoreItemName_category_name_lower_key" ON "StoreItemName" ("category", lower("name"));
