-- Each hour of a cloud computer is paid from the credit that existed when it was held.
ALTER TABLE `HostedSandboxLease` ADD COLUMN `purchasedHolds` JSON NULL;
