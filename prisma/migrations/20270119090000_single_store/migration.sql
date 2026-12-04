-- One store: Mutlaa. Khitan is removed, and nothing it held is lost:
--
--   * each item's stock in Khitan is added to its stock in Mutlaa;
--   * Khitan's movements become Mutlaa's (a transfer between the two then has both its halves in Mutlaa, which adds up
--     to no change, as before);
--   * then Khitan is deleted.
--
-- A database without Khitan (or without Mutlaa) is left as it is.

DO $$
DECLARE
  mutlaa TEXT;
  khitan TEXT;
BEGIN
  SELECT "id" INTO mutlaa FROM "StoreWarehouse" WHERE "name" = 'Mutlaa' LIMIT 1;
  SELECT "id" INTO khitan FROM "StoreWarehouse" WHERE "name" = 'Khitan' LIMIT 1;
  IF mutlaa IS NULL OR khitan IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO "StoreStock" ("itemId", "warehouseId", "quantity", "updatedAt")
  SELECT s."itemId", mutlaa, s."quantity", CURRENT_TIMESTAMP
  FROM "StoreStock" s
  WHERE s."warehouseId" = khitan
  ON CONFLICT ("itemId", "warehouseId")
  DO UPDATE SET "quantity" = "StoreStock"."quantity" + EXCLUDED."quantity", "updatedAt" = CURRENT_TIMESTAMP;
  DELETE FROM "StoreStock" WHERE "warehouseId" = khitan;

  UPDATE "StoreMovement" SET "warehouseId" = mutlaa WHERE "warehouseId" = khitan;

  DELETE FROM "StoreWarehouse" WHERE "id" = khitan;
END $$;
