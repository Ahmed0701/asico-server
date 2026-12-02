-- A villa's work order (or contract) number, digits only, shown on the Payment Application form. Null until entered.

-- AlterTable
ALTER TABLE "Villa" ADD COLUMN     "workOrderNumber" TEXT;
