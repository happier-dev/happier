-- Retire the fixed subagent custody retirement cap and its slot ring (owner ruling 2026-11-04,
-- audit-1103 item 7). The index goes first: SQLite refuses to drop an indexed column.
DROP INDEX "SubagentCustodyRetiredSource_capacity_slot_key";
ALTER TABLE "SessionSubagentCustodyRetiredSource" DROP COLUMN "capacitySlot";
