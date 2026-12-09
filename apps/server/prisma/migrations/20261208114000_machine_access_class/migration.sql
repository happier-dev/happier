CREATE TYPE "MachineAccessClass" AS ENUM ('full', 'restricted');
ALTER TABLE "Machine" ADD COLUMN "accessClass" "MachineAccessClass" NOT NULL DEFAULT 'full';
