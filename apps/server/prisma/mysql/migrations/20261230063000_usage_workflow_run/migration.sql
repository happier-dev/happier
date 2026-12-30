ALTER TABLE `UsageEvent` ADD COLUMN `workflowRunId` VARCHAR(191) NULL;
CREATE INDEX `UsageEvent_account_workflow_run_observed_idx` ON `UsageEvent` (`accountId`, `workflowRunId`, `observedAt`);
