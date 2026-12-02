-- A contractor's Kuwaiti Civil ID (12 digits), shown on the Payment Application form. Null until entered.

-- AlterTable
ALTER TABLE "Contractor" ADD COLUMN     "civilId" TEXT;
