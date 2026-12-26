-- The computer's own signature over its X-Wing key, so a sender that knows its Ed25519 key needs no Home's word for the other.
ALTER TABLE `Machine` ADD COLUMN `installationXWingKeySignature` LONGBLOB;
