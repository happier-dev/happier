ALTER TABLE "VoiceSessionLease" ADD COLUMN "claimedAt" TIMESTAMP(3);
ALTER TABLE "VoiceSessionLease" ADD COLUMN "attestedDurationSeconds" INTEGER;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "endedAt" TIMESTAMP(3);
