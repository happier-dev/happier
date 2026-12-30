import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
});

async function seedSettingsDomainPersistence(): Promise<void> {
    vi.doMock('@/track', () => ({
        tracking: {
            capture: vi.fn(),
            optIn: vi.fn(),
            optOut: vi.fn(),
        },
    }));
    const { clearPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { saveSettings } = await import('@/sync/domains/state/settingsPersistence');
    clearPersistenceStorage();
    saveSettings({ ...settingsDefaults, sessionListLayoutV1: 'recent_activity' }, 1);
}

describe('settings domain: sessionListIndexByServerId', () => {
    it('updates sessionListIndexByServerId for the active server when session-list settings change', async () => {
        vi.doMock('@/sync/domains/state/storageStore', () => ({
            storage: {
                getState: vi.fn(() => ({})),
                setState: vi.fn(),
            },
        }));
        vi.doMock('../../domains/server/serverRuntime', () => ({
            getActiveServerSnapshot: () => ({ serverId: 'server-active', serverUrl: 'https://example.com', generation: 1 }),
        }));

        await seedSettingsDomainPersistence();
        const { createSettingsDomain } = await import('./settings');

        type TestState = {
            settings: any;
            settingsVersion: number | null;
            localSettings: any;
            purchases: any;
            sessions: Record<string, any>;
            sessionListRowsByServerId: Record<string, any>;
            ordinarySessionListMembershipByServerId: Record<string, readonly string[]>;
            archivedSessionListMembershipByServerId: Record<string, readonly string[]>;
            sessionListIndexByServerId: Record<string, any>;
            concurrentSessionListCacheByServerId: Record<string, any>;
            machines: Record<string, any>;
            machineDisplayById: Record<string, any>;
        };

        let state: any = {
            settings: {
                preferredLanguage: 'en',
                sessionListLayoutV1: 'recent_activity',
            },
            settingsVersion: 1,
            localSettings: {},
            purchases: {},
            sessions: {},
            sessionListRowsByServerId: {
                'server-active': { s1: {
                    id: 's1',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    archivedAt: null,
                    metadataVersion: 1,
                    agentStateVersion: 0,
                    metadata: null,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 'online',
                } },
            },
            ordinarySessionListMembershipByServerId: { 'server-active': ['s1'] },
            archivedSessionListMembershipByServerId: {},
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
            machines: {},
            machineDisplayById: {},
        } satisfies Partial<TestState>;

        const set = (updater: any) => {
            const next = typeof updater === 'function' ? updater(state) : updater;
            state = { ...state, ...next };
        };
        const get = () => state;

        const domain = createSettingsDomain<any>({ set, get });
        state = { ...state, ...domain };

        state.applySettingsLocal({ groupInactiveSessionsByProject: true });
        // The predecessor Boolean is parsed and migrated by the Protocol but no
        // longer drives the runtime layout: a legacy-only settings change must not
        // rebuild the session-list index.
        expect(state.sessionListIndexByServerId['server-active']).toBeUndefined();

        state.applySettingsLocal({ sessionListLayoutV1: 'projects' });

        expect(Array.isArray(state.sessionListIndexByServerId['server-active'])).toBe(true);
        expect(state.sessionListIndexByServerId['server-active']?.length ?? 0).toBeGreaterThan(0);
    });

    it('updates sessionListIndexByServerId for the active server when scope activation changes session-list settings', async () => {
        vi.doMock('@/sync/domains/state/storageStore', () => ({
            storage: {
                getState: vi.fn(() => ({})),
                setState: vi.fn(),
            },
        }));
        vi.doMock('../../domains/server/serverRuntime', () => ({
            getActiveServerSnapshot: () => ({ serverId: 'server-active', serverUrl: 'https://example.com', generation: 1 }),
        }));

        await seedSettingsDomainPersistence();
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const { saveAccountSettings, loadActiveAccountSettingsScope } = await import('@/sync/domains/state/accountSettingsPersistence');
        const scope = { serverId: 'server-active', accountId: 'account-b' };
        saveAccountSettings(scope, { ...settingsDefaults, sessionListLayoutV1: 'projects' }, 2);
        const { createSettingsDomain } = await import('./settings');

        let state: any = {
            settings: {
                preferredLanguage: 'en',
                sessionListLayoutV1: 'recent_activity',
            },
            settingsVersion: 1,
            settingsScope: null,
            localSettings: {},
            purchases: {},
            sessions: {},
            sessionListRowsByServerId: {
                'server-active': { s1: {
                    id: 's1',
                    seq: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    archivedAt: null,
                    metadataVersion: 1,
                    agentStateVersion: 0,
                    metadata: null,
                    thinking: false,
                    thinkingAt: 0,
                    presence: 'online',
                } },
            },
            ordinarySessionListMembershipByServerId: { 'server-active': ['s1'] },
            archivedSessionListMembershipByServerId: {},
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
            machines: {},
            machineDisplayById: {},
        };

        const set = (updater: any) => {
            const next = typeof updater === 'function' ? updater(state) : updater;
            state = { ...state, ...next };
        };
        const get = () => state;

        const domain = createSettingsDomain<any>({ set, get });
        state = { ...state, ...domain };

        await state.activateSettingsScope(scope);

        expect(loadActiveAccountSettingsScope()).toEqual(scope);
        expect(Array.isArray(state.sessionListIndexByServerId['server-active'])).toBe(true);
        expect(state.sessionListIndexByServerId['server-active']?.length ?? 0).toBeGreaterThan(0);
    });
});
