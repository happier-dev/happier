-- ProjectSource ownership, not creator attribution, decides its lifetime.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_ProjectSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdByAccountId" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "repository" JSONB,
    "owner" JSONB NOT NULL,
    "defaultRef" TEXT,
    "subdir" TEXT,
    "audience" JSONB NOT NULL,
    "attachments" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "deletedAt" DATETIME,
    CONSTRAINT "ProjectSource_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

INSERT INTO "new_ProjectSource" ("id", "createdByAccountId", "revision", "name", "repository", "owner", "defaultRef", "subdir", "audience", "attachments", "createdAt", "updatedAt", "deletedAt")
SELECT "id", "createdByAccountId", "revision", "name", "repository",
    CASE WHEN "owner" IS NULL OR json_type("owner") = 'null'
        THEN json_object('kind', 'account', 'accountId', "createdByAccountId")
        ELSE "owner"
    END,
    "defaultRef", "subdir", "audience", "attachments", "createdAt", "updatedAt", "deletedAt"
FROM "ProjectSource";

DROP TABLE "ProjectSource";
ALTER TABLE "new_ProjectSource" RENAME TO "ProjectSource";
CREATE INDEX "ProjectSource_createdByAccountId_id_idx" ON "ProjectSource"("createdByAccountId", "id");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
