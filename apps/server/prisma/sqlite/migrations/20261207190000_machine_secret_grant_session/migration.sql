ALTER TABLE "MachineSecretGrant" ADD COLUMN "sessionId" TEXT REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MachineSecretGrant" ADD COLUMN "connectedAccountId" TEXT;
ALTER TABLE "MachineSecretGrant" ADD COLUMN "accountRefreshEnvelope" TEXT;
CREATE INDEX "MSG_session_installation_idx" ON "MachineSecretGrant"("sessionId", "machineId", "installationId");
