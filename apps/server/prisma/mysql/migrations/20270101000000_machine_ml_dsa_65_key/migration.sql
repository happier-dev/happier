-- The key every proof of a computer is checked with. Null until the updated computer has registered it.
ALTER TABLE `Machine` ADD COLUMN `installationMlDsa65PublicKey` LONGBLOB;
ALTER TABLE `Machine` DROP COLUMN `installationXWingKeySignature`;
