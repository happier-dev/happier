-- Index ended Live Activity targets for bounded intrinsic expiry sweeps and session-scoped delete cleanup.
CREATE INDEX "AccountLiveActivityTarget_endedAt_id_idx" ON "AccountLiveActivityTarget"("endedAt", "id");
CREATE INDEX "AccountLiveActivityTarget_accountId_sessionId_idx" ON "AccountLiveActivityTarget"("accountId", "sessionId");
