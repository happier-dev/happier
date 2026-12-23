-- MySQL has no partial indexes. Full-key counterpart follows 20261213075000_session_message_tool_output_retention_index.
-- InnoDB utf8mb4 key_length: VARCHAR(191) (766B) + VARCHAR(191) (766B) + DATETIME(3) (8B) = 1,540B <= 3,072B.
CREATE INDEX `UsageEvent_account_retention_boundary_idx` ON `UsageEvent` (`accountId`, `scope`, `observedAt`);
