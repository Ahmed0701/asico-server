-- The month whose finished work a payment pays for ("2026-11"). Null for the payments made before it was kept and for
-- the ones entered by hand: those count in the month they were paid.
ALTER TABLE "ProgressPayment" ADD COLUMN "workMonth" CHAR(7);
ALTER TABLE "ProgressPayment" ADD CONSTRAINT "ProgressPayment_workMonth_check"
    CHECK ("workMonth" IS NULL OR "workMonth" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
