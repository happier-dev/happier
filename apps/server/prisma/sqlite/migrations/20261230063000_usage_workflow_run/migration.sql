ALTER TABLE "UsageEvent" ADD COLUMN "workflowRunId" TEXT;
CREATE INDEX "UsageEvent_account_workflow_run_observed_idx"
    ON "UsageEvent" ("accountId", "workflowRunId", "observedAt")
    WHERE "workflowRunId" IS NOT NULL;
