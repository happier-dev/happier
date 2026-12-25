-- Records from now on when an Account or Team starts and stops paying for a plan, by month and without a purchase id.
CREATE TABLE `PlanSubscriberPeriod` (
    `id` varchar(191) NOT NULL,
    `subjectKind` varchar(191) NOT NULL,
    `subjectId` varchar(191) NULL,
    `planId` varchar(191) NOT NULL,
    `startedMonth` varchar(191) NULL,
    `startedByChange` boolean NOT NULL DEFAULT false,
    `endedMonth` varchar(191) NULL,
    `endedByChange` boolean NOT NULL DEFAULT false,
    `recordedMonth` varchar(191) NOT NULL,

    INDEX `PlanSubscriberPeriod_subjectKind_subjectId_idx`(`subjectKind`, `subjectId`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
