import { writeThemeProfileLegacyAccountScope } from '@/sync/domains/state/themeProfileMigrationUiState';
import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { installBrowserClipboardBoundary } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';
import 'fake-indexeddb/auto';

import { flattenTestStyle, flushHookEffects, renderSettingsView, standardCleanup } from '@/dev/testkit';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { Modal } from '@/modal';
import { darkTheme } from '@/theme';
import { BUNDLED_THEME_TYPEFACES } from '@/constants/bundledFonts';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { ThemeProfilesLocalStateV1, ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';
import { exportThemeProfileToJson } from '@/theme/profiles/themeProfileImportExport';
import { isBuiltInThemeProfilePresetId } from '@/theme/profiles/builtInThemeProfiles';
import { parseThemeProfilesLocalState, readThemeProfileReferenceSelection } from '@/theme/profiles/themeProfilePersistence';
import { parseThemeProfileDocument, THEME_PROFILE_NAME_MAX_LENGTH, ThemeProfileV1Schema } from '@happier-dev/protocol/account/settings/themeProfiles';
import { THEME_ARTIFACT_KIND, ThemeProfileArtifactHeaderSchema } from '@happier-dev/protocol/account/settings/themeProfileArtifact';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { ThemeProfileRuntimeSync } from '@/theme/ThemeProfileRuntimeSync';
import { getThemeTryOnOwner } from '@/theme/profiles/themeTryOnRuntime';
import { getThemePresetSourceReferenceId } from './themeProfilePresetOptions';
import { projectThemeLibraryEntry, projectThemeMiniaturePalette } from '@/theme/profiles/themeProfilePresentation';
import { readThemeProfileArtifactDocument } from '@/theme/profiles/themeProfileArtifactProjection';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ThemeProfileEditorView } from './ThemeProfileEditorView';
import type { ThemeProfileEditorViewProps } from './themeProfileEditorViewTypes';

import { AppShellPluginUiProjectionValueProvider, useAppShellPluginUiProjectionSubscription, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';

const testGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
testGlobal.IS_REACT_ACT_ENVIRONMENT = true;

function observeProjectionSubscriptions() {
    let activeSubscribers = 0;
    function ObserveProjectionSubscriptions() {
        const projection = useAppShellPluginUiProjectionSubscription();
        React.useLayoutEffect(() => {
            const subscribe = projection.subscribe;
            const observation = vi.spyOn(projection, 'subscribe').mockImplementation(listener => {
                activeSubscribers++;
                const unsubscribe = subscribe(listener);
                return () => { activeSubscribers--; unsubscribe(); };
            });
            return () => observation.mockRestore();
        }, [projection]);
        return null;
    }
    return { ObserveProjectionSubscriptions, count: () => activeSubscribers };
}

const baseProfile = (id: string, overrides: ThemeProfileV1['overrides'] = { light: {}, dark: {} }): ThemeProfileV1 => ({
    schemaVersion: 1,
    id,
    name: `Profile ${id}`,
    createdAt: '2026-05-12T00:00:00.000Z',
    updatedAt: '2026-05-12T00:00:00.000Z',
    base: { light: 'light', dark: 'dark' },
    overrides,
});

const shared = vi.hoisted(() => ({
    // The device's color scheme: an OS boundary the platform reports and re-reports when it changes.
    colorScheme: 'light' as 'light' | 'dark',
    colorSchemeListeners: new Set<() => void>(),
    routerPush: vi.fn(),
    routerBack: vi.fn(),
    routerDismissTo: vi.fn(),
    clipboardSetStringAsync: vi.fn(),
    nativeSharedJson: '',
    sharingShareAsync: vi.fn(),
    nativePickFiles: vi.fn(),
    updateTheme: vi.fn(),
    setAdaptiveThemes: vi.fn(),
    setTheme: vi.fn(),
    setRootViewBackgroundColor: vi.fn(),
    setStatusBarStyle: vi.fn(),
    setSystemBackgroundColorAsync: vi.fn(),
    modalConfirm: vi.fn(),
    params: {} as Record<string, string | undefined>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { useSyncExternalStore } = await import('react');
    const subscribe = (listener: () => void) => { shared.colorSchemeListeners.add(listener); return () => { shared.colorSchemeListeners.delete(listener); }; };
    return createReactNativeWebMock({
        Appearance: { getColorScheme: () => shared.colorScheme,
            addChangeListener: (listener: () => void) => ({ remove: subscribe(listener) }) },
        useColorScheme: () => useSyncExternalStore(subscribe, () => shared.colorScheme),
        Share: { sharedAction: 'sharedAction', dismissedAction: 'dismissedAction',
            share: vi.fn(async () => ({ action: 'sharedAction' })) },
    });
});

vi.mock('reanimated-color-picker', async () => {
    const { createReanimatedColorPickerMock } = await import('@/dev/testkit/mocks/reanimatedColorPicker');
    return createReanimatedColorPickerMock();
});

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: shared.setStatusBarStyle }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: shared.setSystemBackgroundColorAsync }));
vi.mock('expo-clipboard', () => ({ setStringAsync: shared.clipboardSetStringAsync }));
const fs = await vi.hoisted(async () => {
    const { createExpoFileSystemFileMock } = await import('@/dev/testkit/mocks/expoFileSystem');
    return createExpoFileSystemFileMock();
});
vi.mock('expo-file-system', () => fs.module);
vi.mock('expo-file-system/legacy', () => {
    throw new Error('expo-file-system/legacy should not be imported');
});
vi.mock('expo-sharing', () => ({
    isAvailableAsync: async () => true,
    shareAsync: async (uri: string, options?: { mimeType?: string; dialogTitle?: string }) => {
        shared.nativeSharedJson = new TextDecoder().decode(new Uint8Array(fs.files.get(uri)!));
        await shared.sharingShareAsync(uri, options);
    },
}));
vi.mock('@/utils/files/nativePickFiles', () => ({ nativePickFiles: shared.nativePickFiles }));
const routerMock = await vi.hoisted(async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        params: () => shared.params,
        router: {
            push: shared.routerPush,
            back: shared.routerBack,
            dismissTo: shared.routerDismissTo,
        },
    });
});
vi.mock('expo-router', () => routerMock.module);

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: (...args) => shared.modalConfirm(...args) } }).module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        runtime: {
            updateTheme: shared.updateTheme,
            setAdaptiveThemes: shared.setAdaptiveThemes,
            setTheme: shared.setTheme,
            setRootViewBackgroundColor: shared.setRootViewBackgroundColor,
        },
    });
});

// Portal measurement is a browser boundary; retain the real picker/controller beneath it.
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
installDisconnectedServerSocketBoundary();

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return {
        ...createTextModuleMock({
            translate: (key: string, params?: Record<string, unknown>) => {
                if (typeof params?.path === 'string') return `${key}: ${params.path}`;
                if (typeof params?.pair === 'string') return `${key}: ${params.pair}`;
                if (typeof params?.name === 'string') return `${params.name} copy`;
                if (typeof params?.count === 'number') return `Custom theme ${params.count}`;
                if (typeof params?.formats === 'string') return `Supported formats: ${params.formats}`;
                return key;
            },
        }),
        getLanguageNativeName: () => 'English',
        SUPPORTED_LANGUAGES: { en: true },
    };
});

const setThemeProfiles = (state: ThemeProfilesLocalStateV1) => {
    const parsed = parseThemeProfilesLocalState(state).state;
    account.artifacts.clear();
    const rows = parsed.profiles.map(profile => {
        const parsedDocument = parseThemeProfileDocument(profile);
        if (!parsedDocument.ok) throw new Error(parsedDocument.error);
        const document = parsedDocument.document;
        const entry = projectThemeLibraryEntry(document);
        const rawHeader = { v: 1, kind: THEME_ARTIFACT_KIND, title: entry.name, mode: entry.mode, themeSource: entry.source,
            compatibility: entry.compatibility, palette: projectThemeMiniaturePalette(profile) };
        const row: Extract<DecryptedArtifact, { isDecrypted: true }> = { id: profile.id, title: profile.name,
            body: JSON.stringify(document.raw), rawHeader, headerVersion: 1, bodyVersion: 1, seq: 0,
            createdAt: Date.parse(profile.createdAt), updatedAt: Date.parse(profile.updatedAt),
            isDecrypted: true, ownerAccountId: account.scope.accountId, access: 'owner', sourceServerId: account.scope.serverId };
        account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(row, account.scope.accountId));
        return row;
    });
    for (const id of Object.keys(storage.getState().artifacts)) storage.getState().deleteArtifact(id);
    storage.getState().applyArtifacts(rows, {}, [THEME_ARTIFACT_KIND]);
    for (const seeded of rows) {
        const admitted = storage.getState().artifacts[seeded.id];
        if (admitted && readThemeProfileArtifactDocument(admitted, account.scope)) continue;
        const header = ThemeProfileArtifactHeaderSchema.safeParse(admitted?.rawHeader ?? admitted?.header);
        const document = admitted?.isDecrypted && typeof admitted.body === 'string'
            ? parseThemeProfileDocument(JSON.parse(admitted.body)) : null;
        throw new Error(JSON.stringify({ seeded: seeded.id, id: admitted?.id, owner: admitted?.ownerAccountId,
            expectedOwner: account.scope.accountId, access: admitted?.access, sourceServerId: admitted?.sourceServerId,
            expectedServer: account.scope.serverId, decrypted: admitted?.isDecrypted, bodyType: typeof admitted?.body,
            header: header.success ? 'valid' : header.error.issues,
            document: document?.ok ? { id: document.document.profile.id } : document }));
    }
    const reference = (id: string | null) => id === null ? null
        : isBuiltInThemeProfilePresetId(id) ? { kind: 'built-in' as const, presetId: id }
            : { kind: 'artifact' as const, id };
    storage.getState().applyLocalSettings({ themeProfileSelection: {
        light: reference(parsed.activeProfileIds.light), dark: reference(parsed.activeProfileIds.dark),
    } });
    writeThemeProfileLegacyAccountScope(null);
};

const getThemeProfiles = (): ThemeProfilesLocalStateV1 => {
    const state = storage.getState();
    // Inspect persisted documents at the Home boundary: the live library intentionally
    // retains headers without hydrating every sibling body after a refresh.
    const profiles = account.artifacts.list().flatMap(row => {
        if (row.ownerAccountId !== account.scope.accountId || row.access !== 'owner') return [];
        const body = account.artifacts.readPlainBody(row.id);
        if (body === null) return [];
        const parsed = parseThemeProfileDocument(JSON.parse(body));
        return parsed.ok ? [parsed.document.profile] : [];
    });
    const references = readThemeProfileReferenceSelection(state.localSettings.themeProfileSelection);
    const idFor = (reference: typeof references.light) => reference?.kind === 'built-in' ? reference.presetId
        : reference?.kind === 'artifact' && profiles.some(profile => profile.id === reference.id) ? reference.id : null;
    return { profiles, activeProfileIds: { light: idFor(references.light), dark: idFor(references.dark) } };
};
const emptyThemeProfiles = (): ThemeProfilesLocalStateV1 => ({ activeProfileIds: { light: null, dark: null }, profiles: [] });
const fiftyProfiles = (): ThemeProfileV1[] => (
    Array.from({ length: 50 }, (_, index) => baseProfile(`theme_${index}`))
);

const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { ThemeProfilesSettingsScreen } = await import('./ThemeProfilesSettingsScreen');
const { ThemeProfileEditorScreen } = await import('./ThemeProfileEditorScreen');
const { ThemeProfileImportScreen } = await import('./ThemeProfileImportScreen');
const { ThemeProfileExportScreen } = await import('./ThemeProfileExportScreen');

/** Start from: the editor's visual tiles of the themes a draft can take its colours from. */
const chooseStartFrom = async (screen: Awaited<ReturnType<typeof renderSettingsView>>, id: string) => {
    const reference = isBuiltInThemeProfilePresetId(id) ? { kind: 'built-in' as const, presetId: id } : { kind: 'artifact' as const, id };
    await screen.pressByTestIdAsync(`settings-theme-profile-start:${getThemePresetSourceReferenceId(reference)}`);
};
const findTileMenuAction = (screen: Awaited<ReturnType<typeof renderSettingsView>>, tileId: string, id: string) => (
    screen.findAllByProps({ testID: `settings-theme-tile-menu-${tileId}` })
        .flatMap((node: any) => (node.props.actions ?? []) as Array<{ id: string; onSelect: () => unknown }>)
        .find((action) => action.id === id)
);

