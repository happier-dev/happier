ALTER TABLE "Machine" RENAME COLUMN "terminalAuthRequestId" TO "signInId";
DROP INDEX "Machine_terminalAuthRequestId_key";
CREATE UNIQUE INDEX "Machine_signInId_key" ON "Machine"("signInId");

CREATE TABLE "AccountSignIn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "method" TEXT,
    "label" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME,
    CONSTRAINT "AccountSignIn_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "AccountSignIn_accountId_createdAt_idx" ON "AccountSignIn"("accountId", "createdAt");
