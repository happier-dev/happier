ALTER TABLE `VoiceSessionLease` ADD COLUMN `claimedAt` DATETIME(3);
ALTER TABLE `VoiceSessionLease` ADD COLUMN `attestedDurationSeconds` INTEGER;
ALTER TABLE `VoiceSessionLease` ADD COLUMN `endedAt` DATETIME(3);
