CREATE TABLE "SessionUsageLimitWait" (
    "sessionId" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "armed" BOOLEAN NOT NULL,
    "intentRevision" INTEGER NOT NULL,
    "dueAtMs" BIGINT,
    CONSTRAINT "SessionUsageLimitWait_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SessionUsageLimitWait_account_armed_idx" ON "SessionUsageLimitWait"("accountId", "armed", "sessionId");
