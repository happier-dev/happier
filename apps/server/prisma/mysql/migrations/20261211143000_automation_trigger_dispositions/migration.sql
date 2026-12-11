-- CreateTable
CREATE TABLE `AutomationTriggerDisposition` (
    `id` VARCHAR(191) NOT NULL,
    `automationId` VARCHAR(191) NOT NULL,
    `triggerId` VARCHAR(191) NOT NULL,
    `observedAt` DATETIME(3) NOT NULL,
    `disposition` VARCHAR(191) NULL,
    `reasonCode` VARCHAR(191) NULL,
    `filterRuleIndex` INTEGER NULL,
    `runId` VARCHAR(191) NULL,

    INDEX `AutomationTriggerDisposition_trigger_window_idx`(`triggerId`, `observedAt`, `id`),
    INDEX `AutomationTriggerDisposition_automation_window_idx`(`automationId`, `observedAt`, `id`),
    INDEX `AutomationTriggerDisposition_run_idx`(`runId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AutomationTriggerDisposition` ADD CONSTRAINT `AutomationTriggerDisposition_automationId_fkey` FOREIGN KEY (`automationId`) REFERENCES `Automation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AutomationTriggerDisposition` ADD CONSTRAINT `AutomationTriggerDisposition_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
