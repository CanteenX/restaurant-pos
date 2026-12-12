-- Additive (#391): record a staff release of a stuck gateway reservation.
ALTER TABLE "gateway_payments" ADD COLUMN "releasedAt" TIMESTAMP(3),
ADD COLUMN "releasedById" TEXT,
ADD COLUMN "releaseReason" TEXT;
