-- A Pool can start computers from saved setups, and remembers which computers it started.
ALTER TABLE "MachinePool" ADD COLUMN "routing" TEXT NOT NULL DEFAULT 'least_busy';

-- AlterTable
ALTER TABLE "ManagedMachine" ADD COLUMN "machinePoolId" TEXT REFERENCES "MachinePool" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "MachinePoolPresetMember" (
    "poolId" TEXT NOT NULL,
    "presetId" TEXT NOT NULL,
    "priorityTier" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sessionsPerMachine" INTEGER NOT NULL,
    "maximumMachines" INTEGER NOT NULL,

    PRIMARY KEY ("poolId", "presetId"),
    CONSTRAINT "MachinePoolPresetMember_poolId_fkey" FOREIGN KEY ("poolId") REFERENCES "MachinePool" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MachinePoolPresetMember_presetId_fkey" FOREIGN KEY ("presetId") REFERENCES "ManagedMachinePreset" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "MachinePoolPresetMember_presetId_idx" ON "MachinePoolPresetMember"("presetId");

-- CreateIndex
CREATE INDEX "ManagedMachine_machinePoolId_presetId_idx" ON "ManagedMachine"("machinePoolId", "presetId");
