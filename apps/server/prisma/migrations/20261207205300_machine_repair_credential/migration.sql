CREATE TABLE "MachineRepairCredential" (
    "machineId" TEXT NOT NULL,
    "installationId" TEXT,
    "encryptedPrivateKey" BYTEA NOT NULL,
    "publicKey" TEXT NOT NULL,
    "address" TEXT,
    "port" INTEGER,
    "hostKey" TEXT,
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MachineRepairCredential_pkey" PRIMARY KEY ("machineId")
);

ALTER TABLE "MachineRepairCredential" ADD CONSTRAINT "MachineRepairCredential_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
