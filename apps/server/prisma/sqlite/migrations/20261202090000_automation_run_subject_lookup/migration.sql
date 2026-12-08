ALTER TABLE "AutomationRun" ADD COLUMN "subjectKind" TEXT;
ALTER TABLE "AutomationRun" ADD COLUMN "subjectKey" TEXT;

CREATE INDEX "AutomationRun_account_subject_created_id_idx"
    ON "AutomationRun"("accountId", "subjectKind", "subjectKey", "createdAt" DESC, "id" DESC);
