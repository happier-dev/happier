ALTER TABLE "AutomationRun" ADD COLUMN "starterOrigin" VARCHAR(64);
CREATE INDEX "workflow_starter_origin" ON "AutomationRun" ("accountId", "starterOrigin", "createdAt" DESC, "id" DESC);
