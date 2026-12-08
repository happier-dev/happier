-- CreateTable
CREATE TABLE "ArtifactSharedFolder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "parentId" TEXT,
    "projectKey" TEXT,
    "name" TEXT NOT NULL,
    CONSTRAINT "ArtifactSharedFolder_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactSharedFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ArtifactSharedFolder" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ArtifactSharedFolderGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "folderId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArtifactSharedFolderGrant_principal_check" CHECK (("principalKind" = 'account' AND "accountId" IS NOT NULL AND "teamId" IS NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'team' AND "accountId" IS NULL AND "teamId" IS NOT NULL AND "teamGroupId" IS NULL) OR ("principalKind" = 'group' AND "accountId" IS NULL AND "teamId" IS NULL AND "teamGroupId" IS NOT NULL)),
    CONSTRAINT "ArtifactSharedFolderGrant_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "ArtifactSharedFolder" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactSharedFolderGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactSharedFolderGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactSharedFolderGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ArtifactSharedFolderGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "Artifact" ADD COLUMN "sharedFolderId" TEXT REFERENCES "ArtifactSharedFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Artifact_sharedFolderId_idx" ON "Artifact"("sharedFolderId");

-- CreateIndex
CREATE INDEX "ArtifactSharedFolder_parentId_idx" ON "ArtifactSharedFolder"("parentId");

-- CreateIndex
CREATE INDEX "ArtifactSharedFolder_accountId_idx" ON "ArtifactSharedFolder"("accountId");

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_accountId_folderId_idx" ON "ArtifactSharedFolderGrant"("accountId", "folderId");

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_teamId_folderId_idx" ON "ArtifactSharedFolderGrant"("teamId", "folderId");

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_teamGroupId_folderId_idx" ON "ArtifactSharedFolderGrant"("teamGroupId", "folderId");

-- CreateIndex
CREATE INDEX "ArtifactSharedFolderGrant_createdByAccountId_idx" ON "ArtifactSharedFolderGrant"("createdByAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactSharedFolderGrant_folderId_accountId_key" ON "ArtifactSharedFolderGrant"("folderId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactSharedFolderGrant_folderId_teamId_key" ON "ArtifactSharedFolderGrant"("folderId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "ArtifactSharedFolderGrant_folderId_teamGroupId_key" ON "ArtifactSharedFolderGrant"("folderId", "teamGroupId");
