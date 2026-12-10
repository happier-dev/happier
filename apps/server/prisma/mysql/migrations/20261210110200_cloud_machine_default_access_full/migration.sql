-- AlterTable
ALTER TABLE `Account` MODIFY `cloudMachineDefaultAccess` VARCHAR(191) NOT NULL DEFAULT 'full';

-- The Restricted default predates any released preference writer.
UPDATE `Account` SET `cloudMachineDefaultAccess` = 'full' WHERE `cloudMachineDefaultAccess` = 'restricted';
