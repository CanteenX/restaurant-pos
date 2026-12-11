ALTER TABLE "report_schedules" ADD COLUMN "creatorId" TEXT;
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_creatorId_fkey"
  FOREIGN KEY ("creatorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "report_schedules_creatorId_idx" ON "report_schedules"("creatorId");
UPDATE "report_schedules"
SET "isActive" = false, "lastError" = 'Schedule has no verified creator. Recreate to resume delivery.'
WHERE "creatorId" IS NULL;
