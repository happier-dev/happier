ALTER TABLE `VoiceSessionLease`
    CHANGE COLUMN `elevenLabsAgentId` `providerBindingRef` VARCHAR(191) NULL,
    ADD COLUMN `reservedSeconds` INTEGER NULL;

UPDATE `VoiceSessionLease`
SET `reservedSeconds` = GREATEST(0, ROUND(TIMESTAMPDIFF(MICROSECOND, `createdAt`, `expiresAt`) / 1000000));

ALTER TABLE `VoiceSessionLease` MODIFY COLUMN `reservedSeconds` INTEGER NOT NULL;
