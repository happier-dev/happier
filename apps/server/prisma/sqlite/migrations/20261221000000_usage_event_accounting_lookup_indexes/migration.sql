-- Full-key retention_boundary lookup index for UsageEvent accounting reads.
-- Plain migration-file transaction, following 20261213075000_session_message_tool_output_retention_index.
CREATE INDEX "UsageEvent_account_retention_boundary_idx" ON "UsageEvent" ("accountId", "scope", "observedAt");
