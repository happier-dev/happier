ALTER TABLE "AutomationRun" ADD COLUMN "repositoryWorkflowLookupKey" VARCHAR(64);
CREATE INDEX "workflow_repo_lookup" ON "AutomationRun" ("accountId", "repositoryWorkflowLookupKey", "workflowCustodyState", "createdAt" DESC, "id" DESC);
