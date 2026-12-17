import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { storage } from '@/sync/domains/state/storage';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { resolveAccountThemeProfileView } from '@/sync/domains/settings/themeProfiles';
import { sync } from '@/sync/sync';
import { applyThemeProfilesFromUi } from './settingsWriters';
import { getPersistenceStorage } from '@/sync/domains/state/persistence';
import type { ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';

// Load the real Sync owner through Vitest so Expo dependencies use its platform adapters.
vi.mock('@/sync/runtime/getSyncSingleton', () => ({ getSyncSingleton: () => sync }));

const profile = (id: string): ThemeProfileV1 => ({
    schemaVersion: 1, id, name: id, createdAt: '2026-10-01', updatedAt: '2026-10-01',
    base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} },
});

describe('theme profile UI edit basis', () => {
    const initial = storage.getState();
    afterEach(() => { getPersistenceStorage().clearAll(); storage.setState(initial, true); });

    it('preserves profiles arriving while a captured delete confirmation is open', async () => {
        const legacy = { profiles: [profile('delete-me')], activeProfileIds: { light: null, dark: null } };
        storage.setState({ settingsScope: null, settings: { ...settingsDefaults },
            localSettings: { ...localSettingsDefaults, themeProfiles: legacy } });
        const before = resolveAccountThemeProfileView({ profiles: [], legacy, selection: null, legacyScope: null, scope: null });
        storage.getState().applyLocalSettings({ themeProfiles: { ...legacy, profiles: [...legacy.profiles, profile('arrived')] } });

        await applyThemeProfilesFromUi({ ...before.state, profiles: [] }, before);

        expect(storage.getState().localSettings.themeProfiles.profiles.map(entry => entry.id)).toEqual(['arrived']);
    });

    it('refuses a captured selection after the active account changes', async () => {
        const scope = { serverId: 'server', accountId: 'first' };
        const before = resolveAccountThemeProfileView({ profiles: [], legacy: localSettingsDefaults.themeProfiles,
            selection: null, legacyScope: null, scope });
        storage.setState({ settingsScope: { ...scope, accountId: 'second' }, settings: { ...settingsDefaults },
            localSettings: { ...localSettingsDefaults } });

        await expect(applyThemeProfilesFromUi({ ...before.state, activeProfileIds: { light: 'premiumLight', dark: null } }, before))
            .rejects.toThrow();
        expect(storage.getState().localSettings.themeProfileSelection).toBeNull();
    });

    it('keeps both Account duplicates when they wait on the first legacy library claim', async () => {
        const scope = { serverId: 'server', accountId: 'account' };
        const legacy = { ...localSettingsDefaults.themeProfiles, profiles: [profile('legacy')] };
        storage.setState({ settingsScope: scope, settings: { ...settingsDefaults }, localSettings: { ...localSettingsDefaults } });
        await storage.getState().applyLocalSettings({ themeProfiles: legacy });
        const before = resolveAccountThemeProfileView({ profiles: [], legacy, selection: null, legacyScope: null, scope });
        const release = createDeferred<void>();
        const platform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        vi.stubGlobal('window', {});
        vi.stubGlobal('document', {});
        let lastWrite = release.promise;
        vi.stubGlobal('navigator', { locks: { request: (_name: string, write: () => void) => {
            lastWrite = lastWrite.then(write);
            return lastWrite;
        } } });
        try {
            const duplicate = (id: string) => applyThemeProfilesFromUi({
                ...before.state, profiles: [...before.state.profiles, profile(id)],
            }, before);
            const first = duplicate('first');
            const second = duplicate('second');
            release.resolve();

            const [, current] = await Promise.all([first, second]);
            expect(current.state.profiles.map(entry => entry.id)).toEqual(expect.arrayContaining(['first', 'second']));
            expect(storage.getState().settings.themeProfiles.map(entry => entry.id)).toEqual(expect.arrayContaining(['first', 'second']));
        } finally {
            release.resolve();
            Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
            vi.unstubAllGlobals();
        }
    });
});
