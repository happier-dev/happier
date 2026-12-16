ALTER TABLE "ReviewWorkflowRun" ADD COLUMN "composedWorkflowRunId" TEXT;
CREATE INDEX "ReviewWorkflowRun_composedWorkflowRunId_idx" ON "ReviewWorkflowRun"("composedWorkflowRunId");
