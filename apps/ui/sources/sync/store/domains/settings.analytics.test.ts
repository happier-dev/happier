import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NOTIFICATIONS_SETTINGS } from '@/components/settings/notifications/notificationsSettings';
import { clearPersistence } from '@/sync/domains/state/persistence';
import { LOCAL_SETTINGS_STORAGE_KEY } from '@/sync/domains/state/persistenceStorageKeys';
import { buildLocalSettingsSnapshot } from '@/track/settingsAnalytics/buildLocalSettingsSnapshot';
import { loadLocalSettings } from '@/sync/domains/state/settingsPersistence';
import { createSettingsDomain } from './settings';

const store = vi.hoisted(() => new Map<string, string>());
const mocks = vi.hoisted(() => ({ tracking: { capture: vi.fn(), flush: vi.fn(async () => {}) } }));

// MMKV and analytics are external boundaries; the settings domain and persistence owner are real.
vi.mock('react-native-mmkv', () => ({
    MMKV: class {
        getString(key: string) { return store.get(key); }
        set(key: string, value: string) { store.set(key, value); }
        delete(key: string) { store.delete(key); }
        getAllKeys() { return [...store.keys()]; }
        clearAll() { store.clear(); }
    },
}));
vi.mock('@/track', () => ({ tracking: mocks.tracking, getTrackingAnonymousUserId: () => 'settings-analytics-test' }));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
        translateLoose: (key: string) => key,
        getPreferredLanguage: () => 'en',
    });
});

type SettingsDomainApi = ReturnType<typeof createSettingsDomain>;
type TestState = SettingsDomainApi & Readonly<{
    sessions: {};
    machines: {};
    machineDisplayById: {};
    sessionListRowsByServerId: {};
    sessionListIndexByServerId: {};
    concurrentSessionListCacheByServerId: {};
    machineListByServerId: {};
}>;

function createTestStore(): { getState: () => TestState } {
    let state = {
        sessions: {}, machines: {}, machineDisplayById: {}, sessionListRowsByServerId: {},
        sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {}, machineListByServerId: {},
    } as TestState;
    const set = (updater: ((current: TestState) => Partial<TestState> | TestState) | Partial<TestState>) => {
        const next = typeof updater === 'function' ? updater(state) : updater;
        state = { ...state, ...next };
    };
    state = { ...state, ...createSettingsDomain<TestState>({ set, get: () => state }) };
    return { getState: () => state };
}

