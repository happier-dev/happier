ALTER TABLE "TeamCredentialResource" ADD COLUMN "allMembersAllowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TeamCredentialGroupGrant" ADD COLUMN "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TeamCredentialMemberGrant" ADD COLUMN "allowTeamAutomations" BOOLEAN NOT NULL DEFAULT false;
