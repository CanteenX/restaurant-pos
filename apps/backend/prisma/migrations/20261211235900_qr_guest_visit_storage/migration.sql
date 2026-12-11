CREATE TYPE "QrGuestVisitMode" AS ENUM ('PRINTED', 'DISPLAY');

CREATE TABLE "qr_guest_visits" (
  "id" TEXT PRIMARY KEY,
  "tableId" TEXT NOT NULL REFERENCES "tables"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "mode" "QrGuestVisitMode" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "idleExpiresAt" TIMESTAMP(3) NOT NULL,
  "absoluteExpiresAt" TIMESTAMP(3) NOT NULL,
  "submitBy" TIMESTAMP(3),
  "firstSubmittedAt" TIMESTAMP(3),
  "approvalBy" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  CONSTRAINT "qr_guest_visits_expiry_check" CHECK (
    "createdAt" <= "idleExpiresAt" AND "idleExpiresAt" <= "absoluteExpiresAt"
    AND ("endedAt" IS NULL OR "endedAt" >= "createdAt")
  ),
  CONSTRAINT "qr_guest_visits_printed_deadlines_check" CHECK (
    ("mode" = 'PRINTED' AND "submitBy" IS NOT NULL
      AND "submitBy" = "createdAt" + INTERVAL '10 minutes'
      AND (
        ("firstSubmittedAt" IS NULL AND "approvalBy" IS NULL)
        OR ("firstSubmittedAt" IS NOT NULL AND "approvalBy" IS NOT NULL
          AND "firstSubmittedAt" >= "createdAt" AND "firstSubmittedAt" < "submitBy"
          AND "approvalBy" = "firstSubmittedAt" + INTERVAL '10 minutes')
      ))
    OR ("mode" = 'DISPLAY' AND "submitBy" IS NULL
      AND "firstSubmittedAt" IS NULL AND "approvalBy" IS NULL)
  )
);

-- "endedAt" is written under the table row lock before replacing a visit.
-- Do not use wall-clock functions in the index predicate.
CREATE UNIQUE INDEX "qr_guest_visits_one_live_per_table"
  ON "qr_guest_visits" ("tableId") WHERE "endedAt" IS NULL;
CREATE INDEX "qr_guest_visits_tableId_idx" ON "qr_guest_visits" ("tableId");

CREATE TABLE "qr_guest_participants" (
  "id" TEXT PRIMARY KEY,
  "visitId" TEXT NOT NULL REFERENCES "qr_guest_visits"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "credentialDigest" CHAR(64) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "qr_guest_participants_digest_check" CHECK ("credentialDigest" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "qr_guest_participants_revoke_check" CHECK ("revokedAt" IS NULL OR "revokedAt" >= "createdAt")
);

CREATE UNIQUE INDEX "qr_guest_participants_credentialDigest_key" ON "qr_guest_participants" ("credentialDigest");
CREATE INDEX "qr_guest_participants_visitId_idx" ON "qr_guest_participants" ("visitId");
