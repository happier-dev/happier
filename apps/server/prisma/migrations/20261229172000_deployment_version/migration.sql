CREATE TABLE "DeploymentVersion" (
    "id" TEXT NOT NULL,
    "environmentId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "serving" JSONB,
    "contentArtifactId" TEXT,
    "contentHeaderVersion" INTEGER,
    "contentBodyVersion" INTEGER,
    "createdByAccountId" TEXT,
    "lastAskedOnDay" TEXT,
    "keptOnPurpose" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DeploymentVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DeploymentVersion_environmentId_key_key" UNIQUE ("environmentId", "key"),
    CONSTRAINT "DeploymentVersion_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "DeploymentEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeploymentVersion_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "DeploymentVersion_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "DeploymentVersionAudienceGroup" (
    "environmentId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    PRIMARY KEY ("environmentId", "id"),
    CONSTRAINT "DeploymentVersionAudienceGroup_environmentId_fkey" FOREIGN KEY ("environmentId")
        REFERENCES "DeploymentEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DeploymentVersionHistory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "versionId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorAccountId" TEXT,
    "kind" TEXT NOT NULL,
    "audience" JSONB,
    CONSTRAINT "DeploymentVersionHistory_versionId_fkey" FOREIGN KEY ("versionId")
        REFERENCES "DeploymentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeploymentVersionHistory_actorAccountId_fkey" FOREIGN KEY ("actorAccountId")
        REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "DeploymentVersionHistory_versionId_revision_key" ON "DeploymentVersionHistory"("versionId", "revision");
CREATE INDEX "DeploymentVersionHistory_actorAccountId_idx" ON "DeploymentVersionHistory"("actorAccountId");
