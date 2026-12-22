-- The contractor's full name, written on the Payment Application form; the name is the short one shown everywhere
-- else. The contractors there now start with their name as it is.
ALTER TABLE "Contractor" ADD COLUMN "fullName" VARCHAR(200);
UPDATE "Contractor" SET "fullName" = "name";
