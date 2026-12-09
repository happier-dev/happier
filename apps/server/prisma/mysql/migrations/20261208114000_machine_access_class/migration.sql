ALTER TABLE `Machine` ADD COLUMN `accessClass` ENUM('full', 'restricted') NOT NULL DEFAULT 'full';
