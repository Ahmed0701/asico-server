-- The important notes of a villa (the Important Notes section of the villa page).
--
--   * A note goes with its villa (CASCADE).
--   * A note keeps its text when the user who added it is deleted (SET NULL).

-- CreateTable
CREATE TABLE "VillaNote" (
    "id" TEXT NOT NULL,
    "villaId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VillaNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VillaNote_villaId_createdAt_idx" ON "VillaNote"("villaId", "createdAt");

-- CreateIndex
CREATE INDEX "VillaNote_createdById_idx" ON "VillaNote"("createdById");

-- AddForeignKey
ALTER TABLE "VillaNote" ADD CONSTRAINT "VillaNote_villaId_fkey" FOREIGN KEY ("villaId") REFERENCES "Villa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VillaNote" ADD CONSTRAINT "VillaNote_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
