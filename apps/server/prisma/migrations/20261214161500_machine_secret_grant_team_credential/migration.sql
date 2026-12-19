ALTER TABLE "MachineSecretGrant" ADD COLUMN "teamId" TEXT;
ALTER TABLE "MachineSecretGrant" ADD COLUMN "teamCredentialResourceId" TEXT;
CREATE INDEX "MSG_team_credential_resource_idx" ON "MachineSecretGrant"("teamCredentialResourceId");
ALTER TABLE "MachineSecretGrant" ADD CONSTRAINT "MachineSecretGrant_teamCredentialResourceId_fkey" FOREIGN KEY ("teamCredentialResourceId") REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
