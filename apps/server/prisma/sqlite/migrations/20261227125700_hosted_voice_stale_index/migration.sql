CREATE INDEX "VoiceSessionLease_hosted_bridge_stale_v3_idx"
  ON "VoiceSessionLease" ("expiresAt", "id")
  WHERE "providerId" = 'hosted_realtime_bridge' AND "claimedAt" IS NOT NULL AND "endedAt" IS NULL;

DROP INDEX "VoiceSessionLease_hosted_bridge_stale_v2_idx";
