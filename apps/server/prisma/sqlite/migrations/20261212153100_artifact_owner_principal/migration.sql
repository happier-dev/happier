-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Artifact" (
    "sharedFolderId" TEXT,
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT,
    "ownerTeamId" TEXT,
    "teamEncryptionMode" TEXT,
    "kind" TEXT,
    "approvalState" TEXT,
    "approvalSessionId" TEXT,
    "transcriptVisualPublication" JSONB,
    "header" BLOB NOT NULL,
    "headerVersion" INTEGER NOT NULL DEFAULT 0,
    "lastUpdateOperation" TEXT,
    "writtenByOthers" BOOLEAN NOT NULL DEFAULT false,
    "body" BLOB NOT NULL,
    "bodyVersion" INTEGER NOT NULL DEFAULT 0,
    "provenance" BLOB,
    "provenanceDataEncryptionKey" BLOB,
    "currentBlobId" TEXT,
    "deletedAt" DATETIME,
    "dataEncryptionKey" BLOB NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Artifact_owner_principal_check" CHECK (
        ("accountId" IS NOT NULL AND "ownerTeamId" IS NULL AND "teamEncryptionMode" IS NULL)
        OR ("accountId" IS NULL AND "ownerTeamId" IS NOT NULL AND "teamEncryptionMode" IS NOT NULL AND "teamEncryptionMode" IN ('plain', 'e2ee'))
    ),
    CONSTRAINT "Artifact_sharedFolderId_fkey" FOREIGN KEY ("sharedFolderId") REFERENCES "ArtifactSharedFolder" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Artifact_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Artifact_ownerTeamId_fkey" FOREIGN KEY ("ownerTeamId") REFERENCES "Team" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Artifact" ("accountId", "approvalSessionId", "approvalState", "body", "bodyVersion", "createdAt", "currentBlobId", "dataEncryptionKey", "deletedAt", "header", "headerVersion", "id", "kind", "lastUpdateOperation", "provenance", "provenanceDataEncryptionKey", "seq", "sharedFolderId", "transcriptVisualPublication", "updatedAt", "writtenByOthers") SELECT "accountId", "approvalSessionId", "approvalState", "body", "bodyVersion", "createdAt", "currentBlobId", "dataEncryptionKey", "deletedAt", "header", "headerVersion", "id", "kind", "lastUpdateOperation", "provenance", "provenanceDataEncryptionKey", "seq", "sharedFolderId", "transcriptVisualPublication", "updatedAt", "writtenByOthers" FROM "Artifact";
DROP TABLE "Artifact";
ALTER TABLE "new_Artifact" RENAME TO "Artifact";
CREATE INDEX "Artifact_accountId_idx" ON "Artifact"("accountId");
CREATE INDEX "Artifact_accountId_updatedAt_idx" ON "Artifact"("accountId", "updatedAt");
CREATE INDEX "Artifact_accountId_kind_idx" ON "Artifact"("accountId", "kind");
CREATE INDEX "Artifact_accountId_kind_approvalState_updatedAt_id_idx" ON "Artifact"("accountId", "kind", "approvalState", "updatedAt", "id");
CREATE INDEX "Artifact_accountId_approvalSessionId_updatedAt_id_idx" ON "Artifact"("accountId", "approvalSessionId", "updatedAt", "id");
CREATE INDEX "Artifact_ownerTeamId_kind_updatedAt_id_idx" ON "Artifact"("ownerTeamId", "kind", "updatedAt", "id");
CREATE INDEX "Artifact_sharedFolderId_idx" ON "Artifact"("sharedFolderId");
CREATE TABLE "new_ArtifactGrant" (
    "requiredByTeamPolicy" BOOLEAN NOT NULL DEFAULT false,
    "id" TEXT NOT NULL PRIMARY KEY,
    "artifactId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" TEXT NOT NULL,
    "createdByAccountId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArtifactGrant_principal_check" CHECK (("principalKind" = 'account' AND "accountId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'team' AND "accountId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'group' AND "accountId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL)),
    CONSTRAINT "ArtifactGrant_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_ArtifactGrant" ("accessLevel", "accountId", "artifactId", "createdAt", "createdByAccountId", "id", "principalKind", "requiredByTeamPolicy", "teamGroupId", "teamId") SELECT "accessLevel", "accountId", "artifactId", "createdAt", "createdByAccountId", "id", "principalKind", "requiredByTeamPolicy", "teamGroupId", "teamId" FROM "ArtifactGrant";
DROP TABLE "ArtifactGrant";
ALTER TABLE "new_ArtifactGrant" RENAME TO "ArtifactGrant";
CREATE INDEX "ArtifactGrant_accountId_artifactId_idx" ON "ArtifactGrant"("accountId", "artifactId");
CREATE INDEX "ArtifactGrant_teamId_artifactId_idx" ON "ArtifactGrant"("teamId", "artifactId");
CREATE INDEX "ArtifactGrant_teamGroupId_artifactId_idx" ON "ArtifactGrant"("teamGroupId", "artifactId");
CREATE INDEX "ArtifactGrant_createdByAccountId_idx" ON "ArtifactGrant"("createdByAccountId");
CREATE UNIQUE INDEX "ArtifactGrant_artifactId_accountId_key" ON "ArtifactGrant"("artifactId", "accountId");
CREATE UNIQUE INDEX "ArtifactGrant_artifactId_teamId_key" ON "ArtifactGrant"("artifactId", "teamId");
CREATE UNIQUE INDEX "ArtifactGrant_artifactId_teamGroupId_key" ON "ArtifactGrant"("artifactId", "teamGroupId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
