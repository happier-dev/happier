ALTER TABLE `BillingRevenueEntry` ADD COLUMN `recognitionStartsAt` DATETIME(3);
ALTER TABLE `BillingRevenueEntry` ADD COLUMN `recognitionEndsAt` DATETIME(3);
CREATE INDEX `BillingRevenueEntry_recognitionEndsAt_idx` ON `BillingRevenueEntry`(`recognitionEndsAt`);
