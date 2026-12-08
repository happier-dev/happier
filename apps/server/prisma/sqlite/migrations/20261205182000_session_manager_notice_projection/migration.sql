CREATE TABLE "SessionManagerNotice" (
    "sessionId" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "acknowledged" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "SessionManagerNotice_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SessionManagerNotice_account_pending_idx" ON "SessionManagerNotice"("accountId", "acknowledged", "sessionId");
