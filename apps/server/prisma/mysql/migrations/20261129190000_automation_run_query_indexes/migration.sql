-- CreateIndex
CREATE INDEX `AutomationRun_automation_origin_started_id_idx` ON `AutomationRun`(`automationId`, `originKind`, `startedAt` DESC, `id` DESC);

-- CreateIndex
CREATE INDEX `AutomationRun_trigger_origin_started_id_idx` ON `AutomationRun`(`triggerId`, `originKind`, `startedAt` DESC, `id` DESC);

-- CreateIndex
CREATE INDEX `AutomationRun_account_trigger_state_finished_idx` ON `AutomationRun`(`accountId`, `triggerId`, `state`, `finishedAt` DESC, `createdAt` DESC, `id` DESC);

-- CreateIndex
CREATE INDEX `AutomationRun_trigger_cause_created_id_state_idx` ON `AutomationRun`(`triggerId`, `causeKind`, `causeTriggerKind`, `createdAt` DESC, `id` DESC, `state`);
