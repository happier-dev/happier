import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';
import { storage } from '@/sync/domains/state/storageStore';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';

type LeavingFootDismissal = Readonly<{ leavingThrough?: number; policyStartsAt?: number }>;

function parseLeavingFootDismissal(value: unknown): LeavingFootDismissal {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const record = value as Record<string, unknown>;
    return {
        ...(typeof record.leavingThrough === 'number' ? { leavingThrough: record.leavingThrough } : {}),
        ...(typeof record.policyStartsAt === 'number' ? { policyStartsAt: record.policyStartsAt } : {}),
    };
}

const leavingFootDismissalState = createPersistentUiState<LeavingFootDismissal>(
    'leaving-foot-dismissals-v1',
    parseLeavingFootDismissal,
);

export function useLeavingFootDismissal(serverId: string): LeavingFootDismissal | undefined {
    const key = resolveServerProfileScopeIdForIdentifier(serverId);
    const persisted = usePersistentUiStateValue(leavingFootDismissalState, key);
    const legacy = useLocalSetting('leavingFootDismissals', dismissals => dismissals[key]);
    return persisted ?? legacy;
}

export function writeLeavingFootDismissal(serverId: string, patch: LeavingFootDismissal): void {
    const key = resolveServerProfileScopeIdForIdentifier(serverId);
    const existing = leavingFootDismissalState.read(key) ?? storage.getState().localSettings.leavingFootDismissals[key];
    leavingFootDismissalState.set(key, { ...existing, ...patch });
}
