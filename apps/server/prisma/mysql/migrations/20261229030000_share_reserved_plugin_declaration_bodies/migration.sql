-- Keep existing declaration rows as Account-scoped usage. The reserved namespace
-- comes from packages/protocol/src/plugins/pluginId.ts. Its usage manifest is {}.
CREATE TABLE IF NOT EXISTS `SharedPluginDeclarationBody` (
    `pluginId` VARCHAR(256) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `declarationDigest` VARCHAR(71) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    `manifest` JSON NOT NULL,
    PRIMARY KEY (`pluginId`, `declarationDigest`)
) ENGINE=InnoDB;

SET @create_usage_index = IF(EXISTS (
    SELECT 1 FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'AccountPluginDeclarationBody' AND index_name = 'AccountPluginDeclarationBody_usage_idx'
), 'DO 0', 'CREATE INDEX `AccountPluginDeclarationBody_usage_idx` ON `AccountPluginDeclarationBody` (`pluginId`, `declarationDigest`)');
PREPARE shared_declaration_usage_index FROM @create_usage_index;
EXECUTE shared_declaration_usage_index;
DEALLOCATE PREPARE shared_declaration_usage_index;

INSERT INTO `SharedPluginDeclarationBody` (`pluginId`, `declarationDigest`, `manifest`)
SELECT u.`pluginId`, u.`declarationDigest`, u.`manifest`
FROM (
    SELECT `pluginId`, `declarationDigest`, MIN(`accountId`) AS `accountId`
    FROM `AccountPluginDeclarationBody`
    WHERE `pluginId` LIKE 'happier.%'
    GROUP BY `pluginId`, `declarationDigest`
) chosen
JOIN `AccountPluginDeclarationBody` u ON u.`accountId` = chosen.`accountId`
    AND u.`pluginId` = chosen.`pluginId` AND u.`declarationDigest` = chosen.`declarationDigest`
WHERE u.`manifest` <> JSON_OBJECT()
ON DUPLICATE KEY UPDATE `manifest` = `SharedPluginDeclarationBody`.`manifest`;

UPDATE `AccountPluginDeclarationBody` AS u
SET `manifest` = JSON_OBJECT()
WHERE u.`pluginId` LIKE 'happier.%' AND u.`manifest` <> JSON_OBJECT()
    AND EXISTS (SELECT 1 FROM `SharedPluginDeclarationBody` s WHERE s.`pluginId` = u.`pluginId` AND s.`declarationDigest` = u.`declarationDigest`);
