-- MySQL has no partial indexes. Full-key counterparts follow the Session listing precedent.
-- JSON hosted-operation admission remains a residual filter, never a JSON index key.
CREATE INDEX `Machine_active_live_id_idx` ON `Machine` (`active`, `revokedAt`, `replacedByMachineId`, `id`);
CREATE INDEX `Session_active_unarchived_lastActiveAt_id_idx` ON `Session` (`active`, `archivedAt`, `lastActiveAt`, `id`);
DROP INDEX `Session_active_lastActiveAt_idx` ON `Session`;
CREATE INDEX `AutomationTrigger_home_monitor_scheduled_v2_idx` ON `AutomationTrigger` (`eventPluginId`, `eventLocalId`, `scheduledAt`, `id`);
CREATE INDEX `Deployment_hosted_queued_id_idx` ON `Deployment` (`state`, `acceptedControllerMachineId`, `id`);
CREATE INDEX `Deployment_hosted_running_startedAt_id_idx` ON `Deployment` (`state`, `acceptedControllerMachineId`, `startedAt`, `id`);
CREATE INDEX `VoiceSessionLease_hosted_bridge_stale_v2_idx` ON `VoiceSessionLease` (`providerId`, `endedAt`, `expiresAt`, `id`);
