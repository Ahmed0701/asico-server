-- Who supplies a villa's finishing fittings (the Vendors page, beside its switchgear and cable factories): the owner
-- or the company; null while not chosen.

CREATE TYPE "FinishingFittings" AS ENUM ('BY_OWNER', 'BY_COMPANY');

ALTER TABLE "Villa" ADD COLUMN "finishingFittings" "FinishingFittings";
