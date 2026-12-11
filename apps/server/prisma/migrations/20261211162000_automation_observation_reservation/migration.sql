ALTER TABLE "AutomationRun" ADD COLUMN "observationReservationKey" TEXT;
CREATE UNIQUE INDEX "AutomationRun_trigger_observation_key" ON "AutomationRun"("triggerId", "observationReservationKey");
