ALTER TABLE "WorkflowRunInvocation" ADD COLUMN "waitEndsAt" DATETIME;
ALTER TABLE "WorkflowRunInvocation" ADD COLUMN "waitDateOnly" BOOLEAN;

CREATE INDEX "WorkflowRunInvocation_lifecycle_waitEndsAt_idx" ON "WorkflowRunInvocation"("lifecycle", "waitEndsAt");
