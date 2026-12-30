CREATE TABLE "WorkflowRunFile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "encryptionMode" TEXT NOT NULL,
    "storedSizeBytes" BIGINT NOT NULL,
    CONSTRAINT "WorkflowRunFile_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "WorkflowRunFile_storageKey_key" ON "WorkflowRunFile"("storageKey");
CREATE INDEX "WorkflowRunFile_runId_idx" ON "WorkflowRunFile"("runId");

ALTER TABLE "WorkflowRunInvocation" ADD COLUMN "filmEnvelope" TEXT;
