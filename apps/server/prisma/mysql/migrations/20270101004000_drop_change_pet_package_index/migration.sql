-- The foreign key needs an index. MySQL replaces its automatic one when another is created,
-- but in a database restored from a backup it is an ordinary index and stays. Keep exactly one.
SET @foreign_key_index := (
  SELECT INDEX_NAME
  FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'AccountChange'
    AND INDEX_NAME = 'AccountChange_accountPetPackageId_fkey'
  LIMIT 1
);
SET @sql := IF(@foreign_key_index IS NULL,
  'ALTER TABLE `AccountChange` RENAME INDEX `AccountChange_accountPetPackageId_idx` TO `AccountChange_accountPetPackageId_fkey`',
  'DROP INDEX `AccountChange_accountPetPackageId_idx` ON `AccountChange`');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
