-- Stage 1 only: native worker indexes; Session replaces its broad presence key.
-- Plain migration-file transaction, following 20261103052000_session_listing_account_keysets.
CREATE INDEX "Machine_active_live_id_idx"
  ON "Machine" ("id")
  WHERE "active" = true AND "revokedAt" IS NULL AND "replacedByMachineId" IS NULL;

CREATE INDEX "Session_active_unarchived_lastActiveAt_id_idx"
  ON "Session" ("lastActiveAt" ASC, "id" ASC)
  WHERE "active" = true AND "archivedAt" IS NULL;

CREATE INDEX "AutomationTrigger_home_monitor_scheduled_v2_idx"
  ON "AutomationTrigger" ("eventPluginId", "eventLocalId", "scheduledAt" ASC, "id" ASC)
  WHERE "kind" = 'pluginEvent'
    AND "enabled" = true
    AND "deletedAt" IS NULL
    AND "watcherMachineId" IS NULL
    AND "scheduledAt" IS NOT NULL;

CREATE INDEX "Deployment_hosted_queued_id_idx"
  ON "Deployment" ("id" ASC)
  WHERE "state" = 'queued'
    AND "acceptedControllerMachineId" IS NULL
    AND "acceptedHostedOperation" IS NOT NULL;

CREATE INDEX "Deployment_hosted_running_startedAt_id_idx"
  ON "Deployment" ("startedAt" ASC, "id" ASC)
  WHERE "state" = 'running'
    AND "acceptedControllerMachineId" IS NULL
    AND "acceptedHostedOperation" IS NOT NULL;

CREATE INDEX "VoiceSessionLease_hosted_bridge_stale_v2_idx"
  ON "VoiceSessionLease" ("expiresAt" ASC, "id" ASC)
  WHERE "providerId" = 'happier-hosted-realtime-bridge'
    AND "claimedAt" IS NOT NULL
    AND "endedAt" IS NULL;
DROP INDEX "Session_active_lastActiveAt_idx";
