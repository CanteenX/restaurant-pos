-- Additive (#391): record how staff resolved a captured-but-unsettled
-- gateway attempt (recorded on the bill, or refunded at the provider).
CREATE TYPE "GatewayResolution" AS ENUM ('RECORDED', 'REFUNDED');

ALTER TABLE "gateway_payments" ADD COLUMN "resolution" "GatewayResolution",
ADD COLUMN "resolvedAt" TIMESTAMP(3),
ADD COLUMN "resolvedById" TEXT,
ADD COLUMN "resolutionReason" TEXT,
ADD COLUMN "refundReference" TEXT,
ADD COLUMN "capturedAmount" DECIMAL(12,2),
ADD COLUMN "overpaidAmount" DECIMAL(12,2);
