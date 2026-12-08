CREATE INDEX "SessionTurn_sessionId_startedAt_terminalAt_idx"
    ON "SessionTurn"("sessionId", "startedAt", "terminalAt");

CREATE INDEX "UsageEvent_observedAt_idx"
    ON "UsageEvent"("observedAt");
