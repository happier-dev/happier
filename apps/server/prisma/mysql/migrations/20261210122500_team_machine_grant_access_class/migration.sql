ALTER TABLE `MachineGrant` ADD COLUMN `accessClass` ENUM('full', 'restricted') NOT NULL DEFAULT 'full';

CREATE TABLE `MachineGrantMemberRestriction` (
    `machineGrantId` VARCHAR(191) NOT NULL,
    `teamMembershipId` VARCHAR(191) NOT NULL,
    PRIMARY KEY (`machineGrantId`, `teamMembershipId`),
    INDEX `MachineGrantMemberRestriction_member_idx`(`teamMembershipId`),
    CONSTRAINT `MachineGrantMemberRestriction_grant_fkey` FOREIGN KEY (`machineGrantId`) REFERENCES `MachineGrant` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `MachineGrantMemberRestriction_member_fkey` FOREIGN KEY (`teamMembershipId`) REFERENCES `TeamMembership` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
