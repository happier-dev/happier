import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { lightTheme, darkTheme, type Theme } from '@/theme';
import { createThemeProfileDraft } from '@/theme/profiles/createThemeProfileDraft';
import { projectThemeLibraryEntry, projectThemeMiniaturePalette } from '@/theme/profiles/themeProfilePresentation';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { THEME_ARTIFACT_KIND } from '@happier-dev/protocol/account/settings/themeProfileArtifact';
import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { resetPersistentUiStateForTest } from '@/dev/testkit/cleanup/persistentUiState';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { Modal } from '@/modal';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { ThemeProfileRuntimeSync } from '@/theme/ThemeProfileRuntimeSync';
import { readPersonalizeChoices, type PersonalizeChoices, type PersonalizeStepId } from './personalizeFlowModel';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const boundary = vi.hoisted(() => ({ setTheme: vi.fn(), setStatusBarStyle: vi.fn(),
    themes: null as Record<'light' | 'dark', Theme> | null,
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios ?? values.default },
        Appearance: { getColorScheme: () => 'light' } });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({ runtime: { setTheme: boundary.setTheme,
        getTheme: (name: 'light' | 'dark') => boundary.themes?.[name],
        updateTheme: (name: 'light' | 'dark', update: (theme: Theme) => Theme) => {
            if (boundary.themes) boundary.themes[name] = update(boundary.themes[name]);
        },
    } });
});
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: boundary.setStatusBarStyle }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn(async () => {}) }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { usePersonalizeFlow } = await import('./usePersonalizeFlow');
let ACCOUNT_A = { serverId: '', accountId: 'alice' };
let ACCOUNT_B = { serverId: '', accountId: 'bob' };
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

function readSavedProgress(): { savedSteps: string[]; resumeAt: string | null } {
    return JSON.parse(getPersistenceStorage().getString('ui-state:personalize-progress-v1:progress')
        ?? '{"savedSteps":[],"resumeAt":null}');
}

beforeEach(async () => {
    await resetPersistentUiStateForTest();
    await homes.reset();
    await homes.addHome({ name: 'Personalize Home', serverUrl: 'https://personalize-flow.test',
        accountId: ACCOUNT_A.accountId, currentAccount: true });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://personalize-flow.test',
        accountId: ACCOUNT_A.accountId,
        credentials: { token: createAccountTokenForTests(ACCOUNT_A.accountId, { currentAccount: true }) }, request: homes.request });
    ACCOUNT_A = { serverId: connection.serverId, accountId: 'alice' };
    ACCOUNT_B = { serverId: connection.serverId, accountId: 'bob' };
    storage.setState({ settings: settingsDefaults, settingsScope: ACCOUNT_A, profileScope: ACCOUNT_A,
        localSettings: { ...localSettingsDefaults, themePreference: 'light' } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    boundary.themes = { light: lightTheme, dark: darkTheme };
    boundary.setTheme.mockClear();
    boundary.setStatusBarStyle.mockClear();
});
afterEach(async () => {
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    vi.restoreAllMocks();
});

/** The visit beside the App's one theme observer, which applies a try-on and a saved theme to the running App. */
const renderVisit = async (onExit: () => void) => {
    await renderScreen(<ThemeProfileRuntimeSync />);
    return renderHook(() => usePersonalizeFlow({ initialPage: 'look', onExit }));
};
const askFirstAccount = () => createSecretSettingsTestHarness({ settings: settingsParse({ ...settingsDefaults,
    actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } } }) });

