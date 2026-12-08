import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';

type LeavingFootDismissal = Readonly<{ leavingThrough?: number; policyStartsAt?: number }>;

export function useLeavingFootDismissal(serverId: string): LeavingFootDismissal | undefined {
    const key = resolveServerProfileScopeIdForIdentifier(serverId);
    return useLocalSetting('leavingFootDismissals', dismissals => dismissals[key]);
}

export function writeLeavingFootDismissal(serverId: string, patch: LeavingFootDismissal): void {
    const key = resolveServerProfileScopeIdForIdentifier(serverId);
    const { localSettings: { leavingFootDismissals }, applyLocalSettings } = storage.getState();
    applyLocalSettings({
        leavingFootDismissals: {
            ...leavingFootDismissals,
            [key]: { ...leavingFootDismissals[key], ...patch },
        },
    }, { source: 'ui' });
}
