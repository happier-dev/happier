-- happier:postgres-rollback-witness Discussion
-- ==== schema: catalog patch, objects prisma's differ does not manage (20260906200000_add_machine_kind .. 20261010100000_message_surface_reference_and_share_network)
ALTER TABLE "AccountEncryptionTransitionAutomationStage" DROP CONSTRAINT IF EXISTS "AccountEncryptionTransitionAutomationStage_currentness_check";
ALTER TABLE "AccountEncryptionTransitionAutomationStage" DROP CONSTRAINT IF EXISTS "AccountEncryptionTransitionAutomationStage_kind_check";
ALTER TABLE "AutomationRun" DROP CONSTRAINT IF EXISTS "AutomationRun_cause_arm_check";
ALTER TABLE "AutomationRun" DROP CONSTRAINT IF EXISTS "AutomationRun_execution_input_arm_check";
ALTER TABLE "AutomationRun" DROP CONSTRAINT IF EXISTS "AutomationRun_reply_handoff_arm_check";
ALTER TABLE "AutomationTrigger" DROP CONSTRAINT IF EXISTS "AutomationTrigger_arm_check";
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_archive_origin_arm_check" CHECK ((("causeOriginRunId" IS NULL) OR (("originKind" = 'automation'::text) AND ("causeKind" IS NOT NULL) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("causeTriggerKind" IS NOT NULL) AND ("causeTriggerKind" = 'sessionLifecycle'::"AutomationTriggerKind") AND ("causeSessionLifecycleEvent" IS NOT NULL) AND ("causeSessionLifecycleEvent" = 'sessionArchived'::"AutomationSessionLifecycleEvent"))));
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_origin_kind_check" CHECK (((("originKind" = 'automation'::text) AND ("automationId" IS NOT NULL) AND ("causeKind" IS NOT NULL)) OR (("originKind" = 'direct'::text) AND ("automationId" IS NULL) AND ("triggerId" IS NULL) AND ("causeKind" IS NULL) AND ("causeTriggerKind" IS NULL) AND ("causeTriggerRevision" IS NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeOccurredAt" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("occurrenceKey" IS NULL) AND ("idempotencyKey" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("replyContextEnvelope" IS NULL) AND ("replyHandoffActionPluginId" IS NULL) AND ("replyHandoffActionLocalId" IS NULL) AND ("replyHandoffTargetMachineId" IS NULL) AND ("replyHandoffTargetMachineInstallationId" IS NULL) AND ("replyHandoffTargetMaterializationId" IS NULL) AND ("replyHandoffId" IS NULL) AND ("replyHandoffDueAt" IS NULL) AND ("replyHandoffState" = 'none'::"AutomationRunReplyHandoffState") AND ("replyHandoffAttempt" = 0) AND ("workflowAcceptedSnapshotEnvelope" IS NOT NULL) AND ("workflowCustodyState" IS NOT NULL))));
ALTER TABLE "GitHubAppInstallation" ADD CONSTRAINT "GitHubAppInstallation_values_check" CHECK (((revision > 0) AND ("githubInstallationId" > 0) AND ("githubOrganizationId" > 0) AND (length("githubOrganizationLogin") > 0) AND ("repositorySelection" = ANY (ARRAY['all'::text, 'selected'::text])) AND (state = ANY (ARRAY['unverified'::text, 'verified'::text, 'suspended'::text, 'needs_attention'::text]))));
ALTER TABLE "GitHubAppRegistration" ADD CONSTRAINT "GitHubAppRegistration_values_check" CHECK (((revision > 0) AND ("securityRevision" > 0) AND ("githubAppId" > 0) AND (("githubOwnerId" IS NULL) OR ("githubOwnerId" > 0)) AND (length("githubHost") > 0) AND (length("githubClientId") > 0) AND (octet_length("encryptedSecrets") > 0) AND (state = ANY (ARRAY['draft'::text, 'verified'::text, 'disabled'::text, 'needs_attention'::text]))));
ALTER TABLE "IdentityProviderInstance" ADD CONSTRAINT "IdentityProviderInstance_github_reference_check" CHECK (((kind = 'github_app_identity'::"IdentityProviderKind") = ("githubAppInstallationId" IS NOT NULL)));
ALTER TABLE "IdentityProviderInstance" ADD CONSTRAINT "IdentityProviderInstance_revision_check" CHECK (((revision > 0) AND ("securityRevision" > 0)));
ALTER TABLE "IdentityProviderInstance" ADD CONSTRAINT "IdentityProviderInstance_test_fields_check" CHECK (((("lastSuccessfulTestAt" IS NULL) = ("lastSuccessfulTestRuntimeFingerprint" IS NULL)) AND (("lastSuccessfulTestAt" IS NULL) = ("lastSuccessfulTestSecurityRevision" IS NULL))));
ALTER TABLE "IdentityProviderInstance" ADD CONSTRAINT "IdentityProviderInstance_test_revision_check" CHECK ((("lastSuccessfulTestSecurityRevision" IS NULL) OR ("lastSuccessfulTestSecurityRevision" > 0)));
ALTER TABLE "MachineAccountGrant" ADD CONSTRAINT "MachineAccountGrant_accessLevel_check" CHECK (("accessLevel" = ANY (ARRAY['view'::"MachineShareAccessLevel", 'admin'::"MachineShareAccessLevel"])));
ALTER TABLE "MachineGroupGrant" ADD CONSTRAINT "MachineGroupGrant_accessLevel_check" CHECK (("accessLevel" = ANY (ARRAY['view'::"MachineShareAccessLevel", 'admin'::"MachineShareAccessLevel"])));
ALTER TABLE "MachineTeamGrant" ADD CONSTRAINT "MachineTeamGrant_accessLevel_check" CHECK (("accessLevel" = ANY (ARRAY['view'::"MachineShareAccessLevel", 'admin'::"MachineShareAccessLevel"])));
ALTER TABLE "ManagedMachinePreset" ADD CONSTRAINT "ManagedMachinePreset_limit_check" CHECK ((("simultaneousMaximum" IS NULL) OR ("simultaneousMaximum" > 0)));
ALTER TABLE "ManagedMachinePreset" ADD CONSTRAINT "ManagedMachinePreset_owner_check" CHECK ((("custodianAccountId" IS NULL) <> ("teamId" IS NULL)));
ALTER TABLE "PublicSessionShare" ADD CONSTRAINT "PublicSessionShare_keyDerivation_check" CHECK (("keyDerivation" = ANY (ARRAY['legacy_token_v1'::text, 'fragment_v1'::text])));
ALTER TABLE "PublicSessionShare" ADD CONSTRAINT "PublicSessionShare_subject_check" CHECK ((("sessionId" IS NOT NULL) <> ("artifactId" IS NOT NULL)));
ALTER TABLE "TeamDirectorySource" ADD CONSTRAINT "TeamDirectorySource_github_cursor_check" CHECK (((kind <> 'github_organization'::"TeamDirectorySourceKind") OR (("eventCursor" IS NULL) AND ("eventRangeStart" IS NULL))));
ALTER TABLE "TeamDirectorySource" ADD CONSTRAINT "TeamDirectorySource_kind_reference_check" CHECK ((((kind = 'workos_directory'::"TeamDirectorySourceKind") AND ("teamIdentityConnectionId" IS NOT NULL) AND ("githubAppInstallationId" IS NULL)) OR ((kind = 'github_organization'::"TeamDirectorySourceKind") AND ("teamIdentityConnectionId" IS NULL) AND ("githubAppInstallationId" IS NOT NULL))));
ALTER TABLE "TeamDirectorySource" ADD CONSTRAINT "TeamDirectorySource_reconcile_pair_check" CHECK ((("activeReconcileRunId" IS NULL) = ("activeReconcileStartedAt" IS NULL)));
ALTER TABLE "TeamIdentityConnection" ADD CONSTRAINT "TeamIdentityConnection_revision_check" CHECK ((revision > 0));
ALTER TABLE "TeamProvisionedIdentity" ADD CONSTRAINT "TeamProvisionedIdentity_membership_team_check" CHECK (((("teamMembershipId" IS NULL) = ("teamMembershipTeamId" IS NULL)) AND (("teamMembershipId" IS NULL) OR ("teamMembershipTeamId" = "teamId"))));
ALTER TABLE "WorkflowRunInvocation" ADD CONSTRAINT "WorkflowRunInvocation_counter_check" CHECK (((sequence >= 0) AND ("memberOrdinal" >= 0) AND (attempt >= 0) AND ("contentRevision" >= 0)));
ALTER TABLE "AccountEncryptionTransitionAutomationStage" ADD CONSTRAINT "AccountEncryptionTransitionAutomationStage_currentness_check" CHECK ((((("participantKind")::text = 'definition'::text) AND ("automationId" IS NOT NULL) AND ("sourceRevision" >= 0)) OR ((("participantKind")::text = 'run'::text) AND ("sourceRevision" >= 0)) OR ((("participantKind")::text = 'workflow_invocation'::text) AND ("automationId" IS NULL) AND ("sourceRevision" IS NULL))));
ALTER TABLE "AccountEncryptionTransitionAutomationStage" ADD CONSTRAINT "AccountEncryptionTransitionAutomationStage_kind_check" CHECK ((("participantKind")::text = ANY ((ARRAY['definition'::character varying, 'run'::character varying, 'workflow_invocation'::character varying])::text[])));
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_cause_arm_check" CHECK ((((("originKind" = 'direct'::text) OR ((("causeKind" = 'trigger'::"AutomationRunCauseKind") AND ("idempotencyKey" IS NULL) AND ("causeTriggerKind" IS NOT NULL) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ((("causeTriggerKind" = 'schedule'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NOT NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (("causeTriggerKind" = 'pluginEvent'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NOT NULL) AND ("causeEventLocalId" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NOT NULL) AND ("triggerEvidenceEnvelope" IS NOT NULL) AND ((COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'plain'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'encrypted'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NOT NULL) AND (char_length("occurrenceEvidenceEqualityTag") = 43) AND ("occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$'::text)))) OR (("causeTriggerKind" = 'sessionLifecycle'::"AutomationTriggerKind") AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NOT NULL) AND ("causeSourceSessionId" IS NOT NULL) AND ((("causeSessionLifecycleEvent" = ANY (ARRAY['sessionStarted'::"AutomationSessionLifecycleEvent", 'sessionArchived'::"AutomationSessionLifecycleEvent"])) AND ("causeSourceTurnId" IS NULL)) OR (("causeSessionLifecycleEvent" <> ALL (ARRAY['sessionStarted'::"AutomationSessionLifecycleEvent", 'sessionArchived'::"AutomationSessionLifecycleEvent"])) AND ("causeSourceTurnId" IS NOT NULL))) AND ("causeSourceSelectorId" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NOT NULL) AND ((("causeSessionLifecycleEvent" = 'userActionRequired'::"AutomationSessionLifecycleEvent") AND ("causeSessionLifecycleRequestId" IS NOT NULL) AND ("causeSessionLifecycleRequestKind" IS NOT NULL)) OR (("causeSessionLifecycleEvent" <> 'userActionRequired'::"AutomationSessionLifecycleEvent") AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL))) AND ((("causeSessionLifecyclePolicyKind" = 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("causeSessionLifecycleConfiguredCount" > 0)) OR (("causeSessionLifecyclePolicyKind" <> 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("causeSessionLifecycleConfiguredCount" IS NULL))) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)))) OR (("causeKind" = 'manual'::"AutomationRunCauseKind") AND ("triggerId" IS NULL) AND ("causeTriggerKind" IS NULL) AND ("causeTriggerRevision" IS NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND (("occurrenceKey" IS NULL) OR ("idempotencyKey" IS NULL)) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (("causeKind" = 'conversation'::"AutomationRunCauseKind") AND ("idempotencyKey" IS NULL) AND ("causeTriggerKind" IS NULL) AND ("causeTriggerRevision" IS NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NOT NULL) AND ((COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'plain'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NULL)) OR (COALESCE(((("triggerEvidenceEnvelope")::jsonb ->> 't'::text) = 'encrypted'::text), false) AND ("occurrenceEvidenceEqualityTag" IS NOT NULL) AND (char_length("occurrenceEvidenceEqualityTag") = 43) AND ("occurrenceEvidenceEqualityTag" ~ '^[A-Za-z0-9_-]{43}$'::text)))))) AND ("causeRunLifecycleEvidenceJson" IS NULL)) OR (("originKind" = 'automation'::text) AND ("causeKind" = 'trigger'::"AutomationRunCauseKind") AND (("causeTriggerKind")::text = 'runLifecycle'::text) AND ("triggerId" IS NOT NULL) AND ("causeTriggerRevision" IS NOT NULL) AND ("causeOccurredAt" IS NOT NULL) AND ("occurrenceKey" IS NOT NULL) AND ("causeRunLifecycleEvidenceJson" IS NOT NULL) AND ("causeEventPluginId" IS NULL) AND ("causeEventLocalId" IS NULL) AND ("causeScheduledFor" IS NULL) AND ("causeSessionLifecycleEvent" IS NULL) AND ("causeSourceSessionId" IS NULL) AND ("causeSourceTurnId" IS NULL) AND ("causeSessionLifecycleRequestId" IS NULL) AND ("causeSessionLifecycleRequestKind" IS NULL) AND ("causeSessionLifecyclePolicyKind" IS NULL) AND ("causeSessionLifecycleConfiguredCount" IS NULL) AND ("causeSourceSelectorId" IS NULL) AND ("triggerEvidenceEnvelope" IS NULL) AND ("occurrenceEvidenceEqualityTag" IS NULL) AND ("idempotencyKey" IS NULL))));
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_execution_input_arm_check" CHECK (((state <> ALL (ARRAY['queued'::"AutomationRunState", 'claimed'::"AutomationRunState", 'running'::"AutomationRunState"])) OR ("executionInputEnvelope" IS NOT NULL) OR ("workflowAcceptedSnapshotEnvelope" IS NOT NULL) OR ((state = ANY (ARRAY['queued'::"AutomationRunState", 'claimed'::"AutomationRunState"])) AND ("startedAt" IS NULL) AND ("finishedAt" IS NULL) AND ("producedSessionId" IS NULL) AND ("summaryCiphertext" IS NULL) AND ("resultEnvelope" IS NULL) AND ("executionAttempt" = 0) AND ("executionDispatchCommittedAt" IS NULL) AND (("executionDispatchState" IS NULL) OR ("executionDispatchState" = 'notStarted'::"AutomationExecutionDispatchState")) AND ("executionNativeRunId" IS NULL) AND ("executionNativeCallId" IS NULL) AND ("executionNativeSidechainId" IS NULL))));
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_reply_handoff_arm_check" CHECK ((("originKind" = 'direct'::text) OR ((("causeKind" = 'conversation'::"AutomationRunCauseKind") AND ("replyContextEnvelope" IS NOT NULL) AND ("replyHandoffActionPluginId" IS NOT NULL) AND ("replyHandoffActionLocalId" IS NOT NULL) AND ("replyHandoffTargetMachineId" IS NOT NULL) AND ("replyHandoffTargetMachineInstallationId" IS NOT NULL) AND ("replyHandoffTargetMaterializationId" IS NOT NULL) AND ("replyHandoffId" IS NOT NULL) AND ("replyHandoffState" <> 'none'::"AutomationRunReplyHandoffState")) OR (("causeKind" = ANY (ARRAY['trigger'::"AutomationRunCauseKind", 'manual'::"AutomationRunCauseKind", 'conversation'::"AutomationRunCauseKind"])) AND ("replyContextEnvelope" IS NULL) AND ("replyHandoffActionPluginId" IS NULL) AND ("replyHandoffActionLocalId" IS NULL) AND ("replyHandoffTargetMachineId" IS NULL) AND ("replyHandoffTargetMachineInstallationId" IS NULL) AND ("replyHandoffTargetMaterializationId" IS NULL) AND ("replyHandoffId" IS NULL) AND ("replyHandoffState" = 'none'::"AutomationRunReplyHandoffState") AND ("replyHandoffAttempt" = 0) AND ("replyHandoffDueAt" IS NULL)))));
ALTER TABLE "AutomationTrigger" ADD CONSTRAINT "AutomationTrigger_arm_check" CHECK (((((("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind <> 'pluginEvent'::"AutomationTriggerKind") AND ("nextRunAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NOT NULL) AND (enabled = false) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("definitionEnvelope" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'schedule'::"AutomationTriggerKind") AND ("scheduleKind" IS NOT NULL) AND ((("scheduleKind" = 'cron'::"AutomationScheduleKind") AND ("scheduleExpr" IS NOT NULL) AND ("everyMs" IS NULL)) OR (("scheduleKind" = 'interval'::"AutomationScheduleKind") AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NOT NULL))) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'pluginEvent'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NOT NULL) AND ("eventLocalId" IS NOT NULL) AND ("sourceSelectorId" IS NOT NULL) AND ("sourceContractVersion" IS NOT NULL) AND ("observationTransport" IS NOT NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ((("observationTransport" = 'checkpointedPull'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ((("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)) OR (("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)))) OR (("observationTransport" = 'socket'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NOT NULL) AND ("watcherMachineInstallationId" IS NOT NULL) AND ("watcherPluginId" IS NOT NULL) AND ("watcherMaterializationId" IS NOT NULL)) OR (("observationTransport" = 'durablePush'::"AutomationObservationTransport") AND ("webhookEndpointId" IS NOT NULL) AND ("observationStartsAt" IS NOT NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL)))) OR (("deletedAt" IS NULL) AND ((kind)::text = ANY (ARRAY['prComment'::text, 'ciFailed'::text])) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NOT NULL) AND ("sourceSessionId" IS NOT NULL) AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL)) OR (("deletedAt" IS NULL) AND (kind = 'sessionLifecycle'::"AutomationTriggerKind") AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NOT NULL) AND (jsonb_typeof(("sessionLifecycleEventsJson")::jsonb) = 'array'::text) AND (jsonb_array_length(("sessionLifecycleEventsJson")::jsonb) > 0) AND ("sessionLifecyclePolicyKind" IS NOT NULL) AND ("sourceSessionId" IS NOT NULL) AND ((("sessionLifecyclePolicyKind" = 'currentTurn'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NOT NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'firstMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1))) OR (("sessionLifecyclePolicyKind" = 'nextMatches'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" > 0) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= "sessionLifecycleMatchCount"))) OR (("sessionLifecyclePolicyKind" = 'everyMatch'::"AutomationSessionLifecyclePolicyKind") AND ("sourceTurnId" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("remainingOccurrences" IS NULL))))) AND ("sourceRunId" IS NULL) AND ("sourceRunMachineId" IS NULL) AND ("runLifecycleConfigurationJson" IS NULL)) OR (((kind)::text = 'runLifecycle'::text) AND ("deletedAt" IS NULL) AND ("scheduleKind" IS NULL) AND ("scheduleExpr" IS NULL) AND ("everyMs" IS NULL) AND (timezone IS NULL) AND ("nextRunAt" IS NULL) AND ("eventPluginId" IS NULL) AND ("eventLocalId" IS NULL) AND ("sourceSelectorId" IS NULL) AND ("sourceContractVersion" IS NULL) AND ("observationTransport" IS NULL) AND ("webhookEndpointId" IS NULL) AND ("observationStartsAt" IS NULL) AND ("watcherMachineId" IS NULL) AND ("watcherMachineInstallationId" IS NULL) AND ("watcherPluginId" IS NULL) AND ("watcherMaterializationId" IS NULL) AND ("definitionEnvelope" IS NULL) AND ("sessionLifecycleEventsJson" IS NULL) AND ("sessionLifecyclePolicyKind" IS NULL) AND ("sessionLifecycleMatchCount" IS NULL) AND ("sourceSessionId" IS NULL) AND ("sourceTurnId" IS NULL) AND ("sourceRunId" IS NOT NULL) AND ("runLifecycleConfigurationJson" IS NOT NULL) AND (("remainingOccurrences" >= 0) AND ("remainingOccurrences" <= 1)))));
ALTER TABLE "SessionSubagentCustody" ALTER COLUMN "sourceCustodyId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustody" ALTER COLUMN "sourceCustodyKind" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyReceipt" ALTER COLUMN "sourceCustodyId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyReceipt" ALTER COLUMN "sourceCustodyKind" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyRetiredSource" ALTER COLUMN "pluginId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyRetiredSource" ALTER COLUMN "sourceCustodyId" TYPE text COLLATE "pg_catalog"."C";
ALTER TABLE "SessionSubagentCustodyRetiredSource" ALTER COLUMN "sourceCustodyKind" TYPE text COLLATE "pg_catalog"."C";
-- ==== kept: 20261011120000_add_account_name/migration.sql (verbatim)
ALTER TABLE "Account" ADD COLUMN "name" TEXT;

-- Match String.trim() for retained profile parts; preserve their original bytes.
WITH whitespace AS (
    SELECT U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF' AS characters
)
UPDATE "Account"
SET "name" = NULLIF(CONCAT_WS(' ',
    NULLIF(BTRIM(COALESCE("firstName", ''), whitespace.characters), ''),
    NULLIF(BTRIM(COALESCE("lastName", ''), whitespace.characters), '')
), '')
FROM whitespace;
-- ==== schema: prisma migrate diff (20261015100000_capture_automation_run_scope .. 20261018120000_account_follow_personal_once)
-- AlterTable
ALTER TABLE "AccountSessionFollow" ADD COLUMN     "followPolicy" TEXT,
ADD COLUMN     "hasPersistentFollow" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyOnce" TEXT;

-- AlterTable
ALTER TABLE "AutomationRun" ADD COLUMN     "automationScopeCaptured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "automationScopeSessionId" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "pendingSharedActionConfirmationCount" INTEGER NOT NULL DEFAULT 0;
-- ==== kept: 20261018120000_first_class_discussions/migration.sql (transaction wrapper removed)
-- Preserve legacy identities, ciphertext/plaintext bytes, history and private cursors.
-- Legacy Session ciphertext has no Discussion-owned key. Preserve its bytes with
-- empty owner material and no recipient envelopes: readers report key unavailable.
-- Normalize only colliding retry identities and their collision closure to the
-- existing resource ids. Leave collective grants on the Session: their history
-- horizons cannot be represented by Discussion grants without broadening access.

CREATE TABLE "Discussion" (
    "id" TEXT NOT NULL,
    "ownerAccountId" TEXT NOT NULL,
    "encryptionMode" TEXT NOT NULL,
    "dataEncryptionKey" BYTEA NOT NULL,
    "anchorV1" JSONB,
    "anchorSessionId" TEXT,
    "creationLocalId" TEXT NOT NULL,
    "creationEqualityEvidenceV1" JSONB NOT NULL,
    "createdByAccountId" TEXT,
    "titleContent" JSONB NOT NULL,
    "messageSeq" INTEGER NOT NULL DEFAULT 0,
    "lastMessageAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Discussion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Discussion_ownerAccountId_fkey" FOREIGN KEY ("ownerAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Discussion_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "DiscussionMessage" (
    "id" TEXT NOT NULL,
    "discussionId" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "requestEqualityEvidenceV1" JSONB NOT NULL,
    "seq" INTEGER NOT NULL,
    "authorAccountId" TEXT,
    "producerV1" JSONB,
    "replyTargetV1" JSONB,
    "addressingV1" JSONB,
    "content" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscussionMessage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DiscussionMessage_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionMessage_authorAccountId_fkey" FOREIGN KEY ("authorAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "DiscussionMessageMention" (
    "messageId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscussionMessageMention_pkey" PRIMARY KEY ("messageId", "accountId"),
    CONSTRAINT "DiscussionMessageMention_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "DiscussionMessage" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionMessageMention_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DiscussionReadState" (
    "discussionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "lastReadSeq" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DiscussionReadState_pkey" PRIMARY KEY ("discussionId", "accountId"),
    CONSTRAINT "DiscussionReadState_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionReadState_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DiscussionAccountGrant" (
    "discussionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscussionAccountGrant_pkey" PRIMARY KEY ("discussionId", "accountId"),
    CONSTRAINT "DiscussionAccountGrant_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionAccountGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionAccountGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DiscussionTeamGrant" (
    "discussionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscussionTeamGrant_pkey" PRIMARY KEY ("discussionId", "teamId"),
    CONSTRAINT "DiscussionTeamGrant_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionTeamGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionTeamGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DiscussionGroupGrant" (
    "discussionId" TEXT NOT NULL,
    "teamGroupId" TEXT NOT NULL,
    "accessLevel" "ShareAccessLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscussionGroupGrant_pkey" PRIMARY KEY ("discussionId", "teamGroupId"),
    CONSTRAINT "DiscussionGroupGrant_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionGroupGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionGroupGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DiscussionKeyEnvelope" (
    "discussionId" TEXT NOT NULL,
    "recipientAccountId" TEXT NOT NULL,
    "encryptedDataKey" BYTEA NOT NULL,
    "recipientContentPublicKeyFingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DiscussionKeyEnvelope_pkey" PRIMARY KEY ("discussionId", "recipientAccountId"),
    CONSTRAINT "DiscussionKeyEnvelope_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionKeyEnvelope_recipientAccountId_fkey" FOREIGN KEY ("recipientAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DiscussionParticipant" (
    "discussionId" TEXT NOT NULL,
    "participantSlotId" TEXT NOT NULL,
    "sessionId" TEXT,
    "modelLaunch" JSONB,
    "createdByAccountId" TEXT,
    "removedAt" TIMESTAMP(3),
    "answerPolicy" TEXT NOT NULL DEFAULT 'when_addressed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DiscussionParticipant_pkey" PRIMARY KEY ("discussionId", "participantSlotId"),
    CONSTRAINT "DiscussionParticipant_discussionId_fkey" FOREIGN KEY ("discussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiscussionParticipant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- UNION deduplicates the closure; each step adds an existing row at most once.
WITH RECURSIVE "_DiscussionRetryNormalization" ("id", "createdByAccountId") AS (
    SELECT d."id", d."createdByAccountId" FROM "SessionDiscussion" d
    INNER JOIN (
        SELECT "createdByAccountId", "creationLocalId" FROM "SessionDiscussion"
        WHERE "createdByAccountId" IS NOT NULL
        GROUP BY "createdByAccountId", "creationLocalId" HAVING COUNT(*) > 1
    ) collisions ON collisions."createdByAccountId" = d."createdByAccountId" AND collisions."creationLocalId" = d."creationLocalId"
    UNION
    SELECT d."id", d."createdByAccountId" FROM "SessionDiscussion" d
    INNER JOIN "_DiscussionRetryNormalization" normalized
        ON d."createdByAccountId" = normalized."createdByAccountId" AND d."creationLocalId" = normalized."id"
)
INSERT INTO "Discussion" ("id", "ownerAccountId", "encryptionMode", "dataEncryptionKey", "anchorV1", "anchorSessionId", "creationLocalId", "creationEqualityEvidenceV1", "createdByAccountId", "titleContent", "messageSeq", "lastMessageAt", "archivedAt", "createdAt", "updatedAt")
SELECT d."id", COALESCE(d."createdByAccountId", s."accountId"), a."encryptionMode",
    CASE WHEN s."encryptionMode" = 'plain' AND a."encryptionMode" = 'plain' AND d."titleContent"->>'t' = 'plain'
        AND NOT EXISTS (SELECT 1 FROM "SessionDiscussionMessage" m WHERE m."discussionId" = d."id" AND (m."content"->>'t') IS DISTINCT FROM 'plain')
        THEN convert_to('{"t":"plain","v":null}', 'UTF8') ELSE convert_to('', 'UTF8') END,
    jsonb_build_object('kind', 'session', 'sessionId', d."sessionId"), d."sessionId",
    CASE WHEN EXISTS (SELECT 1 FROM "_DiscussionRetryNormalization" normalized WHERE normalized."id" = d."id") THEN d."id" ELSE d."creationLocalId" END,
    d."creationEqualityEvidenceV1", d."createdByAccountId", d."titleContent", d."messageSeq", d."lastMessageAt", d."archivedAt", d."createdAt", d."updatedAt"
FROM "SessionDiscussion" d LEFT JOIN "Session" s ON s."id" = d."sessionId" LEFT JOIN "Account" a ON a."id" = COALESCE(d."createdByAccountId", s."accountId");

INSERT INTO "DiscussionMessage" ("id", "discussionId", "localId", "requestEqualityEvidenceV1", "seq", "authorAccountId", "producerV1", "content", "createdAt")
SELECT "id", "discussionId", "localId", "requestEqualityEvidenceV1", "seq", "authorAccountId", "producerV1", "content", "createdAt" FROM "SessionDiscussionMessage";

INSERT INTO "DiscussionMessageMention" ("messageId", "accountId", "createdAt")
SELECT "messageId", "accountId", "createdAt" FROM "SessionDiscussionMessageMention";

INSERT INTO "DiscussionReadState" ("discussionId", "accountId", "lastReadSeq", "updatedAt")
SELECT "discussionId", "accountId", "lastReadSeq", "updatedAt" FROM "SessionDiscussionReadState";

-- Retain the original Session owner's management and direct recipients' access.
INSERT INTO "DiscussionAccountGrant" ("discussionId", "accountId", "accessLevel", "createdByAccountId", "createdAt")
SELECT d."id", s."accountId", 'admin'::"ShareAccessLevel", d."ownerAccountId", d."createdAt"
FROM "Discussion" d INNER JOIN "SessionDiscussion" old ON old."id" = d."id"
INNER JOIN "Session" s ON s."id" = old."sessionId"
WHERE s."accountId" <> d."ownerAccountId";

INSERT INTO "DiscussionAccountGrant" ("discussionId", "accountId", "accessLevel", "createdByAccountId", "createdAt")
SELECT d."id", share."sharedWithUserId", share."accessLevel", share."sharedByUserId", share."createdAt"
FROM "Discussion" d INNER JOIN "SessionDiscussion" old ON old."id" = d."id"
INNER JOIN "Session" s ON s."id" = old."sessionId"
INNER JOIN "SessionShare" share ON share."sessionId" = old."sessionId"
WHERE share."sharedWithUserId" <> d."ownerAccountId" AND share."sharedWithUserId" <> s."accountId";

CREATE UNIQUE INDEX "Discussion_createdByAccountId_creationLocalId_key" ON "Discussion" ("createdByAccountId", "creationLocalId");
CREATE INDEX "Discussion_ownerAccountId_archivedAt_lastMessageAt_id_idx" ON "Discussion" ("ownerAccountId", "archivedAt", "lastMessageAt" DESC, "id" DESC);
CREATE INDEX "Discussion_anchorSessionId_archivedAt_lastMessageAt_idx" ON "Discussion" ("anchorSessionId", "archivedAt", "lastMessageAt" DESC);
CREATE UNIQUE INDEX "DiscussionMessage_discussionId_localId_key" ON "DiscussionMessage" ("discussionId", "localId");
CREATE UNIQUE INDEX "DiscussionMessage_discussionId_seq_key" ON "DiscussionMessage" ("discussionId", "seq");
CREATE INDEX "DiscussionMessage_discussionId_seq_idx" ON "DiscussionMessage" ("discussionId", "seq" DESC);
CREATE INDEX "DiscussionMessage_authorAccountId_createdAt_idx" ON "DiscussionMessage" ("authorAccountId", "createdAt");
CREATE INDEX "DiscussionMessageMention_accountId_createdAt_idx" ON "DiscussionMessageMention" ("accountId", "createdAt");
CREATE INDEX "DiscussionReadState_accountId_discussionId_idx" ON "DiscussionReadState" ("accountId", "discussionId");
CREATE INDEX "DiscussionAccountGrant_accountId_discussionId_idx" ON "DiscussionAccountGrant" ("accountId", "discussionId");
CREATE INDEX "DiscussionTeamGrant_teamId_discussionId_idx" ON "DiscussionTeamGrant" ("teamId", "discussionId");
CREATE INDEX "DiscussionGroupGrant_teamGroupId_discussionId_idx" ON "DiscussionGroupGrant" ("teamGroupId", "discussionId");
CREATE INDEX "DiscussionKeyEnvelope_recipientAccountId_discussionId_idx" ON "DiscussionKeyEnvelope" ("recipientAccountId", "discussionId");
CREATE INDEX "DiscussionParticipant_sessionId_discussionId_idx" ON "DiscussionParticipant" ("sessionId", "discussionId");
CREATE UNIQUE INDEX "DiscussionParticipant_discussionId_sessionId_key" ON "DiscussionParticipant" ("discussionId", "sessionId");

DROP TABLE "SessionDiscussionMessageMention";
DROP TABLE "SessionDiscussionReadState";
DROP TABLE "SessionDiscussionMessage";
DROP TABLE "SessionDiscussion";
-- ==== schema: prisma migrate diff (20261018213000_merge_manager_follow_relation .. 20261018223000_autonomous_exchange_custody)
-- DropForeignKey
ALTER TABLE "SessionReportsTo" DROP CONSTRAINT "SessionReportsTo_leadSessionId_fkey";

-- DropForeignKey
ALTER TABLE "SessionReportsTo" DROP CONSTRAINT "SessionReportsTo_sessionId_fkey";

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "deliveryMutes" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "deliveryMutes" TEXT;

-- AlterTable
ALTER TABLE "SessionFollowEdge" DROP CONSTRAINT "SessionFollowEdge_pkey",
ADD COLUMN     "attachedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "managerSourceSessionId" TEXT,
ADD COLUMN     "relation" TEXT NOT NULL DEFAULT 'follower',
ADD CONSTRAINT "SessionFollowEdge_pkey" PRIMARY KEY ("destinationSessionId", "sourceSessionId", "relation");

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "acceptedTurnCounted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "acceptedTurnId" TEXT,
ADD COLUMN     "acceptedTurnKind" TEXT,
ADD COLUMN     "autonomousExchangeCause" TEXT,
ADD COLUMN     "autonomousExchangeRootLocalId" TEXT,
ADD COLUMN     "autonomousExchangeRootSessionId" TEXT,
ADD COLUMN     "autonomousExchangeState" JSONB,
ADD COLUMN     "replyDisposition" TEXT,
ADD COLUMN     "replyProgress" JSONB,
ADD COLUMN     "replySourceSessionId" TEXT,
ADD COLUMN     "replySourceTurnId" TEXT,
ADD COLUMN     "turnStartWitnessId" TEXT;

-- AlterTable
ALTER TABLE "SessionPendingMessage" ADD COLUMN     "autonomousExchangeCause" TEXT,
ADD COLUMN     "autonomousExchangeRootLocalId" TEXT,
ADD COLUMN     "autonomousExchangeRootSessionId" TEXT,
ADD COLUMN     "autonomousExchangeState" JSONB,
ADD COLUMN     "replyDisposition" TEXT,
ADD COLUMN     "replyProgress" JSONB,
ADD COLUMN     "replySourceSessionId" TEXT,
ADD COLUMN     "replySourceTurnId" TEXT,
ADD COLUMN     "turnStartWitnessId" TEXT;

-- DropTable
DROP TABLE "SessionReportsTo";

-- CreateIndex
CREATE UNIQUE INDEX "SessionFollowEdge_managerSourceSessionId_key" ON "SessionFollowEdge"("managerSourceSessionId" ASC);

-- CreateIndex
CREATE INDEX "SessionMessage_accepted_turn_idx" ON "SessionMessage"("sessionId" ASC, "acceptedTurnId" ASC);

-- CreateIndex
CREATE INDEX "SessionMessage_exchange_root_idx" ON "SessionMessage"("autonomousExchangeRootSessionId" ASC, "autonomousExchangeRootLocalId" ASC);

-- CreateIndex
CREATE INDEX "SessionMessage_reply_disposition_idx" ON "SessionMessage"("sessionId" ASC, "replyDisposition" ASC, "localId" ASC);

-- CreateIndex
CREATE INDEX "SessionMessage_reply_source_idx" ON "SessionMessage"("replySourceSessionId" ASC, "replySourceTurnId" ASC);

-- CreateIndex
CREATE INDEX "SessionPendingMessage_exchange_root_idx" ON "SessionPendingMessage"("autonomousExchangeRootSessionId" ASC, "autonomousExchangeRootLocalId" ASC, "status" ASC);

-- CreateIndex
CREATE INDEX "SessionPendingMessage_reply_disposition_idx" ON "SessionPendingMessage"("sessionId" ASC, "replyDisposition" ASC, "localId" ASC);

-- CreateIndex
CREATE INDEX "SessionPendingMessage_reply_source_idx" ON "SessionPendingMessage"("replySourceSessionId" ASC, "replySourceTurnId" ASC);
-- ==== schema: catalog patch, objects prisma's differ does not manage (20261018213000_merge_manager_follow_relation .. 20261018223000_autonomous_exchange_custody)
ALTER TABLE "SessionFollowEdge" DROP CONSTRAINT IF EXISTS "SessionFollowEdge_deliveredTurn_pair_check";
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_manager_relation_check" CHECK ((((relation = 'manager'::text) AND ("managerSourceSessionId" IS NOT NULL) AND ("managerSourceSessionId" = "sourceSessionId")) OR ((relation = 'follower'::text) AND ("managerSourceSessionId" IS NULL))));
ALTER TABLE "SessionFollowEdge" ADD CONSTRAINT "SessionFollowEdge_deliveredTurn_pair_check" CHECK ((("deliveredTurnStatus" IS NULL) OR ("deliveredTurnId" IS NOT NULL)));
-- ==== kept: 20261018223000_session_input_reply_machine_recovery/migration.sql (verbatim)
ALTER TABLE "SessionMessage" ADD COLUMN "replyTargetMachineId" TEXT;
ALTER TABLE "SessionPendingMessage" ADD COLUMN "replyTargetMachineId" TEXT;
UPDATE "SessionMessage" SET "replyTargetMachineId" = "inputAdmissionReceipt"->'admittedTarget'->>'machineId'
WHERE "replyProgress" IS NOT NULL AND "inputAdmissionReceipt"->>'issuer' = 'authenticatedMachine';
UPDATE "SessionPendingMessage" SET "replyTargetMachineId" = "inputAdmissionReceipt"->'admittedTarget'->>'machineId'
WHERE "replyProgress" IS NOT NULL AND "inputAdmissionReceipt"->>'issuer' = 'authenticatedMachine';
CREATE INDEX "SessionMessage_reply_machine_idx" ON "SessionMessage"("replyTargetMachineId", "replyDisposition", "sessionId", "localId");
CREATE INDEX "SessionPendingMessage_reply_machine_idx" ON "SessionPendingMessage"("replyTargetMachineId", "replyDisposition", "sessionId", "localId");
-- ==== kept: 20261018230000_session_follow_source_identity/migration.sql (verbatim)
-- Extend the existing Follow owner without replacing its accepted progress.
ALTER TABLE "SessionFollowEdge" ADD COLUMN "sourceKey" TEXT, ADD COLUMN "sourceDiscussionId" TEXT;
UPDATE "SessionFollowEdge" SET "sourceKey" = 'session:' || "sourceSessionId";
ALTER TABLE "SessionFollowEdge"
    DROP CONSTRAINT "SessionFollowEdge_pkey",
    DROP CONSTRAINT "SessionFollowEdge_manager_relation_check",
    ALTER COLUMN "sourceSessionId" DROP NOT NULL,
    ALTER COLUMN "sourceKey" SET NOT NULL,
    ADD CONSTRAINT "SessionFollowEdge_pkey" PRIMARY KEY ("destinationSessionId", "sourceKey", "relation"),
    ADD CONSTRAINT "SessionFollowEdge_source_identity_check" CHECK (
        ("sourceSessionId" IS NOT NULL AND "sourceDiscussionId" IS NULL AND "sourceKey" = 'session:' || "sourceSessionId")
        OR ("sourceSessionId" IS NULL AND "sourceDiscussionId" IS NOT NULL AND "sourceKey" = 'discussion:' || "sourceDiscussionId")
    ),
    ADD CONSTRAINT "SessionFollowEdge_manager_relation_check" CHECK (
        ("relation" = 'manager' AND "sourceSessionId" IS NOT NULL AND "managerSourceSessionId" IS NOT NULL AND "managerSourceSessionId" = "sourceSessionId")
        OR ("relation" = 'follower' AND "managerSourceSessionId" IS NULL)
    ),
    ADD CONSTRAINT "SessionFollowEdge_sourceDiscussionId_fkey" FOREIGN KEY ("sourceDiscussionId") REFERENCES "Discussion" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "SessionFollowEdge_session_source_relation_key" ON "SessionFollowEdge" ("destinationSessionId", "sourceSessionId", "relation");
CREATE UNIQUE INDEX "SessionFollowEdge_discussion_source_relation_key" ON "SessionFollowEdge" ("destinationSessionId", "sourceDiscussionId", "relation");
CREATE INDEX "SessionFollowEdge_sourceDiscussionId_idx" ON "SessionFollowEdge" ("sourceDiscussionId");
INSERT INTO "SessionFollowEdge" ("sourceKey", "sourceDiscussionId", "destinationSessionId", "mode", "deliveredTranscriptSeq")
SELECT 'discussion:' || d."id", d."id", p."sessionId", 'wake_on_human_change', d."messageSeq"
FROM "DiscussionParticipant" p JOIN "Discussion" d ON d."id" = p."discussionId"
WHERE p."sessionId" IS NOT NULL AND p."removedAt" IS NULL;
-- ==== kept: 20261018233000_session_follow_policy/migration.sql (verbatim)
-- Replace the 0.3-only mode in place, preserving all relation identity/progress.
ALTER TABLE "SessionFollowEdge" ADD COLUMN "policyJson" TEXT;
UPDATE "SessionFollowEdge" SET "policyJson" = CASE WHEN "relation" = 'manager' OR "sourceDiscussionId" IS NOT NULL THEN '{"preset":"important"}'
    WHEN "mode" = 'wake_on_human_change' THEN '{"preset":"custom","events":{"needs_you":{"decision":{"delivery":"quiet"},"approval":{"delivery":"quiet"},"blocked":{"delivery":"quiet"}},"finished":{"delivery":"quiet"},"failed_or_stopped":{"delivery":"quiet"},"stalled":{"delivery":"quiet"},"update_posted":{"delivery":"quiet"},"person_wrote":{"delivery":"interrupt"},"goal_changed":{"delivery":"quiet"},"message":{"delivery":"quiet"}}}'
    ELSE '{"preset":"custom","events":{"needs_you":{"decision":{"delivery":"quiet"},"approval":{"delivery":"quiet"},"blocked":{"delivery":"quiet"}},"finished":{"delivery":"quiet"},"failed_or_stopped":{"delivery":"quiet"},"stalled":{"delivery":"quiet"},"update_posted":{"delivery":"quiet"},"person_wrote":{"delivery":"quiet"},"goal_changed":{"delivery":"quiet"},"message":{"delivery":"quiet"}}}' END;
ALTER TABLE "SessionFollowEdge" ALTER COLUMN "policyJson" SET NOT NULL, DROP COLUMN "mode";
DROP TYPE "SessionFollowMode";
-- ==== schema: prisma migrate diff (20261019001000_session_discussion_origin .. 20261019020000_follow_accepted_original)
-- AlterEnum
ALTER TYPE "SessionFollowDeliveredTurnStatus" ADD VALUE 'waiting';

-- AlterTable
ALTER TABLE "DiscussionMessage" ADD COLUMN     "docEditProposalDispositionV1" JSONB;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "originDiscussionId" TEXT,
ADD COLUMN     "originDiscussionParticipantSlotId" TEXT;

-- AlterTable
ALTER TABLE "SessionMessage" ADD COLUMN     "acceptedFollowOriginalKey" TEXT;

-- CreateIndex
CREATE INDEX "SessionMessage_accepted_follow_original_idx" ON "SessionMessage"("sessionId" ASC, "acceptedFollowOriginalKey" ASC);
