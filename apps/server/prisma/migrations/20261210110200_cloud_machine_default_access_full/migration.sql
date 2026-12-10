-- AlterTable
ALTER TABLE "Account" ALTER COLUMN "cloudMachineDefaultAccess" SET DEFAULT 'full';

-- The Restricted default predates any released preference writer.
UPDATE "Account" SET "cloudMachineDefaultAccess" = 'full' WHERE "cloudMachineDefaultAccess" = 'restricted';
