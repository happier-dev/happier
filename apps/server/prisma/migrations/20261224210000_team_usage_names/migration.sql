-- Names a member shares with the Team's owners and admins; the member's own App writes them, sealed for encrypted Accounts.
ALTER TABLE "TeamMembership" ADD COLUMN "usageProjectNames" TEXT;
ALTER TABLE "TeamMembership" ADD COLUMN "usageSessionTitles" TEXT;
ALTER TABLE "TeamMembership" ADD COLUMN "usageNamesAt" TIMESTAMP(3);
