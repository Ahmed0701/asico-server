-- Prices: a store item's unit price, in KWD fils (null: not priced), and the price each movement was made at, so the value of
-- an issue does not change when the price does. Never below zero (CHECK).

-- AlterTable
ALTER TABLE "StoreItem" ADD COLUMN "unitPriceMinor" INTEGER;

-- AlterTable
ALTER TABLE "StoreMovement" ADD COLUMN "unitPriceMinor" INTEGER;

ALTER TABLE "StoreItem" ADD CONSTRAINT "StoreItem_unitPriceMinor_check" CHECK ("unitPriceMinor" IS NULL OR "unitPriceMinor" >= 0);
ALTER TABLE "StoreMovement" ADD CONSTRAINT "StoreMovement_unitPriceMinor_check" CHECK ("unitPriceMinor" IS NULL OR "unitPriceMinor" >= 0);
