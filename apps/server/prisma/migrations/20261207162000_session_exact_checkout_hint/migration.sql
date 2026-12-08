ALTER TABLE "Session" ADD COLUMN "workspaceId" TEXT;
CREATE INDEX "Session_workspace_selection_idx" ON "Session"("accountId", "workspaceId", "currentStorageState");
