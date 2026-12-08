ALTER TABLE "MachineSecretGrant" ADD COLUMN "sessionId" TEXT;
ALTER TABLE "MachineSecretGrant" ADD COLUMN "connectedAccountId" TEXT;
ALTER TABLE "MachineSecretGrant" ADD COLUMN "accountRefreshEnvelope" TEXT;
CREATE INDEX "MSG_session_installation_idx" ON "MachineSecretGrant"("sessionId", "machineId", "installationId");
ALTER TABLE "MachineSecretGrant" ADD CONSTRAINT "MachineSecretGrant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
