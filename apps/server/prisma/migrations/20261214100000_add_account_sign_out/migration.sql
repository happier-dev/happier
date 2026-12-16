-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "signInEpoch" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "TerminalSignInMachine" (
    "accountId" TEXT NOT NULL,
    "terminalSignInId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TerminalSignInMachine_pkey" PRIMARY KEY ("accountId","terminalSignInId","machineId")
);

-- CreateIndex
CREATE INDEX "TerminalSignInMachine_accountId_machineId_idx" ON "TerminalSignInMachine"("accountId", "machineId");

-- AddForeignKey
ALTER TABLE "TerminalSignInMachine" ADD CONSTRAINT "TerminalSignInMachine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
