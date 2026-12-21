ALTER TABLE "PublicSessionShare" ADD COLUMN "viewerOriginArtifactId" TEXT;
ALTER TABLE "PublicSessionShare" ADD COLUMN "workflowSourceArtifactId" TEXT;
CREATE INDEX "PublicSessionShare_workflowSourceArtifactId_idx" ON "PublicSessionShare"("workflowSourceArtifactId");