const tileIds = (screen: Awaited<ReturnType<typeof renderSettingsView>>, prefix: string): string[] => (
    screen.findAllByProps({ accessibilityRole: 'radio' })
        .map((node: any) => String(node.props.testID ?? ''))
        .filter((testID: string) => testID.startsWith(`${prefix}:`))
        .map((testID: string) => testID.slice(prefix.length + 1))
        .filter((id: string, index: number, all: string[]) => all.indexOf(id) === index)
);

const findAddThemeMenu = async (screen: Awaited<ReturnType<typeof renderSettingsView>>) => {
    return screen.findAllByType(DropdownMenu as any)
        .find((node: any) => node.props?.testID === 'settings-theme-profile-add-menu');
};

const findHeaderMenuAction = async (screen: Awaited<ReturnType<typeof renderSettingsView>>, id: string) => (
    screen.findAllByProps({ testID: 'settings-theme-profile-menu' })
        .flatMap((node: any) => (node.props.actions ?? []) as Array<{ id: string; disabled?: boolean; onSelect: () => unknown }>)
        .find((action) => action.id === id)
);

async function renderProfilesScreen() {
    const screen = await renderSettingsView(React.createElement(React.Fragment, null, React.createElement(ThemeProfileRuntimeSync), React.createElement(ThemeProfilesSettingsScreen)), { flushOptions: { cycles: 0 } });
    await measureMountedCollections(screen, { width: 1200, height: 6000 });
    return screen;
}

async function renderEditorScreen(profileId: string, view?: 'css') {
    shared.params = { profileId, view };
    return renderSettingsView(React.createElement(React.Fragment, null, React.createElement(ThemeProfileRuntimeSync), React.createElement(ThemeProfileEditorScreen)), { flushOptions: { cycles: 0 } });
}

async function renderImportScreen() {
    return renderSettingsView(React.createElement(ThemeProfileImportScreen), { flushOptions: { cycles: 0 } });
}

async function renderExportScreen() {
    return renderSettingsView(React.createElement(ThemeProfileExportScreen), { flushOptions: { cycles: 0 } });
}

// RoundButton's synchronous press adapter deliberately returns void. Wait for the Action's
// observable feedback rather than treating the platform press as a completed Account CAS.
async function saveEditor(screen: Awaited<ReturnType<typeof renderEditorScreen>>) {
    const dismissed = shared.routerDismissTo.mock.calls.length;
    const errors = vi.mocked(Modal.alert).mock.calls.length;
    await screen.pressByTestIdAsync('settings-theme-profile-save');
    await vi.waitFor(() => expect(shared.routerDismissTo.mock.calls.length > dismissed
        || vi.mocked(Modal.alert).mock.calls.length > errors).toBe(true));
    expect(vi.mocked(Modal.alert).mock.calls.slice(errors)).toEqual([]);
}

async function submitImport(screen: Awaited<ReturnType<typeof renderImportScreen>>) {
    const returned = shared.routerBack.mock.calls.length;
    const errors = vi.mocked(Modal.alert).mock.calls.length;
    await screen.pressByTestIdAsync('settings-theme-profile-import-submit');
    await vi.waitFor(() => expect(shared.routerBack.mock.calls.length > returned
        || vi.mocked(Modal.alert).mock.calls.length > errors
        || screen.findByTestId('settings-theme-profile-import-warnings') !== null
        || screen.findByTestId('settings-theme-profile-import-json.error') !== null).toBe(true));
}

let account: Awaited<ReturnType<typeof createSecretSettingsTestHarness>>;
beforeEach(async () => {
    account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
    writeThemeProfileLegacyAccountScope(null);
    installBrowserClipboardBoundary(async text => { await shared.clipboardSetStringAsync(text); });
    onTestFinished(installReactDomPortalBoundaryForTests().restore);
    storage.getState().applyLocalSettings({ ...localSettingsDefaults, themePreference: 'light', themeProfiles: emptyThemeProfiles() });
});
afterEach(async () => {
    standardCleanup();
    await account.dispose();
    shared.routerPush.mockClear();
    shared.routerBack.mockClear();
    shared.routerDismissTo.mockClear();
    shared.clipboardSetStringAsync.mockReset();
    fs.files.clear();
    shared.nativeSharedJson = '';
    shared.sharingShareAsync.mockReset();
    shared.nativePickFiles.mockReset();
    shared.nativePickFiles.mockResolvedValue([]);
    shared.updateTheme.mockClear();
    shared.setAdaptiveThemes.mockClear();
    shared.setTheme.mockClear();
    shared.setRootViewBackgroundColor.mockClear();
    shared.setStatusBarStyle.mockClear();
    shared.setSystemBackgroundColorAsync.mockClear();
    shared.modalConfirm.mockReset();
    shared.modalConfirm.mockResolvedValue(true);
    shared.params = {};
    routerMock.resetParams();
    shared.colorScheme = 'light';
    storage.getState().applyLocalSettings({
        ...localSettingsDefaults,
        themePreference: 'light',
        themeProfiles: emptyThemeProfiles(),
        uiFontScale: 1,
    });
});

