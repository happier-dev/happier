ALTER TABLE "SavedSecretAccountGrant" ADD COLUMN "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SavedSecretTeamGrant" ADD COLUMN "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SavedSecretGroupGrant" ADD COLUMN "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;