describe('createSettingsDomain local settings analytics', () => {
    beforeEach(() => {
        clearPersistence();
        store.clear();
        mocks.tracking.capture.mockReset();
    });

    it('captures tracked local setting changes from the centralized local settings write path', async () => {
        const api = createTestStore();

        api.getState().applyLocalSettings({
            themePreference: 'dark',
            uiFontScale: 1.35,
            petsCompanionSizeScale: 1.5,
        }, { source: 'ui' });

        expect(loadLocalSettings()).toMatchObject({ themePreference: 'dark', uiFontScale: 1.35, petsCompanionSizeScale: 1.5 });
        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'themePreference',
                scope: 'local_setting',
                identity_scope: 'device_user',
                source: 'ui',
                prev_value: 'adaptive',
                next_value: 'dark',
            }),
        );
        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'petsCompanionSizeScale',
                scope: 'local_setting',
                identity_scope: 'device_user',
                source: 'ui',
                prev_value: 'default',
                next_value: 'xlarge',
            }),
        );
        expect(mocks.tracking.capture).toHaveBeenCalledTimes(2);
    });

    it('reports the choices written by the three device notification controls after importing old settings', async () => {
        store.set(LOCAL_SETTINGS_STORAGE_KEY, JSON.stringify({
            localNotificationsEnabled: true,
            localNotificationsForegroundBehavior: 'silent',
            activityBadgesEnabled: true,
        }));
        const api = createTestStore();
        const { foregroundBehavior, localEnabled, badgesEnabled } = NOTIFICATIONS_SETTINGS.settings;
        const changes = [
            { control: foregroundBehavior, previous: 'silent', next: 'off', key: 'foregroundBehavior' },
            { control: localEnabled, previous: true, next: false, key: 'localNotificationsEnabled' },
            { control: badgesEnabled, previous: true, next: false, key: 'badgeEnabled' },
        ] as const;

        for (const { control, previous, next } of changes) {
            const binding = control.storage;
            if (binding?.scope !== 'local' || !('kind' in binding) || binding.kind !== 'localOwner') {
                throw new Error('Expected the notification preference to have a device-local owner');
            }
            expect(binding.read(api.getState().localSettings)).toBe(previous);
            await binding.commit(api.getState().localSettings, next, (delta) => {
                api.getState().applyLocalSettings(delta, { source: 'ui' });
            });
            expect(binding.read(api.getState().localSettings)).toBe(next);
        }

        expect.soft(mocks.tracking.capture.mock.calls).toEqual(changes.map(({ key, previous, next }) => [
            'setting_changed',
            expect.objectContaining({
                setting_key: `attentionDeviceOverridesV1__${key}`,
                scope: 'local_setting',
                identity_scope: 'device_user',
                source: 'ui',
                prev_value: previous,
                next_value: next,
            }),
        ]));
        const { properties } = buildLocalSettingsSnapshot(loadLocalSettings());
        expect.soft(properties).toMatchObject({
            local_setting__attentionDeviceOverridesV1__foregroundBehavior: 'off',
            local_setting__attentionDeviceOverridesV1__localNotificationsEnabled: false,
            local_setting__attentionDeviceOverridesV1__badgeEnabled: false,
        });
        expect(properties).not.toHaveProperty('local_setting__localNotificationsEnabled');
        expect(properties).not.toHaveProperty('local_setting__localNotificationsForegroundBehavior');
        expect(properties).not.toHaveProperty('local_setting__activityBadgesEnabled');
    });

    it('skips local setting persistence and analytics when the normalized value is unchanged', async () => {
        const api = createTestStore();
        const previousLocalSettings = api.getState().localSettings;
        const persistedBefore = new Map(store);

        api.getState().applyLocalSettings({
        }, { source: 'ui' });

        expect(api.getState().localSettings).toBe(previousLocalSettings);
        expect(store).toEqual(persistedBefore);
        expect(mocks.tracking.capture).not.toHaveBeenCalled();
    });

    it('skips account setting persistence when a direct local delta is unchanged', async () => {
        const api = createTestStore();
        const previousSettings = api.getState().settings;
        const persistedBefore = new Map(store);

        api.getState().applySettingsLocal({
            experiments: api.getState().settings.experiments,
        });

        expect(api.getState().settings).toBe(previousSettings);
        expect(store).toEqual(persistedBefore);
    });

    it('normalizes legacy iOS activity-surface keys onto canonical local settings before analytics emission', async () => {
        const api = createTestStore();

        api.getState().applyLocalSettings({
            iosLiveActivitiesEnabled: false,
            iosWidgetsEnabled: false,
            homeScreenWidgetsMode: 'running',
        }, { source: 'ui' });

        expect(api.getState().localSettings.liveActivitiesEnabled).toBe(false);
        expect(api.getState().localSettings.iosLiveActivitiesEnabled).toBe(false);
        expect(api.getState().localSettings.widgetsEnabled).toBe(false);
        expect(api.getState().localSettings.iosWidgetsEnabled).toBe(false);
        expect(api.getState().localSettings.widgetsPresetMode).toBe('running');
        expect(api.getState().localSettings.homeScreenWidgetsMode).toBe('running');
        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'liveActivitiesEnabled',
                scope: 'local_setting',
                identity_scope: 'device_user',
                source: 'ui',
                prev_value: true,
                next_value: false,
            }),
        );
        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'widgetsEnabled',
                scope: 'local_setting',
                identity_scope: 'device_user',
                source: 'ui',
                prev_value: true,
                next_value: false,
            }),
        );
        expect(mocks.tracking.capture).toHaveBeenCalledWith(
            'setting_changed',
            expect.objectContaining({
                setting_key: 'widgetsPresetMode',
                scope: 'local_setting',
                identity_scope: 'device_user',
                source: 'ui',
                prev_value: 'summary',
                next_value: 'running',
            }),
        );
        expect(mocks.tracking.capture).toHaveBeenCalledTimes(3);
    });
});
