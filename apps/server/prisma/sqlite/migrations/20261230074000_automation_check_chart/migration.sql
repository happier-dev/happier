ALTER TABLE "AutomationTrigger" ADD COLUMN "chartArtifactId" TEXT;
ALTER TABLE "AutomationTrigger" ADD COLUMN "chartHeaderVersion" INTEGER;
ALTER TABLE "AutomationTrigger" ADD COLUMN "chartBodyVersion" INTEGER;
CREATE INDEX "AutomationTrigger_chartArtifactId_deletedAt_idx" ON "AutomationTrigger"("chartArtifactId", "deletedAt");