describe('Theme profile settings screen', () => {
    it.each(['ios', 'android'] as const)('keeps native recovery controls visible under authored hidden buttons and inputs on %s', async (platform) => {
        const { Platform } = await import('react-native');
        const { useUnistyles } = await import('react-native-unistyles');
        const { prepareThemeCssAsync } = await import('@/theme/css/prepareThemeCss');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
        const { SettingsSidebar } = await import('@/components/settings/shell/SettingsSidebar');
        const { SettingsView } = await import('@/components/settings/SettingsView');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { WorkspaceRouteBody: AppearanceSettingsScreen } = await import('@/app/(app)/settings/appearance');
        const previousPlatform = Platform.OS;
        const theme = useUnistyles().theme;
        const previousSurfaces = theme.surfaces;
        const prepared = await prepareThemeCssAsync(`
            [data-surface="button"][data-part="root"] { display: none; }
            [data-surface="input"][data-part="root"] { display: none; }
            [data-surface="input"][data-part="text"] { display: none; }
        `);
        Object.assign(Platform, { OS: platform });
        Object.assign(theme, { surfaces: prepared.light });
        onTestFinished(() => {
            Object.assign(Platform, { OS: previousPlatform });
            Object.assign(theme, { surfaces: previousSurfaces });
        });

        const ordinary = await renderSettingsView(<>
            <RoundButton testID="ordinary-theme-button" title="Continue" onPress={() => {}} />
            <FieldTextInput testID="ordinary-theme-input" value="" onChangeText={() => {}} accessibilityLabel="Theme input" />
        </>);
        const paintedControls = (screen: typeof ordinary) => screen.tree.root.findAll(node => typeof node.type === 'string'
            && ['button', 'input'].includes(node.props.dataSet?.surface));
        const hidden = (screen: typeof ordinary) => paintedControls(screen)
            .filter(node => flattenTestStyle(node.props.style).display === 'none');
        expect(new Set(hidden(ordinary).map(node => node.props.dataSet.surface))).toEqual(new Set(['button', 'input']));
        const roots = [
            ['Themes', <ThemeProfilesSettingsScreen />],
            ['Settings rail', <SettingsSidebar />],
            ['Settings page', <InjectedAuthProvider credentials={null}><SettingsView /></InjectedAuthProvider>],
            ['Appearance recovery', <AppearanceSettingsScreen />],
        ] as const;
        for (const [name, recovery] of roots) {
            const screen = await renderSettingsView(recovery);
            expect(paintedControls(screen).length, `${name} has rendered shared controls`).toBeGreaterThan(0);
            expect(hidden(screen), name).toHaveLength(0);
        }
        // A recovery subtree cannot disable an unrelated ordinary surface beside it.
        expect(hidden(ordinary).length).toBeGreaterThan(0);
    });

    it('opens the connected-device picker from either in-use slot without changing the selection', async () => {
        // Adaptive shows a slot for each mode (MODE-ON-THEMES); an explicit mode shows its one slot.
        storage.getState().applyLocalSettings({ themePreference: 'adaptive' });
        const screen = await renderProfilesScreen();
        const selection = storage.getState().localSettings.themeProfileSelection;
        expect(screen.findByTestId('settings-theme-slot-light-devices')).not.toBeNull();
        expect(screen.findByTestId('settings-theme-slot-dark-devices')).not.toBeNull();
        expect(screen.findByTestId('theme-device-picker')).toBeNull();
        await screen.pressByTestIdAsync('settings-theme-slot-light-devices');
        expect(screen.findByTestId('theme-device-picker')).not.toBeNull();
        expect(storage.getState().localSettings.themeProfileSelection).toBe(selection);
        const overlay = screen.tree.findAll(node => node.props.phonePresentation === 'sheet'
            && typeof node.props.onRequestClose === 'function')[0];
        await act(async () => { overlay!.props.onRequestClose(); });
        expect(screen.findByTestId('theme-device-picker')).toBeNull();
        await screen.pressByTestIdAsync('settings-theme-slot-dark-devices');
        expect(screen.findByTestId('theme-device-picker')).not.toBeNull();
        expect(storage.getState().localSettings.themeProfileSelection).toBe(selection);
    });

    it('says which mode this device shows now, following the system when the appearance follows it', async () => {
        storage.getState().applyLocalSettings({ themePreference: 'adaptive' });
        const screen = await renderProfilesScreen();
        const slotText = (mode: 'light' | 'dark') => screen.findByTestId(`settings-theme-slot:${mode}`)!
            .findAll((node) => typeof node.type === 'string').flatMap((node) => node.children.filter((child) => typeof child === 'string')).join(' ');
        const showingNow = 'settingsAppearance.themeProfiles.showingNow';
        expect(slotText('light')).toContain(showingNow);
        expect(slotText('dark')).not.toContain(showingNow);
        await act(async () => {
            shared.colorScheme = 'dark';
            shared.colorSchemeListeners.forEach((listener) => listener());
        });
        expect(slotText('dark')).toContain(showingNow);
        expect(slotText('light')).not.toContain(showingNow);
    });

    it('offers each mode its themes as visual tiles, with your own themes in their mode', async () => {
        setThemeProfiles({
            activeProfileIds: { light: null, dark: null },
            profiles: [{ ...baseProfile('noir', { light: {}, dark: { 'background.canvas': '#0B0B0D' } }), assetAppearance: 'dark' }],
        });
        const screen = await renderProfilesScreen();

        expect(screen.findByTestId('settings-theme-profiles-screen')).not.toBeNull();
        // Both mode sections are available independently of the device's current appearance.
        expect(tileIds(screen, 'settings-theme-light')).toEqual([
            'light',
            'premiumLight',
            'paperLight',
            'catppuccinLatte',
            'githubLight',
        ]);
        // Your themes lead the grid, then the built-ins.
        expect(tileIds(screen, 'settings-theme-dark')).toEqual([
            getThemePresetSourceReferenceId({ kind: 'artifact', id: 'noir' }),
            'dark',
            'premiumDark',
            'pitchDark',
            'sunsetDark',
            'tokyoNight',
            'nightDark',
            'classicDark',
            'catppuccinMocha',
            'catppuccinMacchiato',
            'catppuccinFrappe',
            'oneDarkPro',
            'monokaiPro',
            'githubDark',
            'darkModern',
            'graphiteDark',
        ]);
        expect(screen.findAllByProps({ testID: 'settings-theme-dark:dark' }).some(node => node.props.accessibilityState?.checked === true)).toBe(true);
        // Reading both sections performs no selection or appearance write.
        expect(getThemeProfiles().activeProfileIds).toEqual({ light: null, dark: null });
        expect(storage.getState().localSettings.themePreference).toBe('light');
    });

    it.each(['adaptive', 'light'] as const)('tries the other mode before Keep, with %s appearance', async (preference) => {
        storage.getState().applyLocalSettings({ themePreference: preference });
        const screen = await renderProfilesScreen();
        await screen.pressByTestIdAsync('settings-theme-dark:premiumDark');
        await vi.waitFor(() => expect(getThemeTryOnOwner().read()?.mode).toBe('dark'));
        expect(getThemeProfiles().activeProfileIds).toEqual({ light: null, dark: null });
        expect(storage.getState().localSettings.themePreference).toBe(preference);
        const execute = createFrontDoorActionExecute();
        await act(async () => {
            requireActionSuccess(await execute(THEME_ACTION_IDS.revert,
                { previewRef: getThemeTryOnOwner().read()!.previewRef }, { surface: 'ui' }), THEME_ACTION_IDS.revert);
        });
        expect(getThemeTryOnOwner().read()).toBeNull();
        expect(storage.getState().localSettings.themePreference).toBe(preference);
        await screen.pressByTestIdAsync('settings-theme-dark:premiumDark');
        await vi.waitFor(() => expect(getThemeTryOnOwner().read()?.mode).toBe('dark'));
        await act(async () => {
            requireActionSuccess(await execute(THEME_ACTION_IDS.keep,
                { previewRef: getThemeTryOnOwner().read()!.previewRef }, { surface: 'ui' }), THEME_ACTION_IDS.keep);
        });
        expect(getThemeProfiles().profiles).toEqual([]);
        expect(getThemeProfiles().activeProfileIds).toEqual({ light: null, dark: 'premiumDark' });
        expect(storage.getState().localSettings.themePreference).toBe(preference === 'adaptive' ? 'adaptive' : 'dark');
    });

    it('returns a mode to its default theme from the default tile', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: 'premiumDark' }, profiles: [] });
        const screen = await renderProfilesScreen();
        expect(screen.findAllByProps({ testID: 'settings-theme-dark:premiumDark' }).some(node => node.props.accessibilityState?.checked === true)).toBe(true);
        await screen.pressByTestIdAsync('settings-theme-dark:dark');
        await vi.waitFor(() => expect(getThemeTryOnOwner().read()?.mode).toBe('dark'));
        expect(getThemeProfiles().activeProfileIds.dark).toBe('premiumDark');
        await act(async () => {
            requireActionSuccess(await createFrontDoorActionExecute()(THEME_ACTION_IDS.keep,
                { previewRef: getThemeTryOnOwner().read()!.previewRef }, { surface: 'ui' }), THEME_ACTION_IDS.keep);
        });
        expect(getThemeProfiles().activeProfileIds).toEqual({ light: null, dark: null });
    });

    it('keeps the empty invitation and creates only through the header Add menu', async () => {
        const screen = await renderProfilesScreen();

        expect(screen.findByTestId('settings-theme-profile-custom-empty')).not.toBeNull();
        // Approved E1: the header Add menu is the single creation entry point.
        expect(screen.findByTestId('settings-theme-profile-create-empty')).toBeNull();
        const addMenu = await findAddThemeMenu(screen);
        await act(async () => { addMenu!.props.onSelect('create'); });

        expect(getThemeProfiles().profiles).toEqual([]);
        expect(shared.routerPush).toHaveBeenCalledWith({
            pathname: '/settings/appearance/themes/[profileId]',
            params: { profileId: 'new' },
        });
    });

    it('preserves an assigned theme on cancel and deletes it after confirmation', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [baseProfile('ocean')] });
        const screen = await renderProfilesScreen();
        const tileId = getThemePresetSourceReferenceId({ kind: 'artifact', id: 'ocean' });
        const remove = findTileMenuAction(screen, tileId, 'delete');
        expect(remove).toBeDefined();
        expect(findTileMenuAction(screen, 'premiumLight', 'delete')).toBeUndefined();
        shared.modalConfirm.mockResolvedValueOnce(false);
        await act(async () => { await remove!.onSelect(); });
        expect(getThemeProfiles().profiles.map(profile => profile.id)).toEqual(['ocean']);
        expect(getThemeProfiles().activeProfileIds.light).toBe('ocean');

        await act(async () => { await remove!.onSelect(); });
        await vi.waitFor(() => expect(getThemeProfiles().profiles).toEqual([]));
        expect(getThemeProfiles().activeProfileIds.light).toBeNull();
    });

    it('opens the shared Store sheet for a saved theme from its library and editor menus', async () => {
        const profile = { ...baseProfile('ocean'), name: 'Ocean at dusk' };
        setThemeProfiles({ activeProfileIds: { light: profile.id, dark: null }, profiles: [profile] });
        const tileId = getThemePresetSourceReferenceId({ kind: 'artifact', id: profile.id });
        const library = await renderProfilesScreen();
        await vi.waitFor(() => expect(findTileMenuAction(library, tileId, 'delete')).toBeDefined());
        expect(findTileMenuAction(library, tileId, 'share-plugin')).toBeDefined();
        const publishFromLibrary = findTileMenuAction(library, tileId, 'publish-store');
        expect(publishFromLibrary).toBeDefined();
        const libraryCalls = vi.mocked(Modal.show).mock.calls.length;
        await act(async () => { publishFromLibrary!.onSelect(); });
        await vi.waitFor(() => expect(vi.mocked(Modal.show).mock.calls.length).toBeGreaterThan(libraryCalls));
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({ props: {
            artifactId: profile.id, kind: THEME_ARTIFACT_KIND, scope: account.scope,
        } });

        const editor = await renderEditorScreen(profile.id);
        await vi.waitFor(async () => expect(await findHeaderMenuAction(editor, 'share-plugin')).toBeDefined());
        const publishFromEditor = await findHeaderMenuAction(editor, 'publish-store');
        expect(publishFromEditor).toBeDefined();
        const editorCalls = vi.mocked(Modal.show).mock.calls.length;
        await act(async () => { publishFromEditor!.onSelect(); });
        await vi.waitFor(() => expect(vi.mocked(Modal.show).mock.calls.length).toBeGreaterThan(editorCalls));
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({ props: {
            artifactId: profile.id, kind: THEME_ARTIFACT_KIND, scope: account.scope,
        } });
    });

    it('uses the saved name in Publish before and after the editor saves a rename', async () => {
        const profile = { ...baseProfile('ocean'), name: 'Ocean at dusk' };
        const renamed = 'Ocean at dawn';
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [profile] });
        const screen = await renderEditorScreen(profile.id);
        await act(async () => { screen.changeTextByTestId('settings-theme-profile-name', renamed); });

        const publish = async (name: string) => {
            const action = await findHeaderMenuAction(screen, 'publish-store');
            const callCount = vi.mocked(Modal.show).mock.calls.length;
            await act(async () => { action!.onSelect(); });
            await vi.waitFor(() => expect(vi.mocked(Modal.show).mock.calls.length).toBeGreaterThan(callCount));
            expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0]).toMatchObject({
                props: { artifactId: profile.id },
                chrome: { title: expect.stringContaining(name) },
            });
        };
        await publish(profile.name);
        await saveEditor(screen);
        await publish(renamed);
    });

    it('names the contributing plugin in the library and in-use slot', async () => {
        const pluginId = 'sample.palette';
        const contributionId = 'paper';
        const reference = { kind: 'plugin', pluginId, contributionId } as const;
        storage.getState().applyLocalSettings({ themeProfileSelection: { light: reference, dark: null } });
        const value: AppShellPluginUiProjectionValue = {
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, themesById: { [`${pluginId}/${contributionId}`]: {
                id: `${pluginId}/${contributionId}`, pluginId, pluginVersion: '1.0.0', pluginName: 'Studio Palette',
                definition: { id: contributionId, theme: baseProfile('paper') },
            } } },
            pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: null, serverId: null,
            platform: 'web', accountLifetime: null, clientExecutableActivation: { status: 'ready' },
            reloadClientExecutables() {}, reloadConnectedAccountProjection() {},
        };
        const { ObserveProjectionSubscriptions, count } = observeProjectionSubscriptions();
        const screen = await renderSettingsView(<AppShellPluginUiProjectionValueProvider value={value}>
            <ObserveProjectionSubscriptions />
            <ThemeProfilesSettingsScreen />
        </AppShellPluginUiProjectionValueProvider>);
        await measureMountedCollections(screen, { width: 1200, height: 6000 });
        for (const id of ['settings-theme-slot:light', `settings-theme-light:${getThemePresetSourceReferenceId(reference)}`]) {
            const tile = screen.findByTestId(id);
            expect(tile).not.toBeNull();
            const text = tile!.findAll(node => typeof node.type === 'string').flatMap(node => node.children).join(' ');
            expect(text).toContain('Studio Palette');
        }
        expect(count()).toBe(2); // One library family and one addressed selection.
    });

    it('adds a theme from the section menu through creation, import or Store Themes', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [baseProfile('ocean')] });
        const screen = await renderProfilesScreen();
        const addMenu = await findAddThemeMenu(screen);

        await act(async () => {
            addMenu!.props.onSelect('create');
        });
        expect(shared.routerPush).toHaveBeenLastCalledWith({
            pathname: '/settings/appearance/themes/[profileId]',
            params: { profileId: 'new' },
        });

        await act(async () => {
            addMenu!.props.onSelect('import');
        });
        expect(shared.routerPush).toHaveBeenLastCalledWith('/settings/appearance/themes/import');
        expect(addMenu!.props.items.some((item: { id: string }) => item.id === 'store')).toBe(true);
        await act(async () => {
            addMenu!.props.onSelect('store');
        });
        expect(shared.routerPush).toHaveBeenLastCalledWith('/plugins?view=kind&kind=theme');
    });

    it('offers a new theme beyond the former 50-profile limit', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: fiftyProfiles() });
        const screen = await renderProfilesScreen();
        const addMenu = await findAddThemeMenu(screen);

        expect(addMenu!.props.items.find((item: { id: string }) => item.id === 'create')?.disabled).not.toBe(true);
        await act(async () => {
            addMenu!.props.onSelect('create');
        });
        expect(shared.routerPush).toHaveBeenCalledWith({
            pathname: '/settings/appearance/themes/[profileId]',
            params: { profileId: 'new' },
        });
    });

    it('duplicates any theme into a new one, and exports it, from the theme\'s menu', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'premiumLight', dark: null }, profiles: [] });
        const screen = await renderProfilesScreen();

        // A built-in cannot be edited in place: its menu duplicates it into a new theme of your own.
        expect(findTileMenuAction(screen, 'premiumLight', 'edit')).toBeUndefined();
        await act(async () => { await findTileMenuAction(screen, 'premiumLight', 'duplicate')!.onSelect(); });
        expect(shared.routerPush).toHaveBeenLastCalledWith({
            pathname: '/settings/appearance/themes/[profileId]',
            params: { profileId: 'new', from: 'premiumLight' },
        });
        await act(async () => { await findTileMenuAction(screen, 'premiumLight', 'export')!.onSelect(); });
        expect(shared.routerPush).toHaveBeenLastCalledWith({
            pathname: '/settings/appearance/themes/export',
            params: { profileId: 'premiumLight' },
        });
    });

    it('starts a duplicated theme from the theme it was duplicated from', async () => {
        shared.params = { profileId: 'new', from: 'paperLight' };
        const screen = await renderSettingsView(React.createElement(React.Fragment, null, React.createElement(ThemeProfileRuntimeSync), React.createElement(ThemeProfileEditorScreen)), { flushOptions: { cycles: 0 } });

        expect(screen.findByTestId('settings-theme-profile-start:paperLight')?.props.accessibilityState?.selected).toBe(true);
    });

    it.each(['light', 'dark'] as const)('duplicates the default %s theme into its own appearance slot', async (mode) => {
        const opposite = mode === 'light' ? 'dark' : 'light';
        storage.getState().applyLocalSettings({ themePreference: opposite });
        const themes = await renderProfilesScreen();
        await act(async () => { await findTileMenuAction(themes, mode, 'duplicate')!.onSelect(); });
        const route = shared.routerPush.mock.lastCall?.[0];
        expect(route).toMatchObject({ params: { profileId: 'new', from: mode } });
        await themes.unmount();

        if (!route || typeof route !== 'object') throw new Error('Missing duplicate route');
        shared.params = route.params;
        const screen = await renderSettingsView(<><ThemeProfileRuntimeSync /><ThemeProfileEditorScreen /></>);
        expect(screen.findByTestId(`settings-theme-profile-start:${mode}`)?.props.accessibilityState?.selected).toBe(true);
        expect(screen.findByTestId(`settings-theme-color-input-${mode}-background.canvas`)).not.toBeNull();
        await saveEditor(screen);

        const saved = getThemeProfiles();
        expect(saved.profiles[0]?.assetAppearance).toBe(mode);
        expect(saved.activeProfileIds[mode]).toBe(saved.profiles[0]?.id);
        expect(saved.activeProfileIds[opposite]).toBeNull();
        expect(storage.getState().localSettings.themePreference).toBe(mode);
    });

    it('does not offer the edited theme as its own start-from source', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [baseProfile('ocean')] });
        const screen = await renderEditorScreen('ocean');

        expect(screen.findByTestId('settings-theme-profile-start:ocean')).toBeNull();
    });
});

