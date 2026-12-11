-- CreateTable
CREATE TABLE "AutomationTriggerDisposition" (
    "id" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "triggerId" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "disposition" TEXT,
    "reasonCode" TEXT,
    "filterRuleIndex" INTEGER,
    "runId" TEXT,

    CONSTRAINT "AutomationTriggerDisposition_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_trigger_window_idx" ON "AutomationTriggerDisposition"("triggerId", "observedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_automation_window_idx" ON "AutomationTriggerDisposition"("automationId", "observedAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_run_idx" ON "AutomationTriggerDisposition"("runId");

-- AddForeignKey
ALTER TABLE "AutomationTriggerDisposition" ADD CONSTRAINT "AutomationTriggerDisposition_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationTriggerDisposition" ADD CONSTRAINT "AutomationTriggerDisposition_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
