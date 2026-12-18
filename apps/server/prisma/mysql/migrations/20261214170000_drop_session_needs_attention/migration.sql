-- Retire the generated 0.2 attention column (owner ruling 2026-11-04, audit-1103 item 7: no rollback
-- to 0.2). Dropping a VIRTUAL column is an in-place, metadata-only change in InnoDB.
ALTER TABLE `Session` DROP COLUMN `needsAttention`;