describe('Theme profile editor', () => {
    it('connects picking and CSS reference insertion to the current draft', async () => {
        const { JSDOM } = await import('jsdom');
        const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        onTestFinished(() => { vi.unstubAllGlobals(); dom.window.close(); });
        const screen = await renderEditorScreen('new');
        const view = () => screen.findAllByType(ThemeProfileEditorView)[0]!.props as ThemeProfileEditorViewProps;
        expect(view().picker).toBeDefined();
        expect(view().picker!.active).toBe(false);
        await act(async () => { view().picker!.onToggle(); });
        expect(view().picker!.active).toBe(true);
        await act(async () => { view().picker!.onToggle(); view().onViewChange('css'); });
        expect(view().css.surfaces?.some(surface => surface.id === 'composer')).toBe(true);
        const beforeSelection = view().css.value;
        await screen.pressByTestIdAsync('settings-theme-surface-composer');
        const rootOption = 'settings-theme-surface-composer-root-base';
        await vi.waitFor(() => expect(screen.findByTestId(rootOption)).not.toBeNull());
        expect(view().css.value).toBe(beforeSelection);
        await screen.pressByTestIdAsync(rootOption);
        await vi.waitFor(() => expect(view().css.value).toContain('[data-surface="composer"][data-part="root"] {'));
        await flushHookEffects();
        await act(async () => {
            const { prepareThemeCssAsync } = await import('@/theme/css/prepareThemeCss');
            await prepareThemeCssAsync(view().css.value);
        });
        await flushHookEffects();
        expect(view().css.coverage?.total).toBe(1);
    });

    it('inserts a supported selector into an existing CSS draft at phone width', async () => {
        const { JSDOM } = await import('jsdom');
        const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        onTestFinished(() => { dimensions.mockRestore(); vi.unstubAllGlobals(); dom.window.close(); });
        const css = '/* existing draft */';
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [{ ...baseProfile('ocean'), css }] });
        const screen = await renderEditorScreen('ocean', 'css');

        expect(screen.findByTestId('settings-theme-profile-css-surfaces')).not.toBeNull();
        await screen.pressByTestIdAsync('settings-theme-profile-css-surfaces');
        await screen.pressByTestIdAsync('settings-theme-surface-composer');
        const rootOption = 'settings-theme-surface-composer-root-base';
        await vi.waitFor(() => expect(screen.findByTestId(rootOption)).not.toBeNull());
        await screen.pressByTestIdAsync(rootOption);
        await vi.waitFor(() => expect(
            (screen.findAllByType(ThemeProfileEditorView)[0]!.props as ThemeProfileEditorViewProps).css.value,
        ).toContain('[data-surface="composer"][data-part="root"]'));
        await flushHookEffects();

        const draft = (screen.findAllByType(ThemeProfileEditorView)[0]!.props as ThemeProfileEditorViewProps).css.value;
        expect(draft.startsWith(css)).toBe(true);
        expect(draft).toContain('[data-surface="composer"]');
    });

    it('labels an installed Store starting preset by its source', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [{
            ...baseProfile('store-preset'), name: 'Installed palette', source: {
                kind: 'store', contributionId: 'night', provenance: { sourceId: 'openvsx', itemId: 'publisher.palette',
                    format: 'git', sourceUrl: 'https://open-vsx.org', ref: { kind: 'version', version: '1.0' }, importedAt: 1 },
            },
        }] });
        const screen = await renderEditorScreen('new');
        expect(screen.getTextContent()).toContain('Installed palette');
        expect(screen.getTextContent()).toContain('settingsAppearance.themeProfiles.sourceStore');
    });

    it('opens current CSS directly from the theme recovery route', async () => {
        const { JSDOM } = await import('jsdom');
        const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        onTestFinished(() => { vi.unstubAllGlobals(); dom.window.close(); });
        shared.params = { profileId: 'new', from: 'paperLight', view: 'css' };
        const screen = await renderSettingsView(React.createElement(React.Fragment, null, React.createElement(ThemeProfileRuntimeSync), React.createElement(ThemeProfileEditorScreen)), { flushOptions: { cycles: 0 } });
        expect(screen.findByTestId('settings-theme-profile-css')).not.toBeNull();
    });

    it('opens the palette CSS draft on a retained new-theme tab', async () => {
        const { JSDOM } = await import('jsdom');
        const { buildThemeCommands } = await import('@/components/appShell/commandPalette/themeCommands');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        onTestFinished(() => { vi.unstubAllGlobals(); dom.window.close(); });
        const pathname = '/settings/appearance/themes/new';
        const navigation = { push: shared.routerPush, replace: vi.fn(), back: shared.routerBack };
        const body = (path: string) => (
            <DestinationInstanceContext.Provider value={{ tabId: 'theme-preview', pathname, navigation,
                focused: true, visible: true, isFocused: () => true,
                ref: { kind: 'settings', params: { pageId: 'appearance/themes/new', profileId: 'new',
                    ...Object.fromEntries(new URL(path, dom.window.location.href).searchParams) } },
            }}>
                <ThemeProfileRuntimeSync />
                <ThemeProfileEditorScreen />
            </DestinationInstanceContext.Provider>
        );
        const screen = await renderSettingsView(body(`${pathname}?from=paperLight`));
        const editor = () => screen.findAllByType(ThemeProfileEditorView)[0]!.props as ThemeProfileEditorViewProps;
        expect(editor().startFrom?.selectedKey).toBe('paperLight');
        await act(async () => { screen.changeTextByTestId('settings-theme-profile-name', 'Old draft'); });
        const editCss = async (presetId: 'paperLight' | 'premiumLight') => {
            let href = '';
            const command = buildThemeCommands({ entries: [], mode: 'light', undoHandle: null,
                selection: { light: { kind: 'built-in', presetId }, dark: null },
                execute: async () => undefined, push: path => { href = path; },
            }).find(item => item.id === 'theme.editCss');
            await command!.action();
            await screen.update(body(href));
        };

        await editCss('paperLight');
        expect(screen.findByTestId('settings-theme-profile-css')).not.toBeNull();
        expect(editor().details?.name).toBe('Custom theme 1');
        await editCss('premiumLight');
        expect(editor().startFrom?.selectedKey).toBe('premiumLight');
    });

    it('opens palette CSS on a retained saved theme and keeps unsaved edits', async () => {
        const { JSDOM } = await import('jsdom');
        const { buildThemeCommands } = await import('@/components/appShell/commandPalette/themeCommands');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { resolveCompactAppDestinations, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
        const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
        vi.stubGlobal('window', dom.window);
        vi.stubGlobal('document', dom.window.document);
        onTestFinished(() => { vi.unstubAllGlobals(); dom.window.close(); });
        const profile = baseProfile('ocean');
        const parsed = parseThemeProfileDocument(profile);
        if (!parsed.ok) throw new Error(parsed.error);
        const entry = projectThemeLibraryEntry(parsed.document);
        setThemeProfiles({ profiles: [profile], activeProfileIds: { light: profile.id, dark: null } });
        const profileId = getThemePresetSourceReferenceId(entry.reference);
        const pathname = `/settings/appearance/themes/${encodeURIComponent(profileId)}`;
        const tabId = 'saved-theme';
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const target = resolveDestinationRefFromHref(catalog, pathname);
        if (!target) throw new Error(`Missing Theme destination for ${pathname}`);
        let workspace = createWorkspaceState({ id: tabId, target, pinned: false, preview: false });
        let nextId = 0;
        const adapter = createWorkspaceNavigationAdapter({ getState: () => workspace, getCatalog: () => catalog,
            dispatch: action => { workspace = reduceWorkspaceState(workspace, action); },
            transport: { commit: () => {} }, createId: () => `theme-tab:${++nextId}`, onChange: () => {} });
        const navigation = { push: shared.routerPush, replace: vi.fn(), back: shared.routerBack,
            setParams: (values: Parameters<typeof adapter.setParams>[1]) => adapter.setParams(tabId, values) };
        const body = () => (
            <DestinationInstanceContext.Provider value={{ tabId: 'saved-theme', pathname, navigation,
                focused: true, visible: true, isFocused: () => true,
                ref: workspace.tabs[tabId].target,
            }}>
                <ThemeProfileRuntimeSync />
                <ThemeProfileEditorScreen />
            </DestinationInstanceContext.Provider>
        );
        const screen = await renderSettingsView(body());
        expect(screen.findByTestId('settings-theme-profile-css')).toBeNull();
        await act(async () => { screen.changeTextByTestId('settings-theme-profile-name', 'Unsaved ocean'); });

        const command = buildThemeCommands({ entries: [entry], mode: 'light', undoHandle: null,
            selection: { light: entry.reference, dark: null },
            execute: async () => undefined, push: path => { expect(adapter.openHref(path)).toBe(true); },
        }).find(item => item.id === 'theme.editCss');
        await command!.action();
        await screen.update(body());

        expect(screen.findByTestId('settings-theme-profile-css')).not.toBeNull();
        await screen.pressByTestIdAsync('settings-theme-profile-view:colors');
        await screen.update(body());
        expect(screen.findByTestId('settings-theme-profile-name')?.props.value).toBe('Unsaved ocean');

        await command!.action();
        await screen.update(body());
        expect(screen.findByTestId('settings-theme-profile-css')).not.toBeNull();
        await screen.pressByTestIdAsync('settings-theme-profile-view:colors');
        await screen.update(body());
        expect(screen.findByTestId('settings-theme-profile-name')?.props.value).toBe('Unsaved ocean');
    });

    it('retains unsupported presentation through an unrelated edit and deliberate style changes', async () => {
        const raw = { ...baseProfile('862d417f-f6f9-480d-a7c0-82735194d027'), schemaVersion: 2,
            seeds: { canvas: '#101010', accent: '#abcdef', futureTone: 0.4 },
            style: { radius: 'round', fontFamily: 'A Future Font', futureInset: 12 },
            futurePresentation: { texture: 'paper' } };
        const parsed = parseThemeProfileDocument(raw);
        if (!parsed.ok) throw new Error(parsed.error);
        await getSyncSingleton().withThemeProfileLibrary(library => library.save({ document: parsed.document }));
        const screen = await renderEditorScreen(raw.id);
        await act(async () => { screen.changeTextByTestId('settings-theme-profile-name', 'Deliberate rename'); });
        await saveEditor(screen);
        const saved = () => JSON.parse(account.artifacts.readPlainBody(raw.id)!);
        expect(saved()).toMatchObject({ schemaVersion: 2, name: 'Deliberate rename', style: raw.style,
            seeds: raw.seeds, futurePresentation: raw.futurePresentation });
        await screen.pressByTestIdAsync('settings-theme-profile-view:style');
        const choice = BUNDLED_THEME_TYPEFACES[1]!;
        const typefaceMenu = screen.findAllByType(DropdownMenu).find(node =>
            node.props.items?.some((item: { id: string }) => item.id === choice.id));
        expect(typefaceMenu).toBeDefined();
        await act(async () => { await typefaceMenu!.props.onSelect(choice.id); });
        await saveEditor(screen);
        expect(saved().style).toEqual({ ...raw.style, fontFamily: choice.id });
        let clearTypefaceAdmissions = 0;
        await act(async () => {
            const admission = vi.spyOn(ThemeProfileV1Schema, 'safeParse');
            try {
                typefaceMenu!.props.onSelect('');
                clearTypefaceAdmissions = admission.mock.calls.length;
            } finally { admission.mockRestore(); }
        });
        await saveEditor(screen);
        expect(saved().style).toEqual({ radius: 'round', futureInset: 12 });
        const reset = await findHeaderMenuAction(screen, 'reset');
        let resetAdmissions = 0;
        await act(async () => {
            const admission = vi.spyOn(ThemeProfileV1Schema, 'safeParse');
            try {
                void reset!.onSelect();
                resetAdmissions = admission.mock.calls.length;
            } finally { admission.mockRestore(); }
        });
        expect({ clearTypefaceAdmissions, resetAdmissions }).toEqual({ clearTypefaceAdmissions: 1, resetAdmissions: 1 });
        await saveEditor(screen);
        expect(saved().style).toEqual({ futureInset: 12 });
        expect(saved().seeds).toEqual({ futureTone: 0.4 });
        expect(saved().futurePresentation).toEqual(raw.futurePresentation);
    });
    it('saves its addressed draft without another reveal or replacing unrelated arrivals', async () => {
        const edited = baseProfile('ocean', { light: {}, dark: { 'background.canvas': '#123456' } });
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [edited] });
        shared.setRootViewBackgroundColor.mockClear();
        shared.setStatusBarStyle.mockClear();
        const { JSDOM } = await import('jsdom');
        const dom = new JSDOM('', { pretendToBeVisual: true });
        const transition = vi.fn((update: () => void | Promise<void>) => {
            const updateCallbackDone = Promise.resolve(update());
            return { ready: updateCallbackDone, updateCallbackDone, finished: updateCallbackDone, skipTransition: vi.fn() };
        });
        Object.assign(dom.window.document.documentElement, { animate: vi.fn() });
        Object.assign(dom.window.document, { startViewTransition: transition });
        vi.stubGlobal('document', dom.window.document);
        onTestFinished(() => { vi.unstubAllGlobals(); dom.window.close(); });
        const screen = await renderEditorScreen('ocean');
        await act(async () => {
            storage.getState().applyLocalSettings({ themePreference: 'dark', uiFontScale: 1.2 });
            setThemeProfiles({ activeProfileIds: getThemeProfiles().activeProfileIds,
                profiles: [{ ...edited, overrides: { light: {}, dark: { 'background.canvas': '#654321' } } }, baseProfile('arrived-during-transition')] });
        });
        await vi.waitFor(() => expect(getThemeTryOnOwner().read()).not.toBeNull());
        await vi.waitFor(() => expect(transition).toHaveBeenCalled());
        await act(async () => { await Promise.all(transition.mock.results.map(result => result.value.finished)); });
        const previewTransitionCount = transition.mock.calls.length;

        await saveEditor(screen);

        expect(transition).toHaveBeenCalledTimes(previewTransitionCount);
        expect(getThemeProfiles().profiles.map(profile => profile.id)).toEqual(['ocean', 'arrived-during-transition']);
        expect(storage.getState().localSettings).toMatchObject({ themePreference: 'dark', uiFontScale: 1.2 });
        expect(shared.setTheme).toHaveBeenLastCalledWith('dark');
        const darkUpdate = [...shared.updateTheme.mock.calls].reverse().find(([name]) => name === 'dark')?.[1];
        expect(darkUpdate?.(darkTheme).colors.background.canvas).toBe('#123456');
        // Web roots subscribe to the resolved theme; only native uses this imperative adapter.
        expect(shared.setRootViewBackgroundColor).not.toHaveBeenCalled();
        expect(shared.setStatusBarStyle).toHaveBeenLastCalledWith('light', true);
    });
    it('renders token groups for a dark saved asset while the app is dark', async () => {
        storage.getState().applyLocalSettings({ themePreference: 'dark' });
        setThemeProfiles({ activeProfileIds: { light: null, dark: 'ocean' }, profiles: [{ ...baseProfile('ocean'), assetAppearance: 'dark' }] });

        const screen = await renderEditorScreen('ocean');

        expect(screen.findByTestId('settings-theme-profile-editor')).not.toBeNull();
        expect(screen.findByTestId('settings-theme-color-token-dark-background.canvas')).not.toBeNull();
        expect(screen.findRowByTitle('Canvas background')?.props.subtitle).toBe('App, root, screen, and settings-list backdrop color.');
        expect(screen.findRowByTitle('settingsAppearance.themeProfiles.groups.composer')).not.toBeNull();
        expect(screen.findByTestId('settings-theme-editor-mode:dark')).toBeNull();
        expect(screen.findRowByTitle('settingsAppearance.themeProfiles.editorMode')).toBeNull();
    });


    it('keeps an addressed draft through inventory publications and preserves another saved theme', async () => {
        const original = { ...baseProfile('ocean'), name: 'Original ocean' };
        setThemeProfiles({ profiles: [original], activeProfileIds: { light: 'ocean', dark: null } });
        const screen = await renderEditorScreen('ocean');
        await act(async () => { screen.changeTextByTestId('settings-theme-profile-name', 'Unsaved ocean'); });
        const sibling = { ...baseProfile('arrived'), name: 'Arrived theme' };
        await act(async () => {
            setThemeProfiles({ profiles: [{ ...original, name: 'Published ocean' }, sibling],
                activeProfileIds: { light: 'ocean', dark: null } });
        });
        expect(screen.findByTestId('settings-theme-profile-name')?.props.value).toBe('Unsaved ocean');
        await saveEditor(screen);
        expect(getThemeProfiles().profiles.find(profile => profile.id === 'ocean')?.name).toBe('Unsaved ocean');
        expect(getThemeProfiles().profiles.find(profile => profile.id === 'arrived')).toMatchObject(sibling);
    });

    it.each(['artifact', 'built-in'] as const)('keeps unsaved CSS and editor controls through hidden %s source recovery', async (source) => {
        setThemeProfiles({ profiles: [baseProfile('ocean')], activeProfileIds: { light: null, dark: null } });
        shared.params = source === 'artifact' ? { profileId: 'ocean' } : { profileId: 'new', from: 'premiumLight' };
        const surface = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            <ThemeProfileEditorScreen />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderSettingsView(surface(true));
        const view = () => screen.findAllByType(ThemeProfileEditorView)[0]!.props as ThemeProfileEditorViewProps;
        await act(async () => {
            view().details!.onNameChange('Unsaved draft');
            view().colors.onQueryChange('canvas');
            view().css.onChange('[data-happier-surface="app"] { color: red; }');
        });
        const cssResetKey = view().css.resetKey;
        await screen.update(surface(false));
        await act(async () => setThemeProfiles({ profiles: [{ ...baseProfile('ocean'), name: 'Published ocean' }],
            activeProfileIds: { light: 'premiumLight', dark: null } }));
        await screen.update(surface(true));
        expect(view().details?.name).toBe('Unsaved draft');
        expect(view().colors.query).toBe('canvas');
        expect(view().css.value).toBe('[data-happier-surface="app"] { color: red; }');
        expect(view().css.resetKey).toBe(cssResetKey);
    });

    it.each(['artifact', 'built-in'] as const)('waits for presentation before initializing a new draft from a hidden %s source', async (source) => {
        setThemeProfiles({ profiles: [{ ...baseProfile('ocean'), css: '.retained { color: red; }' }],
            activeProfileIds: { light: null, dark: null } });
        shared.params = { profileId: 'new', from: source === 'artifact'
            ? getThemePresetSourceReferenceId({ kind: 'artifact', id: 'ocean' }) : 'premiumLight' };
        const surface = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            <ThemeProfileEditorScreen />
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderSettingsView(surface(false));
        expect(screen.findByTestId('settings-theme-profile-name')).toBeNull();
        await screen.update(surface(true));
        const view = screen.findAllByType(ThemeProfileEditorView)[0]!.props as ThemeProfileEditorViewProps;
        expect(view.details?.name).toBeDefined();
        if (source === 'artifact') expect(view.css.value).toBe('.retained { color: red; }');
    });

    it('publishes edited draft through shared try-on and leaves a newer agent preview on editor exit', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [baseProfile('ocean')] });
        const owner = getThemeTryOnOwner();
        onTestFinished(() => { const current = owner.read(); if (current) owner.revert(current.previewRef); });
        const screen = await renderEditorScreen('ocean');
        await act(async () => {
            screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', '#123456');
        });
        await vi.waitFor(() => expect(owner.read()?.document?.profile.overrides.light['background.canvas']).toBe('#123456'));
        expect(getThemeProfiles().profiles.find(profile => profile.id === 'ocean')?.overrides.light['background.canvas']).toBeUndefined();
        const parsed = parseThemeProfileDocument(baseProfile('agent', { light: {}, dark: { 'background.canvas': '#654321' } }));
        if (!parsed.ok) throw new Error(parsed.error);
        const replacement = owner.begin({ document: parsed.document, mode: 'dark', origin: { kind: 'agent' } });
        await screen.unmount();
        expect(owner.read()).toBe(replacement);
    });

    it('applies draft colors to the live interface preview before save', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [baseProfile('ocean')] });
        const screen = await renderEditorScreen('ocean');
        shared.updateTheme.mockClear();

        await act(async () => {
            screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', '#123456');
        });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 170)); });

        const swatch = screen.findByTestId('settings-theme-color-swatch-light-background.canvas');
        expect(swatch?.props.color).toBeUndefined();
        expect(flattenTestStyle(swatch?.props.style).backgroundColor).toBe('#123456');
        expect(getThemeTryOnOwner().read()?.document?.profile.overrides.light['background.canvas']).toBe('#123456');
    });

    it('opens an addressed retained agent draft without saving it first', async () => {
        const { getThemeTryOnOwner } = await import('@/theme/profiles/themeTryOnRuntime');
        const parsed = parseThemeProfileDocument({ ...baseProfile('agent-draft'), name: 'Agent draft', futurePresentation: { retained: true } });
        if (!parsed.ok) throw new Error('Invalid agent draft');
        const preview = getThemeTryOnOwner().begin({ document: parsed.document, mode: 'dark', origin: { kind: 'agent' } });
        shared.params = { profileId: 'new', previewRef: preview.previewRef };
        const screen = await renderSettingsView(<ThemeProfileEditorScreen />);
        expect(screen.findByTestId('settings-theme-profile-name')?.props.value).toBe('Agent draft');
        expect(getThemeProfiles().profiles).toEqual([]);
        await screen.unmount();
    });

    it.each([
        { origin: 'a saved theme', source: undefined },
        { origin: 'a plugin theme', source: { kind: 'plugin', pluginId: 'acme.themes', contributionId: 'ocean' } as const },
    ])('saves an agent\'s change to $origin as a new theme and leaves the original alone', async ({ source }) => {
        const original = baseProfile('ocean');
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [original] });
        const parsed = parseThemeProfileDocument({ ...original, name: 'Changed by agent', ...(source ? { source } : {}) });
        if (!parsed.ok) throw new Error(parsed.error);
        const preview = getThemeTryOnOwner().begin({ document: parsed.document, mode: 'light', origin: { kind: 'agent' } });
        shared.params = { profileId: 'new', previewRef: preview.previewRef };
        const screen = await renderSettingsView(<ThemeProfileEditorScreen />);
        await saveEditor(screen);
        const { profiles } = getThemeProfiles();
        expect(profiles.map(profile => profile.name)).toEqual([original.name, 'Changed by agent']);
        expect(profiles[0]?.id).toBe('ocean');
        expect(profiles[1]?.id).not.toBe('ocean');
    });

    it('names a new theme started from a built-in after its draft', async () => {
        shared.params = { profileId: 'new', startFrom: 'premiumDark' };
        const screen = await renderSettingsView(<ThemeProfileEditorScreen />);
        await act(async () => { screen.changeTextByTestId('settings-theme-profile-name', 'My night'); });
        expect(screen.findAllByProps({ testID: 'settings-theme-profile-header' }).find((node: any) => node.props.title)?.props.title).toBe('My night');
    });

    it('opens a new unsaved theme draft and saves it as a custom profile', async () => {
        const screen = await renderEditorScreen('new');

        expect(screen.findByTestId('settings-theme-profile-name')).not.toBeNull();
        expect(getThemeProfiles().profiles).toEqual([]);

        await saveEditor(screen);

        const saved = getThemeProfiles();
        expect(saved.profiles).toHaveLength(1);
        expect(saved.activeProfileIds).toEqual({ light: saved.profiles[0]?.id, dark: null });
        expect(saved.profiles[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    });

    it('starts a new draft as the light or dark theme the app is using, and leaves the editor once it is saved and used', async () => {
        storage.getState().applyLocalSettings({ themePreference: 'dark' });
        const screen = await renderEditorScreen('new');
        await saveEditor(screen);

        const saved = getThemeProfiles();
        // "Starts from: Dark" must not save as a light theme just because it has no colors yet.
        expect(saved.profiles[0]).toMatchObject({ assetAppearance: 'dark' });
        expect(saved.activeProfileIds).toEqual({ light: null, dark: saved.profiles[0]?.id });
        expect(shared.routerDismissTo).toHaveBeenCalledWith('/settings/appearance/themes');
    });

    it('keeps the selected asset appearance and switches an explicit opposite appearance mode', async () => {
        const screen = await renderEditorScreen('new');
        await screen.pressByTestIdAsync('settings-theme-profile-asset-appearance:dark');
        expect(storage.getState().localSettings.themePreference).toBe('light');
        await saveEditor(screen);

        const saved = getThemeProfiles().profiles[0] as (ThemeProfileV1 & { assetAppearance?: string }) | undefined;
        expect(saved?.assetAppearance).toBe('dark');
        expect(getThemeProfiles().activeProfileIds).toEqual({ light: null, dark: saved?.id });
        expect(storage.getState().localSettings.themePreference).toBe('dark');
    });

    it('blocks saving when the profile name is invalid', async () => {
        const screen = await renderEditorScreen('new');

        await act(async () => {
            screen.changeTextByTestId('settings-theme-profile-name', '   ');
        });

        expect(screen.findByTestId('settings-theme-profile-name.error')).not.toBeNull();
        expect(screen.findByTestId('settings-theme-profile-save')?.props.disabled).toBe(true);
    });

    it('keeps a saved new-route draft editable in a large library', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: fiftyProfiles().slice(0, -1) });
        const screen = await renderEditorScreen('new');
        await saveEditor(screen);
        expect(getThemeProfiles().profiles, JSON.stringify(vi.mocked(Modal.alert).mock.calls)).toHaveLength(50);
        await act(async () => { screen.changeTextByTestId('settings-theme-profile-name', 'Edited after first save'); });
        expect(screen.findByTestId('settings-theme-profile-limit-error')).toBeNull();
        expect(screen.findByTestId('settings-theme-profile-save')?.props.disabled).toBe(false);
        await saveEditor(screen);
        expect(getThemeProfiles().profiles).toHaveLength(50);
        expect(getThemeProfiles().profiles.some(profile => profile.name === 'Edited after first save')).toBe(true);
    });

    it('saves a new draft beyond the former 50-profile limit', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: fiftyProfiles() });
        const screen = await renderEditorScreen('new');

        expect(screen.findByTestId('settings-theme-profile-save')?.props.disabled).toBe(false);
        await saveEditor(screen);
        expect(getThemeProfiles().profiles).toHaveLength(51);
        expect(getThemeProfiles().activeProfileIds.light).toBe(getThemeProfiles().profiles[50]?.id);
    });

    it('does not offer persisted-theme operations for a new unsaved theme draft', async () => {
        const screen = await renderEditorScreen('new');

        expect(await findHeaderMenuAction(screen, 'reset')).toBeDefined();
        expect(await findHeaderMenuAction(screen, 'deactivate')).toBeUndefined();
        expect(await findHeaderMenuAction(screen, 'delete')).toBeUndefined();
        expect(await findHeaderMenuAction(screen, 'export')).toBeUndefined();
    });

    it('deletes a saved theme that is not in use from the header menu after confirmation', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [baseProfile('ocean')] });
        const screen = await renderEditorScreen('ocean');
        const deleteAction = await findHeaderMenuAction(screen, 'delete');

        await act(async () => {
            await deleteAction!.onSelect();
        });

        expect(shared.modalConfirm).toHaveBeenCalled();
        expect(getThemeProfiles()).toEqual({ activeProfileIds: { light: null, dark: null }, profiles: [] });
        expect(shared.routerBack).toHaveBeenCalled();
    });

    it('deletes the theme in use and returns its mode to the default theme', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: 'ocean' }, profiles: [baseProfile('ocean')] });
        const screen = await renderEditorScreen('ocean');
        const deleteAction = await findHeaderMenuAction(screen, 'delete');

        await act(async () => {
            await deleteAction!.onSelect();
        });

        expect(getThemeProfiles()).toEqual({ activeProfileIds: { light: null, dark: null }, profiles: [] });
    });

    it('preserves a newly selected theme when the delete Action is refused', async () => {
        account.replaceSettings(settingsParse({ actionsSettingsV1: { v: 1,
            actions: { [THEME_ACTION_IDS.delete]: { disabledSurfaces: ['ui'] } },
        } }));
        const profile = baseProfile('ocean');
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [profile] });
        const screen = await renderEditorScreen('ocean');
        const deleteAction = await findHeaderMenuAction(screen, 'delete');
        shared.modalConfirm.mockImplementationOnce(async () => {
            setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [profile] });
            return true;
        });

        await act(async () => { await deleteAction!.onSelect(); });

        expect(getThemeProfiles().activeProfileIds.light).toBe('ocean');
        expect(getThemeProfiles().profiles).toHaveLength(1);
        expect(shared.routerBack).not.toHaveBeenCalled();
    });

    it('names the assigned slot before deletion and leaves the stored reference for base fallback', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: 'ocean' }, profiles: [baseProfile('ocean')] });
        shared.setStatusBarStyle.mockClear();
        const screen = await renderEditorScreen('ocean');
        const deleteAction = await findHeaderMenuAction(screen, 'delete');

        await act(async () => {
            await deleteAction!.onSelect();
        });

        const [, body] = shared.modalConfirm.mock.calls.at(-1) ?? [];
        expect(body).toBe('settingsAppearance.themeProfiles.deleteAssignedThemeBody');
        expect(getThemeProfiles()).toEqual({ activeProfileIds: { light: null, dark: null }, profiles: [] });
        expect(readThemeProfileReferenceSelection(storage.getState().localSettings.themeProfileSelection).dark)
            .toEqual({ kind: 'artifact', id: 'ocean' });
    });

    it.each(['corners', 'CSS', 'accent seed'] as const)('keeps edited %s when cancelling Start from', async (edit) => {
        if (edit === 'CSS') {
            const { JSDOM } = await import('jsdom');
            const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
            // Keep the synthetic Home's existing credential storage when installing the editor DOM.
            Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: globalThis.localStorage });
            vi.stubGlobal('window', dom.window);
            vi.stubGlobal('document', dom.window.document);
            onTestFinished(() => { vi.unstubAllGlobals(); dom.window.close(); });
        }
        shared.modalConfirm.mockResolvedValueOnce(false);
        setThemeProfiles({
            activeProfileIds: { light: null, dark: null },
            profiles: [baseProfile('ocean', { light: { 'background.canvas': '#ABCDEF' }, dark: {} })],
        });
        const screen = await renderEditorScreen('new');
        const view = () => screen.findAllByType(ThemeProfileEditorView)[0]!.props;
        const css = '[data-surface="composer"] { color: red; }';
        if (edit === 'corners') {
            await screen.pressByTestIdAsync('settings-theme-profile-view:style');
            await screen.pressByTestIdAsync('settings-theme-profile-corners:round');
        } else if (edit === 'CSS') {
            await screen.pressByTestIdAsync('settings-theme-profile-view:css');
            await act(async () => { view().css.onChange(css); });
        } else {
            await act(async () => { screen.changeTextByTestId('settings-theme-color-input-seed-accent', '#2468AC'); });
        }

        await screen.pressByTestIdAsync('settings-theme-profile-view:colors');
        await chooseStartFrom(screen, 'ocean');

        expect(shared.modalConfirm).toHaveBeenCalledOnce();
        expect(view().startFrom?.selectedKey).toBe('light');
        if (edit === 'corners') {
            await screen.pressByTestIdAsync('settings-theme-profile-view:style');
            expect(screen.findByTestId('settings-theme-profile-corners:round')?.props.accessibilityState?.selected).toBe(true);
        } else if (edit === 'CSS') {
            await screen.pressByTestIdAsync('settings-theme-profile-view:css');
            expect(view().css.value).toBe(css);
            await saveEditor(screen);
            expect(getThemeProfiles().profiles.at(-1)?.css).toBe(css);
        } else {
            expect(screen.findByTestId('settings-theme-color-input-seed-accent')?.props.value).toBe('#2468AC');
            await screen.pressByTestIdAsync('settings-theme-color-reset-seed-accent');
            await chooseStartFrom(screen, 'ocean');
            expect(shared.modalConfirm).toHaveBeenCalledOnce();
            expect(screen.findByTestId('settings-theme-color-input-light-background.canvas')?.props.value).toBe('#ABCDEF');
        }
    });

    it('keeps the custom preset draft when cancelling Start from after clearing its typeface', async () => {
        const typeface = BUNDLED_THEME_TYPEFACES[1]!;
        setThemeProfiles({
            activeProfileIds: { light: null, dark: null },
            profiles: [
                { ...baseProfile('ocean', { light: { 'background.canvas': '#ABCDEF' }, dark: {} }),
                    style: { radius: 'round', fontFamily: typeface.id } },
                baseProfile('forest', { light: { 'background.canvas': '#234567' }, dark: {} }),
            ],
        });
        const screen = await renderEditorScreen('new');
        await chooseStartFrom(screen, 'ocean');
        await screen.pressByTestIdAsync('settings-theme-profile-view:style');
        const typefaceMenu = () => screen.findAllByType(DropdownMenu).find(node =>
            node.props.items?.some((item: { id: string }) => item.id === typeface.id))!;
        expect(typefaceMenu().props.selectedId).toBe(typeface.id);
        await act(async () => { await typefaceMenu().props.onSelect(''); });

        shared.modalConfirm.mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('settings-theme-profile-view:colors');
        await chooseStartFrom(screen, 'forest');

        expect(shared.modalConfirm).toHaveBeenCalledOnce();
        expect(screen.findByTestId('settings-theme-color-input-light-background.canvas')?.props.value).toBe('#ABCDEF');
        await screen.pressByTestIdAsync('settings-theme-profile-view:style');
        expect(typefaceMenu().props.selectedId).toBe('');
    });

    it('replaces a clean draft from a selected preset without confirmation', async () => {
        setThemeProfiles({
            activeProfileIds: { light: null, dark: null },
            profiles: [baseProfile('ocean', { light: { 'background.canvas': '#ABCDEF' }, dark: {} })],
        });
        const screen = await renderEditorScreen('new');

        await chooseStartFrom(screen, 'ocean');

        expect(shared.modalConfirm).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-theme-color-input-light-background.canvas')?.props.value).toBe('#ABCDEF');
    });

    it('confirms before replacing a dirty draft from another preset', async () => {
        shared.modalConfirm.mockResolvedValueOnce(false);
        setThemeProfiles({
            activeProfileIds: { light: null, dark: null },
            profiles: [baseProfile('ocean', { light: { 'background.canvas': '#ABCDEF' }, dark: {} })],
        });
        const screen = await renderEditorScreen('new');

        await act(async () => {
            screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', '#123456');
        });
        await chooseStartFrom(screen, 'ocean');

        expect(shared.modalConfirm).toHaveBeenCalled();
        expect(screen.findByTestId('settings-theme-color-input-light-background.canvas')?.props.value).toBe('#123456');
    });

    it('keeps invalid color text after leaving Colors and preserves the last valid preview value', async () => {
        const screen = await renderEditorScreen('new');

        await act(async () => {
            screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', '#123456');
            screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', 'hotpink');
        });

        expect(screen.findByTestId('settings-theme-color-error-light-background.canvas')).not.toBeNull();
        expect(flattenTestStyle(screen.findByTestId('settings-theme-color-swatch-light-background.canvas')?.props.style).backgroundColor).toBe('#123456');
        expect(screen.findByTestId('settings-theme-profile-save')?.props.accessibilityState?.disabled).toBe(true);

        await screen.pressByTestIdAsync('settings-theme-profile-view:style');
        await screen.pressByTestIdAsync('settings-theme-profile-view:colors');

        expect(screen.findByTestId('settings-theme-color-input-light-background.canvas')?.props.value).toBe('hotpink');
        expect(screen.findByTestId('settings-theme-color-error-light-background.canvas')).not.toBeNull();
        expect(flattenTestStyle(screen.findByTestId('settings-theme-color-swatch-light-background.canvas')?.props.style).backgroundColor).toBe('#123456');
        await act(async () => { screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', '#654321'); });
        expect(screen.findByTestId('settings-theme-color-error-light-background.canvas')).toBeNull();
        expect(screen.findByTestId('settings-theme-profile-save')?.props.accessibilityState?.disabled).not.toBe(true);

        await act(async () => { screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', ''); });
        expect(screen.findByTestId('settings-theme-color-input-light-background.canvas')?.props.value).toBe('');
        await screen.pressByTestIdAsync('settings-theme-color-reset-light-background.canvas');
        expect(screen.findByTestId('settings-theme-color-error-light-background.canvas')).toBeNull();
        expect(screen.findByTestId('settings-theme-profile-save')?.props.accessibilityState?.disabled).not.toBe(true);
    });

    it('resets a token override to its fallback value', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [baseProfile('ocean', { light: { 'background.canvas': '#123456' }, dark: {} })] });
        const screen = await renderEditorScreen('ocean');

        expect(screen.findAllByTestId('settings-theme-color-reset-light-background.canvas').some((node) => node.props.subtitle || node.props.title)).toBe(false);

        await screen.pressByTestIdAsync('settings-theme-color-reset-light-background.canvas');

        expect(screen.findByTestId('settings-theme-color-reset-light-background.canvas')).toBeNull();
        expect(flattenTestStyle(screen.findByTestId('settings-theme-color-swatch-light-background.canvas')?.props.style).backgroundColor).not.toBe('#123456');
    });

    it('shows low contrast warnings without blocking save controls', async () => {
        setThemeProfiles({
            activeProfileIds: { light: 'ocean', dark: null },
            profiles: [baseProfile('ocean', { light: { 'background.canvas': '#000000', 'text.primary': '#000000' }, dark: {} })],
        });

        const screen = await renderEditorScreen('ocean');

        await vi.waitFor(() => expect(screen.findByTestId('settings-theme-contrast-warning-light-text.primary')).not.toBeNull());
        // The warning names the colour it fails against (owner 11-17: "Low contrast against …"), within its own row.
        const { getThemeProfileTokenDefinition } = await import('@/theme/profiles/themeProfileTokenRegistry');
        const canvas = getThemeProfileTokenDefinition('background.canvas')!;
        const warningText = screen.findByTestId('settings-theme-contrast-warning-light-text.primary')!
            .findAll((node) => typeof node.type === 'string').flatMap((node) => node.children.filter((child) => typeof child === 'string')).join(' ');
        expect(warningText).toContain(canvas.labelKey ? canvas.labelKey : canvas.label);
        expect(screen.findByTestId('settings-theme-color-token-light-text.primary')!
            .findAll((node) => node.props?.testID === 'settings-theme-contrast-warning-light-text.primary').length).toBeGreaterThan(0);
        expect(screen.findByTestId('settings-theme-profile-save')).not.toBeNull();
        expect(await findHeaderMenuAction(screen, 'deactivate')).toBeDefined();
        await screen.pressByTestIdAsync('settings-theme-contrast-fix-light-text.primary');
        expect(screen.findByTestId('settings-theme-contrast-warning-light-text.primary')).toBeNull();
    });

    it('shows and fixes a low-contrast accent against the page seed', async () => {
        setThemeProfiles({
            activeProfileIds: { light: 'ocean', dark: null },
            profiles: [{ ...baseProfile('ocean'), seeds: { canvas: '#F4EFE6', accent: '#EBD9C6' } }],
        });

        const screen = await renderEditorScreen('ocean');

        await vi.waitFor(() => expect(screen.findByTestId('settings-theme-contrast-warning-seed-accent')).not.toBeNull());
        await screen.pressByTestIdAsync('settings-theme-contrast-fix-seed-accent');
        expect(screen.findByTestId('settings-theme-contrast-warning-seed-accent')).toBeNull();
    });

    it('only shows deactivate for the profile that is currently active', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'other', dark: null }, profiles: [baseProfile('ocean'), baseProfile('other')] });
        const screen = await renderEditorScreen('ocean');

        expect(await findHeaderMenuAction(screen, 'deactivate')).toBeUndefined();
    });

    it('deactivates the current profile and leaves the editor to avoid reapplying live preview', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [baseProfile('ocean')] });
        const screen = await renderEditorScreen('ocean');

        const deactivate = await findHeaderMenuAction(screen, 'deactivate');
        await act(async () => {
            await deactivate!.onSelect();
        });

        expect(getThemeProfiles().activeProfileIds).toEqual({ light: null, dark: null });
        expect(shared.routerBack).toHaveBeenCalled();
    });

    it('clears a Dark-only assignment while keeping explicit Light appearance', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: 'ocean' }, profiles: [baseProfile('ocean')] });
        const screen = await renderEditorScreen('ocean');

        const deactivate = await findHeaderMenuAction(screen, 'deactivate');
        await act(async () => { await deactivate!.onSelect(); });

        expect(getThemeProfiles().activeProfileIds.dark).toBeNull();
        expect(storage.getState().localSettings.themePreference).toBe('light');
    });

    it('shows Save and use as busy until one press saves and selects a built-in duplicate', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: 'premiumDark' }, profiles: [] });
        const themes = await renderProfilesScreen();
        const params = { profileId: 'new', from: 'premiumDark' };
        const duplicate = findTileMenuAction(themes, params.from, 'duplicate');
        await act(async () => { await duplicate!.onSelect(); });
        expect(shared.routerPush).toHaveBeenLastCalledWith({
            pathname: '/settings/appearance/themes/[profileId]',
            params,
        });
        expect(getThemeProfiles().profiles).toEqual([]);
        await themes.unmount();

        shared.params = params;
        const screen = await renderSettingsView(<><ThemeProfileRuntimeSync /><ThemeProfileEditorScreen /></>, { flushOptions: { cycles: 0 } });
        await act(async () => {
            screen.changeTextByTestId('settings-theme-color-input-dark-background.canvas', '#193954');
        });

        const createStarted = createDeferred<void>();
        const releaseCreate = createDeferred<void>();
        account.artifacts.afterNextCreate(() => {
            createStarted.resolve();
            return releaseCreate.promise;
        });
        try {
            await screen.pressByTestIdAsync('settings-theme-profile-save');
            await createStarted.promise;
            expect(screen.findByTestId('settings-theme-profile-save')?.props.accessibilityState).toMatchObject({
                busy: true, disabled: true,
            });
            expect(shared.routerDismissTo).not.toHaveBeenCalled();
            expect(getThemeProfiles().activeProfileIds.dark).toBe('premiumDark');
        } finally {
            await act(async () => { releaseCreate.resolve(); });
        }
        await vi.waitFor(() => expect(shared.routerDismissTo).toHaveBeenCalledWith('/settings/appearance/themes'));
        expect(Modal.alert).not.toHaveBeenCalled();
        const saved = getThemeProfiles();
        expect(saved.profiles).toHaveLength(1);
        expect(saved.activeProfileIds).toEqual({ light: null, dark: saved.profiles[0]?.id });
        expect(saved.profiles[0]?.overrides.dark['background.canvas']).toBe('#193954');
    });

    it('keeps the newer CSS and active theme when an open CSS draft conflicts', async () => {
        const profile = { ...baseProfile('ocean'), assetAppearance: 'dark' as const,
            css: '[data-surface="composer"] { color: red; }' };
        const latestCss = '[data-surface="composer"] { color: blue; }';
        const draftCss = '[data-surface="composer"] { color: green; }';
        setThemeProfiles({ profiles: [profile], activeProfileIds: { light: null, dark: 'premiumDark' } });
        const screen = await renderEditorScreen(profile.id);
        const view = () => screen.findAllByType(ThemeProfileEditorView)[0]!.props;
        expect(view().css.value).toBe(profile.css);

        const newer = parseThemeProfileDocument({ ...profile, css: latestCss });
        if (!newer.ok) throw new Error(newer.error);
        await act(async () => {
            await getSyncSingleton().withThemeProfileLibrary(library => library.save({ document: newer.document }));
            view().css.onChange(draftCss);
        });
        expect(getThemeProfiles().profiles[0]?.css).toBe(latestCss);
        expect(view().css.value).toBe(draftCss);

        await screen.pressByTestIdAsync('settings-theme-profile-save');
        await vi.waitFor(() => expect(Boolean(shared.routerDismissTo.mock.calls.length || vi.mocked(Modal.alert).mock.calls.length)).toBe(true));
        expect(getThemeProfiles().profiles[0]?.css).toBe(latestCss);
        expect(getThemeProfiles().activeProfileIds.dark).toBe('premiumDark');
        expect(shared.routerDismissTo).not.toHaveBeenCalled();
        expect(view().css.value).toBe(draftCss);
        const details = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]?.find(button => button.text === 'approvals.technicalDetails');
        expect(details).toBeDefined();
        await act(async () => { details?.onPress?.(); });
        expect(Modal.alert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('version_mismatch'));
    });

    it('previews a saved dark asset temporarily and switches the explicit mode when kept', async () => {
        storage.getState().applyLocalSettings({ themePreference: 'light' });
        setThemeProfiles({
            activeProfileIds: { light: null, dark: null },
            profiles: [baseProfile('noir', { light: {}, dark: { 'background.canvas': '#0B0B0D' } })],
        });
        const screen = await renderEditorScreen('noir');

        await vi.waitFor(() => expect(getThemeTryOnOwner().read()?.mode).toBe('dark'));
        expect(storage.getState().localSettings.themePreference).toBe('light');

        await saveEditor(screen);

        expect(storage.getState().localSettings.themePreference).toBe('dark');
        expect(getThemeProfiles().activeProfileIds).toEqual({ light: null, dark: 'noir' });
    });

    it('treats built-in presets as read-only and cloneable', async () => {
        storage.getState().applyLocalSettings({ themePreference: 'dark' });
        shared.params = { profileId: 'premiumDark' };
        const { ObserveProjectionSubscriptions, count } = observeProjectionSubscriptions();
        const screen = await renderSettingsView(<AppShellPluginUiProjectionValueProvider value={{
            pluginUiProjection: null, pluginBrowserProjection: null, phase: 'current',
            interactionEnabled: true, machineId: null, serverId: null, platform: 'web', accountLifetime: null,
            connectedAccountProjectionRevision: 0, reloadConnectedAccountProjection() {},
            clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {},
        }}>
            <ObserveProjectionSubscriptions />
            <ThemeProfileEditorScreen />
        </AppShellPluginUiProjectionValueProvider>);

        expect(count()).toBe(0);
        expect(screen.findByTestId('settings-theme-profile-save')).toBeNull();
        expect(await findHeaderMenuAction(screen, 'delete')).toBeUndefined();
        expect(await findHeaderMenuAction(screen, 'duplicate')).toBeDefined();
        expect(screen.findByTestId('settings-theme-color-input-dark-background.canvas')?.props.editable).toBe(false);
        expect(screen.findByTestId('settings-theme-color-reset-dark-background.canvas')).toBeNull();
        expect(await findHeaderMenuAction(screen, 'export')).toBeDefined();
    });

    it('duplicates a built-in preset beyond the former 50-profile limit using its translated name', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: fiftyProfiles() });
        const screen = await renderEditorScreen('premiumDark');

        expect(screen.findAllByProps({ testID: 'settings-theme-profile-header' }).find((node: any) => node.props.title)?.props.title).toBe('settingsAppearance.themeProfiles.presets.premiumDark');

        const duplicate = await findHeaderMenuAction(screen, 'duplicate');
        expect(duplicate?.disabled).not.toBe(true);
        await act(async () => {
            await duplicate!.onSelect();
        });

        expect(getThemeProfiles().profiles).toHaveLength(51);
        expect(getThemeProfiles().profiles[50]?.name).toBe('settingsAppearance.themeProfiles.presets.premiumDark copy');
    });
    it('duplicates a maximum-length name and opens the stored copy by its new ID', async () => {
        const profile = { ...baseProfile('ocean'), name: 'A'.repeat(THEME_PROFILE_NAME_MAX_LENGTH) };
        setThemeProfiles({ activeProfileIds: { light: null, dark: null }, profiles: [profile] });
        const screen = await renderEditorScreen(profile.id);
        const duplicate = await findHeaderMenuAction(screen, 'duplicate');
        await act(async () => { await duplicate!.onSelect(); });

        expect(shared.routerPush).toHaveBeenLastCalledWith({
            pathname: '/settings/appearance/themes/[profileId]',
            params: { profileId: expect.any(String) },
        });
        const copyId = shared.routerPush.mock.lastCall?.[0].params.profileId;
        expect(copyId).not.toBe(profile.id);
        await screen.unmount();
        const reopened = await renderEditorScreen(copyId);
        const copyName = 'A'.repeat(THEME_PROFILE_NAME_MAX_LENGTH - ' copy'.length) + ' copy';
        expect(reopened.findByTestId('settings-theme-profile-name')?.props.value).toBe(copyName);
        expect(getThemeProfiles().profiles.find(entry => entry.id === profile.id)?.name).toBe(profile.name);
    });

    it('saves corner shape and a bundled typeface from Style while preserving Appearance preferences', async () => {
        const before = storage.getState().localSettings;
        const screen = await renderEditorScreen('new');

        await screen.pressByTestIdAsync('settings-theme-profile-view:style');
        await screen.pressByTestIdAsync('settings-theme-profile-corners:round');
        const choice = BUNDLED_THEME_TYPEFACES[1]!;
        const typefaceMenu = screen.findAllByType(DropdownMenu).find(node =>
            node.props.items?.some((item: { id: string }) => item.id === choice.id));
        expect(typefaceMenu).toBeDefined();
        await act(async () => { await typefaceMenu!.props.onSelect(choice.id); });
        await saveEditor(screen);

        expect(getThemeProfiles().profiles.at(-1)?.style).toEqual({ radius: 'round', fontFamily: choice.id });
        expect(storage.getState().localSettings.uiFontScale).toBe(before.uiFontScale);
    });

    it('draws the live preview from the draft, not from the theme the app shows', async () => {
        const screen = await renderEditorScreen('new');
        const previewPaints = () => (screen.findByTestId('settings-theme-profile-preview')?.findAll(() => true) ?? [])
            .map((node: any) => node.props?.style)
            .flatMap((style: unknown) => (Array.isArray(style) ? style : [style]))
            .map((style: any) => style?.backgroundColor)
            .filter((color: unknown): color is string => typeof color === 'string');

        expect(previewPaints()).not.toContain('#123456');
        await act(async () => {
            screen.changeTextByTestId('settings-theme-color-input-light-background.canvas', '#123456');
        });
        expect(previewPaints()).toContain('#123456');
    });
});

