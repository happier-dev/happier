ALTER TABLE "MachineSecretGrant" ADD COLUMN "teamId" TEXT;
ALTER TABLE "MachineSecretGrant" ADD COLUMN "teamCredentialResourceId" TEXT REFERENCES "TeamCredentialResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "MSG_team_credential_resource_idx" ON "MachineSecretGrant"("teamCredentialResourceId");
