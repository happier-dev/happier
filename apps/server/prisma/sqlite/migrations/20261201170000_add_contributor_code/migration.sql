CREATE TABLE "new_ContributorRecord" (
    "number" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "accountId" TEXT,
    "code" TEXT,
    "githubLogin" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ContributorRecord_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "new_ContributorRecord" ("number", "accountId", "githubLogin", "createdAt", "updatedAt")
SELECT "number", "accountId", "githubLogin", "createdAt", "updatedAt" FROM "ContributorRecord";

-- Preserve the highest issued number even when the original row was deleted.
INSERT INTO "sqlite_sequence" ("name", "seq")
SELECT 'new_ContributorRecord', "seq" FROM "sqlite_sequence"
WHERE "name" = 'ContributorRecord' AND NOT EXISTS (
    SELECT 1 FROM "sqlite_sequence" WHERE "name" = 'new_ContributorRecord'
);
UPDATE "sqlite_sequence"
SET "seq" = MAX("seq", COALESCE((SELECT "seq" FROM "sqlite_sequence" WHERE "name" = 'ContributorRecord'), 0))
WHERE "name" = 'new_ContributorRecord';

DROP TABLE "ContributorRecord";
ALTER TABLE "new_ContributorRecord" RENAME TO "ContributorRecord";

CREATE UNIQUE INDEX "ContributorRecord_accountId_key" ON "ContributorRecord"("accountId");
CREATE UNIQUE INDEX "ContributorRecord_code_key" ON "ContributorRecord"("code");
