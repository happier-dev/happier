-- AlterTable
ALTER TABLE "Account" ADD COLUMN "signInEpoch" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "TerminalSignInMachine" (
    "accountId" TEXT NOT NULL,
    "terminalSignInId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "endedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("accountId", "terminalSignInId", "machineId"),
    CONSTRAINT "TerminalSignInMachine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "TerminalSignInMachine_accountId_machineId_idx" ON "TerminalSignInMachine"("accountId", "machineId");
