import { areSameAgentRoutingIdentity, normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { LocalHistoryManagementCapabilityV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import type { MachineStoragePolicyV1 } from '@happier-dev/protocol/storage/storageV1';
import type { AgentSessionInventoryItem, LocalHistorySource } from './inventory';

export function readAgentCleanupDays(periods: MachineStoragePolicyV1['agentSessionCleanup'], agentId: string): number | null {
    return periods[normalizeBundledAgentRoutingId(agentId)]?.olderThanDays ?? null;
}

export function agentSessionBulkRemove(agentId: string, storage: LocalHistorySource['storage']): LocalHistoryManagementCapabilityV1 {
    if (areSameAgentRoutingIdentity(agentId, 'codex')) return { allowed: false, reason: 'codex_retained_by_rule' };
    if (storage === 'database') return { allowed: false, reason: 'database_store' };
    return { allowed: true };
}

/** Retention holds that can be decided from the inventory, before checking paths or live use. */
export function readAgentSessionRetentionHold(kept: boolean, annotation: AgentSessionInventoryItem['annotation']) {
    if (kept) return 'always_kept';
    // Keep linkage private in Storage, including for a delegate with Machine Manage.
    return annotation === 'clear' ? null : 'facts_unavailable';
}

export function agentSessionCleanup(source: LocalHistorySource): LocalHistoryManagementCapabilityV1 {
    const bulkRemove = agentSessionBulkRemove(source.key.agentId, source.storage);
    if (!bulkRemove.allowed) return bulkRemove;
    if (source.retention) return { allowed: false, reason: 'agent_retention' };
    return bulkRemove;
}
