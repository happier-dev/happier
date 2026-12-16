CREATE TABLE `ReviewWorkflowRun` (
    `reviewId` VARCHAR(191) NOT NULL,
    `roundOrdinal` INT NOT NULL,
    `runId` VARCHAR(191) NOT NULL,
    PRIMARY KEY (`reviewId`, `roundOrdinal`),
    CONSTRAINT `ReviewWorkflowRun_reviewId_fkey` FOREIGN KEY (`reviewId`) REFERENCES `ReviewMetadata`(`artifactId`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE INDEX `ReviewWorkflowRun_runId_idx` ON `ReviewWorkflowRun`(`runId`);

INSERT INTO `ReviewWorkflowRun` (`reviewId`, `roundOrdinal`, `runId`)
SELECT `artifactId`, 1, `workflowRunId`
FROM `ReviewMetadata`
WHERE `workflowRunId` IS NOT NULL;
