CREATE TABLE `SandboxCreditEntry` (
    `key` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(191) NOT NULL,
    `bucket` VARCHAR(191) NOT NULL,
    `credits` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `SandboxCreditEntry_accountId_bucket_idx`(`accountId`, `bucket`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `HostedSandboxLease` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `managedMachineId` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(191) NOT NULL,
    `resourceTier` VARCHAR(191) NOT NULL,
    `providerResourceId` VARCHAR(191) NULL,
    `resource` JSON NULL,
    `reservedCredits` INTEGER NOT NULL,
    `includedReservedCredits` INTEGER NOT NULL,
    `settledCredits` INTEGER NOT NULL DEFAULT 0,
    `startedAt` DATETIME(3) NULL,
    `hibernatedAt` DATETIME(3) NULL,
    `endedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `fenceToken` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `HostedSandboxLease_managedMachineId_key`(`managedMachineId`),
    INDEX `HostedSandboxLease_accountId_status_idx`(`accountId`, `status`),
    INDEX `HostedSandboxLease_status_expiresAt_idx`(`status`, `expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SandboxCreditEntry` ADD CONSTRAINT `SandboxCreditEntry_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `HostedSandboxLease` ADD CONSTRAINT `HostedSandboxLease_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
