ALTER TABLE `AutomationRun` ADD COLUMN `subjectKind` VARCHAR(191) NULL,
    ADD COLUMN `subjectKey` VARCHAR(191) NULL;

CREATE INDEX `AutomationRun_account_subject_created_id_idx`
    ON `AutomationRun`(`accountId`, `subjectKind`, `subjectKey`, `createdAt` DESC, `id` DESC);