describe('Personalize mounted visit', () => {
    it.each([
        ['look', { glass: 'solid' }],
        ['conversation', { transcriptLayout: 'linear', thinking: 'hidden' }],
        ['tools', { toolChrome: 'cards', toolDetail: 'full', toolTap: 'open' }],
        ['work', { listLayout: 'recent_activity', listDensity: 'detailed' }],
        ['attention', { attention: 'top' }],
        ['notifications', { notifyNeedsYou: false, notifyFinished: false, notifyPreview: false }],
    ] satisfies readonly (readonly [PersonalizeStepId, Partial<PersonalizeChoices>])[])
    ('admits the %s choices before advancing or marking the step saved', async (step, patch) => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ ...settingsDefaults,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } }) });
        try {
            const hook = await renderHook(() => usePersonalizeFlow({ initialPage: step, onExit: vi.fn() }));
            const before = readPersonalizeChoices(storage.getState().settings, storage.getState().localSettings);
            await act(async () => { hook.getCurrent().update(patch); });
            await act(async () => { expect(await hook.getCurrent().next()).toBe(false); });
            expect(hook.getCurrent().page).toBe(step);
            expect(readSavedProgress().savedSteps).toEqual([]);
            expect(readPersonalizeChoices(storage.getState().settings, storage.getState().localSettings)).toEqual(before);

            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } } })); });
            await act(async () => { expect(await hook.getCurrent().next()).toBe(true); });
            expect(readPersonalizeChoices(storage.getState().settings, storage.getState().localSettings)).toMatchObject(patch);
            expect(readSavedProgress().savedSteps).toEqual([step]);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('discards an abandoned Tools edit before returning to Tools and Review', async () => {
        const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'tools', onExit: vi.fn() }));
        const applied = readPersonalizeChoices(storage.getState().settings, storage.getState().localSettings);
        await act(async () => { hook.getCurrent().update({ toolChrome: 'cards' }); });
        await act(async () => { hook.getCurrent().back(); });
        expect(hook.getCurrent().page).toBe('conversation');
        await act(async () => { hook.getCurrent().skip(); });
        expect(hook.getCurrent()).toMatchObject({ page: 'tools', draft: { toolChrome: applied.toolChrome } });
        await act(async () => { hook.getCurrent().open('summary'); });
        expect(hook.getCurrent()).toMatchObject({ page: 'summary', draft: applied });
    });

    it('preserves independent approval and preview preferences through Review and reopening', async () => {
        const { readLocalNotificationPreference, resolveLocalNotificationPreferenceDelta } =
            await import('@/components/settings/notifications/localNotificationPreferences');
        const preferences = { permissionRequests: true, userActions: false, readyPreview: true, requestPreview: false } as const;
        for (const id of ['permissionRequests', 'userActions', 'readyPreview', 'requestPreview'] as const) {
            const local = storage.getState().localSettings;
            storage.getState().applyLocalSettings(resolveLocalNotificationPreferenceDelta(local, id, preferences[id]));
        }
        const read = (id: Parameters<typeof readLocalNotificationPreference>[1]) =>
            readLocalNotificationPreference(storage.getState().localSettings, id);
        const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'notifications', onExit: vi.fn() }));
        expect(hook.getCurrent().draft).toMatchObject({ notifyNeedsYou: false, notifyFinished: true, notifyPreview: false });
        await act(async () => { hook.getCurrent().update({ notifyFinished: false }); });
        await act(async () => { expect(await hook.getCurrent().next()).toBe(true); });
        expect(hook.getCurrent().page).toBe('summary');
        expect(read('ready')).toBe(false);
        await hook.unmount();
        const reopened = await renderHook(() => usePersonalizeFlow({ initialPage: 'notifications', onExit: vi.fn() }));
        expect(reopened.getCurrent().draft).toMatchObject({ notifyFinished: false });
        expect([read('permissionRequests'), read('userActions'), read('readyPreview'), read('requestPreview')])
            .toEqual([true, false, true, false]);
    });

    it('keeps a compound step pending until approval and keeps its draft after rejection', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ ...settingsDefaults,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } } }) });
        try {
            const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'work', onExit: vi.fn() }));
            await act(async () => { hook.getCurrent().update({ listLayout: 'recent_activity' }); });
            // The person's own Next asks in place and leaves nothing in the Inbox.
            const declined = holdNativeConfirmation();
            let pending!: Promise<boolean>;
            await act(async () => { pending = hook.getCurrent().next(); });
            await vi.waitFor(() => expect(declined.presented).toHaveLength(1));
            expect(account.artifacts.list()).toEqual([]);
            expect(hook.getCurrent()).toMatchObject({ page: 'work', status: 'saving' });
            expect(readSavedProgress().savedSteps).toEqual([]);
            expect(readPersonalizeChoices(storage.getState().settings, storage.getState().localSettings).listLayout).toBe('projects');
            await act(async () => { declined.settle(false); expect(await pending).toBe(false); });
            expect(hook.getCurrent()).toMatchObject({ page: 'work', status: 'idle', draft: { listLayout: 'recent_activity' } });

            const approved = holdNativeConfirmation();
            await act(async () => { pending = hook.getCurrent().next(); });
            await vi.waitFor(() => expect(approved.presented).toHaveLength(1));
            await act(async () => { approved.settle(true); expect(await pending).toBe(true); });
            expect(readPersonalizeChoices(storage.getState().settings, storage.getState().localSettings).listLayout).toBe('recent_activity');
            expect(readSavedProgress().savedSteps).toEqual(['work']);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('remembers a skipped page without changing preferences when Settings writes are Off', async () => {
        storage.setState({ settings: settingsParse({ ...settingsDefaults,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } }) });
        const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'look', onExit: vi.fn() }));
        const localSettings = storage.getState().localSettings;
        const writes = vi.spyOn(getPersistenceStorage(), 'set');
        await act(async () => { hook.getCurrent().skip(); });
        expect(hook.getCurrent().page).toBe('style');
        const savedDeviceSettings = writes.mock.calls.filter(([key]) => key === 'local-settings');
        expect(savedDeviceSettings).toHaveLength(0);
        expect(storage.getState().localSettings.themePreference).toBe(localSettings.themePreference);
        expect(storage.getState().localSettings.themeProfileSelection).toEqual(localSettings.themeProfileSelection);
        expect(readSavedProgress().resumeAt).toBe('style');
        expect(storage.getState().localSettings.themePreference).toBe('light');
    });

    it('keeps the live visit usable after Strict Mode replays mount effects', async () => {
        const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'look', onExit: vi.fn() }), {
            wrapper: React.StrictMode,
        });
        await act(async () => { hook.getCurrent().selectTheme('dark'); });
        expect(hook.getCurrent().draft.theme).toBe('dark');
        expect(storage.getState().localSettings.themePreference).toBe('light');
        await act(async () => { expect(await hook.getCurrent().next()).toBe(true); });
        expect(hook.getCurrent().page).toBe('style');
    });

    it.each(['conversation', 'summary'] as const)('retires %s on Account switch before any Next or completion write', async initialPage => {
        const onExit = vi.fn();
        const hook = await renderHook(() => usePersonalizeFlow({ initialPage, onExit }));
        await act(async () => { hook.getCurrent().update({ thinking: 'hidden' }); });
        const held = hook.getCurrent();
        await act(async () => { storage.setState({ settingsScope: ACCOUNT_B, settings: { ...settingsDefaults, collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'calm' } } } } }); });
        expect(onExit).toHaveBeenCalledTimes(1);
        const accountB = storage.getState().settings;
        const localB = storage.getState().localSettings;
        await act(async () => { expect(await held.next()).toBe(false); expect(await hook.getCurrent().next()).toBe(false); });
        expect(storage.getState().settings).toBe(accountB);
        expect(storage.getState().localSettings).toBe(localB);
    });

    it('keeps account profiles through theme preview, latest-state restore, and commit', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const id = '33333333-3333-4333-8333-333333333333';
        const reference = { kind: 'artifact' as const, id };
        const publish = async (light: string, bodyVersion: number) => {
            const parsed = parseThemeProfileDocument({ ...createThemeProfileDraft({ id, name: 'Account ocean', now: '2026-10-20T12:00:00.000Z' }),
                overrides: { light: { 'background.canvas': light }, dark: { 'background.canvas': '#112233' } } });
            if (!parsed.ok) throw new Error(parsed.error);
            const entry = projectThemeLibraryEntry(parsed.document);
            account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id, title: entry.name, body: JSON.stringify(parsed.document.raw),
                rawHeader: { v: 1, kind: THEME_ARTIFACT_KIND, title: entry.name, mode: entry.mode, themeSource: entry.source,
                    compatibility: entry.compatibility, palette: projectThemeMiniaturePalette(parsed.document.profile) },
                headerVersion: bodyVersion, bodyVersion, seq: bodyVersion, createdAt: 1, updatedAt: bodyVersion, isDecrypted: true,
                ownerAccountId: account.scope.accountId, access: 'owner', sourceServerId: account.scope.serverId }, account.scope.accountId));
            await getSyncSingleton().fetchArtifactsList({ kinds: [THEME_ARTIFACT_KIND] });
        };
        try {
            await getSyncSingleton().awaitBootstrapForegroundAcquisition();
            await publish('#aabbcc', 1);
            storage.getState().applyLocalSettings({ themePreference: 'light', themeProfileSelection: { light: reference, dark: reference } });
            const hook = await renderVisit(vi.fn());
            await act(async () => { hook.getCurrent().selectTheme('dark'); });
            await vi.waitFor(() => expect(boundary.themes?.dark.colors.background.canvas).toBe('#112233'));
            expect(storage.getState().localSettings.themePreference).toBe('light');
            await act(async () => { await publish('#ddeeff', 2); });
            await act(async () => { hook.getCurrent().skip(); });
            await vi.waitFor(() => expect(boundary.themes?.light.colors.background.canvas).toBe('#ddeeff'));
            await hook.unmount();
            const next = await renderVisit(vi.fn());
            await act(async () => { next.getCurrent().selectTheme('dark'); });
            await act(async () => { expect(await next.getCurrent().next()).toBe(true); });
            expect(storage.getState().localSettings.themeProfileSelection).toEqual({ light: reference, dark: reference });
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('previews a tile without persistence, and Skip restores the saved theme', async () => {
        const hook = await renderVisit(vi.fn());
        await act(async () => { hook.getCurrent().selectTheme('dark'); });
        expect(boundary.setTheme).toHaveBeenLastCalledWith('dark');
        expect(storage.getState().localSettings.themePreference).toBe('light');
        await act(async () => { hook.getCurrent().skip(); });
        expect(hook.getCurrent().draft.theme).toBe('light');
        expect(storage.getState().localSettings.themePreference).toBe('light');
        expect(boundary.setTheme).toHaveBeenLastCalledWith('light');
        expect(hook.getCurrent().page).toBe('style');
    });

    it('leaving an unconfirmed Look restores the saved runtime theme', async () => {
        const hook = await renderVisit(vi.fn());
        await act(async () => { hook.getCurrent().selectTheme('dark'); });
        await hook.unmount();
        expect(storage.getState().localSettings.themePreference).toBe('light');
        expect(boundary.setTheme).toHaveBeenLastCalledWith('light');
    });

    it('awaits the theme commit before advancing or recording progress', async () => {
        const account = await askFirstAccount();
        try {
            const hook = await renderVisit(vi.fn());
            await act(async () => { hook.getCurrent().selectTheme('dark'); });
            const question = holdNativeConfirmation();
            let pending!: Promise<boolean>;
            await act(async () => { pending = hook.getCurrent().next(); });
            await vi.waitFor(() => expect(question.presented).toHaveLength(1));
            expect(hook.getCurrent().page).toBe('look');
            expect(readSavedProgress().savedSteps).toEqual([]);
            await act(async () => { question.settle(true); expect(await pending).toBe(true); });
            expect(hook.getCurrent().page).toBe('style');
            expect(storage.getState().localSettings.themePreference).toBe('dark');
            expect(readSavedProgress().savedSteps).toEqual(['look']);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('keeps the draft and step on a storage rejection, then retries through the theme owner', async () => {
        const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'look', onExit: vi.fn() }));
        await act(async () => { hook.getCurrent().selectTheme('dark'); });
        vi.mocked(Modal.alert).mockClear();
        // The native device persistence adapter is a genuine system boundary; all store/flow/theme logic stays real.
        const deviceStorage = getPersistenceStorage();
        const write = deviceStorage.set.bind(deviceStorage);
        let refusedThemeWrite = false;
        const persist = vi.spyOn(deviceStorage, 'set').mockImplementation((key, value) => {
            if (!refusedThemeWrite && key === 'local-settings' && typeof value === 'string') {
                const next: unknown = JSON.parse(value);
                if (next && typeof next === 'object' && 'themePreference' in next && next.themePreference === 'dark') {
                    refusedThemeWrite = true;
                    throw new Error('device storage refused');
                }
            }
            write(key, value);
        });
        await act(async () => { expect(await hook.getCurrent().next()).toBe(false); });
        expect(refusedThemeWrite).toBe(true);
        expect(Modal.alert).toHaveBeenCalledOnce();
        expect(hook.getCurrent()).toMatchObject({ page: 'look', draft: { theme: 'dark' } });
        expect(storage.getState().localSettings.themePreference).toBe('light');
        expect(readSavedProgress().savedSteps).toEqual([]);
        persist.mockRestore();
        await act(async () => { expect(await hook.getCurrent().next()).toBe(true); });
        expect(hook.getCurrent().page).toBe('style');
        expect(storage.getState().localSettings.themePreference).toBe('dark');
        expect(readSavedProgress().savedSteps).toEqual(['look']);
    });

    describe('when this device cannot remember the progress', () => {
        beforeEach(() => {
            const deviceStorage = getPersistenceStorage();
            const write = deviceStorage.set.bind(deviceStorage);
            vi.spyOn(deviceStorage, 'set').mockImplementation((key, value) => {
                if (key === 'ui-state:personalize-progress-v1:progress') throw new Error('device storage refused');
                write(key, value);
            });
        });

        it('advances after a saved choice', async () => {
            const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'look', onExit: vi.fn() }));
            await act(async () => { hook.getCurrent().update({ theme: 'dark' }); });
            await act(async () => { expect(await hook.getCurrent().next()).toBe(true); });
            expect(hook.getCurrent()).toMatchObject({ page: 'style', status: 'idle' });
            expect(storage.getState().localSettings.themePreference).toBe('dark');
        });

        it('advances on Skip and on Next of the style page', async () => {
            const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'look', onExit: vi.fn() }));
            await act(async () => { hook.getCurrent().skip(); });
            expect(hook.getCurrent().page).toBe('style');
            await act(async () => { expect(await hook.getCurrent().next()).toBe(true); });
            expect(hook.getCurrent().page).toBe('conversation');
        });

        it('finishes', async () => {
            const onExit = vi.fn();
            const hook = await renderHook(() => usePersonalizeFlow({ initialPage: 'summary', onExit }));
            await act(async () => { expect(await hook.getCurrent().next()).toBe(true); });
            expect(onExit).toHaveBeenCalledOnce();
        });
    });

    it('rejects a theme mutation delayed until after its launching Account retires', async () => {
        const account = await askFirstAccount();
        try {
            const onExit = vi.fn();
            const hook = await renderVisit(onExit);
            await act(async () => { hook.getCurrent().selectTheme('dark'); });
            const question = holdNativeConfirmation();
            let pending!: Promise<boolean>;
            await act(async () => { pending = hook.getCurrent().next(); });
            await vi.waitFor(() => expect(question.presented).toHaveLength(1));
            await act(async () => { storage.setState({ settingsScope: { ...account.scope, accountId: 'bob' } }); });
            const localB = storage.getState().localSettings;
            await act(async () => { question.settle(true); expect(await pending).toBe(false); });
            expect(onExit).toHaveBeenCalledTimes(1);
            expect(storage.getState().localSettings).toBe(localB);
        } finally { standardCleanup(); await account.dispose(); }
    });
});
