ALTER TABLE `ProviderAccountUsageRecord` ADD COLUMN `pageProjection` JSON NULL;

UPDATE `ProviderAccountUsageRecord`
SET `pageProjection` = JSON_EXTRACT(`metadata`, '$.pageProjection')
WHERE JSON_TYPE(JSON_EXTRACT(`metadata`, '$.pageProjection')) <> 'NULL';
