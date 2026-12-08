CREATE TABLE "ContributorRecord" (
    "number" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "accountId" TEXT NOT NULL,
    "githubLogin" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ContributorRecord_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ContributorRecord_accountId_key" ON "ContributorRecord"("accountId");

-- Preserve attached legacy grants in their original grant order. Historical Supporter numbers remain reserved.
INSERT INTO "ContributorRecord" ("accountId", "githubLogin", "createdAt", "updatedAt")
SELECT "accountId", "githubLogin", COALESCE("grantedAt", "createdAt"), "updatedAt"
FROM "SupporterRecord"
WHERE "accountId" IS NOT NULL AND ("contributor" = true OR "kind" = 'contributor')
ORDER BY COALESCE("grantedAt", "createdAt"), "id";
