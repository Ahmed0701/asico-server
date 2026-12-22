-- Stopping work on a villa (for example when the owner has not paid): a person with villas:stop stops it, with a
-- reason, and starts it again later.
--
--   * "workStoppedAt" is when the work was stopped; NULL means the villa is working. "workStoppedById" is who stopped
--     it (SET NULL when the user is deleted) and "workStopReason" why.
--   * While a villa is stopped, the database refuses any new or changed work or payment on it (the trigger below):
--     open works, small works, labour, site reports, foreman missions, material orders, deliveries and store issues,
--     the contractor's progress payments and payments, and variation orders. Deleting stays allowed, and so do the
--     villa's notes, documents, images, owner notes and to-dos.
-- Only columns are added to "Villa"; no row is changed.

ALTER TABLE "Villa" ADD COLUMN "workStoppedAt" TIMESTAMP(3),
ADD COLUMN "workStoppedById" TEXT,
ADD COLUMN "workStopReason" VARCHAR(500);

CREATE INDEX "Villa_workStoppedById_idx" ON "Villa"("workStoppedById");

ALTER TABLE "Villa" ADD CONSTRAINT "Villa_workStoppedById_fkey" FOREIGN KEY ("workStoppedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A reason and a user only with a time, and a stopped villa always has its reason.
ALTER TABLE "Villa"
  ADD CONSTRAINT "Villa_work_stop_check" CHECK (
    ("workStoppedAt" IS NULL AND "workStoppedById" IS NULL AND "workStopReason" IS NULL)
    OR ("workStoppedAt" IS NOT NULL AND "workStopReason" IS NOT NULL)
  );

INSERT INTO "Permission" ("id", "code") VALUES (gen_random_uuid()::text, 'villas:stop')
ON CONFLICT ("code") DO NOTHING;

-- Refuses a row written for a stopped villa. The villa's row is locked (FOR SHARE) so stopping it waits for work being
-- saved, and work saved after the stop is refused. The message starts with VILLA_WORK_STOPPED and ends with the villa's
-- number: the API turns it into a 409 VILLA_WORK_STOPPED.
CREATE FUNCTION "villa_work_stopped_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  stopped_number TEXT;
BEGIN
  IF NEW."villaId" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT v."villaNumber" INTO stopped_number
  FROM "Villa" v
  WHERE v."id" = NEW."villaId" AND v."workStoppedAt" IS NOT NULL
  FOR SHARE;
  IF FOUND THEN
    RAISE EXCEPTION 'VILLA_WORK_STOPPED:%', stopped_number USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "WorkItem_villa_work_stopped" BEFORE INSERT OR UPDATE ON "WorkItem"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "DailySmallWork_villa_work_stopped" BEFORE INSERT OR UPDATE ON "DailySmallWork"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "DailyLabour_villa_work_stopped" BEFORE INSERT OR UPDATE ON "DailyLabour"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "SiteReport_villa_work_stopped" BEFORE INSERT OR UPDATE ON "SiteReport"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "ForemanMission_villa_work_stopped" BEFORE INSERT OR UPDATE ON "ForemanMission"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "VillaMaterialOrder_villa_work_stopped" BEFORE INSERT OR UPDATE ON "VillaMaterialOrder"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "MaterialDelivery_villa_work_stopped" BEFORE INSERT OR UPDATE ON "MaterialDelivery"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "StoreMovement_villa_work_stopped" BEFORE INSERT OR UPDATE ON "StoreMovement"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "ProgressPayment_villa_work_stopped" BEFORE INSERT OR UPDATE ON "ProgressPayment"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "ContractorPayment_villa_work_stopped" BEFORE INSERT OR UPDATE ON "ContractorPayment"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
CREATE TRIGGER "VariationOrder_villa_work_stopped" BEFORE INSERT OR UPDATE ON "VariationOrder"
  FOR EACH ROW EXECUTE FUNCTION "villa_work_stopped_guard"();
