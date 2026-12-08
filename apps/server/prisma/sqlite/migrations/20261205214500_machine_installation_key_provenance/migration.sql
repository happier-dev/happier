ALTER TABLE "Machine" ADD COLUMN "installationKeyIsPredecessor" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Machine" SET "installationKeyIsPredecessor" = true;
