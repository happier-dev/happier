ALTER TABLE "VoiceSessionLease" ADD COLUMN "claimedAt" DATETIME;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "attestedDurationSeconds" INTEGER;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "endedAt" DATETIME;
