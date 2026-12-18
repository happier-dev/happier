-- Retire the fixed subagent custody retirement cap and its slot ring (owner ruling 2026-11-04,
-- audit-1103 item 7). Tombstones stay keyed by their source; nothing reads the slot.
ALTER TABLE `SessionSubagentCustodyRetiredSource`
    DROP INDEX `SubagentCustodyRetiredSource_capacity_slot_key`,
    DROP COLUMN `capacitySlot`;
