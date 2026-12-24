-- ==== released rows
-- Rows a released 0.2 Home can hold and 0.3 does not take. The server is stopped, so nothing changes them meanwhile.

-- 0.2 cannot have a connected account like these. Refuse before the first change: the second row repeats the key.
-- MySQL shows the first 64 characters of a key.
CREATE TEMPORARY TABLE `_ReleasedRowsRefusal` (`reason` VARCHAR(64) NOT NULL PRIMARY KEY) DEFAULT CHARACTER SET utf8mb4;
INSERT INTO `_ReleasedRowsRefusal` VALUES
    ('Connected account unknown to 0.3. Nothing changed. Remove it.'),
    ('Connected accounts do not fit together. Nothing changed.');
INSERT INTO `_ReleasedRowsRefusal`
SELECT 'Connected account unknown to 0.3. Nothing changed. Remove it.'
FROM DUAL WHERE EXISTS (
    SELECT 1 FROM `ServiceAccountToken` WHERE JSON_UNQUOTE(JSON_EXTRACT(`metadata`, '$.kind')) NOT IN ('oauth', 'token')
) OR EXISTS (
    SELECT 1 FROM (SELECT `vendor` FROM `ServiceAccountToken` UNION ALL SELECT `vendor` FROM `ConnectedServiceAuthGroup`) used
    WHERE CAST(`vendor` AS BINARY) NOT IN ('openai-codex', 'openai', 'anthropic', 'claude-subscription', 'gemini', 'github', 'bitbucket', 'antigravity'));
INSERT INTO `_ReleasedRowsRefusal`
SELECT 'Connected accounts do not fit together. Nothing changed.'
FROM DUAL WHERE EXISTS (
    SELECT 1 FROM `ConnectedServiceAuthGroupMember` member JOIN `ConnectedServiceAuthGroup` auth_group ON auth_group.`id` = member.`groupDbId`
    WHERE CAST(member.`accountId` AS BINARY) <> CAST(auth_group.`accountId` AS BINARY)
       OR CAST(member.`vendor` AS BINARY) <> CAST(auth_group.`vendor` AS BINARY)
       OR CAST(member.`groupId` AS BINARY) <> CAST(auth_group.`groupId` AS BINARY)
) OR EXISTS (
    SELECT 1 FROM `ConnectedServiceUsageSource` source WHERE NOT EXISTS (
        SELECT 1 FROM `ServiceAccountToken` credential WHERE CAST(credential.`accountId` AS BINARY) = CAST(source.`accountId` AS BINARY)
          AND CAST(credential.`vendor` AS BINARY) = CAST(source.`serviceId` AS BINARY)
          AND CAST(credential.`profileId` AS BINARY) = CAST(source.`profileId` AS BINARY)));
DROP TEMPORARY TABLE `_ReleasedRowsRefusal`;

-- A Run that had begun ends here. Runs that only wait, or were claimed without a start, stay and run after the upgrade.
UPDATE `AutomationRun` SET `state` = 'failed', `finishedAt` = CURRENT_TIMESTAMP(3), `updatedAt` = CURRENT_TIMESTAMP(3),
    `errorCode` = 'interrupted_by_update', `errorMessage` = 'Interrupted by the update to 0.3'
WHERE `state` = 'running' OR (`state` IN ('queued', 'claimed') AND (
    `startedAt` IS NOT NULL OR `finishedAt` IS NOT NULL
    OR `producedSessionId` IS NOT NULL OR `summaryCiphertext` IS NOT NULL
    OR EXISTS (SELECT 1 FROM `AutomationRunEvent` event WHERE event.`runId` = `AutomationRun`.`id` AND event.`type` = 'run_started')));

-- Clearing connected accounts can leave a group on an account it lost. Choose the next one as 0.2 does.
UPDATE `ConnectedServiceAuthGroup` SET `activeProfileId` = (
    SELECT member.`profileId` FROM `ConnectedServiceAuthGroupMember` member
    WHERE member.`groupDbId` = `ConnectedServiceAuthGroup`.`id` AND member.`enabled`
    ORDER BY member.`priority`, member.`profileId` LIMIT 1
) WHERE `activeProfileId` IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM `ConnectedServiceAuthGroupMember` member WHERE member.`groupDbId` = `ConnectedServiceAuthGroup`.`id`
      AND CAST(member.`profileId` AS BINARY) = CAST(`ConnectedServiceAuthGroup`.`activeProfileId` AS BINARY)
);

-- A Session shared back to its owner carries a second key. The owner's own key counts.
UPDATE `SessionShare` share JOIN `Session` session
  ON session.`id` = share.`sessionId` AND session.`accountId` = share.`sharedWithUserId`
