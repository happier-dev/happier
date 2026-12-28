-- MySQL uses a virtual projection so the optimizer can directly match payer equality.
-- VARCHAR(199) covers the stored owner kind, colon and MySQL's VARCHAR(191) owner ID.
ALTER TABLE `SimpleCache`
    ADD COLUMN `hostedAnalyticsClaimPayer` VARCHAR(199) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
        GENERATED ALWAYS AS (CASE WHEN `key` >= 'hosted-analytics.inflight.v1:' AND `key` < 'hosted-analytics.inflight.v2:'
            THEN SUBSTRING_INDEX(SUBSTRING(`value`, LOCATE(':', `value`) + 38), ':"', 1) END) VIRTUAL,
    ADD INDEX `SimpleCache_hosted_analytics_payer_createdAt_idx` (`hostedAnalyticsClaimPayer`, `createdAt`);
