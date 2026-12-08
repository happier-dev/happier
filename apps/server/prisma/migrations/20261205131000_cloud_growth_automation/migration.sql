ALTER TABLE "Automation"
    ADD COLUMN "cloudSiteId" TEXT,
    ADD COLUMN "cloudJobKind" TEXT,
    ADD COLUMN "cloudScheduledPostId" TEXT,
    ADD COLUMN "cloudTeamId" TEXT,
    ADD COLUMN "cloudMediaHandoffs" JSONB;

ALTER TABLE "AutomationRun"
    ADD COLUMN "cloudSiteId" TEXT,
    ADD COLUMN "cloudJobKind" TEXT,
    ADD COLUMN "cloudScheduledPostId" TEXT,
    ADD COLUMN "cloudTeamId" TEXT,
    ADD COLUMN "cloudMediaHandoffs" JSONB,
    ADD COLUMN "claimedByWorkerId" TEXT;

CREATE INDEX "Automation_account_cloud_site_idx" ON "Automation"("accountId", "cloudSiteId", "deletedAt", "id");
CREATE INDEX "AutomationRun_cloud_due_idx" ON "AutomationRun"("cloudJobKind", "state", "dueAt");
CREATE INDEX "AutomationRun_cloud_lease_idx" ON "AutomationRun"("cloudJobKind", "state", "leaseExpiresAt");

ALTER TABLE "AutomationRun" DROP CONSTRAINT "AutomationRun_execution_input_arm_check";
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_execution_input_arm_check" CHECK (
    "state" NOT IN ('queued', 'claimed', 'running')
    OR "executionInputEnvelope" IS NOT NULL
    OR "workflowAcceptedSnapshotEnvelope" IS NOT NULL
    OR "cloudJobKind" IS NOT NULL
    OR ("state" IN ('queued', 'claimed') AND "startedAt" IS NULL
        AND "finishedAt" IS NULL AND "producedSessionId" IS NULL
        AND "summaryCiphertext" IS NULL AND "resultEnvelope" IS NULL
        AND "executionAttempt" = 0 AND "executionDispatchCommittedAt" IS NULL
        AND ("executionDispatchState" IS NULL OR "executionDispatchState" = 'notStarted')
        AND "executionNativeRunId" IS NULL AND "executionNativeCallId" IS NULL
        AND "executionNativeSidechainId" IS NULL)
);
