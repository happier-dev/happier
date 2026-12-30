ALTER TABLE "Machine" ADD COLUMN "repairServiceOccurrence" TEXT;
ALTER TABLE "Machine" ADD COLUMN "repairRebootOccurrence" TEXT;

CREATE TABLE "MachineRepairCredential" (
    "machineId" TEXT NOT NULL,
    "homeId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "setupId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "repairPublicKey" TEXT NOT NULL,
    "hostKey" TEXT,
    "trustFailure" TEXT,
    "sealedKey" TEXT NOT NULL,
    CONSTRAINT "MachineRepairCredential_pkey" PRIMARY KEY ("machineId"),
    CONSTRAINT "MachineRepairCredential_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
