-- CreateEnum
CREATE TYPE "TeamSeatRequestStatus" AS ENUM ('pending_approval', 'pending_confirmation', 'confirmed', 'cancelled');

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "autoApproveSeats" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "TeamSeatRequest" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "invitationId" TEXT,
    "requestedRole" "TeamRole" NOT NULL,
    "historyAccess" "SessionHistoryAccess" NOT NULL,
    "status" "TeamSeatRequestStatus" NOT NULL DEFAULT 'pending_approval',
    "provisionedIdentityId" TEXT,
    "teamIdentityConnectionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamSeatRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamSeatRequest_invitationId_key" ON "TeamSeatRequest"("invitationId");

-- CreateIndex
CREATE INDEX "TeamSeatRequest_teamId_status_createdAt_id_idx" ON "TeamSeatRequest"("teamId", "status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "TeamSeatRequest_teamId_accountId_key" ON "TeamSeatRequest"("teamId", "accountId");

-- AddForeignKey
ALTER TABLE "TeamSeatRequest" ADD CONSTRAINT "TeamSeatRequest_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamSeatRequest" ADD CONSTRAINT "TeamSeatRequest_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamSeatRequest" ADD CONSTRAINT "TeamSeatRequest_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "TeamInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
