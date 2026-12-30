ALTER TABLE `WorkflowRunInvocation` ADD COLUMN `waitEndsAt` DATETIME(3) NULL;
ALTER TABLE `WorkflowRunInvocation` ADD COLUMN `waitDateOnly` BOOLEAN NULL;

CREATE INDEX `WorkflowRunInvocation_lifecycle_waitEndsAt_idx` ON `WorkflowRunInvocation`(`lifecycle`, `waitEndsAt`);
