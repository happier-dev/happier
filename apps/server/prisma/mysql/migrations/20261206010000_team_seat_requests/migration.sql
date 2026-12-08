-- AlterTable
ALTER TABLE `Team` ADD COLUMN `autoApproveSeats` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `TeamSeatRequest` (
    `id` VARCHAR(191) NOT NULL,
    `teamId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `invitationId` VARCHAR(191) NULL,
    `requestedRole` ENUM('owner', 'admin', 'member', 'guest') NOT NULL,
    `historyAccess` ENUM('all_existing', 'from_membership') NOT NULL,
    `status` ENUM('pending_approval', 'pending_confirmation', 'confirmed', 'cancelled') NOT NULL DEFAULT 'pending_approval',
    `provisionedIdentityId` VARCHAR(191) NULL,
    `teamIdentityConnectionId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `TeamSeatRequest_invitationId_key`(`invitationId`),
    INDEX `TeamSeatRequest_teamId_status_createdAt_id_idx`(`teamId`, `status`, `createdAt`, `id`),
    UNIQUE INDEX `TeamSeatRequest_teamId_accountId_key`(`teamId`, `accountId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TeamSeatRequest` ADD CONSTRAINT `TeamSeatRequest_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `Team`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamSeatRequest` ADD CONSTRAINT `TeamSeatRequest_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TeamSeatRequest` ADD CONSTRAINT `TeamSeatRequest_invitationId_fkey` FOREIGN KEY (`invitationId`) REFERENCES `TeamInvitation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
