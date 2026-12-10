CREATE TYPE "HostedDataViewDeliveryOutcome" AS ENUM ('delivered', 'cooldown');

ALTER TABLE "AutomationRun" ADD COLUMN "hostedDataViewDeliveryOutcome" "HostedDataViewDeliveryOutcome";
