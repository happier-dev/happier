CREATE TABLE "ContributorRecord" (
    "number" SERIAL NOT NULL,
    "accountId" TEXT NOT NULL,
    "githubLogin" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ContributorRecord_pkey" PRIMARY KEY ("number")
);

CREATE UNIQUE INDEX "ContributorRecord_accountId_key" ON "ContributorRecord"("accountId");

ALTER TABLE "ContributorRecord" ADD CONSTRAINT "ContributorRecord_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve attached legacy grants in their original grant order. Historical Supporter numbers remain reserved.
INSERT INTO "ContributorRecord" ("accountId", "githubLogin", "createdAt", "updatedAt")
SELECT "accountId", "githubLogin", COALESCE("grantedAt", "createdAt"), "updatedAt"
FROM "SupporterRecord"
WHERE "accountId" IS NOT NULL AND ("contributor" = true OR "kind" = 'contributor')
ORDER BY COALESCE("grantedAt", "createdAt"), "id";
