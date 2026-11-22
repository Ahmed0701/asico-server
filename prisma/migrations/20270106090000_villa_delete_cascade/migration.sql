-- Deleting a villa removes everything that belongs to it: its small works, site reports, labour, deliveries, owner
-- notes, foreman missions, payments, variation orders, overhead expenses and progress payments (with their files and
-- notifications, which already follow them). Open works, documents, images and the rest already went with it.

-- DropForeignKey
ALTER TABLE "ContractorPayment" DROP CONSTRAINT "ContractorPayment_villaId_fkey";

-- DropForeignKey
ALTER TABLE "DailyLabour" DROP CONSTRAINT "DailyLabour_villaId_fkey";

-- DropForeignKey
ALTER TABLE "DailySmallWork" DROP CONSTRAINT "DailySmallWork_villaId_fkey";

-- DropForeignKey
ALTER TABLE "ForemanMission" DROP CONSTRAINT "ForemanMission_villaId_fkey";

-- DropForeignKey
ALTER TABLE "MaterialDelivery" DROP CONSTRAINT "MaterialDelivery_villaId_fkey";

-- DropForeignKey
ALTER TABLE "OverheadExpense" DROP CONSTRAINT "OverheadExpense_villaId_fkey";

-- DropForeignKey
ALTER TABLE "OwnerNote" DROP CONSTRAINT "OwnerNote_villaId_fkey";

-- DropForeignKey
ALTER TABLE "ProgressPayment" DROP CONSTRAINT "ProgressPayment_villaId_fkey";

-- DropForeignKey
ALTER TABLE "SiteReport" DROP CONSTRAINT "SiteReport_villaId_fkey";

-- DropForeignKey
ALTER TABLE "VariationOrder" DROP CONSTRAINT "VariationOrder_villaId_fkey";

-- AddForeignKey
ALTER TABLE "MaterialDelivery" ADD CONSTRAINT "MaterialDelivery_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerNote" ADD CONSTRAINT "OwnerNote_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForemanMission" ADD CONSTRAINT "ForemanMission_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContractorPayment" ADD CONSTRAINT "ContractorPayment_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariationOrder" ADD CONSTRAINT "VariationOrder_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OverheadExpense" ADD CONSTRAINT "OverheadExpense_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailySmallWork" ADD CONSTRAINT "DailySmallWork_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteReport" ADD CONSTRAINT "SiteReport_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyLabour" ADD CONSTRAINT "DailyLabour_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgressPayment" ADD CONSTRAINT "ProgressPayment_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

