-- CreateTable
CREATE TABLE "AutomationTriggerDisposition" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "automationId" TEXT NOT NULL,
    "triggerId" TEXT NOT NULL,
    "observedAt" DATETIME NOT NULL,
    "disposition" TEXT,
    "reasonCode" TEXT,
    "filterRuleIndex" INTEGER,
    "runId" TEXT,
    CONSTRAINT "AutomationTriggerDisposition_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AutomationTriggerDisposition_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_trigger_window_idx" ON "AutomationTriggerDisposition"("triggerId", "observedAt", "id");

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_automation_window_idx" ON "AutomationTriggerDisposition"("automationId", "observedAt", "id");

-- CreateIndex
CREATE INDEX "AutomationTriggerDisposition_run_idx" ON "AutomationTriggerDisposition"("runId");
