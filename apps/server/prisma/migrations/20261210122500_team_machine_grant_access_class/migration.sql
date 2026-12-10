ALTER TABLE "MachineGrant" ADD COLUMN "accessClass" "MachineAccessClass" NOT NULL DEFAULT 'full';

CREATE TABLE "MachineGrantMemberRestriction" (
    "machineGrantId" TEXT NOT NULL,
    "teamMembershipId" TEXT NOT NULL,
    CONSTRAINT "MachineGrantMemberRestriction_pkey" PRIMARY KEY ("machineGrantId", "teamMembershipId"),
    CONSTRAINT "MachineGrantMemberRestriction_grant_fkey" FOREIGN KEY ("machineGrantId") REFERENCES "MachineGrant" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MachineGrantMemberRestriction_member_fkey" FOREIGN KEY ("teamMembershipId") REFERENCES "TeamMembership" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MachineGrantMemberRestriction_member_idx" ON "MachineGrantMemberRestriction"("teamMembershipId");
