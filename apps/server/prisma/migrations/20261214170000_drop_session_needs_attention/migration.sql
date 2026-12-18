-- Retire the generated 0.2 attention column (owner ruling 2026-11-04, audit-1103 item 7: no rollback
-- to 0.2). 0.3 reads attention from AccountSessionReadState; its index went in
-- 20261210190000_drop_redundant_session_activity_indexes. Nothing is copied: the column was derived.
ALTER TABLE "Session" DROP COLUMN "needsAttention";
