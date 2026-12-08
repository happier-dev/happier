ALTER TABLE `Session` ADD COLUMN `workspaceId` VARCHAR(191) NULL;
CREATE INDEX `Session_workspace_selection_idx` ON `Session`(`accountId`, `workspaceId`, `currentStorageState`);
