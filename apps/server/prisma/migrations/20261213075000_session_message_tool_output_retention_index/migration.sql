-- Partial index for hourly SessionMessage tool-output retention sweep.
-- Plain migration-file transaction, following 20261206220000_stage1_worker_partial_indexes.
CREATE INDEX "SessionMessage_tool_output_retention_idx"
  ON "SessionMessage" ("createdAt", "id")
  WHERE "toolOutputBytes" IS NOT NULL AND "toolOutputExpiredAfterDays" IS NULL;
