ALTER TABLE "AutomationRun" ADD COLUMN "starterOrigin" TEXT;
CREATE INDEX "workflow_starter_origin" ON "AutomationRun" ("accountId", "starterOrigin", "createdAt" DESC, "id" DESC);
