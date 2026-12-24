-- How many quiet computers of a saved setup a Pool leaves on. None until somebody asks for it.
ALTER TABLE "MachinePoolPresetMember" ADD COLUMN "keepReadyMachines" INTEGER NOT NULL DEFAULT 0;
