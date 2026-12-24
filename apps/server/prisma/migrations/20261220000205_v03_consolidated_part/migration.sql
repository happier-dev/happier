-- happier:postgres-rollback-witness ProjectSource_audience_live_gin
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261114000500_private_labels .. 20261117211500_add_session_lifecycle_filter)
ALTER TABLE "AutomationRun" DROP CONSTRAINT IF EXISTS "AutomationRun_cause_arm_check";
ALTER TABLE "AutomationTrigger" DROP CONSTRAINT IF EXISTS "AutomationTrigger_arm_check";
ALTER TABLE "DeploymentEnvironmentDeployer" DROP CONSTRAINT IF EXISTS "DeploymentEnvironmentDeployer_values_check";
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_dataAgentAccess_check" CHECK (("dataAgentAccess" = ANY (ARRAY['none'::text, 'read'::text, 'readWriteAsk'::text, 'readWriteNoApproval'::text])));
ALTER TABLE "DeploymentEnvironment" ADD CONSTRAINT "DeploymentEnvironment_dataEditorMode_check" CHECK (("dataEditorMode" = ANY (ARRAY['off'::text, 'managers'::text, 'members'::text, 'chosen'::text])));
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_cause_arm_check" CHECK ((((((("originKind" = 'direct'::text) OR ((("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("idempotencyKey" IS NULL) AND ("causeTriggerKind" IS NOT NULL) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ((("causeTriggerKind" = 'schedule'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NOT NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (("causeTriggerKind" = 'pluginEvent'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NOT NULL) AND ("causeEventLocalId" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NOT NULL) AND ("triggerEvidenceEnvelope" IS NOT NULL) AND ((COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'plain'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'encrypted'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NOT NULL) AND (char_length("occurrenceEvidenceEqualityTag") = 43) AND ("occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$'::text)))) OR (("causeTriggerKind" = 'sessionLifecycle'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NOT NULL) AND ("causeSourceSessionId" IS NOT NULL) AND ((("causeSessionLifecycleEvent" = ANY (ARRAY['sessionStarted'::"AutomationSessionLifecycleEvent", 'sessionArchived'::"AutomationSessionLifecycleEvent"])) AND ("causeSourceTurnId" IS NULL)) OR (("causeSessionLifecycleEvent" <> ALL (ARRAY['sessionStarted'::"AutomationSessionLifecycleEvent", 'sessionArchived'::"AutomationSessionLifecycleEvent"])) AND ("causeSourceTurnId" IS NOT NULL))) AND ("causeSourceSelectorId" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NOT NULL) AND ((("causeSessionLifecycleEvent" = 'userActionRequired'::"AutomationSessionLifecycleEvent") AND ("causeSessionLifecycleRequestId" IS NOT NULL) AND ("causeSessionLifecycleRequestKind" IS NOT NULL)) OR (("causeSessionLifecycleEvent" <> 'userActionRequired'::"AutomationSessionLifecycleEvent") AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL))) AND ((("causeSessionLifecyclePolicyKind" = 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("causeSessionLifecycleConfiguredCount" > 0)) OR (("causeSessionLifecyclePolicyKind" <> 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("causeSessionLifecycleConfiguredCount" IS NULL))) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)))) OR (("causeKind" = 'manual'::"AutomationRunCauseKind") AND ("triggerId" IS NULL) AND ("causeTriggerKind" IS NULL) AND ("causeTriggerRevision" IS NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND (("occurrenceKey" IS NULL) OR ("idempotencyKey" IS NULL)) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (("causeKind" = 'conversation'::"AutomationRunCauseKind") AND ("idempotencyKey" IS NULL) AND ("causeTriggerKind" IS NULL) AND ("causeTriggerRevision" IS NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NOT NULL) AND ((COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'plain'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'encrypted'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NOT NULL) AND (char_length("occurrenceEvidenceEqualityTag") = 43) AND ("occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$'::text)))))) AND ("causeRunLifecycleEvidenceJson" IS NULL)) OR (("originKind" = 'automation'::text) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND (("causeTriggerKind")::text = 'runLifecycle'::text) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeRunLifecycleEvidenceJson" IS NOT NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("idempotencyKey" IS NULL))) AND ("causeActionEvidenceJson" IS NULL) AND ("causePluginEventEvidenceJson" IS NULL)) OR (("originKind" = 'automation'::text) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("causeTriggerKind" IS NOT NULL) AND (("causeTriggerKind")::text = 'action'::text) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeActionEvidenceJson" IS NOT NULL) AND (jsonb_typeof(("causeActionEvidenceJson")::jsonb) = 'object'::text) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("causeRunLifecycleEvidenceJson" IS NULL) AND ("causeOriginRunId" IS NULL) AND ("idempotencyKey" IS NULL) AND ("causePluginEventEvidenceJson" IS NULL)) OR (("originKind" = 'automation'::text) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("causeTriggerKind" IS NOT NULL) AND (("causeTriggerKind")::text = 'pluginEvent'::text) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causePluginEventEvidenceJson" IS NOT NULL) AND (jsonb_typeof(("causePluginEventEvidenceJson")::jsonb) = 'object'::text) AND ("causeEventPluginId" IS NOT NULL) AND ("causeEventPluginId" = 'happier.machine.services'::text) AND ("causeEventLocalId" IS NOT NULL) AND ("causeEventLocalId" = ANY (ARRAY['machine-offline'::text, 'machine-online'::text])) AND ("causeSourceSelectorId" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("causeRunLifecycleEvidenceJson" IS NULL) AND ("causeOriginRunId" IS NULL) AND ("idempotencyKey" IS NULL) AND ("causeActionEvidenceJson" IS NULL))));
ALTER TABLE "AutomationTrigger" ADD CONSTRAINT "AutomationTrigger_arm_check" CHECK ((((((((("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind <> 'pluginEvent'::"AutomationTriggerKind") AND ("nextRunAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'schedule'::"AutomationTriggerKind") AND ("scheduleKind" IS NOT NULL) AND ((("scheduleKind" = 'cron'::"AutomationScheduleKind") AND ("scheduleExpr" IS NOT NULL) AND ("everyMs" IS NULL) AND ("scheduledAt" IS NULL)) OR (("scheduleKind" = 'interval'::"AutomationScheduleKind") AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NOT NULL) AND ("scheduledAt" IS NULL)) OR ((("scheduleKind")::text = 'once'::text) AND ("scheduledAt" IS NOT NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1)))) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ((("scheduleKind")::text = 'once'::text) OR ("remainingOccurrences" IS NULL)) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("observationTransport" IS NOT NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ((("observationTransport" = 'checkpointedPull'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ((("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)) OR (("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)))) OR (("observationTransport" = 'socket'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)) OR (("observationTransport" = 'durablePush'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NOT NULL) AND ("observationStartsAt" IS NOT NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)))) OR (("deletedAt" IS NULL) AND ((kind)::text = ANY (ARRAY['prComment'::text, 'ciFailed'::text])) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sourceSessionId" IS NOT NULL) AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'sessionLifecycle'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NOT NULL) AND (jsonb_typeof(("sessionLifecycleEventsJson")::jsonb) = 'array'::text) AND (jsonb_array_length(("sessionLifecycleEventsJson")::jsonb) > 0) AND ("sessionLifecyclePolicyKind" IS NOT NULL) AND ((("sessionLifecyclePolicyKind" = 'currentTurn'::"AutomationSessionLifecyclePolicyKind") AND ("sourceSessionId" IS NOT NULL) AND (("subjectKind" IS NULL) OR ("subjectKind" = 'session'::text)) AND ("sourceTurnId" IS NOT NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'firstMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" > 0) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= "sessionLifecycleMatchCount"))) OR (("sessionLifecyclePolicyKind" = 'everyMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL))))) AND ("sourceRunId" IS NULL) AND ("sourceRunMachineId" IS NULL) AND ("runLifecycleConfigurationJson" IS NULL)) OR (((kind)::text = 'runLifecycle'::text) AND ("deletedAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ("sourceRunId" IS NOT NULL) AND ("runLifecycleConfigurationJson" IS NOT NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1)))) AND ((kind)::text <> 'action'::text) AND ("actionId" IS NULL) AND ("actionIdsJson" IS NULL) AND (phase IS NULL) AND (mode IS NULL) AND ("onFailure" IS NULL) AND ("consentForAutomationId" IS NULL) AND ("consentForTriggerId" IS NULL) AND ("consentedWorkflowRevision" IS NULL)) OR (((kind)::text = 'action'::text) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("scheduledAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ("sourceRunId" IS NULL) AND ("sourceRunMachineId" IS NULL) AND ("runLifecycleConfigurationJson" IS NULL) AND ((("deletedAt" IS NOT NULL) AND (enabled = false) AND ("definitionEnvelope" IS NULL) AND ("subjectKind" IS NULL) AND ("subjectKey" IS NULL) AND ("actionId" IS NULL) AND ("actionIdsJson" IS NULL) AND (phase IS NULL) AND (mode IS NULL) AND ("onFailure" IS NULL) AND ("consentForAutomationId" IS NULL) AND ("consentForTriggerId" IS NULL) AND ("consentedWorkflowRevision" IS NULL) AND ("reachesOthers" = false)) OR (("deletedAt" IS NULL) AND ((("definitionEnvelope" IS NOT NULL) AND ("actionIdsJson" IS NOT NULL) AND (jsonb_typeof(("actionIdsJson")::jsonb) = 'array'::text) AND (jsonb_array_length(("actionIdsJson")::jsonb) > 0) AND (phase IS NOT NULL) AND (phase = ANY (ARRAY['before'::text, 'after'::text])) AND ((mode IS NULL) OR (mode = ANY (ARRAY['wait'::text, 'notify'::text]))) AND (("onFailure" IS NULL) OR ("onFailure" = ANY (ARRAY['refuse'::text, 'ask'::text]))) AND ((phase = 'before'::text) OR ((mode IS NULL) AND ("onFailure" IS NULL))) AND ((mode IS NULL) OR (mode <> 'notify'::text) OR ("onFailure" IS NULL)) AND ("consentForAutomationId" IS NULL) AND ("consentForTriggerId" IS NULL) AND ("consentedWorkflowRevision" IS NULL)) OR (("consentForAutomationId" IS NOT NULL) AND ("consentForTriggerId" IS NOT NULL) AND ("consentedWorkflowRevision" IS NOT NULL) AND ("consentedWorkflowRevision" >= 0) AND ("definitionEnvelope" IS NULL) AND ("subjectKind" IS NULL) AND ("subjectKey" IS NULL) AND ("actionId" IS NULL) AND ("actionIdsJson" IS NULL) AND (phase IS NULL) AND (mode IS NULL) AND ("onFailure" IS NULL) AND ("reachesOthers" = false))))))) AND ((("subjectKind" IS NULL) AND ("subjectKey" IS NULL)) OR (("subjectKind" IS NOT NULL) AND ("subjectKey" IS NOT NULL))) AND (("deletedAt" IS NULL) OR (("subjectKind" IS NULL) AND ("subjectKey" IS NULL) AND ("reachesOthers" = false)))));
ALTER TABLE "DeploymentEnvironmentDeployer" ADD CONSTRAINT "DeploymentEnvironmentDeployer_values_check" CHECK (((purpose = ANY (ARRAY['deploy'::text, 'dataEdit'::text])) AND ("principalKind" = ANY (ARRAY['account'::text, 'team'::text, 'group'::text])) AND (("principalKind" = 'group'::text) = ("principalTeamId" IS NOT NULL))));
CREATE INDEX "AutomationTrigger_action_after_lookup_idx" ON "AutomationTrigger" USING gin ((("actionIdsJson")::jsonb) jsonb_path_ops) WHERE ((kind = 'action'::"AutomationTriggerKind") AND ("deletedAt" IS NULL) AND ("consentForAutomationId" IS NULL) AND (phase = 'after'::text));
CREATE INDEX "AutomationTrigger_action_before_lookup_idx" ON "AutomationTrigger" USING gin ((("actionIdsJson")::jsonb) jsonb_path_ops) WHERE ((kind = 'action'::"AutomationTriggerKind") AND ("deletedAt" IS NULL) AND ("consentForAutomationId" IS NULL) AND (phase = 'before'::text));
CREATE INDEX "ProjectSource_audience_live_gin" ON "ProjectSource" USING gin (audience jsonb_path_ops) WHERE ("deletedAt" IS NULL);
CREATE INDEX "ProjectSource_owner_live_gin" ON "ProjectSource" USING gin (owner jsonb_path_ops) WHERE ("deletedAt" IS NULL);
-- ==== kept: 20261118190000_release_ended_member_sandbox_bindings/migration.sql (verbatim)
UPDATE "ManagedMachine" AS machine
SET "admittedInput" = jsonb_set(machine."admittedInput", '{resourceBoundSessionEnded}', 'true'::jsonb)
WHERE machine."admittedInput"->>'acquisitionMode' = 'resource-bound'
  AND machine."admittedInput"->>'enrollmentAccountId' <> machine."custodianAccountId"
  AND machine."creationState" = 'active' AND machine."allocation" = 'bound' AND machine."archivedAt" IS NULL
  AND EXISTS (
    SELECT 1 FROM "Session" AS birth
    WHERE birth."managedCreationId" = machine.id AND birth."archivedAt" IS NOT NULL
      AND birth."accountId" = machine."admittedInput"->>'enrollmentAccountId'
  )
  AND NOT EXISTS (
    SELECT 1 FROM "Session" AS birth
    WHERE birth."managedCreationId" = machine.id AND birth."archivedAt" IS NULL
  );
-- ==== schema: prisma migrate diff (20261118193000_review_comment_round_attachment .. 20261127100000_add_team_plan_state)
-- DropForeignKey
ALTER TABLE "Deployment" DROP CONSTRAINT "Deployment_contentArtifactId_fkey";

-- DropForeignKey
ALTER TABLE "Deployment" DROP CONSTRAINT "Deployment_requestedByAccountId_fkey";

-- DropIndex
DROP INDEX "AccountEncryptionTransitionAutomationStage_transition_page_idx";

-- DropIndex
DROP INDEX "AccountEncryptionTransitionCollectionStage_transition_page_idx";

-- DropIndex
DROP INDEX "AccountSettingsSnapshot_accountId_version_idx";

-- DropIndex
DROP INDEX "PublicSessionShare_sessionId_idx";

-- DropIndex
DROP INDEX "PublicSessionShare_tokenHash_idx";

-- DropIndex
DROP INDEX "SessionSubagentCustody_scope_list_idx";

-- AlterTable
ALTER TABLE "AccountPluginIntent" ADD COLUMN     "projectScope" JSONB;

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "writtenByOthers" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "maxConcurrentRuns" INTEGER,
ADD COLUMN     "priority" INTEGER;

-- AlterTable
ALTER TABLE "AutomationRunAssignment" ADD COLUMN     "admittedMachineRole" TEXT;

-- AlterTable
ALTER TABLE "Deployment" ALTER COLUMN "requestedByAccountId" DROP NOT NULL,
ALTER COLUMN "contentArtifactId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "DeploymentEnvironment" ADD COLUMN     "telemetryPendingTargetLinkId" TEXT,
ADD COLUMN     "telemetryPendingTargetLinkRevision" INTEGER,
ADD COLUMN     "telemetryPendingTokenHash" TEXT;

-- AlterTable
ALTER TABLE "DiscussionAttachment" ADD COLUMN     "removedByAccountId" TEXT;

-- AlterTable
ALTER TABLE "ManagedMachine" ADD COLUMN     "lastSessionStartedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PluginWebhookEndpoint" ADD COLUMN     "providerRepositoryHookId" TEXT;

-- AlterTable
ALTER TABLE "ReviewMetadata" ADD COLUMN     "sourceSessionId" TEXT,
ADD COLUMN     "sourceSessionSeq" INTEGER,
ADD COLUMN     "workflowRunId" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "botPausedAt" BIGINT,
ADD COLUMN     "launchProfileDigest" TEXT,
ADD COLUMN     "runtimeActivityScheduledWake" JSONB;

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "toolOutputBytes" BYTEA,
ADD COLUMN     "toolOutputExpiredAfterDays" INTEGER;

-- AlterTable
ALTER TABLE "SessionPendingMessage" ADD COLUMN     "requesterBootstrap" JSONB;

-- AlterTable
ALTER TABLE "SessionTurn" ADD COLUMN     "automationLifecycleFactsJson" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "logoStoredSizeBytes" BIGINT,
ADD COLUMN     "paidSeats" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "planEndsAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "UploadedFile" ADD COLUMN     "storedSizeBytes" BIGINT;

-- AlterTable
ALTER TABLE "review_comments" ADD COLUMN     "round_ordinal" INTEGER;

-- CreateTable
CREATE TABLE "AccountPluginDeclarationBody" (
    "accountId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "declarationDigest" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,

    CONSTRAINT "AccountPluginDeclarationBody_pkey" PRIMARY KEY ("accountId","pluginId","declarationDigest")
);

-- CreateTable
CREATE TABLE "OrganizationFolderAssignment" (
    "accountId" TEXT NOT NULL,
    "entityKind" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,

    CONSTRAINT "OrganizationFolderAssignment_pkey" PRIMARY KEY ("accountId","entityKind","entityId")
);

-- CreateTable
CREATE TABLE "QualifiedConnectedAccountUsageRefusal" (
    "accountId" TEXT NOT NULL,
    "qualifiedIdentityDigest" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qcau_refusal_key" PRIMARY KEY ("accountId","qualifiedIdentityDigest","credentialId")
);

-- CreateIndex
CREATE INDEX "OrganizationFolderAssignment_accountId_folderId_idx" ON "OrganizationFolderAssignment"("accountId" ASC, "folderId" ASC);

-- CreateIndex
CREATE INDEX "OrganizationFolderAssignment_folderId_idx" ON "OrganizationFolderAssignment"("folderId" ASC);

-- CreateIndex
CREATE INDEX "qcau_refusal_credential_idx" ON "QualifiedConnectedAccountUsageRefusal"("credentialId" ASC);

-- CreateIndex
CREATE INDEX "Deployment_requestedByAccountId_state_idx" ON "Deployment"("requestedByAccountId" ASC, "state" ASC);

-- CreateIndex
CREATE INDEX "ManagedMachine_preset_usage_idx" ON "ManagedMachine"("homeId" ASC, "presetId" ASC, "lastSessionStartedAt" ASC);

-- CreateIndex
CREATE INDEX "ReviewMetadata_sourceSessionId_state_startedAt_artifactId_idx" ON "ReviewMetadata"("sourceSessionId" ASC, "state" ASC, "startedAt" DESC, "artifactId" ASC);

-- CreateIndex
CREATE INDEX "ReviewMetadata_workflowRunId_idx" ON "ReviewMetadata"("workflowRunId" ASC);

-- CreateIndex
CREATE INDEX "review_comments_review_id_round_ordinal_idx" ON "review_comments"("review_id" ASC, "round_ordinal" ASC);

-- AddForeignKey
ALTER TABLE "AccountPluginDeclarationBody" ADD CONSTRAINT "AccountPluginDeclarationBody_accountId_pluginId_fkey" FOREIGN KEY ("accountId", "pluginId") REFERENCES "AccountPluginIntent"("accountId", "pluginId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_requestedByAccountId_fkey" FOREIGN KEY ("requestedByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationFolderAssignment" ADD CONSTRAINT "OrganizationFolderAssignment_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationFolderAssignment" ADD CONSTRAINT "OrganizationFolderAssignment_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "SessionOrganizationFolder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualifiedConnectedAccountUsageRefusal" ADD CONSTRAINT "qcau_refusal_account_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualifiedConnectedAccountUsageRefusal" ADD CONSTRAINT "qcau_refusal_credential_fkey" FOREIGN KEY ("credentialId") REFERENCES "ServiceAccountToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261118193000_review_comment_round_attachment .. 20261127100000_add_team_plan_state)
ALTER TABLE "AutomationTrigger" DROP CONSTRAINT IF EXISTS "AutomationTrigger_arm_check";
ALTER TABLE "DeploymentTargetLink" DROP CONSTRAINT IF EXISTS "DeploymentTargetLink_values_check";
ALTER TABLE "PluginWebhookDelivery" DROP CONSTRAINT IF EXISTS "PluginWebhookDelivery_verifier_kind_check";
ALTER TABLE "PluginWebhookRoute" DROP CONSTRAINT IF EXISTS "PluginWebhookRoute_verifier_kind_check";
ALTER TABLE "AutomationTrigger" ADD CONSTRAINT "AutomationTrigger_arm_check" CHECK ((((((((("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind <> 'pluginEvent'::"AutomationTriggerKind") AND ("nextRunAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'schedule'::"AutomationTriggerKind") AND ("scheduleKind" IS NOT NULL) AND ((("scheduleKind" = 'cron'::"AutomationScheduleKind") AND ("scheduleExpr" IS NOT NULL) AND ("everyMs" IS NULL) AND ("scheduledAt" IS NULL)) OR (("scheduleKind" = 'interval'::"AutomationScheduleKind") AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NOT NULL) AND ("scheduledAt" IS NULL)) OR ((("scheduleKind")::text = 'once'::text) AND ("scheduledAt" IS NOT NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1)))) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ((("scheduleKind")::text = 'once'::text) OR ("remainingOccurrences" IS NULL)) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("observationTransport" IS NOT NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ((("observationTransport" = 'checkpointedPull'::"AutomationObservationTransport") AND (("webhookEndpointId" IS NULL) OR ("watcherMachineId" IS NOT NULL)) AND ("observationStartsAt" IS NULL) AND ((("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)) OR (("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)))) OR (("observationTransport" = 'socket'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)) OR (("observationTransport" = 'durablePush'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NOT NULL) AND ("observationStartsAt" IS NOT NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)))) OR (("deletedAt" IS NULL) AND ((kind)::text = ANY (ARRAY['prComment'::text, 'ciFailed'::text])) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sourceSessionId" IS NOT NULL) AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'sessionLifecycle'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NOT NULL) AND (jsonb_typeof(("sessionLifecycleEventsJson")::jsonb) = 'array'::text) AND (jsonb_array_length(("sessionLifecycleEventsJson")::jsonb) > 0) AND ("sessionLifecyclePolicyKind" IS NOT NULL) AND ((("sessionLifecyclePolicyKind" = 'currentTurn'::"AutomationSessionLifecyclePolicyKind") AND ("sourceSessionId" IS NOT NULL) AND (("subjectKind" IS NULL) OR ("subjectKind" = 'session'::text)) AND ("sourceTurnId" IS NOT NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'firstMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" > 0) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= "sessionLifecycleMatchCount"))) OR (("sessionLifecyclePolicyKind" = 'everyMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL))))) AND ("sourceRunId" IS NULL) AND ("sourceRunMachineId" IS NULL) AND ("runLifecycleConfigurationJson" IS NULL)) OR (((kind)::text = 'runLifecycle'::text) AND ("deletedAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ("sourceRunId" IS NOT NULL) AND ("runLifecycleConfigurationJson" IS NOT NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1)))) AND ((kind)::text <> 'action'::text) AND ("actionId" IS NULL) AND ("actionIdsJson" IS NULL) AND (phase IS NULL) AND (mode IS NULL) AND ("onFailure" IS NULL) AND ("consentForAutomationId" IS NULL) AND ("consentForTriggerId" IS NULL) AND ("consentedWorkflowRevision" IS NULL)) OR (((kind)::text = 'action'::text) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("scheduledAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ("sourceRunId" IS NULL) AND ("sourceRunMachineId" IS NULL) AND ("runLifecycleConfigurationJson" IS NULL) AND ((("deletedAt" IS NOT NULL) AND (enabled = false) AND ("definitionEnvelope" IS NULL) AND ("subjectKind" IS NULL) AND ("subjectKey" IS NULL) AND ("actionId" IS NULL) AND ("actionIdsJson" IS NULL) AND (phase IS NULL) AND (mode IS NULL) AND ("onFailure" IS NULL) AND ("consentForAutomationId" IS NULL) AND ("consentForTriggerId" IS NULL) AND ("consentedWorkflowRevision" IS NULL) AND ("reachesOthers" = false)) OR (("deletedAt" IS NULL) AND ((("definitionEnvelope" IS NOT NULL) AND ("actionIdsJson" IS NOT NULL) AND (jsonb_typeof(("actionIdsJson")::jsonb) = 'array'::text) AND (jsonb_array_length(("actionIdsJson")::jsonb) > 0) AND (phase IS NOT NULL) AND (phase = ANY (ARRAY['before'::text, 'after'::text])) AND ((mode IS NULL) OR (mode = ANY (ARRAY['wait'::text, 'notify'::text]))) AND (("onFailure" IS NULL) OR ("onFailure" = ANY (ARRAY['refuse'::text, 'ask'::text]))) AND ((phase = 'before'::text) OR ((mode IS NULL) AND ("onFailure" IS NULL))) AND ((mode IS NULL) OR (mode <> 'notify'::text) OR ("onFailure" IS NULL)) AND ("consentForAutomationId" IS NULL) AND ("consentForTriggerId" IS NULL) AND ("consentedWorkflowRevision" IS NULL)) OR (("consentForAutomationId" IS NOT NULL) AND ("consentForTriggerId" IS NOT NULL) AND ("consentedWorkflowRevision" IS NOT NULL) AND ("consentedWorkflowRevision" >= 0) AND ("definitionEnvelope" IS NULL) AND ("subjectKind" IS NULL) AND ("subjectKey" IS NULL) AND ("actionId" IS NULL) AND ("actionIdsJson" IS NULL) AND (phase IS NULL) AND (mode IS NULL) AND ("onFailure" IS NULL) AND ("reachesOthers" = false))))))) AND ((("subjectKind" IS NULL) AND ("subjectKey" IS NULL)) OR (("subjectKind" IS NOT NULL) AND ("subjectKey" IS NOT NULL))) AND (("deletedAt" IS NULL) OR (("subjectKind" IS NULL) AND ("subjectKey" IS NULL) AND ("reachesOthers" = false)))));
ALTER TABLE "DeploymentTargetLink" ADD CONSTRAINT "DeploymentTargetLink_values_check" CHECK (((revision >= 1) AND ("contentHeaderVersion" >= 1) AND ("contentBodyVersion" >= 1) AND (state = ANY (ARRAY['none'::text, 'configured'::text, 'provisioned'::text, 'deployed'::text, 'detached'::text])) AND ((("sourceKind" = 'host'::text) AND (role = 'runtime'::text) AND ("targetKind" = 'ownServer'::text) AND ("hostTargetId" IS NOT NULL) AND ("pluginId" IS NULL) AND ("contributionLocalId" IS NULL)) OR (("sourceKind" = 'plugin'::text) AND (role = ANY (ARRAY['runtime'::text, 'data'::text])) AND ("hostTargetId" IS NULL) AND (length(TRIM(BOTH FROM "targetKind")) > 0) AND ("pluginId" IS NOT NULL) AND (length(TRIM(BOTH FROM "pluginId")) > 0) AND ("contributionLocalId" IS NOT NULL) AND (length(TRIM(BOTH FROM "contributionLocalId")) > 0)))));
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying])::text[])));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying])::text[])));
-- ==== kept: 20261127100100_carry_retained_sessions_to_machine_only/migration.sql (verbatim)
UPDATE "Session" SET "currentStorageState" = 'machine_only'
WHERE "cloudCopyLeftAt" IS NOT NULL AND "currentStorageState" = 'hosted';
-- ==== schema: prisma migrate diff (20261128110000_workflow_destination_progress .. 20261128110000_workflow_destination_progress)
-- CreateTable
CREATE TABLE "WorkflowRunDestination" (
    "rootRecordId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "contentEnvelope" TEXT NOT NULL,

    CONSTRAINT "WorkflowRunDestination_pkey" PRIMARY KEY ("rootRecordId","ordinal")
);

-- AddForeignKey
ALTER TABLE "WorkflowRunDestination" ADD CONSTRAINT "WorkflowRunDestination_rootRecordId_fkey" FOREIGN KEY ("rootRecordId") REFERENCES "WorkflowRunInvocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261128145500_account_sign_in/migration.sql (verbatim)
ALTER TABLE "Machine" RENAME COLUMN "terminalAuthRequestId" TO "signInId";
ALTER INDEX "Machine_terminalAuthRequestId_key" RENAME TO "Machine_signInId_key";

CREATE TABLE "AccountSignIn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "method" TEXT,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    CONSTRAINT "AccountSignIn_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "AccountSignIn_accountId_createdAt_idx" ON "AccountSignIn"("accountId", "createdAt");
-- ==== schema: prisma migrate diff (20261129150000_deployment_approval_profile .. 20261202135500_add_usage_evidence_and_retention_indexes)
-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "legacySignInsRevoked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AccountLiveActivityTarget" ADD COLUMN     "previewCeiling" TEXT;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "subjectKey" TEXT,
ADD COLUMN     "subjectKind" TEXT;

-- AlterTable
ALTER TABLE "ConnectedServiceAuthGroup" ADD COLUMN     "active_team_credential_member_key" TEXT;

-- AlterTable
ALTER TABLE "ConnectedServiceAuthGroupMember" ADD COLUMN     "team_credential_resource_id" TEXT,
ALTER COLUMN "credential_id" DROP NOT NULL,
ALTER COLUMN "qualified_identity_digest" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Deployment" ADD COLUMN     "approvalProfileId" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "managedCreationInPlace" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TeamCredentialResource" ADD COLUMN     "quotaVisible" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE INDEX "AccountAuthRequest_createdAt_idx" ON "AccountAuthRequest"("createdAt" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_account_subject_created_id_idx" ON "AutomationRun"("accountId" ASC, "subjectKind" ASC, "subjectKey" ASC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationRun_account_trigger_state_finished_idx" ON "AutomationRun"("accountId" ASC, "triggerId" ASC, "state" ASC, "finishedAt" DESC, "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationRun_automation_origin_started_id_idx" ON "AutomationRun"("automationId" ASC, "originKind" ASC, "startedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationRun_trigger_cause_created_id_state_idx" ON "AutomationRun"("triggerId" ASC, "causeKind" ASC, "causeTriggerKind" ASC, "createdAt" DESC, "id" DESC, "state" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_trigger_origin_started_id_idx" ON "AutomationRun"("triggerId" ASC, "originKind" ASC, "startedAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "csagm_group_team_resource_key" ON "ConnectedServiceAuthGroupMember"("groupDbId" ASC, "team_credential_resource_id" ASC);

-- CreateIndex
CREATE INDEX "csagm_team_resource_idx" ON "ConnectedServiceAuthGroupMember"("team_credential_resource_id" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionRow_own_recency_idx" ON "PluginCollectionRow"("accountId" ASC, "pluginId" ASC, "collectionId" ASC, "deletedAt" ASC, "updatedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "PluginCollectionRow_shared_recency_idx" ON "PluginCollectionRow"("pluginId" ASC, "collectionId" ASC, "deletedAt" ASC, "updatedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "SessionTurn_sessionId_startedAt_terminalAt_idx" ON "SessionTurn"("sessionId" ASC, "startedAt" ASC, "terminalAt" ASC);

-- CreateIndex
CREATE INDEX "TerminalAuthRequest_createdAt_idx" ON "TerminalAuthRequest"("createdAt" ASC);

-- CreateIndex
CREATE INDEX "UsageEvent_observedAt_idx" ON "UsageEvent"("observedAt" ASC);

-- AddForeignKey
ALTER TABLE "ConnectedServiceAuthGroupMember" ADD CONSTRAINT "csagm_team_resource_fkey" FOREIGN KEY ("team_credential_resource_id") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261129150000_deployment_approval_profile .. 20261202135500_add_usage_evidence_and_retention_indexes)
ALTER TABLE "ConnectedServiceAuthGroup" ADD CONSTRAINT "csag_active_arm_check" CHECK (((active_team_credential_member_key IS NULL) OR (active_connected_account_id IS NULL)));
ALTER TABLE "ConnectedServiceAuthGroupMember" ADD CONSTRAINT "csagm_source_arm_check" CHECK ((((team_credential_resource_id IS NULL) AND (credential_id IS NOT NULL) AND (qualified_identity_digest IS NOT NULL)) OR ((team_credential_resource_id IS NOT NULL) AND (credential_id IS NULL) AND (qualified_identity_digest IS NULL))));
CREATE INDEX "DiscussionMessage_openProposalAttention_idx" ON "DiscussionMessage" USING btree ("discussionId", "createdAt" DESC, id DESC) WHERE ("docEditProposalDispositionV1" = '{"state": "open"}'::jsonb);
-- ==== kept: 20261202172000_hosted_voice_lease_reservation/migration.sql (verbatim)
ALTER TABLE "VoiceSessionLease" RENAME COLUMN "elevenLabsAgentId" TO "providerBindingRef";
ALTER TABLE "VoiceSessionLease" ALTER COLUMN "providerBindingRef" DROP NOT NULL;
ALTER TABLE "VoiceSessionLease" ADD COLUMN "reservedSeconds" INTEGER;

-- Historical leases recorded their admitted window as timestamps.
UPDATE "VoiceSessionLease"
SET "reservedSeconds" = GREATEST(0, ROUND(EXTRACT(EPOCH FROM ("expiresAt" - "createdAt"))))::INTEGER;

ALTER TABLE "VoiceSessionLease" ALTER COLUMN "reservedSeconds" SET NOT NULL;
-- ==== schema: prisma migrate diff (20261202210000_deployment_analytics_events .. 20261204000500_hosted_deployment_receipt)
-- AlterTable
ALTER TABLE "Deployment" ADD COLUMN     "acceptedHostedOperation" JSONB;

-- AlterTable
ALTER TABLE "DeploymentEnvironment" ADD COLUMN     "analyticsPublicKeyHash" TEXT,
ADD COLUMN     "telemetryEventsEnabled" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "controllerMachineId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "PluginWebhookDelivery" ADD COLUMN     "automationRunId" TEXT,
ADD COLUMN     "executionTarget" JSONB,
ADD COLUMN     "repliedAt" TIMESTAMP(3),
ADD COLUMN     "statusNoticeOutcome" TEXT,
ADD COLUMN     "statusNoticeSentAt" TIMESTAMP(3),
ALTER COLUMN "targetMachineId" DROP NOT NULL,
ALTER COLUMN "targetMachineInstallationId" DROP NOT NULL,
ALTER COLUMN "targetMaterializationId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "PluginWebhookEndpoint" ADD COLUMN     "executionTarget" JSONB,
ADD COLUMN     "routingPolicy" JSONB,
ADD COLUMN     "telegramStatusNoticeBinding" JSONB,
ALTER COLUMN "providerInstallationId" SET DATA TYPE VARCHAR(64);

-- AlterTable
ALTER TABLE "VoiceSessionLease" ADD COLUMN     "attestedDurationSeconds" INTEGER,
ADD COLUMN     "claimedAt" TIMESTAMP(3),
ADD COLUMN     "endedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "plugin_webhook_delivery_account_run_idx" ON "PluginWebhookDelivery"("accountId" ASC, "automationRunId" ASC);
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261202210000_deployment_analytics_events .. 20261204000500_hosted_deployment_receipt)
ALTER TABLE "PluginWebhookDelivery" DROP CONSTRAINT IF EXISTS "PluginWebhookDelivery_verifier_kind_check";
ALTER TABLE "PluginWebhookEndpoint" DROP CONSTRAINT IF EXISTS "PluginWebhookEndpoint_provider_installation_check";
ALTER TABLE "PluginWebhookRoute" DROP CONSTRAINT IF EXISTS "PluginWebhookRoute_verifier_kind_check";
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying, 'telegram_secret_token_v1'::character varying, 'slack_events_hmac_v1'::character varying, 'inbound_email_webhook_v1'::character varying, 'discord_gateway_v1'::character varying])::text[])));
ALTER TABLE "PluginWebhookEndpoint" ADD CONSTRAINT "PluginWebhookEndpoint_provider_installation_check" CHECK ((((("routingKind")::text = 'accountEndpoint'::text) AND ("providerInstallationId" IS NULL)) OR ((("routingKind")::text = 'providerInstallation'::text) AND (("providerInstallationId" IS NOT NULL) OR (("releasedAt" IS NOT NULL) AND (enabled = false))))));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying, 'telegram_secret_token_v1'::character varying, 'slack_events_hmac_v1'::character varying, 'inbound_email_webhook_v1'::character varying, 'discord_gateway_v1'::character varying])::text[])));
ALTER TABLE "PluginWebhookEndpoint" ALTER COLUMN "providerInstallationId" TYPE character varying(64) COLLATE "pg_catalog"."C";
-- ==== kept: 20261204000500_redact_e2ee_domain_origins/migration.sql (verbatim)
-- Keep verification while removing historical E2EE Domain addresses.
UPDATE "DeploymentDomain" AS domain
SET "capturedPlacements" = CASE jsonb_typeof(domain."capturedPlacements")
    WHEN 'object' THEN jsonb_set(domain."capturedPlacements" - 'analyticsOrigin', '{publicHttpsVerified}', 'true')
    WHEN 'array' THEN (
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(value->'analyticsOrigin') = 'string'
            THEN jsonb_set(value - 'analyticsOrigin', '{publicHttpsVerified}', 'true')
            ELSE value END ORDER BY ordinal)
        FROM jsonb_array_elements(domain."capturedPlacements") WITH ORDINALITY AS captures(value, ordinal)
    )
END
FROM "Artifact" AS artifact JOIN "Account" AS account ON account."id" = artifact."accountId"
WHERE domain."contentArtifactId" = artifact."id" AND account."encryptionMode" = 'e2ee'
    AND (jsonb_typeof(domain."capturedPlacements"->'analyticsOrigin') = 'string'
        OR (jsonb_typeof(domain."capturedPlacements") = 'array'
            AND domain."capturedPlacements" @? '$[*].analyticsOrigin ? (@.type() == "string")'));
-- ==== schema: prisma migrate diff (20261204115500_hosted_voice_packs_and_usage_bucket .. 20261205213000_account_pq_signing_enrollment)
-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "planVoiceBillingBlocked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pqEnrollmentIncumbentSignature" BYTEA,
ADD COLUMN     "pqEnrollmentPossessionSignature" BYTEA,
ADD COLUMN     "pqEnrollmentPredecessorInstallations" JSONB,
ADD COLUMN     "pqSigningPublicKey" BYTEA,
ADD COLUMN     "xWingContentPublicKey" BYTEA;

-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "cloudJobKind" TEXT,
ADD COLUMN     "cloudMediaHandoffs" JSONB,
ADD COLUMN     "cloudScheduledPostId" TEXT,
ADD COLUMN     "cloudSiteId" TEXT,
ADD COLUMN     "cloudTeamId" TEXT;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "admittedPresetPlacement" JSONB,
ADD COLUMN     "claimedByWorkerId" TEXT,
ADD COLUMN     "cloudJobKind" TEXT,
ADD COLUMN     "cloudMediaHandoffs" JSONB,
ADD COLUMN     "cloudScheduledPostId" TEXT,
ADD COLUMN     "cloudSiteId" TEXT,
ADD COLUMN     "cloudTeamId" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "planVoiceBillingBlocked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "VoiceConversation" ADD COLUMN     "providerUsage" JSONB;

-- AlterTable
ALTER TABLE "VoiceSessionLease" ADD COLUMN     "lastHeartbeatAt" TIMESTAMP(3),
ADD COLUMN     "packReservedSeconds" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "providerUsage" JSONB,
ADD COLUMN     "purpose" TEXT NOT NULL DEFAULT 'conversation';

-- CreateTable
CREATE TABLE "HostedSandboxLease" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "managedMachineId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "resourceTier" TEXT NOT NULL,
    "providerResourceId" TEXT,
    "resource" JSONB,
    "reservedCredits" INTEGER NOT NULL,
    "includedReservedCredits" INTEGER NOT NULL,
    "settledCredits" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "hibernatedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "fenceToken" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HostedSandboxLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HostedUsageBucket" (
    "ownerKind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "settled" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HostedUsageBucket_pkey" PRIMARY KEY ("ownerKind","ownerId","period","metric")
);

-- CreateTable
CREATE TABLE "SandboxCreditEntry" (
    "key" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SandboxCreditEntry_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "SessionManagerNotice" (
    "sessionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "acknowledged" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "SessionManagerNotice_pkey" PRIMARY KEY ("sessionId")
);

-- CreateTable
CREATE TABLE "SessionUsageLimitWait" (
    "sessionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "armed" BOOLEAN NOT NULL,
    "intentRevision" INTEGER NOT NULL,
    "dueAtMs" BIGINT,

    CONSTRAINT "SessionUsageLimitWait_pkey" PRIMARY KEY ("sessionId")
);

-- CreateTable
CREATE TABLE "VoicePackCreditEntry" (
    "key" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "polarOrderId" TEXT,
    "seconds" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoicePackCreditEntry_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "HostedSandboxLease_accountId_status_idx" ON "HostedSandboxLease"("accountId" ASC, "status" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "HostedSandboxLease_managedMachineId_key" ON "HostedSandboxLease"("managedMachineId" ASC);

-- CreateIndex
CREATE INDEX "HostedSandboxLease_status_expiresAt_idx" ON "HostedSandboxLease"("status" ASC, "expiresAt" ASC);

-- CreateIndex
CREATE INDEX "HostedUsageBucket_period_metric_idx" ON "HostedUsageBucket"("period" ASC, "metric" ASC);

-- CreateIndex
CREATE INDEX "SandboxCreditEntry_accountId_bucket_idx" ON "SandboxCreditEntry"("accountId" ASC, "bucket" ASC);

-- CreateIndex
CREATE INDEX "SessionManagerNotice_account_pending_idx" ON "SessionManagerNotice"("accountId" ASC, "acknowledged" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "SessionUsageLimitWait_account_armed_idx" ON "SessionUsageLimitWait"("accountId" ASC, "armed" ASC, "sessionId" ASC);

-- CreateIndex
CREATE INDEX "VoicePackCreditEntry_accountId_idx" ON "VoicePackCreditEntry"("accountId" ASC);

-- CreateIndex
CREATE INDEX "VoicePackCreditEntry_accountId_polarOrderId_idx" ON "VoicePackCreditEntry"("accountId" ASC, "polarOrderId" ASC);

-- CreateIndex
CREATE INDEX "Automation_account_cloud_site_idx" ON "Automation"("accountId" ASC, "cloudSiteId" ASC, "deletedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_cloud_due_idx" ON "AutomationRun"("cloudJobKind" ASC, "state" ASC, "dueAt" ASC);

-- CreateIndex
CREATE INDEX "AutomationRun_cloud_lease_idx" ON "AutomationRun"("cloudJobKind" ASC, "state" ASC, "leaseExpiresAt" ASC);

-- AddForeignKey
ALTER TABLE "HostedSandboxLease" ADD CONSTRAINT "HostedSandboxLease_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SandboxCreditEntry" ADD CONSTRAINT "SandboxCreditEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionManagerNotice" ADD CONSTRAINT "SessionManagerNotice_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionUsageLimitWait" ADD CONSTRAINT "SessionUsageLimitWait_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoicePackCreditEntry" ADD CONSTRAINT "VoicePackCreditEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261204115500_hosted_voice_packs_and_usage_bucket .. 20261205213000_account_pq_signing_enrollment)
ALTER TABLE "AutomationRun" DROP CONSTRAINT IF EXISTS "AutomationRun_execution_input_arm_check";
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_execution_input_arm_check" CHECK (((state <> ALL (ARRAY['queued'::"AutomationRunState", 'claimed'::"AutomationRunState", 'running'::"AutomationRunState"])) OR ("executionInputEnvelope" IS NOT NULL) OR ("workflowAcceptedSnapshotEnvelope" IS NOT NULL) OR ("cloudJobKind" IS NOT NULL) OR ((state = ANY (ARRAY['queued'::"AutomationRunState", 'claimed'::"AutomationRunState"])) AND ("startedAt" IS NULL) AND ("finishedAt" IS NULL) AND ("producedSessionId" IS NULL) AND ("summaryCiphertext" IS NULL) AND ("resultEnvelope" IS NULL) AND ("executionAttempt" = 0) AND ("executionDispatchCommittedAt" IS NULL) AND (("executionDispatchState" IS NULL) OR ("executionDispatchState" = 'notStarted'::"AutomationExecutionDispatchState")) AND ("executionNativeRunId" IS NULL) AND ("executionNativeCallId" IS NULL) AND ("executionNativeSidechainId" IS NULL))));
-- ==== kept: 20261205214500_machine_installation_key_provenance/migration.sql (transaction wrapper removed)
ALTER TABLE "Machine" ADD COLUMN "installationKeyIsPredecessor" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Machine" ALTER COLUMN "installationKeyIsPredecessor" SET DEFAULT false;
-- ==== schema: prisma migrate diff (20261205214600_account_scoped_write_policy .. 20261205230000_operator_economics)
-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "accountScopedWriteV2At" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AccountDailyCostRollup" (
    "accountId" TEXT NOT NULL,
    "dayKey" TEXT NOT NULL,
    "voiceCents" INTEGER NOT NULL DEFAULT 0,
    "analyticsCents" INTEGER NOT NULL DEFAULT 0,
    "growthCents" INTEGER NOT NULL DEFAULT 0,
    "alwaysOnCents" INTEGER NOT NULL DEFAULT 0,
    "sandboxCents" INTEGER NOT NULL DEFAULT 0,
    "storageCents" INTEGER NOT NULL DEFAULT 0,
    "relayCents" INTEGER NOT NULL DEFAULT 0,
    "resetsEstimatedCents" INTEGER NOT NULL DEFAULT 0,
    "totalCents" INTEGER NOT NULL DEFAULT 0,
    "measuredMask" INTEGER NOT NULL DEFAULT 0,
    "vaultBytes" BIGINT NOT NULL DEFAULT 0,
    "artifactBytes" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountDailyCostRollup_pkey" PRIMARY KEY ("accountId","dayKey")
);

-- CreateTable
CREATE TABLE "BillingRevenueEntry" (
    "id" TEXT NOT NULL,
    "accountId" TEXT,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "relatedEntryId" TEXT,
    "providerTransactionId" TEXT,
    "disputeId" TEXT,
    "grossCents" INTEGER NOT NULL,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "feeEstimated" BOOLEAN NOT NULL DEFAULT true,
    "netCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "featureKey" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingRevenueEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OperatorCostRateVersion" (
    "version" INTEGER NOT NULL,
    "rates" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OperatorCostRateVersion_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE "OperatorFixedCostEntry" (
    "id" TEXT NOT NULL,
    "monthKey" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OperatorFixedCostEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountDailyCostRollup_dayKey_idx" ON "AccountDailyCostRollup"("dayKey" ASC);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_accountId_occurredAt_idx" ON "BillingRevenueEntry"("accountId" ASC, "occurredAt" ASC);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_occurredAt_currency_idx" ON "BillingRevenueEntry"("occurredAt" ASC, "currency" ASC);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_provider_disputeId_idx" ON "BillingRevenueEntry"("provider" ASC, "disputeId" ASC);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_provider_providerTransactionId_idx" ON "BillingRevenueEntry"("provider" ASC, "providerTransactionId" ASC);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_relatedEntryId_idx" ON "BillingRevenueEntry"("relatedEntryId" ASC);

-- CreateIndex
CREATE INDEX "OperatorFixedCostEntry_monthKey_currency_idx" ON "OperatorFixedCostEntry"("monthKey" ASC, "currency" ASC);

-- CreateIndex
CREATE INDEX "VoiceConversation_createdAt_id_idx" ON "VoiceConversation"("createdAt" ASC, "id" ASC);

-- AddForeignKey
ALTER TABLE "BillingRevenueEntry" ADD CONSTRAINT "BillingRevenueEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingRevenueEntry" ADD CONSTRAINT "BillingRevenueEntry_relatedEntryId_fkey" FOREIGN KEY ("relatedEntryId") REFERENCES "BillingRevenueEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20261206000000_cloud_plan_grants/migration.sql (verbatim)
-- CreateTable
CREATE TABLE "PlanGrant" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageGrantBatch" (
    "id" TEXT NOT NULL,
    "meter" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "selection" JSONB,
    "cursor" TEXT,
    "issuedByAccountId" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageGrantBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UsageGrant" (
    "id" TEXT NOT NULL,
    "ownerKind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "meter" TEXT NOT NULL,
    "period" TEXT,
    "amount" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "tokenHash" TEXT,
    "batchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HostedUsageAttribution" (
    "ownerKind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "settled" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HostedUsageAttribution_pkey" PRIMARY KEY ("ownerKind","ownerId","period","metric","accountId")
);


-- Preserve existing manual awards before the column-only bypass is removed.
INSERT INTO "PlanGrant" ("id", "accountId", "planId", "source", "startsAt", "endsAt", "updatedAt")
SELECT 'legacy:' || "id", "id", "plan", 'legacy', "createdAt", "planEndsAt", CURRENT_TIMESTAMP
FROM "Account" WHERE "planSource" = 'manual' AND "plan" IS NOT NULL;

-- CreateIndex
CREATE INDEX "PlanGrant_accountId_revokedAt_endsAt_idx" ON "PlanGrant"("accountId", "revokedAt", "endsAt");

-- CreateIndex
CREATE INDEX "PlanGrant_startsAt_endsAt_idx" ON "PlanGrant"("startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "UsageGrantBatch_status_createdAt_idx" ON "UsageGrantBatch"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UsageGrant_tokenHash_key" ON "UsageGrant"("tokenHash");

-- CreateIndex
CREATE INDEX "UsageGrant_ownerKind_ownerId_meter_period_status_idx" ON "UsageGrant"("ownerKind", "ownerId", "meter", "period", "status");

-- CreateIndex
CREATE INDEX "UsageGrant_accountId_meter_status_period_idx" ON "UsageGrant"("accountId", "meter", "status", "period");

-- CreateIndex
CREATE INDEX "UsageGrant_teamId_meter_status_period_idx" ON "UsageGrant"("teamId", "meter", "status", "period");

-- CreateIndex
CREATE UNIQUE INDEX "UsageGrant_batchId_accountId_meter_key" ON "UsageGrant"("batchId", "accountId", "meter");

-- CreateIndex
CREATE UNIQUE INDEX "UsageGrant_batchId_teamId_meter_key" ON "UsageGrant"("batchId", "teamId", "meter");

-- CreateIndex
CREATE INDEX "HostedUsageAttribution_accountId_period_metric_idx" ON "HostedUsageAttribution"("accountId", "period", "metric");

-- CreateIndex
CREATE INDEX "Account_plan_planEndsAt_idx" ON "Account"("plan", "planEndsAt");

-- AddForeignKey
ALTER TABLE "PlanGrant" ADD CONSTRAINT "PlanGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageGrant" ADD CONSTRAINT "UsageGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageGrant" ADD CONSTRAINT "UsageGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageGrant" ADD CONSTRAINT "UsageGrant_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "UsageGrantBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HostedUsageAttribution" ADD CONSTRAINT "HostedUsageAttribution_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: prisma migrate diff (20261206010000_team_seat_requests .. 20261206042200_machine_content_root_upgrade)
-- CreateEnum
CREATE TYPE "TeamSeatRequestStatus" AS ENUM ('pending_approval', 'pending_confirmation', 'confirmed', 'cancelled');

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "contentRootUpgradeV1" JSONB;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "recordAssociationKey" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "autoApproveSeats" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "TeamSeatRequest" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "invitationId" TEXT,
    "requestedRole" "TeamRole" NOT NULL,
    "historyAccess" "SessionHistoryAccess" NOT NULL,
    "status" "TeamSeatRequestStatus" NOT NULL DEFAULT 'pending_approval',
    "provisionedIdentityId" TEXT,
    "teamIdentityConnectionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamSeatRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamSeatRequest_invitationId_key" ON "TeamSeatRequest"("invitationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "TeamSeatRequest_teamId_accountId_key" ON "TeamSeatRequest"("teamId" ASC, "accountId" ASC);

-- CreateIndex
CREATE INDEX "TeamSeatRequest_teamId_status_createdAt_id_idx" ON "TeamSeatRequest"("teamId" ASC, "status" ASC, "createdAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "Session_account_record_association_idx" ON "Session"("accountId" ASC, "recordAssociationKey" ASC, "createdAt" ASC, "id" ASC);

-- AddForeignKey
ALTER TABLE "TeamSeatRequest" ADD CONSTRAINT "TeamSeatRequest_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamSeatRequest" ADD CONSTRAINT "TeamSeatRequest_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "TeamInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamSeatRequest" ADD CONSTRAINT "TeamSeatRequest_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261206050000_invalidate_predecessor_pairing_requests/migration.sql (verbatim)
-- Pairing responses and pending receiver requests from 0.2 must not cross the cutover.
DELETE FROM "AccountAuthRequest";
DELETE FROM "TerminalAuthRequest";
DELETE FROM "AuthPairingSession" WHERE "flow" = 'direct_qr' AND "requestedBindingProof" IS NULL;
-- ==== schema: prisma migrate diff (20261206050000_linear_webhook_verifier .. 20261206121000_community_index)
-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "accountScopedResealComplete" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "pqRecoveryHistoryCapsule" BYTEA,
ADD COLUMN     "pqRecoveryRotationProofV1" JSONB;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "workflowHasCleanup" BOOLEAN;

-- AlterTable
ALTER TABLE "DiscussionMessage" ADD COLUMN     "publicReviewEmail" JSONB,
ADD COLUMN     "publicReviewGuestHash" TEXT,
ADD COLUMN     "publicReviewHidden" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "publicReviewReplyGuestHash" TEXT;

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "installationXWingPublicKey" BYTEA;

-- AlterTable
ALTER TABLE "PublicSessionShare" ADD COLUMN     "commentMode" TEXT NOT NULL DEFAULT 'off',
ADD COLUMN     "commentVisibility" TEXT NOT NULL DEFAULT 'own_and_replies',
ADD COLUMN     "reviewDiscussionId" TEXT,
ADD COLUMN     "sealedDiscussionKey" BYTEA;

-- CreateTable
CREATE TABLE "AccountReferralAttribution" (
    "accountId" TEXT NOT NULL,
    "referralCode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountReferralAttribution_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "CommunityIndexFollow" (
    "creatorAccountId" TEXT NOT NULL,
    "followerAccountId" TEXT NOT NULL,

    CONSTRAINT "CommunityIndexFollow_pkey" PRIMARY KEY ("creatorAccountId","followerAccountId")
);

-- CreateTable
CREATE TABLE "CommunityIndexLike" (
    "listingId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "CommunityIndexLike_pkey" PRIMARY KEY ("listingId","accountId")
);

-- CreateTable
CREATE TABLE "CommunityIndexListing" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "publisherAccountId" TEXT,
    "publisherByline" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "markdownDescription" TEXT NOT NULL,
    "galleryKeys" JSONB NOT NULL,
    "tags" JSONB NOT NULL,
    "cover" TEXT,
    "category" TEXT,
    "license" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'live',
    "restrictionReason" TEXT,
    "restrictedBy" TEXT,
    "restrictedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityIndexListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityIndexReport" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "reporterAccountId" TEXT,
    "kind" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityIndexReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityIndexUse" (
    "listingId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "CommunityIndexUse_pkey" PRIMARY KEY ("listingId","accountId")
);

-- CreateTable
CREATE TABLE "CommunityIndexVersion" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "changelog" TEXT,
    "payloadBytes" BYTEA NOT NULL,
    "assetPackMetadata" JSONB,
    "byteSize" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityIndexVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicShareGuestGrant" (
    "publicShareId" TEXT NOT NULL,
    "guestSecretHash" TEXT NOT NULL,

    CONSTRAINT "PublicShareGuestGrant_pkey" PRIMARY KEY ("publicShareId","guestSecretHash")
);

-- CreateIndex
CREATE INDEX "community_follow_follower_first" ON "CommunityIndexFollow"("followerAccountId" ASC, "creatorAccountId" ASC);

-- CreateIndex
CREATE INDEX "community_like_account" ON "CommunityIndexLike"("accountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "CommunityIndexListing_slug_key" ON "CommunityIndexListing"("slug" ASC);

-- CreateIndex
CREATE INDEX "community_listing_discovery" ON "CommunityIndexListing"("status" ASC, "slug" ASC);

-- CreateIndex
CREATE INDEX "community_listing_publisher_order" ON "CommunityIndexListing"("publisherAccountId" ASC, "updatedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "community_report_listing_status" ON "CommunityIndexReport"("listingId" ASC, "status" ASC);

-- CreateIndex
CREATE INDEX "community_report_queue" ON "CommunityIndexReport"("status" ASC, "createdAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "community_use_account" ON "CommunityIndexUse"("accountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "community_version_exact" ON "CommunityIndexVersion"("listingId" ASC, "version" ASC);

-- CreateIndex
CREATE INDEX "community_version_order" ON "CommunityIndexVersion"("listingId" ASC, "createdAt" ASC, "id" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PublicSessionShare_reviewDiscussionId_key" ON "PublicSessionShare"("reviewDiscussionId" ASC);

-- AddForeignKey
ALTER TABLE "AccountReferralAttribution" ADD CONSTRAINT "AccountReferralAttribution_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexFollow" ADD CONSTRAINT "CommunityIndexFollow_creatorAccountId_fkey" FOREIGN KEY ("creatorAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexFollow" ADD CONSTRAINT "CommunityIndexFollow_followerAccountId_fkey" FOREIGN KEY ("followerAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexLike" ADD CONSTRAINT "CommunityIndexLike_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexLike" ADD CONSTRAINT "CommunityIndexLike_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexListing" ADD CONSTRAINT "CommunityIndexListing_publisherAccountId_fkey" FOREIGN KEY ("publisherAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexReport" ADD CONSTRAINT "CommunityIndexReport_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexReport" ADD CONSTRAINT "CommunityIndexReport_reporterAccountId_fkey" FOREIGN KEY ("reporterAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexUse" ADD CONSTRAINT "CommunityIndexUse_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexUse" ADD CONSTRAINT "CommunityIndexUse_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexVersion" ADD CONSTRAINT "CommunityIndexVersion_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicSessionShare" ADD CONSTRAINT "PublicSessionShare_reviewDiscussionId_fkey" FOREIGN KEY ("reviewDiscussionId") REFERENCES "Discussion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicShareGuestGrant" ADD CONSTRAINT "PublicShareGuestGrant_publicShareId_fkey" FOREIGN KEY ("publicShareId") REFERENCES "PublicSessionShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261206050000_linear_webhook_verifier .. 20261206121000_community_index)
ALTER TABLE "PluginWebhookDelivery" DROP CONSTRAINT IF EXISTS "PluginWebhookDelivery_verifier_kind_check";
ALTER TABLE "PluginWebhookRoute" DROP CONSTRAINT IF EXISTS "PluginWebhookRoute_verifier_kind_check";
ALTER TABLE "PluginWebhookDelivery" ADD CONSTRAINT "PluginWebhookDelivery_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying, 'telegram_secret_token_v1'::character varying, 'slack_events_hmac_v1'::character varying, 'inbound_email_webhook_v1'::character varying, 'discord_gateway_v1'::character varying, 'linear_hmac_sha256_v1'::character varying])::text[])));
ALTER TABLE "PluginWebhookRoute" ADD CONSTRAINT "PluginWebhookRoute_verifier_kind_check" CHECK ((("verifierKind")::text = ANY ((ARRAY['github_hmac_sha256_v1'::character varying, 'sentry_hmac_sha256_v1'::character varying, 'capabilityUrl_v1'::character varying, 'gitlab_token_v1'::character varying, 'bitbucket_hmac_sha256_v1'::character varying, 'telegram_secret_token_v1'::character varying, 'slack_events_hmac_v1'::character varying, 'inbound_email_webhook_v1'::character varying, 'discord_gateway_v1'::character varying, 'linear_hmac_sha256_v1'::character varying])::text[])));
-- ==== kept: 20261206121500_public_artifact_review_history/migration.sql (verbatim)
ALTER TABLE "Discussion" ADD COLUMN "publicReviewArtifactId" TEXT;
UPDATE "Discussion" SET "publicReviewArtifactId" = (SELECT "artifactId" FROM "PublicSessionShare" WHERE "reviewDiscussionId" = "Discussion"."id") WHERE "id" IN (SELECT "reviewDiscussionId" FROM "PublicSessionShare" WHERE "artifactId" IS NOT NULL);
CREATE INDEX "Discussion_publicReviewArtifact_idx" ON "Discussion"("ownerAccountId", "publicReviewArtifactId", "id");
-- ==== schema: prisma migrate diff (20261206153000_message_reactions .. 20261210023600_automation_run_hosted_data_view_delivery_outcome)
-- CreateEnum
CREATE TYPE "ArtifactSharedFolderGrantLevel" AS ENUM ('view', 'comment', 'edit', 'admin');

-- CreateEnum
CREATE TYPE "HostedDataViewDeliveryOutcome" AS ENUM ('delivered', 'cooldown');

-- CreateEnum
CREATE TYPE "MachineAccessClass" AS ENUM ('full', 'restricted');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'contextNearLimit';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'usageLimitOrAuthFailed';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'sessionIdle';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'costThresholdReached';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'sessionPrUpdated';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'turnTestsFailed';
ALTER TYPE "AutomationSessionLifecycleEvent" ADD VALUE 'planProposed';

-- DropIndex
DROP INDEX "Session_active_lastActiveAt_idx";

-- AlterTable
ALTER TABLE "AccessKey" ADD COLUMN     "machineEnvelope" BYTEA;

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "acceptedTermsAt" TIMESTAMP(3),
ADD COLUMN     "acceptedTermsVersion" TEXT,
ADD COLUMN     "cloudMachineDefaultAccess" TEXT NOT NULL DEFAULT 'restricted',
ADD COLUMN     "customerReferralCode" TEXT,
ADD COLUMN     "machineDriveReach" JSONB;

-- AlterTable
ALTER TABLE "AccountDailyCostRollup" ADD COLUMN     "voiceConversationCount" INTEGER;

-- AlterTable
ALTER TABLE "AccountEncryptionTransition" ADD COLUMN     "targetAccountRecipient" JSONB;

-- AlterTable
ALTER TABLE "AccountPushToken" ADD COLUMN     "signInId" TEXT;

-- AlterTable
ALTER TABLE "AccountReferralAttribution" ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'legacy';

-- AlterTable
ALTER TABLE "AccountSignIn" ADD COLUMN     "refreshCredentialContext" TEXT,
ADD COLUMN     "refreshCredentialDigest" TEXT,
ADD COLUMN     "refreshCredentialGeneration" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "refreshCredentialGraceSealed" BYTEA,
ADD COLUMN     "refreshCredentialHistory" JSONB,
ADD COLUMN     "refreshCredentialSwappedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "sharedFolderId" TEXT;

-- AlterTable
ALTER TABLE "Automation" ADD COLUMN     "armedWorkflowGrant" JSONB,
ADD COLUMN     "cloudDataViewId" TEXT,
ADD COLUMN     "cloudDataViewRevision" INTEGER,
ADD COLUMN     "cloudGscTarget" JSONB;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "causeSessionLifecycleAttentionKind" TEXT,
ADD COLUMN     "cloudDataViewId" TEXT,
ADD COLUMN     "cloudDataViewRevision" INTEGER,
ADD COLUMN     "cloudGrowthUsageReservation" JSONB,
ADD COLUMN     "cloudGscTarget" JSONB,
ADD COLUMN     "dataViewResultCiphertext" BYTEA,
ADD COLUMN     "dataViewResultRowCount" INTEGER,
ADD COLUMN     "hostedDataViewDeliveryOutcome" "HostedDataViewDeliveryOutcome";

-- AlterTable
ALTER TABLE "BillingRevenueEntry" ADD COLUMN     "nativeReferralChain" TEXT,
ADD COLUMN     "nativeReferralMilestone" TEXT;

-- AlterTable
ALTER TABLE "Machine" ADD COLUMN     "accessClass" "MachineAccessClass" NOT NULL DEFAULT 'full',
ADD COLUMN     "driveReach" JSONB,
ADD COLUMN     "installationBinding" JSONB,
ADD COLUMN     "installationDataEncryptionKey" BYTEA,
ADD COLUMN     "maintenancePolicyV1" JSONB,
ADD COLUMN     "managedActivityIdleSince" TIMESTAMP(3),
ADD COLUMN     "managedActivityKind" TEXT;

-- AlterTable
ALTER TABLE "MachineSecretGrant" ADD COLUMN     "accountRefreshEnvelope" TEXT,
ADD COLUMN     "connectedAccountId" TEXT,
ADD COLUMN     "sessionId" TEXT;

-- AlterTable
ALTER TABLE "PublicShareGuestGrant" DROP CONSTRAINT "PublicShareGuestGrant_pkey",
ADD COLUMN     "id" TEXT NOT NULL,
ADD CONSTRAINT "PublicShareGuestGrant_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "SavedSecretAccountGrant" ADD COLUMN     "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SavedSecretGroupGrant" ADD COLUMN     "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SavedSecretTeamGrant" ADD COLUMN     "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "workspaceId" TEXT;

-- AlterTable
ALTER TABLE "SessionDataKeyEnvelope" ADD COLUMN     "recipientContentPublicKeyFingerprint" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "planCancellationScheduled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TeamCredentialGroupGrant" ADD COLUMN     "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TeamCredentialMemberGrant" ADD COLUMN     "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TeamCredentialResource" ADD COLUMN     "allMembersAllowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TerminalAuthRequest" ADD COLUMN     "installationBinding" JSONB,
ADD COLUMN     "installationBindingCandidate" JSONB;

-- CreateTable
CREATE TABLE "AccountLegalAcceptance" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "context" TEXT NOT NULL,

    CONSTRAINT "AccountLegalAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlwaysOnAddOnChange" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "addOn" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "units" BIGINT NOT NULL,
    "phase" TEXT NOT NULL,
    "effect" JSONB,

    CONSTRAINT "AlwaysOnAddOnChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppleReferralCodeAllocation" (
    "digest" TEXT NOT NULL,
    "accountId" TEXT,
    "productId" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppleReferralCodeAllocation_pkey" PRIMARY KEY ("digest")
);

-- CreateTable
CREATE TABLE "ArtifactSharedFolder" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "parentId" TEXT,
    "projectKey" TEXT,
    "name" TEXT NOT NULL,

    CONSTRAINT "ArtifactSharedFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArtifactSharedFolderGrant" (
    "id" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" "ArtifactSharedFolderGrantLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactSharedFolderGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerReferralReward" (
    "firstOrderId" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "friendAmountMinor" INTEGER NOT NULL DEFAULT 0,
    "renewalOrderId" TEXT,
    "polarDiscountId" TEXT,
    "playDeferralProductId" TEXT,
    "playDeferralEndsAt" TIMESTAMP(3),
    "earnedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "appleCodeDigest" TEXT,
    "appleRedemptionTransactionId" TEXT,

    CONSTRAINT "CustomerReferralReward_pkey" PRIMARY KEY ("firstOrderId")
);

-- CreateTable
CREATE TABLE "DataView" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "viewArtifactId" TEXT NOT NULL,
    "visibleTeamId" TEXT,
    "sourceKind" TEXT NOT NULL,
    "sourceRef" JSONB NOT NULL,
    "sourceContentDigest" TEXT,
    "revision" INTEGER NOT NULL,
    "hostedSourceCiphertext" BYTEA NOT NULL,
    "rowLimit" INTEGER NOT NULL,
    "outputBytesLimit" INTEGER NOT NULL,
    "engine" TEXT,
    "credentialResourceId" TEXT,
    "credentialRevision" INTEGER,
    "consentedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invalidatedAt" TIMESTAMP(3),
    "invalidatedForViewRevision" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DataView_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MachineRepairCredential" (
    "machineId" TEXT NOT NULL,
    "installationId" TEXT,
    "encryptedPrivateKey" BYTEA NOT NULL,
    "publicKey" TEXT NOT NULL,
    "address" TEXT,
    "port" INTEGER,
    "hostKey" TEXT,
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MachineRepairCredential_pkey" PRIMARY KEY ("machineId")
);

-- CreateTable
CREATE TABLE "MessageReaction" (
    "targetKind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "equalityToken" TEXT NOT NULL,
    "encryptedPayload" JSONB NOT NULL,
    "wakeLocalId" TEXT,

    CONSTRAINT "MessageReaction_pkey" PRIMARY KEY ("targetKind","targetId","actorId","equalityToken")
);

-- CreateTable
CREATE TABLE "PolarCustomerReferralDiscount" (
    "discountId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "settledOrderId" TEXT,

    CONSTRAINT "PolarCustomerReferralDiscount_pkey" PRIMARY KEY ("discountId")
);

-- CreateTable
CREATE TABLE "PublicShareGuestReaction" (
    "targetId" TEXT NOT NULL,
    "guestGrantId" TEXT NOT NULL,
    "equalityToken" TEXT NOT NULL,
    "encryptedPayload" JSONB NOT NULL,

    CONSTRAINT "PublicShareGuestReaction_pkey" PRIMARY KEY ("targetId","guestGrantId","equalityToken")
);

-- CreateTable
CREATE TABLE "TeamBillingCancellation" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "immediate" BOOLEAN NOT NULL DEFAULT false,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "providerOutcome" TEXT,
    "lastProviderFailure" TEXT,

    CONSTRAINT "TeamBillingCancellation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountLegalAcceptance_accountId_acceptedAt_idx" ON "AccountLegalAcceptance"("accountId" ASC, "acceptedAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AccountLegalAcceptance_accountId_termsVersion_context_key" ON "AccountLegalAcceptance"("accountId" ASC, "termsVersion" ASC, "context" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AlwaysOnAddOnChange_accountId_productId_key" ON "AlwaysOnAddOnChange"("accountId" ASC, "productId" ASC);

-- CreateIndex
CREATE INDEX "AlwaysOnAddOnChange_phase_accountId_idx" ON "AlwaysOnAddOnChange"("phase" ASC, "accountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "AppleReferralCodeAllocation_accountId_key" ON "AppleReferralCodeAllocation"("accountId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactSharedFolder_accountId_idx" ON "ArtifactSharedFolder"("accountId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactSharedFolder_parentId_idx" ON "ArtifactSharedFolder"("parentId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_accountId_folderId_idx" ON "ArtifactSharedFolderGrant"("accountId" ASC, "folderId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_createdByAccountId_idx" ON "ArtifactSharedFolderGrant"("createdByAccountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactSharedFolderGrant_folderId_accountId_key" ON "ArtifactSharedFolderGrant"("folderId" ASC, "accountId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactSharedFolderGrant_folderId_teamGroupId_key" ON "ArtifactSharedFolderGrant"("folderId" ASC, "teamGroupId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactSharedFolderGrant_folderId_teamId_key" ON "ArtifactSharedFolderGrant"("folderId" ASC, "teamId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_teamGroupId_folderId_idx" ON "ArtifactSharedFolderGrant"("teamGroupId" ASC, "folderId" ASC);

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_teamId_folderId_idx" ON "ArtifactSharedFolderGrant"("teamId" ASC, "folderId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerReferralReward_appleCodeDigest_key" ON "CustomerReferralReward"("appleCodeDigest" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerReferralReward_appleRedemptionTransactionId_key" ON "CustomerReferralReward"("appleRedemptionTransactionId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerReferralReward_polarDiscountId_key" ON "CustomerReferralReward"("polarDiscountId" ASC);

-- CreateIndex
CREATE INDEX "CustomerReferralReward_referrerId_earnedAt_idx" ON "CustomerReferralReward"("referrerId" ASC, "earnedAt" ASC);

-- CreateIndex
CREATE INDEX "DataView_accountId_invalidatedAt_idx" ON "DataView"("accountId" ASC, "invalidatedAt" ASC);

-- CreateIndex
CREATE INDEX "MessageReaction_actor_target_idx" ON "MessageReaction"("actorId" ASC, "targetKind" ASC, "targetId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PolarCustomerReferralDiscount_checkout_key" ON "PolarCustomerReferralDiscount"("accountId" ASC, "productId" ASC, "amountMinor" ASC, "scope" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PolarCustomerReferralDiscount_settledOrderId_key" ON "PolarCustomerReferralDiscount"("settledOrderId" ASC);

-- CreateIndex
CREATE INDEX "PublicShareGuestReaction_guest_target_idx" ON "PublicShareGuestReaction"("guestGrantId" ASC, "targetId" ASC);

-- CreateIndex
CREATE INDEX "TeamBillingCancellation_completedAt_requestedAt_id_idx" ON "TeamBillingCancellation"("completedAt" ASC, "requestedAt" ASC, "id" ASC);

-- CreateIndex
CREATE INDEX "TeamBillingCancellation_teamId_completedAt_idx" ON "TeamBillingCancellation"("teamId" ASC, "completedAt" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "Account_customerReferralCode_key" ON "Account"("customerReferralCode" ASC);

-- CreateIndex
CREATE INDEX "AccountPushToken_accountId_signInId_idx" ON "AccountPushToken"("accountId" ASC, "signInId" ASC);

-- CreateIndex
CREATE INDEX "Artifact_sharedFolderId_idx" ON "Artifact"("sharedFolderId" ASC);

-- CreateIndex
CREATE INDEX "BillingRevenueEntry_native_referral_chain_idx" ON "BillingRevenueEntry"("accountId" ASC, "nativeReferralChain" ASC);

-- CreateIndex
CREATE INDEX "MSG_session_installation_idx" ON "MachineSecretGrant"("sessionId" ASC, "machineId" ASC, "installationId" ASC);

-- CreateIndex
CREATE UNIQUE INDEX "PublicShareGuestGrant_publicShareId_guestSecretHash_key" ON "PublicShareGuestGrant"("publicShareId" ASC, "guestSecretHash" ASC);

-- CreateIndex
CREATE INDEX "Session_workspace_selection_idx" ON "Session"("accountId" ASC, "workspaceId" ASC, "currentStorageState" ASC);

-- AddForeignKey
ALTER TABLE "AccountLegalAcceptance" ADD CONSTRAINT "AccountLegalAcceptance_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlwaysOnAddOnChange" ADD CONSTRAINT "AlwaysOnAddOnChange_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppleReferralCodeAllocation" ADD CONSTRAINT "AppleReferralCodeAllocation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_sharedFolderId_fkey" FOREIGN KEY ("sharedFolderId") REFERENCES "ArtifactSharedFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolder" ADD CONSTRAINT "ArtifactSharedFolder_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolder" ADD CONSTRAINT "ArtifactSharedFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ArtifactSharedFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "ArtifactSharedFolder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerReferralReward" ADD CONSTRAINT "CustomerReferralReward_appleCodeDigest_fkey" FOREIGN KEY ("appleCodeDigest") REFERENCES "AppleReferralCodeAllocation"("digest") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerReferralReward" ADD CONSTRAINT "CustomerReferralReward_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataView" ADD CONSTRAINT "DataView_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineRepairCredential" ADD CONSTRAINT "MachineRepairCredential_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MachineSecretGrant" ADD CONSTRAINT "MachineSecretGrant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageReaction" ADD CONSTRAINT "MessageReaction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolarCustomerReferralDiscount" ADD CONSTRAINT "PolarCustomerReferralDiscount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AccountReferralAttribution"("accountId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicShareGuestReaction" ADD CONSTRAINT "PublicShareGuestReaction_guestGrantId_fkey" FOREIGN KEY ("guestGrantId") REFERENCES "PublicShareGuestGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
