import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';

type LeavingFootDismissal = Readonly<{ leavingThrough?: number; batchId?: string; policyStartsAt?: number; homeCopies?: true }>;

function parseLeavingFootDismissal(value: unknown): LeavingFootDismissal {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const record = value as Record<string, unknown>;
    return {
        ...(typeof record.leavingThrough === 'number' ? { leavingThrough: record.leavingThrough } : {}),
        ...(typeof record.batchId === 'string' ? { batchId: record.batchId } : {}),
        ...(typeof record.policyStartsAt === 'number' ? { policyStartsAt: record.policyStartsAt } : {}),
        ...(record.homeCopies === true ? { homeCopies: true as const } : {}),
    };
}

const leavingFootDismissalState = createPersistentUiState<LeavingFootDismissal>(
    'leaving-foot-dismissals-v1',
    parseLeavingFootDismissal,
);

export function useLeavingFootDismissal(serverId: string): LeavingFootDismissal | undefined {
    const key = resolveServerProfileScopeIdForIdentifier(serverId);
    return usePersistentUiStateValue(leavingFootDismissalState, key);
}

export function writeLeavingFootDismissal(serverId: string, patch: LeavingFootDismissal): void {
    const key = resolveServerProfileScopeIdForIdentifier(serverId);
    const existing = leavingFootDismissalState.read(key);
    leavingFootDismissalState.set(key, { ...existing, ...patch });
}
