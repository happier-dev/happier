import { bridgePackagedHostModules, packaged } from './triageBundledActions.test-support';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

// Expo is the native HTTP leaf; the Account and AppShell use the real availability and settings readers.
vi.mock('expo/fetch', async () => (await import('@/dev/testkit/mocks/expoFetch'))
    .createExpoFetchModuleMock((input, init) => account.home.request(input, init)));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
    .createModalModuleMock({ renderCustomModals: true }).module);

const account = createProviderSettingsAccountHarness();
const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('./projection');
const { resolvePluginUiClientActionRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');
const { BUNDLED_PLUGIN_UI_APP_DECLARATIONS } = await import('./generatedBundledPluginUiArtifacts');
const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
const { storage } = await import('@/sync/domains/state/storage');

it('opens Create task from a saved Home shortcut after the bundled Triage projection arrives', async () => {
    const { JSDOM } = await import('jsdom');
    const { Platform } = await import('react-native');
    const { router } = await import('expo-router');
    const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
    const { PluginAvailabilityActionHttpPathsV1: paths } = await import('@happier-dev/protocol/plugins/availability');
    const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
    const { TRIAGE_TASKS_OPEN_CREATE_ACTION_LOCAL_ID_V1: localId } = await import('../../../../../../../packages/plugins/triage/src/actions/tasksProtocol');
    const declaration = BUNDLED_PLUGIN_UI_APP_DECLARATIONS[0]!;
    const pluginId = declaration.pluginId;
    const commandId = `action:${formatQualifiedPluginActionId({ pluginId, localId })}`;
    const binding = [{ binding: 'Ctrl+Shift+F8' }];

    const dom = new JSDOM('<main>Home</main>', { url: 'https://happier.test/' });
    const previousNavigator = globalThis.navigator;
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const previousPlatform = Platform.OS;
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('navigator', dom.window.navigator);
    vi.stubGlobal('document', dom.window.document);
    Object.assign(Platform, { OS: 'web' });
    const { installBrowserStorageLockBoundary } = await import('@/dev/testkit/harness/browserStorageLockBoundary');
    const restoreLocks = installBrowserStorageLockBoundary();
    onTestFinished(async () => {
        clearPluginAccountAvailabilityProjection();
        await account.reset();
        storage.setState(storage.getInitialState(), true);
        restoreLocks();
        Object.assign(Platform, { OS: previousPlatform });
        vi.stubGlobal('window', previousWindow);
        vi.stubGlobal('navigator', previousNavigator);
        vi.stubGlobal('document', previousDocument);
        dom.window.close();
    });
    await account.restore({ machines: [], currentAccount: true, serverIdentityId: 'srv_triage_shortcut',
        settings: { keyboardShortcutOverridesV1: { [commandId]: binding } },
        features: createRootLayoutFeaturesResponse({ features: { plugins: { enabled: true,
            ui: { enabled: true, reactNativeBundles: { enabled: true } } } } }) });
    await waitForHomeGovernance(() => {
        expect(storage.getState().settings.keyboardShortcutOverridesV1[commandId]).toEqual(binding);
    });

    const census = Promise.withResolvers<void>();
    const intent = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
        availabilityCursor: 1, hostingCapability: { enabled: false }, release: null, packageAssets: [], uiArtifacts: [],
        intent: { pluginId, desiredVersion: null, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: declaration.collectionContracts, revision: 'home-shortcut' },
    });
    account.home.answer(account.serverId, `POST ${paths['account.plugins.availability.materializations.read']}`, {
        body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
    });
    account.home.answer(account.serverId, `POST ${paths['account.plugins.availability.intents.list']}`, {
        select: async () => {
            await census.promise;
            return { body: { availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [], intentReads: [{ pluginId, response: intent }] } };
        },
    });
    account.home.answer(account.serverId, `POST ${paths['account.plugins.availability.intent.read']}`, { body: intent });
    await bridgePackagedHostModules([...packaged.hostModules]);

    const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
    const Wrapper = await createMountedCurrentUiContextWrapper({
        withAppShellActions: true, withCurrentUiActionPort: false, withModalProvider: true,
    });
    const push = vi.mocked(router.push);
    push.mockClear();

    const screen = await renderScreen(
        <CommandPaletteProvider><main>Home</main></CommandPaletteProvider>,
        { wrapper: Wrapper },
    );
    try {
        const { scope } = captureActiveServerAccountScopeLifetime()!;
        const readAction = () => readCurrentAppShellPluginUiProjection()?.actionsById[`${pluginId}/${localId}`];
        expect(readAction()).toBeUndefined();
        const availability = readPluginAccountAvailability(scope);
        await act(async () => { census.resolve(); });
        await waitForHomeGovernance(() => {
            expect(availability.readCurrentAccountExecution(pluginId)).not.toMatchObject({
                kind: 'unavailable', code: 'account_availability_not_loaded',
            });
        });
        const pressShortcut = async () => {
            const press = new dom.window.KeyboardEvent('keydown', {
                key: 'F8', code: 'F8', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
            });
            await act(async () => { dom.window.document.body.dispatchEvent(press); });
            return press.defaultPrevented;
        };
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            const action = readAction();
            const selection = availability.readCurrentAccountExecution(pluginId);
            const state = selection.kind === 'unavailable' ? selection.code : selection.kind;
            expect(action && resolvePluginUiClientActionRegistration({ action, platform: 'web' }),
                `the Home shortcut requires the bundled Action to be published and registered (Account declaration: ${state})`).toBeTruthy();
        });

        expect(await pressShortcut()).toBe(true);
        await waitForHomeGovernance(() => {
            expect(push).toHaveBeenCalledWith('/plugins/happier.triage/tasks/tasks%2Cmine');
        });
    } finally {
        census.resolve();
        await screen.unmount();
    }
});
