ALTER TABLE `AutomationRun` ADD COLUMN `observationReservationKey` VARCHAR(191);
CREATE UNIQUE INDEX `AutomationRun_trigger_observation_key` ON `AutomationRun`(`triggerId`, `observationReservationKey`);
