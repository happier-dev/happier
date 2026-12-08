-- AlterTable
ALTER TABLE "Deployment" ADD COLUMN "acceptedHostedOperation" JSONB;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_DeploymentEnvironment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectSourceId" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "protection" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "previewTemplateEnvironmentId" TEXT,
    "previewRepositoryId" TEXT,
    "previewPullRequestId" TEXT,
    "previewTargetLinkId" TEXT,
    "previewCompanionOfEnvironmentId" TEXT,
    "deployerMode" TEXT NOT NULL,
    "dataEditorMode" TEXT NOT NULL DEFAULT 'off',
    "dataAgentAccess" TEXT NOT NULL DEFAULT 'read',
    "controllerMachineId" TEXT,
    "buildMachineId" TEXT,
    "edgeMachineId" TEXT,
    "telemetryMachineId" TEXT,
    "telemetryTokenHash" TEXT,
    "telemetryPendingTokenHash" TEXT,
    "telemetryPendingTargetLinkId" TEXT,
    "telemetryPendingTargetLinkRevision" INTEGER,
    "telemetryMetricsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "telemetryAppLlmCostEnabled" BOOLEAN NOT NULL DEFAULT false,
    "telemetryExceptionsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "telemetryEventsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "analyticsPublicKeyHash" TEXT,
    "runtimeTargetLinkId" TEXT,
    "pendingDeployContent" JSONB,
    "referencedSavedSecretRevisions" JSONB,
    "contentArtifactId" TEXT NOT NULL,
    "contentHeaderVersion" INTEGER NOT NULL,
    "contentBodyVersion" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "deletedAt" DATETIME,
    CONSTRAINT "DeploymentEnvironment_projectSourceId_fkey" FOREIGN KEY ("projectSourceId") REFERENCES "ProjectSource" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeploymentEnvironment_createdByAccountId_fkey" FOREIGN KEY ("createdByAccountId") REFERENCES "Account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeploymentEnvironment_previewTemplateEnvironmentId_fkey" FOREIGN KEY ("previewTemplateEnvironmentId") REFERENCES "DeploymentEnvironment" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "DeploymentEnvironment_previewRepositoryId_fkey" FOREIGN KEY ("previewRepositoryId") REFERENCES "ProjectSource" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "DeploymentEnvironment_previewTargetLinkId_fkey" FOREIGN KEY ("previewTargetLinkId") REFERENCES "DeploymentTargetLink" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "DeploymentEnvironment_previewCompanionOfEnvironmentId_fkey" FOREIGN KEY ("previewCompanionOfEnvironmentId") REFERENCES "DeploymentEnvironment" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "DeploymentEnvironment_controllerMachineId_fkey" FOREIGN KEY ("controllerMachineId") REFERENCES "Machine" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeploymentEnvironment_buildMachineId_fkey" FOREIGN KEY ("buildMachineId") REFERENCES "Machine" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeploymentEnvironment_edgeMachineId_fkey" FOREIGN KEY ("edgeMachineId") REFERENCES "Machine" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeploymentEnvironment_telemetryMachineId_fkey" FOREIGN KEY ("telemetryMachineId") REFERENCES "Machine" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeploymentEnvironment_runtimeTargetLinkId_fkey" FOREIGN KEY ("runtimeTargetLinkId") REFERENCES "DeploymentTargetLink" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "DeploymentEnvironment_contentArtifactId_fkey" FOREIGN KEY ("contentArtifactId") REFERENCES "Artifact" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_DeploymentEnvironment" ("analyticsPublicKeyHash", "buildMachineId", "contentArtifactId", "contentBodyVersion", "contentHeaderVersion", "controllerMachineId", "createdAt", "createdByAccountId", "dataAgentAccess", "dataEditorMode", "deletedAt", "deployerMode", "edgeMachineId", "id", "pendingDeployContent", "previewCompanionOfEnvironmentId", "previewPullRequestId", "previewRepositoryId", "previewTargetLinkId", "previewTemplateEnvironmentId", "projectSourceId", "protection", "purpose", "referencedSavedSecretRevisions", "revision", "runtimeTargetLinkId", "telemetryAppLlmCostEnabled", "telemetryEventsEnabled", "telemetryExceptionsEnabled", "telemetryMachineId", "telemetryMetricsEnabled", "telemetryPendingTargetLinkId", "telemetryPendingTargetLinkRevision", "telemetryPendingTokenHash", "telemetryTokenHash", "updatedAt") SELECT "analyticsPublicKeyHash", "buildMachineId", "contentArtifactId", "contentBodyVersion", "contentHeaderVersion", "controllerMachineId", "createdAt", "createdByAccountId", "dataAgentAccess", "dataEditorMode", "deletedAt", "deployerMode", "edgeMachineId", "id", "pendingDeployContent", "previewCompanionOfEnvironmentId", "previewPullRequestId", "previewRepositoryId", "previewTargetLinkId", "previewTemplateEnvironmentId", "projectSourceId", "protection", "purpose", "referencedSavedSecretRevisions", "revision", "runtimeTargetLinkId", "telemetryAppLlmCostEnabled", "telemetryEventsEnabled", "telemetryExceptionsEnabled", "telemetryMachineId", "telemetryMetricsEnabled", "telemetryPendingTargetLinkId", "telemetryPendingTargetLinkRevision", "telemetryPendingTokenHash", "telemetryTokenHash", "updatedAt" FROM "DeploymentEnvironment";
DROP TABLE "DeploymentEnvironment";
ALTER TABLE "new_DeploymentEnvironment" RENAME TO "DeploymentEnvironment";
CREATE UNIQUE INDEX "DeploymentEnvironment_previewCompanionOfEnvironmentId_key" ON "DeploymentEnvironment"("previewCompanionOfEnvironmentId");
CREATE UNIQUE INDEX "DeploymentEnvironment_runtimeTargetLinkId_key" ON "DeploymentEnvironment"("runtimeTargetLinkId");
CREATE INDEX "DeploymentEnvironment_projectSourceId_deletedAt_id_idx" ON "DeploymentEnvironment"("projectSourceId", "deletedAt", "id");
CREATE INDEX "DeploymentEnvironment_controllerMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("controllerMachineId", "deletedAt", "id");
CREATE INDEX "DeploymentEnvironment_buildMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("buildMachineId", "deletedAt", "id");
CREATE INDEX "DeploymentEnvironment_edgeMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("edgeMachineId", "deletedAt", "id");
CREATE INDEX "DeploymentEnvironment_telemetryMachineId_deletedAt_id_idx" ON "DeploymentEnvironment"("telemetryMachineId", "deletedAt", "id");
CREATE INDEX "DeploymentEnvironment_preview_scope_idx" ON "DeploymentEnvironment"("previewPullRequestId", "purpose", "deletedAt", "id");
CREATE INDEX "DeploymentEnvironment_contentArtifactId_idx" ON "DeploymentEnvironment"("contentArtifactId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