SET share.`encryptedDataKey` = session.`dataEncryptionKey`
WHERE share.`encryptedDataKey` IS NOT NULL AND session.`dataEncryptionKey` <> share.`encryptedDataKey`;

-- ==== schema: MySQL catalog (20260410103000_add_usage_event .. 20260713210000_add_session_subagent_custody)
ALTER TABLE `VoiceConversation` DROP FOREIGN KEY `VoiceConversation_leaseId_fkey`;
ALTER TABLE `VoiceSessionLease` DROP FOREIGN KEY `VoiceSessionLease_accountId_fkey`;
CREATE TABLE `AccountLiveActivityTarget` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `deviceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `serverId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `activityInstanceKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `activityId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `activityName` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `targetIdentityHash` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `transportMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `bundleId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `environment` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `tokenKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `rawTokenEncrypted` longblob,
  `expoPushToken` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `clientServerUrl` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `endedAt` datetime(3) DEFAULT NULL,
  `lastPushedAt` datetime(3) DEFAULT NULL,
  `lastPayloadHash` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `failureCount` int NOT NULL DEFAULT '0',
  `lastFailureCode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `diagnostics` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountLiveActivityTarget_accountId_targetIdentityHash_key` (`accountId`,`targetIdentityHash`),
  KEY `AccountLiveActivityTarget_lookup_active_idx` (`accountId`,`serverId`,`sessionId`,`activityName`,`endedAt`),
  KEY `AccountLiveActivityTarget_accountId_transportMode_endedAt_idx` (`accountId`,`transportMode`,`endedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionSubagentCustody` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `custodyKey` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `subagentId` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `subagentKey` char(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `groupId` longtext COLLATE utf8mb4_unicode_ci,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '0',
  `content` json NOT NULL,
  `terminalAt` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `pluginId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `contributionId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `immutableGenerationId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `SubagentCustody_scope_subagent_key` (`accountId`,`sessionId`,`custodyKey`,`subagentKey`),
  KEY `SessionSubagentCustody_scope_list_idx` (`accountId`,`sessionId`,`custodyKey`,`subagentKey`),
  KEY `SessionSubagentCustody_sessionId_idx` (`sessionId`),
  KEY `SubagentCustody_generation_retirement_idx` (`accountId`,`pluginId`,`immutableGenerationId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionSubagentCustodyReceipt` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `custodyKey` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `operationId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `requestDigest` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resultSubagentId` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `resultGroupId` longtext COLLATE utf8mb4_unicode_ci,
  `resultStatus` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resultRevision` int NOT NULL,
  `resultUpdatedAt` datetime(3) NOT NULL,
  `expiresAt` datetime(3) NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `pluginId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `contributionId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `immutableGenerationId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `SubagentCustodyReceipt_scope_operation_key` (`accountId`,`sessionId`,`custodyKey`,`operationId`),
  KEY `SessionSubagentCustodyReceipt_scope_expiry_idx` (`accountId`,`sessionId`,`custodyKey`,`expiresAt`),
  KEY `SessionSubagentCustodyReceipt_expiresAt_idx` (`expiresAt`),
  KEY `SessionSubagentCustodyReceipt_sessionId_idx` (`sessionId`),
  KEY `SubagentCustodyReceipt_generation_retirement_idx` (`accountId`,`pluginId`,`immutableGenerationId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionSubagentCustodyRetiredGeneration` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `immutableGenerationId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `capacitySlot` int NOT NULL,
  `retiredAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `SubagentCustodyRetiredGeneration_key` (`accountId`,`pluginId`,`immutableGenerationId`),
  UNIQUE KEY `SubagentCustodyRetiredGeneration_capacity_slot_key` (`accountId`,`capacitySlot`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `UsageEvent` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `observedAt` datetime(3) NOT NULL,
  `agentId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `backendMode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `modelId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `projectKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `workspaceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `source` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `turnId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `isCumulative` tinyint(1) NOT NULL DEFAULT '0',
  `inputTokens` int NOT NULL DEFAULT '0',
  `outputTokens` int NOT NULL DEFAULT '0',
  `reasoningTokens` int NOT NULL DEFAULT '0',
  `cacheReadTokens` int NOT NULL DEFAULT '0',
  `cacheWriteTokens` int NOT NULL DEFAULT '0',
  `totalTokens` int NOT NULL DEFAULT '0',
  `reportedCostUsd` double NOT NULL DEFAULT '0',
  `estimatedCostUsd` double NOT NULL DEFAULT '0',
  `invoiceCostUsd` double NOT NULL DEFAULT '0',
  `billingContext` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `costSource` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `idempotencyKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `costBreakdown` longtext COLLATE utf8mb4_unicode_ci,
  `currency` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'USD',
  `contextUsedTokens` int DEFAULT NULL,
  `contextWindowTokens` int DEFAULT NULL,
  `metadata` json DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `UsageEvent_idempotencyKey_key` (`idempotencyKey`),
  KEY `UsageEvent_accountId_observedAt_idx` (`accountId`,`observedAt`),
  KEY `UsageEvent_sessionId_observedAt_idx` (`sessionId`,`observedAt`),
  KEY `UsageEvent_accountId_agentId_observedAt_idx` (`accountId`,`agentId`,`observedAt`),
  KEY `UsageEvent_accountId_modelId_observedAt_idx` (`accountId`,`modelId`,`observedAt`),
  KEY `UsageEvent_accountId_projectKey_observedAt_idx` (`accountId`,`projectKey`,`observedAt`),
  KEY `UsageEvent_accountId_workspaceId_observedAt_idx` (`accountId`,`workspaceId`,`observedAt`),
  KEY `UsageEvent_accountId_source_observedAt_idx` (`accountId`,`source`,`observedAt`),
  KEY `UsageEvent_accountId_sessionId_source_externalKey_idx` (`accountId`,`sessionId`,`source`,`externalKey`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `plugin_permission_grant_events` (
  `event_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `account_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `plugin_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `capability` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_project_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `scope_workspace_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `subject_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `event_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `actor_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `request_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `grant_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `previous_state_json` longtext COLLATE utf8mb4_unicode_ci,
  `next_state_json` longtext COLLATE utf8mb4_unicode_ci,
  `reason` longtext COLLATE utf8mb4_unicode_ci,
  `created_at` bigint NOT NULL,
  `authority_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'bundled',
  `authority_machine_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `authority_installation_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`event_id`),
  KEY `plugin_permission_events_kind_idx` (`account_id`(64),`plugin_id`(64),`capability`(64),`event_kind`(64),`created_at`),
  KEY `plugin_permission_events_request_idx` (`account_id`,`request_id`),
  KEY `plugin_permission_events_grant_idx` (`account_id`,`grant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `plugin_permission_grant_requests` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `account_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `plugin_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `capability` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_project_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `scope_workspace_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `subject_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `requester_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `reason` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `grant_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_by_user_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `decided_by_user_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `decided_at` bigint DEFAULT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL,
  `authority_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'bundled',
  `authority_machine_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `authority_installation_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `active_identity_key` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `plugin_permission_requests_active_identity_key` (`account_id`,`active_identity_key`),
  KEY `plugin_permission_requests_grant_idx` (`account_id`,`grant_id`),
  KEY `plugin_permission_requests_scope_idx` (`account_id`(64),`plugin_id`(64),`capability`(64),`scope_kind`(64),`scope_project_id`(64),`scope_workspace_id`(64),`authority_kind`(64),`authority_machine_id`(64),`authority_installation_id`(64),`status`(64),`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `plugin_permission_grants` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `account_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `plugin_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `capability` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_project_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `scope_workspace_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `subject_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `request_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `granted_by_user_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `granted_at` bigint NOT NULL,
  `revoked_by_user_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `revoked_at` bigint DEFAULT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL,
  `active_identity_key` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `authority_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'bundled',
  `authority_machine_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `authority_installation_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `plugin_permission_grants_active_identity_key` (`account_id`,`active_identity_key`),
  KEY `plugin_permission_grants_request_idx` (`account_id`,`request_id`),
  KEY `plugin_permission_grants_scope_idx` (`account_id`(64),`plugin_id`(64),`capability`(64),`scope_kind`(64),`scope_project_id`(64),`scope_workspace_id`(64),`authority_kind`(64),`authority_machine_id`(64),`authority_installation_id`(64),`status`(64),`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `review_comment_events` (
  `event_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `comment_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `account_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `project_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `event_kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `event_envelope_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `bulk_action_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `client_mutation_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `actor_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `author_device_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `client_lamport` bigint DEFAULT NULL,
  `server_revision` int NOT NULL,
  `created_at` bigint NOT NULL,
  PRIMARY KEY (`event_id`),
  KEY `review_comment_events_comment_idx` (`comment_id`,`server_revision`),
  KEY `review_comment_events_account_project_idx` (`account_id`,`project_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `review_comments` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `account_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `project_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `workspace_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `session_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `run_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `engine_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `finding_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `thread_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `parent_comment_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `flags_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `anchor_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `anchor_file_path` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `anchor_folder_path` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `snapshot_envelope_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `body_envelope_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `body_version` int NOT NULL,
  `author_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `edits_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `dispositions_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `evidence_json` longtext COLLATE utf8mb4_unicode_ci,
  `transitions_json` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `fingerprint_json` longtext COLLATE utf8mb4_unicode_ci,
  `linked_refs_json` longtext COLLATE utf8mb4_unicode_ci,
  `suggested_fix_json` longtext COLLATE utf8mb4_unicode_ci,
  `metadata_json` longtext COLLATE utf8mb4_unicode_ci,
  `tombstone_json` longtext COLLATE utf8mb4_unicode_ci,
  `create_client_mutation_id` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL,
  `create_request_fingerprint` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `server_revision` int NOT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `review_comments_account_create_mutation_key` (`account_id`,`create_client_mutation_id`),
  KEY `review_comments_project_state_idx` (`project_id`,`state`,`updated_at`),
  KEY `review_comments_project_run_idx` (`project_id`,`run_id`,`updated_at`),
  KEY `review_comments_project_engine_idx` (`project_id`,`engine_id`,`updated_at`),
  KEY `review_comments_project_file_idx` (`project_id`,`anchor_file_path`,`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `VoiceConversation` ADD `providerConversationKey` char(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `VoiceConversation_providerId_providerConversationKey_key` (`providerId`,`providerConversationKey`);
ALTER TABLE `VoiceSessionLease` ADD `providerBindingNonce` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `providerConversationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `providerConversationKey` char(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `providerId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `sessionId` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `VoiceSessionLease_providerBindingNonce_key` (`providerBindingNonce`), ADD KEY `VoiceSessionLease_provider_binding_key_lookup_idx` (`accountId`,`providerId`,`providerConversationKey`), ADD KEY `VoiceSessionLease_provider_binding_lookup_idx` (`accountId`,`providerId`,`providerConversationId`);
ALTER TABLE `AccountLiveActivityTarget` ADD CONSTRAINT `AccountLiveActivityTarget_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyReceipt` ADD CONSTRAINT `SessionSubagentCustodyReceipt_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyReceipt` ADD CONSTRAINT `SessionSubagentCustodyReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyRetiredGeneration` ADD CONSTRAINT `SessionSubagentCustodyRetiredGeneration_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageEvent` ADD CONSTRAINT `UsageEvent_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageEvent` ADD CONSTRAINT `UsageEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `VoiceConversation` ADD CONSTRAINT `VoiceConversation_leaseId_fkey` FOREIGN KEY (`leaseId`) REFERENCES `VoiceSessionLease` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `VoiceSessionLease` ADD CONSTRAINT `VoiceSessionLease_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `plugin_permission_grant_events` ADD CONSTRAINT `plugin_permission_grant_events_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `plugin_permission_grant_requests` ADD CONSTRAINT `plugin_permission_grant_requests_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `plugin_permission_grants` ADD CONSTRAINT `plugin_permission_grants_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_events` ADD CONSTRAINT `review_comment_events_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_events` ADD CONSTRAINT `review_comment_events_comment_id_fkey` FOREIGN KEY (`comment_id`) REFERENCES `review_comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comments` ADD CONSTRAINT `review_comments_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20260723150000_add_external_session_publication_authority/migration.sql (verbatim)
ALTER TABLE `Session`
    ADD COLUMN `currentStorageState` VARCHAR(191) NOT NULL DEFAULT 'hosted',
    ADD COLUMN `acceptedThroughServerSeq` INTEGER NULL,
    ADD COLUMN `materializationPublicationId` VARCHAR(191) NULL,
    ADD COLUMN `materializedThroughSourceAt` BIGINT NULL,
    ADD COLUMN `publishedThroughServerSeq` INTEGER NULL;

-- Predecessor direct External Session rows were created before any
-- server-readable publication authority existed, so nothing proves their
-- server transcript is the complete conversation. Inheriting the `hosted`
-- default would make them unbounded and shareable. They fail closed at
-- `legacy_external_unknown` until the owner machine reconciles them; the
-- message count is deliberately not consulted, because a partial import is
-- exactly the row that looks non-empty. Ordinary Sessions keep `hosted`.
-- The binary conversion keeps the prefix byte-exact under MySQL's default
-- accent/case-insensitive collation.
UPDATE `Session`
SET `currentStorageState` = 'legacy_external_unknown'
WHERE CONVERT(`tag` USING BINARY) LIKE _binary'direct:v1:%';
-- ==== kept: 20260725100000_activate_qualified_connected_accounts_v4/migration.sql (corrected for the upgrade)
DROP TEMPORARY TABLE IF EXISTS `_QualifiedLegacyServiceMap`;
CREATE TEMPORARY TABLE `_QualifiedLegacyServiceMap` (
    `serviceId` VARBINARY(191) NOT NULL PRIMARY KEY, `pluginId` VARCHAR(191) NOT NULL,
    `localId` VARCHAR(191) NOT NULL, `serviceDigest` CHAR(64) NOT NULL,
    `defaultModeId` VARCHAR(191) NOT NULL, `oauthModeId` VARCHAR(191),
    `tokenModeId` VARCHAR(191)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
INSERT INTO `_QualifiedLegacyServiceMap` VALUES
    ('openai-codex', 'happier.agent.codex', 'openai-codex', 'a8d53eff624b4a3b71570b0367fc4738a8ea4dc5f3018bbc501f281dad087bea', 'oauth', 'oauth', 'legacy-token-unsupported'),
    ('openai', 'happier.voice.openai', 'openai', 'ec3a0fd63cbee7f50c3e2977fc882d6183379e6392b5d51b3efa390cc53f7c9b', 'api-key', 'legacy-oauth-unsupported', 'api-key'),
    ('anthropic', 'happier.agent.claude', 'anthropic', '749d2df955d1d61572285abffa1d2324101c1433c355946eba65bb121a63987a', 'api-key', 'legacy-oauth-unsupported', 'api-key'),
    ('claude-subscription', 'happier.agent.claude', 'claude-subscription', '40a8a0ad2615b95f046a13632ac3d0aae5da32ef634dd11053ecad6e1884675e', 'setup-token', 'oauth', 'setup-token'),
    ('gemini', 'happier.agent.gemini', 'gemini-account', '38b3ec1a4e87b7ce2a5bd41838eb0e5155170df35d937709d8db4836442f9e23', 'api-key', 'legacy-oauth-unsupported', 'api-key'),
    ('github', 'happier.scm.forge.github', 'github-account', 'bafdd80f57f752d0867fef33b99a3750286f07a2c2dc4896c3b7f7bb7c707ebd', 'fine-grained-pat', 'legacy-oauth-unsupported', 'fine-grained-pat'),
    ('bitbucket', 'happier.scm.forge.bitbucket', 'bitbucket-account', '4b276e5f5b66a036ede597b0926d7f7991772bfe891698b76fd7be0e52fa2616', 'manual', 'legacy-oauth-unsupported', 'manual'),
    ('antigravity', 'happier.agent.antigravity', 'antigravity-account', '1e3efca62a3732d77c8707f4cca89a6fa6c6dfddc975f8ad382edf931c4f0467', 'oauth-personal', 'oauth-personal', 'legacy-token-unsupported');

-- Prepare the validated predecessor rows for canonical qualified identity.
-- Nullable expansion plus unique indexes gives activation a database-enforced
-- duplicate/collision guard before any column becomes required.

ALTER TABLE `ServiceAccountToken`
    ADD COLUMN `service_plugin_id` LONGTEXT NULL,
    ADD COLUMN `service_local_id` LONGTEXT NULL,
    ADD COLUMN `qualified_service_digest` CHAR(64) NULL,
    ADD COLUMN `connected_account_id` LONGTEXT NULL,
    ADD COLUMN `qualified_identity_digest` CHAR(64) NULL,
    ADD COLUMN `authentication_mode_id` VARCHAR(191) NULL,
    ADD COLUMN `configuration_revision` VARCHAR(191) NULL,
    ADD COLUMN `configuration_content` LONGBLOB NULL;

ALTER TABLE `ServiceAccountToken`
    ADD CONSTRAINT `sat_configuration_sidecar_pair_check`
    CHECK ((`configuration_revision` IS NULL) = (`configuration_content` IS NULL));

CREATE UNIQUE INDEX `sat_qualified_identity_key`
ON `ServiceAccountToken`(`accountId`, `qualified_identity_digest`);

ALTER TABLE `ConnectedServiceAuthGroup`
    ADD COLUMN `service_plugin_id` LONGTEXT NULL,
    ADD COLUMN `service_local_id` LONGTEXT NULL,
    ADD COLUMN `qualified_service_digest` CHAR(64) NULL,
    ADD COLUMN `qualified_group_digest` CHAR(64) NULL,
    ADD COLUMN `active_connected_account_id` LONGTEXT NULL;

CREATE UNIQUE INDEX `csag_qualified_group_key`
ON `ConnectedServiceAuthGroup`(`accountId`, `qualified_group_digest`);

ALTER TABLE `ConnectedServiceAuthGroupMember`
    ADD COLUMN `credential_id` VARCHAR(191) NULL,
    ADD COLUMN `qualified_service_digest` CHAR(64) NULL,
    ADD COLUMN `qualified_group_digest` CHAR(64) NULL,
    ADD COLUMN `qualified_identity_digest` CHAR(64) NULL;

CREATE UNIQUE INDEX `csagm_group_credential_key`
ON `ConnectedServiceAuthGroupMember`(`groupDbId`, `credential_id`);

ALTER TABLE `ConnectedServiceUsageSource`
    ADD COLUMN `service_plugin_id` LONGTEXT NULL,
    ADD COLUMN `service_local_id` LONGTEXT NULL,
    ADD COLUMN `qualified_service_digest` CHAR(64) NULL,
    ADD COLUMN `connected_account_id` LONGTEXT NULL,
    ADD COLUMN `qualified_identity_digest` CHAR(64) NULL,
    ADD COLUMN `credential_id` VARCHAR(191) NULL;

-- Activate exact qualified identity across credential, group, member, and usage
-- rows. The frozen map combines five 0.2.1 services, prospective Remote GitHub,
-- and evolved-Dev Bitbucket compatibility.

UPDATE `ServiceAccountToken` credential
JOIN `_QualifiedLegacyServiceMap` mapping
  ON CAST(mapping.`serviceId` AS BINARY) = CAST(credential.`vendor` AS BINARY)
SET
    credential.`service_plugin_id` = mapping.`pluginId`,
    credential.`service_local_id` = mapping.`localId`,
    credential.`qualified_service_digest` = mapping.`serviceDigest`,
    credential.`connected_account_id` = credential.`profileId`,
    credential.`qualified_identity_digest` = SHA2(CONCAT(
        '["account",', JSON_QUOTE(mapping.`pluginId`), ',',
        JSON_QUOTE(mapping.`localId`), ',', JSON_QUOTE(credential.`profileId`), ']'
    ), 256),
    credential.`authentication_mode_id` = CASE JSON_UNQUOTE(JSON_EXTRACT(credential.`metadata`, '$.kind'))
        WHEN 'oauth' THEN mapping.`oauthModeId`
        WHEN 'token' THEN mapping.`tokenModeId`
        ELSE mapping.`defaultModeId`
    END;

UPDATE `ConnectedServiceAuthGroup` auth_group
JOIN `_QualifiedLegacyServiceMap` mapping
  ON CAST(mapping.`serviceId` AS BINARY) = CAST(auth_group.`vendor` AS BINARY)
SET
    auth_group.`service_plugin_id` = mapping.`pluginId`,
    auth_group.`service_local_id` = mapping.`localId`,
    auth_group.`qualified_service_digest` = mapping.`serviceDigest`,
    auth_group.`qualified_group_digest` = SHA2(CONCAT(
        '["group",', JSON_QUOTE(mapping.`pluginId`), ',',
        JSON_QUOTE(mapping.`localId`), ',', JSON_QUOTE(auth_group.`groupId`), ']'
    ), 256),
    auth_group.`active_connected_account_id` = auth_group.`activeProfileId`;

UPDATE `ConnectedServiceAuthGroupMember` member
JOIN `ConnectedServiceAuthGroup` auth_group
  ON CAST(auth_group.`id` AS BINARY) = CAST(member.`groupDbId` AS BINARY)
JOIN `ServiceAccountToken` credential
  ON CAST(credential.`accountId` AS BINARY) = CAST(member.`accountId` AS BINARY)
 AND CAST(credential.`vendor` AS BINARY) = CAST(member.`vendor` AS BINARY)
 AND CAST(credential.`profileId` AS BINARY) = CAST(member.`profileId` AS BINARY)
SET
    member.`credential_id` = credential.`id`,
    member.`qualified_service_digest` = credential.`qualified_service_digest`,
    member.`qualified_group_digest` = auth_group.`qualified_group_digest`,
    member.`qualified_identity_digest` = credential.`qualified_identity_digest`;

UPDATE `ConnectedServiceUsageSource` source
JOIN `ServiceAccountToken` credential
  ON CAST(credential.`accountId` AS BINARY) = CAST(source.`accountId` AS BINARY)
 AND CAST(credential.`vendor` AS BINARY) = CAST(source.`serviceId` AS BINARY)
 AND CAST(credential.`profileId` AS BINARY) = CAST(source.`profileId` AS BINARY)
SET
    source.`service_plugin_id` = credential.`service_plugin_id`,
    source.`service_local_id` = credential.`service_local_id`,
    source.`qualified_service_digest` = credential.`qualified_service_digest`,
    source.`connected_account_id` = credential.`connected_account_id`,
    source.`qualified_identity_digest` = credential.`qualified_identity_digest`,
    source.`credential_id` = credential.`id`;

DROP TEMPORARY TABLE `_QualifiedLegacyServiceMap`;

ALTER TABLE `ServiceAccountToken`
  MODIFY `vendor` VARCHAR(191) NULL, MODIFY `profileId` VARCHAR(191) NULL,
  MODIFY `service_plugin_id` LONGTEXT NOT NULL, MODIFY `service_local_id` LONGTEXT NOT NULL,
  MODIFY `qualified_service_digest` CHAR(64) NOT NULL, MODIFY `connected_account_id` LONGTEXT NOT NULL,
  MODIFY `qualified_identity_digest` CHAR(64) NOT NULL, MODIFY `authentication_mode_id` VARCHAR(191) NOT NULL;
CREATE UNIQUE INDEX `sat_qualified_credential_fkey`
  ON `ServiceAccountToken`(`accountId`,`qualified_service_digest`,`qualified_identity_digest`,`id`);

ALTER TABLE `ConnectedServiceAuthGroup`
  MODIFY `vendor` VARCHAR(191) NULL, MODIFY `service_plugin_id` LONGTEXT NOT NULL,
  MODIFY `service_local_id` LONGTEXT NOT NULL, MODIFY `qualified_service_digest` CHAR(64) NOT NULL,
  MODIFY `qualified_group_digest` CHAR(64) NOT NULL;
CREATE UNIQUE INDEX `csag_qualified_group_fkey`
  ON `ConnectedServiceAuthGroup`(`accountId`,`qualified_service_digest`,`qualified_group_digest`,`id`);

ALTER TABLE `ConnectedServiceAuthGroupMember`
  DROP FOREIGN KEY `ConnectedServiceAuthGroupMember_groupDbId_fkey`,
  DROP FOREIGN KEY `ConnectedServiceAuthGroupMember_accountId_vendor_profileId_fkey`,
  MODIFY `vendor` VARCHAR(191) NULL, MODIFY `groupId` VARCHAR(191) NULL,
  MODIFY `profileId` VARCHAR(191) NULL, MODIFY `credential_id` VARCHAR(191) NOT NULL,
  MODIFY `qualified_service_digest` CHAR(64) NOT NULL, MODIFY `qualified_group_digest` CHAR(64) NOT NULL,
  MODIFY `qualified_identity_digest` CHAR(64) NOT NULL,
  ADD CONSTRAINT `csagm_group_fkey`
    FOREIGN KEY (`accountId`,`qualified_service_digest`,`qualified_group_digest`,`groupDbId`)
    REFERENCES `ConnectedServiceAuthGroup`(`accountId`,`qualified_service_digest`,`qualified_group_digest`,`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `csagm_credential_fkey`
    FOREIGN KEY (`accountId`,`qualified_service_digest`,`qualified_identity_digest`,`credential_id`)
    REFERENCES `ServiceAccountToken`(`accountId`,`qualified_service_digest`,`qualified_identity_digest`,`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX `ConnectedServiceAuthGroupMember_accountId_vendor_profileId_idx`
  ON `ConnectedServiceAuthGroupMember`;
CREATE INDEX `ConnectedServiceAuthGroupMember_credential_id_idx`
  ON `ConnectedServiceAuthGroupMember`(`credential_id`);

ALTER TABLE `ConnectedServiceUsageSource`
  MODIFY `serviceId` VARCHAR(191) NULL, MODIFY `profileId` VARCHAR(191) NULL,
  MODIFY `service_plugin_id` LONGTEXT NOT NULL, MODIFY `service_local_id` LONGTEXT NOT NULL,
  MODIFY `qualified_service_digest` CHAR(64) NOT NULL, MODIFY `connected_account_id` LONGTEXT NOT NULL,
  MODIFY `qualified_identity_digest` CHAR(64) NOT NULL, MODIFY `credential_id` VARCHAR(191) NOT NULL,
  ADD CONSTRAINT `csus_credential_fkey`
    FOREIGN KEY (`accountId`,`qualified_service_digest`,`qualified_identity_digest`,`credential_id`)
    REFERENCES `ServiceAccountToken`(`accountId`,`qualified_service_digest`,`qualified_identity_digest`,`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20260725110000_reconcile_predecessor_migration_lineage/migration.sql (verbatim)
-- Preserve the remote-dev migration ledger and move its physical schema to the
-- current canonical names and widths through an append-only transition.

-- The supported 0.2 predecessor dropped this released compatibility table,
-- while 0.3 still reads it until each service/profile is replaced or deleted.
-- Recreate only the missing storage; an existing table and its rows stay intact.
CREATE TABLE IF NOT EXISTS `ServiceAccountQuotaSnapshot` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `vendor` VARCHAR(191) NOT NULL,
    `profileId` VARCHAR(191) NOT NULL DEFAULT 'default',
    `snapshot` LONGBLOB NOT NULL,
    `status` VARCHAR(191) NULL,
    `fetchedAt` DATETIME(3) NULL,
    `staleAfterMs` INTEGER NULL,
    `metadata` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ServiceAccountQuotaSnapshot_accountId_idx`(`accountId`),
    UNIQUE INDEX `ServiceAccountQuotaSnapshot_accountId_vendor_profileId_key`(`accountId`, `vendor`, `profileId`),
    PRIMARY KEY (`id`),
    CONSTRAINT `ServiceAccountQuotaSnapshot_accountId_fkey`
        FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SessionTurn`
    RENAME COLUMN `provider` TO `agentId`,
    RENAME COLUMN `providerTurnId` TO `agentTurnId`,
    RENAME COLUMN `providerRollbackOrdinal` TO `agentRollbackOrdinal`,
    RENAME INDEX `SessionTurn_sessionId_provider_providerTurnId_idx`
    TO `SessionTurn_sessionId_agentId_agentTurnId_idx`;

ALTER TABLE `ConnectedServiceUsageSource`
    DROP FOREIGN KEY `csus_paur_fkey`,
    ADD CONSTRAINT `csus_record_fkey`
        FOREIGN KEY (`accountId`, `providerAccountUsageRecordId`)
        REFERENCES `ProviderAccountUsageRecord`(`accountId`, `recordId`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    RENAME INDEX `csus_paur_idx` TO `csus_record_idx`;

ALTER TABLE `SessionSystemRecord`
    MODIFY COLUMN `namespace` VARCHAR(64) NOT NULL,
    MODIFY COLUMN `kind` VARCHAR(64) NOT NULL,
    RENAME INDEX `ssr_account_session_kind_updated_id_idx`
    TO `SessionSystemRecord_account_kind_updated_idx`;

ALTER TABLE `SessionOrganizationOrderEntry`
    MODIFY COLUMN `scopeKind` VARCHAR(64) NOT NULL,
    MODIFY COLUMN `itemKind` VARCHAR(64) NOT NULL;
ALTER TABLE `SessionOrganizationLabel`
    MODIFY COLUMN `labelKind` VARCHAR(191) NOT NULL;
-- ==== schema: MySQL catalog (20260727140000_add_session_metadata_privacy_envelope .. 20260727140000_add_session_metadata_privacy_envelope)
ALTER TABLE `Session` ADD `metadataLayoutVersion` int NOT NULL DEFAULT '0', ADD `ownerMetadata` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
-- ==== kept: 20260729102000_add_voice_conversation_grant_provenance/migration.sql (corrected for the upgrade)
-- Persist the quota grant classification after the pruneable lease is removed.
ALTER TABLE `VoiceConversation`
ADD COLUMN `grantedBy` VARCHAR(191) NULL,
ADD COLUMN `grantPeriodKey` VARCHAR(191) NULL;

-- Preserve exact known provenance for completed rows whose lease still exists.
-- Rows whose lease was already pruned remain NULL (legacy/unknown).
UPDATE `VoiceConversation` AS conversation
INNER JOIN `VoiceSessionLease` AS lease
    ON conversation.`leaseId` = lease.`id`
SET conversation.`grantedBy` = COALESCE(conversation.`grantedBy`, lease.`grantedBy`),
    conversation.`grantPeriodKey` = COALESCE(conversation.`grantPeriodKey`, lease.`periodKey`)
WHERE conversation.`grantedBy` IS NULL
   OR conversation.`grantPeriodKey` IS NULL;
-- ==== kept: 20260731170000_expand_session_system_record_addresses/migration.sql (verbatim)
ALTER TABLE `SessionSystemRecord`
MODIFY `namespace` VARCHAR(64) NOT NULL,
MODIFY `kind` VARCHAR(64) NOT NULL,
ADD COLUMN `ownerKind` VARCHAR(16) NULL,
ADD COLUMN `pluginId` LONGTEXT NULL,
ADD COLUMN `namespaceAddressKey` BINARY(32) NULL,
ADD COLUMN `recordAddressKey` BINARY(32) NULL,
ADD COLUMN `version` INTEGER NOT NULL DEFAULT 1,
ADD CONSTRAINT `SessionSystemRecord_ownerKind_check`
  CHECK (`ownerKind` IS NULL OR `ownerKind` IN ('host', 'plugin')),
ADD CONSTRAINT `SessionSystemRecord_version_check`
  CHECK (`version` BETWEEN 1 AND 2147483647);