describe('Theme profile import and export screens', () => {
    it('saves imported CSS to the library without a second question', async () => {
        const profile = { ...baseProfile('css-import'), css: '[data-surface="sidebar"] { border-radius: 12px; }' };
        const screen = await renderImportScreen();
        await act(async () => {
            screen.changeTextByTestId('settings-theme-profile-import-json', exportThemeProfileToJson(profile));
        });
        await submitImport(screen);
        // Import is the person's own choice; only an agent's import of CSS asks first.
        expect(shared.modalConfirm).not.toHaveBeenCalled();
        const saved = Object.values(storage.getState().artifacts).flatMap(artifact => {
            const document = readThemeProfileArtifactDocument(artifact, account.scope)?.document;
            return document ? [document.profile] : [];
        });
        expect(saved).toMatchObject([{ name: profile.name, css: profile.css }]);
    });

    it('imports a copy without overwriting the Artifact identified in its file', async () => {
        const original = baseProfile('9d43780a-16c8-4ebf-84e3-a2ef782ad06f');
        setThemeProfiles({ profiles: [original], activeProfileIds: { light: null, dark: null } });
        expect(getThemeProfiles().profiles.map(profile => profile.id)).toContain(original.id);
        const screen = await renderImportScreen();
        await act(async () => {
            screen.changeTextByTestId('settings-theme-profile-import-json', JSON.stringify({
                kind: 'happier.themeProfile', schemaVersion: 1, profile: { ...original, name: 'Imported copy' },
            }));
        });
        await submitImport(screen);
        expect(shared.modalConfirm).not.toHaveBeenCalled();
        const saved = getThemeProfiles().profiles;
        expect(saved).toHaveLength(2);
        expect(saved.find(profile => profile.id === original.id)?.name).toBe(original.name);
        expect(saved.find(profile => profile.name === 'Imported copy')?.id).not.toBe(original.id);
    });
    it('retains newer presentation through file import, Artifact save and export', async () => {
        const future = { ...baseProfile('future'), schemaVersion: 2,
            seeds: { canvas: '#101010', accent: '#abcdef', futureTone: 0.4 },
            style: { radius: 'round', fontFamily: 'A Future Font', futureInset: 12 },
            futurePresentation: { texture: 'paper' } };
        const screen = await renderImportScreen();
        await act(async () => {
            screen.changeTextByTestId('settings-theme-profile-import-json', JSON.stringify({
                kind: 'happier.themeProfile', schemaVersion: 1, profile: future,
            }));
        });
        await submitImport(screen);
        const saved = Object.values(storage.getState().artifacts).flatMap(row => {
            const document = readThemeProfileArtifactDocument(row, account.scope)?.document;
            return document ? [document] : [];
        });
        expect(saved).toHaveLength(1);
        expect(saved[0]!.raw).toMatchObject({ schemaVersion: 2, seeds: future.seeds,
            style: future.style, futurePresentation: future.futurePresentation });
        shared.params = { profileId: saved[0]!.profile.id };
        const exported = await renderExportScreen();
        await vi.waitFor(() => expect(exported.findByTestId('settings-theme-profile-export-json')).not.toBeNull());
        const file = JSON.parse(exported.findByTestId('settings-theme-profile-export-json')!.props.value);
        expect(file.profile).toMatchObject({ schemaVersion: 2, seeds: future.seeds,
            style: future.style, futurePresentation: future.futurePresentation });
    });

    it('imports pasted valid JSONC as a new profile', async () => {
        const json = `{
            "kind": "happier.themeProfile",
            "schemaVersion": 1,
            "profile": {
                "schemaVersion": 1,
                "id": "shared",
                "name": "Shared",
                "createdAt": "2026-05-12T00:00:00.000Z",
                "updatedAt": "2026-05-12T00:00:00.000Z",
                "base": {
                    "light": "light",
                    "dark": "dark",
                },
                "overrides": {
                    "light": {
                        "background.canvas": "#123456",
                    },
                    "dark": {},
                },
            },
        }`;
        const screen = await renderImportScreen();

        await act(async () => {
            screen.changeTextByTestId('settings-theme-profile-import-json', json);
        });
        await submitImport(screen);

        expect(getThemeProfiles().profiles[0]?.overrides.light['background.canvas']).toBe('#123456');
        expect(shared.routerBack).toHaveBeenCalled();
    });

    it('imports a browser theme with its selected parent through the shared resolver', async () => {
        const child = JSON.stringify({ name: 'Child', type: 'dark', include: './base.json',
            colors: { 'editor.foreground': '#abcdef' } });
        const parent = JSON.stringify({ colors: { 'editor.background': '#112233' } });
        shared.nativePickFiles.mockResolvedValueOnce([
            { kind: 'web', file: new File([child], 'child.json') },
            { kind: 'web', file: new File([parent], 'base.json') },
        ]);
        const screen = await renderImportScreen();
        await screen.pressByTestIdAsync('settings-theme-profile-import-file');
        await vi.waitFor(() => expect(screen.findByTestId('settings-theme-profile-import-json')?.props.value).toBe(child));
        await submitImport(screen);
        expect(getThemeProfiles().profiles[0]?.overrides.dark).toMatchObject({
            'background.canvas': '#112233', 'text.primary': '#abcdef',
        });
    });

    it('imports a theme JSON file picked from disk', async () => {
        const json = exportThemeProfileToJson(baseProfile('shared', { light: { 'background.canvas': '#123456' }, dark: {} }));
        shared.nativePickFiles.mockResolvedValueOnce([{ kind: 'web', file: new File([json], 'theme.json', { type: 'application/json' }) }]);
        const screen = await renderImportScreen();

        await screen.pressByTestIdAsync('settings-theme-profile-import-file');
        await submitImport(screen);

        expect(getThemeProfiles().profiles[0]?.overrides.light['background.canvas']).toBe('#123456');
    });

    it('imports a native theme JSON file through Expo File', async () => {
        const json = JSON.stringify({ include: './base.json', name: 'Child', type: 'light', colors: { 'editor.foreground': '#abcdef' } });
        fs.files.set('file:///picked/base.json', [...new TextEncoder().encode(JSON.stringify({ colors: { 'editor.background': '#123456' } }))]);
        fs.files.set('file:///picked/theme.json', [...new TextEncoder().encode(json)]);
        shared.nativePickFiles.mockResolvedValueOnce([{ kind: 'native', uri: 'file:///picked/theme.json', name: 'theme.json', mimeType: 'application/json' }]);
        const screen = await renderImportScreen();

        await screen.pressByTestIdAsync('settings-theme-profile-import-file');
        await vi.waitFor(() => expect(screen.findByTestId('settings-theme-profile-import-json')?.props.value).toBe(json));
        await submitImport(screen);
        expect(screen.findByTestId('settings-theme-profile-import-json.error')).toBeNull();

        expect(getThemeProfiles().profiles[0]?.overrides.light['background.canvas']).toBe('#123456');
        expect(getThemeProfiles().profiles[0]?.overrides.light['text.primary']).toBe('#abcdef');
    });

    it('reports an unavailable included theme file without importing a partial theme', async () => {
        const json = JSON.stringify({ include: './missing.json', name: 'Child', type: 'light', colors: { 'editor.background': '#123456' } });
        shared.nativePickFiles.mockResolvedValueOnce([{ kind: 'web', file: new File([json], 'child.json', { type: 'application/json' }) }]);
        const screen = await renderImportScreen();

        await screen.pressByTestIdAsync('settings-theme-profile-import-file');
        await submitImport(screen);

        expect(screen.getTextContent()).toContain('./missing.json');
        expect(getThemeProfiles().profiles).toHaveLength(0);
        expect(shared.routerBack).not.toHaveBeenCalled();
    });

    it('shows the supported import formats hint on the import screen', async () => {
        const screen = await renderImportScreen();

        expect(screen.getTextContent()).toContain('Supported formats: Happier theme profile JSON, VS Code theme JSON');
    });

    it('keeps import warnings visible before leaving the import screen', async () => {
        const json = JSON.stringify({
            kind: 'happier.themeProfile',
            schemaVersion: 1,
            profile: baseProfile('shared', { light: { 'unknown.token': '#123456' }, dark: {} }),
        });
        const screen = await renderImportScreen();

        await act(async () => {
            screen.changeTextByTestId('settings-theme-profile-import-json', json);
        });
        await submitImport(screen);

        expect(screen.findByTestId('settings-theme-profile-import-warnings')).not.toBeNull();
        expect(getThemeProfiles().profiles).toHaveLength(1);
        expect(shared.routerBack).not.toHaveBeenCalled();
    });

    it('shows an error for invalid import JSON', async () => {
        const screen = await renderImportScreen();

        await act(async () => {
            screen.changeTextByTestId('settings-theme-profile-import-json', '{not json}');
        });
        await submitImport(screen);

        expect(screen.findByTestId('settings-theme-profile-import-json.error')).not.toBeNull();
        expect(getThemeProfiles().profiles).toHaveLength(0);
    });

    it('exports the selected profile full resolved theme JSON and copies it to the clipboard', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [baseProfile('ocean', { light: { 'background.canvas': '#123456' }, dark: {} })] });
        shared.params = { profileId: 'ocean' };
        const screen = await renderExportScreen();

        const exportTextArea = screen.findByTestId('settings-theme-profile-export-json');
        expect(exportTextArea?.props.value).toContain('happier.themeProfile');
        expect(exportTextArea?.props.value).toContain('text.primary');

        await screen.pressByTestIdAsync('settings-theme-profile-export-copy');

        expect(shared.clipboardSetStringAsync).toHaveBeenCalledWith(expect.stringContaining('happier.themeProfile'));
    });

    it('downloads the selected profile JSON through the platform file handoff', async () => {
        setThemeProfiles({ activeProfileIds: { light: 'ocean', dark: null }, profiles: [baseProfile('ocean', { light: { 'background.canvas': '#123456' }, dark: {} })] });
        shared.params = { profileId: 'ocean' };
        const screen = await renderExportScreen();

        const { Platform, Share } = await import('react-native');
        const previousPlatform = Platform.OS;
        Platform.OS = 'ios';
        const share = vi.spyOn(Share, 'share').mockImplementation(async content => {
            if (!('url' in content) || !content.url) throw new Error('Expected an iOS share URL');
            shared.nativeSharedJson = new TextDecoder().decode(new Uint8Array(fs.files.get(content.url)!));
            await shared.sharingShareAsync(content.url);
            return { action: Share.sharedAction };
        });
        onTestFinished(() => { Platform.OS = previousPlatform; share.mockRestore(); });
        await screen.pressByTestIdAsync('settings-theme-profile-export-download');
        // RoundButton's synchronous onPress does not return the async export promise.
        await vi.waitFor(() => expect(shared.sharingShareAsync).toHaveBeenCalledOnce());
        await flushHookEffects();

        const [exportedUri] = shared.sharingShareAsync.mock.calls.at(-1)!;
        expect(exportedUri).toContain('/happier-downloads/');
        expect(shared.nativeSharedJson).toContain('happier.themeProfile');
        expect(fs.files.size).toBe(0);
    });

    it('does not export an arbitrary custom profile when no profile is selected for export', async () => {
        setThemeProfiles({ activeProfileIds: { light: null, dark: 'premiumDark' }, profiles: [baseProfile('ocean', { light: { 'background.canvas': '#123456' }, dark: {} })] });
        const screen = await renderExportScreen();

        expect(screen.findByTestId('settings-theme-profile-export-json')).toBeNull();
        expect(screen.findByTestId('settings-theme-profile-export-copy')).toBeNull();
    });
});
