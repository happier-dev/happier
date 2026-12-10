CREATE TABLE `PlanSubscriberOccupancy` (
    `subjectKind` VARCHAR(191) NOT NULL,
    `subjectId` VARCHAR(191) NOT NULL,
    `planId` VARCHAR(191) NOT NULL,
    `endsAt` DATETIME(3) NULL,

    INDEX `PlanSubscriberOccupancy_planId_endsAt_idx`(`planId`, `endsAt`),
    PRIMARY KEY (`subjectKind`, `subjectId`, `planId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
