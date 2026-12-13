-- MySQL has no partial indexes. Full-key counterpart follows 20261206220000_stage1_worker_partial_indexes.
-- InnoDB utf8mb4 key_length: INT NULL (5B) + DATETIME(3) (7B) + VARCHAR(191) (766B) = 778B <= 3,072B.
CREATE INDEX `SessionMessage_tool_output_retention_idx` ON `SessionMessage`(`toolOutputExpiredAfterDays`, `createdAt`, `id`);
