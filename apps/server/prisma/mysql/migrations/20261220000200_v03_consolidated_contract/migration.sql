-- ==== schema: MySQL catalog (20260809170000_add_plugin_data_and_message_admission .. 20260809170000_add_plugin_data_and_message_admission)
CREATE TABLE `AccountPluginIntent` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `desiredVersion` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '0',
  `offlineUiHosting` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'disabled',
  `writableCollections` json NOT NULL,
  `releaseLessDeclaration` json DEFAULT NULL,
  `revision` bigint NOT NULL DEFAULT '0',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountPluginIntent_accountId_pluginId_key` (`accountId`,`pluginId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountPluginRelease` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `version` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `archiveDigestSha256` varchar(71) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `normalizedManifest` json NOT NULL,
  `collectionContracts` json NOT NULL,
  `uiSlots` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountPluginRelease_accountId_pluginId_version_key` (`accountId`,`pluginId`,`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountPluginUiArtifact` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `releaseId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `contributionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `tier` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `platform` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `artifactDigest` varchar(71) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `compatibility` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountPluginUiArtifact_release_slot_key` (`releaseId`,`contributionId`,`tier`,`platform`),
  UNIQUE KEY `AccountPluginUiArtifact_artifactId_key` (`artifactId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionContract` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `schemaVersion` int NOT NULL,
  `contractDigest` varchar(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `normalizedSchema` json NOT NULL,
  `indexes` json NOT NULL,
  `relations` json NOT NULL,
  `privacyProjection` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginCollectionContract_identity_digest_key` (`pluginId`,`collectionId`,`contractDigest`),
  KEY `PluginCollectionContract_identity_idx` (`pluginId`,`collectionId`),
  CONSTRAINT `PluginCollectionContract_contract_digest_check` CHECK (regexp_like(`contractDigest`,_utf8mb4'^[A-Za-z0-9_-]{43}$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionIndexEntry` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `indexStateId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `encodedSortKey` varbinary(2318) NOT NULL,
  `rowId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `rowRevision` int NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginCollectionIndexEntry_sort_key` (`indexStateId`,`encodedSortKey`),
  KEY `PluginCollectionIndexEntry_row_idx` (`indexStateId`,`rowId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionIndexState` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `indexId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `contractId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `contractDigest` varchar(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `buildState` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `indexedThroughRevision` int DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginCollectionIndexState_identity_key` (`accountId`,`pluginId`,`collectionId`,`indexId`,`contractDigest`),
  KEY `PluginCollectionIndexState_build_idx` (`accountId`,`pluginId`,`collectionId`,`buildState`),
  KEY `PluginCollectionIndexState_contractId_fkey` (`contractId`),
  CONSTRAINT `PluginCollectionIndexState_contract_digest_check` CHECK (regexp_like(`contractDigest`,_utf8mb4'^[A-Za-z0-9_-]{43}$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionProjection` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rowDbId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rowId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `fieldId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `typedEncodedValue` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `rowRevision` int NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginCollectionProjection_row_field_key` (`rowDbId`,`fieldId`),
  KEY `PluginCollectionProjection_field_idx` (`accountId`,`pluginId`,`collectionId`,`fieldId`),
  KEY `PluginCollectionProjection_row_idx` (`accountId`,`pluginId`,`collectionId`,`rowId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionRelation` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sourceRowDbId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourcePluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceCollectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceRowId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `relationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetKind` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetPluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetCollectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetRowId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL,
  `sourceRevision` int NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `deletedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `PluginCollectionRelation_source_idx` (`accountId`,`sourcePluginId`,`sourceCollectionId`,`sourceRowId`,`deletedAt`),
  KEY `PluginCollectionRelation_target_idx` (`accountId`,`targetKind`,`targetPluginId`,`targetCollectionId`,`targetRowId`,`deletedAt`),
  KEY `PluginCollectionRelation_sourceRowDbId_fkey` (`sourceRowDbId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionRow` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rowId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `schemaVersion` int NOT NULL,
  `revision` int NOT NULL,
  `contractId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `contractDigest` varchar(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `contentEnvelope` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `deletedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginCollectionRow_account_identity_key` (`accountId`,`pluginId`,`collectionId`,`rowId`),
  KEY `PluginCollectionRow_account_live_idx` (`accountId`,`pluginId`,`collectionId`,`deletedAt`),
  KEY `PluginCollectionRow_account_contract_idx` (`accountId`,`pluginId`,`collectionId`,`contractDigest`),
  KEY `PluginCollectionRow_contractId_fkey` (`contractId`),
  CONSTRAINT `PluginCollectionRow_contract_digest_check` CHECK (regexp_like(`contractDigest`,_utf8mb4'^[A-Za-z0-9_-]{43}$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginMachineMaterialization` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `serverIdentityId` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `materializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `version` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceClass` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `portableRelease` tinyint(1) NOT NULL,
  `archiveDigestSha256` varchar(71) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `uiArtifacts` json NOT NULL,
  `enabled` tinyint(1) NOT NULL,
  `trustState` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `observedAt` datetime(3) NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginMachineMaterialization_machineId_materializationId_key` (`machineId`,`materializationId`),
  KEY `PluginMachineMaterialization_account_server_machine_idx` (`accountId`,`serverIdentityId`,`machineId`),
  KEY `PluginMachineMaterialization_accountId_pluginId_idx` (`accountId`,`pluginId`),
  KEY `PluginMachineMaterialization_accountId_machineId_fkey` (`accountId`,`machineId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Machine` ADD `operationProtocolCapabilities` json DEFAULT NULL, ADD `operationProtocolCapabilitiesRevision` int DEFAULT NULL, ADD `pluginMaterializationRevision` bigint DEFAULT NULL;
ALTER TABLE `SessionMessage` ADD `inputAdmissionReceipt` json DEFAULT NULL, ADD `requestEqualityEvidenceV1` json DEFAULT NULL;
ALTER TABLE `SessionPendingMessage` ADD `inputAdmissionReceipt` json DEFAULT NULL, ADD `requestEqualityEvidenceV1` json DEFAULT NULL;
ALTER TABLE `AccountPluginIntent` ADD CONSTRAINT `AccountPluginIntent_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountPluginRelease` ADD CONSTRAINT `AccountPluginRelease_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountPluginUiArtifact` ADD CONSTRAINT `AccountPluginUiArtifact_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AccountPluginUiArtifact` ADD CONSTRAINT `AccountPluginUiArtifact_releaseId_fkey` FOREIGN KEY (`releaseId`) REFERENCES `AccountPluginRelease` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionIndexEntry` ADD CONSTRAINT `PluginCollectionIndexEntry_indexStateId_fkey` FOREIGN KEY (`indexStateId`) REFERENCES `PluginCollectionIndexState` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionIndexState` ADD CONSTRAINT `PluginCollectionIndexState_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionIndexState` ADD CONSTRAINT `PluginCollectionIndexState_contractId_fkey` FOREIGN KEY (`contractId`) REFERENCES `PluginCollectionContract` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionProjection` ADD CONSTRAINT `PluginCollectionProjection_rowDbId_fkey` FOREIGN KEY (`rowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionRelation` ADD CONSTRAINT `PluginCollectionRelation_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionRelation` ADD CONSTRAINT `PluginCollectionRelation_sourceRowDbId_fkey` FOREIGN KEY (`sourceRowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionRow` ADD CONSTRAINT `PluginCollectionRow_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionRow` ADD CONSTRAINT `PluginCollectionRow_contractId_fkey` FOREIGN KEY (`contractId`) REFERENCES `PluginCollectionContract` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginMachineMaterialization` ADD CONSTRAINT `PluginMachineMaterialization_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginMachineMaterialization` ADD CONSTRAINT `PluginMachineMaterialization_accountId_machineId_fkey` FOREIGN KEY (`accountId`, `machineId`) REFERENCES `Machine` (`accountId`, `id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20260810120000_contract_session_system_record_addresses/migration.sql (verbatim)
-- The operator-run final backfill/audit has excluded predecessor writers before
-- this CONTRACT migration. Run this explicit preflight before ALTER so MySQL's
-- non-strict coercions cannot turn a missed nullable expanded row into a
-- zero-filled contracted key. The duplicate primary-key insert is a hard
-- error in every supported sql_mode when an invalid or duplicate row exists.
CREATE TEMPORARY TABLE `_SessionSystemRecord_contract_preflight` (
    `ok` TINYINT NOT NULL PRIMARY KEY
);

INSERT INTO `_SessionSystemRecord_contract_preflight` (`ok`)
SELECT 1
UNION ALL
SELECT 1
FROM DUAL
WHERE EXISTS (
    SELECT 1
    FROM `SessionSystemRecord`
    WHERE `ownerKind` IS NULL
        OR `ownerKind` NOT IN ('host', 'plugin')
        OR (`ownerKind` = 'host' AND `pluginId` IS NOT NULL)
        OR (`ownerKind` = 'plugin' AND (`pluginId` IS NULL OR OCTET_LENGTH(`pluginId`) = 0))
        OR `namespaceAddressKey` IS NULL
        OR OCTET_LENGTH(`namespaceAddressKey`) <> 32
        OR `recordAddressKey` IS NULL
        OR OCTET_LENGTH(`recordAddressKey`) <> 32
        OR `version` < 1
        OR `version` > 2147483647
)
OR EXISTS (
    SELECT 1
    FROM `SessionSystemRecord`
    GROUP BY `accountId`, `sessionId`, `recordAddressKey`
    HAVING COUNT(*) > 1
);

DROP TEMPORARY TABLE `_SessionSystemRecord_contract_preflight`;

CREATE INDEX `SessionSystemRecord_sessionId_idx`
ON `SessionSystemRecord`(`sessionId`);

ALTER TABLE `SessionSystemRecord`
    DROP CHECK `SessionSystemRecord_ownerKind_check`,
    DROP INDEX `SessionSystemRecord_accountId_sessionId_namespace_localId_key`,
    DROP INDEX `SessionSystemRecord_account_kind_updated_idx`,
    DROP INDEX `SessionSystemRecord_sessionId_namespace_kind_updatedAt_id_idx`,
    MODIFY `ownerKind` VARCHAR(16) NOT NULL,
    MODIFY `pluginId` LONGTEXT NULL,
    MODIFY `namespaceAddressKey` BINARY(32) NOT NULL,
    MODIFY `recordAddressKey` BINARY(32) NOT NULL,
    MODIFY `version` INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN `permissionTurnId` VARCHAR(191) NULL,
    ADD COLUMN `permissionRequestId` VARCHAR(256) NULL,
    ADD CONSTRAINT `SessionSystemRecord_owner_plugin_check`
        CHECK (
            (`ownerKind` = 'host' AND `pluginId` IS NULL)
            OR
            (`ownerKind` = 'plugin' AND `pluginId` IS NOT NULL AND CHAR_LENGTH(`pluginId`) > 0)
        ),
    ADD CONSTRAINT `SessionSystemRecord_permission_mediation_identity_check`
        CHECK (
            (
                `namespace` = 'permission'
                AND `kind` IN ('remote_settlement.v1', 'remote_grant.v1')
                AND (
                    (`permissionTurnId` IS NULL AND `permissionRequestId` IS NULL)
                    OR
                    (`permissionTurnId` IS NOT NULL AND `permissionRequestId` IS NOT NULL)
                )
            )
            OR
            (
                NOT (`namespace` = 'permission' AND `kind` IN ('remote_settlement.v1', 'remote_grant.v1'))
                AND `permissionTurnId` IS NULL
                AND `permissionRequestId` IS NULL
            )
        ),
    ADD UNIQUE INDEX `SessionSystemRecord_account_session_record_key`
        (`accountId`, `sessionId`, `recordAddressKey`),
    ADD INDEX `SessionSystemRecord_account_namespace_kind_updated_idx`
        (`accountId`, `sessionId`, `namespaceAddressKey`, `kind`, `updatedAt`, `id`);
-- ==== schema: MySQL catalog (20260810130000_add_plugin_webhook_ingress_v1 .. 20260816220000_add_pending_message_mutation_rejoin)
CREATE TABLE `AccountEncryptionTransition` (
  `id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `fromEncryptionMode` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `toEncryptionMode` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceAccountVersion` int NOT NULL,
  `sourceSettingsVersion` int NOT NULL,
  `sourceSigningKeyFingerprint` varchar(49) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `sourceContentKeyFingerprint` varchar(49) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetSigningKeyFingerprint` varchar(49) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetContentKeyFingerprint` varchar(49) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetAccountPublicKey` varchar(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetContentPublicKey` blob,
  `targetContentPublicKeySig` blob,
  `status` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `activeAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `preparedAt` datetime(3) NOT NULL,
  `authorizedAt` datetime(3) DEFAULT NULL,
  `expiresAt` datetime(3) NOT NULL,
  `activatedAt` datetime(3) DEFAULT NULL,
  `activatedAccountVersion` int DEFAULT NULL,
  `activatedAccountUpdatedAt` datetime(3) DEFAULT NULL,
  `activatedAccountCursor` int DEFAULT NULL,
  `cancelledAt` datetime(3) DEFAULT NULL,
  `expiredAt` datetime(3) DEFAULT NULL,
  `censusParticipantCount` int NOT NULL DEFAULT '0',
  `censusSourceBytes` bigint NOT NULL DEFAULT '0',
  `censusTargetBytes` bigint NOT NULL DEFAULT '0',
  `stagedParticipantCount` int NOT NULL DEFAULT '0',
  `stagedSourceBytes` bigint NOT NULL DEFAULT '0',
  `stagedTargetBytes` bigint NOT NULL DEFAULT '0',
  `reservedCapacityBytes` bigint NOT NULL DEFAULT '0',
  `measuredParticipantLimit` int DEFAULT NULL,
  `measuredEncodedByteLimit` bigint DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountEncryptionTransition_activeAccountId_key` (`activeAccountId`),
  KEY `AccountEncryptionTransition_account_status_expiry_idx` (`accountId`,`status`,`expiresAt`),
  CONSTRAINT `AccountEncryptionTransition_activation_result_check` CHECK ((((`status` = _utf8mb4'activated') and (`activatedAt` is not null) and (`activatedAccountVersion` is not null) and (`activatedAccountUpdatedAt` is not null) and (`activatedAccountCursor` is not null) and (`activatedAccountVersion` >= 0) and (`activatedAccountCursor` >= 0)) or ((`status` <> _utf8mb4'activated') and (`activatedAccountVersion` is null) and (`activatedAccountUpdatedAt` is null) and (`activatedAccountCursor` is null)))),
  CONSTRAINT `AccountEncryptionTransition_active_account_check` CHECK ((((`status` in (_utf8mb4'preparing',_utf8mb4'authorized')) and (`activeAccountId` is not null)) or ((`status` in (_utf8mb4'activated',_utf8mb4'cancelled',_utf8mb4'expired')) and (`activeAccountId` is null)))),
  CONSTRAINT `AccountEncryptionTransition_capacity_check` CHECK (((`censusParticipantCount` >= 0) and (`censusSourceBytes` >= 0) and (`censusTargetBytes` >= 0) and (`stagedParticipantCount` >= 0) and (`stagedSourceBytes` >= 0) and (`stagedTargetBytes` >= 0) and (`reservedCapacityBytes` >= 0) and ((`measuredParticipantLimit` is null) or (`measuredParticipantLimit` >= 0)) and ((`measuredEncodedByteLimit` is null) or (`measuredEncodedByteLimit` >= 0)))),
  CONSTRAINT `AccountEncryptionTransition_currentness_check` CHECK (((`sourceAccountVersion` >= 0) and (`sourceSettingsVersion` >= 0))),
  CONSTRAINT `AccountEncryptionTransition_mode_check` CHECK (((`fromEncryptionMode` in (_utf8mb4'plain',_utf8mb4'e2ee')) and (`toEncryptionMode` in (_utf8mb4'plain',_utf8mb4'e2ee')))),
  CONSTRAINT `AccountEncryptionTransition_status_check` CHECK ((`status` in (_utf8mb4'preparing',_utf8mb4'authorized',_utf8mb4'activated',_utf8mb4'cancelled',_utf8mb4'expired')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountEncryptionTransitionAutomationStage` (
  `id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `transitionId` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `participantKind` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `participantId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `automationId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `sourceRevision` int NOT NULL,
  `sourceContent` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `targetContent` longtext COLLATE utf8mb4_unicode_ci,
  `sourceEncodedBytes` bigint NOT NULL,
  `targetEncodedBytes` bigint DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountEncryptionTransitionAutomationStage_identity_key` (`transitionId`,`participantKind`,`participantId`),
  KEY `AccountEncryptionTransitionAutomationStage_transition_page_idx` (`transitionId`,`participantKind`,`participantId`),
  CONSTRAINT `AETAS_bytes_ck` CHECK (((`sourceEncodedBytes` >= 0) and (((`targetContent` is null) and (`targetEncodedBytes` is null)) or ((`targetContent` is not null) and (`targetEncodedBytes` >= 0))))),
  CONSTRAINT `AETAS_currentness_ck` CHECK ((`sourceRevision` >= 0)),
  CONSTRAINT `AETAS_kind_ck` CHECK ((`participantKind` in (_utf8mb4'definition',_utf8mb4'run')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountEncryptionTransitionAutomationStageState` (
  `transitionId` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceParticipantCount` int NOT NULL,
  `sourceRunCount` int NOT NULL,
  `sourceEncodedBytes` bigint NOT NULL,
  `stagedParticipantCount` int NOT NULL,
  `stagedRunCount` int NOT NULL,
  `stagedSourceBytes` bigint NOT NULL,
  `stagedTargetBytes` bigint NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`transitionId`),
  CONSTRAINT `AETASS_counts_ck` CHECK (((`sourceParticipantCount` >= 0) and (`sourceRunCount` >= 0) and (`sourceRunCount` <= `sourceParticipantCount`) and (`sourceEncodedBytes` >= 0) and (`stagedParticipantCount` >= 0) and (`stagedRunCount` >= 0) and (`stagedRunCount` <= `stagedParticipantCount`) and (`stagedSourceBytes` >= 0) and (`stagedTargetBytes` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountEncryptionTransitionCollectionStage` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `transitionId` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rowId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `sourceRevision` int NOT NULL,
  `sourceEnvelope` json NOT NULL,
  `targetEnvelope` json DEFAULT NULL,
  `schemaVersion` int NOT NULL,
  `contractDigest` varchar(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceEncodedBytes` bigint NOT NULL,
  `targetEncodedBytes` bigint DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountEncryptionTransitionCollectionStage_identity_key` (`transitionId`,`pluginId`,`collectionId`,`rowId`),
  KEY `AccountEncryptionTransitionCollectionStage_transition_page_idx` (`transitionId`,`pluginId`,`collectionId`,`rowId`),
  CONSTRAINT `AccountEncryptionTransitionCollectionStage_byte_check` CHECK (((`sourceEncodedBytes` >= 0) and (((`targetEnvelope` is null) and (`targetEncodedBytes` is null)) or ((`targetEnvelope` is not null) and (`targetEncodedBytes` >= 0))))),
  CONSTRAINT `AccountEncryptionTransitionCollectionStage_contract_digest_check` CHECK (regexp_like(`contractDigest`,_utf8mb4'^[A-Za-z0-9_-]{43}$')),
  CONSTRAINT `AccountEncryptionTransitionCollectionStage_currentness_check` CHECK (((`sourceRevision` >= 1) and (`schemaVersion` >= 1)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionCandidatePreparationStage` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rowId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `candidateIdentity` varchar(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceRowDbId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceContractId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceSchemaVersion` int NOT NULL,
  `sourceContractDigest` varchar(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sourceRevision` int NOT NULL,
  `targetContractId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetSchemaVersion` int NOT NULL,
  `targetContractDigest` varchar(43) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `candidateReleaseVersion` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `candidateArtifactDigest` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `targetContentEnvelope` json NOT NULL,
  `targetProjection` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginCollectionCandidatePreparationStage_identity_key` (`accountId`,`candidateIdentity`,`sourceRowDbId`,`targetContractId`),
  KEY `PluginCollectionCandidatePreparationStage_candidate_idx` (`accountId`,`pluginId`),
  KEY `PluginCollectionCandidatePreparationStage_source_idx` (`accountId`,`sourceRowDbId`),
  KEY `PCCPS_source_row_fk` (`sourceRowDbId`),
  KEY `PCCPS_source_contract_fk` (`sourceContractId`),
  KEY `PCCPS_target_contract_fk` (`targetContractId`),
  CONSTRAINT `PCCPS_candidate_identity_ck` CHECK (regexp_like(`candidateIdentity`,_utf8mb4'^[A-Za-z0-9_-]{43}$')),
  CONSTRAINT `PCCPS_currentness_ck` CHECK (((`sourceSchemaVersion` >= 1) and (`targetSchemaVersion` >= 1) and (`sourceRevision` >= 0))),
  CONSTRAINT `PCCPS_source_digest_ck` CHECK (regexp_like(`sourceContractDigest`,_utf8mb4'^[A-Za-z0-9_-]{43}$')),
  CONSTRAINT `PCCPS_target_digest_ck` CHECK (regexp_like(`targetContractDigest`,_utf8mb4'^[A-Za-z0-9_-]{43}$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginWebhookCredential` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `routeId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `credentialVersionId` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `verifierKind` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `encryptedSecret` blob NOT NULL,
  `state` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `acceptUntil` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginWebhookCredential_credentialVersionId_key` (`credentialVersionId`),
  KEY `PluginWebhookCredential_routeId_fkey` (`routeId`),
  CONSTRAINT `PluginWebhookCredential_state_check` CHECK ((`state` in (_utf8mb4'current',_utf8mb4'previous')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginWebhookDelivery` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `endpointId` varchar(28) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `routeId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `deliveryIdentityDigest` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `verifierKind` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetMachineInstallationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetMaterializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetPluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `targetPluginVersion` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `endpointRevision` int NOT NULL,
  `endpointWebhookContributionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `endpointHandlerActionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `endpointSourceInstanceId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `payloadKind` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `payload` json DEFAULT NULL,
  `payloadBytes` bigint NOT NULL DEFAULT '0',
  `wireVersion` int NOT NULL,
  `payloadVersion` int NOT NULL,
  `state` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `attemptCount` int NOT NULL DEFAULT '0',
  `replayCount` int NOT NULL DEFAULT '0',
  `nextAttemptAt` datetime(3) NOT NULL,
  `offlineSinceAt` datetime(3) DEFAULT NULL,
  `leaseId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `claimedByMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `claimedByMachineInstallationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `firstClaimAt` datetime(3) DEFAULT NULL,
  `executionStartedAt` datetime(3) DEFAULT NULL,
  `leaseExpiresAt` datetime(3) DEFAULT NULL,
  `revision` int NOT NULL DEFAULT '0',
  `lastErrorCode` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `automationAdmissionUnresolved` json DEFAULT NULL,
  `terminalDisposition` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `succeededAt` datetime(3) DEFAULT NULL,
  `deadLetteredAt` datetime(3) DEFAULT NULL,
  `discardedAt` datetime(3) DEFAULT NULL,
  `discardedByUserId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `discardReasonCode` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `payloadPurgeAt` datetime(3) DEFAULT NULL,
  `metadataDeleteAt` datetime(3) NOT NULL,
  `receivedAt` datetime(3) NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginWebhookDelivery_deliveryIdentityDigest_key` (`deliveryIdentityDigest`),
  KEY `plugin_webhook_delivery_target_claim_idx` (`targetMachineId`(64),`targetMachineInstallationId`(64),`targetMaterializationId`(64),`state`,`nextAttemptAt`),
  KEY `PluginWebhookDelivery_state_leaseExpiresAt_idx` (`state`,`leaseExpiresAt`),
  KEY `PluginWebhookDelivery_endpointId_state_idx` (`endpointId`,`state`),
  KEY `PluginWebhookDelivery_accountId_state_idx` (`accountId`,`state`),
  KEY `PluginWebhookDelivery_accountId_state_payloadBytes_idx` (`accountId`,`state`,`payloadBytes`),
  KEY `PluginWebhookDelivery_endpointId_state_payloadBytes_idx` (`endpointId`,`state`,`payloadBytes`),
  KEY `PluginWebhookDelivery_payloadPurgeAt_idx` (`payloadPurgeAt`),
  KEY `PluginWebhookDelivery_metadataDeleteAt_idx` (`metadataDeleteAt`),
  KEY `PluginWebhookDelivery_routeId_fkey` (`routeId`),
  CONSTRAINT `PluginWebhookDelivery_attempt_count_check` CHECK ((`attemptCount` between 0 and 12)),
  CONSTRAINT `PluginWebhookDelivery_payload_bytes_check` CHECK ((`payloadBytes` >= 0)),
  CONSTRAINT `PluginWebhookDelivery_payload_kind_check` CHECK ((`payloadKind` in (_utf8mb4'plain',_utf8mb4'encrypted'))),
  CONSTRAINT `PluginWebhookDelivery_payload_state_check` CHECK ((((`state` in (_utf8mb4'queued',_utf8mb4'claimed')) and (`payload` is not null) and (`payloadBytes` > 0)) or ((`state` in (_utf8mb4'succeeded',_utf8mb4'discarded')) and (`payload` is null) and (`payloadBytes` = 0)) or ((`state` = _utf8mb4'dead_letter') and (((`payload` is not null) and (`payloadBytes` > 0)) or ((`payload` is null) and (`payloadBytes` = 0)))))),
  CONSTRAINT `PluginWebhookDelivery_replay_count_check` CHECK ((`replayCount` between 0 and 10)),
  CONSTRAINT `PluginWebhookDelivery_revision_check` CHECK ((`revision` >= 0)),
  CONSTRAINT `PluginWebhookDelivery_state_check` CHECK ((`state` in (_utf8mb4'queued',_utf8mb4'claimed',_utf8mb4'succeeded',_utf8mb4'dead_letter',_utf8mb4'discarded'))),
  CONSTRAINT `PluginWebhookDelivery_verifier_kind_check` CHECK ((`verifierKind` = _utf8mb4'github_hmac_sha256_v1'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginWebhookEndpoint` (
  `id` varchar(28) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `webhookContributionId` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `handlerActionId` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `sourceInstanceId` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `ensureIdempotencyKey` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `ensureRequestFingerprint` char(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `setupKind` varchar(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `routeId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `routingKind` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `providerInstallationId` varchar(20) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `revision` int NOT NULL DEFAULT '1',
  `revokedAt` datetime(3) DEFAULT NULL,
  `releasedAt` datetime(3) DEFAULT NULL,
  `tombstoneExpiresAt` datetime(3) DEFAULT NULL,
  `targetMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetMachineInstallationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetMaterializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `targetPluginVersion` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `previousTargetMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `previousTargetMachineInstallationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `previousTargetMaterializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `previousTargetPluginVersion` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginWebhookEndpoint_accountId_ensureIdempotencyKey_key` (`accountId`,`ensureIdempotencyKey`),
  UNIQUE KEY `plugin_webhook_endpoint_account_contribution_source_key` (`accountId`,`pluginId`,`webhookContributionId`,`sourceInstanceId`),
  UNIQUE KEY `PluginWebhookEndpoint_routeId_providerInstallationId_key` (`routeId`,`providerInstallationId`),
  KEY `PluginWebhookEndpoint_tombstoneExpiresAt_idx` (`tombstoneExpiresAt`),
  CONSTRAINT `PluginWebhookEndpoint_detached_tombstone_check` CHECK (((`accountId` is not null) or ((`routingKind` = _utf8mb4'providerInstallation') and (`providerInstallationId` is not null) and (`pluginId` is null) and (`webhookContributionId` is null) and (`handlerActionId` is null) and (`sourceInstanceId` is null) and (`ensureIdempotencyKey` is null) and (`ensureRequestFingerprint` is null) and (`setupKind` is null) and (`enabled` = 0) and (`revokedAt` is null) and (`targetMachineId` is null) and (`targetMachineInstallationId` is null) and (`targetMaterializationId` is null) and (`targetPluginVersion` is null) and (`previousTargetMachineId` is null) and (`previousTargetMachineInstallationId` is null) and (`previousTargetMaterializationId` is null) and (`previousTargetPluginVersion` is null) and (`releasedAt` is not null) and (`tombstoneExpiresAt` is not null)))),
  CONSTRAINT `PluginWebhookEndpoint_provider_installation_check` CHECK ((((`routingKind` = _utf8mb4'accountEndpoint') and (`providerInstallationId` is null)) or ((`routingKind` = _utf8mb4'providerInstallation') and (`providerInstallationId` is not null)))),
  CONSTRAINT `PluginWebhookEndpoint_revision_check` CHECK ((`revision` >= 1)),
  CONSTRAINT `PluginWebhookEndpoint_routing_kind_check` CHECK ((`routingKind` in (_utf8mb4'accountEndpoint',_utf8mb4'providerInstallation')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginWebhookEndpointOperation` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `endpointId` varchar(28) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `operationKind` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `idempotencyKey` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `expectedRevision` int NOT NULL,
  `requestTargetMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `requestTargetMaterializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `requestTargetPluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `resultKind` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `resultRevision` int NOT NULL,
  `resultPreviousTargetMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `resultPreviousTargetMaterializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `resultPreviousTargetPluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `resultTargetMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `resultTargetMaterializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `resultTargetPluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginWebhookEndpointOperation_endpointId_idempotencyKey_key` (`endpointId`,`idempotencyKey`),
  KEY `PluginWebhookEndpointOperation_accountId_idx` (`accountId`),
  CONSTRAINT `PluginWebhookEndpointOperation_operation_kind_check` CHECK ((`operationKind` in (_utf8mb4'revoke',_utf8mb4'retarget'))),
  CONSTRAINT `PluginWebhookEndpointOperation_result_correspondence_check` CHECK ((((`operationKind` = _utf8mb4'revoke') and (`requestTargetMachineId` is null) and (`requestTargetMaterializationId` is null) and (`requestTargetPluginId` is null) and (`resultKind` in (_utf8mb4'revoked',_utf8mb4'alreadyRevoked')) and (`resultPreviousTargetMachineId` is null) and (`resultPreviousTargetMaterializationId` is null) and (`resultPreviousTargetPluginId` is null) and (`resultTargetMachineId` is null) and (`resultTargetMaterializationId` is null) and (`resultTargetPluginId` is null)) or ((`operationKind` = _utf8mb4'retarget') and (`requestTargetMachineId` is not null) and (`requestTargetMaterializationId` is not null) and (`requestTargetPluginId` is not null) and (`resultKind` in (_utf8mb4'retargeted',_utf8mb4'alreadyRetargeted')) and (`resultPreviousTargetMachineId` is not null) and (`resultPreviousTargetMaterializationId` is not null) and (`resultPreviousTargetPluginId` is not null) and (`resultTargetMachineId` is not null) and (`resultTargetMaterializationId` is not null) and (`resultTargetPluginId` is not null)))),
  CONSTRAINT `PluginWebhookEndpointOperation_result_kind_check` CHECK ((`resultKind` in (_utf8mb4'revoked',_utf8mb4'alreadyRevoked',_utf8mb4'retargeted',_utf8mb4'alreadyRetargeted'))),
  CONSTRAINT `PluginWebhookEndpointOperation_revision_check` CHECK (((`expectedRevision` >= 1) and (`resultRevision` >= 1)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginWebhookRoute` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `opaqueRouteId` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `verifierKind` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `routingKind` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `operatorPluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `operatorWebhookContributionId` varchar(128) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `accountEndpointId` varchar(28) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `revokedAt` datetime(3) DEFAULT NULL,
  `policyVersion` int NOT NULL DEFAULT '1',
  `currentCredentialId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `previousCredentialId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginWebhookRoute_opaqueRouteId_key` (`opaqueRouteId`),
  UNIQUE KEY `plugin_webhook_route_operator_contribution_key` (`operatorPluginId`,`operatorWebhookContributionId`),
  UNIQUE KEY `PluginWebhookRoute_accountEndpointId_key` (`accountEndpointId`),
  UNIQUE KEY `PluginWebhookRoute_currentCredentialId_key` (`currentCredentialId`),
  UNIQUE KEY `PluginWebhookRoute_previousCredentialId_key` (`previousCredentialId`),
  CONSTRAINT `PluginWebhookRoute_distinct_credential_check` CHECK (((`currentCredentialId` is null) or (`previousCredentialId` is null) or (`currentCredentialId` <> `previousCredentialId`))),
  CONSTRAINT `PluginWebhookRoute_operator_route_check` CHECK ((((`routingKind` = _ascii'accountEndpoint') and (`operatorPluginId` is null) and (`operatorWebhookContributionId` is null)) or ((`routingKind` = _ascii'providerInstallation') and (`operatorPluginId` is not null) and (`operatorWebhookContributionId` is not null)))),
  CONSTRAINT `PluginWebhookRoute_policy_version_check` CHECK ((`policyVersion` >= 0)),
  CONSTRAINT `PluginWebhookRoute_routing_kind_check` CHECK ((`routingKind` in (_ascii'accountEndpoint',_ascii'providerInstallation'))),
  CONSTRAINT `PluginWebhookRoute_verifier_kind_check` CHECK ((`verifierKind` = _ascii'github_hmac_sha256_v1'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AccountPluginRelease` ADD `packageAssetArchive` json DEFAULT NULL, ADD `packageAssetArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `AccountPluginRelease_packageAssetArtifactId_key` (`packageAssetArtifactId`);
ALTER TABLE `SessionPendingMessage` ADD `predecessorLocalId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `replacementMutationFingerprint` varchar(43) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `AccountEncryptionTransition` ADD CONSTRAINT `AccountEncryptionTransition_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountEncryptionTransitionAutomationStage` ADD CONSTRAINT `AETAS_transition_fk` FOREIGN KEY (`transitionId`) REFERENCES `AccountEncryptionTransition` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountEncryptionTransitionAutomationStageState` ADD CONSTRAINT `AETASS_transition_fk` FOREIGN KEY (`transitionId`) REFERENCES `AccountEncryptionTransition` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountEncryptionTransitionCollectionStage` ADD CONSTRAINT `AccountEncryptionTransitionCollectionStage_transitionId_fkey` FOREIGN KEY (`transitionId`) REFERENCES `AccountEncryptionTransition` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountPluginRelease` ADD CONSTRAINT `AccountPluginRelease_packageAssetArtifactId_fkey` FOREIGN KEY (`packageAssetArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionCandidatePreparationStage` ADD CONSTRAINT `PCCPS_account_fk` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionCandidatePreparationStage` ADD CONSTRAINT `PCCPS_source_contract_fk` FOREIGN KEY (`sourceContractId`) REFERENCES `PluginCollectionContract` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionCandidatePreparationStage` ADD CONSTRAINT `PCCPS_source_row_fk` FOREIGN KEY (`sourceRowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionCandidatePreparationStage` ADD CONSTRAINT `PCCPS_target_contract_fk` FOREIGN KEY (`targetContractId`) REFERENCES `PluginCollectionContract` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookCredential` ADD CONSTRAINT `PluginWebhookCredential_routeId_fkey` FOREIGN KEY (`routeId`) REFERENCES `PluginWebhookRoute` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookDelivery` ADD CONSTRAINT `PluginWebhookDelivery_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookDelivery` ADD CONSTRAINT `PluginWebhookDelivery_endpointId_fkey` FOREIGN KEY (`endpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookDelivery` ADD CONSTRAINT `PluginWebhookDelivery_routeId_fkey` FOREIGN KEY (`routeId`) REFERENCES `PluginWebhookRoute` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookEndpoint` ADD CONSTRAINT `PluginWebhookEndpoint_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `PluginWebhookEndpoint` ADD CONSTRAINT `PluginWebhookEndpoint_routeId_fkey` FOREIGN KEY (`routeId`) REFERENCES `PluginWebhookRoute` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookEndpointOperation` ADD CONSTRAINT `PluginWebhookEndpointOperation_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookEndpointOperation` ADD CONSTRAINT `PluginWebhookEndpointOperation_endpointId_fkey` FOREIGN KEY (`endpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookRoute` ADD CONSTRAINT `PluginWebhookRoute_accountEndpointId_fkey` FOREIGN KEY (`accountEndpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookRoute` ADD CONSTRAINT `PluginWebhookRoute_currentCredentialId_fkey` FOREIGN KEY (`currentCredentialId`) REFERENCES `PluginWebhookCredential` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `PluginWebhookRoute` ADD CONSTRAINT `PluginWebhookRoute_previousCredentialId_fkey` FOREIGN KEY (`previousCredentialId`) REFERENCES `PluginWebhookCredential` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- ==== kept: 20260816231000_add_event_automations_v1/migration.sql (corrected for the upgrade)
ALTER TABLE `Automation`
    ADD COLUMN `deletedAt` DATETIME(3) NULL,
    MODIFY `targetType` ENUM('new_session', 'existing_session', 'execution_run') NOT NULL;

ALTER TABLE `AutomationRun`
    MODIFY `state` ENUM('queued', 'claimed', 'running', 'succeeded', 'failed', 'cancelled', 'expired', 'dispatch_failed', 'skipped', 'missed', 'outcome_uncertain') NOT NULL DEFAULT 'queued',
    ADD COLUMN `triggerId` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    ADD COLUMN `causeKind` ENUM('trigger', 'manual', 'conversation') NOT NULL DEFAULT 'trigger',
    ADD COLUMN `causeTriggerKind` ENUM('schedule', 'pluginEvent', 'sessionLifecycle') NULL,
    ADD COLUMN `causeTriggerRevision` INTEGER NULL,
    ADD COLUMN `causeEventPluginId` VARCHAR(191) NULL,
    ADD COLUMN `causeEventLocalId` VARCHAR(191) NULL,
    ADD COLUMN `causeOccurredAt` DATETIME(3) NULL,
    ADD COLUMN `causeScheduledFor` DATETIME(3) NULL,
    ADD COLUMN `causeSessionLifecycleEvent` ENUM('parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled', 'userActionRequired', 'sessionStarted', 'sessionArchived') NULL,
    ADD COLUMN `causeSourceSessionId` VARCHAR(191) NULL,
    ADD COLUMN `causeSourceTurnId` VARCHAR(191) NULL,
    ADD COLUMN `causeSessionLifecycleRequestId` VARCHAR(191) NULL,
    ADD COLUMN `causeSessionLifecycleRequestKind` ENUM('permission', 'user_action') NULL,
    ADD COLUMN `causeSessionLifecyclePolicyKind` ENUM('currentTurn', 'firstMatch', 'nextMatches', 'everyMatch') NULL,
    ADD COLUMN `causeSessionLifecycleConfiguredCount` INTEGER NULL,
    ADD COLUMN `occurrenceKey` CHAR(43) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN `occurrenceEvidenceEqualityTag` VARCHAR(191) NULL,
    ADD COLUMN `causeSourceSelectorId` VARCHAR(191) NULL,
    ADD COLUMN `triggerEvidenceEnvelope` LONGTEXT NULL,
    ADD COLUMN `executionInputEnvelope` LONGTEXT NULL,
    ADD COLUMN `executionDispatchState` ENUM('notStarted', 'dispatchPermitted', 'retryWaiting', 'started', 'settled', 'outcomeUnknown') NULL,
    ADD COLUMN `executionAttempt` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `executionDispatchCommittedAt` DATETIME(3) NULL,
    ADD COLUMN `executionDispatchDueAt` DATETIME(3) NULL,
    ADD COLUMN `executionNativeRunId` VARCHAR(191) NULL,
    ADD COLUMN `executionNativeCallId` VARCHAR(191) NULL,
    ADD COLUMN `executionNativeSidechainId` VARCHAR(191) NULL,
    ADD COLUMN `resultEnvelope` LONGTEXT NULL,
    ADD COLUMN `replyContextEnvelope` LONGTEXT NULL,
    ADD COLUMN `replyHandoffActionPluginId` VARCHAR(191) NULL,
    ADD COLUMN `replyHandoffActionLocalId` VARCHAR(191) NULL,
    ADD COLUMN `replyHandoffTargetMachineId` VARCHAR(191) NULL,
    ADD COLUMN `replyHandoffTargetMachineInstallationId` VARCHAR(191) NULL,
    ADD COLUMN `replyHandoffTargetMaterializationId` VARCHAR(191) NULL,
    ADD COLUMN `replyHandoffId` VARCHAR(191) NULL,
    ADD COLUMN `replyHandoffState` ENUM('none', 'awaitingResult', 'ready', 'handingOff', 'accepted', 'suppressed', 'blocked') NOT NULL DEFAULT 'none',
    ADD COLUMN `replyHandoffAttempt` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `replyHandoffDueAt` DATETIME(3) NULL,
    ADD COLUMN `revision` INTEGER NOT NULL DEFAULT 0;

CREATE TABLE `AutomationTrigger` (
    `id` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `automationId` VARCHAR(191) NOT NULL,
    `kind` ENUM('schedule', 'pluginEvent', 'sessionLifecycle') NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `deletedAt` DATETIME(3) NULL,
    `scheduleKind` ENUM('cron', 'interval') NULL,
    `scheduleExpr` TEXT NULL,
    `everyMs` INTEGER NULL,
    `timezone` VARCHAR(191) NULL,
    `nextRunAt` DATETIME(3) NULL,
    -- Qualified plugin Event identity is author-controlled and compared with
    -- SQL equality (stored-definition listing and event lookups). Exact
    -- collation keeps distinct author IDs distinct; IDs are never normalized.
    `eventPluginId` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    `eventLocalId` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    `sourceSelectorId` VARCHAR(191) NULL,
    `sourceContractVersion` INTEGER NULL,
    `observationTransport` ENUM('checkpointedPull', 'durablePush', 'socket') NULL,
    `webhookEndpointId` VARCHAR(191) NULL,
    `observationStartsAt` DATETIME(3) NULL,
    `watcherMachineId` VARCHAR(191) NULL,
    `watcherMachineInstallationId` VARCHAR(191) NULL,
    `watcherPluginId` VARCHAR(191) NULL,
    `watcherMaterializationId` VARCHAR(191) NULL,
    `definitionEnvelope` LONGTEXT NULL,
    `sessionLifecycleEventsJson` LONGTEXT NULL,
    `sessionLifecyclePolicyKind` ENUM('currentTurn', 'firstMatch', 'nextMatches', 'everyMatch') NULL,
    `sessionLifecycleMatchCount` INTEGER NULL,
    `remainingOccurrences` INTEGER NULL,
    `sourceSessionId` VARCHAR(191) NULL,
    `sourceTurnId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`id`),
    CONSTRAINT `AutomationTrigger_automationId_fkey`
        FOREIGN KEY (`automationId`) REFERENCES `Automation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `AutomationTrigger_arm_check` CHECK (
        (`deletedAt` IS NOT NULL AND `enabled` = false AND `kind` <> 'pluginEvent' AND `nextRunAt` IS NULL
            AND `scheduleKind` IS NULL AND `scheduleExpr` IS NULL AND `everyMs` IS NULL AND `timezone` IS NULL
            AND `eventPluginId` IS NULL AND `eventLocalId` IS NULL AND `sourceSelectorId` IS NULL
            AND `sourceContractVersion` IS NULL
            AND `definitionEnvelope` IS NULL AND `observationTransport` IS NULL
            AND `webhookEndpointId` IS NULL AND `observationStartsAt` IS NULL
            AND `watcherMachineId` IS NULL AND `watcherMachineInstallationId` IS NULL
            AND `watcherPluginId` IS NULL AND `watcherMaterializationId` IS NULL
            AND `sessionLifecycleEventsJson` IS NULL AND `sessionLifecyclePolicyKind` IS NULL
            AND `sessionLifecycleMatchCount` IS NULL AND `remainingOccurrences` IS NULL
            AND `sourceSessionId` IS NULL AND `sourceTurnId` IS NULL)
        OR (`deletedAt` IS NOT NULL AND `enabled` = false AND `kind` = 'pluginEvent'
            AND `scheduleKind` IS NULL AND `scheduleExpr` IS NULL AND `everyMs` IS NULL
            AND `timezone` IS NULL AND `nextRunAt` IS NULL
            AND `eventPluginId` IS NOT NULL AND `eventLocalId` IS NOT NULL
            AND `sourceSelectorId` IS NOT NULL AND `sourceContractVersion` IS NOT NULL
            AND `definitionEnvelope` IS NULL AND `observationTransport` IS NULL
            AND `webhookEndpointId` IS NULL AND `observationStartsAt` IS NULL
            AND `watcherMachineId` IS NULL AND `watcherMachineInstallationId` IS NULL
            AND `watcherPluginId` IS NULL AND `watcherMaterializationId` IS NULL
            AND `sessionLifecycleEventsJson` IS NULL AND `sessionLifecyclePolicyKind` IS NULL
            AND `sessionLifecycleMatchCount` IS NULL AND `remainingOccurrences` IS NULL
            AND `sourceSessionId` IS NULL AND `sourceTurnId` IS NULL)
        OR (`deletedAt` IS NULL AND `kind` = 'schedule' AND `scheduleKind` IS NOT NULL
            AND ((`scheduleKind` = 'cron' AND `scheduleExpr` IS NOT NULL AND `everyMs` IS NULL)
                OR (`scheduleKind` = 'interval' AND `scheduleExpr` IS NULL AND `everyMs` IS NOT NULL))
            AND `eventPluginId` IS NULL AND `eventLocalId` IS NULL AND `sourceSelectorId` IS NULL
            AND `sourceContractVersion` IS NULL AND `observationTransport` IS NULL
            AND `webhookEndpointId` IS NULL AND `observationStartsAt` IS NULL
            AND `watcherMachineId` IS NULL AND `watcherMachineInstallationId` IS NULL
            AND `watcherPluginId` IS NULL AND `watcherMaterializationId` IS NULL
            AND `definitionEnvelope` IS NULL
            AND `sessionLifecycleEventsJson` IS NULL AND `sessionLifecyclePolicyKind` IS NULL
            AND `sessionLifecycleMatchCount` IS NULL AND `remainingOccurrences` IS NULL
            AND `sourceSessionId` IS NULL AND `sourceTurnId` IS NULL)
        OR (`deletedAt` IS NULL AND `kind` = 'pluginEvent' AND `scheduleKind` IS NULL AND `scheduleExpr` IS NULL
            AND `everyMs` IS NULL AND `timezone` IS NULL AND `nextRunAt` IS NULL
            AND `eventPluginId` IS NOT NULL AND `eventLocalId` IS NOT NULL
            AND `sourceSelectorId` IS NOT NULL AND `sourceContractVersion` IS NOT NULL
            AND `observationTransport` IS NOT NULL
            AND `definitionEnvelope` IS NOT NULL
            AND `sessionLifecycleEventsJson` IS NULL AND `sessionLifecyclePolicyKind` IS NULL
            AND `sessionLifecycleMatchCount` IS NULL AND `remainingOccurrences` IS NULL
            AND `sourceSessionId` IS NULL AND `sourceTurnId` IS NULL
            AND ((`observationTransport` = 'checkpointedPull' AND `webhookEndpointId` IS NULL
                    AND `observationStartsAt` IS NULL
                    AND ((`watcherMachineId` IS NULL AND `watcherMachineInstallationId` IS NULL
                            AND `watcherPluginId` IS NULL AND `watcherMaterializationId` IS NULL)
                        OR (`watcherMachineId` IS NOT NULL AND `watcherMachineInstallationId` IS NOT NULL
                            AND `watcherPluginId` IS NOT NULL AND `watcherMaterializationId` IS NOT NULL)))
                OR (`observationTransport` = 'socket' AND `webhookEndpointId` IS NULL
                    AND `observationStartsAt` IS NULL
                    AND `watcherMachineId` IS NOT NULL AND `watcherMachineInstallationId` IS NOT NULL
                    AND `watcherPluginId` IS NOT NULL AND `watcherMaterializationId` IS NOT NULL)
                OR (`observationTransport` = 'durablePush' AND `webhookEndpointId` IS NOT NULL
                    AND `observationStartsAt` IS NOT NULL AND `watcherMachineId` IS NULL
                    AND `watcherMachineInstallationId` IS NULL AND `watcherPluginId` IS NULL
                    AND `watcherMaterializationId` IS NULL)))
        OR (`deletedAt` IS NULL AND `kind` = 'sessionLifecycle' AND `scheduleKind` IS NULL AND `scheduleExpr` IS NULL
            AND `everyMs` IS NULL AND `timezone` IS NULL AND `nextRunAt` IS NULL
            AND `eventPluginId` IS NULL AND `eventLocalId` IS NULL AND `sourceSelectorId` IS NULL
            AND `sourceContractVersion` IS NULL AND `observationTransport` IS NULL
            AND `webhookEndpointId` IS NULL AND `observationStartsAt` IS NULL
            AND `watcherMachineId` IS NULL AND `watcherMachineInstallationId` IS NULL
            AND `watcherPluginId` IS NULL AND `watcherMaterializationId` IS NULL
            AND `definitionEnvelope` IS NULL
            AND `sessionLifecycleEventsJson` IS NOT NULL AND JSON_VALID(`sessionLifecycleEventsJson`)
            AND JSON_TYPE(`sessionLifecycleEventsJson`) = 'ARRAY'
            AND JSON_LENGTH(`sessionLifecycleEventsJson`) > 0
            AND `sessionLifecyclePolicyKind` IS NOT NULL AND `sourceSessionId` IS NOT NULL
            AND ((`sessionLifecyclePolicyKind` = 'currentTurn'
                    AND `sourceTurnId` IS NOT NULL AND `sessionLifecycleMatchCount` IS NULL
                    AND `remainingOccurrences` BETWEEN 0 AND 1)
                OR (`sessionLifecyclePolicyKind` = 'firstMatch'
                    AND `sourceTurnId` IS NULL AND `sessionLifecycleMatchCount` IS NULL
                    AND `remainingOccurrences` BETWEEN 0 AND 1)
                OR (`sessionLifecyclePolicyKind` = 'nextMatches'
                    AND `sourceTurnId` IS NULL AND `sessionLifecycleMatchCount` > 0
                    AND `remainingOccurrences` BETWEEN 0 AND `sessionLifecycleMatchCount`)
                OR (`sessionLifecyclePolicyKind` = 'everyMatch'
                    AND `sourceTurnId` IS NULL AND `sessionLifecycleMatchCount` IS NULL
                    AND `remainingOccurrences` IS NULL)))
    ),
    INDEX `AutomationTrigger_automationId_enabled_updatedAt_idx`(`automationId`, `enabled`, `updatedAt`),
    INDEX `AutomationTrigger_event_lookup_idx`(`enabled`, `kind`, `eventPluginId`, `eventLocalId`),
    INDEX `AutomationTrigger_watcher_lookup_idx`(`enabled`, `watcherMachineId`, `watcherMaterializationId`),
    INDEX `AutomationTrigger_schedule_due_idx`(`kind`, `enabled`, `deletedAt`, `nextRunAt`, `id`),
    INDEX `AutomationTrigger_session_lifecycle_lookup_idx`(`sourceSessionId`, `sourceTurnId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `AutomationTrigger` (
    `id`, `automationId`, `kind`, `enabled`, `scheduleKind`, `scheduleExpr`,
    `everyMs`, `timezone`, `nextRunAt`, `createdAt`, `updatedAt`
)
SELECT `id`, `id`, 'schedule', true, `scheduleKind`, `scheduleExpr`,
    `everyMs`, `timezone`, `nextRunAt`, `createdAt`, `updatedAt`
FROM `Automation`
WHERE `scheduleKind` IN ('cron', 'interval');

UPDATE `AutomationRun` AS run SET
    run.`triggerId` = CASE WHEN run.`idempotencyKey` IS NULL AND run.`dueAt` <> run.`scheduledAt` THEN run.`automationId` ELSE NULL END,
    run.`causeKind` = CASE WHEN run.`idempotencyKey` IS NOT NULL OR run.`dueAt` = run.`scheduledAt` THEN 'manual' ELSE 'trigger' END,
    run.`causeTriggerKind` = CASE WHEN run.`idempotencyKey` IS NULL AND run.`dueAt` <> run.`scheduledAt` THEN 'schedule' ELSE NULL END,
    run.`causeTriggerRevision` = CASE WHEN run.`idempotencyKey` IS NULL AND run.`dueAt` <> run.`scheduledAt` THEN 0 ELSE NULL END,
    run.`causeOccurredAt` = CASE WHEN run.`idempotencyKey` IS NULL AND run.`dueAt` <> run.`scheduledAt` THEN run.`dueAt` ELSE run.`createdAt` END,
    run.`causeScheduledFor` = CASE WHEN run.`idempotencyKey` IS NULL AND run.`dueAt` <> run.`scheduledAt` THEN run.`dueAt` ELSE NULL END,
    run.`occurrenceKey` = CASE WHEN run.`idempotencyKey` IS NULL AND run.`dueAt` <> run.`scheduledAt`
        THEN LEFT(CONCAT(run.`id`, '_', run.`automationId`, '___________________________________________'), 43)
        ELSE NULL END,
    run.`resultEnvelope` = CASE WHEN run.`summaryCiphertext` IS NOT NULL
        THEN JSON_OBJECT('t', 'legacySummaryCiphertext', 'c', run.`summaryCiphertext`)
        ELSE NULL END;

ALTER TABLE `Automation`
    DROP INDEX `Automation_accountId_nextRunAt_idx`,
    DROP COLUMN `scheduleKind`,
    DROP COLUMN `scheduleExpr`,
    DROP COLUMN `everyMs`,
    DROP COLUMN `timezone`,
    DROP COLUMN `nextRunAt`;

ALTER TABLE `AutomationRun`
    DROP FOREIGN KEY `AutomationRun_automationId_fkey`;
ALTER TABLE `AutomationRun`
    ADD CONSTRAINT `AutomationRun_automationId_fkey`
        FOREIGN KEY (`automationId`) REFERENCES `Automation`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `AutomationRun`
    ADD CONSTRAINT `AutomationRun_cause_arm_check` CHECK (
        (`causeKind` = 'trigger' AND `idempotencyKey` IS NULL AND `causeTriggerKind` IS NOT NULL
            AND `triggerId` IS NOT NULL AND `causeTriggerRevision` IS NOT NULL
            AND `causeOccurredAt` IS NOT NULL AND `occurrenceKey` IS NOT NULL AND (
                (`causeTriggerKind` = 'schedule' AND `causeEventPluginId` IS NULL AND `causeEventLocalId` IS NULL
                    AND `causeScheduledFor` IS NOT NULL
                    AND `causeSessionLifecycleEvent` IS NULL AND `causeSourceSessionId` IS NULL AND `causeSourceTurnId` IS NULL
                    AND `causeSessionLifecycleRequestId` IS NULL AND `causeSessionLifecycleRequestKind` IS NULL
                    AND `causeSessionLifecyclePolicyKind` IS NULL AND `causeSessionLifecycleConfiguredCount` IS NULL
                    AND `causeSourceSelectorId` IS NULL AND `triggerEvidenceEnvelope` IS NULL AND `occurrenceEvidenceEqualityTag` IS NULL)
                OR (`causeTriggerKind` = 'pluginEvent' AND `causeEventPluginId` IS NOT NULL AND `causeEventLocalId` IS NOT NULL
                    AND `causeScheduledFor` IS NULL
                    AND `causeSessionLifecycleEvent` IS NULL AND `causeSourceSessionId` IS NULL AND `causeSourceTurnId` IS NULL
                    AND `causeSessionLifecycleRequestId` IS NULL AND `causeSessionLifecycleRequestKind` IS NULL
                    AND `causeSessionLifecyclePolicyKind` IS NULL AND `causeSessionLifecycleConfiguredCount` IS NULL
                    AND `causeSourceSelectorId` IS NOT NULL AND `triggerEvidenceEnvelope` IS NOT NULL
                    AND ((COALESCE(JSON_UNQUOTE(JSON_EXTRACT(
                                CASE WHEN JSON_VALID(`triggerEvidenceEnvelope`) THEN `triggerEvidenceEnvelope` ELSE NULL END,
                                '$.t'
                            )) = 'plain', FALSE) AND `occurrenceEvidenceEqualityTag` IS NULL)
                        OR (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(
                                CASE WHEN JSON_VALID(`triggerEvidenceEnvelope`) THEN `triggerEvidenceEnvelope` ELSE NULL END,
                                '$.t'
                            )) = 'encrypted', FALSE)
                            AND `occurrenceEvidenceEqualityTag` IS NOT NULL
                            AND CHAR_LENGTH(`occurrenceEvidenceEqualityTag`) = 43
                            AND `occurrenceEvidenceEqualityTag` REGEXP '^[A-Za-z0-9_-]{43}$')))
                OR (`causeTriggerKind` = 'sessionLifecycle' AND `causeEventPluginId` IS NULL AND `causeEventLocalId` IS NULL
                    AND `causeScheduledFor` IS NULL
                    AND `causeSessionLifecycleEvent` IS NOT NULL AND `causeSourceSessionId` IS NOT NULL
                    AND ((`causeSessionLifecycleEvent` IN ('sessionStarted', 'sessionArchived') AND `causeSourceTurnId` IS NULL)
                        OR (`causeSessionLifecycleEvent` NOT IN ('sessionStarted', 'sessionArchived') AND `causeSourceTurnId` IS NOT NULL))
                    AND `causeSourceSelectorId` IS NULL
                    AND `causeSessionLifecyclePolicyKind` IS NOT NULL
                    AND ((`causeSessionLifecycleEvent` = 'userActionRequired'
                            AND `causeSessionLifecycleRequestId` IS NOT NULL
                            AND `causeSessionLifecycleRequestKind` IS NOT NULL)
                        OR (`causeSessionLifecycleEvent` <> 'userActionRequired'
                            AND `causeSessionLifecycleRequestId` IS NULL
                            AND `causeSessionLifecycleRequestKind` IS NULL))
                    AND ((`causeSessionLifecyclePolicyKind` = 'nextMatches'
                            AND `causeSessionLifecycleConfiguredCount` > 0)
                        OR (`causeSessionLifecyclePolicyKind` <> 'nextMatches'
                            AND `causeSessionLifecycleConfiguredCount` IS NULL))
                    AND `triggerEvidenceEnvelope` IS NULL AND `occurrenceEvidenceEqualityTag` IS NULL)
            ))
        OR (`causeKind` = 'manual' AND `triggerId` IS NULL AND `causeTriggerKind` IS NULL
            AND `causeTriggerRevision` IS NULL AND `causeEventPluginId` IS NULL AND `causeEventLocalId` IS NULL
            AND `causeOccurredAt` IS NOT NULL AND `causeScheduledFor` IS NULL AND `causeSessionLifecycleEvent` IS NULL
            AND `causeSourceSessionId` IS NULL AND `causeSourceTurnId` IS NULL
            AND `causeSessionLifecycleRequestId` IS NULL AND `causeSessionLifecycleRequestKind` IS NULL
            AND `causeSessionLifecyclePolicyKind` IS NULL AND `causeSessionLifecycleConfiguredCount` IS NULL
            AND (`occurrenceKey` IS NULL OR `idempotencyKey` IS NULL)
            AND `causeSourceSelectorId` IS NULL
            AND `triggerEvidenceEnvelope` IS NULL AND `occurrenceEvidenceEqualityTag` IS NULL)
        OR (`causeKind` = 'conversation' AND `idempotencyKey` IS NULL
            AND `triggerId` IS NULL AND `causeTriggerKind` IS NULL
            AND `causeTriggerRevision` IS NULL AND `causeEventPluginId` IS NULL AND `causeEventLocalId` IS NULL
            AND `causeOccurredAt` IS NOT NULL AND `causeScheduledFor` IS NULL AND `causeSessionLifecycleEvent` IS NULL
            AND `causeSourceSessionId` IS NULL AND `causeSourceTurnId` IS NULL
            AND `causeSessionLifecycleRequestId` IS NULL AND `causeSessionLifecycleRequestKind` IS NULL
            AND `causeSessionLifecyclePolicyKind` IS NULL AND `causeSessionLifecycleConfiguredCount` IS NULL
            AND `occurrenceKey` IS NOT NULL AND `causeSourceSelectorId` IS NULL
            AND `triggerEvidenceEnvelope` IS NOT NULL
            AND ((COALESCE(JSON_UNQUOTE(JSON_EXTRACT(
                        CASE WHEN JSON_VALID(`triggerEvidenceEnvelope`) THEN `triggerEvidenceEnvelope` ELSE NULL END,
                        '$.t'
                    )) = 'plain', FALSE) AND `occurrenceEvidenceEqualityTag` IS NULL)
                OR (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(
                        CASE WHEN JSON_VALID(`triggerEvidenceEnvelope`) THEN `triggerEvidenceEnvelope` ELSE NULL END,
                        '$.t'
                    )) = 'encrypted', FALSE)
                    AND `occurrenceEvidenceEqualityTag` IS NOT NULL
                    AND CHAR_LENGTH(`occurrenceEvidenceEqualityTag`) = 43
                    AND `occurrenceEvidenceEqualityTag` REGEXP '^[A-Za-z0-9_-]{43}$')))
    );

-- MySQL cannot CHECK producedSessionId because its FK has referential actions.
-- Enforce the complete input invariant at both provider write boundaries.
CREATE TRIGGER `AutomationRun_execution_input_insert`
BEFORE INSERT ON `AutomationRun`
FOR EACH ROW
BEGIN
IF NOT (
    NEW.`state` NOT IN ('queued', 'claimed', 'running')
    OR NEW.`executionInputEnvelope` IS NOT NULL
    OR (NEW.`state` IN ('queued', 'claimed') AND NEW.`startedAt` IS NULL
        AND NEW.`finishedAt` IS NULL AND NEW.`producedSessionId` IS NULL
        AND NEW.`summaryCiphertext` IS NULL AND NEW.`resultEnvelope` IS NULL
        AND NEW.`executionAttempt` = 0 AND NEW.`executionDispatchCommittedAt` IS NULL
        AND (NEW.`executionDispatchState` IS NULL OR NEW.`executionDispatchState` = 'notStarted')
        AND NEW.`executionNativeRunId` IS NULL AND NEW.`executionNativeCallId` IS NULL
        AND NEW.`executionNativeSidechainId` IS NULL)
) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AutomationRun execution input is required';
END IF;
END;

CREATE TRIGGER `AutomationRun_execution_input_update`
BEFORE UPDATE ON `AutomationRun`
FOR EACH ROW
BEGIN
IF NOT (
    NEW.`state` NOT IN ('queued', 'claimed', 'running')
    OR NEW.`executionInputEnvelope` IS NOT NULL
    OR (NEW.`state` IN ('queued', 'claimed') AND NEW.`startedAt` IS NULL
        AND NEW.`finishedAt` IS NULL AND NEW.`producedSessionId` IS NULL
        AND NEW.`summaryCiphertext` IS NULL AND NEW.`resultEnvelope` IS NULL
        AND NEW.`executionAttempt` = 0 AND NEW.`executionDispatchCommittedAt` IS NULL
        AND (NEW.`executionDispatchState` IS NULL OR NEW.`executionDispatchState` = 'notStarted')
        AND NEW.`executionNativeRunId` IS NULL AND NEW.`executionNativeCallId` IS NULL
        AND NEW.`executionNativeSidechainId` IS NULL)
) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AutomationRun execution input is required';
END IF;
END;

ALTER TABLE `AutomationRun`
    ADD CONSTRAINT `AutomationRun_reply_handoff_arm_check` CHECK (
        (`causeKind` = 'conversation' AND `replyContextEnvelope` IS NOT NULL
            AND `replyHandoffActionPluginId` IS NOT NULL AND `replyHandoffActionLocalId` IS NOT NULL
            AND `replyHandoffTargetMachineId` IS NOT NULL AND `replyHandoffTargetMachineInstallationId` IS NOT NULL
            AND `replyHandoffTargetMaterializationId` IS NOT NULL AND `replyHandoffId` IS NOT NULL
            AND `replyHandoffState` <> 'none')
        OR (`causeKind` IN ('trigger', 'manual', 'conversation')
            AND `replyContextEnvelope` IS NULL
            AND `replyHandoffActionPluginId` IS NULL AND `replyHandoffActionLocalId` IS NULL
            AND `replyHandoffTargetMachineId` IS NULL AND `replyHandoffTargetMachineInstallationId` IS NULL
            AND `replyHandoffTargetMaterializationId` IS NULL AND `replyHandoffId` IS NULL
            AND `replyHandoffState` = 'none' AND `replyHandoffAttempt` = 0
            AND `replyHandoffDueAt` IS NULL)
    );

CREATE TABLE `AutomationEventCatalogState` (
    `accountId` VARCHAR(191) NOT NULL,
    `eventSourceDefinitionsRevision` BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (`accountId`),
    CONSTRAINT `AutomationEventCatalogState_accountId_fkey`
        FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AutomationEventSourceStatus` (
    `triggerId` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `eventPluginId` VARCHAR(191) NOT NULL,
    `eventLocalId` VARCHAR(191) NOT NULL,
    `sourceSelectorId` VARCHAR(191) NOT NULL,
    `triggerRevision` INTEGER NOT NULL,
    `reporterMachineId` VARCHAR(191) NOT NULL,
    `reporterMachineInstallationId` VARCHAR(191) NOT NULL,
    `reporterMaterializationId` VARCHAR(191) NOT NULL,
    `reporterSourceCustody` JSON NOT NULL,
    `state` ENUM('uninitialized', 'baselined', 'observing', 'backingOff', 'attention') NOT NULL,
    `code` VARCHAR(191) NULL,
    `lastObservedAt` DATETIME(3) NULL,
    `lastDispositionAt` DATETIME(3) NULL,
    `nextRetryAt` DATETIME(3) NULL,
    `observedCount` INTEGER NOT NULL DEFAULT 0,
    `admittedCount` INTEGER NOT NULL DEFAULT 0,
    `skippedCount` INTEGER NOT NULL DEFAULT 0,
    `revision` INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (`triggerId`),
    INDEX `AutomationEventSourceStatus_state_nextRetryAt_idx`(`state`, `nextRetryAt`),
    CONSTRAINT `AutomationEventSourceStatus_triggerId_fkey`
        FOREIGN KEY (`triggerId`) REFERENCES `AutomationTrigger`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AutomationEventSourceCatalogStatus` (
    `accountId` VARCHAR(191) NOT NULL,
    -- Primary-key member: a case-insensitive collation would fold two distinct
    -- author plugin IDs into one catalog-status row per scope.
    `eventPluginId` VARCHAR(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `reporterMachineId` VARCHAR(191) NOT NULL,
    `reporterMachineInstallationId` VARCHAR(191) NOT NULL,
    `reporterMaterializationId` VARCHAR(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `reporterSourceCustody` JSON NOT NULL,
    `scopeKey` VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `observedRevision` BIGINT NOT NULL,
    `adoptedRevision` BIGINT NULL,
    `state` ENUM('current', 'reconciling', 'reconciliationLate') NOT NULL,
    `scanStartedAt` DATETIME(3) NULL,
    `nextRetryAt` DATETIME(3) NULL,
    `reportedAt` DATETIME(3) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (`accountId`, `eventPluginId`, `reporterMaterializationId`, `scopeKey`),
    INDEX `AutomationEventSourceCatalogStatus_state_reportedAt_idx`(`state`, `reportedAt`),
    CONSTRAINT `AutomationEventSourceCatalogStatus_accountId_fkey`
        FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AutomationRunAssignment` (
    `runId` VARCHAR(191) NOT NULL,
    `machineId` VARCHAR(191) NOT NULL,
    `priority` INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (`runId`, `machineId`),
    INDEX `AutomationRunAssignment_machineId_priority_idx`(`machineId`, `priority`),
    CONSTRAINT `AutomationRunAssignment_runId_fkey`
        FOREIGN KEY (`runId`) REFERENCES `AutomationRun`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AutomationWorkerClaimReceipt` (
    `id` VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `machineId` VARCHAR(191) NOT NULL,
    `machineInstallationId` VARCHAR(191) NOT NULL,
    -- The strict V3 claim result owns the whole committed outcome, including
    -- the nullable claimed Run id/attempt and the currentness projection.
    -- Shadow columns for those facts would be a second outcome owner.
    `claimResultJson` LONGTEXT NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`),
    INDEX `AutomationWorkerClaimReceipt_accountId_machineId_idx`(`accountId`, `machineId`),
    INDEX `AutomationWorkerClaimReceipt_expiresAt_idx`(`expiresAt`),
    CONSTRAINT `AutomationWorkerClaimReceipt_accountId_fkey`
        FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `AutomationRunAssignment` (`runId`, `machineId`, `priority`)
SELECT run.`id`, assignment.`machineId`, assignment.`priority`
FROM `AutomationRun` AS run
INNER JOIN `AutomationAssignment` AS assignment ON assignment.`automationId` = run.`automationId`
WHERE assignment.`enabled` = true;

-- The one ordinary nullable composite unique that owns Run rejoin for every
-- cause. Trigger identity is already inside the derived occurrence key, so a
-- trigger- or cause-scoped unique would be a second dedupe owner.
ALTER TABLE `AutomationRun`
    ADD UNIQUE INDEX `AutomationRun_automationId_occurrenceKey_key`(`automationId`, `occurrenceKey`),
    ADD INDEX `AutomationRun_accountId_causeKind_state_idx`(`accountId`, `causeKind`, `state`),
    ADD INDEX `AutomationRun_state_dueAt_idx`(`state`, `dueAt`),
    ADD INDEX `AutomationRun_replyHandoffState_replyHandoffDueAt_idx`(`replyHandoffState`, `replyHandoffDueAt`),
    ADD INDEX `AutomationRun_triggerId_state_idx`(`triggerId`, `state`);
-- ==== schema: MySQL catalog (20260822120000_add_plugin_collection_account_live_scan_index .. 20260905220000_add_session_discussions)
ALTER TABLE `AccountIdentity` DROP FOREIGN KEY `AccountIdentity_accountId_fkey`;
CREATE TABLE `AccountApiToken` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `displayPrefix` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `secretDigest` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptionAccess` json DEFAULT NULL,
  `authenticationEvidence` json DEFAULT NULL,
  `label` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lastUsedAt` datetime(3) DEFAULT NULL,
  `expiresAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `AccountApiToken_accountId_createdAt_idx` (`accountId`,`createdAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountDirectoryLink` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `issuerServerIdentityId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `issuerSubjectId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `issuerSigningKeyId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `issuerSigningPublicKey` longblob NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`issuerServerIdentityId`,`issuerSubjectId`),
  UNIQUE KEY `AccountDirectoryLink_accountId_issuerServerIdentityId_key` (`accountId`,`issuerServerIdentityId`),
  KEY `AccountDirectoryLink_accountId_idx` (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountEmail` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `address` varchar(320) COLLATE utf8mb4_unicode_ci NOT NULL,
  `normalizedEmail` varchar(320) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (`accountId`,`normalizedEmail`),
  KEY `AccountEmail_normalizedEmail_idx` (`normalizedEmail`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountHomeDirectoryEntry` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `homeServerIdentityId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `canonicalServerUrl` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL,
  `label` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `connectionDescriptor` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`accountId`,`homeServerIdentityId`),
  KEY `AccountHomeDirectoryEntry_accountId_updatedAt_idx` (`accountId`,`updatedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AccountPasswordCredential` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `credential` json NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  PRIMARY KEY (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `KeyChallengeV2` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `nonce` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `issuedAt` datetime(3) NOT NULL,
  `expiresAt` datetime(3) NOT NULL,
  `audienceOrigin` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `audienceServerIdentityId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `expectedAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `operationKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `operationDigest` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `verifiedNativeMethodId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `consumedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `KeyChallengeV2_expiresAt_idx` (`expiresAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionAbsenceEpoch` (
  `id` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `epoch` int NOT NULL DEFAULT '0',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PluginCollectionAbsenceEpoch_account_collection_key` (`accountId`,`pluginId`,`collectionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionDiscussion` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `creationLocalId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `creationEqualityEvidenceV1` json NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `titleContent` json NOT NULL,
  `messageSeq` int NOT NULL DEFAULT '0',
  `lastMessageAt` datetime(3) NOT NULL,
  `archivedAt` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `SessionDiscussion_id_sessionId_key` (`id`,`sessionId`),
  UNIQUE KEY `SessionDiscussion_sessionId_creationLocalId_key` (`sessionId`,`creationLocalId`),
  KEY `SessionDiscussion_sessionId_archivedAt_lastMessageAt_id_idx` (`sessionId`,`archivedAt`,`lastMessageAt`,`id`),
  KEY `SessionDiscussion_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionDiscussionMessage` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `discussionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `localId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `requestEqualityEvidenceV1` json NOT NULL,
  `seq` int NOT NULL,
  `authorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `producerV1` json DEFAULT NULL,
  `content` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `SessionDiscussionMessage_discussionId_localId_key` (`discussionId`,`localId`),
  UNIQUE KEY `SessionDiscussionMessage_discussionId_seq_key` (`discussionId`,`seq`),
  KEY `SessionDiscussionMessage_discussionId_seq_idx` (`discussionId`,`seq`),
  KEY `SessionDiscussionMessage_authorAccountId_createdAt_idx` (`authorAccountId`,`createdAt`),
  KEY `SessionDiscussionMessage_discussionId_sessionId_fkey` (`discussionId`,`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionDiscussionMessageMention` (
  `messageId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`messageId`,`accountId`),
  KEY `SessionDiscussionMessageMention_accountId_createdAt_idx` (`accountId`,`createdAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionDiscussionReadState` (
  `discussionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `lastReadSeq` int NOT NULL,
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`discussionId`,`accountId`),
  KEY `SessionDiscussionReadState_accountId_discussionId_idx` (`accountId`,`discussionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `review_comment_publication_correlations` (
  `publication_correlation_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `account_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `comment_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `target_key` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `target_json` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `created_at` bigint NOT NULL,
  PRIMARY KEY (`publication_correlation_id`),
  UNIQUE KEY `review_comment_publication_target_key` (`account_id`,`comment_id`,`target_key`),
  KEY `review_comment_publication_correlations_comment_id_fkey` (`comment_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `automationMaxActiveRunsPerMachine` int NOT NULL DEFAULT '4', ADD `automationRunRetention` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'thirtyDays', ADD `preferredHomeServerIdentityId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL, ADD `tokenEpoch` int NOT NULL DEFAULT '0';
ALTER TABLE `AccountAuthRequest` ADD `tokenEncrypted` text COLLATE utf8mb4_unicode_ci;
ALTER TABLE `AccountEncryptionTransition` ADD `targetPasswordCredential` json DEFAULT NULL, ADD `targetPasswordRevision` int DEFAULT NULL;
ALTER TABLE `AccountIdentity` MODIFY COLUMN `providerLogin` varchar(320) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `providerUserId` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL;
ALTER TABLE `AuthPairingSession` ADD `approvalStatus` varchar(16) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `decidedAt` datetime(3) DEFAULT NULL, ADD `flow` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'direct_qr', ADD `requestedBindingProof` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `requesterIssuerServerIdentityId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL, ADD `requesterIssuerSubjectId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL;
ALTER TABLE `Automation` ADD KEY `Automation_account_deleted_updated_id_idx` (`accountId`,`deletedAt`,`updatedAt` DESC,`id`);
ALTER TABLE `AutomationRun` ADD KEY `AutomationRun_automationId_createdAt_id_idx` (`automationId`,`createdAt` DESC,`id` DESC);
ALTER TABLE `PluginCollectionRow` ADD KEY `PluginCollectionRow_account_live_scan_idx` (`accountId`,`deletedAt`,`id`);
ALTER TABLE `PluginWebhookEndpoint` ADD `providerConfirmedAt` datetime(3) DEFAULT NULL, ADD `targetIntentEpoch` int DEFAULT NULL;
ALTER TABLE `RepeatKey` MODIFY COLUMN `value` longtext COLLATE utf8mb4_unicode_ci NOT NULL;
ALTER TABLE `SessionPendingMessage` ADD `targetExecutionRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `SessionPendingMessage_sid_target_status_dstate_position_idx` (`sessionId`,`targetExecutionRunId`,`status`,`deliveryState`,`position`);
ALTER TABLE `TerminalAuthRequest` ADD `approvalTokenEpoch` int DEFAULT NULL, ADD `authenticationEvidence` json DEFAULT NULL;
ALTER TABLE `AccountApiToken` ADD CONSTRAINT `AccountApiToken_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountDirectoryLink` ADD CONSTRAINT `AccountDirectoryLink_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountEmail` ADD CONSTRAINT `AccountEmail_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountHomeDirectoryEntry` ADD CONSTRAINT `AccountHomeDirectoryEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountIdentity` ADD CONSTRAINT `AccountIdentity_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountPasswordCredential` ADD CONSTRAINT `AccountPasswordCredential_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionAbsenceEpoch` ADD CONSTRAINT `PluginCollectionAbsenceEpoch_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussion` ADD CONSTRAINT `SessionDiscussion_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussion` ADD CONSTRAINT `SessionDiscussion_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussionMessage` ADD CONSTRAINT `SessionDiscussionMessage_authorAccountId_fkey` FOREIGN KEY (`authorAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussionMessage` ADD CONSTRAINT `SessionDiscussionMessage_discussionId_sessionId_fkey` FOREIGN KEY (`discussionId`, `sessionId`) REFERENCES `SessionDiscussion` (`id`, `sessionId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussionMessageMention` ADD CONSTRAINT `SessionDiscussionMessageMention_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussionMessageMention` ADD CONSTRAINT `SessionDiscussionMessageMention_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `SessionDiscussionMessage` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussionReadState` ADD CONSTRAINT `SessionDiscussionReadState_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDiscussionReadState` ADD CONSTRAINT `SessionDiscussionReadState_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `SessionDiscussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_publication_correlations` ADD CONSTRAINT `review_comment_publication_correlations_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_publication_correlations` ADD CONSTRAINT `review_comment_publication_correlations_comment_id_fkey` FOREIGN KEY (`comment_id`) REFERENCES `review_comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20260905220000_add_team_home_governance/migration.sql (verbatim)
-- AlterTable
ALTER TABLE `Account` ADD COLUMN `homeRole` ENUM('owner', 'admin', 'member') NOT NULL DEFAULT 'member',
    ADD COLUMN `status` ENUM('active', 'suspended', 'disabled') NOT NULL DEFAULT 'active';

-- CreateTable
CREATE TABLE `HomeGovernancePolicy` (
    `id` VARCHAR(191) NOT NULL,
    `teamCreationPolicy` ENUM('self_service', 'managed_only', 'disabled') NOT NULL DEFAULT 'managed_only',
    `authenticationPolicy` JSON NULL,
    `teamProviderPolicy` JSON NULL,
    `identityNetworkPolicy` JSON NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Team` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` LONGTEXT NULL,
    `logo` JSON NULL,
    `sessionCreationPolicy` ENUM('private_default', 'team_default', 'team_required') NOT NULL DEFAULT 'private_default',
    `externalSharingPolicy` ENUM('allowed', 'team_admins_only', 'disabled') NOT NULL DEFAULT 'allowed',
    `defaultSessionHistoryAccess` ENUM('all_existing', 'from_membership') NOT NULL DEFAULT 'from_membership',
    `admissionMode` ENUM('invite_only', 'provisioned', 'jit') NOT NULL DEFAULT 'invite_only',
    `authenticationPolicy` JSON NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Team_name_id_idx`(`name`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamMembership` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `role` ENUM('owner', 'admin', 'member', 'guest') NOT NULL,
    `status` ENUM('active', 'suspended') NOT NULL DEFAULT 'active',
    `sessionAccessStartsAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TeamMembership_accountId_status_teamId_idx`(`accountId`, `status`, `teamId`),
    INDEX `TeamMembership_teamId_createdAt_id_idx`(`teamId`, `createdAt`, `id`),
    UNIQUE INDEX `TeamMembership_teamId_accountId_key`(`teamId`, `accountId`),
    UNIQUE INDEX `TeamMembership_id_teamId_key`(`id`, `teamId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamGroup` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `nameKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `description` LONGTEXT NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `TeamGroup_id_teamId_key`(`id`, `teamId`),
    UNIQUE INDEX `TeamGroup_teamId_nameKey_key`(`teamId`, `nameKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamGroupMembership` (
    `teamId` VARCHAR(191) NOT NULL,
    `teamGroupId` VARCHAR(191) NOT NULL,
    `teamMembershipId` VARCHAR(191) NOT NULL,
    `nativeContribution` BOOLEAN NOT NULL DEFAULT false,
    `sessionAccessStartsAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TeamGroupMembership_teamMembershipId_teamId_idx`(`teamMembershipId`, `teamId`),
    INDEX `TeamGroupMembership_page_idx`(`teamGroupId`, `createdAt`, `teamMembershipId`),
    PRIMARY KEY (`teamGroupId`, `teamMembershipId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamExternalGroupBinding` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `teamGroupId` VARCHAR(191) NOT NULL,
    `directorySourceId` VARCHAR(191) NULL,
    `teamIdentityConnectionId` VARCHAR(191) NULL,
    `externalGroupId` VARCHAR(256) NOT NULL,
    `bindingMode` ENUM('directory_created', 'native_target') NOT NULL,

    INDEX `TeamExternalGroupBinding_teamGroupId_idx`(`teamGroupId`),
    UNIQUE INDEX `TeamExternalGroupBinding_id_teamGroupId_key`(`id`, `teamGroupId`),
    UNIQUE INDEX `TeamExternalGroupBinding_directory_key`(`directorySourceId`, `externalGroupId`),
    UNIQUE INDEX `TeamExternalGroupBinding_connection_key`(`teamIdentityConnectionId`, `externalGroupId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamGroupMembershipExternalContribution` (
    `teamGroupId` VARCHAR(191) NOT NULL,
    `teamMembershipId` VARCHAR(191) NOT NULL,
    `externalGroupBindingId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TeamGroupContribution_binding_idx`(`externalGroupBindingId`),
    PRIMARY KEY (`teamGroupId`, `teamMembershipId`, `externalGroupBindingId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TeamInvitation` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `tokenHash` VARBINARY(32) NOT NULL,
    `recipientEmailNormalized` VARCHAR(320) NULL,
    `role` ENUM('owner', 'admin', 'member', 'guest') NOT NULL,
    `historyAccess` ENUM('all_existing', 'from_membership') NOT NULL,
    `createdByAccountId` VARCHAR(191) NULL,
    `acceptedAt` DATETIME(3) NULL,
    `acceptedByAccountId` VARCHAR(191) NULL,
    `revokedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `lastEmailDeliveryStatus` ENUM('sent', 'failed') NULL,
    `lastEmailDeliveryAttemptAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `TeamInvitation_tokenHash_key`(`tokenHash`),
    INDEX `TeamInvitation_teamId_createdAt_id_idx`(`teamId`, `createdAt`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TeamMembership` ADD CONSTRAINT `TeamMembership_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamMembership` ADD CONSTRAINT `TeamMembership_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamGroup` ADD CONSTRAINT `TeamGroup_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamGroupMembership` ADD CONSTRAINT `TeamGroupMembership_teamGroupId_teamId_fkey` FOREIGN KEY (`teamGroupId`, `teamId`) REFERENCES `TeamGroup`(`id`, `teamId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamGroupMembership` ADD CONSTRAINT `TeamGroupMembership_teamMembershipId_teamId_fkey` FOREIGN KEY (`teamMembershipId`, `teamId`) REFERENCES `TeamMembership`(`id`, `teamId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamExternalGroupBinding` ADD CONSTRAINT `TeamExternalGroupBinding_teamGroupId_teamId_fkey` FOREIGN KEY (`teamGroupId`, `teamId`) REFERENCES `TeamGroup`(`id`, `teamId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamGroupMembershipExternalContribution` ADD CONSTRAINT `TeamGroupContribution_membership_fkey` FOREIGN KEY (`teamGroupId`, `teamMembershipId`) REFERENCES `TeamGroupMembership`(`teamGroupId`, `teamMembershipId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamGroupMembershipExternalContribution` ADD CONSTRAINT `TeamGroupContribution_binding_fkey` FOREIGN KEY (`externalGroupBindingId`, `teamGroupId`) REFERENCES `TeamExternalGroupBinding`(`id`, `teamGroupId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamInvitation` ADD CONSTRAINT `TeamInvitation_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamInvitation` ADD CONSTRAINT `TeamInvitation_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamInvitation` ADD CONSTRAINT `TeamInvitation_acceptedByAccountId_fkey` FOREIGN KEY (`acceptedByAccountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- Binary comparison preserves the literal namespace and exact Account identity.
UPDATE `Account` SET `status` = 'disabled'
WHERE EXISTS (SELECT 1 FROM `RepeatKey` WHERE BINARY `key` = BINARY CONCAT('auth_disabled_', `Account`.`id`) AND `expiresAt` > CURRENT_TIMESTAMP(3));
DELETE FROM `RepeatKey` WHERE BINARY LEFT(`key`, 14) = BINARY 'auth_disabled_';

-- A native mapping always names exactly one external owner.
ALTER TABLE `TeamExternalGroupBinding` ADD CONSTRAINT `TeamExternalGroupBinding_owner_check` CHECK ((`directorySourceId` IS NULL) <> (`teamIdentityConnectionId` IS NULL));
-- ==== schema: MySQL catalog (20260905230000_add_session_follow_edges .. 20260905233000_add_machine_pools)
CREATE TABLE `MachinePool` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `description` longtext COLLATE utf8mb4_unicode_ci,
  `revision` int NOT NULL DEFAULT '0',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `MachinePool_accountId_id_idx` (`accountId`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MachinePoolMember` (
  `poolId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `priorityTier` int NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`poolId`,`machineId`),
  KEY `MachinePoolMember_machineId_idx` (`machineId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionFollowEdge` (
  `sourceSessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `destinationSessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `mode` enum('next_turn','wake_on_human_change') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'next_turn',
  `deliveredTranscriptSeq` int NOT NULL DEFAULT '0',
  `deliveredReadyEventSeq` int NOT NULL DEFAULT '0',
  `deliveredAgentStateVersion` int NOT NULL DEFAULT '0',
  `deliveredTurnId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `deliveredTurnStatus` enum('completed','failed','cancelled') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`destinationSessionId`,`sourceSessionId`),
  KEY `SessionFollowEdge_sourceSessionId_idx` (`sourceSessionId`),
  CONSTRAINT `SessionFollowEdge_deliveredTurn_pair_check` CHECK ((((`deliveredTurnId` is null) and (`deliveredTurnStatus` is null)) or ((`deliveredTurnId` is not null) and (`deliveredTurnStatus` is not null)))),
  CONSTRAINT `SessionFollowEdge_frontier_nonnegative_check` CHECK (((`deliveredTranscriptSeq` >= 0) and (`deliveredReadyEventSeq` >= 0) and (`deliveredAgentStateVersion` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionGroupGrant` (
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'view',
  `canApprovePermissions` tinyint(1) NOT NULL DEFAULT '0',
  `effectiveAt` datetime(3) NOT NULL,
  PRIMARY KEY (`sessionId`,`teamGroupId`),
  KEY `SessionGroupGrant_teamGroupId_sessionId_idx` (`teamGroupId`,`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionTeamGrant` (
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'view',
  `canApprovePermissions` tinyint(1) NOT NULL DEFAULT '0',
  `requiredByTeamPolicy` tinyint(1) NOT NULL DEFAULT '0',
  `effectiveAt` datetime(3) NOT NULL,
  PRIMARY KEY (`sessionId`,`teamId`),
  KEY `SessionTeamGrant_teamId_sessionId_idx` (`teamId`,`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Session` ADD `primaryTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Session_primaryTeamId_idx` (`primaryTeamId`);
ALTER TABLE `SessionMessage` ADD `authorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `SessionMessage_authorAccountId_sessionId_idx` (`authorAccountId`,`sessionId`);
ALTER TABLE `MachinePool` ADD CONSTRAINT `MachinePool_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachinePoolMember` ADD CONSTRAINT `MachinePoolMember_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachinePoolMember` ADD CONSTRAINT `MachinePoolMember_poolId_fkey` FOREIGN KEY (`poolId`) REFERENCES `MachinePool` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_primaryTeamId_fkey` FOREIGN KEY (`primaryTeamId`) REFERENCES `Team` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_destinationSessionId_fkey` FOREIGN KEY (`destinationSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceSessionId_fkey` FOREIGN KEY (`sourceSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionGroupGrant` ADD CONSTRAINT `SessionGroupGrant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionGroupGrant` ADD CONSTRAINT `SessionGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionMessage` ADD CONSTRAINT `SessionMessage_authorAccountId_fkey` FOREIGN KEY (`authorAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionTeamGrant` ADD CONSTRAINT `SessionTeamGrant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTeamGrant` ADD CONSTRAINT `SessionTeamGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER `SessionFollowEdge_distinct_sessions_insert` BEFORE INSERT ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NEW.`sourceSessionId` = NEW.`destinationSessionId` THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source and destination must differ';
    END IF;
END;
CREATE TRIGGER `SessionFollowEdge_distinct_sessions_update` BEFORE UPDATE ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NEW.`sourceSessionId` = NEW.`destinationSessionId` THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source and destination must differ';
    END IF;
END;
-- ==== kept: 20260905235000_add_account_session_read_state/migration.sql (verbatim)
-- CreateTable
CREATE TABLE `AccountSessionReadState` (
    `accountId` VARCHAR(191) NOT NULL,
    `sessionId` VARCHAR(191) NOT NULL,
    `lastViewedSessionSeq` INTEGER NOT NULL,
    `unreadSince` DATETIME(3) NULL,

    INDEX `AccountSessionReadState_sessionId_idx`(`sessionId`),
    PRIMARY KEY (`accountId`, `sessionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AccountSessionReadState` ADD CONSTRAINT `AccountSessionReadState_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AccountSessionReadState` ADD CONSTRAINT `AccountSessionReadState_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill the Session owner only. The shared cursor cannot prove which non-owner
-- ever saw the Session, so direct recipients, Team members and Group members get
-- no row: absence means quiet, and fabricating recipient baselines would either
-- invent history or erase somebody's manual unread. A NULL legacy cursor becomes
-- 0, preserving the incumbent owner rule that "never viewed" is unread.
-- Keep this one-time transition aligned with sessionTranscriptPublicationPolicy.
-- Unknown historical entry time remains NULL; caught-up owners have no unread entry.
INSERT INTO `AccountSessionReadState` (`accountId`, `sessionId`, `lastViewedSessionSeq`, `unreadSince`)
SELECT `accountId`, `id`, LEAST(GREATEST(COALESCE(`lastViewedSessionSeq`, 0), 0), `visibleSeq`),
    CASE WHEN GREATEST(COALESCE(`lastViewedSessionSeq`, 0), 0) < `visibleSeq` THEN `unreadSince` ELSE NULL END
FROM (
    SELECT `accountId`, `id`, `lastViewedSessionSeq`, `unreadSince`,
        GREATEST(0, LEAST(`seq`, CASE
        WHEN `currentStorageState` = 'hosted' THEN `seq`
        WHEN `currentStorageState` = 'server_partial'
            THEN GREATEST(COALESCE(`acceptedThroughServerSeq`, 0), 0)
        WHEN `currentStorageState` = 'snapshot_complete'
            AND LENGTH(TRIM(`materializationPublicationId`)) > 0
            AND `materializedThroughSourceAt` BETWEEN 0 AND 9007199254740991
            AND `publishedThroughServerSeq` BETWEEN 0 AND `seq`
            THEN `publishedThroughServerSeq`
        ELSE 0
    END)) AS `visibleSeq`
    FROM `Session`
) AS `ownerReadBaseline`;

-- Session owners are implicitly tracked. Establish every existing Discussion
-- at its current ceiling in the same migration so an upgrade cannot turn
-- historical Discussion activity into unread work. Non-owners are deliberately
-- absent: readable access alone is not tracking entry.
INSERT INTO `SessionDiscussionReadState` (`discussionId`, `accountId`, `lastReadSeq`, `updatedAt`)
SELECT `SessionDiscussion`.`id`, `Session`.`accountId`, `SessionDiscussion`.`messageSeq`, CURRENT_TIMESTAMP(3)
FROM `SessionDiscussion`
INNER JOIN `Session` ON `Session`.`id` = `SessionDiscussion`.`sessionId`;
-- ==== schema: MySQL catalog (20260906000000_add_session_responsible_account .. 20260906160000_add_ephemeral_runner_endpoint_facts)
CREATE TABLE `AccountSessionFollow` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `following` tinyint(1) NOT NULL DEFAULT '1',
  `notificationLevel` enum('none','important','all_messages') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'important',
  `includeInVoice` tinyint(1) NOT NULL DEFAULT '0',
  `voiceDeliveredFrontier` text COLLATE utf8mb4_unicode_ci,
  PRIMARY KEY (`accountId`,`sessionId`),
  KEY `AccountSessionFollow_sessionId_idx` (`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `EphemeralRunnerActivation` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `creatorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `creatorTokenEpoch` int NOT NULL,
  `draftId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `closeReason` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `progressPhase` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `activationExpiresAt` datetime(3) DEFAULT NULL,
  `workspacePolicy` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `homeServerIdentityId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `activationSigningPublicKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `authoringCommitment` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `artifact` json NOT NULL,
  `endpointFactsRecipient` json NOT NULL,
  `authenticationEvidence` json DEFAULT NULL,
  `claim` json DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `endpointFacts` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `EphemeralRunnerActivation_sessionId_key` (`sessionId`),
  UNIQUE KEY `EphemeralRunnerActivation_machineId_key` (`machineId`),
  KEY `EphemeralRunnerActivation_creatorAccountId_draftId_idx` (`creatorAccountId`,`draftId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `remoteAlertPolicy` json DEFAULT NULL, ADD `sessionAutoFollowAssigned` tinyint(1) NOT NULL DEFAULT '1', ADD `sessionAutoFollowDirect` tinyint(1) NOT NULL DEFAULT '0', ADD `sessionAutoFollowGroup` tinyint(1) NOT NULL DEFAULT '0', ADD `sessionAutoFollowTeam` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `AccountPushToken` ADD `remoteAlerts` json DEFAULT NULL;
ALTER TABLE `Session` ADD `responsibleAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Session_responsibleAccountId_idx` (`responsibleAccountId`);
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EphemeralRunnerActivation` ADD CONSTRAINT `EphemeralRunnerActivation_creatorAccountId_fkey` FOREIGN KEY (`creatorAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_responsibleAccountId_fkey` FOREIGN KEY (`responsibleAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20260906160000_expand_session_data_key_envelopes/migration.sql (corrected for the upgrade)
-- Offline forward cutover only: stop predecessor writers before either migration.
-- Preserve all non-null bytes; structural admission applies to new writes only.
CREATE TABLE `SessionDataKeyEnvelope` (
    `sessionId` VARCHAR(191) NOT NULL,
    `recipientAccountId` VARCHAR(191) NOT NULL,
    `encryptedDataKey` LONGBLOB NOT NULL,
    CONSTRAINT `SessionDataKeyEnvelope_pkey` PRIMARY KEY (`sessionId`, `recipientAccountId`),
    CONSTRAINT `SessionDataKeyEnvelope_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `SessionDataKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE INDEX `SessionDataKeyEnvelope_recipientAccountId_sessionId_idx`
    ON `SessionDataKeyEnvelope` (`recipientAccountId`, `sessionId`);

INSERT INTO `SessionDataKeyEnvelope` (`sessionId`, `recipientAccountId`, `encryptedDataKey`)
SELECT `id` AS `sessionId`, `accountId` AS `recipientAccountId`, `dataEncryptionKey` AS `encryptedDataKey`
    FROM `Session` WHERE `dataEncryptionKey` IS NOT NULL
UNION
SELECT `sessionId`, `sharedWithUserId`, `encryptedDataKey`
    FROM `SessionShare` WHERE `encryptedDataKey` IS NOT NULL;

CREATE TEMPORARY TABLE `session_envelope_backfill_mismatch` (`ok` INTEGER NOT NULL PRIMARY KEY);
INSERT INTO `session_envelope_backfill_mismatch` (`ok`)
SELECT 1 UNION ALL SELECT 1 FROM DUAL WHERE EXISTS (
    SELECT 1 FROM (SELECT `id` AS `sessionId`, `accountId` AS `recipientAccountId`, `dataEncryptionKey` AS `encryptedDataKey`
    FROM `Session` WHERE `dataEncryptionKey` IS NOT NULL
UNION
SELECT `sessionId`, `sharedWithUserId`, `encryptedDataKey`
    FROM `SessionShare` WHERE `encryptedDataKey` IS NOT NULL) legacy
    LEFT JOIN `SessionDataKeyEnvelope` e
      ON e.`sessionId` = legacy.`sessionId` AND e.`recipientAccountId` = legacy.`recipientAccountId`
    WHERE e.`sessionId` IS NULL OR e.`encryptedDataKey` <> legacy.`encryptedDataKey`
) OR (SELECT COUNT(*) FROM `SessionDataKeyEnvelope`) <> (SELECT COUNT(*) FROM (SELECT `id` AS `sessionId`, `accountId` AS `recipientAccountId`, `dataEncryptionKey` AS `encryptedDataKey`
    FROM `Session` WHERE `dataEncryptionKey` IS NOT NULL
UNION
SELECT `sessionId`, `sharedWithUserId`, `encryptedDataKey`
    FROM `SessionShare` WHERE `encryptedDataKey` IS NOT NULL) legacy);
DROP TEMPORARY TABLE `session_envelope_backfill_mismatch`;
-- ==== kept: 20260906160100_contract_session_data_key_envelopes/migration.sql (verbatim)
-- Irreversible for predecessor binaries. Keep the server stopped on failure.
CREATE TEMPORARY TABLE `session_envelope_backfill_mismatch` (`ok` INTEGER NOT NULL PRIMARY KEY);
INSERT INTO `session_envelope_backfill_mismatch` (`ok`)
SELECT 1 UNION ALL SELECT 1 FROM DUAL WHERE EXISTS (
    SELECT 1 FROM (SELECT `id` AS `sessionId`, `accountId` AS `recipientAccountId`, `dataEncryptionKey` AS `encryptedDataKey`
    FROM `Session` WHERE `dataEncryptionKey` IS NOT NULL
UNION
SELECT `sessionId`, `sharedWithUserId`, `encryptedDataKey`
    FROM `SessionShare` WHERE `encryptedDataKey` IS NOT NULL) legacy
    LEFT JOIN `SessionDataKeyEnvelope` e
      ON e.`sessionId` = legacy.`sessionId` AND e.`recipientAccountId` = legacy.`recipientAccountId`
    WHERE e.`sessionId` IS NULL OR e.`encryptedDataKey` <> legacy.`encryptedDataKey`
) OR (SELECT COUNT(*) FROM `SessionDataKeyEnvelope`) <> (SELECT COUNT(*) FROM (SELECT `id` AS `sessionId`, `accountId` AS `recipientAccountId`, `dataEncryptionKey` AS `encryptedDataKey`
    FROM `Session` WHERE `dataEncryptionKey` IS NOT NULL
UNION
SELECT `sessionId`, `sharedWithUserId`, `encryptedDataKey`
    FROM `SessionShare` WHERE `encryptedDataKey` IS NOT NULL) legacy);
DROP TEMPORARY TABLE `session_envelope_backfill_mismatch`;
ALTER TABLE `Session` DROP COLUMN `dataEncryptionKey`;
ALTER TABLE `SessionShare` DROP COLUMN `encryptedDataKey`;
-- ==== schema: MySQL catalog (20260906200000_add_machine_kind .. 20261010100000_message_surface_reference_and_share_network)
ALTER TABLE `AccessKey` DROP FOREIGN KEY `AccessKey_accountId_machineId_fkey`;
ALTER TABLE `AccountEncryptionTransitionAutomationStage` DROP FOREIGN KEY `AETAS_transition_fk`;
ALTER TABLE `Automation` DROP FOREIGN KEY `Automation_accountId_fkey`;
ALTER TABLE `AutomationAssignment` DROP FOREIGN KEY `AutomationAssignment_automationId_fkey`;
ALTER TABLE `AutomationEventSourceStatus` DROP FOREIGN KEY `AutomationEventSourceStatus_triggerId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_accountId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_automationId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_claimedByMachineId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_producedSessionId_fkey`;
ALTER TABLE `AutomationRunAssignment` DROP FOREIGN KEY `AutomationRunAssignment_runId_fkey`;
ALTER TABLE `AutomationRunEvent` DROP FOREIGN KEY `AutomationRunEvent_runId_fkey`;
ALTER TABLE `AutomationTrigger` DROP FOREIGN KEY `AutomationTrigger_automationId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_createdByUserId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_sessionId_fkey`;
ALTER TABLE `PublicShareAccessLog` DROP FOREIGN KEY `PublicShareAccessLog_publicShareId_fkey`;
ALTER TABLE `SessionSubagentCustody` DROP FOREIGN KEY `SessionSubagentCustody_accountId_fkey`;
ALTER TABLE `SessionSubagentCustody` DROP FOREIGN KEY `SessionSubagentCustody_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustodyReceipt` DROP FOREIGN KEY `SessionSubagentCustodyReceipt_accountId_fkey`;
ALTER TABLE `SessionSubagentCustodyReceipt` DROP FOREIGN KEY `SessionSubagentCustodyReceipt_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustodyRetiredGeneration` DROP FOREIGN KEY `SessionSubagentCustodyRetiredGeneration_accountId_fkey`;
ALTER TABLE `TeamExternalGroupBinding` DROP FOREIGN KEY `TeamExternalGroupBinding_teamGroupId_teamId_fkey`;
ALTER TABLE `TeamGroupMembershipExternalContribution` DROP FOREIGN KEY `TeamGroupContribution_binding_fkey`;
ALTER TABLE `UserKVStore` DROP FOREIGN KEY `UserKVStore_accountId_fkey`;
ALTER TABLE `review_comment_events` DROP FOREIGN KEY `review_comment_events_account_id_fkey`;
ALTER TABLE `review_comment_events` DROP FOREIGN KEY `review_comment_events_comment_id_fkey`;
ALTER TABLE `review_comment_publication_correlations` DROP FOREIGN KEY `review_comment_publication_correlations_comment_id_fkey`;
ALTER TABLE `review_comments` DROP FOREIGN KEY `review_comments_account_id_fkey`;
DROP TRIGGER `AutomationRun_execution_input_insert`;
DROP TRIGGER `AutomationRun_execution_input_update`;
DROP TABLE `SessionSubagentCustodyRetiredGeneration`;
CREATE TABLE `ArtifactAccountGrant` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`artifactId`,`accountId`),
  KEY `ArtifactAccountGrant_accountId_artifactId_idx` (`accountId`,`artifactId`),
  KEY `ArtifactAccountGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactBlob` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `storageKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptionMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `storedSizeBytes` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ArtifactBlob_storageKey_key` (`storageKey`),
  KEY `ArtifactBlob_artifactId_idx` (`artifactId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactGroupGrant` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`artifactId`,`teamGroupId`),
  KEY `ArtifactGroupGrant_teamGroupId_artifactId_idx` (`teamGroupId`,`artifactId`),
  KEY `ArtifactGroupGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactKeyEnvelope` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptedDataKey` longblob NOT NULL,
  `recipientContentPublicKeyFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `encryptedProvenanceDataKey` longblob,
  PRIMARY KEY (`artifactId`,`recipientAccountId`),
  KEY `ArtifactKeyEnvelope_recipientAccountId_artifactId_idx` (`recipientAccountId`,`artifactId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactRevision` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `bodyVersion` int NOT NULL,
  `body` longblob NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `blobId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `provenance` longblob,
  PRIMARY KEY (`artifactId`,`bodyVersion`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactTeamGrant` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`artifactId`,`teamId`),
  KEY `ArtifactTeamGrant_teamId_artifactId_idx` (`teamId`,`artifactId`),
  KEY `ArtifactTeamGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `GitHubAppInstallation` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `registrationId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `githubInstallationId` bigint NOT NULL,
  `githubOrganizationId` bigint NOT NULL,
  `githubOrganizationLogin` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `repositorySelection` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'unverified',
  `verifiedPermissions` json DEFAULT NULL,
  `verifiedEvents` json DEFAULT NULL,
  `suspendedAt` datetime(3) DEFAULT NULL,
  `lastVerifiedAt` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `GitHubAppInstallation_registrationId_githubInstallationId_key` (`registrationId`,`githubInstallationId`),
  UNIQUE KEY `GitHubAppInstallation_registrationId_githubOrganizationId_key` (`registrationId`,`githubOrganizationId`),
  KEY `GitHubAppInstallation_registrationId_state_id_idx` (`registrationId`,`state`,`id`),
  CONSTRAINT `GitHubAppInstallation_values_check` CHECK (((`revision` > 0) and (`githubInstallationId` > 0) and (`githubOrganizationId` > 0) and (char_length(`githubOrganizationLogin`) > 0) and (`repositorySelection` in (_utf8mb4'all',_utf8mb4'selected')) and (`state` in (_utf8mb4'unverified',_utf8mb4'verified',_utf8mb4'suspended',_utf8mb4'needs_attention'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `GitHubAppRegistration` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `ownerTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `githubHost` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `githubAppId` bigint NOT NULL,
  `githubClientId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `githubAppSlug` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `githubOwnerId` bigint DEFAULT NULL,
  `githubOwnerLogin` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `config` json NOT NULL,
  `encryptedSecrets` longblob NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `securityRevision` int NOT NULL DEFAULT '1',
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'draft',
  `verificationHealth` json DEFAULT NULL,
  `lastVerifiedAt` datetime(3) DEFAULT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `GitHubAppRegistration_githubHost_githubAppId_key` (`githubHost`,`githubAppId`),
  KEY `GitHubAppRegistration_ownerTeamId_createdAt_id_idx` (`ownerTeamId`,`createdAt`,`id`),
  KEY `GitHubAppRegistration_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `GitHubAppRegistration_values_check` CHECK (((`revision` > 0) and (`securityRevision` > 0) and (`githubAppId` > 0) and ((`githubOwnerId` is null) or (`githubOwnerId` > 0)) and (char_length(`githubHost`) > 0) and (char_length(`githubClientId`) > 0) and (length(`encryptedSecrets`) > 0) and (`state` in (_utf8mb4'draft',_utf8mb4'verified',_utf8mb4'disabled',_utf8mb4'needs_attention'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `HomeAdministrationEvent` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `actorKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `actorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `action` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `targetKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `targetId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `summary` json NOT NULL,
  PRIMARY KEY (`id`),
  KEY `HomeAdministrationEvent_at_id_idx` (`at`,`id`),
  KEY `HomeAdministrationEvent_targetId_at_idx` (`targetId`,`at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `HomeSettings` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `values` json DEFAULT NULL,
  `encryptedSecrets` longblob,
  `revision` int NOT NULL DEFAULT '1',
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `IdentityProviderInstance` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `ownerTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `kind` enum('oidc','workos_sso','github_app_identity') COLLATE utf8mb4_unicode_ci NOT NULL,
  `displayName` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '0',
  `firstEnabledAt` datetime(3) DEFAULT NULL,
  `securityRevision` int NOT NULL DEFAULT '1',
  `revision` int NOT NULL DEFAULT '1',
  `config` json NOT NULL,
  `encryptedSecrets` longblob,
  `githubAppInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `lastSuccessfulTestAt` datetime(3) DEFAULT NULL,
  `lastSuccessfulTestRuntimeFingerprint` varchar(1024) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `lastSuccessfulTestSecurityRevision` int DEFAULT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `IdentityProviderInstance_ownerTeamId_createdAt_id_idx` (`ownerTeamId`,`createdAt`,`id`),
  KEY `IdentityProviderInstance_githubAppInstallationId_idx` (`githubAppInstallationId`),
  KEY `IdentityProviderInstance_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `IdentityProviderInstance_github_reference_check` CHECK (((`kind` = _utf8mb4'github_app_identity') = (`githubAppInstallationId` is not null))),
  CONSTRAINT `IdentityProviderInstance_revision_check` CHECK (((`revision` > 0) and (`securityRevision` > 0))),
  CONSTRAINT `IdentityProviderInstance_test_fields_check` CHECK ((((`lastSuccessfulTestAt` is null) = (`lastSuccessfulTestRuntimeFingerprint` is null)) and ((`lastSuccessfulTestAt` is null) = (`lastSuccessfulTestSecurityRevision` is null)))),
  CONSTRAINT `IdentityProviderInstance_test_revision_check` CHECK (((`lastSuccessfulTestSecurityRevision` is null) or (`lastSuccessfulTestSecurityRevision` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MachineAccountGrant` (
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`machineId`,`accountId`),
  KEY `MachineAccountGrant_accountId_machineId_idx` (`accountId`,`machineId`),
  KEY `MachineAccountGrant_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `MachineAccountGrant_accessLevel_check` CHECK ((`accessLevel` in (_utf8mb4'view',_utf8mb4'admin')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MachineGroupGrant` (
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`machineId`,`teamGroupId`),
  KEY `MachineGroupGrant_teamGroupId_machineId_idx` (`teamGroupId`,`machineId`),
  KEY `MachineGroupGrant_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `MachineGroupGrant_accessLevel_check` CHECK ((`accessLevel` in (_utf8mb4'view',_utf8mb4'admin')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MachineKeyEnvelope` (
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptedDataKey` blob NOT NULL,
  `machineOwnerEnvelopeFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientContentPublicKeyFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`machineId`,`recipientAccountId`),
  KEY `MachineKeyEnvelope_recipientAccountId_machineId_idx` (`recipientAccountId`,`machineId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MachineTeamGrant` (
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`machineId`,`teamId`),
  KEY `MachineTeamGrant_teamId_machineId_idx` (`teamId`,`machineId`),
  KEY `MachineTeamGrant_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `MachineTeamGrant_accessLevel_check` CHECK ((`accessLevel` in (_utf8mb4'view',_utf8mb4'admin')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ManagedMachine` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `homeId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `custodianAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `controllerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `controllerInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `admittedActionRequestId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `admittedInput` json NOT NULL,
  `presetId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `presetRevision` int DEFAULT NULL,
  `launch` json NOT NULL,
  `reviewedFacts` json DEFAULT NULL,
  `allocation` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'unsubmitted',
  `creationState` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'active',
  `resource` json DEFAULT NULL,
  `nativeOperationRef` json DEFAULT NULL,
  `recovery` json DEFAULT NULL,
  `bootstrapCredentialRef` json DEFAULT NULL,
  `enrolledMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `desired` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'start',
  `desiredWhen` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'now',
  `desiredAfterMs` double DEFAULT NULL,
  `intentRevision` int NOT NULL DEFAULT '0',
  `archivedAt` datetime(3) DEFAULT NULL,
  `retention` json NOT NULL,
  `wakeOnAcceptedMessage` tinyint(1) NOT NULL,
  `observation` json DEFAULT NULL,
  `cleanup` json DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `environmentSetup` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ManagedMachine_homeId_admittedActionRequestId_key` (`homeId`,`admittedActionRequestId`),
  UNIQUE KEY `ManagedMachine_enrolledMachineId_key` (`enrolledMachineId`),
  KEY `ManagedMachine_custodianAccountId_fkey` (`custodianAccountId`),
  KEY `ManagedMachine_home_custodian_archived_idx` (`homeId`,`custodianAccountId`,`archivedAt`,`createdAt`),
  KEY `ManagedMachine_controllerMachineId_controllerInstallationId_idx` (`controllerMachineId`,`controllerInstallationId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ManagedMachinePreset` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `homeId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `custodianAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `name` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '0',
  `launch` json NOT NULL,
  `controllerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `controllerInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `retentionOverride` json DEFAULT NULL,
  `wakeOnAcceptedMessage` tinyint(1) DEFAULT NULL,
  `simultaneousMaximum` int DEFAULT NULL,
  `archivedAt` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `environment` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `ManagedMachinePreset_custodianAccountId_fkey` (`custodianAccountId`),
  KEY `ManagedMachinePreset_teamId_fkey` (`teamId`),
  KEY `ManagedMachinePreset_homeId_custodianAccountId_idx` (`homeId`,`custodianAccountId`),
  KEY `ManagedMachinePreset_homeId_teamId_idx` (`homeId`,`teamId`),
  CONSTRAINT `ManagedMachinePreset_limit_check` CHECK (((`simultaneousMaximum` is null) or (`simultaneousMaximum` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ProjectSource` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `name` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `repository` json NOT NULL,
  `defaultRef` text COLLATE utf8mb4_unicode_ci,
  `subdir` text COLLATE utf8mb4_unicode_ci,
  `audience` json NOT NULL,
  `attachments` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ProjectSource_createdByAccountId_id_idx` (`createdByAccountId`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ProviderAccountUsageHistory` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recordId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `observedAt` datetime(3) NOT NULL,
  `payload` json NOT NULL,
  PRIMARY KEY (`id`),
  KEY `pauh_record_time_idx` (`accountId`,`recordId`,`observedAt`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SavedSecretAccountGrant` (
  `resourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`resourceId`,`accountId`),
  KEY `SavedSecretAccountGrant_accountId_resourceId_idx` (`accountId`,`resourceId`),
  KEY `SavedSecretAccountGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SavedSecretGroupGrant` (
  `resourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`resourceId`,`teamGroupId`),
  KEY `SavedSecretGroupGrant_teamGroupId_resourceId_idx` (`teamGroupId`,`resourceId`),
  KEY `SavedSecretGroupGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SavedSecretResource` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `ownerAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `displayName` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptionMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `storedContent` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `SavedSecretResource_owner_updated_idx` (`ownerAccountId`,`updatedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SavedSecretResourceKeyEnvelope` (
  `resourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptedDataKey` longblob NOT NULL,
  `recipientContentPublicKeyFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`resourceId`,`recipientAccountId`),
  KEY `SSRKE_recipient_resource_idx` (`recipientAccountId`,`resourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SavedSecretTeamGrant` (
  `resourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`resourceId`,`teamId`),
  KEY `SavedSecretTeamGrant_teamId_resourceId_idx` (`teamId`,`resourceId`),
  KEY `SavedSecretTeamGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionReportsTo` (
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `leadSessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `attachedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `deliveredTranscriptSeq` int NOT NULL DEFAULT '0',
  `deliveredReadyEventSeq` int NOT NULL DEFAULT '0',
  `deliveredAgentStateVersion` int NOT NULL DEFAULT '0',
  `deliveredTurnId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `deliveredTurnStatus` enum('completed','failed','cancelled') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`sessionId`),
  KEY `SessionReportsTo_leadSessionId_idx` (`leadSessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionSubagentCustodyRetiredSource` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `capacitySlot` int NOT NULL,
  `retiredAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `sourceCustodyKind` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `sourceCustodyId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `SubagentCustodyRetiredSource_key` (`accountId`,`pluginId`,`sourceCustodyKind`,`sourceCustodyId`),
  UNIQUE KEY `SubagentCustodyRetiredSource_capacity_slot_key` (`accountId`,`capacitySlot`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionTeamCredentialBinding` (
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `slotKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `slotKey` varbinary(1536) NOT NULL,
  `resourceId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceRevision` int NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`sessionId`,`slotKind`,`slotKey`),
  KEY `SessionTeamCredentialBinding_resourceId_sessionId_idx` (`resourceId`,`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamCredentialActivityEvent` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `actorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `subjectDisplayName` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `TeamCredentialActivityEvent_teamId_resourceId_createdAt_idx` (`teamId`,`resourceId`,`createdAt`),
  KEY `TeamCredentialActivityEvent_actorAccountId_idx` (`actorAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamCredentialExternalApiKey` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamMembershipId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `label` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `displayPrefix` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `secretDigest` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `authenticationEvidence` json DEFAULT NULL,
  `currentBrokerOperationJson` longtext COLLATE utf8mb4_unicode_ci,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `lastUsedAt` datetime(3) DEFAULT NULL,
  `expiresAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TeamCredentialExternalApiKey_secretDigest_key` (`secretDigest`),
  KEY `TeamCredentialExternalApiKey_resourceId_createdAt_idx` (`resourceId`,`createdAt`),
  KEY `TeamCredentialExternalApiKey_teamMembershipId_resourceId_idx` (`teamMembershipId`,`resourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamCredentialGroupGrant` (
  `resourceId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `deliveryMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`resourceId`,`teamGroupId`),
  KEY `TeamCredentialGroupGrant_teamGroupId_resourceId_idx` (`teamGroupId`,`resourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamCredentialMemberGrant` (
  `resourceId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamMembershipId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `deliveryMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`resourceId`,`teamMembershipId`),
  KEY `TeamCredentialMemberGrant_teamMembershipId_resourceId_idx` (`teamMembershipId`,`resourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamCredentialRecipientMaterial` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sourceMemberKey` char(43) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sourceVersion` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientMode` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientContentPublicKeyFingerprint` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `storedMaterial` longblob NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TCRM_resource_recipient_member_key` (`resourceId`,`recipientAccountId`,`sourceMemberKey`),
  KEY `TCRM_recipient_resource_idx` (`recipientAccountId`,`resourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamCredentialResource` (
  `id` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `custodianAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `displayName` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `revision` int NOT NULL DEFAULT '0',
  `disclosureCeiling` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionUsePolicy` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sourceBindingJson` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `directSourceVersionsJson` longtext COLLATE utf8mb4_unicode_ci,
  `requestPolicyJson` longtext COLLATE utf8mb4_unicode_ci,
  `brokerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `allMembersDeliveryMode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `brokerPoolId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `TeamCredentialResource_teamId_enabled_updatedAt_idx` (`teamId`,`enabled`,`updatedAt`),
  KEY `TeamCredentialResource_custodianAccountId_updatedAt_idx` (`custodianAccountId`,`updatedAt`),
  KEY `TeamCredentialResource_brokerMachineId_idx` (`brokerMachineId`),
  KEY `TeamCredentialResource_brokerPoolId_idx` (`brokerPoolId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamCredentialUsageLimit` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceId` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subjectKind` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subjectId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `period` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL,
  `metric` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL,
  `maximum` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TeamCredentialUsageLimit_identity_key` (`resourceId`,`subjectKind`,`subjectId`,`period`,`metric`),
  KEY `TeamCredentialUsageLimit_resourceId_enabled_idx` (`resourceId`,`enabled`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamDirectoryGroup` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `directorySourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalGroupId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `externalDisplayName` varchar(512) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` enum('active','deleted') COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalUpdatedAt` datetime(3) DEFAULT NULL,
  `lastSeenReconcileRunId` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TeamDirectoryGroup_directorySourceId_externalGroupId_key` (`directorySourceId`,`externalGroupId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamDirectoryGroupMember` (
  `directorySourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalGroupId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `externalUserId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `lastSeenReconcileRunId` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL,
  PRIMARY KEY (`directorySourceId`,`externalGroupId`,`externalUserId`),
  KEY `TeamDirectoryGroupMember_directorySourceId_externalUserId_idx` (`directorySourceId`,`externalUserId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamDirectorySource` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` enum('workos_directory','github_organization') COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` enum('initializing','active','paused','needs_attention') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'initializing',
  `displayName` varchar(256) COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalSourceKey` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `bindingConfig` json NOT NULL,
  `teamIdentityConnectionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `githubAppInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `eventCursor` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL,
  `eventRangeStart` datetime(3) DEFAULT NULL,
  `manualSyncRequestedAt` datetime(3) DEFAULT NULL,
  `activeReconcileRunId` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `activeReconcileStartedAt` datetime(3) DEFAULT NULL,
  `lastAttemptAt` datetime(3) DEFAULT NULL,
  `lastSuccessAt` datetime(3) DEFAULT NULL,
  `lastFullReconcileAt` datetime(3) DEFAULT NULL,
  `lastErrorCode` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `consecutiveFailureCount` int NOT NULL DEFAULT '0',
  `retryNotBefore` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TeamDirectorySource_externalSourceKey_key` (`externalSourceKey`),
  UNIQUE KEY `TeamDirectorySource_id_teamId_key` (`id`,`teamId`),
  KEY `TeamDirectorySource_teamId_state_idx` (`teamId`,`state`),
  KEY `TeamDirectorySource_githubAppInstallationId_idx` (`githubAppInstallationId`),
  KEY `TeamDirectorySource_state_manualSyncRequestedAt_idx` (`state`,`manualSyncRequestedAt`),
  KEY `TeamDirectorySource_state_retryNotBefore_lastAttemptAt_id_idx` (`state`,`retryNotBefore`,`lastAttemptAt`,`id`),
  KEY `TeamDirectorySource_teamIdentityConnectionId_teamId_fkey` (`teamIdentityConnectionId`,`teamId`),
  CONSTRAINT `TeamDirectorySource_github_cursor_check` CHECK (((`kind` <> _utf8mb4'github_organization') or ((`eventCursor` is null) and (`eventRangeStart` is null)))),
  CONSTRAINT `TeamDirectorySource_kind_reference_check` CHECK ((((`kind` = _utf8mb4'workos_directory') and (`teamIdentityConnectionId` is not null) and (`githubAppInstallationId` is null)) or ((`kind` = _utf8mb4'github_organization') and (`teamIdentityConnectionId` is null) and (`githubAppInstallationId` is not null)))),
  CONSTRAINT `TeamDirectorySource_reconcile_pair_check` CHECK (((`activeReconcileRunId` is null) = (`activeReconcileStartedAt` is null)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamIdentityConnection` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `providerInstanceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalReference` json NOT NULL,
  `settings` json NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '0',
  `firstEnabledAt` datetime(3) DEFAULT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `lastObservation` json DEFAULT NULL,
  `lastSuccessfulTestAt` datetime(3) DEFAULT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TeamIdentityConnection_teamId_providerInstanceId_key` (`teamId`,`providerInstanceId`),
  UNIQUE KEY `TeamIdentityConnection_id_teamId_key` (`id`,`teamId`),
  KEY `TeamIdentityConnection_providerInstanceId_fkey` (`providerInstanceId`),
  KEY `TeamIdentityConnection_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `TeamIdentityConnection_revision_check` CHECK ((`revision` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamMembershipIdentityConnectionManagement` (
  `teamMembershipId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamIdentityConnectionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`teamMembershipId`),
  UNIQUE KEY `TeamMembershipIdentityConnectionManagement_membership_team_key` (`teamMembershipId`,`teamId`),
  KEY `TeamMembershipIdentityConnectionManagement_connection_idx` (`teamIdentityConnectionId`),
  KEY `TeamMembershipIdentityConnectionManagement_connection_team_idx` (`teamIdentityConnectionId`,`teamId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamProvisionedIdentity` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `directorySourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalUserId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
  `externalSubjectId` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL,
  `normalizedEmail` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `displayName` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `externalLogin` varchar(512) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `state` enum('active','suspended','deleted') COLLATE utf8mb4_unicode_ci NOT NULL,
  `boundAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `teamMembershipId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `teamMembershipTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `externalUpdatedAt` datetime(3) DEFAULT NULL,
  `lastSeenReconcileRunId` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TeamProvisionedIdentity_directorySourceId_externalUserId_key` (`directorySourceId`,`externalUserId`),
  UNIQUE KEY `TeamProvisionedIdentity_teamMembershipId_key` (`teamMembershipId`),
  UNIQUE KEY `TeamProvisionedIdentity_membership_team_key` (`teamMembershipId`,`teamMembershipTeamId`),
  KEY `TeamProvisionedIdentity_boundAccountId_idx` (`boundAccountId`),
  KEY `TeamProvisionedIdentity_directorySourceId_state_idx` (`directorySourceId`,`state`),
  KEY `TeamProvisionedIdentity_directorySourceId_fkey` (`directorySourceId`,`teamId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `UsageEventTeamCredentialGroupAttribution` (
  `usageEventId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`usageEventId`,`teamGroupId`),
  KEY `UETCGA_group_event_idx` (`teamGroupId`,`usageEventId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `WorkflowRunDataKeyEnvelope` (
  `runId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptedDataKey` longblob NOT NULL,
  `recipientContentPublicKeyFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`runId`,`recipientAccountId`),
  KEY `WorkflowRunDataKeyEnvelope_recipientAccountId_idx` (`recipientAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `WorkflowRunInvocation` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `runId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sequence` bigint NOT NULL,
  `parentRecordId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `memberOrdinal` bigint NOT NULL,
  `attempt` bigint NOT NULL DEFAULT '0',
  `contentRevision` bigint NOT NULL DEFAULT '0',
  `lifecycle` enum('pending','waiting_for_capacity','admitting','running','waiting_for_approval','waiting_for_review','needs_attention','completed','failed','skipped','cancel_requested','cancelled','outcome_uncertain','superseded') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending',
  `contentEnvelope` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `WorkflowRunInvocation_run_sequence_key` (`runId`,`sequence`),
  UNIQUE KEY `WorkflowRunInvocation_slot_attempt_key` (`runId`,`parentRecordId`,`memberOrdinal`,`attempt`),
  KEY `WorkflowRunInvocation_lifecycle_idx` (`runId`,`lifecycle`,`sequence`),
  CONSTRAINT `WorkflowRunInvocation_counter_check` CHECK (((`sequence` >= 0) and (`memberOrdinal` >= 0) and (`attempt` >= 0) and (`contentRevision` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `terminalPresentUserPolicy` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'allowed';
ALTER TABLE `AccountApiToken` ADD `accessGrant` json DEFAULT NULL, ADD `embedConfig` json DEFAULT NULL, ADD `parentTokenId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AccountApiToken_parentTokenId_idx` (`parentTokenId`);
ALTER TABLE `AccountEncryptionTransitionAutomationStage` DROP CHECK `AETAS_currentness_ck`, DROP CHECK `AETAS_kind_ck`, MODIFY COLUMN `automationId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL, MODIFY COLUMN `participantKind` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, MODIFY COLUMN `sourceRevision` int DEFAULT NULL, ADD CONSTRAINT `AETAS_currentness_ck` CHECK ((((`participantKind` = _utf8mb4'definition') and (`automationId` is not null) and (`sourceRevision` >= 0)) or ((`participantKind` = _utf8mb4'run') and (`sourceRevision` >= 0)) or ((`participantKind` = _utf8mb4'workflow_invocation') and (`automationId` is null) and (`sourceRevision` is null)))), ADD CONSTRAINT `AETAS_kind_ck` CHECK ((`participantKind` in (_utf8mb4'definition',_utf8mb4'run',_utf8mb4'workflow_invocation')));
ALTER TABLE `Artifact` ADD `currentBlobId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `deletedAt` datetime(3) DEFAULT NULL, ADD `provenance` longblob, ADD `provenanceDataEncryptionKey` longblob;
ALTER TABLE `Automation` ADD `scopeSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `targetType` enum('new_session','existing_session','execution_run') COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `workflowDefinitionId` longtext COLLATE utf8mb4_unicode_ci, ADD KEY `Automation_account_scope_idx` (`accountId`,`scopeSessionId`), ADD KEY `Automation_account_workflow_idx` (`accountId`,`workflowDefinitionId`(191));
ALTER TABLE `AutomationRun` DROP CHECK `AutomationRun_cause_arm_check`, DROP CHECK `AutomationRun_reply_handoff_arm_check`, MODIFY COLUMN `automationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `causeKind` enum('trigger','manual','conversation') COLLATE utf8mb4_unicode_ci DEFAULT 'trigger', ADD `causeOriginRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `causeRunLifecycleEvidenceJson` longtext COLLATE utf8mb4_unicode_ci, MODIFY COLUMN `causeTriggerKind` enum('schedule','pluginEvent','sessionLifecycle','runLifecycle','prComment','ciFailed') COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `originDeliveryAckRevision` int DEFAULT NULL, ADD `originKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'automation', ADD `originSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `state` enum('queued','claimed','running','succeeded','failed','cancelled','expired','dispatch_failed','skipped','missed','outcome_uncertain','pause_requested','paused','interrupted','waiting_for_review') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'queued', ADD `visibleTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `workflowAcceptedSnapshotEnvelope` longtext COLLATE utf8mb4_unicode_ci, ADD `workflowCheckpointEnvelope` longtext COLLATE utf8mb4_unicode_ci, ADD `workflowCustodyState` enum('pending','settled') COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `workflowResumeRequestedRevision` int DEFAULT NULL, ADD KEY `AutomationRun_account_created_id_idx` (`accountId`,`createdAt` DESC,`id` DESC), ADD KEY `AutomationRun_account_origin_created_id_idx` (`accountId`,`originKind`,`createdAt` DESC,`id` DESC), ADD KEY `AutomationRun_originSession_created_id_idx` (`originSessionId`,`createdAt` DESC,`id` DESC), ADD KEY `AutomationRun_source_created_id_idx` (`sourceArtifactId`,`createdAt` DESC,`id` DESC), ADD CONSTRAINT `AutomationRun_archive_origin_arm_check` CHECK (((`causeOriginRunId` is null) or ((`originKind` = _utf8mb4'automation') and (`causeKind` is not null) and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` is not null) and (`causeTriggerKind` = _utf8mb4'sessionLifecycle') and (`causeSessionLifecycleEvent` is not null) and (`causeSessionLifecycleEvent` = _utf8mb4'sessionArchived')))), ADD CONSTRAINT `AutomationRun_cause_arm_check` CHECK (((((`originKind` = _utf8mb4'direct') or ((`causeKind` = _utf8mb4'trigger') and (`idempotencyKey` is null) and (`causeTriggerKind` is not null) and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (((`causeTriggerKind` = _utf8mb4'schedule') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is not null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)) or ((`causeTriggerKind` = _utf8mb4'pluginEvent') and (`causeEventPluginId` is not null) and (`causeEventLocalId` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is not null) and (`triggerEvidenceEnvelope` is not null) and (((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'plain'),false)) and (`occurrenceEvidenceEqualityTag` is null)) or ((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'encrypted'),false)) and (`occurrenceEvidenceEqualityTag` is not null) and (char_length(`occurrenceEvidenceEqualityTag`) = 43) and regexp_like(`occurrenceEvidenceEqualityTag`,_utf8mb4'^[A-Za-z0-9_-]{43}$')))) or ((`causeTriggerKind` = _utf8mb4'sessionLifecycle') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is not null) and (`causeSourceSessionId` is not null) and (((`causeSessionLifecycleEvent` in (_utf8mb4'sessionStarted',_utf8mb4'sessionArchived')) and (`causeSourceTurnId` is null)) or ((`causeSessionLifecycleEvent` not in (_utf8mb4'sessionStarted',_utf8mb4'sessionArchived')) and (`causeSourceTurnId` is not null))) and (`causeSourceSelectorId` is null) and (`causeSessionLifecyclePolicyKind` is not null) and (((`causeSessionLifecycleEvent` = _utf8mb4'userActionRequired') and (`causeSessionLifecycleRequestId` is not null) and (`causeSessionLifecycleRequestKind` is not null)) or ((`causeSessionLifecycleEvent` <> _utf8mb4'userActionRequired') and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null))) and (((`causeSessionLifecyclePolicyKind` = _utf8mb4'nextMatches') and (`causeSessionLifecycleConfiguredCount` > 0)) or ((`causeSessionLifecyclePolicyKind` <> _utf8mb4'nextMatches') and (`causeSessionLifecycleConfiguredCount` is null))) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)))) or ((`causeKind` = _utf8mb4'manual') and (`triggerId` is null) and (`causeTriggerKind` is null) and (`causeTriggerRevision` is null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeOccurredAt` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and ((`occurrenceKey` is null) or (`idempotencyKey` is null)) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)) or ((`causeKind` = _utf8mb4'conversation') and (`idempotencyKey` is null) and (`causeTriggerKind` is null) and (`causeTriggerRevision` is null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeOccurredAt` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`occurrenceKey` is not null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is not null) and (((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'plain'),false)) and (`occurrenceEvidenceEqualityTag` is null)) or ((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'encrypted'),false)) and (`occurrenceEvidenceEqualityTag` is not null) and (char_length(`occurrenceEvidenceEqualityTag`) = 43) and regexp_like(`occurrenceEvidenceEqualityTag`,_utf8mb4'^[A-Za-z0-9_-]{43}$'))))) and (`causeRunLifecycleEvidenceJson` is null)) or ((`originKind` = _utf8mb4'automation') and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` = _utf8mb4'runLifecycle') and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (`causeRunLifecycleEvidenceJson` is not null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null) and (`idempotencyKey` is null)))), ADD CONSTRAINT `AutomationRun_reply_handoff_arm_check` CHECK (((`originKind` = _utf8mb4'direct') or ((`causeKind` = _utf8mb4'conversation') and (`replyContextEnvelope` is not null) and (`replyHandoffActionPluginId` is not null) and (`replyHandoffActionLocalId` is not null) and (`replyHandoffTargetMachineId` is not null) and (`replyHandoffTargetMachineInstallationId` is not null) and (`replyHandoffTargetMaterializationId` is not null) and (`replyHandoffId` is not null) and (`replyHandoffState` <> _utf8mb4'none')) or ((`causeKind` in (_utf8mb4'trigger',_utf8mb4'manual',_utf8mb4'conversation')) and (`replyContextEnvelope` is null) and (`replyHandoffActionPluginId` is null) and (`replyHandoffActionLocalId` is null) and (`replyHandoffTargetMachineId` is null) and (`replyHandoffTargetMachineInstallationId` is null) and (`replyHandoffTargetMaterializationId` is null) and (`replyHandoffId` is null) and (`replyHandoffState` = _utf8mb4'none') and (`replyHandoffAttempt` = 0) and (`replyHandoffDueAt` is null))));
ALTER TABLE `AutomationTrigger` DROP CHECK `AutomationTrigger_arm_check`, MODIFY COLUMN `kind` enum('schedule','pluginEvent','sessionLifecycle','runLifecycle','prComment','ciFailed') COLLATE utf8mb4_unicode_ci NOT NULL, ADD `runLifecycleConfigurationJson` longtext COLLATE utf8mb4_unicode_ci, ADD `sourceRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceRunMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AutomationTrigger_run_lifecycle_lookup_idx` (`sourceRunId`,`kind`,`deletedAt`), ADD CONSTRAINT `AutomationTrigger_arm_check` CHECK ((((((`deletedAt` is not null) and (`enabled` = false) and (`kind` <> _utf8mb4'pluginEvent') and (`nextRunAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is not null) and (`enabled` = false) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'schedule') and (`scheduleKind` is not null) and (((`scheduleKind` = _utf8mb4'cron') and (`scheduleExpr` is not null) and (`everyMs` is null)) or ((`scheduleKind` = _utf8mb4'interval') and (`scheduleExpr` is null) and (`everyMs` is not null))) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`observationTransport` is not null) and (`definitionEnvelope` is not null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (((`observationTransport` = _utf8mb4'checkpointedPull') and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (((`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)) or ((`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)))) or ((`observationTransport` = _utf8mb4'socket') and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)) or ((`observationTransport` = _utf8mb4'durablePush') and (`webhookEndpointId` is not null) and (`observationStartsAt` is not null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)))) or ((`deletedAt` is null) and (`kind` in (_utf8mb4'prComment',_utf8mb4'ciFailed')) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is not null) and (`sourceSessionId` is not null) and (`sourceTurnId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'sessionLifecycle') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is not null) and json_valid(`sessionLifecycleEventsJson`) and (json_type(`sessionLifecycleEventsJson`) = _utf8mb4'ARRAY') and (json_length(`sessionLifecycleEventsJson`) > 0) and (`sessionLifecyclePolicyKind` is not null) and (`sourceSessionId` is not null) and (((`sessionLifecyclePolicyKind` = _utf8mb4'currentTurn') and (`sourceTurnId` is not null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'firstMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'nextMatches') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` > 0) and (`remainingOccurrences` between 0 and `sessionLifecycleMatchCount`)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'everyMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null))))) and (`sourceRunId` is null) and (`sourceRunMachineId` is null) and (`runLifecycleConfigurationJson` is null)) or ((`kind` = _utf8mb4'runLifecycle') and (`deletedAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (`sourceRunId` is not null) and (`runLifecycleConfigurationJson` is not null) and (`remainingOccurrences` between 0 and 1))));
ALTER TABLE `EphemeralRunnerActivation` ADD `consent` json DEFAULT NULL, ADD `credentialSelection` json DEFAULT NULL, ADD `readiness` json DEFAULT NULL, ADD `review` json DEFAULT NULL, ADD `sealedBootstrap` json DEFAULT NULL;
ALTER TABLE `HomeGovernancePolicy` ADD `teamsVisibleToMembers` tinyint(1) NOT NULL DEFAULT '1';
ALTER TABLE `Machine` ADD `kind` enum('persistent','ephemeral_session_runner') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'persistent', ADD `runnerContentKeyBinding` json DEFAULT NULL;
ALTER TABLE `PublicSessionShare` ADD `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `keyDerivation` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'legacy_token_v1', ADD `networkOff` tinyint(1) NOT NULL DEFAULT '0', MODIFY COLUMN `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `PublicSessionShare_artifactId_key` (`artifactId`), ADD CONSTRAINT `PublicSessionShare_keyDerivation_check` CHECK ((`keyDerivation` in (_utf8mb4'legacy_token_v1',_utf8mb4'fragment_v1')));
ALTER TABLE `Session` ADD `createdByApiTokenId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `originKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'none', ADD `originRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `originSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `pendingActivationManagedTarget` json DEFAULT NULL, ADD `runtimeMachineTarget` json DEFAULT NULL, ADD `workDepth` int NOT NULL DEFAULT '0', ADD KEY `Session_createdByApiTokenId_idx` (`createdByApiTokenId`);
ALTER TABLE `SessionMessage` ADD `surfaceItemReference` json DEFAULT NULL, ADD `targetExecutionRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `SessionPin` ADD `listPinned` tinyint(1) NOT NULL DEFAULT '1', ADD `railPinned` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `SessionSubagentCustody` DROP INDEX `SubagentCustody_generation_retirement_idx`, DROP COLUMN `immutableGenerationId`, ADD `sourceCustodyId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, ADD `sourceCustodyKind` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, ADD KEY `SubagentCustody_source_retirement_idx` (`accountId`,`pluginId`,`sourceCustodyKind`,`sourceCustodyId`);
ALTER TABLE `SessionSubagentCustodyReceipt` DROP INDEX `SubagentCustodyReceipt_generation_retirement_idx`, DROP COLUMN `immutableGenerationId`, ADD `sourceCustodyId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, ADD `sourceCustodyKind` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, ADD KEY `SubagentCustodyReceipt_source_retirement_idx` (`accountId`,`pluginId`,`sourceCustodyKind`,`sourceCustodyId`);
ALTER TABLE `SessionTurn` ADD `credentialDeliveryMode` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `initiator` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'user', ADD `teamCredentialResourceId` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `usageActorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `workDepth` int NOT NULL DEFAULT '0', ADD `workflowInvocationJson` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `TeamExternalGroupBinding` MODIFY COLUMN `externalGroupId` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL, ADD KEY `TeamExternalGroupBinding_directorySourceId_teamId_fkey` (`directorySourceId`,`teamId`), ADD KEY `TeamExternalGroupBinding_teamIdentityConnectionId_teamId_fkey` (`teamIdentityConnectionId`,`teamId`);
ALTER TABLE `UsageEvent` ADD `brokerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `credentialDeliveryMode` varchar(32) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `executionRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `requestCount` int NOT NULL DEFAULT '0', ADD `teamCredentialActorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `teamCredentialExternalApiKeyId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `teamCredentialResourceId` varchar(256) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `teamCredentialSourceCredentialId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `UsageEvent_resource_actor_observed_idx` (`teamCredentialResourceId`,`teamCredentialActorAccountId`,`observedAt`), ADD KEY `UsageEvent_teamCredentialExternalApiKeyId_observedAt_idx` (`teamCredentialExternalApiKeyId`,`observedAt`), ADD KEY `UsageEvent_teamCredentialResourceId_observedAt_idx` (`teamCredentialResourceId`,`observedAt`);
ALTER TABLE `UserKVStore` MODIFY COLUMN `key` varchar(577) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE `review_comment_events` MODIFY COLUMN `project_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `workspace_json` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `review_comments` ADD `finding_identity` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `finding_scope_key` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `finding_severity` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `project_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `review_triage_status` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `reviewed_fingerprint` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `workspace_json` longtext COLLATE utf8mb4_unicode_ci, ADD UNIQUE KEY `review_comments_account_finding_scope_key` (`account_id`,`finding_scope_key`);
ALTER TABLE `AccessKey` ADD CONSTRAINT `AccessKey_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AccountApiToken` ADD CONSTRAINT `AccountApiToken_parentTokenId_fkey` FOREIGN KEY (`parentTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountEncryptionTransitionAutomationStage` ADD CONSTRAINT `AETAS_transition_fk` FOREIGN KEY (`transitionId`) REFERENCES `AccountEncryptionTransition` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactAccountGrant` ADD CONSTRAINT `ArtifactAccountGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactAccountGrant` ADD CONSTRAINT `ArtifactAccountGrant_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactAccountGrant` ADD CONSTRAINT `ArtifactAccountGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactBlob` ADD CONSTRAINT `ArtifactBlob_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGroupGrant` ADD CONSTRAINT `ArtifactGroupGrant_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGroupGrant` ADD CONSTRAINT `ArtifactGroupGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGroupGrant` ADD CONSTRAINT `ArtifactGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactKeyEnvelope` ADD CONSTRAINT `ArtifactKeyEnvelope_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactKeyEnvelope` ADD CONSTRAINT `ArtifactKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactRevision` ADD CONSTRAINT `ArtifactRevision_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactTeamGrant` ADD CONSTRAINT `ArtifactTeamGrant_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactTeamGrant` ADD CONSTRAINT `ArtifactTeamGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactTeamGrant` ADD CONSTRAINT `ArtifactTeamGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Automation` ADD CONSTRAINT `Automation_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationAssignment` ADD CONSTRAINT `AutomationAssignment_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationEventSourceStatus` ADD CONSTRAINT `AutomationEventSourceStatus_triggerId_fkey` FOREIGN KEY (`triggerId`) REFERENCES `AutomationTrigger` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_claimedByMachineId_fkey` FOREIGN KEY (`claimedByMachineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_originSessionId_fkey` FOREIGN KEY (`originSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_producedSessionId_fkey` FOREIGN KEY (`producedSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRunAssignment` ADD CONSTRAINT `AutomationRunAssignment_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRunEvent` ADD CONSTRAINT `AutomationRunEvent_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationTrigger` ADD CONSTRAINT `AutomationTrigger_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `GitHubAppInstallation` ADD CONSTRAINT `GitHubAppInstallation_registrationId_fkey` FOREIGN KEY (`registrationId`) REFERENCES `GitHubAppRegistration` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `GitHubAppRegistration` ADD CONSTRAINT `GitHubAppRegistration_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `GitHubAppRegistration` ADD CONSTRAINT `GitHubAppRegistration_ownerTeamId_fkey` FOREIGN KEY (`ownerTeamId`) REFERENCES `Team` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `IdentityProviderInstance` ADD CONSTRAINT `IdentityProviderInstance_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `IdentityProviderInstance` ADD CONSTRAINT `IdentityProviderInstance_githubAppInstallationId_fkey` FOREIGN KEY (`githubAppInstallationId`) REFERENCES `GitHubAppInstallation` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `IdentityProviderInstance` ADD CONSTRAINT `IdentityProviderInstance_ownerTeamId_fkey` FOREIGN KEY (`ownerTeamId`) REFERENCES `Team` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `MachineAccountGrant` ADD CONSTRAINT `MachineAccountGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineAccountGrant` ADD CONSTRAINT `MachineAccountGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineAccountGrant` ADD CONSTRAINT `MachineAccountGrant_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineGroupGrant` ADD CONSTRAINT `MachineGroupGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineGroupGrant` ADD CONSTRAINT `MachineGroupGrant_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineGroupGrant` ADD CONSTRAINT `MachineGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineKeyEnvelope` ADD CONSTRAINT `MachineKeyEnvelope_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineKeyEnvelope` ADD CONSTRAINT `MachineKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineTeamGrant` ADD CONSTRAINT `MachineTeamGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineTeamGrant` ADD CONSTRAINT `MachineTeamGrant_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineTeamGrant` ADD CONSTRAINT `MachineTeamGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ManagedMachine` ADD CONSTRAINT `ManagedMachine_custodianAccountId_fkey` FOREIGN KEY (`custodianAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ManagedMachine` ADD CONSTRAINT `ManagedMachine_enrolledMachineId_fkey` FOREIGN KEY (`enrolledMachineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ManagedMachinePreset` ADD CONSTRAINT `ManagedMachinePreset_custodianAccountId_fkey` FOREIGN KEY (`custodianAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ManagedMachinePreset` ADD CONSTRAINT `ManagedMachinePreset_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProjectSource` ADD CONSTRAINT `ProjectSource_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProviderAccountUsageHistory` ADD CONSTRAINT `ProviderAccountUsageHistory_accountId_recordId_fkey` FOREIGN KEY (`accountId`, `recordId`) REFERENCES `ProviderAccountUsageRecord` (`accountId`, `recordId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_createdByUserId_fkey` FOREIGN KEY (`createdByUserId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicShareAccessLog` ADD CONSTRAINT `PublicShareAccessLog_publicShareId_fkey` FOREIGN KEY (`publicShareId`) REFERENCES `PublicSessionShare` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretAccountGrant` ADD CONSTRAINT `SavedSecretAccountGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretAccountGrant` ADD CONSTRAINT `SavedSecretAccountGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretAccountGrant` ADD CONSTRAINT `SavedSecretAccountGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `SavedSecretResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretGroupGrant` ADD CONSTRAINT `SavedSecretGroupGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretGroupGrant` ADD CONSTRAINT `SavedSecretGroupGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `SavedSecretResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretGroupGrant` ADD CONSTRAINT `SavedSecretGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretResource` ADD CONSTRAINT `SavedSecretResource_ownerAccountId_fkey` FOREIGN KEY (`ownerAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretResourceKeyEnvelope` ADD CONSTRAINT `SavedSecretResourceKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretResourceKeyEnvelope` ADD CONSTRAINT `SavedSecretResourceKeyEnvelope_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `SavedSecretResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretTeamGrant` ADD CONSTRAINT `SavedSecretTeamGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretTeamGrant` ADD CONSTRAINT `SavedSecretTeamGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `SavedSecretResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretTeamGrant` ADD CONSTRAINT `SavedSecretTeamGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_createdByApiTokenId_fkey` FOREIGN KEY (`createdByApiTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionReportsTo` ADD CONSTRAINT `SessionReportsTo_leadSessionId_fkey` FOREIGN KEY (`leadSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionReportsTo` ADD CONSTRAINT `SessionReportsTo_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyReceipt` ADD CONSTRAINT `SessionSubagentCustodyReceipt_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyReceipt` ADD CONSTRAINT `SessionSubagentCustodyReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyRetiredSource` ADD CONSTRAINT `SessionSubagentCustodyRetiredGeneration_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTeamCredentialBinding` ADD CONSTRAINT `SessionTeamCredentialBinding_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTeamCredentialBinding` ADD CONSTRAINT `SessionTeamCredentialBinding_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialActivityEvent` ADD CONSTRAINT `TeamCredentialActivityEvent_actorAccountId_fkey` FOREIGN KEY (`actorAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialActivityEvent` ADD CONSTRAINT `TeamCredentialActivityEvent_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialExternalApiKey` ADD CONSTRAINT `TeamCredentialExternalApiKey_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialExternalApiKey` ADD CONSTRAINT `TeamCredentialExternalApiKey_teamMembershipId_fkey` FOREIGN KEY (`teamMembershipId`) REFERENCES `TeamMembership` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialGroupGrant` ADD CONSTRAINT `TeamCredentialGroupGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialGroupGrant` ADD CONSTRAINT `TeamCredentialGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialMemberGrant` ADD CONSTRAINT `TeamCredentialMemberGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialMemberGrant` ADD CONSTRAINT `TeamCredentialMemberGrant_teamMembershipId_fkey` FOREIGN KEY (`teamMembershipId`) REFERENCES `TeamMembership` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialRecipientMaterial` ADD CONSTRAINT `TeamCredentialRecipientMaterial_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialRecipientMaterial` ADD CONSTRAINT `TeamCredentialRecipientMaterial_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_brokerMachineId_fkey` FOREIGN KEY (`brokerMachineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_brokerPoolId_fkey` FOREIGN KEY (`brokerPoolId`) REFERENCES `MachinePool` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_custodianAccountId_fkey` FOREIGN KEY (`custodianAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialUsageLimit` ADD CONSTRAINT `TeamCredentialUsageLimit_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamDirectoryGroup` ADD CONSTRAINT `TeamDirectoryGroup_directorySourceId_fkey` FOREIGN KEY (`directorySourceId`) REFERENCES `TeamDirectorySource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamDirectoryGroupMember` ADD CONSTRAINT `TeamDirectoryGroupMember_directorySourceId_externalGroupId_fkey` FOREIGN KEY (`directorySourceId`, `externalGroupId`) REFERENCES `TeamDirectoryGroup` (`directorySourceId`, `externalGroupId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamDirectoryGroupMember` ADD CONSTRAINT `TeamDirectoryGroupMember_directorySourceId_externalUserId_fkey` FOREIGN KEY (`directorySourceId`, `externalUserId`) REFERENCES `TeamProvisionedIdentity` (`directorySourceId`, `externalUserId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamDirectoryGroupMember` ADD CONSTRAINT `TeamDirectoryGroupMember_directorySourceId_fkey` FOREIGN KEY (`directorySourceId`) REFERENCES `TeamDirectorySource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamDirectorySource` ADD CONSTRAINT `TeamDirectorySource_githubAppInstallationId_fkey` FOREIGN KEY (`githubAppInstallationId`) REFERENCES `GitHubAppInstallation` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TeamDirectorySource` ADD CONSTRAINT `TeamDirectorySource_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TeamDirectorySource` ADD CONSTRAINT `TeamDirectorySource_teamIdentityConnectionId_teamId_fkey` FOREIGN KEY (`teamIdentityConnectionId`, `teamId`) REFERENCES `TeamIdentityConnection` (`id`, `teamId`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TeamExternalGroupBinding` ADD CONSTRAINT `TeamExternalGroupBinding_directorySourceId_teamId_fkey` FOREIGN KEY (`directorySourceId`, `teamId`) REFERENCES `TeamDirectorySource` (`id`, `teamId`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TeamExternalGroupBinding` ADD CONSTRAINT `TeamExternalGroupBinding_teamGroupId_teamId_fkey` FOREIGN KEY (`teamGroupId`, `teamId`) REFERENCES `TeamGroup` (`id`, `teamId`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TeamExternalGroupBinding` ADD CONSTRAINT `TeamExternalGroupBinding_teamIdentityConnectionId_teamId_fkey` FOREIGN KEY (`teamIdentityConnectionId`, `teamId`) REFERENCES `TeamIdentityConnection` (`id`, `teamId`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TeamGroupMembershipExternalContribution` ADD CONSTRAINT `TeamGroupContribution_binding_fkey` FOREIGN KEY (`externalGroupBindingId`, `teamGroupId`) REFERENCES `TeamExternalGroupBinding` (`id`, `teamGroupId`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TeamIdentityConnection` ADD CONSTRAINT `TeamIdentityConnection_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamIdentityConnection` ADD CONSTRAINT `TeamIdentityConnection_providerInstanceId_fkey` FOREIGN KEY (`providerInstanceId`) REFERENCES `IdentityProviderInstance` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TeamIdentityConnection` ADD CONSTRAINT `TeamIdentityConnection_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TeamMembershipIdentityConnectionManagement` ADD CONSTRAINT `TeamMembershipIdentityConnectionManagement_connection_fkey` FOREIGN KEY (`teamIdentityConnectionId`, `teamId`) REFERENCES `TeamIdentityConnection` (`id`, `teamId`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TeamMembershipIdentityConnectionManagement` ADD CONSTRAINT `TeamMembershipIdentityConnectionManagement_membership_fkey` FOREIGN KEY (`teamMembershipId`, `teamId`) REFERENCES `TeamMembership` (`id`, `teamId`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `TeamProvisionedIdentity` ADD CONSTRAINT `TeamProvisionedIdentity_boundAccountId_fkey` FOREIGN KEY (`boundAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamProvisionedIdentity` ADD CONSTRAINT `TeamProvisionedIdentity_directorySourceId_fkey` FOREIGN KEY (`directorySourceId`, `teamId`) REFERENCES `TeamDirectorySource` (`id`, `teamId`) ON DELETE CASCADE ON UPDATE RESTRICT;
ALTER TABLE `TeamProvisionedIdentity` ADD CONSTRAINT `TeamProvisionedIdentity_teamMembershipId_fkey` FOREIGN KEY (`teamMembershipId`, `teamMembershipTeamId`) REFERENCES `TeamMembership` (`id`, `teamId`) ON DELETE SET NULL ON UPDATE RESTRICT;
ALTER TABLE `UsageEventTeamCredentialGroupAttribution` ADD CONSTRAINT `UsageEventTeamCredentialGroupAttribution_usageEventId_fkey` FOREIGN KEY (`usageEventId`) REFERENCES `UsageEvent` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UserKVStore` ADD CONSTRAINT `UserKVStore_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `WorkflowRunDataKeyEnvelope` ADD CONSTRAINT `WorkflowRunDataKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `WorkflowRunDataKeyEnvelope` ADD CONSTRAINT `WorkflowRunDataKeyEnvelope_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `WorkflowRunInvocation` ADD CONSTRAINT `WorkflowRunInvocation_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_events` ADD CONSTRAINT `review_comment_events_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_events` ADD CONSTRAINT `review_comment_events_comment_id_fkey` FOREIGN KEY (`comment_id`) REFERENCES `review_comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_publication_correlations` ADD CONSTRAINT `review_comment_publication_correlations_comment_id_fkey` FOREIGN KEY (`comment_id`) REFERENCES `review_comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comments` ADD CONSTRAINT `review_comments_account_id_fkey` FOREIGN KEY (`account_id`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER `AutomationRun_origin_kind_insert` BEFORE INSERT ON `AutomationRun` FOR EACH ROW BEGIN
IF NOT (
    (NEW.`originKind` = 'automation' AND NEW.`automationId` IS NOT NULL AND NEW.`causeKind` IS NOT NULL)
    OR (NEW.`originKind` = 'direct'
        AND NEW.`automationId` IS NULL
        AND NEW.`triggerId` IS NULL
        AND NEW.`causeKind` IS NULL
        AND NEW.`causeTriggerKind` IS NULL
        AND NEW.`causeTriggerRevision` IS NULL
        AND NEW.`causeEventPluginId` IS NULL
        AND NEW.`causeEventLocalId` IS NULL
        AND NEW.`causeOccurredAt` IS NULL
        AND NEW.`causeScheduledFor` IS NULL
        AND NEW.`causeSessionLifecycleEvent` IS NULL
        AND NEW.`causeSourceSessionId` IS NULL
        AND NEW.`causeSourceTurnId` IS NULL
        AND NEW.`causeSessionLifecycleRequestId` IS NULL
        AND NEW.`causeSessionLifecycleRequestKind` IS NULL
        AND NEW.`causeSessionLifecyclePolicyKind` IS NULL
        AND NEW.`causeSessionLifecycleConfiguredCount` IS NULL
        AND NEW.`occurrenceKey` IS NULL
        AND NEW.`idempotencyKey` IS NULL
        AND NEW.`occurrenceEvidenceEqualityTag` IS NULL
        AND NEW.`causeSourceSelectorId` IS NULL
        AND NEW.`triggerEvidenceEnvelope` IS NULL
        AND NEW.`replyContextEnvelope` IS NULL
        AND NEW.`replyHandoffActionPluginId` IS NULL
        AND NEW.`replyHandoffActionLocalId` IS NULL
        AND NEW.`replyHandoffTargetMachineId` IS NULL
        AND NEW.`replyHandoffTargetMachineInstallationId` IS NULL
        AND NEW.`replyHandoffTargetMaterializationId` IS NULL
        AND NEW.`replyHandoffId` IS NULL
        AND NEW.`replyHandoffDueAt` IS NULL
        AND NEW.`replyHandoffState` = 'none'
        AND NEW.`replyHandoffAttempt` = 0
        AND NEW.`workflowAcceptedSnapshotEnvelope` IS NOT NULL
        AND NEW.`workflowCustodyState` IS NOT NULL)
) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AutomationRun origin shape is invalid';
END IF;
END;
CREATE TRIGGER `AutomationRun_origin_kind_update` BEFORE UPDATE ON `AutomationRun` FOR EACH ROW BEGIN
IF NOT (
    (NEW.`originKind` = 'automation' AND NEW.`automationId` IS NOT NULL AND NEW.`causeKind` IS NOT NULL)
    OR (NEW.`originKind` = 'direct'
        AND NEW.`automationId` IS NULL
        AND NEW.`triggerId` IS NULL
        AND NEW.`causeKind` IS NULL
        AND NEW.`causeTriggerKind` IS NULL
        AND NEW.`causeTriggerRevision` IS NULL
        AND NEW.`causeEventPluginId` IS NULL
        AND NEW.`causeEventLocalId` IS NULL
        AND NEW.`causeOccurredAt` IS NULL
        AND NEW.`causeScheduledFor` IS NULL
        AND NEW.`causeSessionLifecycleEvent` IS NULL
        AND NEW.`causeSourceSessionId` IS NULL
        AND NEW.`causeSourceTurnId` IS NULL
        AND NEW.`causeSessionLifecycleRequestId` IS NULL
        AND NEW.`causeSessionLifecycleRequestKind` IS NULL
        AND NEW.`causeSessionLifecyclePolicyKind` IS NULL
        AND NEW.`causeSessionLifecycleConfiguredCount` IS NULL
        AND NEW.`occurrenceKey` IS NULL
        AND NEW.`idempotencyKey` IS NULL
        AND NEW.`occurrenceEvidenceEqualityTag` IS NULL
        AND NEW.`causeSourceSelectorId` IS NULL
        AND NEW.`triggerEvidenceEnvelope` IS NULL
        AND NEW.`replyContextEnvelope` IS NULL
        AND NEW.`replyHandoffActionPluginId` IS NULL
        AND NEW.`replyHandoffActionLocalId` IS NULL
        AND NEW.`replyHandoffTargetMachineId` IS NULL
        AND NEW.`replyHandoffTargetMachineInstallationId` IS NULL
        AND NEW.`replyHandoffTargetMaterializationId` IS NULL
        AND NEW.`replyHandoffId` IS NULL
        AND NEW.`replyHandoffDueAt` IS NULL
        AND NEW.`replyHandoffState` = 'none'
        AND NEW.`replyHandoffAttempt` = 0
        AND NEW.`workflowAcceptedSnapshotEnvelope` IS NOT NULL
        AND NEW.`workflowCustodyState` IS NOT NULL)
) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AutomationRun origin shape is invalid';
END IF;
END;
CREATE TRIGGER `AutomationRun_execution_input_insert` BEFORE INSERT ON `AutomationRun` FOR EACH ROW BEGIN
IF NOT (
    NEW.`state` NOT IN ('queued', 'claimed', 'running')
    OR NEW.`executionInputEnvelope` IS NOT NULL
    OR NEW.`workflowAcceptedSnapshotEnvelope` IS NOT NULL
    OR (NEW.`state` IN ('queued', 'claimed') AND NEW.`startedAt` IS NULL
        AND NEW.`finishedAt` IS NULL AND NEW.`producedSessionId` IS NULL
        AND NEW.`summaryCiphertext` IS NULL AND NEW.`resultEnvelope` IS NULL
        AND NEW.`executionAttempt` = 0 AND NEW.`executionDispatchCommittedAt` IS NULL
        AND (NEW.`executionDispatchState` IS NULL OR NEW.`executionDispatchState` = 'notStarted')
        AND NEW.`executionNativeRunId` IS NULL AND NEW.`executionNativeCallId` IS NULL
        AND NEW.`executionNativeSidechainId` IS NULL)
) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AutomationRun execution input is required';
END IF;
END;
CREATE TRIGGER `AutomationRun_execution_input_update` BEFORE UPDATE ON `AutomationRun` FOR EACH ROW BEGIN
IF NOT (
    NEW.`state` NOT IN ('queued', 'claimed', 'running')
    OR NEW.`executionInputEnvelope` IS NOT NULL
    OR NEW.`workflowAcceptedSnapshotEnvelope` IS NOT NULL
    OR (NEW.`state` IN ('queued', 'claimed') AND NEW.`startedAt` IS NULL
        AND NEW.`finishedAt` IS NULL AND NEW.`producedSessionId` IS NULL
        AND NEW.`summaryCiphertext` IS NULL AND NEW.`resultEnvelope` IS NULL
        AND NEW.`executionAttempt` = 0 AND NEW.`executionDispatchCommittedAt` IS NULL
        AND (NEW.`executionDispatchState` IS NULL OR NEW.`executionDispatchState` = 'notStarted')
        AND NEW.`executionNativeRunId` IS NULL AND NEW.`executionNativeCallId` IS NULL
        AND NEW.`executionNativeSidechainId` IS NULL)
) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AutomationRun execution input is required';
END IF;
END;
CREATE TRIGGER `ManagedMachinePreset_owner_insert` BEFORE INSERT ON `ManagedMachinePreset` FOR EACH ROW BEGIN
    IF (NEW.`custodianAccountId` IS NULL) = (NEW.`teamId` IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ManagedMachinePreset must have exactly one of custodianAccountId or teamId';
    END IF;
END;
CREATE TRIGGER `ManagedMachinePreset_owner_update` BEFORE UPDATE ON `ManagedMachinePreset` FOR EACH ROW BEGIN
    IF (NEW.`custodianAccountId` IS NULL) = (NEW.`teamId` IS NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ManagedMachinePreset must have exactly one of custodianAccountId or teamId';
    END IF;
END;
CREATE TRIGGER `PublicSessionShare_subject_insert` BEFORE INSERT ON `PublicSessionShare` FOR EACH ROW BEGIN
    IF (NEW.`sessionId` IS NOT NULL) = (NEW.`artifactId` IS NOT NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PublicSessionShare must reference exactly one of sessionId or artifactId';
    END IF;
END;
CREATE TRIGGER `PublicSessionShare_subject_update` BEFORE UPDATE ON `PublicSessionShare` FOR EACH ROW BEGIN
    IF (NEW.`sessionId` IS NOT NULL) = (NEW.`artifactId` IS NOT NULL) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PublicSessionShare must reference exactly one of sessionId or artifactId';
    END IF;
END;
CREATE TRIGGER `TeamProvisionedIdentity_membership_team_insert` BEFORE INSERT ON `TeamProvisionedIdentity` FOR EACH ROW BEGIN
    IF NOT ((NEW.`teamMembershipId` IS NULL) = (NEW.`teamMembershipTeamId` IS NULL) AND (NEW.`teamMembershipId` IS NULL OR NEW.`teamMembershipTeamId` = NEW.`teamId`)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TeamProvisionedIdentity membership must belong to the same Team';
    END IF;
END;
CREATE TRIGGER `TeamProvisionedIdentity_membership_team_update` BEFORE UPDATE ON `TeamProvisionedIdentity` FOR EACH ROW BEGIN
    IF NOT ((NEW.`teamMembershipId` IS NULL) = (NEW.`teamMembershipTeamId` IS NULL) AND (NEW.`teamMembershipId` IS NULL OR NEW.`teamMembershipTeamId` = NEW.`teamId`)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TeamProvisionedIdentity membership must belong to the same Team';
    END IF;
END;
-- ==== kept: 20261011120000_add_account_name/migration.sql (verbatim)
ALTER TABLE `Account` ADD COLUMN `name` TEXT NULL;

-- Match String.trim() for retained profile parts; preserve their original bytes.
-- Use the same explicit collation for stored text and connection-built patterns.
UPDATE `Account`
SET `name` = NULLIF(CONCAT_WS(' ',
    NULLIF(REGEXP_REPLACE(COALESCE(`firstName`, '') COLLATE utf8mb4_bin,
        CONCAT('^[', CONVERT(0x090a0b0c0d20c2a0e19a80e28080e28081e28082e28083e28084e28085e28086e28087e28088e28089e2808ae280a8e280a9e280afe2819fe38080efbbbf USING utf8mb4), ']+|[', CONVERT(0x090a0b0c0d20c2a0e19a80e28080e28081e28082e28083e28084e28085e28086e28087e28088e28089e2808ae280a8e280a9e280afe2819fe38080efbbbf USING utf8mb4), ']+$') COLLATE utf8mb4_bin,
        ''), ''),
    NULLIF(REGEXP_REPLACE(COALESCE(`lastName`, '') COLLATE utf8mb4_bin,
        CONCAT('^[', CONVERT(0x090a0b0c0d20c2a0e19a80e28080e28081e28082e28083e28084e28085e28086e28087e28088e28089e2808ae280a8e280a9e280afe2819fe38080efbbbf USING utf8mb4), ']+|[', CONVERT(0x090a0b0c0d20c2a0e19a80e28080e28081e28082e28083e28084e28085e28086e28087e28088e28089e2808ae280a8e280a9e280afe2819fe38080efbbbf USING utf8mb4), ']+$') COLLATE utf8mb4_bin,
        ''), '')
), '');
-- ==== schema: MySQL catalog (20261015100000_capture_automation_run_scope .. 20261018120000_account_follow_personal_once)
ALTER TABLE `AccountSessionFollow` ADD `followPolicy` longtext COLLATE utf8mb4_unicode_ci, ADD `hasPersistentFollow` tinyint(1) NOT NULL DEFAULT '1', ADD `notifyOnce` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `AutomationRun` ADD `automationScopeCaptured` tinyint(1) NOT NULL DEFAULT '0', ADD `automationScopeSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `Session` ADD `pendingSharedActionConfirmationCount` int NOT NULL DEFAULT '0';
-- ==== kept: 20261018120000_first_class_discussions/migration.sql (verbatim)
-- Preserve legacy identities, ciphertext/plaintext bytes, history and private cursors.
-- Legacy Session ciphertext has no Discussion-owned key. Preserve its bytes with
-- empty owner material and no recipient envelopes: readers report key unavailable.
-- Normalize only colliding retry identities and their collision closure to the
-- existing resource ids. Leave collective grants on the Session: their history
-- horizons cannot be represented by Discussion grants without broadening access.

CREATE TABLE `Discussion` (
    `id` VARCHAR(191) NOT NULL,
    `ownerAccountId` VARCHAR(191) NOT NULL,
    `encryptionMode` VARCHAR(191) NOT NULL,
    `dataEncryptionKey` LONGBLOB NOT NULL,
    `anchorV1` JSON,
    `anchorSessionId` VARCHAR(191),
    `creationLocalId` VARCHAR(191) NOT NULL,
    `creationEqualityEvidenceV1` JSON NOT NULL,
    `createdByAccountId` VARCHAR(191),
    `titleContent` JSON NOT NULL,
    `messageSeq` INTEGER NOT NULL DEFAULT 0,
    `lastMessageAt` DATETIME(3) NOT NULL,
    `archivedAt` DATETIME(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    CONSTRAINT `Discussion_pkey` PRIMARY KEY (`id`),
    CONSTRAINT `Discussion_ownerAccountId_fkey` FOREIGN KEY (`ownerAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `Discussion_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionMessage` (
    `id` VARCHAR(191) NOT NULL,
    `discussionId` VARCHAR(191) NOT NULL,
    `localId` VARCHAR(191) NOT NULL,
    `requestEqualityEvidenceV1` JSON NOT NULL,
    `seq` INTEGER NOT NULL,
    `authorAccountId` VARCHAR(191),
    `producerV1` JSON,
    `replyTargetV1` JSON,
    `addressingV1` JSON,
    `content` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `DiscussionMessage_pkey` PRIMARY KEY (`id`),
    CONSTRAINT `DiscussionMessage_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionMessage_authorAccountId_fkey` FOREIGN KEY (`authorAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionMessageMention` (
    `messageId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `DiscussionMessageMention_pkey` PRIMARY KEY (`messageId`, `accountId`),
    CONSTRAINT `DiscussionMessageMention_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `DiscussionMessage` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionMessageMention_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionReadState` (
    `discussionId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `lastReadSeq` INTEGER NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,
    CONSTRAINT `DiscussionReadState_pkey` PRIMARY KEY (`discussionId`, `accountId`),
    CONSTRAINT `DiscussionReadState_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionReadState_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionAccountGrant` (
    `discussionId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `accessLevel` ENUM('view', 'edit', 'admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `DiscussionAccountGrant_pkey` PRIMARY KEY (`discussionId`, `accountId`),
    CONSTRAINT `DiscussionAccountGrant_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionAccountGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionAccountGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionTeamGrant` (
    `discussionId` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `accessLevel` ENUM('view', 'edit', 'admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `DiscussionTeamGrant_pkey` PRIMARY KEY (`discussionId`, `teamId`),
    CONSTRAINT `DiscussionTeamGrant_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionTeamGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionTeamGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionGroupGrant` (
    `discussionId` VARCHAR(191) NOT NULL,
    `teamGroupId` VARCHAR(191) NOT NULL,
    `accessLevel` ENUM('view', 'edit', 'admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `DiscussionGroupGrant_pkey` PRIMARY KEY (`discussionId`, `teamGroupId`),
    CONSTRAINT `DiscussionGroupGrant_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionGroupGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionKeyEnvelope` (
    `discussionId` VARCHAR(191) NOT NULL,
    `recipientAccountId` VARCHAR(191) NOT NULL,
    `encryptedDataKey` LONGBLOB NOT NULL,
    `recipientContentPublicKeyFingerprint` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    CONSTRAINT `DiscussionKeyEnvelope_pkey` PRIMARY KEY (`discussionId`, `recipientAccountId`),
    CONSTRAINT `DiscussionKeyEnvelope_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscussionParticipant` (
    `discussionId` VARCHAR(191) NOT NULL,
    `participantSlotId` VARCHAR(191) NOT NULL,
    `sessionId` VARCHAR(191),
    `modelLaunch` JSON,
    `createdByAccountId` VARCHAR(191),
    `removedAt` DATETIME(3),
    `answerPolicy` VARCHAR(191) NOT NULL DEFAULT 'when_addressed',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    CONSTRAINT `DiscussionParticipant_pkey` PRIMARY KEY (`discussionId`, `participantSlotId`),
    CONSTRAINT `DiscussionParticipant_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionParticipant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- UNION deduplicates the closure; each step adds an existing row at most once.
-- Derive the native recursion allowance from that finite source set, not an app cap.
SET @discussionMigrationPriorRecursionDepth = @@SESSION.cte_max_recursion_depth;
SET @discussionMigrationRecursionDepth = (SELECT COUNT(*) + 1 FROM `SessionDiscussion`);
SET SESSION cte_max_recursion_depth = @discussionMigrationRecursionDepth;
INSERT INTO `Discussion` (`id`, `ownerAccountId`, `encryptionMode`, `dataEncryptionKey`, `anchorV1`, `anchorSessionId`, `creationLocalId`, `creationEqualityEvidenceV1`, `createdByAccountId`, `titleContent`, `messageSeq`, `lastMessageAt`, `archivedAt`, `createdAt`, `updatedAt`)
WITH RECURSIVE `_DiscussionRetryNormalization` (`id`, `createdByAccountId`) AS (
    SELECT d.`id`, d.`createdByAccountId` FROM `SessionDiscussion` d
    INNER JOIN (
        SELECT `createdByAccountId`, `creationLocalId` FROM `SessionDiscussion`
        WHERE `createdByAccountId` IS NOT NULL
        GROUP BY `createdByAccountId`, `creationLocalId` HAVING COUNT(*) > 1
    ) collisions ON collisions.`createdByAccountId` = d.`createdByAccountId` AND collisions.`creationLocalId` = d.`creationLocalId`
    UNION
    SELECT d.`id`, d.`createdByAccountId` FROM `SessionDiscussion` d
    INNER JOIN `_DiscussionRetryNormalization` normalized
        ON d.`createdByAccountId` = normalized.`createdByAccountId` AND d.`creationLocalId` = normalized.`id`
)
SELECT d.`id`, COALESCE(d.`createdByAccountId`, s.`accountId`), a.`encryptionMode`,
    CASE WHEN s.`encryptionMode` = 'plain' AND a.`encryptionMode` = 'plain' AND JSON_UNQUOTE(json_extract(d.`titleContent`, '$.t')) = 'plain'
        AND NOT EXISTS (SELECT 1 FROM `SessionDiscussionMessage` m WHERE m.`discussionId` = d.`id` AND COALESCE(JSON_UNQUOTE(json_extract(m.`content`, '$.t')), '') <> 'plain')
        THEN CAST('{"t":"plain","v":null}' AS BINARY) ELSE CAST('' AS BINARY) END,
    json_object('kind', 'session', 'sessionId', d.`sessionId`), d.`sessionId`,
    CASE WHEN EXISTS (SELECT 1 FROM `_DiscussionRetryNormalization` normalized WHERE normalized.`id` = d.`id`) THEN d.`id` ELSE d.`creationLocalId` END,
    d.`creationEqualityEvidenceV1`, d.`createdByAccountId`, d.`titleContent`, d.`messageSeq`, d.`lastMessageAt`, d.`archivedAt`, d.`createdAt`, d.`updatedAt`
FROM `SessionDiscussion` d LEFT JOIN `Session` s ON s.`id` = d.`sessionId` LEFT JOIN `Account` a ON a.`id` = COALESCE(d.`createdByAccountId`, s.`accountId`);
SET SESSION cte_max_recursion_depth = @discussionMigrationPriorRecursionDepth;

INSERT INTO `DiscussionMessage` (`id`, `discussionId`, `localId`, `requestEqualityEvidenceV1`, `seq`, `authorAccountId`, `producerV1`, `content`, `createdAt`)
SELECT `id`, `discussionId`, `localId`, `requestEqualityEvidenceV1`, `seq`, `authorAccountId`, `producerV1`, `content`, `createdAt` FROM `SessionDiscussionMessage`;

INSERT INTO `DiscussionMessageMention` (`messageId`, `accountId`, `createdAt`)
SELECT `messageId`, `accountId`, `createdAt` FROM `SessionDiscussionMessageMention`;

INSERT INTO `DiscussionReadState` (`discussionId`, `accountId`, `lastReadSeq`, `updatedAt`)
SELECT `discussionId`, `accountId`, `lastReadSeq`, `updatedAt` FROM `SessionDiscussionReadState`;

-- Retain the original Session owner's management and direct recipients' access.
INSERT INTO `DiscussionAccountGrant` (`discussionId`, `accountId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT d.`id`, s.`accountId`, 'admin', d.`ownerAccountId`, d.`createdAt`
FROM `Discussion` d INNER JOIN `SessionDiscussion` old ON old.`id` = d.`id`
INNER JOIN `Session` s ON s.`id` = old.`sessionId`
WHERE s.`accountId` <> d.`ownerAccountId`;

INSERT INTO `DiscussionAccountGrant` (`discussionId`, `accountId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT d.`id`, share.`sharedWithUserId`, share.`accessLevel`, share.`sharedByUserId`, share.`createdAt`
FROM `Discussion` d INNER JOIN `SessionDiscussion` old ON old.`id` = d.`id`
INNER JOIN `Session` s ON s.`id` = old.`sessionId`
INNER JOIN `SessionShare` share ON share.`sessionId` = old.`sessionId`
WHERE share.`sharedWithUserId` <> d.`ownerAccountId` AND share.`sharedWithUserId` <> s.`accountId`;

CREATE UNIQUE INDEX `Discussion_createdByAccountId_creationLocalId_key` ON `Discussion` (`createdByAccountId`, `creationLocalId`);
CREATE INDEX `Discussion_ownerAccountId_archivedAt_lastMessageAt_id_idx` ON `Discussion` (`ownerAccountId`, `archivedAt`, `lastMessageAt`, `id`);
CREATE INDEX `Discussion_anchorSessionId_archivedAt_lastMessageAt_idx` ON `Discussion` (`anchorSessionId`, `archivedAt`, `lastMessageAt`);
CREATE UNIQUE INDEX `DiscussionMessage_discussionId_localId_key` ON `DiscussionMessage` (`discussionId`, `localId`);
CREATE UNIQUE INDEX `DiscussionMessage_discussionId_seq_key` ON `DiscussionMessage` (`discussionId`, `seq`);
CREATE INDEX `DiscussionMessage_discussionId_seq_idx` ON `DiscussionMessage` (`discussionId`, `seq`);
CREATE INDEX `DiscussionMessage_authorAccountId_createdAt_idx` ON `DiscussionMessage` (`authorAccountId`, `createdAt`);
CREATE INDEX `DiscussionMessageMention_accountId_createdAt_idx` ON `DiscussionMessageMention` (`accountId`, `createdAt`);
CREATE INDEX `DiscussionReadState_accountId_discussionId_idx` ON `DiscussionReadState` (`accountId`, `discussionId`);
CREATE INDEX `DiscussionAccountGrant_accountId_discussionId_idx` ON `DiscussionAccountGrant` (`accountId`, `discussionId`);
CREATE INDEX `DiscussionTeamGrant_teamId_discussionId_idx` ON `DiscussionTeamGrant` (`teamId`, `discussionId`);
CREATE INDEX `DiscussionGroupGrant_teamGroupId_discussionId_idx` ON `DiscussionGroupGrant` (`teamGroupId`, `discussionId`);
CREATE INDEX `DiscussionKeyEnvelope_recipientAccountId_discussionId_idx` ON `DiscussionKeyEnvelope` (`recipientAccountId`, `discussionId`);
CREATE INDEX `DiscussionParticipant_sessionId_discussionId_idx` ON `DiscussionParticipant` (`sessionId`, `discussionId`);
CREATE UNIQUE INDEX `DiscussionParticipant_discussionId_sessionId_key` ON `DiscussionParticipant` (`discussionId`, `sessionId`);

DROP TABLE `SessionDiscussionMessageMention`;
DROP TABLE `SessionDiscussionReadState`;
DROP TABLE `SessionDiscussionMessage`;
DROP TABLE `SessionDiscussion`;
-- ==== schema: MySQL catalog (20261018213000_merge_manager_follow_relation .. 20261018223000_autonomous_exchange_custody)
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_destinationSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceSessionId_fkey`;
ALTER TABLE `SessionReportsTo` DROP FOREIGN KEY `SessionReportsTo_leadSessionId_fkey`;
ALTER TABLE `SessionReportsTo` DROP FOREIGN KEY `SessionReportsTo_sessionId_fkey`;
DROP TABLE `SessionReportsTo`;
ALTER TABLE `Account` ADD `deliveryMutes` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `Session` ADD `deliveryMutes` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `SessionFollowEdge` DROP CHECK `SessionFollowEdge_deliveredTurn_pair_check`, DROP PRIMARY KEY, ADD `attachedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), ADD `managerSourceSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `relation` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'follower', ADD PRIMARY KEY (`destinationSessionId`,`sourceSessionId`,`relation`), ADD UNIQUE KEY `SessionFollowEdge_managerSourceSessionId_key` (`managerSourceSessionId`), ADD CONSTRAINT `SessionFollowEdge_deliveredTurn_pair_check` CHECK (((`deliveredTurnStatus` is null) or (`deliveredTurnId` is not null)));
ALTER TABLE `SessionMessage` ADD `acceptedTurnCounted` tinyint(1) NOT NULL DEFAULT '0', ADD `acceptedTurnId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `acceptedTurnKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `autonomousExchangeCause` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `autonomousExchangeRootLocalId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `autonomousExchangeRootSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `autonomousExchangeState` json DEFAULT NULL, ADD `replyDisposition` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `replyProgress` json DEFAULT NULL, ADD `replySourceSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `replySourceTurnId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `turnStartWitnessId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `SessionMessage_accepted_turn_idx` (`sessionId`,`acceptedTurnId`), ADD KEY `SessionMessage_exchange_root_idx` (`autonomousExchangeRootSessionId`,`autonomousExchangeRootLocalId`), ADD KEY `SessionMessage_reply_disposition_idx` (`sessionId`,`replyDisposition`,`localId`), ADD KEY `SessionMessage_reply_source_idx` (`replySourceSessionId`,`replySourceTurnId`);
ALTER TABLE `SessionPendingMessage` ADD `autonomousExchangeCause` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `autonomousExchangeRootLocalId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `autonomousExchangeRootSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `autonomousExchangeState` json DEFAULT NULL, ADD `replyDisposition` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `replyProgress` json DEFAULT NULL, ADD `replySourceSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `replySourceTurnId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `turnStartWitnessId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `SessionPendingMessage_exchange_root_idx` (`autonomousExchangeRootSessionId`,`autonomousExchangeRootLocalId`,`status`), ADD KEY `SessionPendingMessage_reply_disposition_idx` (`sessionId`,`replyDisposition`,`localId`), ADD KEY `SessionPendingMessage_reply_source_idx` (`replySourceSessionId`,`replySourceTurnId`);
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_destinationSessionId_fkey` FOREIGN KEY (`destinationSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceSessionId_fkey` FOREIGN KEY (`sourceSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER `SessionFollowEdge_manager_relation_insert` BEFORE INSERT ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
END;
CREATE TRIGGER `SessionFollowEdge_manager_relation_update` BEFORE UPDATE ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
END;
-- ==== kept: 20261018223000_session_input_reply_machine_recovery/migration.sql (verbatim)
ALTER TABLE `SessionMessage` ADD COLUMN `replyTargetMachineId` VARCHAR(191) NULL;
ALTER TABLE `SessionPendingMessage` ADD COLUMN `replyTargetMachineId` VARCHAR(191) NULL;
UPDATE `SessionMessage` SET `replyTargetMachineId` = JSON_UNQUOTE(JSON_EXTRACT(`inputAdmissionReceipt`, '$.admittedTarget.machineId'))
WHERE `replyProgress` IS NOT NULL AND JSON_UNQUOTE(JSON_EXTRACT(`inputAdmissionReceipt`, '$.issuer')) = 'authenticatedMachine';
UPDATE `SessionPendingMessage` SET `replyTargetMachineId` = JSON_UNQUOTE(JSON_EXTRACT(`inputAdmissionReceipt`, '$.admittedTarget.machineId'))
WHERE `replyProgress` IS NOT NULL AND JSON_UNQUOTE(JSON_EXTRACT(`inputAdmissionReceipt`, '$.issuer')) = 'authenticatedMachine';
CREATE INDEX `SessionMessage_reply_machine_idx` ON `SessionMessage`(`replyTargetMachineId`, `replyDisposition`, `sessionId`, `localId`);
CREATE INDEX `SessionPendingMessage_reply_machine_idx` ON `SessionPendingMessage`(`replyTargetMachineId`, `replyDisposition`, `sessionId`, `localId`);
-- ==== kept: 20261018230000_session_follow_source_identity/migration.sql (verbatim)
-- 191-character resource identity plus the longest domain prefix, discussion:.
ALTER TABLE `SessionFollowEdge` ADD COLUMN `sourceKey` VARCHAR(202) NULL, ADD COLUMN `sourceDiscussionId` VARCHAR(191) NULL;
UPDATE `SessionFollowEdge` SET `sourceKey` = CONCAT('session:', `sourceSessionId`);
ALTER TABLE `SessionFollowEdge`
    DROP PRIMARY KEY,
    MODIFY `sourceSessionId` VARCHAR(191) NULL,
    MODIFY `sourceKey` VARCHAR(202) NOT NULL,
    ADD PRIMARY KEY (`destinationSessionId`, `sourceKey`, `relation`),
    ADD UNIQUE INDEX `SessionFollowEdge_session_source_relation_key` (`destinationSessionId`, `sourceSessionId`, `relation`),
    ADD UNIQUE INDEX `SessionFollowEdge_discussion_source_relation_key` (`destinationSessionId`, `sourceDiscussionId`, `relation`),
    ADD INDEX `SessionFollowEdge_sourceDiscussionId_idx` (`sourceDiscussionId`),
    ADD CONSTRAINT `SessionFollowEdge_sourceDiscussionId_fkey` FOREIGN KEY (`sourceDiscussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- MySQL cannot CHECK cascading FK columns. Extend its existing provider-native enforcement.
DROP TRIGGER `SessionFollowEdge_manager_relation_insert`;
DROP TRIGGER `SessionFollowEdge_manager_relation_update`;
CREATE TRIGGER `SessionFollowEdge_source_identity_insert`
BEFORE INSERT ON `SessionFollowEdge`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`sourceSessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sourceSessionId`))
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`))) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source identity mismatch';
    END IF;
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`sourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
END;
CREATE TRIGGER `SessionFollowEdge_source_identity_update`
BEFORE UPDATE ON `SessionFollowEdge`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`sourceSessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sourceSessionId`))
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`))) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source identity mismatch';
    END IF;
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`sourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
END;
INSERT INTO `SessionFollowEdge` (`sourceKey`, `sourceDiscussionId`, `destinationSessionId`, `mode`, `deliveredTranscriptSeq`)
SELECT CONCAT('discussion:', d.`id`), d.`id`, p.`sessionId`, 'wake_on_human_change', d.`messageSeq`
FROM `DiscussionParticipant` p JOIN `Discussion` d ON d.`id` = p.`discussionId`
WHERE p.`sessionId` IS NOT NULL AND p.`removedAt` IS NULL;
-- ==== kept: 20261018233000_session_follow_policy/migration.sql (verbatim)
-- Preserve ordinary Follow intent once; new relations require an explicit policy.
ALTER TABLE `SessionFollowEdge` ADD COLUMN `policyJson` LONGTEXT NULL;
UPDATE `SessionFollowEdge` SET `policyJson` = CASE WHEN `relation` = 'manager' OR `sourceDiscussionId` IS NOT NULL THEN '{"preset":"important"}'
    WHEN `mode` = 'wake_on_human_change' THEN '{"preset":"custom","events":{"needs_you":{"decision":{"delivery":"quiet"},"approval":{"delivery":"quiet"},"blocked":{"delivery":"quiet"}},"finished":{"delivery":"quiet"},"failed_or_stopped":{"delivery":"quiet"},"stalled":{"delivery":"quiet"},"update_posted":{"delivery":"quiet"},"person_wrote":{"delivery":"interrupt"},"goal_changed":{"delivery":"quiet"},"message":{"delivery":"quiet"}}}'
    ELSE '{"preset":"custom","events":{"needs_you":{"decision":{"delivery":"quiet"},"approval":{"delivery":"quiet"},"blocked":{"delivery":"quiet"}},"finished":{"delivery":"quiet"},"failed_or_stopped":{"delivery":"quiet"},"stalled":{"delivery":"quiet"},"update_posted":{"delivery":"quiet"},"person_wrote":{"delivery":"quiet"},"goal_changed":{"delivery":"quiet"},"message":{"delivery":"quiet"}}}' END;
ALTER TABLE `SessionFollowEdge` MODIFY `policyJson` LONGTEXT NOT NULL, DROP COLUMN `mode`;
-- ==== schema: MySQL catalog (20261019001000_session_discussion_origin .. 20261019020000_follow_accepted_original)
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_destinationSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceDiscussionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceSessionId_fkey`;
ALTER TABLE `DiscussionMessage` ADD `docEditProposalDispositionV1` json DEFAULT NULL;
ALTER TABLE `Session` ADD `originDiscussionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `originDiscussionParticipantSlotId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `SessionFollowEdge` MODIFY COLUMN `deliveredTurnStatus` enum('completed','failed','cancelled','waiting') COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `SessionMessage` ADD `acceptedFollowOriginalKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `SessionMessage_accepted_follow_original_idx` (`sessionId`,`acceptedFollowOriginalKey`);
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_destinationSessionId_fkey` FOREIGN KEY (`destinationSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceDiscussionId_fkey` FOREIGN KEY (`sourceDiscussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceSessionId_fkey` FOREIGN KEY (`sourceSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261019120000_discussion_typed_account_mentions/migration.sql (verbatim)
-- Ordered window aggregation preserves every part and avoids GROUP_CONCAT's
-- truncation boundary. Only retired plaintext Account mentions are rewritten.
WITH parts AS (
    SELECT message.`id`, ordinal.position,
        JSON_EXTRACT(message.`content`, CONCAT('$.v.parts[', ordinal.position - 1, ']')) AS part
    FROM `DiscussionMessage` AS message
    JOIN JSON_TABLE(CASE
        WHEN JSON_UNQUOTE(JSON_EXTRACT(message.`content`, '$.t')) = 'plain'
            AND JSON_EXTRACT(message.`content`, '$.v.v') = CAST('1' AS JSON)
            AND JSON_TYPE(JSON_EXTRACT(message.`content`, '$.v.parts')) = 'ARRAY'
        THEN JSON_EXTRACT(message.`content`, '$.v.parts') ELSE JSON_ARRAY() END,
        '$[*]' COLUMNS (position FOR ORDINALITY)) AS ordinal
), classified AS (
    SELECT *, JSON_UNQUOTE(JSON_EXTRACT(part, '$.t')) = 'mention'
        AND JSON_TYPE(JSON_EXTRACT(part, '$.accountId')) = 'STRING'
        AND JSON_CONTAINS_PATH(part, 'one', '$.participant') = 0 AS legacy
    FROM parts
), converted AS (
    SELECT `id`, ROW_NUMBER() OVER (PARTITION BY `id` ORDER BY position) AS row_number_in_message,
        MAX(legacy) OVER (PARTITION BY `id`) AS has_legacy,
        JSON_ARRAYAGG(CAST(CASE WHEN legacy THEN
            JSON_SET(JSON_REMOVE(part, '$.accountId'), '$.participant',
                JSON_OBJECT('kind', 'account', 'accountId', JSON_EXTRACT(part, '$.accountId')))
            ELSE part END AS JSON)) OVER (PARTITION BY `id` ORDER BY position
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS value
    FROM classified
)
UPDATE `DiscussionMessage` AS message JOIN converted ON message.`id` = converted.`id`
SET message.`content` = JSON_SET(message.`content`, '$.v.parts', converted.value)
WHERE converted.row_number_in_message = 1 AND converted.has_legacy = 1;
-- ==== schema: MySQL catalog (20261019150000_account_follow_generic_sources .. 20261021045500_personal_run_permission_progress)
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_accountId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sessionId_fkey`;
DROP TRIGGER `SessionFollowEdge_source_identity_insert`;
DROP TRIGGER `SessionFollowEdge_source_identity_update`;
ALTER TABLE `AccountSessionFollow` DROP PRIMARY KEY, ADD `deliveredDiscussionSeq` int DEFAULT NULL, ADD `deliveredExecutionRunPermissionKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `deliveredExecutionRunTerminalEventId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `deliveredWorkflowRunRevision` int DEFAULT NULL, ADD `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL, MODIFY COLUMN `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceDiscussionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceExecutionRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceExecutionRunSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceKey` varchar(202) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceWorkflowRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `AccountSessionFollow_accountId_sessionId_key` (`accountId`,`sessionId`), ADD UNIQUE KEY `AccountSessionFollow_accountId_sourceKey_key` (`accountId`,`sourceKey`), ADD KEY `AccountSessionFollow_sourceDiscussionId_idx` (`sourceDiscussionId`), ADD KEY `AccountSessionFollow_sourceExecutionRunSessionId_idx` (`sourceExecutionRunSessionId`), ADD KEY `AccountSessionFollow_sourceWorkflowRunId_idx` (`sourceWorkflowRunId`), ADD PRIMARY KEY (`id`);
ALTER TABLE `Artifact` ADD `kind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Artifact_accountId_kind_idx` (`accountId`,`kind`);
ALTER TABLE `SessionFollowEdge` ADD `deliveredExecutionRunTerminalEventId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `deliveredWorkflowRunRevision` int DEFAULT NULL, ADD `sourceExecutionRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceExecutionRunSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceWorkflowRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `SessionFollowEdge_executionRunSource_idx` (`sourceExecutionRunSessionId`,`sourceExecutionRunId`), ADD KEY `SessionFollowEdge_sourceWorkflowRunId_idx` (`sourceWorkflowRunId`);
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceDiscussionId_fkey` FOREIGN KEY (`sourceDiscussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceWorkflowRunId_fkey` FOREIGN KEY (`sourceWorkflowRunId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceWorkflowRunId_fkey` FOREIGN KEY (`sourceWorkflowRunId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER `AccountSessionFollow_source_identity_insert` BEFORE INSERT ON `AccountSessionFollow` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND (NEW.`sourceKey` IS NULL OR BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sessionId`))
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source identity mismatch'; END IF;
    IF (NEW.`deliveredDiscussionSeq` IS NOT NULL AND NEW.`deliveredDiscussionSeq` < 0)
        OR (NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source progress invalid';
    END IF;
END;
CREATE TRIGGER `AccountSessionFollow_source_identity_update` BEFORE UPDATE ON `AccountSessionFollow` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND (NEW.`sourceKey` IS NULL OR BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sessionId`))
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source identity mismatch'; END IF;
    IF (NEW.`deliveredDiscussionSeq` IS NOT NULL AND NEW.`deliveredDiscussionSeq` < 0)
        OR (NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source progress invalid';
    END IF;
END;
CREATE TRIGGER `SessionFollowEdge_source_identity_insert` BEFORE INSERT ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sourceSessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sourceSessionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:' AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:' AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source identity mismatch'; END IF;
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`sourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
    IF NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge workflow progress invalid';
    END IF;
END;
CREATE TRIGGER `SessionFollowEdge_source_identity_update` BEFORE UPDATE ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sourceSessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sourceSessionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:' AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:' AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source identity mismatch'; END IF;
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`sourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
    IF NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge workflow progress invalid';
    END IF;
END;
-- ==== kept: 20261021120000_account_username_intent_and_release/migration.sql (verbatim)
ALTER TABLE `Account`
ADD COLUMN `usernameAutoFillEnabled` BOOLEAN NOT NULL DEFAULT true;

UPDATE `Account`
SET `usernameAutoFillEnabled` = false
WHERE `username` IS NOT NULL;

CREATE TABLE `ReleasedUsername` (
    `username` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`username`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- ==== schema: MySQL catalog (20261021120000_add_account_public_profile .. 20261024231000_add_session_managed_birth)
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_accountId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceDiscussionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceExecutionRunSessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceWorkflowRunId_fkey`;
DROP TRIGGER `AccountSessionFollow_source_identity_insert`;
DROP TRIGGER `AccountSessionFollow_source_identity_update`;
DROP TRIGGER `SessionFollowEdge_source_identity_insert`;
DROP TRIGGER `SessionFollowEdge_source_identity_update`;
CREATE TABLE `AccountPublicProfile` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'draft',
  `policyJson` longtext COLLATE utf8mb4_unicode_ci,
  `metadataJson` longtext COLLATE utf8mb4_unicode_ci,
  `queryJson` longtext COLLATE utf8mb4_unicode_ci,
  `snapshotJson` longtext COLLATE utf8mb4_unicode_ci,
  `layoutJson` longtext COLLATE utf8mb4_unicode_ci,
  `appearanceJson` longtext COLLATE utf8mb4_unicode_ci,
  `updatedAt` datetime(3) NOT NULL,
  `publishedAt` datetime(3) DEFAULT NULL,
  `removedAt` datetime(3) DEFAULT NULL,
  `removedByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `removalReason` longtext COLLATE utf8mb4_unicode_ci,
  PRIMARY KEY (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `Deployment` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `environmentId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `targetLinkId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `operation` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `requestKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `requestedByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `actionOperationId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `predecessorDeploymentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `rollbackOfDeploymentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approvalId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `cancelRequestedAt` datetime(3) DEFAULT NULL,
  `contentArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `contentHeaderVersion` int NOT NULL,
  `contentBodyVersion` int NOT NULL,
  `requestedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `startedAt` datetime(3) DEFAULT NULL,
  `settledAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `Deployment_environmentId_requestKey_key` (`environmentId`,`requestKey`),
  KEY `Deployment_environmentId_requestedAt_id_idx` (`environmentId`,`requestedAt`,`id`),
  KEY `Deployment_environmentId_state_id_idx` (`environmentId`,`state`,`id`),
  KEY `Deployment_actionOperationId_idx` (`actionOperationId`),
  KEY `Deployment_targetLinkId_fkey` (`targetLinkId`),
  KEY `Deployment_requestedByAccountId_fkey` (`requestedByAccountId`),
  KEY `Deployment_predecessorDeploymentId_fkey` (`predecessorDeploymentId`),
  KEY `Deployment_rollbackOfDeploymentId_fkey` (`rollbackOfDeploymentId`),
  KEY `Deployment_contentArtifactId_fkey` (`contentArtifactId`),
  CONSTRAINT `Deployment_values_check` CHECK (((`revision` >= 1) and (`contentHeaderVersion` >= 1) and (`contentBodyVersion` >= 1) and (`operation` in (_utf8mb4'deploy',_utf8mb4'rollback',_utf8mb4'promote',_utf8mb4'teardown')) and (`state` in (_utf8mb4'queued',_utf8mb4'waitingApproval',_utf8mb4'running',_utf8mb4'running_unverified',_utf8mb4'succeeded',_utf8mb4'failed',_utf8mb4'cancelled',_utf8mb4'outcome_unknown'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `DeploymentEnvironment` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `projectSourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `protection` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `purpose` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `deployerMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `controllerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `buildMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `runtimeTargetLinkId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contentArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `contentHeaderVersion` int NOT NULL,
  `contentBodyVersion` int NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `deletedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `DeploymentEnvironment_runtimeTargetLinkId_key` (`runtimeTargetLinkId`),
  KEY `DeploymentEnvironment_projectSourceId_deletedAt_id_idx` (`projectSourceId`,`deletedAt`,`id`),
  KEY `DeploymentEnvironment_controllerMachineId_deletedAt_id_idx` (`controllerMachineId`,`deletedAt`,`id`),
  KEY `DeploymentEnvironment_buildMachineId_deletedAt_id_idx` (`buildMachineId`,`deletedAt`,`id`),
  KEY `DeploymentEnvironment_createdByAccountId_fkey` (`createdByAccountId`),
  KEY `DeploymentEnvironment_contentArtifactId_fkey` (`contentArtifactId`),
  CONSTRAINT `DeploymentEnvironment_values_check` CHECK (((`revision` >= 1) and (`contentHeaderVersion` >= 1) and (`contentBodyVersion` >= 1) and (`protection` in (_utf8mb4'production',_utf8mb4'nonProduction')) and (`purpose` in (_utf8mb4'standard',_utf8mb4'preview')) and (`deployerMode` in (_utf8mb4'managers',_utf8mb4'members',_utf8mb4'chosen'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `DeploymentTargetLink` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `environmentId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `role` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sourceKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `hostTargetId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `targetKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `activeDeploymentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contentArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `contentHeaderVersion` int NOT NULL,
  `contentBodyVersion` int NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `deletedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `DeploymentTargetLink_environmentId_role_deletedAt_id_idx` (`environmentId`,`role`,`deletedAt`,`id`),
  KEY `DeploymentTargetLink_activeDeploymentId_fkey` (`activeDeploymentId`),
  KEY `DeploymentTargetLink_contentArtifactId_fkey` (`contentArtifactId`),
  KEY `DeploymentTargetLink_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `DeploymentTargetLink_values_check` CHECK (((`revision` >= 1) and (`contentHeaderVersion` >= 1) and (`contentBodyVersion` >= 1) and (`role` = _utf8mb4'runtime') and (`sourceKind` = _utf8mb4'host') and (`targetKind` = _utf8mb4'ownServer') and (`state` in (_utf8mb4'none',_utf8mb4'configured',_utf8mb4'provisioned',_utf8mb4'deployed'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `DeploymentTargetLinkMachine` (
  `targetLinkId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `position` int NOT NULL,
  `installationId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`targetLinkId`,`machineId`),
  UNIQUE KEY `DeploymentTargetLinkMachine_targetLinkId_position_key` (`targetLinkId`,`position`),
  KEY `DeploymentTargetLinkMachine_machineId_targetLinkId_idx` (`machineId`,`targetLinkId`),
  CONSTRAINT `DeploymentTargetLinkMachine_values_check` CHECK (((`position` >= 0) and (`state` in (_utf8mb4'joining',_utf8mb4'active'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `DiscussionAttachment` (
  `blobId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `messageId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `storageKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptionMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `storedSizeBytes` bigint NOT NULL,
  PRIMARY KEY (`blobId`),
  UNIQUE KEY `DiscussionAttachment_storageKey_key` (`storageKey`),
  KEY `DiscussionAttachment_messageId_idx` (`messageId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AccountSessionFollow` DROP COLUMN `notificationLevel`, ADD `sourceExecutionRunMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AccountSessionFollow_sourceExecutionRunMachineId_idx` (`sourceExecutionRunMachineId`);
ALTER TABLE `AutomationRun` ADD `attentionSeenFailureAt` datetime(3) DEFAULT NULL;
ALTER TABLE `Discussion` ADD `settingsV1` json DEFAULT NULL;
ALTER TABLE `Session` ADD `managedCreationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `projectKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Session_account_managed_creation_idx` (`accountId`,`managedCreationId`), ADD KEY `Session_managedCreationId_fkey` (`managedCreationId`);
ALTER TABLE `SessionFollowEdge` ADD `sourceExecutionRunMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `SessionFollowEdge_executionRunMachineSource_idx` (`sourceExecutionRunMachineId`,`sourceExecutionRunId`);
ALTER TABLE `AccountPublicProfile` ADD CONSTRAINT `AccountPublicProfile_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceDiscussionId_fkey` FOREIGN KEY (`sourceDiscussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceExecutionRunMachineId_fkey` FOREIGN KEY (`sourceExecutionRunMachineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceWorkflowRunId_fkey` FOREIGN KEY (`sourceWorkflowRunId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_predecessorDeploymentId_fkey` FOREIGN KEY (`predecessorDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_requestedByAccountId_fkey` FOREIGN KEY (`requestedByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_rollbackOfDeploymentId_fkey` FOREIGN KEY (`rollbackOfDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_buildMachineId_fkey` FOREIGN KEY (`buildMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_controllerMachineId_fkey` FOREIGN KEY (`controllerMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_projectSourceId_fkey` FOREIGN KEY (`projectSourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_runtimeTargetLinkId_fkey` FOREIGN KEY (`runtimeTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_activeDeploymentId_fkey` FOREIGN KEY (`activeDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLinkMachine` ADD CONSTRAINT `DeploymentTargetLinkMachine_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLinkMachine` ADD CONSTRAINT `DeploymentTargetLinkMachine_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DiscussionAttachment` ADD CONSTRAINT `DiscussionAttachment_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `DiscussionMessage` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceExecutionRunMachineId_fkey` FOREIGN KEY (`sourceExecutionRunMachineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER `AccountSessionFollow_source_identity_insert` BEFORE INSERT ON `AccountSessionFollow` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND (NEW.`sourceKey` IS NULL OR BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sessionId`))
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND ((NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunMachineId` IS NULL) OR (NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NOT NULL)) AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source identity mismatch'; END IF;
    IF (NEW.`deliveredDiscussionSeq` IS NOT NULL AND NEW.`deliveredDiscussionSeq` < 0)
        OR (NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source progress invalid';
    END IF;
END;
CREATE TRIGGER `AccountSessionFollow_source_identity_update` BEFORE UPDATE ON `AccountSessionFollow` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND (NEW.`sourceKey` IS NULL OR BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sessionId`))
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND ((NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunMachineId` IS NULL) OR (NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NOT NULL)) AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND NEW.`sourceKey` IS NOT NULL AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:'
            AND NEW.`deliveredDiscussionSeq` IS NULL AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source identity mismatch'; END IF;
    IF (NEW.`deliveredDiscussionSeq` IS NOT NULL AND NEW.`deliveredDiscussionSeq` < 0)
        OR (NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AccountSessionFollow source progress invalid';
    END IF;
END;
CREATE TRIGGER `SessionFollowEdge_source_identity_insert` BEFORE INSERT ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sourceSessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sourceSessionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND ((NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunMachineId` IS NULL) OR (NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NOT NULL)) AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:' AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:' AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source identity mismatch'; END IF;
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`sourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
    IF NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge workflow progress invalid';
    END IF;
END;
CREATE TRIGGER `SessionFollowEdge_source_identity_update` BEFORE UPDATE ON `SessionFollowEdge` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`sourceSessionId` IS NOT NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('session:', NEW.`sourceSessionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NOT NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY NEW.`sourceKey` = BINARY CONCAT('discussion:', NEW.`sourceDiscussionId`)
            AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND ((NEW.`sourceExecutionRunSessionId` IS NOT NULL AND NEW.`sourceExecutionRunMachineId` IS NULL) OR (NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NOT NULL)) AND NEW.`sourceExecutionRunId` IS NOT NULL AND NEW.`sourceWorkflowRunId` IS NULL
            AND BINARY LEFT(NEW.`sourceKey`, 14) = BINARY 'execution_run:' AND NEW.`deliveredWorkflowRunRevision` IS NULL)
        OR (NEW.`sourceSessionId` IS NULL AND NEW.`sourceDiscussionId` IS NULL AND NEW.`sourceExecutionRunSessionId` IS NULL AND NEW.`sourceExecutionRunMachineId` IS NULL AND NEW.`sourceExecutionRunId` IS NULL AND NEW.`sourceWorkflowRunId` IS NOT NULL
            AND BINARY LEFT(NEW.`sourceKey`, 13) = BINARY 'workflow_run:' AND NEW.`deliveredExecutionRunTerminalEventId` IS NULL)
    ) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge source identity mismatch'; END IF;
    IF NOT ((NEW.`relation` = 'manager' AND NEW.`sourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` IS NOT NULL AND NEW.`managerSourceSessionId` = NEW.`sourceSessionId`)
        OR (NEW.`relation` = 'follower' AND NEW.`managerSourceSessionId` IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge manager relation identity mismatch';
    END IF;
    IF NEW.`deliveredWorkflowRunRevision` IS NOT NULL AND NEW.`deliveredWorkflowRunRevision` < 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionFollowEdge workflow progress invalid';
    END IF;
END;
-- ==== kept: 20261025073000_discussion_list_summaries/migration.sql (verbatim)
ALTER TABLE `Discussion` ADD COLUMN `roundOutcomeV1` JSON NULL,
    ADD COLUMN `openCommentCount` INTEGER NOT NULL DEFAULT 0;

UPDATE `Discussion` d SET `openCommentCount` = (
    SELECT COUNT(*) FROM `DiscussionMessage` m
    WHERE m.`discussionId` = d.`id` AND JSON_UNQUOTE(JSON_EXTRACT(m.`replyTargetV1`, '$.kind')) = 'doc_passage'
        AND JSON_UNQUOTE(JSON_EXTRACT(m.`replyTargetV1`, '$.doc.ref.artifactId')) = JSON_UNQUOTE(JSON_EXTRACT(d.`anchorV1`, '$.doc.ref.artifactId'))
) WHERE JSON_UNQUOTE(JSON_EXTRACT(d.`anchorV1`, '$.kind')) = 'doc';
-- ==== schema: MySQL catalog (20261025090000_artifact_approval_query_hints .. 20261025125000_qualify_automation_catalog_status_machine)
ALTER TABLE `AutomationEventSourceCatalogStatus` DROP FOREIGN KEY `AutomationEventSourceCatalogStatus_accountId_fkey`;
ALTER TABLE `Artifact` ADD `approvalSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `approvalState` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Artifact_accountId_approvalSessionId_updatedAt_id_idx` (`accountId`,`approvalSessionId`,`updatedAt`,`id`), ADD KEY `Artifact_accountId_kind_approvalState_updatedAt_id_idx` (`accountId`,`kind`,`approvalState`,`updatedAt`,`id`);
ALTER TABLE `AutomationEventSourceCatalogStatus` DROP PRIMARY KEY, ADD PRIMARY KEY (`accountId`,`eventPluginId`,`reporterMachineId`,`reporterMaterializationId`,`scopeKey`);
ALTER TABLE `AutomationRun` ADD `managedCreationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AutomationRun_account_managed_creation_idx` (`accountId`,`managedCreationId`), ADD KEY `AutomationRun_managedCreationId_fkey` (`managedCreationId`);
ALTER TABLE `AutomationEventSourceCatalogStatus` ADD CONSTRAINT `AutomationEventSourceCatalogStatus_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20261026111000_automation_managed_target/migration.sql (verbatim)
ALTER TABLE `Automation` ADD COLUMN `managedTargetHomeId` VARCHAR(191) NULL;
ALTER TABLE `Automation` ADD COLUMN `managedTargetManagedId` VARCHAR(191) NULL;
ALTER TABLE `Automation` ADD COLUMN `managedTargetIndexed` BOOLEAN NOT NULL DEFAULT false;
-- Legacy Session targets and the exact canonical observation-only marker cannot execute a managed Workflow action.
UPDATE `Automation` SET `managedTargetIndexed` = true WHERE `targetType` IS NOT NULL
    OR BINARY `templateCiphertext` = BINARY CONCAT('{"kind":"observationOnly","templateVersion":', CAST(`templateVersion` AS CHAR), '}');
CREATE INDEX `Automation_account_managed_target_idx` ON `Automation`(`accountId`, `deletedAt`, `managedTargetIndexed`, `managedTargetHomeId`, `managedTargetManagedId`);
CREATE INDEX `Automation_account_managed_unknown_idx` ON `Automation`(`accountId`, `deletedAt`, `managedTargetIndexed`, `updatedAt`, `id`);
-- ==== schema: MySQL catalog (20261026172000_rename_machine_setup_columns .. 20261111090000_home_session_defaults)
ALTER TABLE `AutomationEventSourceStatus` DROP FOREIGN KEY `AutomationEventSourceStatus_triggerId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_managedCreationId_fkey`;
ALTER TABLE `AutomationTrigger` DROP FOREIGN KEY `AutomationTrigger_automationId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_targetLinkId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_projectSourceId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_runtimeTargetLinkId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_activeDeploymentId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_contentArtifactId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_createdByAccountId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_environmentId_fkey`;
ALTER TABLE `DeploymentTargetLinkMachine` DROP FOREIGN KEY `DeploymentTargetLinkMachine_targetLinkId_fkey`;
ALTER TABLE `ManagedMachine` DROP FOREIGN KEY `ManagedMachine_custodianAccountId_fkey`;
ALTER TABLE `ManagedMachine` DROP FOREIGN KEY `ManagedMachine_enrolledMachineId_fkey`;
ALTER TABLE `ManagedMachinePreset` DROP FOREIGN KEY `ManagedMachinePreset_custodianAccountId_fkey`;
ALTER TABLE `ManagedMachinePreset` DROP FOREIGN KEY `ManagedMachinePreset_teamId_fkey`;
ALTER TABLE `PluginCollectionCandidatePreparationStage` DROP FOREIGN KEY `PCCPS_source_row_fk`;
ALTER TABLE `PluginCollectionProjection` DROP FOREIGN KEY `PluginCollectionProjection_rowDbId_fkey`;
ALTER TABLE `PluginCollectionRelation` DROP FOREIGN KEY `PluginCollectionRelation_sourceRowDbId_fkey`;
ALTER TABLE `PluginCollectionRow` DROP FOREIGN KEY `PluginCollectionRow_accountId_fkey`;
ALTER TABLE `PluginCollectionRow` DROP FOREIGN KEY `PluginCollectionRow_contractId_fkey`;
ALTER TABLE `PluginWebhookDelivery` DROP FOREIGN KEY `PluginWebhookDelivery_endpointId_fkey`;
ALTER TABLE `PluginWebhookEndpoint` DROP FOREIGN KEY `PluginWebhookEndpoint_accountId_fkey`;
ALTER TABLE `PluginWebhookEndpoint` DROP FOREIGN KEY `PluginWebhookEndpoint_routeId_fkey`;
ALTER TABLE `PluginWebhookEndpointOperation` DROP FOREIGN KEY `PluginWebhookEndpointOperation_endpointId_fkey`;
ALTER TABLE `PluginWebhookRoute` DROP FOREIGN KEY `PluginWebhookRoute_accountEndpointId_fkey`;
ALTER TABLE `ProjectSource` DROP FOREIGN KEY `ProjectSource_createdByAccountId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_managedCreationId_fkey`;
ALTER TABLE `SessionTeamCredentialBinding` DROP FOREIGN KEY `SessionTeamCredentialBinding_resourceId_fkey`;
ALTER TABLE `TeamCredentialActivityEvent` DROP FOREIGN KEY `TeamCredentialActivityEvent_actorAccountId_fkey`;
ALTER TABLE `TeamCredentialActivityEvent` DROP FOREIGN KEY `TeamCredentialActivityEvent_teamId_fkey`;
ALTER TABLE `TeamCredentialExternalApiKey` DROP FOREIGN KEY `TeamCredentialExternalApiKey_resourceId_fkey`;
ALTER TABLE `TeamCredentialGroupGrant` DROP FOREIGN KEY `TeamCredentialGroupGrant_resourceId_fkey`;
ALTER TABLE `TeamCredentialMemberGrant` DROP FOREIGN KEY `TeamCredentialMemberGrant_resourceId_fkey`;
ALTER TABLE `TeamCredentialRecipientMaterial` DROP FOREIGN KEY `TeamCredentialRecipientMaterial_resourceId_fkey`;
ALTER TABLE `TeamCredentialResource` DROP FOREIGN KEY `TeamCredentialResource_brokerMachineId_fkey`;
ALTER TABLE `TeamCredentialResource` DROP FOREIGN KEY `TeamCredentialResource_brokerPoolId_fkey`;
ALTER TABLE `TeamCredentialResource` DROP FOREIGN KEY `TeamCredentialResource_custodianAccountId_fkey`;
ALTER TABLE `TeamCredentialResource` DROP FOREIGN KEY `TeamCredentialResource_teamId_fkey`;
ALTER TABLE `TeamCredentialUsageLimit` DROP FOREIGN KEY `TeamCredentialUsageLimit_resourceId_fkey`;
ALTER TABLE `UsageEvent` DROP FOREIGN KEY `UsageEvent_accountId_fkey`;
ALTER TABLE `UsageEvent` DROP FOREIGN KEY `UsageEvent_sessionId_fkey`;
ALTER TABLE `UsageEventTeamCredentialGroupAttribution` DROP FOREIGN KEY `UsageEventTeamCredentialGroupAttribution_usageEventId_fkey`;
CREATE TABLE `ArtifactSignedInLink` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByUserId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `tokenHash` varbinary(32) NOT NULL,
  `encryptedDataKey` longblob,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`artifactId`),
  UNIQUE KEY `ArtifactSignedInLink_tokenHash_key` (`tokenHash`),
  KEY `ArtifactSignedInLink_createdByUserId_fkey` (`createdByUserId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactTemplateAcceptedVersion` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `copyId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `acceptedVersion` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `reportedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`artifactId`,`recipientAccountId`,`copyId`),
  KEY `ArtifactTemplateAcceptedVersion_recipientAccountId_fkey` (`recipientAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `DeploymentDomain` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `environmentId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `targetLinkId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `capturedPlacements` json DEFAULT NULL,
  `contentArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `contentHeaderVersion` int NOT NULL,
  `contentBodyVersion` int NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `observedAt` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  `deletedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `DeploymentDomain_environmentId_deletedAt_id_idx` (`environmentId`,`deletedAt`,`id`),
  KEY `DeploymentDomain_environmentId_state_id_idx` (`environmentId`,`state`,`id`),
  KEY `DeploymentDomain_targetLinkId_fkey` (`targetLinkId`),
  KEY `DeploymentDomain_contentArtifactId_fkey` (`contentArtifactId`),
  KEY `DeploymentDomain_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `DeploymentDomain_values_check` CHECK (((`revision` >= 1) and (`contentHeaderVersion` >= 1) and (`contentBodyVersion` >= 1) and (`state` in (_utf8mb4'pending',_utf8mb4'applying',_utf8mb4'active',_utf8mb4'warning',_utf8mb4'failed',_utf8mb4'removing'))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `DeploymentEnvironmentDeployer` (
  `environmentId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `principalKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `principalId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`environmentId`,`principalKind`,`principalId`),
  KEY `DeploymentEnvironmentDeployer_createdByAccountId_fkey` (`createdByAccountId`),
  CONSTRAINT `DeploymentEnvironmentDeployer_values_check` CHECK ((`principalKind` in (_utf8mb4'account',_utf8mb4'teamGroup')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MachineSecretGrant` (
  `subjectKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `installationId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `environmentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `resourceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `resourceRevision` int DEFAULT NULL,
  `phase` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `name` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `providerPluginId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `providerLocalId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `connectorId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contentEnvelope` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`subjectKey`),
  KEY `MSG_environment_installation_idx` (`environmentId`,`machineId`,`installationId`),
  KEY `MSG_installation_idx` (`machineId`,`installationId`),
  KEY `MSG_resource_idx` (`resourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionAccountGrant` (
  `rowDbId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`rowDbId`,`accountId`),
  KEY `PluginCollectionAccountGrant_accountId_rowDbId_idx` (`accountId`,`rowDbId`),
  KEY `PluginCollectionAccountGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionContractUsage` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `contractId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rows` bigint NOT NULL DEFAULT '0',
  PRIMARY KEY (`accountId`,`contractId`),
  KEY `PluginCollectionContractUsage_contractId_fkey` (`contractId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionGroupGrant` (
  `rowDbId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`rowDbId`,`teamGroupId`),
  KEY `PluginCollectionGroupGrant_teamGroupId_rowDbId_idx` (`teamGroupId`,`rowDbId`),
  KEY `PluginCollectionGroupGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionKeyEnvelope` (
  `rowDbId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptedDataKey` longblob NOT NULL,
  `recipientContentPublicKeyFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`rowDbId`,`recipientAccountId`),
  KEY `PluginCollectionKeyEnvelope_recipientAccountId_rowDbId_idx` (`recipientAccountId`,`rowDbId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionTeamGrant` (
  `rowDbId` varchar(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`rowDbId`,`teamId`),
  KEY `PluginCollectionTeamGrant_teamId_rowDbId_idx` (`teamId`,`rowDbId`),
  KEY `PluginCollectionTeamGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PluginCollectionUsage` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `collectionId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `rows` bigint NOT NULL DEFAULT '0',
  `encodedBytes` bigint NOT NULL DEFAULT '0',
  PRIMARY KEY (`accountId`,`pluginId`,`collectionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ProjectDeploymentDefaults` (
  `projectSourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `contentArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contentHeaderVersion` int DEFAULT NULL,
  `contentBodyVersion` int DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`projectSourceId`),
  KEY `ProjectDeploymentDefaults_contentArtifactId_idx` (`contentArtifactId`),
  CONSTRAINT `ProjectDeploymentDefaults_content_check` CHECK ((((`contentHeaderVersion` is null) and (`contentBodyVersion` is null)) or ((`contentHeaderVersion` is not null) and (`contentBodyVersion` is not null) and (`contentHeaderVersion` > 0) and (`contentBodyVersion` > 0))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TaskAccountGrant` (
  `taskId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`taskId`,`accountId`),
  KEY `TaskAccountGrant_accountId_taskId_idx` (`accountId`,`taskId`),
  KEY `TaskAccountGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TaskGroupGrant` (
  `taskId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`taskId`,`teamGroupId`),
  KEY `TaskGroupGrant_teamGroupId_taskId_idx` (`teamGroupId`,`taskId`),
  KEY `TaskGroupGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TaskKeyEnvelope` (
  `taskId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recipientAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptedDataKey` longblob NOT NULL,
  `recipientContentPublicKeyFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`taskId`,`recipientAccountId`),
  KEY `TaskKeyEnvelope_recipientAccountId_taskId_idx` (`recipientAccountId`,`taskId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TaskTeamGrant` (
  `taskId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accessLevel` enum('view','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`taskId`,`teamId`),
  KEY `TaskTeamGrant_teamId_taskId_idx` (`teamId`,`taskId`),
  KEY `TaskTeamGrant_createdByAccountId_fkey` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `UsageAccountingProjection` (
  `recordKey` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subjectHash` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `itemKey` varchar(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `observedAtMs` bigint NOT NULL,
  `validFromMs` bigint NOT NULL,
  `validUntilMs` bigint DEFAULT NULL,
  `ordinal` int DEFAULT NULL,
  `payload` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`recordKey`),
  KEY `UsageAccountingProjection_accountId_kind_observedAtMs_idx` (`accountId`,`kind`,`observedAtMs`),
  KEY `UsageAccountingProjection_accountId_kind_subjectHash_idx` (`accountId`,`kind`,`subjectHash`),
  KEY `UsageAccountingProjection_accountId_kind_sessionId_idx` (`accountId`,`kind`,`sessionId`),
  KEY `UsageAccountingProjection_accountId_kind_itemKey_idx` (`accountId`,`kind`,`itemKey`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `pluginCollectionEncodedBytes` bigint NOT NULL DEFAULT '0', ADD `pluginCollectionRows` bigint NOT NULL DEFAULT '0';
ALTER TABLE `AccountApiToken` ADD `deploymentConsent` json DEFAULT NULL;
ALTER TABLE `AccountEncryptionTransitionCollectionStage` ADD `recipientKeyEnvelopes` json DEFAULT NULL;
ALTER TABLE `Artifact` ADD `transcriptVisualPublication` json DEFAULT NULL;
ALTER TABLE `Automation` ADD `deploymentEnvironmentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `deploymentPreviewRole` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL, ADD KEY `Automation_deploymentEnvironmentId_deletedAt_id_idx` (`deploymentEnvironmentId`,`deletedAt`,`id`), ADD CONSTRAINT `Automation_deploymentPreviewRole_check` CHECK (((`deploymentPreviewRole` is null) or (`deploymentPreviewRole` in (_utf8mb4'preview_admission',_utf8mb4'preview_cleanup'))));
ALTER TABLE `AutomationRun` ADD `originDiscussionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AutomationRun_originDiscussion_created_id_idx` (`originDiscussionId`,`createdAt` DESC,`id` DESC);
ALTER TABLE `AutomationRunAssignment` ADD `admittedMachineInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `AutomationTrigger` DROP CHECK `AutomationTrigger_arm_check`, MODIFY COLUMN `scheduleKind` enum('cron','interval','manual','once') COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `scheduledAt` datetime(3) DEFAULT NULL, ADD CONSTRAINT `AutomationTrigger_arm_check` CHECK ((((((`deletedAt` is not null) and (`enabled` = false) and (`kind` <> _utf8mb4'pluginEvent') and (`nextRunAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is not null) and (`enabled` = false) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'schedule') and (`scheduleKind` is not null) and (((`scheduleKind` = _utf8mb4'cron') and (`scheduleExpr` is not null) and (`everyMs` is null) and (`scheduledAt` is null)) or ((`scheduleKind` = _utf8mb4'interval') and (`scheduleExpr` is null) and (`everyMs` is not null) and (`scheduledAt` is null)) or ((`scheduleKind` = _utf8mb4'once') and (`scheduledAt` is not null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`remainingOccurrences` between 0 and 1))) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and ((`scheduleKind` = _utf8mb4'once') or (`remainingOccurrences` is null)) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`observationTransport` is not null) and (`definitionEnvelope` is not null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (((`observationTransport` = _utf8mb4'checkpointedPull') and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (((`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)) or ((`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)))) or ((`observationTransport` = _utf8mb4'socket') and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)) or ((`observationTransport` = _utf8mb4'durablePush') and (`webhookEndpointId` is not null) and (`observationStartsAt` is not null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)))) or ((`deletedAt` is null) and (`kind` in (_utf8mb4'prComment',_utf8mb4'ciFailed')) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is not null) and (`sourceSessionId` is not null) and (`sourceTurnId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'sessionLifecycle') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is not null) and json_valid(`sessionLifecycleEventsJson`) and (json_type(`sessionLifecycleEventsJson`) = _utf8mb4'ARRAY') and (json_length(`sessionLifecycleEventsJson`) > 0) and (`sessionLifecyclePolicyKind` is not null) and (`sourceSessionId` is not null) and (((`sessionLifecyclePolicyKind` = _utf8mb4'currentTurn') and (`sourceTurnId` is not null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'firstMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'nextMatches') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` > 0) and (`remainingOccurrences` between 0 and `sessionLifecycleMatchCount`)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'everyMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null))))) and (`sourceRunId` is null) and (`sourceRunMachineId` is null) and (`runLifecycleConfigurationJson` is null)) or ((`kind` = _utf8mb4'runLifecycle') and (`deletedAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (`sourceRunId` is not null) and (`runLifecycleConfigurationJson` is not null) and (`remainingOccurrences` between 0 and 1))));
ALTER TABLE `Deployment` ADD `acceptedBuildInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `acceptedBuildMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `acceptedControllerInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `acceptedControllerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `acceptedRequestEnvelopeDigest` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `promotedFromDeploymentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `teardownProof` json DEFAULT NULL, ADD KEY `Deployment_acceptedBuildMachineId_state_id_idx` (`acceptedBuildMachineId`,`state`,`id`), ADD KEY `Deployment_acceptedControllerMachineId_state_id_idx` (`acceptedControllerMachineId`,`state`,`id`), ADD KEY `Deployment_promotedFromDeploymentId_fkey` (`promotedFromDeploymentId`);
ALTER TABLE `DeploymentEnvironment` ADD `edgeMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `pendingDeployContent` json DEFAULT NULL, ADD `previewCompanionOfEnvironmentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `previewPullRequestId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin DEFAULT NULL, ADD `previewRepositoryId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `previewTargetLinkId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `previewTemplateEnvironmentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `referencedSavedSecretRevisions` json DEFAULT NULL, ADD KEY `DeploymentEnvironment_edgeMachineId_deletedAt_id_idx` (`edgeMachineId`,`deletedAt`,`id`), ADD UNIQUE KEY `DeploymentEnvironment_previewCompanionOfEnvironmentId_key` (`previewCompanionOfEnvironmentId`), ADD KEY `DeploymentEnvironment_previewRepositoryId_fkey` (`previewRepositoryId`), ADD KEY `DeploymentEnvironment_previewTargetLinkId_fkey` (`previewTargetLinkId`), ADD KEY `DeploymentEnvironment_previewTemplateEnvironmentId_fkey` (`previewTemplateEnvironmentId`), ADD UNIQUE KEY `DeploymentEnvironment_preview_live_key` (((case when (`deletedAt` is null) then `previewTemplateEnvironmentId` else NULL end)),((case when (`deletedAt` is null) then `previewRepositoryId` else NULL end)),((case when (`deletedAt` is null) then `previewPullRequestId` else NULL end)),((case when (`deletedAt` is null) then `previewTargetLinkId` else NULL end))), ADD KEY `DeploymentEnvironment_preview_scope_idx` (`previewPullRequestId`,`purpose`,`deletedAt`,`id`), ADD CONSTRAINT `DeploymentEnvironment_preview_relation_check` CHECK ((((`purpose` = _utf8mb4'standard') and (`previewTemplateEnvironmentId` is null) and (`previewRepositoryId` is null) and (`previewPullRequestId` is null) and (`previewTargetLinkId` is null)) or ((`purpose` = _utf8mb4'preview') and (`previewTemplateEnvironmentId` is not null) and (`previewRepositoryId` is not null) and (`previewPullRequestId` is not null) and (`previewTargetLinkId` is not null))));
ALTER TABLE `DeploymentTargetLink` DROP CHECK `DeploymentTargetLink_values_check`, ADD `contributionLocalId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `detachedAt` datetime(3) DEFAULT NULL, MODIFY COLUMN `hostTargetId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `installationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `machineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `pluginId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `predecessorTargetLinkId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `DeploymentTargetLink_machineId_deletedAt_id_idx` (`machineId`,`deletedAt`,`id`), ADD KEY `DeploymentTargetLink_pluginId_contributionLocalId_idx` (`pluginId`,`contributionLocalId`), ADD KEY `DeploymentTargetLink_predecessorTargetLinkId_fkey` (`predecessorTargetLinkId`), ADD CONSTRAINT `DeploymentTargetLink_values_check` CHECK (((`revision` >= 1) and (`contentHeaderVersion` >= 1) and (`contentBodyVersion` >= 1) and (`state` in (_utf8mb4'none',_utf8mb4'configured',_utf8mb4'provisioned',_utf8mb4'deployed')) and (((`sourceKind` = _utf8mb4'host') and (`role` = _utf8mb4'runtime') and (`targetKind` = _utf8mb4'ownServer') and (`hostTargetId` is not null) and (`pluginId` is null) and (`contributionLocalId` is null)) or ((`sourceKind` = _utf8mb4'plugin') and (`role` in (_utf8mb4'runtime',_utf8mb4'data')) and (`hostTargetId` is null) and (length(trim(`targetKind`)) > 0) and (`pluginId` is not null) and (length(trim(`pluginId`)) > 0) and (`contributionLocalId` is not null) and (length(trim(`contributionLocalId`)) > 0)))));
ALTER TABLE `HomeGovernancePolicy` ADD `sessionDefaults` json DEFAULT NULL;
ALTER TABLE `Machine` ADD `presenceTransitions` text COLLATE utf8mb4_unicode_ci;
ALTER TABLE `MachinePool` ADD `teamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `MachinePool_teamId_id_idx` (`teamId`,`id`);
ALTER TABLE `ManagedMachine` DROP COLUMN `environmentSetup`, MODIFY COLUMN `controllerInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `controllerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `machineSetup` json DEFAULT NULL, ADD CONSTRAINT `ManagedMachine_controller_pair_check` CHECK (((`controllerMachineId` is null) = (`controllerInstallationId` is null)));
ALTER TABLE `ManagedMachinePreset` DROP COLUMN `environment`, MODIFY COLUMN `controllerInstallationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `controllerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `launch` json DEFAULT NULL, ADD `setup` json DEFAULT NULL, ADD `teamAcquireDelegated` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `PluginCollectionIndexState` ADD `quotaPrefixCounts` json NOT NULL DEFAULT (json_object());
ALTER TABLE `PluginCollectionRow` DROP INDEX `PluginCollectionRow_account_live_idx`, ADD KEY `PluginCollectionRow_account_live_idx` (`accountId`,`pluginId`,`collectionId`,`deletedAt`,`revision`);
ALTER TABLE `PluginWebhookDelivery` DROP CHECK `PluginWebhookDelivery_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookDelivery_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1')));
ALTER TABLE `PluginWebhookEndpoint` DROP INDEX `plugin_webhook_endpoint_account_contribution_source_key`, ADD `checkId` varchar(2000) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '', ADD `checkIdDigest` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '', ADD `lastAcceptedAt` datetime(3) DEFAULT NULL, ADD UNIQUE KEY `plugin_webhook_endpoint_account_contribution_source_key` (`accountId`,`pluginId`,`webhookContributionId`,`sourceInstanceId`,`checkIdDigest`);
ALTER TABLE `PluginWebhookEndpointOperation` DROP CHECK `PluginWebhookEndpointOperation_operation_kind_check`, DROP CHECK `PluginWebhookEndpointOperation_result_correspondence_check`, DROP CHECK `PluginWebhookEndpointOperation_result_kind_check`, ADD CONSTRAINT `PluginWebhookEndpointOperation_operation_kind_check` CHECK ((`operationKind` in (_utf8mb4'revoke',_utf8mb4'retarget',_utf8mb4'rotateUrl'))), ADD CONSTRAINT `PluginWebhookEndpointOperation_result_correspondence_check` CHECK ((((`operationKind` = _utf8mb4'revoke') and (`requestTargetMachineId` is null) and (`requestTargetMaterializationId` is null) and (`requestTargetPluginId` is null) and (`resultKind` in (_utf8mb4'revoked',_utf8mb4'alreadyRevoked')) and (`resultPreviousTargetMachineId` is null) and (`resultPreviousTargetMaterializationId` is null) and (`resultPreviousTargetPluginId` is null) and (`resultTargetMachineId` is null) and (`resultTargetMaterializationId` is null) and (`resultTargetPluginId` is null)) or ((`operationKind` = _utf8mb4'retarget') and (`requestTargetMachineId` is not null) and (`requestTargetMaterializationId` is not null) and (`requestTargetPluginId` is not null) and (`resultKind` in (_utf8mb4'retargeted',_utf8mb4'alreadyRetargeted')) and (`resultPreviousTargetMachineId` is not null) and (`resultPreviousTargetMaterializationId` is not null) and (`resultPreviousTargetPluginId` is not null) and (`resultTargetMachineId` is not null) and (`resultTargetMaterializationId` is not null) and (`resultTargetPluginId` is not null)) or ((`operationKind` = _utf8mb4'rotateUrl') and (`requestTargetMachineId` is null) and (`requestTargetMaterializationId` is null) and (`requestTargetPluginId` is null) and (`resultKind` = _utf8mb4'rotated') and (`resultPreviousTargetMachineId` is null) and (`resultPreviousTargetMaterializationId` is null) and (`resultPreviousTargetPluginId` is null) and (`resultTargetMachineId` is null) and (`resultTargetMaterializationId` is null) and (`resultTargetPluginId` is null)))), ADD CONSTRAINT `PluginWebhookEndpointOperation_result_kind_check` CHECK ((`resultKind` in (_utf8mb4'revoked',_utf8mb4'alreadyRevoked',_utf8mb4'retargeted',_utf8mb4'alreadyRetargeted',_utf8mb4'rotated')));
ALTER TABLE `PluginWebhookRoute` DROP CHECK `PluginWebhookRoute_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookRoute_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1')));
ALTER TABLE `ProjectSource` ADD `deletedAt` datetime(3) DEFAULT NULL, ADD `owner` json DEFAULT NULL, MODIFY COLUMN `repository` json DEFAULT NULL;
ALTER TABLE `Session` ADD `displayProjectionV1` longtext COLLATE utf8mb4_unicode_ci, ADD `usageTimingV1` json DEFAULT NULL, ADD KEY `Session_listing_hosted_activity_idx` (`accountId`,`currentStorageState`,`meaningfulActivityAt` DESC,`id` DESC), ADD KEY `Session_listing_hosted_created_idx` (`accountId`,`currentStorageState`,`meaningfulActivityAt`,`createdAt` DESC,`id` DESC), ADD KEY `Session_listing_incomplete_created_idx` (`accountId`,`createdAt` DESC,`id` DESC), ADD KEY `Session_listing_state_snapshot_idx` (`accountId`,`currentStorageState`,`materializedThroughSourceAt` DESC,`id` DESC);
ALTER TABLE `SessionMessage` ADD `usageTimingV1` json DEFAULT NULL;
ALTER TABLE `SessionPendingMessage` ADD `usageTimingV1` json DEFAULT NULL;
ALTER TABLE `SessionTeamCredentialBinding` ADD `nativeDeliveryJson` longtext COLLATE utf8mb4_unicode_ci, ADD `nativeManagedId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `STCB_native_managed_idx` (`nativeManagedId`);
ALTER TABLE `Team` ADD `managedDefaults` json DEFAULT NULL;
ALTER TABLE `TeamCredentialActivityEvent` ADD `copyOutcome` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `copyRequestedAt` datetime(3) DEFAULT NULL, ADD `deviceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `outcome` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `ownerAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `resourceRevision` int DEFAULT NULL, ADD `subjectKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'team_credential', MODIFY COLUMN `teamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `CredentialActivity_owner_resource_cursor_idx` (`ownerAccountId`,`resourceId`,`createdAt`,`id`);
ALTER TABLE `TeamCredentialResource` MODIFY COLUMN `disclosureCeiling` longtext COLLATE utf8mb4_unicode_ci NOT NULL;
ALTER TABLE `UsageEvent` MODIFY COLUMN `cacheReadTokens` int DEFAULT NULL, MODIFY COLUMN `cacheWriteTokens` int DEFAULT NULL, MODIFY COLUMN `estimatedCostUsd` double DEFAULT NULL, MODIFY COLUMN `inputTokens` int DEFAULT NULL, MODIFY COLUMN `invoiceCostUsd` double DEFAULT NULL, MODIFY COLUMN `outputTokens` int DEFAULT NULL, MODIFY COLUMN `reasoningTokens` int DEFAULT NULL, MODIFY COLUMN `reportedCostUsd` double DEFAULT NULL, MODIFY COLUMN `totalTokens` int DEFAULT NULL;
ALTER TABLE `ArtifactSignedInLink` ADD CONSTRAINT `ArtifactSignedInLink_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactSignedInLink` ADD CONSTRAINT `ArtifactSignedInLink_createdByUserId_fkey` FOREIGN KEY (`createdByUserId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ArtifactTemplateAcceptedVersion` ADD CONSTRAINT `ArtifactTemplateAcceptedVersion_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactTemplateAcceptedVersion` ADD CONSTRAINT `ArtifactTemplateAcceptedVersion_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Automation` ADD CONSTRAINT `Automation_deploymentEnvironmentId_fkey` FOREIGN KEY (`deploymentEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AutomationEventSourceStatus` ADD CONSTRAINT `AutomationEventSourceStatus_triggerId_fkey` FOREIGN KEY (`triggerId`) REFERENCES `AutomationTrigger` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationTrigger` ADD CONSTRAINT `AutomationTrigger_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_promotedFromDeploymentId_fkey` FOREIGN KEY (`promotedFromDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_edgeMachineId_fkey` FOREIGN KEY (`edgeMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewCompanionOfEnvironmentId_fkey` FOREIGN KEY (`previewCompanionOfEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewRepositoryId_fkey` FOREIGN KEY (`previewRepositoryId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewTargetLinkId_fkey` FOREIGN KEY (`previewTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewTemplateEnvironmentId_fkey` FOREIGN KEY (`previewTemplateEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_projectSourceId_fkey` FOREIGN KEY (`projectSourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_runtimeTargetLinkId_fkey` FOREIGN KEY (`runtimeTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironmentDeployer` ADD CONSTRAINT `DeploymentEnvironmentDeployer_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironmentDeployer` ADD CONSTRAINT `DeploymentEnvironmentDeployer_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_activeDeploymentId_fkey` FOREIGN KEY (`activeDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_predecessorTargetLinkId_fkey` FOREIGN KEY (`predecessorTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLinkMachine` ADD CONSTRAINT `DeploymentTargetLinkMachine_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `MachinePool` ADD CONSTRAINT `MachinePool_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `SavedSecretResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ManagedMachine` ADD CONSTRAINT `ManagedMachine_custodianAccountId_fkey` FOREIGN KEY (`custodianAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ManagedMachine` ADD CONSTRAINT `ManagedMachine_enrolledMachineId_fkey` FOREIGN KEY (`enrolledMachineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ManagedMachinePreset` ADD CONSTRAINT `ManagedMachinePreset_custodianAccountId_fkey` FOREIGN KEY (`custodianAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ManagedMachinePreset` ADD CONSTRAINT `ManagedMachinePreset_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionAccountGrant` ADD CONSTRAINT `PluginCollectionAccountGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionAccountGrant` ADD CONSTRAINT `PluginCollectionAccountGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionAccountGrant` ADD CONSTRAINT `PluginCollectionAccountGrant_rowDbId_fkey` FOREIGN KEY (`rowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionCandidatePreparationStage` ADD CONSTRAINT `PCCPS_source_row_fk` FOREIGN KEY (`sourceRowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionContractUsage` ADD CONSTRAINT `PluginCollectionContractUsage_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionContractUsage` ADD CONSTRAINT `PluginCollectionContractUsage_contractId_fkey` FOREIGN KEY (`contractId`) REFERENCES `PluginCollectionContract` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionGroupGrant` ADD CONSTRAINT `PluginCollectionGroupGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionGroupGrant` ADD CONSTRAINT `PluginCollectionGroupGrant_rowDbId_fkey` FOREIGN KEY (`rowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionGroupGrant` ADD CONSTRAINT `PluginCollectionGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionKeyEnvelope` ADD CONSTRAINT `PluginCollectionKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionKeyEnvelope` ADD CONSTRAINT `PluginCollectionKeyEnvelope_rowDbId_fkey` FOREIGN KEY (`rowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionProjection` ADD CONSTRAINT `PluginCollectionProjection_rowDbId_fkey` FOREIGN KEY (`rowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionRelation` ADD CONSTRAINT `PluginCollectionRelation_sourceRowDbId_fkey` FOREIGN KEY (`sourceRowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionRow` ADD CONSTRAINT `PluginCollectionRow_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionRow` ADD CONSTRAINT `PluginCollectionRow_contractId_fkey` FOREIGN KEY (`contractId`) REFERENCES `PluginCollectionContract` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionTeamGrant` ADD CONSTRAINT `PluginCollectionTeamGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionTeamGrant` ADD CONSTRAINT `PluginCollectionTeamGrant_rowDbId_fkey` FOREIGN KEY (`rowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionTeamGrant` ADD CONSTRAINT `PluginCollectionTeamGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionUsage` ADD CONSTRAINT `PluginCollectionUsage_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookDelivery` ADD CONSTRAINT `PluginWebhookDelivery_endpointId_fkey` FOREIGN KEY (`endpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookEndpoint` ADD CONSTRAINT `PluginWebhookEndpoint_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `PluginWebhookEndpoint` ADD CONSTRAINT `PluginWebhookEndpoint_routeId_fkey` FOREIGN KEY (`routeId`) REFERENCES `PluginWebhookRoute` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookEndpointOperation` ADD CONSTRAINT `PluginWebhookEndpointOperation_endpointId_fkey` FOREIGN KEY (`endpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookRoute` ADD CONSTRAINT `PluginWebhookRoute_accountEndpointId_fkey` FOREIGN KEY (`accountEndpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ProjectDeploymentDefaults` ADD CONSTRAINT `ProjectDeploymentDefaults_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ProjectDeploymentDefaults` ADD CONSTRAINT `ProjectDeploymentDefaults_projectSourceId_fkey` FOREIGN KEY (`projectSourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProjectSource` ADD CONSTRAINT `ProjectSource_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionTeamCredentialBinding` ADD CONSTRAINT `SessionTeamCredentialBinding_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskAccountGrant` ADD CONSTRAINT `TaskAccountGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskAccountGrant` ADD CONSTRAINT `TaskAccountGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskAccountGrant` ADD CONSTRAINT `TaskAccountGrant_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `UserKVStore` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskGroupGrant` ADD CONSTRAINT `TaskGroupGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskGroupGrant` ADD CONSTRAINT `TaskGroupGrant_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `UserKVStore` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskGroupGrant` ADD CONSTRAINT `TaskGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskKeyEnvelope` ADD CONSTRAINT `TaskKeyEnvelope_recipientAccountId_fkey` FOREIGN KEY (`recipientAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskKeyEnvelope` ADD CONSTRAINT `TaskKeyEnvelope_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `UserKVStore` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskTeamGrant` ADD CONSTRAINT `TaskTeamGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskTeamGrant` ADD CONSTRAINT `TaskTeamGrant_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `UserKVStore` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskTeamGrant` ADD CONSTRAINT `TaskTeamGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialActivityEvent` ADD CONSTRAINT `TeamCredentialActivityEvent_actorAccountId_fkey` FOREIGN KEY (`actorAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialActivityEvent` ADD CONSTRAINT `TeamCredentialActivityEvent_ownerAccountId_fkey` FOREIGN KEY (`ownerAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialActivityEvent` ADD CONSTRAINT `TeamCredentialActivityEvent_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialExternalApiKey` ADD CONSTRAINT `TeamCredentialExternalApiKey_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialGroupGrant` ADD CONSTRAINT `TeamCredentialGroupGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialMemberGrant` ADD CONSTRAINT `TeamCredentialMemberGrant_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialRecipientMaterial` ADD CONSTRAINT `TeamCredentialRecipientMaterial_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_brokerMachineId_fkey` FOREIGN KEY (`brokerMachineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_brokerPoolId_fkey` FOREIGN KEY (`brokerPoolId`) REFERENCES `MachinePool` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_custodianAccountId_fkey` FOREIGN KEY (`custodianAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialResource` ADD CONSTRAINT `TeamCredentialResource_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialUsageLimit` ADD CONSTRAINT `TeamCredentialUsageLimit_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageAccountingProjection` ADD CONSTRAINT `UsageAccountingProjection_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageEvent` ADD CONSTRAINT `UsageEvent_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageEvent` ADD CONSTRAINT `UsageEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `UsageEventTeamCredentialGroupAttribution` ADD CONSTRAINT `UsageEventTeamCredentialGroupAttribution_usageEventId_fkey` FOREIGN KEY (`usageEventId`) REFERENCES `UsageEvent` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261111180000_session_external_identity_tag/migration.sql (verbatim)
-- Session external identity: the opaque `direct:v1:<sha256>` external-conversation
-- identity, set at most once and distinct from the immutable creation `tag`.
ALTER TABLE `Session` ADD COLUMN `externalIdentityTag` VARCHAR(191) NULL;

-- Backfill: `direct:v1:` creation tags already are the plaintext identity hashes.
-- The new column is all-NULL before this statement and (accountId, tag) is already
-- unique, so the copied (accountId, externalIdentityTag) pairs are unique too.
UPDATE `Session` SET `externalIdentityTag` = `tag` WHERE `tag` LIKE 'direct:v1:%';

-- CreateIndex
CREATE UNIQUE INDEX `Session_accountId_externalIdentityTag_key` ON `Session`(`accountId`, `externalIdentityTag`);
-- ==== schema: MySQL catalog (20261112040000_deployment_content_artifact_indexes .. 20261112223000_session_project_key_none)
ALTER TABLE `Automation` DROP FOREIGN KEY `Automation_deploymentEnvironmentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_contentArtifactId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_environmentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_predecessorDeploymentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_promotedFromDeploymentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_requestedByAccountId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_rollbackOfDeploymentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_targetLinkId_fkey`;
ALTER TABLE `DeploymentDomain` DROP FOREIGN KEY `DeploymentDomain_contentArtifactId_fkey`;
ALTER TABLE `DeploymentDomain` DROP FOREIGN KEY `DeploymentDomain_createdByAccountId_fkey`;
ALTER TABLE `DeploymentDomain` DROP FOREIGN KEY `DeploymentDomain_environmentId_fkey`;
ALTER TABLE `DeploymentDomain` DROP FOREIGN KEY `DeploymentDomain_targetLinkId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_buildMachineId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_contentArtifactId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_controllerMachineId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_createdByAccountId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_edgeMachineId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewCompanionOfEnvironmentId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewRepositoryId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewTargetLinkId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewTemplateEnvironmentId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_projectSourceId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_runtimeTargetLinkId_fkey`;
ALTER TABLE `DeploymentEnvironmentDeployer` DROP FOREIGN KEY `DeploymentEnvironmentDeployer_environmentId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_activeDeploymentId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_contentArtifactId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_createdByAccountId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_environmentId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_machineId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_predecessorTargetLinkId_fkey`;
ALTER TABLE `DeploymentTargetLinkMachine` DROP FOREIGN KEY `DeploymentTargetLinkMachine_targetLinkId_fkey`;
ALTER TABLE `MachineSecretGrant` DROP FOREIGN KEY `MachineSecretGrant_environmentId_fkey`;
CREATE TABLE `ProviderAccountUsageDaySummary` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `recordId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `dayStartAt` datetime(3) NOT NULL,
  `payload` json NOT NULL,
  PRIMARY KEY (`accountId`,`recordId`,`dayStartAt`),
  KEY `pauds_day_idx` (((case when (cast(json_unquote(json_extract(`payload`,_utf8mb4'$.coverage.observationCount')) as unsigned) > 0) then `dayStartAt` else NULL end)),`accountId`,`recordId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AutomationRun` ADD `workflowDisplaySummaryEnvelope` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `Deployment` DROP INDEX `Deployment_contentArtifactId_fkey`, ADD KEY `Deployment_contentArtifactId_idx` (`contentArtifactId`);
ALTER TABLE `DeploymentDomain` DROP INDEX `DeploymentDomain_contentArtifactId_fkey`, ADD KEY `DeploymentDomain_contentArtifactId_idx` (`contentArtifactId`);
ALTER TABLE `DeploymentEnvironment` DROP INDEX `DeploymentEnvironment_contentArtifactId_fkey`, ADD KEY `DeploymentEnvironment_contentArtifactId_idx` (`contentArtifactId`);
ALTER TABLE `DeploymentTargetLink` DROP INDEX `DeploymentTargetLink_contentArtifactId_fkey`, ADD KEY `DeploymentTargetLink_contentArtifactId_idx` (`contentArtifactId`);
ALTER TABLE `PluginWebhookDelivery` DROP CHECK `PluginWebhookDelivery_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookDelivery_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1')));
ALTER TABLE `PluginWebhookRoute` DROP CHECK `PluginWebhookRoute_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookRoute_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1')));
ALTER TABLE `Session` ADD `projectKeyNone` tinyint(1) NOT NULL DEFAULT '0', ADD KEY `Session_project_selection_idx` (`accountId`,`projectKey`,`projectKeyNone`);
ALTER TABLE `SessionMessage` ADD `contentBytes` longblob;
ALTER TABLE `Automation` ADD CONSTRAINT `Automation_deploymentEnvironmentId_fkey` FOREIGN KEY (`deploymentEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_predecessorDeploymentId_fkey` FOREIGN KEY (`predecessorDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_promotedFromDeploymentId_fkey` FOREIGN KEY (`promotedFromDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_requestedByAccountId_fkey` FOREIGN KEY (`requestedByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_rollbackOfDeploymentId_fkey` FOREIGN KEY (`rollbackOfDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_buildMachineId_fkey` FOREIGN KEY (`buildMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_controllerMachineId_fkey` FOREIGN KEY (`controllerMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_edgeMachineId_fkey` FOREIGN KEY (`edgeMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewCompanionOfEnvironmentId_fkey` FOREIGN KEY (`previewCompanionOfEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewRepositoryId_fkey` FOREIGN KEY (`previewRepositoryId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewTargetLinkId_fkey` FOREIGN KEY (`previewTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewTemplateEnvironmentId_fkey` FOREIGN KEY (`previewTemplateEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_projectSourceId_fkey` FOREIGN KEY (`projectSourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_runtimeTargetLinkId_fkey` FOREIGN KEY (`runtimeTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironmentDeployer` ADD CONSTRAINT `DeploymentEnvironmentDeployer_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_activeDeploymentId_fkey` FOREIGN KEY (`activeDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_predecessorTargetLinkId_fkey` FOREIGN KEY (`predecessorTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLinkMachine` ADD CONSTRAINT `DeploymentTargetLinkMachine_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProviderAccountUsageDaySummary` ADD CONSTRAINT `ProviderAccountUsageDaySummary_accountId_recordId_fkey` FOREIGN KEY (`accountId`, `recordId`) REFERENCES `ProviderAccountUsageRecord` (`accountId`, `recordId`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261113163000_grant_model_b6_consolidation/migration.sql (verbatim)
-- Consolidate Machine principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE `MachineGrant` (
    `id` VARCHAR(191) NOT NULL PRIMARY KEY,
    `machineId` VARCHAR(191) NOT NULL,
    `principalKind` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191),
    `teamId` VARCHAR(191),
    `teamGroupId` VARCHAR(191),
    `accessLevel` ENUM('view','admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `MachineGrant_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `MachineGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `MachineGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `MachineGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `MachineGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- MySQL CHECK cannot reference cascading FK columns (error3823).
-- Match the existing PublicSessionShare provider invariant with explicit errors.
CREATE TRIGGER `MachineGrant_principal_insert`
BEFORE INSERT ON `MachineGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MachineGrant selected principal arm is invalid';
    END IF;
END;

CREATE TRIGGER `MachineGrant_principal_update`
BEFORE UPDATE ON `MachineGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MachineGrant selected principal arm is invalid';
    END IF;
END;

INSERT INTO `MachineGrant` (`id`, `machineId`, `principalKind`, `accountId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `machineId`, 'account', `accountId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `MachineAccountGrant`;
INSERT INTO `MachineGrant` (`id`, `machineId`, `principalKind`, `teamId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `machineId`, 'team', `teamId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `MachineTeamGrant`;
INSERT INTO `MachineGrant` (`id`, `machineId`, `principalKind`, `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `machineId`, 'group', `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `MachineGroupGrant`;
CREATE UNIQUE INDEX `MachineGrant_machineId_accountId_key` ON `MachineGrant`(`machineId`, `accountId`);
CREATE INDEX `MachineGrant_accountId_machineId_idx` ON `MachineGrant`(`accountId`, `machineId`);
CREATE UNIQUE INDEX `MachineGrant_machineId_teamId_key` ON `MachineGrant`(`machineId`, `teamId`);
CREATE INDEX `MachineGrant_teamId_machineId_idx` ON `MachineGrant`(`teamId`, `machineId`);
CREATE UNIQUE INDEX `MachineGrant_machineId_teamGroupId_key` ON `MachineGrant`(`machineId`, `teamGroupId`);
CREATE INDEX `MachineGrant_teamGroupId_machineId_idx` ON `MachineGrant`(`teamGroupId`, `machineId`);
CREATE INDEX `MachineGrant_createdByAccountId_idx` ON `MachineGrant`(`createdByAccountId`);
DROP TABLE `MachineAccountGrant`;
DROP TABLE `MachineTeamGrant`;
DROP TABLE `MachineGroupGrant`;

-- Consolidate Artifact principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE `ArtifactGrant` (
    `id` VARCHAR(191) NOT NULL PRIMARY KEY,
    `artifactId` VARCHAR(191) NOT NULL,
    `principalKind` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191),
    `teamId` VARCHAR(191),
    `teamGroupId` VARCHAR(191),
    `accessLevel` ENUM('view','edit','admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `ArtifactGrant_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `ArtifactGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `ArtifactGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `ArtifactGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `ArtifactGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- MySQL CHECK cannot reference cascading FK columns (error3823).
-- Match the existing PublicSessionShare provider invariant with explicit errors.
CREATE TRIGGER `ArtifactGrant_principal_insert`
BEFORE INSERT ON `ArtifactGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ArtifactGrant selected principal arm is invalid';
    END IF;
END;

CREATE TRIGGER `ArtifactGrant_principal_update`
BEFORE UPDATE ON `ArtifactGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ArtifactGrant selected principal arm is invalid';
    END IF;
END;

INSERT INTO `ArtifactGrant` (`id`, `artifactId`, `principalKind`, `accountId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `artifactId`, 'account', `accountId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `ArtifactAccountGrant`;
INSERT INTO `ArtifactGrant` (`id`, `artifactId`, `principalKind`, `teamId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `artifactId`, 'team', `teamId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `ArtifactTeamGrant`;
INSERT INTO `ArtifactGrant` (`id`, `artifactId`, `principalKind`, `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `artifactId`, 'group', `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `ArtifactGroupGrant`;
CREATE UNIQUE INDEX `ArtifactGrant_artifactId_accountId_key` ON `ArtifactGrant`(`artifactId`, `accountId`);
CREATE INDEX `ArtifactGrant_accountId_artifactId_idx` ON `ArtifactGrant`(`accountId`, `artifactId`);
CREATE UNIQUE INDEX `ArtifactGrant_artifactId_teamId_key` ON `ArtifactGrant`(`artifactId`, `teamId`);
CREATE INDEX `ArtifactGrant_teamId_artifactId_idx` ON `ArtifactGrant`(`teamId`, `artifactId`);
CREATE UNIQUE INDEX `ArtifactGrant_artifactId_teamGroupId_key` ON `ArtifactGrant`(`artifactId`, `teamGroupId`);
CREATE INDEX `ArtifactGrant_teamGroupId_artifactId_idx` ON `ArtifactGrant`(`teamGroupId`, `artifactId`);
CREATE INDEX `ArtifactGrant_createdByAccountId_idx` ON `ArtifactGrant`(`createdByAccountId`);
DROP TABLE `ArtifactAccountGrant`;
DROP TABLE `ArtifactTeamGrant`;
DROP TABLE `ArtifactGroupGrant`;

-- Consolidate Task principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE `TaskGrant` (
    `id` VARCHAR(191) NOT NULL PRIMARY KEY,
    `taskId` VARCHAR(191) NOT NULL,
    `principalKind` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191),
    `teamId` VARCHAR(191),
    `teamGroupId` VARCHAR(191),
    `accessLevel` ENUM('view','edit','admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `TaskGrant_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `UserKVStore` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `TaskGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `TaskGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `TaskGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `TaskGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- MySQL CHECK cannot reference cascading FK columns (error3823).
-- Match the existing PublicSessionShare provider invariant with explicit errors.
CREATE TRIGGER `TaskGrant_principal_insert`
BEFORE INSERT ON `TaskGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TaskGrant selected principal arm is invalid';
    END IF;
END;

CREATE TRIGGER `TaskGrant_principal_update`
BEFORE UPDATE ON `TaskGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'TaskGrant selected principal arm is invalid';
    END IF;
END;

INSERT INTO `TaskGrant` (`id`, `taskId`, `principalKind`, `accountId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `taskId`, 'account', `accountId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `TaskAccountGrant`;
INSERT INTO `TaskGrant` (`id`, `taskId`, `principalKind`, `teamId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `taskId`, 'team', `teamId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `TaskTeamGrant`;
INSERT INTO `TaskGrant` (`id`, `taskId`, `principalKind`, `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `taskId`, 'group', `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `TaskGroupGrant`;
CREATE UNIQUE INDEX `TaskGrant_taskId_accountId_key` ON `TaskGrant`(`taskId`, `accountId`);
CREATE INDEX `TaskGrant_accountId_taskId_idx` ON `TaskGrant`(`accountId`, `taskId`);
CREATE UNIQUE INDEX `TaskGrant_taskId_teamId_key` ON `TaskGrant`(`taskId`, `teamId`);
CREATE INDEX `TaskGrant_teamId_taskId_idx` ON `TaskGrant`(`teamId`, `taskId`);
CREATE UNIQUE INDEX `TaskGrant_taskId_teamGroupId_key` ON `TaskGrant`(`taskId`, `teamGroupId`);
CREATE INDEX `TaskGrant_teamGroupId_taskId_idx` ON `TaskGrant`(`teamGroupId`, `taskId`);
CREATE INDEX `TaskGrant_createdByAccountId_idx` ON `TaskGrant`(`createdByAccountId`);
DROP TABLE `TaskAccountGrant`;
DROP TABLE `TaskTeamGrant`;
DROP TABLE `TaskGroupGrant`;

-- Consolidate PluginCollection principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE `PluginCollectionGrant` (
    `id` VARCHAR(191) NOT NULL PRIMARY KEY,
    `rowDbId` VARCHAR(25) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `principalKind` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191),
    `teamId` VARCHAR(191),
    `teamGroupId` VARCHAR(191),
    `accessLevel` ENUM('view','edit','admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `PluginCollectionGrant_rowDbId_fkey` FOREIGN KEY (`rowDbId`) REFERENCES `PluginCollectionRow` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PluginCollectionGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PluginCollectionGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PluginCollectionGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `PluginCollectionGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- MySQL CHECK cannot reference cascading FK columns (error3823).
-- Match the existing PublicSessionShare provider invariant with explicit errors.
CREATE TRIGGER `PluginCollectionGrant_principal_insert`
BEFORE INSERT ON `PluginCollectionGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PluginCollectionGrant selected principal arm is invalid';
    END IF;
END;

CREATE TRIGGER `PluginCollectionGrant_principal_update`
BEFORE UPDATE ON `PluginCollectionGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PluginCollectionGrant selected principal arm is invalid';
    END IF;
END;

INSERT INTO `PluginCollectionGrant` (`id`, `rowDbId`, `principalKind`, `accountId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `rowDbId`, 'account', `accountId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `PluginCollectionAccountGrant`;
INSERT INTO `PluginCollectionGrant` (`id`, `rowDbId`, `principalKind`, `teamId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `rowDbId`, 'team', `teamId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `PluginCollectionTeamGrant`;
INSERT INTO `PluginCollectionGrant` (`id`, `rowDbId`, `principalKind`, `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `rowDbId`, 'group', `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `PluginCollectionGroupGrant`;
CREATE UNIQUE INDEX `PluginCollectionGrant_rowDbId_accountId_key` ON `PluginCollectionGrant`(`rowDbId`, `accountId`);
CREATE INDEX `PluginCollectionGrant_accountId_rowDbId_idx` ON `PluginCollectionGrant`(`accountId`, `rowDbId`);
CREATE UNIQUE INDEX `PluginCollectionGrant_rowDbId_teamId_key` ON `PluginCollectionGrant`(`rowDbId`, `teamId`);
CREATE INDEX `PluginCollectionGrant_teamId_rowDbId_idx` ON `PluginCollectionGrant`(`teamId`, `rowDbId`);
CREATE UNIQUE INDEX `PluginCollectionGrant_rowDbId_teamGroupId_key` ON `PluginCollectionGrant`(`rowDbId`, `teamGroupId`);
CREATE INDEX `PluginCollectionGrant_teamGroupId_rowDbId_idx` ON `PluginCollectionGrant`(`teamGroupId`, `rowDbId`);
CREATE INDEX `PluginCollectionGrant_createdByAccountId_idx` ON `PluginCollectionGrant`(`createdByAccountId`);
DROP TABLE `PluginCollectionAccountGrant`;
DROP TABLE `PluginCollectionTeamGrant`;
DROP TABLE `PluginCollectionGroupGrant`;

-- Consolidate Discussion principal arms; content and recipient envelopes remain owned by their existing tables.
CREATE TABLE `DiscussionGrant` (
    `id` VARCHAR(191) NOT NULL PRIMARY KEY,
    `discussionId` VARCHAR(191) NOT NULL,
    `principalKind` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191),
    `teamId` VARCHAR(191),
    `teamGroupId` VARCHAR(191),
    `accessLevel` ENUM('view','edit','admin') NOT NULL,
    `createdByAccountId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT `DiscussionGrant_discussionId_fkey` FOREIGN KEY (`discussionId`) REFERENCES `Discussion` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `DiscussionGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- MySQL CHECK cannot reference cascading FK columns (error3823).
-- Match the existing PublicSessionShare provider invariant with explicit errors.
CREATE TRIGGER `DiscussionGrant_principal_insert`
BEFORE INSERT ON `DiscussionGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DiscussionGrant selected principal arm is invalid';
    END IF;
END;

CREATE TRIGGER `DiscussionGrant_principal_update`
BEFORE UPDATE ON `DiscussionGrant`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'DiscussionGrant selected principal arm is invalid';
    END IF;
END;

INSERT INTO `DiscussionGrant` (`id`, `discussionId`, `principalKind`, `accountId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `discussionId`, 'account', `accountId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `DiscussionAccountGrant`;
INSERT INTO `DiscussionGrant` (`id`, `discussionId`, `principalKind`, `teamId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `discussionId`, 'team', `teamId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `DiscussionTeamGrant`;
INSERT INTO `DiscussionGrant` (`id`, `discussionId`, `principalKind`, `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt`)
SELECT UUID(), `discussionId`, 'group', `teamGroupId`, `accessLevel`, `createdByAccountId`, `createdAt` FROM `DiscussionGroupGrant`;
CREATE UNIQUE INDEX `DiscussionGrant_discussionId_accountId_key` ON `DiscussionGrant`(`discussionId`, `accountId`);
CREATE INDEX `DiscussionGrant_accountId_discussionId_idx` ON `DiscussionGrant`(`accountId`, `discussionId`);
CREATE UNIQUE INDEX `DiscussionGrant_discussionId_teamId_key` ON `DiscussionGrant`(`discussionId`, `teamId`);
CREATE INDEX `DiscussionGrant_teamId_discussionId_idx` ON `DiscussionGrant`(`teamId`, `discussionId`);
CREATE UNIQUE INDEX `DiscussionGrant_discussionId_teamGroupId_key` ON `DiscussionGrant`(`discussionId`, `teamGroupId`);
CREATE INDEX `DiscussionGrant_teamGroupId_discussionId_idx` ON `DiscussionGrant`(`teamGroupId`, `discussionId`);
CREATE INDEX `DiscussionGrant_createdByAccountId_idx` ON `DiscussionGrant`(`createdByAccountId`);
DROP TABLE `DiscussionAccountGrant`;
DROP TABLE `DiscussionTeamGrant`;
DROP TABLE `DiscussionGroupGrant`;

ALTER TABLE `SessionShare`
 MODIFY `sharedWithUserId` VARCHAR(191) NULL,
 MODIFY `sharedByUserId` VARCHAR(191) NULL,
 ADD COLUMN `principalKind` VARCHAR(191) NOT NULL DEFAULT 'account',
 ADD COLUMN `teamId` VARCHAR(191) NULL,
 ADD COLUMN `teamGroupId` VARCHAR(191) NULL,
 ADD COLUMN `requiredByTeamPolicy` BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN `effectiveAt` DATETIME(3) NULL;
ALTER TABLE `SessionShare` ADD CONSTRAINT `SessionShare_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionShare` ADD CONSTRAINT `SessionShare_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionShare` ALTER COLUMN `principalKind` DROP DEFAULT;
-- MySQL CHECK cannot reference cascading FK columns (error3823).
-- Match the existing PublicSessionShare provider invariant with explicit errors.
CREATE TRIGGER `SessionShare_principal_insert`
BEFORE INSERT ON `SessionShare`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`sharedWithUserId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL AND NEW.`effectiveAt` IS NULL AND NEW.`sharedByUserId` IS NOT NULL AND NEW.`requiredByTeamPolicy` = false) OR (NEW.`principalKind` = 'team' AND NEW.`sharedWithUserId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL AND NEW.`effectiveAt` IS NOT NULL) OR (NEW.`principalKind` = 'group' AND NEW.`sharedWithUserId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL AND NEW.`effectiveAt` IS NOT NULL AND NEW.`requiredByTeamPolicy` = false)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionShare selected principal arm is invalid';
    END IF;
END;

CREATE TRIGGER `SessionShare_principal_update`
BEFORE UPDATE ON `SessionShare`
FOR EACH ROW
BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`sharedWithUserId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL AND NEW.`effectiveAt` IS NULL AND NEW.`sharedByUserId` IS NOT NULL AND NEW.`requiredByTeamPolicy` = false) OR (NEW.`principalKind` = 'team' AND NEW.`sharedWithUserId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL AND NEW.`effectiveAt` IS NOT NULL) OR (NEW.`principalKind` = 'group' AND NEW.`sharedWithUserId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL AND NEW.`effectiveAt` IS NOT NULL AND NEW.`requiredByTeamPolicy` = false)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'SessionShare selected principal arm is invalid';
    END IF;
END;

INSERT INTO `SessionShare` (`id`,`sessionId`,`principalKind`,`teamId`,`accessLevel`,`canApprovePermissions`,`requiredByTeamPolicy`,`effectiveAt`,`createdAt`,`updatedAt`)
SELECT UUID(),`sessionId`,'team',`teamId`,`accessLevel`,`canApprovePermissions`,`requiredByTeamPolicy`,`effectiveAt`,`effectiveAt`,`effectiveAt` FROM `SessionTeamGrant`;
INSERT INTO `SessionShare` (`id`,`sessionId`,`principalKind`,`teamGroupId`,`accessLevel`,`canApprovePermissions`,`requiredByTeamPolicy`,`effectiveAt`,`createdAt`,`updatedAt`)
SELECT UUID(),`sessionId`,'group',`teamGroupId`,`accessLevel`,`canApprovePermissions`,false,`effectiveAt`,`effectiveAt`,`effectiveAt` FROM `SessionGroupGrant`;
CREATE INDEX `SessionShare_sharedWithUserId_sessionId_idx` ON `SessionShare` (`sharedWithUserId`,`sessionId`);
CREATE UNIQUE INDEX `SessionShare_sessionId_teamId_key` ON `SessionShare` (`sessionId`,`teamId`);
CREATE INDEX `SessionShare_teamId_sessionId_idx` ON `SessionShare` (`teamId`,`sessionId`);
CREATE UNIQUE INDEX `SessionShare_sessionId_teamGroupId_key` ON `SessionShare` (`sessionId`,`teamGroupId`);
CREATE INDEX `SessionShare_teamGroupId_sessionId_idx` ON `SessionShare` (`teamGroupId`,`sessionId`);
DROP INDEX `SessionShare_sharedWithUserId_idx` ON `SessionShare`;
DROP TABLE `SessionTeamGrant`;
DROP TABLE `SessionGroupGrant`;
-- ==== schema: MySQL catalog (20261114000500_private_labels .. 20261117211500_add_session_lifecycle_filter)
ALTER TABLE `AccountApiToken` DROP FOREIGN KEY `AccountApiToken_accountId_fkey`;
ALTER TABLE `AccountApiToken` DROP FOREIGN KEY `AccountApiToken_parentTokenId_fkey`;
ALTER TABLE `AccountHomeDirectoryEntry` DROP FOREIGN KEY `AccountHomeDirectoryEntry_accountId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceWorkflowRunId_fkey`;
ALTER TABLE `ArtifactGrant` DROP FOREIGN KEY `ArtifactGrant_teamGroupId_fkey`;
ALTER TABLE `AutomationEventSourceStatus` DROP FOREIGN KEY `AutomationEventSourceStatus_triggerId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_accountId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_automationId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_claimedByMachineId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_managedCreationId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_originSessionId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_producedSessionId_fkey`;
ALTER TABLE `AutomationRunAssignment` DROP FOREIGN KEY `AutomationRunAssignment_runId_fkey`;
ALTER TABLE `AutomationRunEvent` DROP FOREIGN KEY `AutomationRunEvent_runId_fkey`;
ALTER TABLE `AutomationTrigger` DROP FOREIGN KEY `AutomationTrigger_automationId_fkey`;
ALTER TABLE `DeploymentEnvironmentDeployer` DROP FOREIGN KEY `DeploymentEnvironmentDeployer_createdByAccountId_fkey`;
ALTER TABLE `DeploymentEnvironmentDeployer` DROP FOREIGN KEY `DeploymentEnvironmentDeployer_environmentId_fkey`;
ALTER TABLE `DiscussionGrant` DROP FOREIGN KEY `DiscussionGrant_teamGroupId_fkey`;
ALTER TABLE `MachineGrant` DROP FOREIGN KEY `MachineGrant_teamGroupId_fkey`;
ALTER TABLE `PluginCollectionGrant` DROP FOREIGN KEY `PluginCollectionGrant_teamGroupId_fkey`;
ALTER TABLE `SavedSecretGroupGrant` DROP FOREIGN KEY `SavedSecretGroupGrant_teamGroupId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_createdByApiTokenId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceWorkflowRunId_fkey`;
ALTER TABLE `SessionShare` DROP FOREIGN KEY `SessionShare_teamGroupId_fkey`;
ALTER TABLE `SessionShareAccessLog` DROP FOREIGN KEY `SessionShareAccessLog_sessionShareId_fkey`;
ALTER TABLE `SessionShareAccessLog` DROP FOREIGN KEY `SessionShareAccessLog_userId_fkey`;
ALTER TABLE `TaskGrant` DROP FOREIGN KEY `TaskGrant_teamGroupId_fkey`;
ALTER TABLE `TeamCredentialGroupGrant` DROP FOREIGN KEY `TeamCredentialGroupGrant_teamGroupId_fkey`;
ALTER TABLE `TeamExternalGroupBinding` DROP FOREIGN KEY `TeamExternalGroupBinding_teamGroupId_teamId_fkey`;
ALTER TABLE `TeamGroup` DROP FOREIGN KEY `TeamGroup_teamId_fkey`;
ALTER TABLE `TeamGroupMembership` DROP FOREIGN KEY `TeamGroupMembership_teamGroupId_teamId_fkey`;
ALTER TABLE `WorkflowRunDataKeyEnvelope` DROP FOREIGN KEY `WorkflowRunDataKeyEnvelope_runId_fkey`;
ALTER TABLE `WorkflowRunInvocation` DROP FOREIGN KEY `WorkflowRunInvocation_runId_fkey`;
DROP TABLE `ReleasedUsername`;
DROP TABLE `SessionShareAccessLog`;
CREATE TABLE `ProjectSourceSessionDefaults` (
  `sourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `defaults` json DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`sourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ResourceSpaceMembership` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `spaceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`accountId`,`spaceId`,`resourceKind`,`resourceId`),
  KEY `ResourceSpaceMembership_accountId_resourceKind_resourceId_idx` (`accountId`,`resourceKind`,`resourceId`),
  KEY `ResourceSpaceMembership_resourceId_idx` (`resourceId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ReviewMetadata` (
  `artifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `projectSourceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `workflowId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `subjectKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sourceKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `currentRoundOrdinal` int NOT NULL,
  `startedAt` datetime(3) NOT NULL,
  `finishedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`artifactId`),
  KEY `ReviewMetadata_projectSourceId_state_artifactId_idx` (`projectSourceId`,`state`,`artifactId`),
  KEY `ReviewMetadata_workflowId_startedAt_artifactId_idx` (`workflowId`,`startedAt` DESC,`artifactId`),
  KEY `ReviewMetadata_state_startedAt_artifactId_idx` (`state`,`startedAt` DESC,`artifactId`),
  KEY `ReviewMetadata_finishedAt_artifactId_idx` (`finishedAt`,`artifactId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ReviewRequestedReviewer` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `reviewId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `roundOrdinal` int NOT NULL,
  `principalKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `principal` json NOT NULL,
  `required` tinyint(1) NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `ReviewRequestedReviewer_reviewId_roundOrdinal_principalKey_key` (`reviewId`,`roundOrdinal`,`principalKey`),
  KEY `ReviewRequestedReviewer_reviewId_roundOrdinal_idx` (`reviewId`,`roundOrdinal`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ReviewRequestedReviewerAccount` (
  `requestId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`requestId`,`accountId`),
  KEY `ReviewRequestedReviewerAccount_accountId_requestId_idx` (`accountId`,`requestId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ReviewVerdict` (
  `reviewId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `roundOrdinal` int NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `verdict` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `content` json DEFAULT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `submittedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`reviewId`,`roundOrdinal`,`accountId`),
  KEY `ReviewVerdict_accountId_reviewId_idx` (`accountId`,`reviewId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `review_comment_appearances` (
  `review_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `comment_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `round_ordinal` int NOT NULL,
  `source_key` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `run_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `reviewer_id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `machine_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `session_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`comment_id`,`round_ordinal`,`source_key`),
  KEY `review_comment_appearances_review_id_round_ordinal_idx` (`review_id`,`round_ordinal`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AccountApiToken` MODIFY COLUMN `label` longtext COLLATE utf8mb4_unicode_ci NOT NULL;
ALTER TABLE `AccountHomeDirectoryEntry` MODIFY COLUMN `label` longtext COLLATE utf8mb4_unicode_ci NOT NULL;
ALTER TABLE `AccountSettingsSnapshot` ADD `settingsDbValueBytes` longblob;
ALTER TABLE `Artifact` ADD `lastUpdateOperation` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `ArtifactGrant` ADD `requiredByTeamPolicy` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `AutomationRun` DROP CHECK `AutomationRun_cause_arm_check`, ADD `causeActionEvidenceJson` longtext COLLATE utf8mb4_unicode_ci, ADD `causePluginEventEvidenceJson` longtext COLLATE utf8mb4_unicode_ci, MODIFY COLUMN `causeSessionLifecycleEvent` enum('parentTurnCompleted','parentTurnFailed','parentTurnCancelled','userActionRequired','sessionStarted','sessionArchived','parentTurnStarted') COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `causeTriggerKind` enum('schedule','pluginEvent','sessionLifecycle','runLifecycle','prComment','ciFailed','action') COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `resultEnvelopeBytes` longblob, ADD `workflowCheckpointEnvelopeBytes` longblob, ADD CONSTRAINT `AutomationRun_cause_arm_check` CHECK (((((((`originKind` = _utf8mb4'direct') or ((`causeKind` = _utf8mb4'trigger') and (`idempotencyKey` is null) and (`causeTriggerKind` is not null) and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (((`causeTriggerKind` = _utf8mb4'schedule') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is not null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)) or ((`causeTriggerKind` = _utf8mb4'pluginEvent') and (`causeEventPluginId` is not null) and (`causeEventLocalId` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is not null) and (`triggerEvidenceEnvelope` is not null) and (((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'plain'),false)) and (`occurrenceEvidenceEqualityTag` is null)) or ((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'encrypted'),false)) and (`occurrenceEvidenceEqualityTag` is not null) and (char_length(`occurrenceEvidenceEqualityTag`) = 43) and regexp_like(`occurrenceEvidenceEqualityTag`,_utf8mb4'^[A-Za-z0-9_-]{43}$')))) or ((`causeTriggerKind` = _utf8mb4'sessionLifecycle') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is not null) and (`causeSourceSessionId` is not null) and (((`causeSessionLifecycleEvent` in (_utf8mb4'sessionStarted',_utf8mb4'sessionArchived')) and (`causeSourceTurnId` is null)) or ((`causeSessionLifecycleEvent` not in (_utf8mb4'sessionStarted',_utf8mb4'sessionArchived')) and (`causeSourceTurnId` is not null))) and (`causeSourceSelectorId` is null) and (`causeSessionLifecyclePolicyKind` is not null) and (((`causeSessionLifecycleEvent` = _utf8mb4'userActionRequired') and (`causeSessionLifecycleRequestId` is not null) and (`causeSessionLifecycleRequestKind` is not null)) or ((`causeSessionLifecycleEvent` <> _utf8mb4'userActionRequired') and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null))) and (((`causeSessionLifecyclePolicyKind` = _utf8mb4'nextMatches') and (`causeSessionLifecycleConfiguredCount` > 0)) or ((`causeSessionLifecyclePolicyKind` <> _utf8mb4'nextMatches') and (`causeSessionLifecycleConfiguredCount` is null))) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)))) or ((`causeKind` = _utf8mb4'manual') and (`triggerId` is null) and (`causeTriggerKind` is null) and (`causeTriggerRevision` is null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeOccurredAt` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and ((`occurrenceKey` is null) or (`idempotencyKey` is null)) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)) or ((`causeKind` = _utf8mb4'conversation') and (`idempotencyKey` is null) and (`causeTriggerKind` is null) and (`causeTriggerRevision` is null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeOccurredAt` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`occurrenceKey` is not null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is not null) and (((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'plain'),false)) and (`occurrenceEvidenceEqualityTag` is null)) or ((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'encrypted'),false)) and (`occurrenceEvidenceEqualityTag` is not null) and (char_length(`occurrenceEvidenceEqualityTag`) = 43) and regexp_like(`occurrenceEvidenceEqualityTag`,_utf8mb4'^[A-Za-z0-9_-]{43}$'))))) and (`causeRunLifecycleEvidenceJson` is null)) or ((`originKind` = _utf8mb4'automation') and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` = _utf8mb4'runLifecycle') and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (`causeRunLifecycleEvidenceJson` is not null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null) and (`idempotencyKey` is null))) and (`causeActionEvidenceJson` is null) and (`causePluginEventEvidenceJson` is null)) or ((`originKind` = _utf8mb4'automation') and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` is not null) and (`causeTriggerKind` = _utf8mb4'action') and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (`causeActionEvidenceJson` is not null) and json_valid(`causeActionEvidenceJson`) and (json_type(`causeActionEvidenceJson`) = _utf8mb4'OBJECT') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null) and (`causeRunLifecycleEvidenceJson` is null) and (`causeOriginRunId` is null) and (`idempotencyKey` is null) and (`causePluginEventEvidenceJson` is null)) or ((`originKind` = _utf8mb4'automation') and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` is not null) and (`causeTriggerKind` = _utf8mb4'pluginEvent') and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (`causePluginEventEvidenceJson` is not null) and json_valid(`causePluginEventEvidenceJson`) and (json_type(`causePluginEventEvidenceJson`) = _utf8mb4'OBJECT') and (`causeEventPluginId` is not null) and (`causeEventPluginId` = _utf8mb4'happier.machine.services') and (`causeEventLocalId` is not null) and (`causeEventLocalId` in (_utf8mb4'machine-offline',_utf8mb4'machine-online')) and (`causeSourceSelectorId` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null) and (`causeRunLifecycleEvidenceJson` is null) and (`causeOriginRunId` is null) and (`idempotencyKey` is null) and (`causeActionEvidenceJson` is null))));
ALTER TABLE `AutomationTrigger` DROP CHECK `AutomationTrigger_arm_check`, ADD `actionId` longtext COLLATE utf8mb4_unicode_ci, ADD `actionIdsJson` longtext COLLATE utf8mb4_unicode_ci, ADD `consentForAutomationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `consentForTriggerId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `consentedWorkflowRevision` int DEFAULT NULL, MODIFY COLUMN `kind` enum('schedule','pluginEvent','sessionLifecycle','runLifecycle','prComment','ciFailed','action') COLLATE utf8mb4_unicode_ci NOT NULL, ADD `mode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `onFailure` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `phase` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `reachesOthers` tinyint(1) NOT NULL DEFAULT '0', ADD `sessionLifecycleFilterJson` longtext COLLATE utf8mb4_unicode_ci, ADD `subjectKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `subjectKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AutomationTrigger_consent_lookup_idx` (`consentForAutomationId`,`consentForTriggerId`,`deletedAt`,`id`), ADD KEY `AutomationTrigger_subject_lookup_idx` (`subjectKind`,`subjectKey`,`deletedAt`,`id`), ADD CONSTRAINT `AutomationTrigger_arm_check` CHECK (((((((((`deletedAt` is not null) and (`enabled` = false) and (`kind` <> _utf8mb4'pluginEvent') and (`nextRunAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is not null) and (`enabled` = false) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'schedule') and (`scheduleKind` is not null) and (((`scheduleKind` = _utf8mb4'cron') and (`scheduleExpr` is not null) and (`everyMs` is null) and (`scheduledAt` is null)) or ((`scheduleKind` = _utf8mb4'interval') and (`scheduleExpr` is null) and (`everyMs` is not null) and (`scheduledAt` is null)) or ((`scheduleKind` = _utf8mb4'once') and (`scheduledAt` is not null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`remainingOccurrences` between 0 and 1))) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and ((`scheduleKind` = _utf8mb4'once') or (`remainingOccurrences` is null)) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`observationTransport` is not null) and (`definitionEnvelope` is not null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (((`observationTransport` = _utf8mb4'checkpointedPull') and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (((`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)) or ((`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)))) or ((`observationTransport` = _utf8mb4'socket') and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)) or ((`observationTransport` = _utf8mb4'durablePush') and (`webhookEndpointId` is not null) and (`observationStartsAt` is not null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)))) or ((`deletedAt` is null) and (`kind` in (_utf8mb4'prComment',_utf8mb4'ciFailed')) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is not null) and (`sourceSessionId` is not null) and (`sourceTurnId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'sessionLifecycle') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is not null) and json_valid(`sessionLifecycleEventsJson`) and (json_type(`sessionLifecycleEventsJson`) = _utf8mb4'ARRAY') and (json_length(`sessionLifecycleEventsJson`) > 0) and (`sessionLifecyclePolicyKind` is not null) and (((`sessionLifecyclePolicyKind` = _utf8mb4'currentTurn') and (`sourceSessionId` is not null) and ((`subjectKind` is null) or (`subjectKind` = _utf8mb4'session')) and (`sourceTurnId` is not null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'firstMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'nextMatches') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` > 0) and (`remainingOccurrences` between 0 and `sessionLifecycleMatchCount`)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'everyMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null))))) and (`sourceRunId` is null) and (`sourceRunMachineId` is null) and (`runLifecycleConfigurationJson` is null)) or ((`kind` = _utf8mb4'runLifecycle') and (`deletedAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (`sourceRunId` is not null) and (`runLifecycleConfigurationJson` is not null) and (`remainingOccurrences` between 0 and 1))) and (`kind` <> _utf8mb4'action') and (`actionId` is null) and (`actionIdsJson` is null) and (`phase` is null) and (`mode` is null) and (`onFailure` is null) and (`consentForAutomationId` is null) and (`consentForTriggerId` is null) and (`consentedWorkflowRevision` is null)) or ((`kind` = _utf8mb4'action') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`scheduledAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (`sourceRunId` is null) and (`sourceRunMachineId` is null) and (`runLifecycleConfigurationJson` is null) and (((`deletedAt` is not null) and (`enabled` = false) and (`definitionEnvelope` is null) and (`subjectKind` is null) and (`subjectKey` is null) and (`actionId` is null) and (`actionIdsJson` is null) and (`phase` is null) and (`mode` is null) and (`onFailure` is null) and (`consentForAutomationId` is null) and (`consentForTriggerId` is null) and (`consentedWorkflowRevision` is null) and (`reachesOthers` = false)) or ((`deletedAt` is null) and (((`definitionEnvelope` is not null) and (`actionIdsJson` is not null) and json_valid(`actionIdsJson`) and (json_type(`actionIdsJson`) = _utf8mb4'ARRAY') and (json_length(`actionIdsJson`) > 0) and (`phase` is not null) and (`phase` in (_utf8mb4'before',_utf8mb4'after')) and ((`mode` is null) or (`mode` in (_utf8mb4'wait',_utf8mb4'notify'))) and ((`onFailure` is null) or (`onFailure` in (_utf8mb4'refuse',_utf8mb4'ask'))) and ((`phase` = _utf8mb4'before') or ((`mode` is null) and (`onFailure` is null))) and ((`mode` is null) or (`mode` <> _utf8mb4'notify') or (`onFailure` is null)) and (`consentForAutomationId` is null) and (`consentForTriggerId` is null) and (`consentedWorkflowRevision` is null)) or ((`consentForAutomationId` is not null) and (`consentForTriggerId` is not null) and (`consentedWorkflowRevision` is not null) and (`consentedWorkflowRevision` >= 0) and (`definitionEnvelope` is null) and (`subjectKind` is null) and (`subjectKey` is null) and (`actionId` is null) and (`actionIdsJson` is null) and (`phase` is null) and (`mode` is null) and (`onFailure` is null) and (`reachesOthers` = false))))))) and (((`subjectKind` is null) and (`subjectKey` is null)) or ((`subjectKind` is not null) and (`subjectKey` is not null))) and ((`deletedAt` is null) or ((`subjectKind` is null) and (`subjectKey` is null) and (`reachesOthers` = false)))));
ALTER TABLE `Deployment` ADD `originRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `restoreBackupId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `DeploymentEnvironment` ADD `dataAgentAccess` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'read', ADD `dataEditorMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'off', ADD `telemetryAppLlmCostEnabled` tinyint(1) NOT NULL DEFAULT '0', ADD `telemetryExceptionsEnabled` tinyint(1) NOT NULL DEFAULT '0', ADD `telemetryMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `telemetryMetricsEnabled` tinyint(1) NOT NULL DEFAULT '0', ADD `telemetryTokenHash` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `DeploymentEnvironment_telemetryMachineId_deletedAt_id_idx` (`telemetryMachineId`,`deletedAt`,`id`), ADD CONSTRAINT `DeploymentEnvironment_dataAgentAccess_check` CHECK ((`dataAgentAccess` in (_utf8mb4'none',_utf8mb4'read',_utf8mb4'readWriteAsk',_utf8mb4'readWriteNoApproval'))), ADD CONSTRAINT `DeploymentEnvironment_dataEditorMode_check` CHECK ((`dataEditorMode` in (_utf8mb4'off',_utf8mb4'managers',_utf8mb4'members',_utf8mb4'chosen')));
ALTER TABLE `DeploymentEnvironmentDeployer` DROP CHECK `DeploymentEnvironmentDeployer_values_check`, DROP PRIMARY KEY, ADD `principalTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `purpose` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL, ADD PRIMARY KEY (`environmentId`,`purpose`,`principalKind`,`principalId`), ADD CONSTRAINT `DeploymentEnvironmentDeployer_values_check` CHECK (((`purpose` in (_utf8mb4'deploy',_utf8mb4'dataEdit')) and (`principalKind` in (_utf8mb4'account',_utf8mb4'team',_utf8mb4'group')) and ((`principalKind` = _utf8mb4'group') = (`principalTeamId` is not null))));
ALTER TABLE `Machine` ADD `daemonStateBytes` longblob, ADD `deploymentAppDeploymentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `metadataBytes` longblob, ADD `terminalAuthRequestId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Machine_deploymentAppDeploymentId_idx` (`deploymentAppDeploymentId`), ADD UNIQUE KEY `Machine_terminalAuthRequestId_key` (`terminalAuthRequestId`);
ALTER TABLE `ManagedMachine` ADD `presetConfigurationRevision` int DEFAULT NULL, ADD `presetSetupRevision` int DEFAULT NULL;
ALTER TABLE `ManagedMachinePreset` ADD `configurationRevision` int NOT NULL DEFAULT '0', ADD `setupRevision` int NOT NULL DEFAULT '0';
ALTER TABLE `Session` ADD `agentStateBytes` longblob, ADD `metadataBytes` longblob, ADD KEY `Session_active_lastActiveAt_idx` (`active`,`lastActiveAt`);
ALTER TABLE `SessionPendingMessage` ADD `deliveryFailure` json DEFAULT NULL;
ALTER TABLE `SessionSystemRecord` ADD `contentBytes` longblob;
ALTER TABLE `Team` ADD `reviewCreationPolicy` enum('private_default','team_default','team_required') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'private_default';
ALTER TABLE `TeamGroup` DROP INDEX `TeamGroup_teamId_nameKey_key`, DROP COLUMN `nameKey`, MODIFY COLUMN `name` longtext COLLATE utf8mb4_unicode_ci NOT NULL, ADD KEY `TeamGroup_teamId_fkey` (`teamId`);
ALTER TABLE `TerminalAuthRequest` ADD `deploymentAppEnrollment` json DEFAULT NULL;
ALTER TABLE `review_comments` ADD `review_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `review_comments_review_finding_identity_key` (`review_id`,`finding_identity`), ADD KEY `review_comments_review_id_state_updated_at_idx` (`review_id`,`state`,`updated_at`);
ALTER TABLE `AccountApiToken` ADD CONSTRAINT `AccountApiToken_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountApiToken` ADD CONSTRAINT `AccountApiToken_parentTokenId_fkey` FOREIGN KEY (`parentTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountHomeDirectoryEntry` ADD CONSTRAINT `AccountHomeDirectoryEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceWorkflowRunId_fkey` FOREIGN KEY (`sourceWorkflowRunId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGrant` ADD CONSTRAINT `ArtifactGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationEventSourceStatus` ADD CONSTRAINT `AutomationEventSourceStatus_triggerId_fkey` FOREIGN KEY (`triggerId`) REFERENCES `AutomationTrigger` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_claimedByMachineId_fkey` FOREIGN KEY (`claimedByMachineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_originSessionId_fkey` FOREIGN KEY (`originSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_producedSessionId_fkey` FOREIGN KEY (`producedSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRunAssignment` ADD CONSTRAINT `AutomationRunAssignment_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRunEvent` ADD CONSTRAINT `AutomationRunEvent_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationTrigger` ADD CONSTRAINT `AutomationTrigger_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_telemetryMachineId_fkey` FOREIGN KEY (`telemetryMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironmentDeployer` ADD CONSTRAINT `DeploymentEnvironmentDeployer_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironmentDeployer` ADD CONSTRAINT `DeploymentEnvironmentDeployer_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DiscussionGrant` ADD CONSTRAINT `DiscussionGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineGrant` ADD CONSTRAINT `MachineGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginCollectionGrant` ADD CONSTRAINT `PluginCollectionGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProjectSourceSessionDefaults` ADD CONSTRAINT `ProjectSourceSessionDefaults_sourceId_fkey` FOREIGN KEY (`sourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ResourceSpaceMembership` ADD CONSTRAINT `ResourceSpaceMembership_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ResourceSpaceMembership` ADD CONSTRAINT `ResourceSpaceMembership_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewMetadata` ADD CONSTRAINT `ReviewMetadata_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewRequestedReviewer` ADD CONSTRAINT `ReviewRequestedReviewer_reviewId_fkey` FOREIGN KEY (`reviewId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewRequestedReviewerAccount` ADD CONSTRAINT `ReviewRequestedReviewerAccount_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewRequestedReviewerAccount` ADD CONSTRAINT `ReviewRequestedReviewerAccount_requestId_fkey` FOREIGN KEY (`requestId`) REFERENCES `ReviewRequestedReviewer` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewVerdict` ADD CONSTRAINT `ReviewVerdict_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewVerdict` ADD CONSTRAINT `ReviewVerdict_reviewId_fkey` FOREIGN KEY (`reviewId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SavedSecretGroupGrant` ADD CONSTRAINT `SavedSecretGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_createdByApiTokenId_fkey` FOREIGN KEY (`createdByApiTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceWorkflowRunId_fkey` FOREIGN KEY (`sourceWorkflowRunId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionShare` ADD CONSTRAINT `SessionShare_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TaskGrant` ADD CONSTRAINT `TaskGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamCredentialGroupGrant` ADD CONSTRAINT `TeamCredentialGroupGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamExternalGroupBinding` ADD CONSTRAINT `TeamExternalGroupBinding_teamGroupId_teamId_fkey` FOREIGN KEY (`teamGroupId`, `teamId`) REFERENCES `TeamGroup` (`id`, `teamId`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TeamGroup` ADD CONSTRAINT `TeamGroup_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamGroupMembership` ADD CONSTRAINT `TeamGroupMembership_teamGroupId_teamId_fkey` FOREIGN KEY (`teamGroupId`, `teamId`) REFERENCES `TeamGroup` (`id`, `teamId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `WorkflowRunDataKeyEnvelope` ADD CONSTRAINT `WorkflowRunDataKeyEnvelope_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `WorkflowRunInvocation` ADD CONSTRAINT `WorkflowRunInvocation_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comment_appearances` ADD CONSTRAINT `review_comment_appearances_comment_id_fkey` FOREIGN KEY (`comment_id`) REFERENCES `review_comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `review_comments` ADD CONSTRAINT `review_comments_review_id_fkey` FOREIGN KEY (`review_id`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261118190000_release_ended_member_sandbox_bindings/migration.sql (verbatim)
UPDATE `ManagedMachine` AS machine
SET `admittedInput` = JSON_SET(machine.`admittedInput`, '$.resourceBoundSessionEnded', JSON_EXTRACT('true', '$'))
WHERE JSON_UNQUOTE(JSON_EXTRACT(machine.`admittedInput`, '$.acquisitionMode')) = 'resource-bound'
  AND JSON_UNQUOTE(JSON_EXTRACT(machine.`admittedInput`, '$.enrollmentAccountId')) <> machine.`custodianAccountId`
  AND machine.`creationState` = 'active' AND machine.`allocation` = 'bound' AND machine.`archivedAt` IS NULL
  AND EXISTS (
    SELECT 1 FROM `Session` AS birth
    WHERE birth.`managedCreationId` = machine.id AND birth.`archivedAt` IS NOT NULL
      AND birth.`accountId` = JSON_UNQUOTE(JSON_EXTRACT(machine.`admittedInput`, '$.enrollmentAccountId'))
  )
  AND NOT EXISTS (
    SELECT 1 FROM `Session` AS birth
    WHERE birth.`managedCreationId` = machine.id AND birth.`archivedAt` IS NULL
  );
-- ==== schema: MySQL catalog (20261118193000_review_comment_round_attachment .. 20261127100000_add_team_plan_state)
ALTER TABLE `AccountEncryptionTransitionAutomationStage` DROP FOREIGN KEY `AETAS_transition_fk`;
ALTER TABLE `AccountEncryptionTransitionCollectionStage` DROP FOREIGN KEY `AccountEncryptionTransitionCollectionStage_transitionId_fkey`;
ALTER TABLE `AccountSettingsSnapshot` DROP FOREIGN KEY `AccountSettingsSnapshot_accountId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_contentArtifactId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_environmentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_predecessorDeploymentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_promotedFromDeploymentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_requestedByAccountId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_rollbackOfDeploymentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_targetLinkId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_activeDeploymentId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_artifactId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_createdByUserId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_sessionId_fkey`;
ALTER TABLE `PublicShareAccessLog` DROP FOREIGN KEY `PublicShareAccessLog_publicShareId_fkey`;
ALTER TABLE `SessionSubagentCustody` DROP FOREIGN KEY `SessionSubagentCustody_accountId_fkey`;
ALTER TABLE `SessionSubagentCustody` DROP FOREIGN KEY `SessionSubagentCustody_sessionId_fkey`;
CREATE TABLE `AccountPluginDeclarationBody` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pluginId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `declarationDigest` varchar(71) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `manifest` json NOT NULL,
  PRIMARY KEY (`accountId`,`pluginId`,`declarationDigest`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `OrganizationFolderAssignment` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `entityKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `entityId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `folderId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`accountId`,`entityKind`,`entityId`),
  KEY `OrganizationFolderAssignment_accountId_folderId_idx` (`accountId`,`folderId`),
  KEY `OrganizationFolderAssignment_folderId_idx` (`folderId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `QualifiedConnectedAccountUsageRefusal` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `qualifiedIdentityDigest` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `credentialId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `reason` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `observedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`accountId`,`qualifiedIdentityDigest`,`credentialId`),
  KEY `qcau_refusal_credential_idx` (`credentialId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AccountEncryptionTransitionAutomationStage` DROP INDEX `AccountEncryptionTransitionAutomationStage_transition_page_idx`;
ALTER TABLE `AccountEncryptionTransitionCollectionStage` DROP INDEX `AccountEncryptionTransitionCollectionStage_transition_page_idx`;
ALTER TABLE `AccountPluginIntent` ADD `projectScope` json DEFAULT NULL;
ALTER TABLE `AccountSettingsSnapshot` DROP INDEX `AccountSettingsSnapshot_accountId_version_idx`;
ALTER TABLE `Artifact` ADD `writtenByOthers` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `Automation` ADD `maxConcurrentRuns` int DEFAULT NULL, ADD `priority` int DEFAULT NULL;
ALTER TABLE `AutomationRunAssignment` ADD `admittedMachineRole` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `AutomationTrigger` DROP CHECK `AutomationTrigger_arm_check`, ADD CONSTRAINT `AutomationTrigger_arm_check` CHECK (((((((((`deletedAt` is not null) and (`enabled` = false) and (`kind` <> _utf8mb4'pluginEvent') and (`nextRunAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is not null) and (`enabled` = false) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`definitionEnvelope` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'schedule') and (`scheduleKind` is not null) and (((`scheduleKind` = _utf8mb4'cron') and (`scheduleExpr` is not null) and (`everyMs` is null) and (`scheduledAt` is null)) or ((`scheduleKind` = _utf8mb4'interval') and (`scheduleExpr` is null) and (`everyMs` is not null) and (`scheduledAt` is null)) or ((`scheduleKind` = _utf8mb4'once') and (`scheduledAt` is not null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`remainingOccurrences` between 0 and 1))) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and ((`scheduleKind` = _utf8mb4'once') or (`remainingOccurrences` is null)) and (`sourceSessionId` is null) and (`sourceTurnId` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'pluginEvent') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is not null) and (`eventLocalId` is not null) and (`sourceSelectorId` is not null) and (`sourceContractVersion` is not null) and (`observationTransport` is not null) and (`definitionEnvelope` is not null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (((`observationTransport` = _utf8mb4'checkpointedPull') and ((`webhookEndpointId` is null) or (`watcherMachineId` is not null)) and (`observationStartsAt` is null) and (((`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)) or ((`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)))) or ((`observationTransport` = _utf8mb4'socket') and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is not null) and (`watcherMachineInstallationId` is not null) and (`watcherPluginId` is not null) and (`watcherMaterializationId` is not null)) or ((`observationTransport` = _utf8mb4'durablePush') and (`webhookEndpointId` is not null) and (`observationStartsAt` is not null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null)))) or ((`deletedAt` is null) and (`kind` in (_utf8mb4'prComment',_utf8mb4'ciFailed')) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is not null) and (`sourceSessionId` is not null) and (`sourceTurnId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null)) or ((`deletedAt` is null) and (`kind` = _utf8mb4'sessionLifecycle') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is not null) and json_valid(`sessionLifecycleEventsJson`) and (json_type(`sessionLifecycleEventsJson`) = _utf8mb4'ARRAY') and (json_length(`sessionLifecycleEventsJson`) > 0) and (`sessionLifecyclePolicyKind` is not null) and (((`sessionLifecyclePolicyKind` = _utf8mb4'currentTurn') and (`sourceSessionId` is not null) and ((`subjectKind` is null) or (`subjectKind` = _utf8mb4'session')) and (`sourceTurnId` is not null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'firstMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` between 0 and 1)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'nextMatches') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` > 0) and (`remainingOccurrences` between 0 and `sessionLifecycleMatchCount`)) or ((`sessionLifecyclePolicyKind` = _utf8mb4'everyMatch') and (`sourceTurnId` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null))))) and (`sourceRunId` is null) and (`sourceRunMachineId` is null) and (`runLifecycleConfigurationJson` is null)) or ((`kind` = _utf8mb4'runLifecycle') and (`deletedAt` is null) and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`definitionEnvelope` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (`sourceRunId` is not null) and (`runLifecycleConfigurationJson` is not null) and (`remainingOccurrences` between 0 and 1))) and (`kind` <> _utf8mb4'action') and (`actionId` is null) and (`actionIdsJson` is null) and (`phase` is null) and (`mode` is null) and (`onFailure` is null) and (`consentForAutomationId` is null) and (`consentForTriggerId` is null) and (`consentedWorkflowRevision` is null)) or ((`kind` = _utf8mb4'action') and (`scheduleKind` is null) and (`scheduleExpr` is null) and (`everyMs` is null) and (`timezone` is null) and (`nextRunAt` is null) and (`scheduledAt` is null) and (`eventPluginId` is null) and (`eventLocalId` is null) and (`sourceSelectorId` is null) and (`sourceContractVersion` is null) and (`observationTransport` is null) and (`webhookEndpointId` is null) and (`observationStartsAt` is null) and (`watcherMachineId` is null) and (`watcherMachineInstallationId` is null) and (`watcherPluginId` is null) and (`watcherMaterializationId` is null) and (`sessionLifecycleEventsJson` is null) and (`sessionLifecyclePolicyKind` is null) and (`sessionLifecycleMatchCount` is null) and (`remainingOccurrences` is null) and (`sourceSessionId` is null) and (`sourceTurnId` is null) and (`sourceRunId` is null) and (`sourceRunMachineId` is null) and (`runLifecycleConfigurationJson` is null) and (((`deletedAt` is not null) and (`enabled` = false) and (`definitionEnvelope` is null) and (`subjectKind` is null) and (`subjectKey` is null) and (`actionId` is null) and (`actionIdsJson` is null) and (`phase` is null) and (`mode` is null) and (`onFailure` is null) and (`consentForAutomationId` is null) and (`consentForTriggerId` is null) and (`consentedWorkflowRevision` is null) and (`reachesOthers` = false)) or ((`deletedAt` is null) and (((`definitionEnvelope` is not null) and (`actionIdsJson` is not null) and json_valid(`actionIdsJson`) and (json_type(`actionIdsJson`) = _utf8mb4'ARRAY') and (json_length(`actionIdsJson`) > 0) and (`phase` is not null) and (`phase` in (_utf8mb4'before',_utf8mb4'after')) and ((`mode` is null) or (`mode` in (_utf8mb4'wait',_utf8mb4'notify'))) and ((`onFailure` is null) or (`onFailure` in (_utf8mb4'refuse',_utf8mb4'ask'))) and ((`phase` = _utf8mb4'before') or ((`mode` is null) and (`onFailure` is null))) and ((`mode` is null) or (`mode` <> _utf8mb4'notify') or (`onFailure` is null)) and (`consentForAutomationId` is null) and (`consentForTriggerId` is null) and (`consentedWorkflowRevision` is null)) or ((`consentForAutomationId` is not null) and (`consentForTriggerId` is not null) and (`consentedWorkflowRevision` is not null) and (`consentedWorkflowRevision` >= 0) and (`definitionEnvelope` is null) and (`subjectKind` is null) and (`subjectKey` is null) and (`actionId` is null) and (`actionIdsJson` is null) and (`phase` is null) and (`mode` is null) and (`onFailure` is null) and (`reachesOthers` = false))))))) and (((`subjectKind` is null) and (`subjectKey` is null)) or ((`subjectKind` is not null) and (`subjectKey` is not null))) and ((`deletedAt` is null) or ((`subjectKind` is null) and (`subjectKey` is null) and (`reachesOthers` = false)))));
ALTER TABLE `Deployment` DROP INDEX `Deployment_requestedByAccountId_fkey`, MODIFY COLUMN `contentArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `requestedByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Deployment_requestedByAccountId_state_idx` (`requestedByAccountId`,`state`);
ALTER TABLE `DeploymentEnvironment` ADD `telemetryPendingTargetLinkId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `telemetryPendingTargetLinkRevision` int DEFAULT NULL, ADD `telemetryPendingTokenHash` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `DeploymentTargetLink` DROP CHECK `DeploymentTargetLink_values_check`, ADD CONSTRAINT `DeploymentTargetLink_values_check` CHECK (((`revision` >= 1) and (`contentHeaderVersion` >= 1) and (`contentBodyVersion` >= 1) and (`state` in (_utf8mb4'none',_utf8mb4'configured',_utf8mb4'provisioned',_utf8mb4'deployed',_utf8mb4'detached')) and (((`sourceKind` = _utf8mb4'host') and (`role` = _utf8mb4'runtime') and (`targetKind` = _utf8mb4'ownServer') and (`hostTargetId` is not null) and (`pluginId` is null) and (`contributionLocalId` is null)) or ((`sourceKind` = _utf8mb4'plugin') and (`role` in (_utf8mb4'runtime',_utf8mb4'data')) and (`hostTargetId` is null) and (length(trim(`targetKind`)) > 0) and (`pluginId` is not null) and (length(trim(`pluginId`)) > 0) and (`contributionLocalId` is not null) and (length(trim(`contributionLocalId`)) > 0)))));
ALTER TABLE `DiscussionAttachment` ADD `removedByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `ManagedMachine` ADD `lastSessionStartedAt` datetime(3) DEFAULT NULL, ADD KEY `ManagedMachine_preset_usage_idx` (`homeId`,`presetId`,`lastSessionStartedAt`);
ALTER TABLE `PluginWebhookDelivery` DROP CHECK `PluginWebhookDelivery_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookDelivery_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1',_utf8mb4'bitbucket_hmac_sha256_v1')));
ALTER TABLE `PluginWebhookEndpoint` ADD `providerRepositoryHookId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `PluginWebhookRoute` DROP CHECK `PluginWebhookRoute_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookRoute_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1',_utf8mb4'bitbucket_hmac_sha256_v1')));
ALTER TABLE `PublicSessionShare` DROP INDEX `PublicSessionShare_sessionId_idx`, DROP INDEX `PublicSessionShare_tokenHash_idx`;
ALTER TABLE `ReviewMetadata` ADD `sourceSessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceSessionSeq` int DEFAULT NULL, ADD `workflowRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `ReviewMetadata_sourceSessionId_state_startedAt_artifactId_idx` (`sourceSessionId`,`state`,`startedAt` DESC,`artifactId`), ADD KEY `ReviewMetadata_workflowRunId_idx` (`workflowRunId`);
ALTER TABLE `Session` ADD `botPausedAt` bigint DEFAULT NULL, ADD `launchProfileDigest` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `runtimeActivityScheduledWake` json DEFAULT NULL;
ALTER TABLE `SessionMessage` ADD `toolOutputBytes` longblob, ADD `toolOutputExpiredAfterDays` int DEFAULT NULL;
ALTER TABLE `SessionPendingMessage` ADD `requesterBootstrap` json DEFAULT NULL;
ALTER TABLE `SessionSubagentCustody` DROP INDEX `SessionSubagentCustody_scope_list_idx`;
ALTER TABLE `SessionTurn` ADD `automationLifecycleFactsJson` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `Team` ADD `logoStoredSizeBytes` bigint DEFAULT NULL, ADD `paidSeats` int NOT NULL DEFAULT '0', ADD `planEndsAt` datetime(3) DEFAULT NULL;
ALTER TABLE `UploadedFile` ADD `storedSizeBytes` bigint DEFAULT NULL;
ALTER TABLE `review_comments` ADD `round_ordinal` int DEFAULT NULL, ADD KEY `review_comments_review_id_round_ordinal_idx` (`review_id`,`round_ordinal`);
ALTER TABLE `AccountEncryptionTransitionAutomationStage` ADD CONSTRAINT `AETAS_transition_fk` FOREIGN KEY (`transitionId`) REFERENCES `AccountEncryptionTransition` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountEncryptionTransitionCollectionStage` ADD CONSTRAINT `AccountEncryptionTransitionCollectionStage_transitionId_fkey` FOREIGN KEY (`transitionId`) REFERENCES `AccountEncryptionTransition` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountPluginDeclarationBody` ADD CONSTRAINT `AccountPluginDeclarationBody_accountId_pluginId_fkey` FOREIGN KEY (`accountId`, `pluginId`) REFERENCES `AccountPluginIntent` (`accountId`, `pluginId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSettingsSnapshot` ADD CONSTRAINT `AccountSettingsSnapshot_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_predecessorDeploymentId_fkey` FOREIGN KEY (`predecessorDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_promotedFromDeploymentId_fkey` FOREIGN KEY (`promotedFromDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_requestedByAccountId_fkey` FOREIGN KEY (`requestedByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_rollbackOfDeploymentId_fkey` FOREIGN KEY (`rollbackOfDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_targetLinkId_fkey` FOREIGN KEY (`targetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_activeDeploymentId_fkey` FOREIGN KEY (`activeDeploymentId`) REFERENCES `Deployment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrganizationFolderAssignment` ADD CONSTRAINT `OrganizationFolderAssignment_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `OrganizationFolderAssignment` ADD CONSTRAINT `OrganizationFolderAssignment_folderId_fkey` FOREIGN KEY (`folderId`) REFERENCES `SessionOrganizationFolder` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_createdByUserId_fkey` FOREIGN KEY (`createdByUserId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicShareAccessLog` ADD CONSTRAINT `PublicShareAccessLog_publicShareId_fkey` FOREIGN KEY (`publicShareId`) REFERENCES `PublicSessionShare` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `QualifiedConnectedAccountUsageRefusal` ADD CONSTRAINT `qcau_refusal_account_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `QualifiedConnectedAccountUsageRefusal` ADD CONSTRAINT `qcau_refusal_credential_fkey` FOREIGN KEY (`credentialId`) REFERENCES `ServiceAccountToken` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261127100100_carry_retained_sessions_to_machine_only/migration.sql (verbatim)
UPDATE `Session` SET `currentStorageState` = 'machine_only'
WHERE `cloudCopyLeftAt` IS NOT NULL AND `currentStorageState` = 'hosted';
-- ==== schema: MySQL catalog (20261128110000_workflow_destination_progress .. 20261128110000_workflow_destination_progress)
CREATE TABLE `WorkflowRunDestination` (
  `rootRecordId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `ordinal` int NOT NULL,
  `contentEnvelope` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`rootRecordId`,`ordinal`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `WorkflowRunDestination` ADD CONSTRAINT `WorkflowRunDestination_rootRecordId_fkey` FOREIGN KEY (`rootRecordId`) REFERENCES `WorkflowRunInvocation` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261128145500_account_sign_in/migration.sql (verbatim)
ALTER TABLE `Machine` RENAME COLUMN `terminalAuthRequestId` TO `signInId`, RENAME INDEX `Machine_terminalAuthRequestId_key` TO `Machine_signInId_key`;

CREATE TABLE `AccountSignIn` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `method` VARCHAR(191) NULL,
    `label` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastSeenAt` DATETIME(3) NULL,
    PRIMARY KEY (`id`),
    INDEX `AccountSignIn_accountId_createdAt_idx` (`accountId`, `createdAt`),
    CONSTRAINT `AccountSignIn_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- ==== schema: MySQL catalog (20261129150000_deployment_approval_profile .. 20261202135500_add_usage_evidence_and_retention_indexes)
ALTER TABLE `ConnectedServiceAuthGroupMember` DROP FOREIGN KEY `csagm_credential_fkey`;
ALTER TABLE `ConnectedServiceAuthGroupMember` DROP FOREIGN KEY `csagm_group_fkey`;
ALTER TABLE `Account` ADD `legacySignInsRevoked` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `AccountAuthRequest` ADD KEY `AccountAuthRequest_createdAt_idx` (`createdAt`);
ALTER TABLE `AccountLiveActivityTarget` ADD `previewCeiling` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `AutomationRun` ADD `subjectKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `subjectKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AutomationRun_account_subject_created_id_idx` (`accountId`,`subjectKind`,`subjectKey`,`createdAt` DESC,`id` DESC), ADD KEY `AutomationRun_account_trigger_state_finished_idx` (`accountId`,`triggerId`,`state`,`finishedAt` DESC,`createdAt` DESC,`id` DESC), ADD KEY `AutomationRun_automation_origin_started_id_idx` (`automationId`,`originKind`,`startedAt` DESC,`id` DESC), ADD KEY `AutomationRun_trigger_cause_created_id_state_idx` (`triggerId`,`causeKind`,`causeTriggerKind`,`createdAt` DESC,`id` DESC,`state`), ADD KEY `AutomationRun_trigger_origin_started_id_idx` (`triggerId`,`originKind`,`startedAt` DESC,`id` DESC);
ALTER TABLE `ConnectedServiceAuthGroup` ADD `active_team_credential_member_key` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `ConnectedServiceAuthGroupMember` MODIFY COLUMN `credential_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `qualified_identity_digest` char(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `team_credential_resource_id` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `csagm_group_team_resource_key` (`groupDbId`,`team_credential_resource_id`), ADD KEY `csagm_team_resource_idx` (`team_credential_resource_id`);
ALTER TABLE `Deployment` ADD `approvalProfileId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `PluginCollectionRow` ADD KEY `PluginCollectionRow_own_recency_idx` (`accountId`,`pluginId`,`collectionId`,`deletedAt`,`updatedAt`,`id`), ADD KEY `PluginCollectionRow_shared_recency_idx` (`pluginId`,`collectionId`,`deletedAt`,`updatedAt`,`id`);
ALTER TABLE `Session` ADD `managedCreationInPlace` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `SessionTurn` ADD KEY `SessionTurn_sessionId_startedAt_terminalAt_idx` (`sessionId`,`startedAt`,`terminalAt`);
ALTER TABLE `TeamCredentialResource` ADD `quotaVisible` tinyint(1) NOT NULL DEFAULT '1';
ALTER TABLE `TerminalAuthRequest` ADD KEY `TerminalAuthRequest_createdAt_idx` (`createdAt`);
ALTER TABLE `UsageEvent` ADD KEY `UsageEvent_observedAt_idx` (`observedAt`);
ALTER TABLE `ConnectedServiceAuthGroupMember` ADD CONSTRAINT `csagm_credential_fkey` FOREIGN KEY (`accountId`, `qualified_service_digest`, `qualified_identity_digest`, `credential_id`) REFERENCES `ServiceAccountToken` (`accountId`, `qualified_service_digest`, `qualified_identity_digest`, `id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ConnectedServiceAuthGroupMember` ADD CONSTRAINT `csagm_group_fkey` FOREIGN KEY (`accountId`, `qualified_service_digest`, `qualified_group_digest`, `groupDbId`) REFERENCES `ConnectedServiceAuthGroup` (`accountId`, `qualified_service_digest`, `qualified_group_digest`, `id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ConnectedServiceAuthGroupMember` ADD CONSTRAINT `csagm_team_resource_fkey` FOREIGN KEY (`team_credential_resource_id`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261202172000_hosted_voice_lease_reservation/migration.sql (verbatim)
ALTER TABLE `VoiceSessionLease`
    CHANGE COLUMN `elevenLabsAgentId` `providerBindingRef` VARCHAR(191) NULL,
    ADD COLUMN `reservedSeconds` INTEGER NULL;

UPDATE `VoiceSessionLease`
SET `reservedSeconds` = GREATEST(0, ROUND(TIMESTAMPDIFF(MICROSECOND, `createdAt`, `expiresAt`) / 1000000));

ALTER TABLE `VoiceSessionLease` MODIFY COLUMN `reservedSeconds` INTEGER NOT NULL;
-- ==== schema: MySQL catalog (20261202210000_deployment_analytics_events .. 20261204000500_hosted_deployment_receipt)
ALTER TABLE `Automation` DROP FOREIGN KEY `Automation_deploymentEnvironmentId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_environmentId_fkey`;
ALTER TABLE `DeploymentDomain` DROP FOREIGN KEY `DeploymentDomain_environmentId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_buildMachineId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_contentArtifactId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_controllerMachineId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_createdByAccountId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_edgeMachineId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewCompanionOfEnvironmentId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewRepositoryId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewTargetLinkId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewTemplateEnvironmentId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_projectSourceId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_runtimeTargetLinkId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_telemetryMachineId_fkey`;
ALTER TABLE `DeploymentEnvironmentDeployer` DROP FOREIGN KEY `DeploymentEnvironmentDeployer_environmentId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_environmentId_fkey`;
ALTER TABLE `MachineSecretGrant` DROP FOREIGN KEY `MachineSecretGrant_environmentId_fkey`;
ALTER TABLE `PluginWebhookDelivery` DROP FOREIGN KEY `PluginWebhookDelivery_accountId_fkey`;
ALTER TABLE `PluginWebhookDelivery` DROP FOREIGN KEY `PluginWebhookDelivery_endpointId_fkey`;
ALTER TABLE `PluginWebhookDelivery` DROP FOREIGN KEY `PluginWebhookDelivery_routeId_fkey`;
ALTER TABLE `PluginWebhookEndpoint` DROP FOREIGN KEY `PluginWebhookEndpoint_accountId_fkey`;
ALTER TABLE `PluginWebhookEndpoint` DROP FOREIGN KEY `PluginWebhookEndpoint_routeId_fkey`;
ALTER TABLE `PluginWebhookEndpointOperation` DROP FOREIGN KEY `PluginWebhookEndpointOperation_endpointId_fkey`;
ALTER TABLE `PluginWebhookRoute` DROP FOREIGN KEY `PluginWebhookRoute_accountEndpointId_fkey`;
ALTER TABLE `Deployment` ADD `acceptedHostedOperation` json DEFAULT NULL;
ALTER TABLE `DeploymentEnvironment` ADD `analyticsPublicKeyHash` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `controllerMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `telemetryEventsEnabled` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `PluginWebhookDelivery` DROP CHECK `PluginWebhookDelivery_verifier_kind_check`, ADD `automationRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `executionTarget` json DEFAULT NULL, ADD `repliedAt` datetime(3) DEFAULT NULL, ADD `statusNoticeOutcome` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `statusNoticeSentAt` datetime(3) DEFAULT NULL, MODIFY COLUMN `targetMachineId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL, MODIFY COLUMN `targetMachineInstallationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL, MODIFY COLUMN `targetMaterializationId` varchar(256) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL, ADD KEY `plugin_webhook_delivery_account_run_idx` (`accountId`,`automationRunId`), ADD CONSTRAINT `PluginWebhookDelivery_verifier_kind_check` CHECK ((`verifierKind` in (_ascii'github_hmac_sha256_v1',_ascii'sentry_hmac_sha256_v1',_ascii'capabilityUrl_v1',_ascii'gitlab_token_v1',_ascii'bitbucket_hmac_sha256_v1',_ascii'telegram_secret_token_v1',_ascii'slack_events_hmac_v1',_ascii'inbound_email_webhook_v1',_ascii'discord_gateway_v1')));
ALTER TABLE `PluginWebhookEndpoint` DROP CHECK `PluginWebhookEndpoint_provider_installation_check`, ADD `executionTarget` json DEFAULT NULL, MODIFY COLUMN `providerInstallationId` varchar(64) CHARACTER SET ascii COLLATE ascii_bin DEFAULT NULL, ADD `routingPolicy` json DEFAULT NULL, ADD `telegramStatusNoticeBinding` json DEFAULT NULL, ADD CONSTRAINT `PluginWebhookEndpoint_provider_installation_check` CHECK ((((`routingKind` = _ascii'accountEndpoint') and (`providerInstallationId` is null)) or ((`routingKind` = _ascii'providerInstallation') and ((`providerInstallationId` is not null) or ((`releasedAt` is not null) and (`enabled` = false))))));
ALTER TABLE `PluginWebhookRoute` DROP CHECK `PluginWebhookRoute_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookRoute_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1',_utf8mb4'bitbucket_hmac_sha256_v1',_utf8mb4'telegram_secret_token_v1',_utf8mb4'slack_events_hmac_v1',_utf8mb4'inbound_email_webhook_v1',_utf8mb4'discord_gateway_v1')));
ALTER TABLE `VoiceSessionLease` ADD `attestedDurationSeconds` int DEFAULT NULL, ADD `claimedAt` datetime(3) DEFAULT NULL, ADD `endedAt` datetime(3) DEFAULT NULL;
ALTER TABLE `Automation` ADD CONSTRAINT `Automation_deploymentEnvironmentId_fkey` FOREIGN KEY (`deploymentEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_buildMachineId_fkey` FOREIGN KEY (`buildMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_controllerMachineId_fkey` FOREIGN KEY (`controllerMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_edgeMachineId_fkey` FOREIGN KEY (`edgeMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewCompanionOfEnvironmentId_fkey` FOREIGN KEY (`previewCompanionOfEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewRepositoryId_fkey` FOREIGN KEY (`previewRepositoryId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewTargetLinkId_fkey` FOREIGN KEY (`previewTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewTemplateEnvironmentId_fkey` FOREIGN KEY (`previewTemplateEnvironmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_projectSourceId_fkey` FOREIGN KEY (`projectSourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_runtimeTargetLinkId_fkey` FOREIGN KEY (`runtimeTargetLinkId`) REFERENCES `DeploymentTargetLink` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_telemetryMachineId_fkey` FOREIGN KEY (`telemetryMachineId`) REFERENCES `Machine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironmentDeployer` ADD CONSTRAINT `DeploymentEnvironmentDeployer_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_environmentId_fkey` FOREIGN KEY (`environmentId`) REFERENCES `DeploymentEnvironment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookDelivery` ADD CONSTRAINT `PluginWebhookDelivery_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookDelivery` ADD CONSTRAINT `PluginWebhookDelivery_endpointId_fkey` FOREIGN KEY (`endpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookDelivery` ADD CONSTRAINT `PluginWebhookDelivery_routeId_fkey` FOREIGN KEY (`routeId`) REFERENCES `PluginWebhookRoute` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookEndpoint` ADD CONSTRAINT `PluginWebhookEndpoint_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `PluginWebhookEndpoint` ADD CONSTRAINT `PluginWebhookEndpoint_routeId_fkey` FOREIGN KEY (`routeId`) REFERENCES `PluginWebhookRoute` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookEndpointOperation` ADD CONSTRAINT `PluginWebhookEndpointOperation_endpointId_fkey` FOREIGN KEY (`endpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PluginWebhookRoute` ADD CONSTRAINT `PluginWebhookRoute_accountEndpointId_fkey` FOREIGN KEY (`accountEndpointId`) REFERENCES `PluginWebhookEndpoint` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20261204000500_redact_e2ee_domain_origins/migration.sql (verbatim)
-- Keep verification while removing historical E2EE Domain addresses.
UPDATE `DeploymentDomain` AS domain
JOIN `Artifact` AS artifact ON artifact.`id` = domain.`contentArtifactId`
JOIN `Account` AS owner_account ON owner_account.`id` = artifact.`accountId`
SET domain.`capturedPlacements` = JSON_SET(JSON_REMOVE(domain.`capturedPlacements`, '$.analyticsOrigin'), '$.publicHttpsVerified', CAST('true' AS JSON))
WHERE owner_account.`encryptionMode` = 'e2ee'
    AND JSON_TYPE(JSON_EXTRACT(domain.`capturedPlacements`, '$.analyticsOrigin')) = 'STRING';

WITH captures AS (
    SELECT domain.`id`, ordinal.position,
        JSON_EXTRACT(domain.`capturedPlacements`, CONCAT('$[', ordinal.position - 1, ']')) AS placement
    FROM `DeploymentDomain` AS domain
    JOIN `Artifact` AS artifact ON artifact.`id` = domain.`contentArtifactId`
    JOIN `Account` AS owner_account ON owner_account.`id` = artifact.`accountId`
    JOIN JSON_TABLE(CASE WHEN JSON_TYPE(domain.`capturedPlacements`) = 'ARRAY'
        AND owner_account.`encryptionMode` = 'e2ee'
        AND JSON_CONTAINS_PATH(domain.`capturedPlacements`, 'one', '$[*].analyticsOrigin')
        THEN domain.`capturedPlacements` ELSE JSON_ARRAY() END,
        '$[*]' COLUMNS (position FOR ORDINALITY)) AS ordinal
), classified AS (
    SELECT *, JSON_TYPE(JSON_EXTRACT(placement, '$.analyticsOrigin')) = 'STRING' AS legacy
    FROM captures
), converted AS (
    SELECT `id`, ROW_NUMBER() OVER (PARTITION BY `id` ORDER BY position) AS first_capture,
        MAX(legacy) OVER (PARTITION BY `id`) AS has_legacy,
        JSON_ARRAYAGG(CAST(CASE WHEN legacy
            THEN JSON_SET(JSON_REMOVE(placement, '$.analyticsOrigin'), '$.publicHttpsVerified', CAST('true' AS JSON))
            ELSE placement END AS JSON)) OVER (PARTITION BY `id` ORDER BY position
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS placements
    FROM classified
)
UPDATE `DeploymentDomain` AS domain JOIN converted ON domain.`id` = converted.`id`
SET domain.`capturedPlacements` = converted.placements
WHERE converted.first_capture = 1 AND converted.has_legacy = 1;
-- ==== schema: MySQL catalog (20261204115500_hosted_voice_packs_and_usage_bucket .. 20261205213000_account_pq_signing_enrollment)
CREATE TABLE `HostedSandboxLease` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `managedMachineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `provider` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resourceTier` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `providerResourceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `resource` json DEFAULT NULL,
  `reservedCredits` int NOT NULL,
  `includedReservedCredits` int NOT NULL,
  `settledCredits` int NOT NULL DEFAULT '0',
  `startedAt` datetime(3) DEFAULT NULL,
  `hibernatedAt` datetime(3) DEFAULT NULL,
  `endedAt` datetime(3) DEFAULT NULL,
  `expiresAt` datetime(3) NOT NULL,
  `fenceToken` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `HostedSandboxLease_managedMachineId_key` (`managedMachineId`),
  KEY `HostedSandboxLease_accountId_status_idx` (`accountId`,`status`),
  KEY `HostedSandboxLease_status_expiresAt_idx` (`status`,`expiresAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `HostedUsageBucket` (
  `ownerKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `ownerId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `period` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `metric` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `reserved` int NOT NULL DEFAULT '0',
  `settled` int NOT NULL DEFAULT '0',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`ownerKind`,`ownerId`,`period`,`metric`),
  KEY `HostedUsageBucket_period_metric_idx` (`period`,`metric`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SandboxCreditEntry` (
  `key` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `bucket` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `credits` int NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`key`),
  KEY `SandboxCreditEntry_accountId_bucket_idx` (`accountId`,`bucket`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionManagerNotice` (
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `revision` int NOT NULL DEFAULT '1',
  `acknowledged` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (`sessionId`),
  KEY `SessionManagerNotice_account_pending_idx` (`accountId`,`acknowledged`,`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionUsageLimitWait` (
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `armed` tinyint(1) NOT NULL,
  `intentRevision` int NOT NULL,
  `dueAtMs` bigint DEFAULT NULL,
  PRIMARY KEY (`sessionId`),
  KEY `SessionUsageLimitWait_account_armed_idx` (`accountId`,`armed`,`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `VoicePackCreditEntry` (
  `key` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `polarOrderId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `seconds` int NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`key`),
  KEY `VoicePackCreditEntry_accountId_idx` (`accountId`),
  KEY `VoicePackCreditEntry_accountId_polarOrderId_idx` (`accountId`,`polarOrderId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `planVoiceBillingBlocked` tinyint(1) NOT NULL DEFAULT '0', ADD `pqEnrollmentIncumbentSignature` longblob, ADD `pqEnrollmentPossessionSignature` longblob, ADD `pqEnrollmentPredecessorInstallations` json DEFAULT NULL, ADD `pqSigningPublicKey` longblob, ADD `xWingContentPublicKey` longblob;
ALTER TABLE `Automation` ADD `cloudJobKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudMediaHandoffs` json DEFAULT NULL, ADD `cloudScheduledPostId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudSiteId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Automation_account_cloud_site_idx` (`accountId`,`cloudSiteId`,`deletedAt`,`id`);
ALTER TABLE `AutomationRun` ADD `admittedPresetPlacement` json DEFAULT NULL, ADD `claimedByWorkerId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudJobKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudMediaHandoffs` json DEFAULT NULL, ADD `cloudScheduledPostId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudSiteId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AutomationRun_cloud_due_idx` (`cloudJobKind`,`state`,`dueAt`), ADD KEY `AutomationRun_cloud_lease_idx` (`cloudJobKind`,`state`,`leaseExpiresAt`);
ALTER TABLE `Team` ADD `planVoiceBillingBlocked` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `VoiceConversation` ADD `providerUsage` json DEFAULT NULL;
ALTER TABLE `VoiceSessionLease` ADD `lastHeartbeatAt` datetime(3) DEFAULT NULL, ADD `packReservedSeconds` int NOT NULL DEFAULT '0', ADD `providerUsage` json DEFAULT NULL, ADD `purpose` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'conversation';
ALTER TABLE `HostedSandboxLease` ADD CONSTRAINT `HostedSandboxLease_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SandboxCreditEntry` ADD CONSTRAINT `SandboxCreditEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionManagerNotice` ADD CONSTRAINT `SessionManagerNotice_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionUsageLimitWait` ADD CONSTRAINT `SessionUsageLimitWait_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `VoicePackCreditEntry` ADD CONSTRAINT `VoicePackCreditEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261205214500_machine_installation_key_provenance/migration.sql (verbatim)
ALTER TABLE `Machine` ADD COLUMN `installationKeyIsPredecessor` BOOLEAN NOT NULL DEFAULT false;
UPDATE `Machine` SET `installationKeyIsPredecessor` = true;
-- ==== schema: MySQL catalog (20261205214600_account_scoped_write_policy .. 20261205230000_operator_economics)
CREATE TABLE `AccountDailyCostRollup` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `dayKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `voiceCents` int NOT NULL DEFAULT '0',
  `analyticsCents` int NOT NULL DEFAULT '0',
  `growthCents` int NOT NULL DEFAULT '0',
  `alwaysOnCents` int NOT NULL DEFAULT '0',
  `sandboxCents` int NOT NULL DEFAULT '0',
  `storageCents` int NOT NULL DEFAULT '0',
  `relayCents` int NOT NULL DEFAULT '0',
  `resetsEstimatedCents` int NOT NULL DEFAULT '0',
  `totalCents` int NOT NULL DEFAULT '0',
  `measuredMask` int NOT NULL DEFAULT '0',
  `vaultBytes` bigint NOT NULL DEFAULT '0',
  `artifactBytes` bigint NOT NULL DEFAULT '0',
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`accountId`,`dayKey`),
  KEY `AccountDailyCostRollup_dayKey_idx` (`dayKey`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `BillingRevenueEntry` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `provider` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `externalId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `relatedEntryId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `providerTransactionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `disputeId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `grossCents` int NOT NULL,
  `feeCents` int NOT NULL DEFAULT '0',
  `feeEstimated` tinyint(1) NOT NULL DEFAULT '1',
  `netCents` int NOT NULL,
  `currency` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `featureKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `occurredAt` datetime(3) NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `BillingRevenueEntry_accountId_occurredAt_idx` (`accountId`,`occurredAt`),
  KEY `BillingRevenueEntry_occurredAt_currency_idx` (`occurredAt`,`currency`),
  KEY `BillingRevenueEntry_relatedEntryId_idx` (`relatedEntryId`),
  KEY `BillingRevenueEntry_provider_providerTransactionId_idx` (`provider`,`providerTransactionId`),
  KEY `BillingRevenueEntry_provider_disputeId_idx` (`provider`,`disputeId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `OperatorCostRateVersion` (
  `version` int NOT NULL,
  `rates` json NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `OperatorFixedCostEntry` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `monthKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `category` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `amountCents` int NOT NULL,
  `currency` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'usd',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `OperatorFixedCostEntry_monthKey_currency_idx` (`monthKey`,`currency`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `accountScopedWriteV2At` datetime(3) DEFAULT NULL;
ALTER TABLE `VoiceConversation` ADD KEY `VoiceConversation_createdAt_id_idx` (`createdAt`,`id`);
ALTER TABLE `BillingRevenueEntry` ADD CONSTRAINT `BillingRevenueEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `BillingRevenueEntry` ADD CONSTRAINT `BillingRevenueEntry_relatedEntryId_fkey` FOREIGN KEY (`relatedEntryId`) REFERENCES `BillingRevenueEntry` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20261206000000_cloud_plan_grants/migration.sql (verbatim)
-- CreateTable
CREATE TABLE `PlanGrant` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `planId` VARCHAR(191) NOT NULL,
    `source` VARCHAR(191) NOT NULL,
    `startsAt` DATETIME(3) NOT NULL,
    `endsAt` DATETIME(3) NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `PlanGrant_accountId_revokedAt_endsAt_idx`(`accountId`, `revokedAt`, `endsAt`),
    INDEX `PlanGrant_startsAt_endsAt_idx`(`startsAt`, `endsAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UsageGrantBatch` (
    `id` VARCHAR(191) NOT NULL,
    `meter` VARCHAR(191) NOT NULL,
    `amount` INTEGER NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `selection` JSON NULL,
    `cursor` VARCHAR(191) NULL,
    `issuedByAccountId` VARCHAR(191) NULL,
    `completedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `UsageGrantBatch_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `UsageGrant` (
    `id` VARCHAR(191) NOT NULL,
    `ownerKind` VARCHAR(64) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NULL,
    `teamId` VARCHAR(191) NULL,
    `meter` VARCHAR(64) NOT NULL,
    `period` VARCHAR(64) NULL,
    `amount` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NULL,
    `status` VARCHAR(32) NOT NULL,
    `redeemedAt` DATETIME(3) NULL,
    `tokenHash` VARCHAR(191) NULL,
    `batchId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `UsageGrant_tokenHash_key`(`tokenHash`),
    INDEX `UsageGrant_ownerKind_ownerId_meter_period_status_idx`(`ownerKind`, `ownerId`, `meter`, `period`, `status`),
    INDEX `UsageGrant_accountId_meter_status_period_idx`(`accountId`, `meter`, `status`, `period`),
    INDEX `UsageGrant_teamId_meter_status_period_idx`(`teamId`, `meter`, `status`, `period`),
    UNIQUE INDEX `UsageGrant_batchId_accountId_meter_key`(`batchId`, `accountId`, `meter`),
    UNIQUE INDEX `UsageGrant_batchId_teamId_meter_key`(`batchId`, `teamId`, `meter`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `HostedUsageAttribution` (
    `ownerKind` VARCHAR(64) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `period` VARCHAR(64) NOT NULL,
    `metric` VARCHAR(64) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `reserved` INTEGER NOT NULL DEFAULT 0,
    `settled` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `HostedUsageAttribution_accountId_period_metric_idx`(`accountId`, `period`, `metric`),
    PRIMARY KEY (`ownerKind`, `ownerId`, `period`, `metric`, `accountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


-- Preserve existing manual awards before the column-only bypass is removed.
INSERT INTO `PlanGrant` (`id`, `accountId`, `planId`, `source`, `startsAt`, `endsAt`, `updatedAt`)
SELECT CONCAT('legacy:', `id`), `id`, `plan`, 'legacy', `createdAt`, `planEndsAt`, CURRENT_TIMESTAMP(3)
FROM `Account` WHERE `planSource` = 'manual' AND `plan` IS NOT NULL;

-- CreateIndex
CREATE INDEX `Account_plan_planEndsAt_idx` ON `Account`(`plan`, `planEndsAt`);

-- AddForeignKey
ALTER TABLE `PlanGrant` ADD CONSTRAINT `PlanGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UsageGrant` ADD CONSTRAINT `UsageGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UsageGrant` ADD CONSTRAINT `UsageGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `UsageGrant` ADD CONSTRAINT `UsageGrant_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `UsageGrantBatch`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `HostedUsageAttribution` ADD CONSTRAINT `HostedUsageAttribution_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: MySQL catalog (20261206010000_team_seat_requests .. 20261206042200_machine_content_root_upgrade)
CREATE TABLE `TeamSeatRequest` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `invitationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `requestedRole` enum('owner','admin','member','guest') COLLATE utf8mb4_unicode_ci NOT NULL,
  `historyAccess` enum('all_existing','from_membership') COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` enum('pending_approval','pending_confirmation','confirmed','cancelled') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending_approval',
  `provisionedIdentityId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `teamIdentityConnectionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `TeamSeatRequest_teamId_accountId_key` (`teamId`,`accountId`),
  UNIQUE KEY `TeamSeatRequest_invitationId_key` (`invitationId`),
  KEY `TeamSeatRequest_teamId_status_createdAt_id_idx` (`teamId`,`status`,`createdAt`,`id`),
  KEY `TeamSeatRequest_accountId_fkey` (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Machine` ADD `contentRootUpgradeV1` json DEFAULT NULL;
ALTER TABLE `Session` ADD `recordAssociationKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Session_account_record_association_idx` (`accountId`,`recordAssociationKey`,`createdAt`,`id`);
ALTER TABLE `Team` ADD `autoApproveSeats` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `TeamSeatRequest` ADD CONSTRAINT `TeamSeatRequest_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamSeatRequest` ADD CONSTRAINT `TeamSeatRequest_invitationId_fkey` FOREIGN KEY (`invitationId`) REFERENCES `TeamInvitation` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TeamSeatRequest` ADD CONSTRAINT `TeamSeatRequest_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261206050000_invalidate_predecessor_pairing_requests/migration.sql (verbatim)
-- Pairing responses and pending receiver requests from 0.2 must not cross the cutover.
DELETE FROM `AccountAuthRequest`;
DELETE FROM `TerminalAuthRequest`;
DELETE FROM `AuthPairingSession` WHERE `flow` = 'direct_qr' AND `requestedBindingProof` IS NULL;
-- ==== schema: MySQL catalog (20261206050000_linear_webhook_verifier .. 20261206121000_community_index)
ALTER TABLE `AuthPairingSession` DROP FOREIGN KEY `AuthPairingSession_accountId_fkey`;
CREATE TABLE `AccountReferralAttribution` (
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `referralCode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `CommunityIndexFollow` (
  `creatorAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `followerAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`creatorAccountId`,`followerAccountId`),
  KEY `community_follow_follower_first` (`followerAccountId`,`creatorAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `CommunityIndexLike` (
  `listingId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`listingId`,`accountId`),
  KEY `community_like_account` (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `CommunityIndexListing` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `slug` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `publisherAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `publisherByline` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `title` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `summary` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `markdownDescription` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `galleryKeys` json NOT NULL,
  `tags` json NOT NULL,
  `cover` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `category` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `license` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'live',
  `restrictionReason` longtext COLLATE utf8mb4_unicode_ci,
  `restrictedBy` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `restrictedAt` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `CommunityIndexListing_slug_key` (`slug`),
  KEY `community_listing_publisher_order` (`publisherAccountId`,`updatedAt`,`id`),
  KEY `community_listing_discovery` (`status`,`slug`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `CommunityIndexReport` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `listingId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `reporterAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `kind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `details` longtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'open',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `community_report_queue` (`status`,`createdAt`,`id`),
  KEY `community_report_listing_status` (`listingId`,`status`),
  KEY `CommunityIndexReport_reporterAccountId_fkey` (`reporterAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `CommunityIndexUse` (
  `listingId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`listingId`,`accountId`),
  KEY `community_use_account` (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `CommunityIndexVersion` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `listingId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `version` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `changelog` longtext COLLATE utf8mb4_unicode_ci,
  `payloadBytes` longblob NOT NULL,
  `assetPackMetadata` json DEFAULT NULL,
  `byteSize` bigint NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `community_version_exact` (`listingId`,`version`),
  KEY `community_version_order` (`listingId`,`createdAt`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PublicShareGuestGrant` (
  `publicShareId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `guestSecretHash` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`publicShareId`,`guestSecretHash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `accountScopedResealComplete` tinyint(1) NOT NULL DEFAULT '0', ADD `pqRecoveryHistoryCapsule` longblob, ADD `pqRecoveryRotationProofV1` json DEFAULT NULL;
ALTER TABLE `AuthPairingSession` MODIFY COLUMN `requestedPublicKey` text COLLATE utf8mb4_unicode_ci;
ALTER TABLE `AutomationRun` ADD `workflowHasCleanup` tinyint(1) DEFAULT NULL;
ALTER TABLE `DiscussionMessage` ADD `publicReviewEmail` json DEFAULT NULL, ADD `publicReviewGuestHash` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `publicReviewHidden` tinyint(1) NOT NULL DEFAULT '0', ADD `publicReviewReplyGuestHash` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `Machine` ADD `installationXWingPublicKey` longblob;
ALTER TABLE `PluginWebhookDelivery` DROP CHECK `PluginWebhookDelivery_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookDelivery_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1',_utf8mb4'bitbucket_hmac_sha256_v1',_utf8mb4'telegram_secret_token_v1',_utf8mb4'slack_events_hmac_v1',_utf8mb4'inbound_email_webhook_v1',_utf8mb4'discord_gateway_v1',_utf8mb4'linear_hmac_sha256_v1')));
ALTER TABLE `PluginWebhookRoute` DROP CHECK `PluginWebhookRoute_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookRoute_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1',_utf8mb4'bitbucket_hmac_sha256_v1',_utf8mb4'telegram_secret_token_v1',_utf8mb4'slack_events_hmac_v1',_utf8mb4'inbound_email_webhook_v1',_utf8mb4'discord_gateway_v1',_utf8mb4'linear_hmac_sha256_v1')));
ALTER TABLE `PublicSessionShare` ADD `commentMode` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'off', ADD `commentVisibility` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'own_and_replies', ADD `reviewDiscussionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sealedDiscussionKey` longblob, ADD UNIQUE KEY `PublicSessionShare_reviewDiscussionId_key` (`reviewDiscussionId`);
ALTER TABLE `AccountReferralAttribution` ADD CONSTRAINT `AccountReferralAttribution_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AuthPairingSession` ADD CONSTRAINT `AuthPairingSession_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexFollow` ADD CONSTRAINT `CommunityIndexFollow_creatorAccountId_fkey` FOREIGN KEY (`creatorAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexFollow` ADD CONSTRAINT `CommunityIndexFollow_followerAccountId_fkey` FOREIGN KEY (`followerAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexLike` ADD CONSTRAINT `CommunityIndexLike_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexLike` ADD CONSTRAINT `CommunityIndexLike_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexListing` ADD CONSTRAINT `CommunityIndexListing_publisherAccountId_fkey` FOREIGN KEY (`publisherAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexReport` ADD CONSTRAINT `CommunityIndexReport_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexReport` ADD CONSTRAINT `CommunityIndexReport_reporterAccountId_fkey` FOREIGN KEY (`reporterAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexUse` ADD CONSTRAINT `CommunityIndexUse_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexUse` ADD CONSTRAINT `CommunityIndexUse_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CommunityIndexVersion` ADD CONSTRAINT `CommunityIndexVersion_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_reviewDiscussionId_fkey` FOREIGN KEY (`reviewDiscussionId`) REFERENCES `Discussion` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `PublicShareGuestGrant` ADD CONSTRAINT `PublicShareGuestGrant_publicShareId_fkey` FOREIGN KEY (`publicShareId`) REFERENCES `PublicSessionShare` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261206121500_public_artifact_review_history/migration.sql (verbatim)
ALTER TABLE `Discussion` ADD COLUMN `publicReviewArtifactId` VARCHAR(191);
UPDATE `Discussion` SET `publicReviewArtifactId` = (SELECT `artifactId` FROM `PublicSessionShare` WHERE `reviewDiscussionId` = `Discussion`.`id`) WHERE `id` IN (SELECT `reviewDiscussionId` FROM `PublicSessionShare` WHERE `artifactId` IS NOT NULL);
CREATE INDEX `Discussion_publicReviewArtifact_idx` ON `Discussion`(`ownerAccountId`, `publicReviewArtifactId`, `id`);
-- ==== schema: MySQL catalog (20261206153000_message_reactions .. 20261210023600_automation_run_hosted_data_view_delivery_outcome)
ALTER TABLE `AccessKey` DROP FOREIGN KEY `AccessKey_sessionId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_sessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceExecutionRunSessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceWorkflowRunId_fkey`;
ALTER TABLE `AccountSessionReadState` DROP FOREIGN KEY `AccountSessionReadState_sessionId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_accountId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_automationId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_claimedByMachineId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_managedCreationId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_originSessionId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_producedSessionId_fkey`;
ALTER TABLE `AutomationRunAssignment` DROP FOREIGN KEY `AutomationRunAssignment_runId_fkey`;
ALTER TABLE `AutomationRunEvent` DROP FOREIGN KEY `AutomationRunEvent_runId_fkey`;
ALTER TABLE `DiscussionParticipant` DROP FOREIGN KEY `DiscussionParticipant_sessionId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_sessionId_fkey`;
ALTER TABLE `PublicShareGuestGrant` DROP FOREIGN KEY `PublicShareGuestGrant_publicShareId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_accountId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_createdByApiTokenId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_managedCreationId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_primaryTeamId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_responsibleAccountId_fkey`;
ALTER TABLE `SessionAppearance` DROP FOREIGN KEY `SessionAppearance_sessionId_fkey`;
ALTER TABLE `SessionAttentionStanding` DROP FOREIGN KEY `SessionAttentionStanding_sessionId_fkey`;
ALTER TABLE `SessionDataKeyEnvelope` DROP FOREIGN KEY `SessionDataKeyEnvelope_sessionId_fkey`;
ALTER TABLE `SessionFolderAssignment` DROP FOREIGN KEY `SessionFolderAssignment_sessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_destinationSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceExecutionRunSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceWorkflowRunId_fkey`;
ALTER TABLE `SessionManagerNotice` DROP FOREIGN KEY `SessionManagerNotice_sessionId_fkey`;
ALTER TABLE `SessionMessage` DROP FOREIGN KEY `SessionMessage_sessionId_fkey`;
ALTER TABLE `SessionPendingMessage` DROP FOREIGN KEY `SessionPendingMessage_sessionId_fkey`;
ALTER TABLE `SessionPin` DROP FOREIGN KEY `SessionPin_sessionId_fkey`;
ALTER TABLE `SessionShare` DROP FOREIGN KEY `SessionShare_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustody` DROP FOREIGN KEY `SessionSubagentCustody_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustodyReceipt` DROP FOREIGN KEY `SessionSubagentCustodyReceipt_sessionId_fkey`;
ALTER TABLE `SessionSystemRecord` DROP FOREIGN KEY `SessionSystemRecord_sessionId_fkey`;
ALTER TABLE `SessionTagAssignment` DROP FOREIGN KEY `SessionTagAssignment_sessionId_fkey`;
ALTER TABLE `SessionTeamCredentialBinding` DROP FOREIGN KEY `SessionTeamCredentialBinding_sessionId_fkey`;
ALTER TABLE `SessionTurn` DROP FOREIGN KEY `SessionTurn_sessionId_fkey`;
ALTER TABLE `SessionTurnMutationReceipt` DROP FOREIGN KEY `SessionTurnMutationReceipt_sessionId_fkey`;
ALTER TABLE `SessionUsageLimitWait` DROP FOREIGN KEY `SessionUsageLimitWait_sessionId_fkey`;
ALTER TABLE `UsageEvent` DROP FOREIGN KEY `UsageEvent_sessionId_fkey`;
ALTER TABLE `UsageReport` DROP FOREIGN KEY `UsageReport_sessionId_fkey`;
ALTER TABLE `WorkflowRunDataKeyEnvelope` DROP FOREIGN KEY `WorkflowRunDataKeyEnvelope_runId_fkey`;
ALTER TABLE `WorkflowRunInvocation` DROP FOREIGN KEY `WorkflowRunInvocation_runId_fkey`;
CREATE TABLE `AccountLegalAcceptance` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `termsVersion` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `acceptedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `context` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AccountLegalAcceptance_accountId_termsVersion_context_key` (`accountId`,`termsVersion`,`context`),
  KEY `AccountLegalAcceptance_accountId_acceptedAt_idx` (`accountId`,`acceptedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AlwaysOnAddOnChange` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `addOn` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `productId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `units` bigint NOT NULL,
  `phase` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `effect` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AlwaysOnAddOnChange_accountId_productId_key` (`accountId`,`productId`),
  KEY `AlwaysOnAddOnChange_phase_accountId_idx` (`phase`,`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `AppleReferralCodeAllocation` (
  `digest` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `productId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `offerId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `issuedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`digest`),
  UNIQUE KEY `AppleReferralCodeAllocation_accountId_key` (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactSharedFolder` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `parentId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `projectKey` text COLLATE utf8mb4_unicode_ci,
  `name` text COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`id`),
  KEY `ArtifactSharedFolder_parentId_idx` (`parentId`),
  KEY `ArtifactSharedFolder_accountId_idx` (`accountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ArtifactSharedFolderGrant` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `folderId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `principalKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `teamGroupId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `accessLevel` enum('view','comment','edit','admin') COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `ArtifactSharedFolderGrant_folderId_accountId_key` (`folderId`,`accountId`),
  UNIQUE KEY `ArtifactSharedFolderGrant_folderId_teamId_key` (`folderId`,`teamId`),
  UNIQUE KEY `ArtifactSharedFolderGrant_folderId_teamGroupId_key` (`folderId`,`teamGroupId`),
  KEY `ArtifactSharedFolderGrant_accountId_folderId_idx` (`accountId`,`folderId`),
  KEY `ArtifactSharedFolderGrant_teamId_folderId_idx` (`teamId`,`folderId`),
  KEY `ArtifactSharedFolderGrant_teamGroupId_folderId_idx` (`teamGroupId`,`folderId`),
  KEY `ArtifactSharedFolderGrant_createdByAccountId_idx` (`createdByAccountId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `CustomerReferralReward` (
  `firstOrderId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `referrerId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `state` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending',
  `friendAmountMinor` int NOT NULL DEFAULT '0',
  `renewalOrderId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `polarDiscountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `playDeferralProductId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `playDeferralEndsAt` datetime(3) DEFAULT NULL,
  `earnedAt` datetime(3) DEFAULT NULL,
  `deliveredAt` datetime(3) DEFAULT NULL,
  `appleCodeDigest` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `appleRedemptionTransactionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`firstOrderId`),
  UNIQUE KEY `CustomerReferralReward_polarDiscountId_key` (`polarDiscountId`),
  UNIQUE KEY `CustomerReferralReward_appleCodeDigest_key` (`appleCodeDigest`),
  UNIQUE KEY `CustomerReferralReward_appleRedemptionTransactionId_key` (`appleRedemptionTransactionId`),
  KEY `CustomerReferralReward_referrerId_earnedAt_idx` (`referrerId`,`earnedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `DataView` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `viewArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `visibleTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `sourceKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sourceRef` json NOT NULL,
  `sourceContentDigest` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `revision` int NOT NULL,
  `hostedSourceCiphertext` longblob NOT NULL,
  `rowLimit` int NOT NULL,
  `outputBytesLimit` int NOT NULL,
  `engine` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `credentialResourceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `credentialRevision` int DEFAULT NULL,
  `consentedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `invalidatedAt` datetime(3) DEFAULT NULL,
  `invalidatedForViewRevision` int DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `DataView_accountId_invalidatedAt_idx` (`accountId`,`invalidatedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MachineRepairCredential` (
  `machineId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `installationId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `encryptedPrivateKey` blob NOT NULL,
  `publicKey` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `address` text COLLATE utf8mb4_unicode_ci,
  `port` int DEFAULT NULL,
  `hostKey` text COLLATE utf8mb4_unicode_ci,
  `activatedAt` datetime(3) DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`machineId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `MessageReaction` (
  `targetKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `targetId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `actorId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `equalityToken` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `encryptedPayload` json NOT NULL,
  `wakeLocalId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`targetKind`,`targetId`,`actorId`,`equalityToken`),
  KEY `MessageReaction_actor_target_idx` (`actorId`,`targetKind`,`targetId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PolarCustomerReferralDiscount` (
  `discountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `accountId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `productId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `amountMinor` int NOT NULL,
  `scope` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `settledOrderId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`discountId`),
  UNIQUE KEY `PolarCustomerReferralDiscount_checkout_key` (`accountId`,`productId`,`amountMinor`,`scope`),
  UNIQUE KEY `PolarCustomerReferralDiscount_settledOrderId_key` (`settledOrderId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PublicShareGuestReaction` (
  `targetId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `guestGrantId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `equalityToken` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `encryptedPayload` json NOT NULL,
  PRIMARY KEY (`targetId`,`guestGrantId`,`equalityToken`),
  KEY `PublicShareGuestReaction_guest_target_idx` (`guestGrantId`,`targetId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `TeamBillingCancellation` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `immediate` tinyint(1) NOT NULL DEFAULT '0',
  `requestedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `completedAt` datetime(3) DEFAULT NULL,
  `providerOutcome` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `lastProviderFailure` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `TeamBillingCancellation_teamId_completedAt_idx` (`teamId`,`completedAt`),
  KEY `TeamBillingCancellation_completedAt_requestedAt_id_idx` (`completedAt`,`requestedAt`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AccessKey` ADD `machineEnvelope` longblob;
ALTER TABLE `Account` ADD `acceptedTermsAt` datetime(3) DEFAULT NULL, ADD `acceptedTermsVersion` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudMachineDefaultAccess` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'restricted', ADD `customerReferralCode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `machineDriveReach` json DEFAULT NULL, ADD UNIQUE KEY `Account_customerReferralCode_key` (`customerReferralCode`);
ALTER TABLE `AccountDailyCostRollup` ADD `voiceConversationCount` int DEFAULT NULL;
ALTER TABLE `AccountEncryptionTransition` ADD `targetAccountRecipient` json DEFAULT NULL;
ALTER TABLE `AccountPushToken` ADD `signInId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AccountPushToken_accountId_signInId_idx` (`accountId`,`signInId`);
ALTER TABLE `AccountReferralAttribution` ADD `source` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'legacy';
ALTER TABLE `AccountSignIn` ADD `refreshCredentialContext` text COLLATE utf8mb4_unicode_ci, ADD `refreshCredentialDigest` text COLLATE utf8mb4_unicode_ci, ADD `refreshCredentialGeneration` int NOT NULL DEFAULT '0', ADD `refreshCredentialGraceSealed` longblob, ADD `refreshCredentialHistory` json DEFAULT NULL, ADD `refreshCredentialSwappedAt` datetime(3) DEFAULT NULL;
ALTER TABLE `Artifact` ADD `sharedFolderId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Artifact_sharedFolderId_idx` (`sharedFolderId`);
ALTER TABLE `Automation` ADD `armedWorkflowGrant` json DEFAULT NULL, ADD `cloudDataViewId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudDataViewRevision` int DEFAULT NULL, ADD `cloudGscTarget` json DEFAULT NULL;
ALTER TABLE `AutomationRun` DROP CHECK `AutomationRun_cause_arm_check`, ADD `causeSessionLifecycleAttentionKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `causeSessionLifecycleEvent` enum('parentTurnCompleted','parentTurnFailed','parentTurnCancelled','userActionRequired','sessionStarted','sessionArchived','parentTurnStarted','contextNearLimit','usageLimitOrAuthFailed','sessionIdle','costThresholdReached','sessionPrUpdated','turnTestsFailed','planProposed') COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudDataViewId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `cloudDataViewRevision` int DEFAULT NULL, ADD `cloudGrowthUsageReservation` json DEFAULT NULL, ADD `cloudGscTarget` json DEFAULT NULL, ADD `dataViewResultCiphertext` longblob, ADD `dataViewResultRowCount` int DEFAULT NULL, ADD `hostedDataViewDeliveryOutcome` enum('delivered','cooldown') COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD CONSTRAINT `AutomationRun_cause_arm_check` CHECK (((((((`originKind` = _utf8mb4'direct') or ((`causeKind` = _utf8mb4'trigger') and (`idempotencyKey` is null) and (`causeTriggerKind` is not null) and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (((`causeTriggerKind` = _utf8mb4'schedule') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is not null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)) or ((`causeTriggerKind` = _utf8mb4'pluginEvent') and (`causeEventPluginId` is not null) and (`causeEventLocalId` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is not null) and (`triggerEvidenceEnvelope` is not null) and (((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'plain'),false)) and (`occurrenceEvidenceEqualityTag` is null)) or ((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'encrypted'),false)) and (`occurrenceEvidenceEqualityTag` is not null) and (char_length(`occurrenceEvidenceEqualityTag`) = 43) and regexp_like(`occurrenceEvidenceEqualityTag`,_utf8mb4'^[A-Za-z0-9_-]{43}$')))) or ((`causeTriggerKind` = _utf8mb4'sessionLifecycle') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is not null) and (`causeSourceSessionId` is not null) and (((`causeSessionLifecycleEvent` in (_utf8mb4'sessionStarted',_utf8mb4'sessionArchived')) and (`causeSourceTurnId` is null)) or ((`causeSessionLifecycleEvent` in (_utf8mb4'parentTurnStarted',_utf8mb4'parentTurnCompleted',_utf8mb4'parentTurnFailed',_utf8mb4'parentTurnCancelled',_utf8mb4'userActionRequired')) and (`causeSourceTurnId` is not null)) or (`causeSessionLifecycleEvent` in (_utf8mb4'contextNearLimit',_utf8mb4'usageLimitOrAuthFailed',_utf8mb4'sessionIdle',_utf8mb4'costThresholdReached',_utf8mb4'sessionPrUpdated',_utf8mb4'turnTestsFailed',_utf8mb4'planProposed'))) and (`causeSourceSelectorId` is null) and (`causeSessionLifecyclePolicyKind` is not null) and (((`causeSessionLifecycleEvent` = _utf8mb4'userActionRequired') and (`causeSessionLifecycleRequestId` is not null) and (`causeSessionLifecycleRequestKind` is not null)) or ((`causeSessionLifecycleEvent` <> _utf8mb4'userActionRequired') and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null))) and (((`causeSessionLifecyclePolicyKind` = _utf8mb4'nextMatches') and (`causeSessionLifecycleConfiguredCount` > 0)) or ((`causeSessionLifecyclePolicyKind` <> _utf8mb4'nextMatches') and (`causeSessionLifecycleConfiguredCount` is null))) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)))) or ((`causeKind` = _utf8mb4'manual') and (`triggerId` is null) and (`causeTriggerKind` is null) and (`causeTriggerRevision` is null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeOccurredAt` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and ((`occurrenceKey` is null) or (`idempotencyKey` is null)) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null)) or ((`causeKind` = _utf8mb4'conversation') and (`idempotencyKey` is null) and (`causeTriggerKind` is null) and (`causeTriggerRevision` is null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeOccurredAt` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`occurrenceKey` is not null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is not null) and (((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'plain'),false)) and (`occurrenceEvidenceEqualityTag` is null)) or ((0 <> coalesce((json_unquote(json_extract((case when json_valid(`triggerEvidenceEnvelope`) then `triggerEvidenceEnvelope` else NULL end),_utf8mb4'$.t')) = _utf8mb4'encrypted'),false)) and (`occurrenceEvidenceEqualityTag` is not null) and (char_length(`occurrenceEvidenceEqualityTag`) = 43) and regexp_like(`occurrenceEvidenceEqualityTag`,_utf8mb4'^[A-Za-z0-9_-]{43}$'))))) and (`causeRunLifecycleEvidenceJson` is null)) or ((`originKind` = _utf8mb4'automation') and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` = _utf8mb4'runLifecycle') and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (`causeRunLifecycleEvidenceJson` is not null) and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null) and (`idempotencyKey` is null))) and (`causeActionEvidenceJson` is null) and (`causePluginEventEvidenceJson` is null)) or ((`originKind` = _utf8mb4'automation') and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` is not null) and (`causeTriggerKind` = _utf8mb4'action') and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (`causeActionEvidenceJson` is not null) and json_valid(`causeActionEvidenceJson`) and (json_type(`causeActionEvidenceJson`) = _utf8mb4'OBJECT') and (`causeEventPluginId` is null) and (`causeEventLocalId` is null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`causeSourceSelectorId` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null) and (`causeRunLifecycleEvidenceJson` is null) and (`causeOriginRunId` is null) and (`idempotencyKey` is null) and (`causePluginEventEvidenceJson` is null)) or ((`originKind` = _utf8mb4'automation') and (`causeKind` = _utf8mb4'trigger') and (`causeTriggerKind` is not null) and (`causeTriggerKind` = _utf8mb4'pluginEvent') and (`triggerId` is not null) and (`causeTriggerRevision` is not null) and (`causeOccurredAt` is not null) and (`occurrenceKey` is not null) and (`causePluginEventEvidenceJson` is not null) and json_valid(`causePluginEventEvidenceJson`) and (json_type(`causePluginEventEvidenceJson`) = _utf8mb4'OBJECT') and (`causeEventPluginId` is not null) and (`causeEventPluginId` = _utf8mb4'happier.machine.services') and (`causeEventLocalId` is not null) and (`causeEventLocalId` in (_utf8mb4'machine-offline',_utf8mb4'machine-online')) and (`causeSourceSelectorId` is not null) and (`causeScheduledFor` is null) and (`causeSessionLifecycleEvent` is null) and (`causeSourceSessionId` is null) and (`causeSourceTurnId` is null) and (`causeSessionLifecycleRequestId` is null) and (`causeSessionLifecycleRequestKind` is null) and (`causeSessionLifecyclePolicyKind` is null) and (`causeSessionLifecycleConfiguredCount` is null) and (`triggerEvidenceEnvelope` is null) and (`occurrenceEvidenceEqualityTag` is null) and (`causeRunLifecycleEvidenceJson` is null) and (`causeOriginRunId` is null) and (`idempotencyKey` is null) and (`causeActionEvidenceJson` is null))));
ALTER TABLE `AutomationTrigger` ADD KEY `AutomationTrigger_home_monitor_scheduled_v2_idx` (`eventPluginId`,`eventLocalId`,`scheduledAt`,`id`);
ALTER TABLE `BillingRevenueEntry` ADD `nativeReferralChain` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `nativeReferralMilestone` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `BillingRevenueEntry_native_referral_chain_idx` (`accountId`,`nativeReferralChain`);
ALTER TABLE `Deployment` ADD KEY `Deployment_hosted_queued_id_idx` (`state`,`acceptedControllerMachineId`,`id`), ADD KEY `Deployment_hosted_running_startedAt_id_idx` (`state`,`acceptedControllerMachineId`,`startedAt`,`id`);
ALTER TABLE `Machine` ADD `accessClass` enum('full','restricted') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'full', ADD `driveReach` json DEFAULT NULL, ADD `installationBinding` json DEFAULT NULL, ADD `installationDataEncryptionKey` longblob, ADD `maintenancePolicyV1` json DEFAULT NULL, ADD `managedActivityIdleSince` datetime(3) DEFAULT NULL, ADD `managedActivityKind` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Machine_active_live_id_idx` (`active`,`revokedAt`,`replacedByMachineId`,`id`);
ALTER TABLE `MachineSecretGrant` ADD `accountRefreshEnvelope` longtext COLLATE utf8mb4_unicode_ci, ADD `connectedAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `MSG_session_installation_idx` (`sessionId`,`machineId`,`installationId`);
ALTER TABLE `PluginWebhookDelivery` DROP CHECK `PluginWebhookDelivery_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookDelivery_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1',_utf8mb4'bitbucket_hmac_sha256_v1',_utf8mb4'telegram_secret_token_v1',_utf8mb4'slack_events_hmac_v1',_utf8mb4'inbound_email_webhook_v1',_utf8mb4'discord_gateway_v1',_utf8mb4'linear_hmac_sha256_v1',_utf8mb4'standard_webhooks_v1')));
ALTER TABLE `PluginWebhookRoute` DROP CHECK `PluginWebhookRoute_verifier_kind_check`, ADD CONSTRAINT `PluginWebhookRoute_verifier_kind_check` CHECK ((`verifierKind` in (_utf8mb4'github_hmac_sha256_v1',_utf8mb4'sentry_hmac_sha256_v1',_utf8mb4'capabilityUrl_v1',_utf8mb4'gitlab_token_v1',_utf8mb4'bitbucket_hmac_sha256_v1',_utf8mb4'telegram_secret_token_v1',_utf8mb4'slack_events_hmac_v1',_utf8mb4'inbound_email_webhook_v1',_utf8mb4'discord_gateway_v1',_utf8mb4'linear_hmac_sha256_v1',_utf8mb4'standard_webhooks_v1')));
ALTER TABLE `PublicShareGuestGrant` DROP PRIMARY KEY, ADD `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL, ADD PRIMARY KEY (`id`), ADD UNIQUE KEY `PublicShareGuestGrant_publicShareId_guestSecretHash_key` (`publicShareId`,`guestSecretHash`);
ALTER TABLE `SavedSecretAccountGrant` ADD `allowTeamAutomations` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `SavedSecretGroupGrant` ADD `allowTeamAutomations` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `SavedSecretTeamGrant` ADD `allowTeamAutomations` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `Session` DROP INDEX `Session_active_lastActiveAt_idx`, ADD `workspaceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Session_active_unarchived_lastActiveAt_id_idx` (`active`,`archivedAt`,`lastActiveAt`,`id`), ADD KEY `Session_workspace_selection_idx` (`accountId`,`workspaceId`,`currentStorageState`);
ALTER TABLE `SessionDataKeyEnvelope` ADD `recipientContentPublicKeyFingerprint` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `SimpleCache` MODIFY COLUMN `value` longtext COLLATE utf8mb4_unicode_ci NOT NULL;
ALTER TABLE `Team` ADD `planCancellationScheduled` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `TeamCredentialGroupGrant` ADD `allowTeamAutomations` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `TeamCredentialMemberGrant` ADD `allowTeamAutomations` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `TeamCredentialResource` ADD `allMembersAllowTeamAutomations` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `TerminalAuthRequest` ADD `installationBinding` json DEFAULT NULL, ADD `installationBindingCandidate` json DEFAULT NULL;
ALTER TABLE `VoiceSessionLease` ADD KEY `VoiceSessionLease_hosted_bridge_stale_v2_idx` (`providerId`,`endedAt`,`expiresAt`,`id`);
ALTER TABLE `AccessKey` ADD CONSTRAINT `AccessKey_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AccountLegalAcceptance` ADD CONSTRAINT `AccountLegalAcceptance_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceWorkflowRunId_fkey` FOREIGN KEY (`sourceWorkflowRunId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionReadState` ADD CONSTRAINT `AccountSessionReadState_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AlwaysOnAddOnChange` ADD CONSTRAINT `AlwaysOnAddOnChange_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AppleReferralCodeAllocation` ADD CONSTRAINT `AppleReferralCodeAllocation_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_sharedFolderId_fkey` FOREIGN KEY (`sharedFolderId`) REFERENCES `ArtifactSharedFolder` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ArtifactSharedFolder` ADD CONSTRAINT `ArtifactSharedFolder_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactSharedFolder` ADD CONSTRAINT `ArtifactSharedFolder_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `ArtifactSharedFolder` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_folderId_fkey` FOREIGN KEY (`folderId`) REFERENCES `ArtifactSharedFolder` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactSharedFolderGrant` ADD CONSTRAINT `ArtifactSharedFolderGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_claimedByMachineId_fkey` FOREIGN KEY (`claimedByMachineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_originSessionId_fkey` FOREIGN KEY (`originSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_producedSessionId_fkey` FOREIGN KEY (`producedSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRunAssignment` ADD CONSTRAINT `AutomationRunAssignment_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRunEvent` ADD CONSTRAINT `AutomationRunEvent_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `CustomerReferralReward` ADD CONSTRAINT `CustomerReferralReward_appleCodeDigest_fkey` FOREIGN KEY (`appleCodeDigest`) REFERENCES `AppleReferralCodeAllocation` (`digest`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CustomerReferralReward` ADD CONSTRAINT `CustomerReferralReward_referrerId_fkey` FOREIGN KEY (`referrerId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `DataView` ADD CONSTRAINT `DataView_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `DiscussionParticipant` ADD CONSTRAINT `DiscussionParticipant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineRepairCredential` ADD CONSTRAINT `MachineRepairCredential_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MessageReaction` ADD CONSTRAINT `MessageReaction_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PolarCustomerReferralDiscount` ADD CONSTRAINT `PolarCustomerReferralDiscount_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `AccountReferralAttribution` (`accountId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicShareGuestGrant` ADD CONSTRAINT `PublicShareGuestGrant_publicShareId_fkey` FOREIGN KEY (`publicShareId`) REFERENCES `PublicSessionShare` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicShareGuestReaction` ADD CONSTRAINT `PublicShareGuestReaction_guestGrantId_fkey` FOREIGN KEY (`guestGrantId`) REFERENCES `PublicShareGuestGrant` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_createdByApiTokenId_fkey` FOREIGN KEY (`createdByApiTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_primaryTeamId_fkey` FOREIGN KEY (`primaryTeamId`) REFERENCES `Team` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_responsibleAccountId_fkey` FOREIGN KEY (`responsibleAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionAppearance` ADD CONSTRAINT `SessionAppearance_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionAttentionStanding` ADD CONSTRAINT `SessionAttentionStanding_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDataKeyEnvelope` ADD CONSTRAINT `SessionDataKeyEnvelope_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFolderAssignment` ADD CONSTRAINT `SessionFolderAssignment_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_destinationSessionId_fkey` FOREIGN KEY (`destinationSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceSessionId_fkey` FOREIGN KEY (`sourceSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceWorkflowRunId_fkey` FOREIGN KEY (`sourceWorkflowRunId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionManagerNotice` ADD CONSTRAINT `SessionManagerNotice_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionMessage` ADD CONSTRAINT `SessionMessage_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `SessionPendingMessage` ADD CONSTRAINT `SessionPendingMessage_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionPin` ADD CONSTRAINT `SessionPin_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionShare` ADD CONSTRAINT `SessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyReceipt` ADD CONSTRAINT `SessionSubagentCustodyReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSystemRecord` ADD CONSTRAINT `SessionSystemRecord_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTagAssignment` ADD CONSTRAINT `SessionTagAssignment_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTeamCredentialBinding` ADD CONSTRAINT `SessionTeamCredentialBinding_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTurn` ADD CONSTRAINT `SessionTurn_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTurnMutationReceipt` ADD CONSTRAINT `SessionTurnMutationReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionUsageLimitWait` ADD CONSTRAINT `SessionUsageLimitWait_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageEvent` ADD CONSTRAINT `UsageEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `UsageReport` ADD CONSTRAINT `UsageReport_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `WorkflowRunDataKeyEnvelope` ADD CONSTRAINT `WorkflowRunDataKeyEnvelope_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `WorkflowRunInvocation` ADD CONSTRAINT `WorkflowRunInvocation_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER `ArtifactSharedFolderGrant_principal_insert` BEFORE INSERT ON `ArtifactSharedFolderGrant` FOR EACH ROW BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ArtifactSharedFolderGrant selected principal arm is invalid';
    END IF;
END;
CREATE TRIGGER `ArtifactSharedFolderGrant_principal_update` BEFORE UPDATE ON `ArtifactSharedFolderGrant` FOR EACH ROW BEGIN
    IF NOT ((NEW.`principalKind` = 'account' AND NEW.`accountId` IS NOT NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'team' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NOT NULL AND NEW.`teamGroupId` IS NULL) OR (NEW.`principalKind` = 'group' AND NEW.`accountId` IS NULL AND NEW.`teamId` IS NULL AND NEW.`teamGroupId` IS NOT NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ArtifactSharedFolderGrant selected principal arm is invalid';
    END IF;
END;
-- ==== kept: 20261210110200_cloud_machine_default_access_full/migration.sql (verbatim)
-- AlterTable
ALTER TABLE `Account` MODIFY `cloudMachineDefaultAccess` VARCHAR(191) NOT NULL DEFAULT 'full';

-- The Restricted default predates any released preference writer.
UPDATE `Account` SET `cloudMachineDefaultAccess` = 'full' WHERE `cloudMachineDefaultAccess` = 'restricted';
-- ==== schema: MySQL catalog (20261210122500_team_machine_grant_access_class .. 20261211061500_machine_direct_grant_self_restriction)
ALTER TABLE `AccessKey` DROP FOREIGN KEY `AccessKey_sessionId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_sessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceExecutionRunSessionId_fkey`;
ALTER TABLE `AccountSessionReadState` DROP FOREIGN KEY `AccountSessionReadState_sessionId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_originSessionId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_producedSessionId_fkey`;
ALTER TABLE `AutomationWorkerClaimReceipt` DROP FOREIGN KEY `AutomationWorkerClaimReceipt_accountId_fkey`;
ALTER TABLE `DiscussionParticipant` DROP FOREIGN KEY `DiscussionParticipant_sessionId_fkey`;
ALTER TABLE `MachineSecretGrant` DROP FOREIGN KEY `MachineSecretGrant_sessionId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_sessionId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_accountId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_createdByApiTokenId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_managedCreationId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_primaryTeamId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_responsibleAccountId_fkey`;
ALTER TABLE `SessionAppearance` DROP FOREIGN KEY `SessionAppearance_sessionId_fkey`;
ALTER TABLE `SessionAttentionStanding` DROP FOREIGN KEY `SessionAttentionStanding_sessionId_fkey`;
ALTER TABLE `SessionDataKeyEnvelope` DROP FOREIGN KEY `SessionDataKeyEnvelope_sessionId_fkey`;
ALTER TABLE `SessionFolderAssignment` DROP FOREIGN KEY `SessionFolderAssignment_sessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_destinationSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceExecutionRunSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceSessionId_fkey`;
ALTER TABLE `SessionManagerNotice` DROP FOREIGN KEY `SessionManagerNotice_sessionId_fkey`;
ALTER TABLE `SessionMessage` DROP FOREIGN KEY `SessionMessage_sessionId_fkey`;
ALTER TABLE `SessionPendingMessage` DROP FOREIGN KEY `SessionPendingMessage_sessionId_fkey`;
ALTER TABLE `SessionPin` DROP FOREIGN KEY `SessionPin_sessionId_fkey`;
ALTER TABLE `SessionShare` DROP FOREIGN KEY `SessionShare_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustody` DROP FOREIGN KEY `SessionSubagentCustody_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustodyReceipt` DROP FOREIGN KEY `SessionSubagentCustodyReceipt_sessionId_fkey`;
ALTER TABLE `SessionSystemRecord` DROP FOREIGN KEY `SessionSystemRecord_sessionId_fkey`;
ALTER TABLE `SessionTagAssignment` DROP FOREIGN KEY `SessionTagAssignment_sessionId_fkey`;
ALTER TABLE `SessionTeamCredentialBinding` DROP FOREIGN KEY `SessionTeamCredentialBinding_sessionId_fkey`;
ALTER TABLE `SessionTurn` DROP FOREIGN KEY `SessionTurn_sessionId_fkey`;
ALTER TABLE `SessionTurnMutationReceipt` DROP FOREIGN KEY `SessionTurnMutationReceipt_sessionId_fkey`;
ALTER TABLE `SessionUsageLimitWait` DROP FOREIGN KEY `SessionUsageLimitWait_sessionId_fkey`;
ALTER TABLE `UsageEvent` DROP FOREIGN KEY `UsageEvent_sessionId_fkey`;
ALTER TABLE `UsageReport` DROP FOREIGN KEY `UsageReport_sessionId_fkey`;
CREATE TABLE `MachineGrantMemberRestriction` (
  `machineGrantId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `teamMembershipId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`machineGrantId`,`teamMembershipId`),
  KEY `MachineGrantMemberRestriction_member_idx` (`teamMembershipId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `PlanSubscriberOccupancy` (
  `subjectKind` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subjectId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `planId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `endsAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`subjectKind`,`subjectId`,`planId`),
  KEY `PlanSubscriberOccupancy_planId_endsAt_idx` (`planId`,`endsAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD `automationHostedEscrowEnabled` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `AccountLiveActivityTarget` ADD `signInId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `AccountLiveActivityTarget_accountId_signInId_idx` (`accountId`,`signInId`);
ALTER TABLE `AutomationRunAssignment` ADD `restrictedRunGrant` json DEFAULT NULL;
ALTER TABLE `AutomationWorkerClaimReceipt` MODIFY COLUMN `expiresAt` datetime(3) DEFAULT NULL;
ALTER TABLE `BillingRevenueEntry` ADD `providerPurchasedAt` datetime(3) DEFAULT NULL;
ALTER TABLE `MachineGrant` ADD `accessClass` enum('full','restricted') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'full', ADD `accountSelfRestricted` tinyint(1) NOT NULL DEFAULT '0';
ALTER TABLE `Session` DROP INDEX `Session_accountId_meaningfulActivityAt_id_idx`, DROP INDEX `Session_accountId_needsAttention_meaningfulActivityAt_id_idx`;
ALTER TABLE `AccessKey` ADD CONSTRAINT `AccessKey_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionReadState` ADD CONSTRAINT `AccountSessionReadState_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_originSessionId_fkey` FOREIGN KEY (`originSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_producedSessionId_fkey` FOREIGN KEY (`producedSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationWorkerClaimReceipt` ADD CONSTRAINT `AutomationWorkerClaimReceipt_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `DiscussionParticipant` ADD CONSTRAINT `DiscussionParticipant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineGrantMemberRestriction` ADD CONSTRAINT `MachineGrantMemberRestriction_grant_fkey` FOREIGN KEY (`machineGrantId`) REFERENCES `MachineGrant` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineGrantMemberRestriction` ADD CONSTRAINT `MachineGrantMemberRestriction_member_fkey` FOREIGN KEY (`teamMembershipId`) REFERENCES `TeamMembership` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_createdByApiTokenId_fkey` FOREIGN KEY (`createdByApiTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_primaryTeamId_fkey` FOREIGN KEY (`primaryTeamId`) REFERENCES `Team` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_responsibleAccountId_fkey` FOREIGN KEY (`responsibleAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionAppearance` ADD CONSTRAINT `SessionAppearance_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionAttentionStanding` ADD CONSTRAINT `SessionAttentionStanding_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDataKeyEnvelope` ADD CONSTRAINT `SessionDataKeyEnvelope_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFolderAssignment` ADD CONSTRAINT `SessionFolderAssignment_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_destinationSessionId_fkey` FOREIGN KEY (`destinationSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceSessionId_fkey` FOREIGN KEY (`sourceSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionManagerNotice` ADD CONSTRAINT `SessionManagerNotice_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionMessage` ADD CONSTRAINT `SessionMessage_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `SessionPendingMessage` ADD CONSTRAINT `SessionPendingMessage_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionPin` ADD CONSTRAINT `SessionPin_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionShare` ADD CONSTRAINT `SessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyReceipt` ADD CONSTRAINT `SessionSubagentCustodyReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSystemRecord` ADD CONSTRAINT `SessionSystemRecord_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTagAssignment` ADD CONSTRAINT `SessionTagAssignment_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTeamCredentialBinding` ADD CONSTRAINT `SessionTeamCredentialBinding_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTurn` ADD CONSTRAINT `SessionTurn_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTurnMutationReceipt` ADD CONSTRAINT `SessionTurnMutationReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionUsageLimitWait` ADD CONSTRAINT `SessionUsageLimitWait_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageEvent` ADD CONSTRAINT `UsageEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `UsageReport` ADD CONSTRAINT `UsageReport_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
-- ==== kept: 20261211064500_provider_usage_page_projection/migration.sql (verbatim)
ALTER TABLE `ProviderAccountUsageRecord` ADD COLUMN `pageProjection` JSON NULL;

UPDATE `ProviderAccountUsageRecord`
SET `pageProjection` = JSON_EXTRACT(`metadata`, '$.pageProjection')
WHERE JSON_TYPE(JSON_EXTRACT(`metadata`, '$.pageProjection')) <> 'NULL';
-- ==== schema: MySQL catalog (20261211071000_machine_installation_key_self_binding .. 20261211071000_machine_installation_key_self_binding)
ALTER TABLE `Machine` ADD `installationKeySelfBindingV1` longblob;
-- ==== kept: 20261211081000_index_account_change_session/migration.sql (verbatim)
CREATE INDEX `AccountChange_sessionId_idx` ON `AccountChange` (`sessionId`);
-- ==== schema: MySQL catalog (20261211143000_automation_trigger_dispositions .. 20261216161200_review_composed_workflow_run_link)
ALTER TABLE `AccessKey` DROP FOREIGN KEY `AccessKey_sessionId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_artifactId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_sessionId_fkey`;
ALTER TABLE `AccountPluginRelease` DROP FOREIGN KEY `AccountPluginRelease_packageAssetArtifactId_fkey`;
ALTER TABLE `AccountPluginUiArtifact` DROP FOREIGN KEY `AccountPluginUiArtifact_artifactId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sessionId_fkey`;
ALTER TABLE `AccountSessionFollow` DROP FOREIGN KEY `AccountSessionFollow_sourceExecutionRunSessionId_fkey`;
ALTER TABLE `AccountSessionReadState` DROP FOREIGN KEY `AccountSessionReadState_sessionId_fkey`;
ALTER TABLE `Artifact` DROP FOREIGN KEY `Artifact_accountId_fkey`;
ALTER TABLE `Artifact` DROP FOREIGN KEY `Artifact_sharedFolderId_fkey`;
ALTER TABLE `ArtifactBlob` DROP FOREIGN KEY `ArtifactBlob_artifactId_fkey`;
ALTER TABLE `ArtifactGrant` DROP FOREIGN KEY `ArtifactGrant_accountId_fkey`;
ALTER TABLE `ArtifactGrant` DROP FOREIGN KEY `ArtifactGrant_artifactId_fkey`;
ALTER TABLE `ArtifactGrant` DROP FOREIGN KEY `ArtifactGrant_createdByAccountId_fkey`;
ALTER TABLE `ArtifactGrant` DROP FOREIGN KEY `ArtifactGrant_teamGroupId_fkey`;
ALTER TABLE `ArtifactGrant` DROP FOREIGN KEY `ArtifactGrant_teamId_fkey`;
ALTER TABLE `ArtifactKeyEnvelope` DROP FOREIGN KEY `ArtifactKeyEnvelope_artifactId_fkey`;
ALTER TABLE `ArtifactRevision` DROP FOREIGN KEY `ArtifactRevision_artifactId_fkey`;
ALTER TABLE `ArtifactSignedInLink` DROP FOREIGN KEY `ArtifactSignedInLink_artifactId_fkey`;
ALTER TABLE `ArtifactTemplateAcceptedVersion` DROP FOREIGN KEY `ArtifactTemplateAcceptedVersion_artifactId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_originSessionId_fkey`;
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_producedSessionId_fkey`;
ALTER TABLE `Deployment` DROP FOREIGN KEY `Deployment_contentArtifactId_fkey`;
ALTER TABLE `DeploymentDomain` DROP FOREIGN KEY `DeploymentDomain_contentArtifactId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_contentArtifactId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_previewRepositoryId_fkey`;
ALTER TABLE `DeploymentEnvironment` DROP FOREIGN KEY `DeploymentEnvironment_projectSourceId_fkey`;
ALTER TABLE `DeploymentTargetLink` DROP FOREIGN KEY `DeploymentTargetLink_contentArtifactId_fkey`;
ALTER TABLE `DiscussionParticipant` DROP FOREIGN KEY `DiscussionParticipant_sessionId_fkey`;
ALTER TABLE `MachineSecretGrant` DROP FOREIGN KEY `MachineSecretGrant_sessionId_fkey`;
ALTER TABLE `ProjectDeploymentDefaults` DROP FOREIGN KEY `ProjectDeploymentDefaults_contentArtifactId_fkey`;
ALTER TABLE `ProjectDeploymentDefaults` DROP FOREIGN KEY `ProjectDeploymentDefaults_projectSourceId_fkey`;
ALTER TABLE `ProjectSource` DROP FOREIGN KEY `ProjectSource_createdByAccountId_fkey`;
ALTER TABLE `ProjectSourceSessionDefaults` DROP FOREIGN KEY `ProjectSourceSessionDefaults_sourceId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_artifactId_fkey`;
ALTER TABLE `PublicSessionShare` DROP FOREIGN KEY `PublicSessionShare_sessionId_fkey`;
ALTER TABLE `ResourceSpaceMembership` DROP FOREIGN KEY `ResourceSpaceMembership_resourceId_fkey`;
ALTER TABLE `ReviewMetadata` DROP FOREIGN KEY `ReviewMetadata_artifactId_fkey`;
ALTER TABLE `ReviewRequestedReviewer` DROP FOREIGN KEY `ReviewRequestedReviewer_reviewId_fkey`;
ALTER TABLE `ReviewVerdict` DROP FOREIGN KEY `ReviewVerdict_reviewId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_accountId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_createdByApiTokenId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_managedCreationId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_primaryTeamId_fkey`;
ALTER TABLE `Session` DROP FOREIGN KEY `Session_responsibleAccountId_fkey`;
ALTER TABLE `SessionAppearance` DROP FOREIGN KEY `SessionAppearance_sessionId_fkey`;
ALTER TABLE `SessionAttentionStanding` DROP FOREIGN KEY `SessionAttentionStanding_sessionId_fkey`;
ALTER TABLE `SessionDataKeyEnvelope` DROP FOREIGN KEY `SessionDataKeyEnvelope_sessionId_fkey`;
ALTER TABLE `SessionFolderAssignment` DROP FOREIGN KEY `SessionFolderAssignment_sessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_destinationSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceExecutionRunSessionId_fkey`;
ALTER TABLE `SessionFollowEdge` DROP FOREIGN KEY `SessionFollowEdge_sourceSessionId_fkey`;
ALTER TABLE `SessionManagerNotice` DROP FOREIGN KEY `SessionManagerNotice_sessionId_fkey`;
ALTER TABLE `SessionMessage` DROP FOREIGN KEY `SessionMessage_sessionId_fkey`;
ALTER TABLE `SessionPendingMessage` DROP FOREIGN KEY `SessionPendingMessage_sessionId_fkey`;
ALTER TABLE `SessionPin` DROP FOREIGN KEY `SessionPin_sessionId_fkey`;
ALTER TABLE `SessionShare` DROP FOREIGN KEY `SessionShare_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustody` DROP FOREIGN KEY `SessionSubagentCustody_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustodyReceipt` DROP FOREIGN KEY `SessionSubagentCustodyReceipt_sessionId_fkey`;
ALTER TABLE `SessionSubagentCustodyRetiredSource` DROP FOREIGN KEY `SessionSubagentCustodyRetiredGeneration_accountId_fkey`;
ALTER TABLE `SessionSystemRecord` DROP FOREIGN KEY `SessionSystemRecord_sessionId_fkey`;
ALTER TABLE `SessionTagAssignment` DROP FOREIGN KEY `SessionTagAssignment_sessionId_fkey`;
ALTER TABLE `SessionTeamCredentialBinding` DROP FOREIGN KEY `SessionTeamCredentialBinding_sessionId_fkey`;
ALTER TABLE `SessionTurn` DROP FOREIGN KEY `SessionTurn_sessionId_fkey`;
ALTER TABLE `SessionTurnMutationReceipt` DROP FOREIGN KEY `SessionTurnMutationReceipt_sessionId_fkey`;
ALTER TABLE `SessionUsageLimitWait` DROP FOREIGN KEY `SessionUsageLimitWait_sessionId_fkey`;
ALTER TABLE `UsageEvent` DROP FOREIGN KEY `UsageEvent_sessionId_fkey`;
ALTER TABLE `UsageReport` DROP FOREIGN KEY `UsageReport_sessionId_fkey`;
ALTER TABLE `review_comments` DROP FOREIGN KEY `review_comments_review_id_fkey`;
CREATE TABLE `AutomationTriggerDisposition` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `automationId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `triggerId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `observedAt` datetime(3) NOT NULL,
  `disposition` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `reasonCode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `filterRuleIndex` int DEFAULT NULL,
  `runId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `AutomationTriggerDisposition_trigger_window_idx` (`triggerId`,`observedAt`,`id`),
  KEY `AutomationTriggerDisposition_automation_window_idx` (`automationId`,`observedAt`,`id`),
  KEY `AutomationTriggerDisposition_run_idx` (`runId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `ReviewWorkflowRun` (
  `reviewId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `roundOrdinal` int NOT NULL,
  `runId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `composedWorkflowRunId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`reviewId`,`roundOrdinal`),
  KEY `ReviewWorkflowRun_runId_idx` (`runId`),
  KEY `ReviewWorkflowRun_composedWorkflowRunId_idx` (`composedWorkflowRunId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AccountLiveActivityTarget` ADD KEY `AccountLiveActivityTarget_accountId_sessionId_idx` (`accountId`,`sessionId`), ADD KEY `AccountLiveActivityTarget_endedAt_id_idx` (`endedAt`,`id`);
ALTER TABLE `AccountSessionFollow` ADD KEY `AccountSessionFollow_sourceKey_idx` (`sourceKey`);
ALTER TABLE `Artifact` MODIFY COLUMN `accountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `ownerTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `teamEncryptionMode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `Artifact_ownerTeamId_kind_updatedAt_id_idx` (`ownerTeamId`,`kind`,`updatedAt`,`id`);
ALTER TABLE `ArtifactGrant` MODIFY COLUMN `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `AutomationRun` ADD `observationReservationKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD UNIQUE KEY `AutomationRun_trigger_observation_key` (`triggerId`,`observationReservationKey`);
ALTER TABLE `AutomationTrigger` ADD `schedulePolicyEnvelope` longtext COLLATE utf8mb4_unicode_ci;
ALTER TABLE `BillingRevenueEntry` ADD `recognitionEndsAt` datetime(3) DEFAULT NULL, ADD `recognitionStartsAt` datetime(3) DEFAULT NULL, ADD KEY `BillingRevenueEntry_recognitionEndsAt_idx` (`recognitionEndsAt`);
ALTER TABLE `MachineSecretGrant` ADD `teamCredentialResourceId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `teamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `MSG_team_credential_resource_idx` (`teamCredentialResourceId`);
ALTER TABLE `PluginWebhookRoute` ADD `privateBrokerCredential` json DEFAULT NULL;
ALTER TABLE `ProjectSource` MODIFY COLUMN `createdByAccountId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, MODIFY COLUMN `owner` json NOT NULL;
ALTER TABLE `PublicSessionShare` ADD `cloudDesignSourceHasContentKey` tinyint(1) DEFAULT NULL;
ALTER TABLE `Session` DROP COLUMN `needsAttention`;
ALTER TABLE `SessionFollowEdge` ADD KEY `SessionFollowEdge_sourceKey_relation_dest_idx` (`sourceKey`,`relation`,`destinationSessionId`);
ALTER TABLE `SessionMessage` ADD KEY `SessionMessage_tool_output_retention_idx` (`toolOutputExpiredAfterDays`,`createdAt`,`id`);
ALTER TABLE `SessionSubagentCustodyRetiredSource` DROP INDEX `SubagentCustodyRetiredSource_capacity_slot_key`, DROP COLUMN `capacitySlot`;
ALTER TABLE `review_comments` ADD KEY `review_comments_account_session_run_updated_rev_id_idx` (`account_id`,`session_id`,`run_id`,`updated_at` DESC,`server_revision` DESC,`id` DESC), ADD KEY `review_comments_finding_identity_review_idx` (`finding_identity`,`review_id`);
ALTER TABLE `AccessKey` ADD CONSTRAINT `AccessKey_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AccountPluginRelease` ADD CONSTRAINT `AccountPluginRelease_packageAssetArtifactId_fkey` FOREIGN KEY (`packageAssetArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AccountPluginUiArtifact` ADD CONSTRAINT `AccountPluginUiArtifact_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionFollow` ADD CONSTRAINT `AccountSessionFollow_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountSessionReadState` ADD CONSTRAINT `AccountSessionReadState_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_ownerTeamId_fkey` FOREIGN KEY (`ownerTeamId`) REFERENCES `Team` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_sharedFolderId_fkey` FOREIGN KEY (`sharedFolderId`) REFERENCES `ArtifactSharedFolder` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ArtifactBlob` ADD CONSTRAINT `ArtifactBlob_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGrant` ADD CONSTRAINT `ArtifactGrant_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGrant` ADD CONSTRAINT `ArtifactGrant_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGrant` ADD CONSTRAINT `ArtifactGrant_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ArtifactGrant` ADD CONSTRAINT `ArtifactGrant_teamGroupId_fkey` FOREIGN KEY (`teamGroupId`) REFERENCES `TeamGroup` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactGrant` ADD CONSTRAINT `ArtifactGrant_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactKeyEnvelope` ADD CONSTRAINT `ArtifactKeyEnvelope_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactRevision` ADD CONSTRAINT `ArtifactRevision_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactSignedInLink` ADD CONSTRAINT `ArtifactSignedInLink_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ArtifactTemplateAcceptedVersion` ADD CONSTRAINT `ArtifactTemplateAcceptedVersion_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_originSessionId_fkey` FOREIGN KEY (`originSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_producedSessionId_fkey` FOREIGN KEY (`producedSessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AutomationTriggerDisposition` ADD CONSTRAINT `AutomationTriggerDisposition_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AutomationTriggerDisposition` ADD CONSTRAINT `AutomationTriggerDisposition_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Deployment` ADD CONSTRAINT `Deployment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `DeploymentDomain` ADD CONSTRAINT `DeploymentDomain_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_previewRepositoryId_fkey` FOREIGN KEY (`previewRepositoryId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `DeploymentEnvironment` ADD CONSTRAINT `DeploymentEnvironment_projectSourceId_fkey` FOREIGN KEY (`projectSourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeploymentTargetLink` ADD CONSTRAINT `DeploymentTargetLink_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DiscussionParticipant` ADD CONSTRAINT `DiscussionParticipant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachineSecretGrant` ADD CONSTRAINT `MachineSecretGrant_teamCredentialResourceId_fkey` FOREIGN KEY (`teamCredentialResourceId`) REFERENCES `TeamCredentialResource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProjectDeploymentDefaults` ADD CONSTRAINT `ProjectDeploymentDefaults_contentArtifactId_fkey` FOREIGN KEY (`contentArtifactId`) REFERENCES `Artifact` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ProjectDeploymentDefaults` ADD CONSTRAINT `ProjectDeploymentDefaults_projectSourceId_fkey` FOREIGN KEY (`projectSourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProjectSource` ADD CONSTRAINT `ProjectSource_createdByAccountId_fkey` FOREIGN KEY (`createdByAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ProjectSourceSessionDefaults` ADD CONSTRAINT `ProjectSourceSessionDefaults_sourceId_fkey` FOREIGN KEY (`sourceId`) REFERENCES `ProjectSource` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PublicSessionShare` ADD CONSTRAINT `PublicSessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ResourceSpaceMembership` ADD CONSTRAINT `ResourceSpaceMembership_resourceId_fkey` FOREIGN KEY (`resourceId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewMetadata` ADD CONSTRAINT `ReviewMetadata_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewRequestedReviewer` ADD CONSTRAINT `ReviewRequestedReviewer_reviewId_fkey` FOREIGN KEY (`reviewId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewVerdict` ADD CONSTRAINT `ReviewVerdict_reviewId_fkey` FOREIGN KEY (`reviewId`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReviewWorkflowRun` ADD CONSTRAINT `ReviewWorkflowRun_reviewId_fkey` FOREIGN KEY (`reviewId`) REFERENCES `ReviewMetadata` (`artifactId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_createdByApiTokenId_fkey` FOREIGN KEY (`createdByApiTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_managedCreationId_fkey` FOREIGN KEY (`managedCreationId`) REFERENCES `ManagedMachine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_primaryTeamId_fkey` FOREIGN KEY (`primaryTeamId`) REFERENCES `Team` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_responsibleAccountId_fkey` FOREIGN KEY (`responsibleAccountId`) REFERENCES `Account` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `SessionAppearance` ADD CONSTRAINT `SessionAppearance_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionAttentionStanding` ADD CONSTRAINT `SessionAttentionStanding_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionDataKeyEnvelope` ADD CONSTRAINT `SessionDataKeyEnvelope_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFolderAssignment` ADD CONSTRAINT `SessionFolderAssignment_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_destinationSessionId_fkey` FOREIGN KEY (`destinationSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceExecutionRunSessionId_fkey` FOREIGN KEY (`sourceExecutionRunSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionFollowEdge` ADD CONSTRAINT `SessionFollowEdge_sourceSessionId_fkey` FOREIGN KEY (`sourceSessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionManagerNotice` ADD CONSTRAINT `SessionManagerNotice_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionMessage` ADD CONSTRAINT `SessionMessage_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `SessionPendingMessage` ADD CONSTRAINT `SessionPendingMessage_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionPin` ADD CONSTRAINT `SessionPin_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionShare` ADD CONSTRAINT `SessionShare_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustody` ADD CONSTRAINT `SessionSubagentCustody_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyReceipt` ADD CONSTRAINT `SessionSubagentCustodyReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSubagentCustodyRetiredSource` ADD CONSTRAINT `SessionSubagentCustodyRetiredGeneration_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionSystemRecord` ADD CONSTRAINT `SessionSystemRecord_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTagAssignment` ADD CONSTRAINT `SessionTagAssignment_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTeamCredentialBinding` ADD CONSTRAINT `SessionTeamCredentialBinding_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTurn` ADD CONSTRAINT `SessionTurn_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionTurnMutationReceipt` ADD CONSTRAINT `SessionTurnMutationReceipt_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionUsageLimitWait` ADD CONSTRAINT `SessionUsageLimitWait_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UsageEvent` ADD CONSTRAINT `UsageEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `UsageReport` ADD CONSTRAINT `UsageReport_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `review_comments` ADD CONSTRAINT `review_comments_review_id_fkey` FOREIGN KEY (`review_id`) REFERENCES `Artifact` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TRIGGER `Artifact_owner_principal_insert` BEFORE INSERT ON `Artifact` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`accountId` IS NOT NULL AND NEW.`ownerTeamId` IS NULL AND NEW.`teamEncryptionMode` IS NULL)
        OR (NEW.`accountId` IS NULL AND NEW.`ownerTeamId` IS NOT NULL AND NEW.`teamEncryptionMode` IS NOT NULL AND NEW.`teamEncryptionMode` IN ('plain', 'e2ee'))
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Artifact selected owner arm or storage mode is invalid';
    END IF;
END;
CREATE TRIGGER `Artifact_owner_principal_update` BEFORE UPDATE ON `Artifact` FOR EACH ROW BEGIN
    IF NOT (
        (NEW.`accountId` IS NOT NULL AND NEW.`ownerTeamId` IS NULL AND NEW.`teamEncryptionMode` IS NULL)
        OR (NEW.`accountId` IS NULL AND NEW.`ownerTeamId` IS NOT NULL AND NEW.`teamEncryptionMode` IS NOT NULL AND NEW.`teamEncryptionMode` IN ('plain', 'e2ee'))
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Artifact selected owner arm or storage mode is invalid';
    END IF;
END;
-- ==== kept: 20261216170000_port_pairing_sign_out/migration.sql (verbatim)
-- Carry forward the released 0.2 sign-out epoch once.
UPDATE `Account` SET `tokenEpoch` = `tokenEpoch` + `signInEpoch`;
-- ==== schema: MySQL catalog (20261217192500_account_signup_cohort_index .. 20261221133000_session_embed_recipient_envelope)
CREATE TABLE `CommunityIndexListingMedia` (
  `listingId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `key` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `mediaType` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `contentBytes` longblob NOT NULL,
  `byteSize` bigint NOT NULL,
  PRIMARY KEY (`listingId`,`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE `SessionEmbedDataKeyEnvelope` (
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `embedTokenId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `encryptedDataKey` longblob,
  PRIMARY KEY (`sessionId`,`embedTokenId`),
  KEY `SessionEmbedDataKeyEnvelope_embedTokenId_idx` (`embedTokenId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `Account` ADD KEY `Account_createdAt_idx` (`createdAt`);
ALTER TABLE `AutomationRun` ADD `causeSourceProjectId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `AutomationTriggerDisposition` ADD `sourceMachineId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `sourceTeamId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL;
ALTER TABLE `PublicSessionShare` ADD `viewerOriginArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD `workflowSourceArtifactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `PublicSessionShare_workflowSourceArtifactId_idx` (`workflowSourceArtifactId`);
ALTER TABLE `UsageEvent` ADD KEY `UsageEvent_account_retention_boundary_idx` (`accountId`,`scope`,`observedAt`);
ALTER TABLE `CommunityIndexListingMedia` ADD CONSTRAINT `CommunityIndexListingMedia_listingId_fkey` FOREIGN KEY (`listingId`) REFERENCES `CommunityIndexListing` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionEmbedDataKeyEnvelope` ADD CONSTRAINT `SessionEmbedDataKeyEnvelope_embedTokenId_fkey` FOREIGN KEY (`embedTokenId`) REFERENCES `AccountApiToken` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SessionEmbedDataKeyEnvelope` ADD CONSTRAINT `SessionEmbedDataKeyEnvelope_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== kept: 20261222203000_automation_run_receipt_detachment/migration.sql (verbatim)
-- AutomationRun.accountId stays the immutable encryption binding. linkedAccountId carries the Account cascade
-- so erasure can detach a Team-owned Workflow's finished receipt.
ALTER TABLE `AutomationRun` DROP FOREIGN KEY `AutomationRun_accountId_fkey`;
ALTER TABLE `AutomationRun` ADD COLUMN `linkedAccountId` VARCHAR(191) NULL,
    ADD COLUMN `detachedOwnerCurrentness` JSON NULL;

UPDATE `AutomationRun` SET `linkedAccountId` = `accountId`;

CREATE INDEX `AutomationRun_linkedAccountId_idx` ON `AutomationRun`(`linkedAccountId`);
ALTER TABLE `AutomationRun` ADD CONSTRAINT `AutomationRun_linkedAccountId_fkey` FOREIGN KEY (`linkedAccountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
-- ==== schema: MySQL catalog (20261223011000_index_account_change_artifact_machine .. 20261223220000_pool_preset_members)
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_accountId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_accountPetPackageId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_artifactId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_machineId_fkey`;
ALTER TABLE `AccountChange` DROP FOREIGN KEY `AccountChange_sessionId_fkey`;
CREATE TABLE `MachinePoolPresetMember` (
  `poolId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `presetId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `priorityTier` int NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `sessionsPerMachine` int NOT NULL,
  `maximumMachines` int NOT NULL,
  PRIMARY KEY (`poolId`,`presetId`),
  KEY `MachinePoolPresetMember_presetId_idx` (`presetId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE `AccountChange` DROP INDEX `AccountChange_artifactId_fkey`, DROP INDEX `AccountChange_machineId_fkey`, ADD KEY `AccountChange_artifactId_idx` (`artifactId`), ADD KEY `AccountChange_machineId_idx` (`machineId`);
ALTER TABLE `MachinePool` ADD `routing` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'least_busy';
ALTER TABLE `ManagedMachine` ADD `machinePoolId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL, ADD KEY `ManagedMachine_machinePoolId_presetId_idx` (`machinePoolId`,`presetId`);
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_accountPetPackageId_fkey` FOREIGN KEY (`accountPetPackageId`) REFERENCES `AccountPetPackage` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_artifactId_fkey` FOREIGN KEY (`artifactId`) REFERENCES `Artifact` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_machineId_fkey` FOREIGN KEY (`machineId`) REFERENCES `Machine` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AccountChange` ADD CONSTRAINT `AccountChange_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `Session` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `MachinePoolPresetMember` ADD CONSTRAINT `MachinePoolPresetMember_poolId_fkey` FOREIGN KEY (`poolId`) REFERENCES `MachinePool` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `MachinePoolPresetMember` ADD CONSTRAINT `MachinePoolPresetMember_presetId_fkey` FOREIGN KEY (`presetId`) REFERENCES `ManagedMachinePreset` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ManagedMachine` ADD CONSTRAINT `ManagedMachine_machinePoolId_fkey` FOREIGN KEY (`machinePoolId`) REFERENCES `MachinePool` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
