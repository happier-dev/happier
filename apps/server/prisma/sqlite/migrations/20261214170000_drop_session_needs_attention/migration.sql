-- Retire the generated 0.2 attention column (owner ruling 2026-11-04, audit-1103 item 7: no rollback
-- to 0.2). It is VIRTUAL and no longer indexed, so SQLite drops it in place.
ALTER TABLE "Session" DROP COLUMN "needsAttention";
