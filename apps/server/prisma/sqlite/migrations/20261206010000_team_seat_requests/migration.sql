-- CreateTable
CREATE TABLE "TeamSeatRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "teamId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "invitationId" TEXT,
    "requestedRole" TEXT NOT NULL,
    "historyAccess" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_approval',
    "provisionedIdentityId" TEXT,
    "teamIdentityConnectionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TeamSeatRequest_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamSeatRequest_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeamSeatRequest_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "TeamInvitation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable
ALTER TABLE "Team" ADD COLUMN "autoApproveSeats" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "TeamSeatRequest_invitationId_key" ON "TeamSeatRequest"("invitationId");

-- CreateIndex
CREATE INDEX "TeamSeatRequest_teamId_status_createdAt_id_idx" ON "TeamSeatRequest"("teamId", "status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "TeamSeatRequest_teamId_accountId_key" ON "TeamSeatRequest"("teamId", "accountId");
