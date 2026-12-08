import { describe, expect, it, vi } from 'vitest';

const constructedConfigs = vi.hoisted(() => [] as Array<Readonly<{ id?: string; path?: string }> | undefined>);

vi.mock('react-native-mmkv', () => {
    const backing = new Map<string, Map<string, unknown>>();
    class CountingMMKV {
        private readonly values: Map<string, unknown>;

        constructor(configuration?: Readonly<{ id: string; path?: string }>) {
            constructedConfigs.push(configuration);
            const key = JSON.stringify([configuration?.path ?? null, configuration?.id ?? 'mmkv.default']);
            let values = backing.get(key);
            if (!values) {
                values = new Map();
                backing.set(key, values);
            }
            this.values = values;
        }

        getString(key: string): string | undefined {
            const value = this.values.get(key);
            return typeof value === 'string' ? value : undefined;
        }

        getNumber(key: string): number | undefined {
            const value = this.values.get(key);
            return typeof value === 'number' ? value : undefined;
        }

        getBoolean(key: string): boolean | undefined {
            const value = this.values.get(key);
            return typeof value === 'boolean' ? value : undefined;
        }

        set(key: string, value: unknown): void {
            this.values.set(key, value);
        }

        contains(key: string): boolean {
            return this.values.has(key);
        }

        delete(key: string): void {
            this.values.delete(key);
        }

        getAllKeys(): string[] {
            return [...this.values.keys()];
        }

        clearAll(): void {
            this.values.clear();
        }
    }

    return {
        MMKV: CountingMMKV,
        resetMmkvStoresForTests: () => {
            for (const values of backing.values()) values.clear();
        },
    };
});

// Pre-evaluate shared transitive runtime dependencies (serverProfiles + persistence) before measuring
// the 14 lazy-MMKV storage modules so the assertion isolates strictly those 14 modules.
import '@/sync/domains/scope/activeServerAccountScope';
import '@/sync/domains/state/storageStore';

describe('lazy MMKV initialization on cold boot', () => {
    it('executes 0 new MMKV() calls at module evaluation time across all 14 lazy storage modules and initializes on first access', async () => {
        const beforeModuleEval = constructedConfigs.length;

        const changelogStorage = await import('@/changelog/storage');
        const releaseNotesStorage = await import('@/changelog/releaseNotes/storage');
        const showcaseStorage = await import('@/onboarding/showcase/storage');
        const notificationPermissionRecovery = await import('@/activity/notifications/runtime/notificationPermissionRecovery');
        const machineDoctorSnapshotCache = await import('@/components/machines/doctorSnapshot/machineDoctorSnapshotCache');
        const workflowPinnedOutputs = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const pendingAdministrationOAuth = await import('@/sync/domains/pending/pendingAdministrationOAuth');
        const pendingNotificationNav = await import('@/sync/domains/pending/pendingNotificationNav');
        const pendingTerminalConnect = await import('@/sync/domains/pending/pendingTerminalConnect');
        const pendingSetupIntent = await import('@/sync/domains/pending/pendingSetupIntent');
        const pendingNotificationAction = await import('@/sync/domains/pending/pendingNotificationAction');
        const dynamicSessionModeProbeCache = await import('@/sync/domains/sessionModes/dynamicSessionModeProbeCache');
        const dynamicModelProbeCache = await import('@/sync/domains/models/dynamicModelProbeCache');
        const dynamicConfigOptionsProbeCache = await import('@/sync/domains/sessionControl/dynamicConfigOptionsProbeCache');

        // Importing all 14 modules must perform ZERO synchronous MMKV bridge instantiations.
        expect(constructedConfigs.slice(beforeModuleEval)).toEqual([]);
        const baseline = constructedConfigs.length;

        // Verify lazy singleton creation + round-trip on first access, and singleton reuse on second access.
        changelogStorage.setLastViewedReleaseId('0.3.0-test');
        expect(constructedConfigs.length - baseline).toBe(1);
        expect(changelogStorage.getLastViewedReleaseId()).toBe('0.3.0-test');
        expect(constructedConfigs.length - baseline).toBe(1);

        releaseNotesStorage.setLastSeenReleaseId('0.3.1-test');
        expect(constructedConfigs.length - baseline).toBe(2);
        expect(releaseNotesStorage.getLastSeenReleaseId()).toBe('0.3.1-test');
        expect(constructedConfigs.length - baseline).toBe(2);

        showcaseStorage.setShowcaseSeenVersion('v1');
        expect(constructedConfigs.length - baseline).toBe(3);
        expect(showcaseStorage.getShowcaseSeenVersion()).toBe('v1');
        expect(constructedConfigs.length - baseline).toBe(3);

        notificationPermissionRecovery.markNotificationPermissionRecoveryNeeded(null);
        expect(constructedConfigs.length - baseline).toBe(4);
        expect(notificationPermissionRecovery.consumeNotificationPermissionRecoveryNotice()).toEqual({ target: null });
        expect(constructedConfigs.length - baseline).toBe(4);

        expect(machineDoctorSnapshotCache.readCachedMachineDoctorSnapshot({ serverId: 's1', machineId: 'm1' })).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(5);
        expect(machineDoctorSnapshotCache.readCachedMachineDoctorSnapshot({ serverId: 's1', machineId: 'm1' })).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(5);

        const scope = { serverId: 's1', accountId: 'a1' } as const;
        expect(workflowPinnedOutputs.readWorkflowPinnedOutputs(scope, 'wf-1')).toEqual([]);
        expect(constructedConfigs.length - baseline).toBe(6);
        expect(workflowPinnedOutputs.readWorkflowPinnedOutputs(scope, 'wf-1')).toEqual([]);
        expect(constructedConfigs.length - baseline).toBe(6);

        expect(pendingAdministrationOAuth.peekPendingAdministrationOAuth()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(7);
        expect(pendingAdministrationOAuth.peekPendingAdministrationOAuth()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(7);

        expect(pendingNotificationNav.getPendingNotificationNav()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(8);
        expect(pendingNotificationNav.getPendingNotificationNav()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(8);

        expect(pendingTerminalConnect.getPendingTerminalConnect()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(9);
        expect(pendingTerminalConnect.getPendingTerminalConnect()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(9);

        expect(pendingSetupIntent.getPendingSetupIntent()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(10);
        expect(pendingSetupIntent.getPendingSetupIntent()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(10);

        expect(pendingNotificationAction.getPendingNotificationAction()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(11);
        expect(pendingNotificationAction.getPendingNotificationAction()).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(11);

        // Probed resource caches lazily open their MMKV store on first read/write.
        expect(dynamicSessionModeProbeCache.readDynamicSessionModeProbeCache('m1:claude:s1')).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(12);
        expect(dynamicSessionModeProbeCache.readDynamicSessionModeProbeCache('m1:claude:s1')).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(12);

        expect(dynamicModelProbeCache.readDynamicModelProbeCache('m1:claude:s1')).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(13);
        expect(dynamicModelProbeCache.readDynamicModelProbeCache('m1:claude:s1')).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(13);

        expect(dynamicConfigOptionsProbeCache.readDynamicConfigOptionsProbeCache('m1:claude:s1')).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(14);
        expect(dynamicConfigOptionsProbeCache.readDynamicConfigOptionsProbeCache('m1:claude:s1')).toBeNull();
        expect(constructedConfigs.length - baseline).toBe(14);
    });
});
