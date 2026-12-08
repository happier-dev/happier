ALTER TABLE "Machine" RENAME COLUMN "terminalAuthRequestId" TO "signInId";
ALTER INDEX "Machine_terminalAuthRequestId_key" RENAME TO "Machine_signInId_key";

CREATE TABLE "AccountSignIn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "method" TEXT,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    CONSTRAINT "AccountSignIn_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "AccountSignIn_accountId_createdAt_idx" ON "AccountSignIn"("accountId", "createdAt");
