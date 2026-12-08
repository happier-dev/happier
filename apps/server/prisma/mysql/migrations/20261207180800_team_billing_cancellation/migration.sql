ALTER TABLE `Team` ADD COLUMN `planCancellationScheduled` BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE `TeamBillingCancellation` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `immediate` BOOLEAN NOT NULL DEFAULT false,
    `requestedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completedAt` DATETIME(3),
    `providerOutcome` VARCHAR(191),
    `lastProviderFailure` VARCHAR(191),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE INDEX `TeamBillingCancellation_teamId_completedAt_idx` ON `TeamBillingCancellation`(`teamId`, `completedAt`);

CREATE INDEX `TeamBillingCancellation_completedAt_requestedAt_id_idx` ON `TeamBillingCancellation`(`completedAt`, `requestedAt`, `id`);

-- Preserve cancellation intent for Teams that were archived before it was recorded.
INSERT INTO `TeamBillingCancellation` (`id`, `teamId`, `immediate`)
SELECT `id`, `id`, true
FROM `Team`
WHERE `archivedAt` IS NOT NULL AND `paidSeats` > 0;
