ALTER TABLE `ReviewWorkflowRun` ADD COLUMN `composedWorkflowRunId` VARCHAR(191) NULL;
CREATE INDEX `ReviewWorkflowRun_composedWorkflowRunId_idx` ON `ReviewWorkflowRun`(`composedWorkflowRunId`);
