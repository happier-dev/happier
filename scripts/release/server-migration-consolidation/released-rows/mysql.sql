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
    WHERE CAST(`vendor` AS BINARY) NOT IN (/* known services */));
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
