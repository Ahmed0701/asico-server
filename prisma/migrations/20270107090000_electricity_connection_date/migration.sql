-- The day MEW connected the villa's electricity, set on the MEW inspection passed page (PATCH /villas/:id/mew-states).
-- A calendar day; null until it is set.

ALTER TABLE "Villa" ADD COLUMN "electricityConnectionDate" DATE;
