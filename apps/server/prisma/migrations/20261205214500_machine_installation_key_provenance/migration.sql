BEGIN;
ALTER TABLE "Machine" ADD COLUMN "installationKeyIsPredecessor" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Machine" ALTER COLUMN "installationKeyIsPredecessor" SET DEFAULT false;
COMMIT;
