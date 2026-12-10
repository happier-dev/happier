-- EXPLAIN-proven redundant indexes on "Session" (W80-SESSION-INDEX-EXPLAIN-AUDIT):
-- 1. Session_accountId_meaningfulActivityAt_id_idx is superseded by
--    Session_listing_hosted_activity_idx ("accountId", "currentStorageState", "meaningfulActivityAt" DESC, "id" DESC);
--    every production listing branch filters on currentStorageState.
-- 2. Session_accountId_needsAttention_meaningfulActivityAt_id_idx has zero readers in 0.3
--    (needsAttention is a retired generated compatibility column; keeping the column for rollback
--    while dropping the unused B-tree index removes HOT-blocking on seq updates and 416 kB/5k-rows bloat).
DROP INDEX IF EXISTS "Session_accountId_meaningfulActivityAt_id_idx";
DROP INDEX IF EXISTS "Session_accountId_needsAttention_meaningfulActivityAt_id_idx";
