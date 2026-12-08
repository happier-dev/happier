-- CreateEnum
CREATE TYPE "ArtifactSharedFolderGrantLevel" AS ENUM ('view', 'comment', 'edit', 'admin');

-- AlterTable
ALTER TABLE "Artifact" ADD COLUMN     "sharedFolderId" TEXT;

-- CreateTable
CREATE TABLE "ArtifactSharedFolder" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "parentId" TEXT,
    "projectKey" TEXT,
    "name" TEXT NOT NULL,

    CONSTRAINT "ArtifactSharedFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArtifactSharedFolderGrant" (
    "id" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "principalKind" TEXT NOT NULL,
    "accountId" TEXT,
    "teamId" TEXT,
    "teamGroupId" TEXT,
    "accessLevel" "ArtifactSharedFolderGrantLevel" NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArtifactSharedFolderGrant_pkey" PRIMARY KEY ("id")
);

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

-- CreateIndex
CREATE INDEX "Artifact_sharedFolderId_idx" ON "Artifact"("sharedFolderId");

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_sharedFolderId_fkey" FOREIGN KEY ("sharedFolderId") REFERENCES "ArtifactSharedFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolder" ADD CONSTRAINT "ArtifactSharedFolder_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolder" ADD CONSTRAINT "ArtifactSharedFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ArtifactSharedFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "ArtifactSharedFolder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_teamGroupId_fkey" FOREIGN KEY ("teamGroupId") REFERENCES "TeamGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactSharedFolderGrant" ADD CONSTRAINT "ArtifactSharedFolderGrant_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
