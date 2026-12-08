CREATE TABLE "MachineRepairCredential" (
    "machineId" TEXT NOT NULL PRIMARY KEY,
    "installationId" TEXT,
    "encryptedPrivateKey" BLOB NOT NULL,
    "publicKey" TEXT NOT NULL,
    "address" TEXT,
    "port" INTEGER,
    "hostKey" TEXT,
    "activatedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MachineRepairCredential_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
