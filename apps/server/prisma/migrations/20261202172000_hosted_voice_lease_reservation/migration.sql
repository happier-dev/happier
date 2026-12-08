ALTER TABLE "VoiceSessionLease" RENAME COLUMN "elevenLabsAgentId" TO "providerBindingRef";
ALTER TABLE "VoiceSessionLease" ALTER COLUMN "providerBindingRef" DROP NOT NULL;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "reservedSeconds" INTEGER;

-- Historical leases recorded their admitted window as timestamps.
UPDATE "VoiceSessionLease"
SET "reservedSeconds" = GREATEST(0, ROUND(EXTRACT(EPOCH FROM ("expiresAt" - "createdAt"))))::INTEGER;

ALTER TABLE "VoiceSessionLease" ALTER COLUMN "reservedSeconds" SET NOT NULL;
