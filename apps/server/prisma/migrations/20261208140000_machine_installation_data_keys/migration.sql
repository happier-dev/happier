ALTER TABLE "AccessKey" ADD COLUMN "machineEnvelope" BYTEA;
ALTER TABLE "Machine" ADD COLUMN "installationDataEncryptionKey" BYTEA;
