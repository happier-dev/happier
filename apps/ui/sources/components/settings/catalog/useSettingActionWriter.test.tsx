import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse, type Settings } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { PROMPTS_CONTEXT_SETTINGS } from '@/components/settings/prompts/context/promptsContextSettings';
import { useSettingActionWriter } from './useSettingActionWriter';
import { buildCollectionColumnReorderBinding, useCollectionColumns } from '@/components/ui/lists/collection/useCollectionColumns';
import { useMachineSummarySetting } from '@/components/machines/summary/useMachineSummarySetting';
import { useMachinesIndexView } from '@/components/settings/machines/machinesIndexSettings';
import { useMachineStorageViewSetting } from '@/components/machines/storage/useMachineStorageViewSetting';
import { machineStorageViewKey, readMachineStorageViewSetting, writeMachineStorageViewSetting } from '@/sync/domains/machines/storage/machineStorageViewState';
import { createMachineFixture, flushHookEffects, pressTestInstanceAsync, renderHook } from '@/dev/testkit';
import { holdNativeConfirmation as holdConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { CollectionColumnPreferencesSchema } from '@happier-dev/protocol/actions/settings/collectionColumnSettingBinding';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { SettingsDeclarationValueV1Schema } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { useApplyLocalSettings, useApplySettings } from '@/sync/store/settingsWriters';
import { useLocalSettingMutable, useSettingMutable } from '@/sync/store/hooks';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { useApplyThemeSelection } from '@/components/settings/appearance/useApplyThemeSelection';
import { DEFAULT_THEME_PROFILES_LOCAL_STATE } from '@/theme/profiles/themeProfilePersistence';
import { getCurrentAuth, setCurrentAuth } from '@/auth/context/currentAuth';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { useVoiceSettingsMutable } from '@/voice/settings/useVoiceSettingsMutable';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { readDirectConnectionsEnabled } from '@happier-dev/protocol/account/settings/peerMediationPreferencesV1';
import { usePaneArrangement } from '@/components/appShell/panes/arrangement/usePaneArrangement';
import { publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { Slider } from '@/components/ui/forms/Slider';
import { useSettingPreview } from '@/sync/store/settingsPreview';
import { useGlassMaterialSettings } from '@/components/ui/glass/useGlassMaterialSettings';
import { useSetting, useSettingsSelector } from '@/sync/store/settingsReadHooks';

const routerPush = vi.hoisted(() => vi.fn());
const routeParams = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const native = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { get OS() { return native.os; } },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
// Status-bar application is a native platform effect; theme selection and persistence stay real.
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: vi.fn() }));
vi.mock('reanimated-color-picker', async () =>
    (await import('@/dev/testkit/mocks/reanimatedColorPicker')).createReanimatedColorPickerMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/settings/machines', params: () => routeParams.current, router: { push: routerPush },
}).module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...original, createFrontDoorActionExecute:
        (await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary')).createFrontDoorActionExecuteForVitest(original) };
});
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
// Load the real screen after transport installation, before a control interaction's deadline.
const { AllMachinesIndex } = await import('@/components/machines/index/AllMachinesIndex');
const { NewSessionWizardSettingsView } = await import('@/components/settings/session/NewSessionWizardSettingsView');
const { AccountDirectConnectionsSection } = await import('@/components/settings/connections/DirectConnectionSettings');
const { SessionComposerSettingsView } = await import('@/components/settings/session/SessionComposerSettingsView');
const { PluginUpdateReviewSettingsEntry } = await import('@/components/settings/plugins/PluginUpdateReviewSettingsEntry');
const { ConnectedServicesIndexView } = await import('@/components/settings/connectedServices/index/ConnectedServicesIndexView');
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const originalState = storage.getState();
let previousAuth: ReturnType<typeof getCurrentAuth>;
beforeEach(() => { previousAuth = getCurrentAuth(); });
afterEach(() => { standardCleanup(); setCurrentAuth(previousAuth); storage.setState(originalState, true); routeParams.current = {}; native.os = 'web'; });

describe('declared setting Action writer', () => {
    it.each(['greeting', 'memory'] as const)('keeps the %s Settings author quiet after confirmation Cancel', async control => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
        }) });
        try {
            const { VoiceGreetingItem } = await import('@/voice/settings/panels/VoiceGreetingItem');
            const { AccountMemoryDefaultsSection } = await import('@/components/settings/prompts/context/AccountMemoryDefaultsSection');
            const screen = await renderScreen(control === 'greeting' ? <VoiceGreetingItem value="off" /> : <AccountMemoryDefaultsSection />);
            vi.mocked(Modal.alert).mockClear();
            vi.mocked(Modal.confirm).mockClear();
            vi.mocked(Modal.confirm).mockResolvedValue(false);
            await act(async () => {
                if (control === 'greeting') {
                    await screen.tree.findAll(node => node.props?.testIDPrefix === 'settings.voice.greeting'
                        && typeof node.props.onChange === 'function')[0]!.props.onChange('immediate');
                } else {
                    await screen.findByTestId('context.memoryDefaults.sessions.switch')!.props.onValueChange(true);
                }
            });
            expect(Modal.confirm).toHaveBeenCalled();
            expect(Modal.alert).not.toHaveBeenCalled();
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('keeps a cancelled Local voice confirmation quiet and leaves the preference Off', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            voice: { providerId: null },
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
        }) });
        try {
            const hook = await renderHook(() => ({ voice: useVoiceSettingsMutable(), write: useSettingActionWriter() }));
            vi.mocked(Modal.alert).mockClear();
            vi.mocked(Modal.confirm).mockClear();
            vi.mocked(Modal.confirm).mockResolvedValue(false);
            await act(async () => {
                const [voice, setVoice] = hook.getCurrent().voice;
                setVoice({ ...voice, providerId: 'local_conversation' });
                await flushHookEffects({ cycles: 2, turns: 2 });
            });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalled());
            expect(Modal.alert).not.toHaveBeenCalled();
            expect(account.persistedSettings.voice.providerId).toBeNull();
            expect(storage.getState().settings.voice.providerId).toBeNull();
            expect(account.settingsWrites).toEqual([]);
            // The declared writer must preserve the same typed person refusal.
            await act(async () => {
                expect(await hook.getCurrent().write(PROMPTS_CONTEXT_SETTINGS.settings.memoryUseInNewSessions, true))
                    .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            });
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            account.setRejectSettingsWrites(true);
            await act(async () => {
                const [voice, setVoice] = hook.getCurrent().voice;
                setVoice({ ...voice, providerId: 'local_conversation' });
                await flushHookEffects({ cycles: 2, turns: 2 });
            });
            await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalled());
            expect(account.persistedSettings.voice.providerId).toBeNull();
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('opens the Credentials pool linked from a Session and loads its saved definition', async () => {
        const group = { service: { pluginId: 'test.provider', localId: 'work' }, groupId: 'accounts' };
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            multiProviderPoolsV1: [
                { id: 'personal', label: 'Personal routes', legs: [{ group }], models: [] },
                { id: 'work', label: 'Work routes', legs: [{ group }], models: [] },
            ],
            defaultMultiProviderPoolIdV1: 'personal',
        }) });
        try {
            routeParams.current = { poolId: 'work' };
            const { WorkspaceRouteBody } = await import('@/app/(app)/settings/connected-services/pools');
            const { AuthProvider } = await import('@/auth/context/AuthContext');
            const screen = await renderScreen(<AuthProvider initialCredentials={account.credentials}><WorkspaceRouteBody /></AuthProvider>);
            await waitForHomeGovernance(() => expect(screen.findByTestId('multi-provider-pool:name')?.props.value).toBe('Work routes'));
            await waitForHomeGovernance(() => expect(screen.findByTestId('multi-provider-pool:default-switch'), screen.getTextContent()).not.toBeNull());
        } finally {
            await account.dispose();
        }
    });

    it('reflects an agent’s selected public Services column and scoped reset in the mounted list', async () => {
        const sibling = { orderedIds: ['state'], placements: {} };
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            collectionColumnPreferencesV1: { sibling },
        }) });
        try {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const { DeploymentEnvironmentRows, SERVICES_APPS_COLLECTION_ID } = await import('@/components/projects/deployments/DeploymentEnvironmentRows');
            const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
            const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
            const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui/declarationProjection');
            const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
            const { createServiceColumnSource } = await import('../../../../../../packages/plugin-sdk/fixtures/external-targeted-packages/list-extension-source');
            const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
            const manifest = PluginManifestV2Schema.parse(createServiceColumnSource().manifest);
            const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined, {
                id: manifest.id, displayName: resolvePluginLocalizedStringV2Text(manifest.displayName), version: manifest.version, enabled: true,
                source: { kind: 'bundled', locator: manifest.id },
            });
            const { serverId } = account.scope;
            const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
                pluginUiProjection: projection, accountLifetime: null, pluginBrowserProjection: null,
                phase: 'current', interactionEnabled: false, serverId, machineId: null, platform: 'web',
                clientExecutableActivation: { status: 'ready' }, reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
            }}>
                <DeploymentEnvironmentRows testID="agent-column-services" accessibilityLabel="Services" serverId={serverId}
                    lifetime={null} columns={{ collectionId: SERVICES_APPS_COLLECTION_ID }} items={[{
                        environment: createDeploymentEnvironmentHeaderV1({ id: 'production', serverId }),
                        title: 'Production',
                    }]} />
            </AppShellPluginUiProjectionValueProvider>);
            const executor = createDefaultActionExecutor();
            const agent = { surface: 'agent', authority: 'account_automation', serverId } as const;
            const anchor = 'appearance.collectionColumns';
            const fieldId = `${manifest.id}/requests`;
            const cell = () => screen.findByTestId(`agent-column-services.row.production:column:${fieldId}`);
            expect(cell()).toBeNull();
            const preferences = { orderedIds: [fieldId], placements: { [fieldId]: 'pinned' } };
            await act(async () => {
                expect(await executor.execute('settings.set', { anchor, value: { collectionId: SERVICES_APPS_COLLECTION_ID, preferences } }, agent))
                    .toMatchObject({ ok: true });
            });
            expect(cell()).not.toBeNull();
            expect(await executor.execute('settings.get', { anchor }, agent)).toMatchObject({
                ok: true, result: { value: { sibling, [SERVICES_APPS_COLLECTION_ID]: preferences } },
            });
            await act(async () => {
                expect(await executor.execute('settings.set', { anchor, value: { collectionId: SERVICES_APPS_COLLECTION_ID, preferences: null } }, agent))
                    .toMatchObject({ ok: true });
            });
            expect(cell()).toBeNull();
            expect(account.persistedSettings.collectionColumnPreferencesV1).toEqual({ sibling });
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('keeps both column choices when two switches change before React renders again', async () => {
        const account = await createSecretSettingsTestHarness();
        const collectionId = 'happier.services.apps';
        const columns = [
            { id: 'name', title: 'Name', primary: true },
            { id: 'usage', title: 'Usage', defaultHidden: true },
            { id: 'startedBy', title: 'Started by', defaultHidden: true },
        ];
        const hook = await renderHook(() => useCollectionColumns(collectionId, columns));
        try {
            const { setVisible } = hook.getCurrent();
            await act(async () => {
                const first = setVisible('usage', true);
                const second = setVisible('startedBy', true);
                expect(await Promise.all([first, second])).toEqual([true, true]);
            });
            expect(hook.getCurrent().visibleIds).toEqual(['name', 'usage', 'startedBy']);
            const persisted = CollectionColumnPreferencesSchema.parse(account.persistedSettings.collectionColumnPreferencesV1[collectionId]);
            expect(persisted.placements).toEqual({ usage: 'pinned', startedBy: 'pinned' });
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('presents failed column writes and withdraws their preview without losing saved choices', async () => {
        const account = await createSecretSettingsTestHarness();
        const columns = [{ id: 'name', title: 'Name', primary: true }, { id: 'state', title: 'State' }];
        const hook = await renderHook(() => useCollectionColumns('happier.services.apps', columns));
        try {
            await act(async () => { expect(await hook.getCurrent().setVisible('state', false)).toBe(true); });
            expect(hook.getCurrent().visibleIds).toEqual(['name']);
            account.setRejectSettingsWrites(true);
            vi.mocked(Modal.alert).mockClear();
            await act(async () => { expect(await hook.getCurrent().reset()).toBe(false); });
            expect(Modal.alert).toHaveBeenCalled();
            expect(hook.getCurrent().visibleIds).toEqual(['name']);
            expect(account.persistedSettings.collectionColumnPreferencesV1['happier.services.apps']).toMatchObject({ placements: { state: 'hidden' } });
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('can reset the stored Services override after its only plugin column retires', async () => {
        const collectionId = 'happier.services.apps';
        const retired = { orderedIds: ['retired.plugin/requests'], placements: { 'retired.plugin/requests': 'pinned' } };
        const sibling = { orderedIds: ['state'], placements: { state: 'hidden' } };
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            collectionColumnPreferencesV1: { [collectionId]: retired, sibling },
        }) });
        const columns = [{ id: 'name', title: 'Name', primary: true }, { id: 'state', title: 'State' }];
        const hook = await renderHook(() => useCollectionColumns(collectionId, columns));
        try {
            expect(hook.getCurrent().visibleIds).toEqual(['name', 'state']);
            expect(hook.getCurrent().hasOverride).toBe(true);
            await act(async () => { expect(await hook.getCurrent().reset()).toBe(true); });
            expect(hook.getCurrent().hasOverride).toBe(false);
            expect(account.persistedSettings.collectionColumnPreferencesV1).toEqual({ sibling });
        } finally { standardCleanup(); await account.dispose(); }
    });
    it.each([false, true])('commits a person’s column choices directly without creating an Inbox approval (configured Ask=%s)', async ask => {
        const sibling = { orderedIds: [], placements: { state: 'hidden' } };
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            collectionColumnPreferencesV1: { sibling },
            ...(ask ? { actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } } } : {}),
        }) });
        const columns = [{ id: 'name', title: 'Name', primary: true }, { id: 'runsOn', title: 'Runs on' }, { id: 'state', title: 'State' }];
        const collectionId = 'happier.services.apps';
        const hook = await renderHook(() => useCollectionColumns(collectionId, columns));
        vi.mocked(Modal.confirm).mockClear();
        try {
            const reorder = buildCollectionColumnReorderBinding({ collectionId, scope: null, controller: hook.getCurrent() });
            const move = reorder.resolve('state', { anchorId: 'runsOn', placement: 'before' });
            if (move.status !== 'allowed') throw new Error('Expected the visible reorder to be admitted');
            await act(async () => { expect(await reorder.execute(move.effect)).toMatchObject({ status: 'applied' }); });
            expect(hook.getCurrent().visibleIds).toEqual(['name', 'state', 'runsOn']);
            let result: boolean | undefined;
            await act(async () => { void hook.getCurrent().setVisible('runsOn', false).then(value => { result = value; }); });
            await vi.waitFor(() => expect(account.settingsWrites).toHaveLength(2));
            await vi.waitFor(() => expect(result).toBe(true));
            expect(hook.getCurrent().visibleIds).toEqual(['name', 'state']);
            expect(hook.getCurrent().preferences.orderedIds).toEqual(['state', 'runsOn']);
            await act(async () => { expect(await hook.getCurrent().reset()).toBe(true); });
            expect(account.settingsWrites).toHaveLength(3);
            expect(account.persistedSettings.collectionColumnPreferencesV1).toEqual({ sibling });
            expect(hook.getCurrent().visibleIds).toEqual(['name', 'runsOn', 'state']);
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
            })); });
            await act(async () => { expect(await hook.getCurrent().setVisible('runsOn', false)).toBe(false); });
            expect(account.settingsWrites).toHaveLength(3);
            expect(hook.getCurrent().visibleIds).toEqual(['name', 'runsOn', 'state']);
            expect(Modal.confirm).not.toHaveBeenCalled();
            expect(account.artifacts.list()).toHaveLength(0);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('retains an agent caller restriction through the declared setting writer', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            usageCoachPreferencesV1: { v: 1, disabledChecks: [], modelSuggestion: 'complete_only' },
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['agent'] } },
                approvalWaivedSurfaces: { 'settings.set': ['ui', 'agent'] } },
        }) });
        function PreferenceCommand() {
            const feedback = useSettingActionFeedback();
            useCurrentUiContextLocalCommands([{ key: 'write', title: 'Change Coach preference',
                invoke: (_input, _context, invocation) => feedback.setSetting({ anchor: 'usage.coachPreferences' },
                    { v: 1, disabledChecks: [], modelSuggestion: 'off' }, { invocation }) }]);
            return null;
        }
        await renderMountedCurrentUiContext(<PreferenceCommand />);
        try {
            const read = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'agent' } });
            if (!read.ok) throw new Error(read.errorCode);
            const command = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(row => row.title === 'Change Coach preference');
            expect(command).toBeDefined();
            await act(async () => { await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
                input: { commandId: command!.id }, context: { surface: 'agent' } }); });
            expect(account.settingsWrites).toHaveLength(0);
            expect(storage.getState().settings.usageCoachPreferencesV1.modelSuggestion).toBe('complete_only');
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('presents a rejected Look choice with its actionable typed reason through independent feedback authors', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        }) });
        const feedback = await renderHook(useSettingActionFeedback);
        const declared = await renderHook(() => useSettingActionFeedback().setSetting);
        try {
            for (const write of [feedback.getCurrent().setSetting, declared.getCurrent()]) {
                vi.mocked(Modal.alert).mockClear();
                await act(async () => { expect(await write({ anchor: 'appearance.atmosphereShowOn' }, ['unsupported-place'])).toBe(false); });
                expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settings.writeValueRefused');
                expect(account.settingsWrites).toHaveLength(0);
            }
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('keeps the searchable plugin update preference writable without a Machine and quiet for unrelated settings', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            pluginUpdateReviewModeV1: 'confirmAccessChanges',
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        }) });
        let commits = 0;
        try {
            const screen = await renderScreen(<React.Profiler id="plugin-update-preference" onRender={() => { commits += 1; }}>
                <PluginUpdateReviewSettingsEntry />
            </React.Profiler>);
            expect(screen.tree.findAll(node => node.props.setting?.anchor === 'plugins.updateReview').length).toBeGreaterThan(0);
            expect(storage.getState().machines).toEqual({});
            const control = screen.findAll(node => node.props.testID === 'settings.plugins.updateReview'
                && typeof node.props.onChange === 'function')[0]!;
            await act(async () => { control.props.onChange('autoApply'); });
            await vi.waitFor(() => expect(storage.getState().settings.pluginUpdateReviewModeV1).toBe('autoApply'));
            await flushHookEffects();
            commits = 0;
            await act(async () => { account.replaceSettings(settingsParse({ ...storage.getState().settings,
                mcpServersStrictMode: !storage.getState().settings.mcpServersStrictMode,
            })); });
            expect(commits).toBe(0);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('admits the side-rail opt-out through the declared device setting without an Account write', async () => {
        native.os = 'ios';
        const baseline = settingsParse({ actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } });
        const account = await createSecretSettingsTestHarness({ settings: baseline });
        try {
            const hook = await renderHook(() => useSettingActionWriter());
            const write = (value: boolean) => hook.getCurrent()({ anchor: 'appearance.systemTabBar' }, value);
            await act(async () => { expect(await write(false)).toMatchObject({ ok: false }); });
            await act(async () => { account.replaceSettings(settingsParse({ ...baseline,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            await act(async () => { expect(await write(false)).toMatchObject({ ok: true }); });
            expect(storage.getState().localSettings).toMatchObject({ systemTabBarEnabled: false });
            await act(async () => { expect(await write(true)).toMatchObject({ ok: true }); });
            expect(storage.getState().localSettings).toMatchObject({ systemTabBarEnabled: true });
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('previews a long slider drag live and persists exactly once through the real Settings Action writer', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ glassTintIntensity: 50,
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        }) });
        let preview: number | undefined;
        let unrelatedRenders = 0;
        function UnrelatedPreference() {
            useSetting('showFlavorIcons'); useSettingsSelector(settings => settings.showFlavorIcons, ["showFlavorIcons"]);
            unrelatedRenders++; return null;
        }
        function Control() {
            const write = useSettingActionWriter();
            const previewTint = useSettingPreview('glassTintIntensity');
            const settings = useGlassMaterialSettings();
            return <Slider testID="gesture" value={settings.glassTintIntensity ?? 50} min={0} max={100} step={1}
                onValuePreview={(value: number | undefined) => { preview = value; previewTint(value); }}
                onValueChange={next => { void write({ anchor: 'appearance.glassTint' }, next); }} />;
        }
        try {
            const screen = await renderScreen(<><Control /><UnrelatedPreference /></>);
            const initialUnrelatedRenders = unrelatedRenders;
            const track = screen.findByTestId('gesture-track')!;
            await act(async () => {
                track.props.onLayout({ nativeEvent: { layout: { width: 100, height: 40, x: 0, y: 0 } } });
                track.props.onResponderGrant({ nativeEvent: { locationX: 10, pageX: 210 } });
            });
            for (let x = 11; x <= 80; x++) {
                await act(async () => { track.props.onResponderMove({ nativeEvent: { pageX: 200 + x } }); });
            }
            expect(account.settingsWrites).toHaveLength(0);
            expect(storage.getState().settings.glassTintIntensity).toBe(50);
            expect(preview).toBe(80);
            expect(screen.findByTestId('gesture')!.props.accessibilityValue.now).toBe(80);
            expect(unrelatedRenders).toBe(initialUnrelatedRenders);
            await act(async () => { track.props.onResponderRelease(); });
            await vi.waitFor(() => expect(account.settingsWrites).toHaveLength(1));
            expect(account.persistedSettings.glassTintIntensity).toBe(80);
            expect(preview).toBeUndefined();
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('withdraws gesture drafts on unmount and keeps an old Account draft out of the next Account', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ glassTintIntensity: 50 }) });
        let previewTint: ReturnType<typeof useSettingPreview<'glassTintIntensity'>> | undefined;
        let shown = 0;
        function Draft() { previewTint = useSettingPreview('glassTintIntensity'); return null; }
        function Reader() { shown = useSetting('glassTintIntensity'); return null; }
        try {
            const screen = await renderScreen(<><Draft /><Reader /></>);
            await act(async () => { previewTint!(80); });
            expect(shown).toBe(80);
            expect(storage.getState().settings.glassTintIntensity).toBe(50);
            const previousPreview = previewTint!;
            await act(async () => { storage.setState({ settingsScope: { ...account.scope, accountId: 'other-account' } }); });
            expect(shown).toBe(50);
            await act(async () => { previousPreview(90); });
            expect(shown).toBe(50);
            await screen.update(<Reader />);
            expect(shown).toBe(50);
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('keeps pane arrangement working while the same Account runtime goes away and returns', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const scope = storage.getState().settingsScope;
        storage.setState({ localSettings: { ...storage.getState().localSettings, paneArrangement: 'session' } });
        publishAppliedActiveServerRuntimeAvailability(false);
        const probe = await renderHook(usePaneArrangement);
        try {
            await act(async () => { probe.getCurrent().toggle(); });
            await vi.waitFor(() => expect(storage.getState().localSettings.paneArrangement).toBe('editor'));
            await act(async () => { publishAppliedActiveServerRuntimeAvailability(true); });
            expect(storage.getState().settingsScope).toBe(scope);
            await act(async () => { probe.getCurrent().toggle(); });
            await vi.waitFor(() => expect(storage.getState().localSettings.paneArrangement).toBe('session'));
            await act(async () => { publishAppliedActiveServerRuntimeAvailability(false); });
            await act(async () => { probe.getCurrent().toggle(); });
            await vi.waitFor(() => expect(storage.getState().localSettings.paneArrangement).toBe('editor'));
        } finally {
            standardCleanup();
            publishAppliedActiveServerRuntimeAvailability(true);
            await account.dispose();
        }
    });
    it('lets a person switch the Home connection back after that choice withdrew the Account runtime', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        storage.getState().applyLocalSettings({ homeApplicationCarrierEligibility: 'standard_only' });
        const writer = await renderHook(() => useSettingActionWriter());
        try {
            await act(async () => { publishAppliedActiveServerRuntimeAvailability(false); });
            await act(async () => {
                expect(await writer.getCurrent()({ anchor: 'servers.standardOnly' }, false)).toMatchObject({ ok: true });
            });
            expect(storage.getState().localSettings.homeApplicationCarrierEligibility).toBe('automatic');
            // An Account preference still needs its Account.
            await act(async () => {
                expect(await writer.getCurrent()({ anchor: 'transcript.showToolCalls' }, false)).toMatchObject({ ok: false });
            });
            expect(account.settingsWrites).toEqual([]);
        } finally {
            standardCleanup();
            publishAppliedActiveServerRuntimeAvailability(true);
            await account.dispose();
        }
    });
    it('admits pane arrangement through the declared Settings Action before changing local layout', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        storage.setState({ localSettings: { ...storage.getState().localSettings, paneArrangement: 'session' } });
        const probe = await renderHook(usePaneArrangement);
        try {
            await act(async () => { probe.getCurrent().setArrangement('editor'); });
            expect(storage.getState().localSettings.paneArrangement).toBe('session');
            expect(probe.getCurrent().arrangement).toBe('session');
            await act(async () => { account.replaceSettings(settingsParse({
                ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            await act(async () => { probe.getCurrent().setArrangement('editor'); });
            await vi.waitFor(() => expect(storage.getState().localSettings.paneArrangement).toBe('editor'));
            expect(probe.getCurrent().arrangement).toBe('editor');
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('admits the mounted compound terminal host choice under Off, Ask and Allowed', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            sessionTerminalHost: 'none', sessionUseTmux: false,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        const { SessionRuntimeSettingsView } = await import('@/components/settings/session/SessionRuntimeSettingsView');
        try {
            const screen = await renderScreen(<SessionRuntimeSettingsView />);
            const choose = () => screen.tree.findAll(node => node.props?.testID === 'settings-session-terminal-host-item'
                && typeof node.props?.onChange === 'function')[0]!.props.onChange('tmux');
            await act(async () => { choose(); });
            expect(storage.getState().settings).toMatchObject({ sessionTerminalHost: 'none', sessionUseTmux: false });
            expect(account.persistedSettings).toMatchObject({ sessionTerminalHost: 'none', sessionUseTmux: false });
            expect(account.settingsWrites).toEqual([]);
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
            })); });
            const confirmation = holdConfirmation();
            await act(async () => { choose(); });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
            expect(account.persistedSettings).toMatchObject({ sessionTerminalHost: 'none', sessionUseTmux: false });
            confirmation.settle(true);
            await vi.waitFor(() => expect(account.persistedSettings).toMatchObject({ sessionTerminalHost: 'tmux', sessionUseTmux: true }));
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            await act(async () => {
                screen.tree.findAll(node => node.props?.testID === 'settings-session-tmux-name'
                    && typeof node.props?.onChangeText === 'function')[0]!.props.onChangeText('work');
                screen.tree.findAll(node => node.props?.testID === 'settings-session-tmux-name'
                    && typeof node.props?.onBlur === 'function')[0]!.props.onBlur();
            });
            await vi.waitFor(() => expect(account.persistedSettings.sessionTmuxSessionName).toBe('work'));
            await act(async () => {
                screen.tree.findAll(node => node.props?.testID === 'settings-session-terminal-host-item'
                    && typeof node.props?.onChange === 'function')[0]!.props.onChange('herdr');
            });
            await vi.waitFor(() => expect(account.persistedSettings).toMatchObject({ sessionTerminalHost: 'herdr', sessionUseTmux: false, sessionTmuxSessionName: 'work' }));
            expect(Modal.confirm).toHaveBeenCalledTimes(1);
            expect(account.artifacts.list()).toEqual([]);
            expect(storage.getState().settings.sessionTerminalHost).toBe('herdr');
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('refuses undeclared raw Account and local user deltas instead of bypassing Settings admission', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ sessionTerminalHost: 'none', sessionUseTmux: false,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        const before = storage.getState().localSettings.themeProfiles;
        const probe = await renderHook(() => ({ account: useApplySettings(), local: useApplyLocalSettings() }));
        try {
            await act(async () => {
                await expect(probe.getCurrent().account({ sessionTerminalHost: 'tmux', sessionUseTmux: true }))
                    .rejects.toMatchObject({ code: 'setting_not_found' });
                await probe.getCurrent().local({ themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE });
            });
            expect(storage.getState().settings).toMatchObject({ sessionTerminalHost: 'none', sessionUseTmux: false });
            expect(account.persistedSettings).toMatchObject({ sessionTerminalHost: 'none', sessionUseTmux: false });
            expect(account.settingsWrites).toEqual([]);
            expect(storage.getState().localSettings.themeProfiles).toBe(before);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('keeps exported Account-secret deletion admitted while raw acquisition stays outside Action operands', async () => {
        const account = await createSecretSettingsTestHarness({ serverIdentityId: 'srv_quiet_secret', settings: settingsParse({ actionsSettingsV1: { v: 1,
            actions: { 'plugins.settings.secret.delete': { approvalRequiredSurfaces: ['ui'] } },
        } }) });
        const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
        const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const { scopedPluginAccountSecretSettingsAdapter: adapter, resolveScopedPluginSettingsServerIdentity } = await import('@/sync/domains/plugins/settings/scopedPluginSettingsRuntime');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useMountedPluginSettingsActionAdapter } = await import('@/components/settings/plugins/model/useMountedPluginSettingsActionAdapter');
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1, hostingCapability: { enabled: false },
            intent: { pluginId: 'acme.settings', desiredVersion: '1.0.0', enabled: true, offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1' },
            release: { ref: { pluginId: 'acme.settings', version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: { schemaVersion: 2, id: 'acme.settings', version: '1.0.0', displayName: 'Settings', runtime: { apiVersion: 1 },
                    contributes: { settings: [{ id: 'preferences', title: 'Preferences', scope: 'account', target: { kind: 'plugin' },
                        fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: { custody: 'account' } }] }] } },
                collectionContracts: [], uiSlots: [], packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            packageAssets: [], uiArtifacts: [] });
        const target = { kind: 'account' as const, serverIdentityId: resolveScopedPluginSettingsServerIdentity(account.scope.serverId)! };
        const input = { pluginId: 'acme.settings', scope: { kind: 'account' as const }, target, fields: [{ key: 'token', redacted: true }], fieldId: 'token' };
        try {
            replacePluginAccountAvailabilityProjection({ scope: account.scope, snapshot: { availabilityCursor: 1,
                intentReads: [{ pluginId: 'acme.settings', response }], materializations: [], snapshots: [] } });
            const initial = await adapter.read(input);
            if (initial.status !== 'ready') throw new Error('Account secret record is unavailable');
            const acquired = await adapter.write({ ...input, expectedRevision: initial.snapshot.revision,
                mutation: { kind: 'set', value: 'synthetic-private-token' } });
            expect(acquired.status).toBe('ready');
            expect(account.artifacts.list()).toEqual([]);
            const writes = account.settingsWrites.length;
            account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: { v: 1,
                actions: { 'plugins.settings.secret.delete': { disabledSurfaces: ['ui'] } },
            } }));
            const disabled = await adapter.read(input);
            if (disabled.status !== 'ready') throw new Error('Acquired secret record is unavailable');
            expect(await adapter.write({ ...input, expectedRevision: disabled.snapshot.revision, mutation: { kind: 'delete' } }))
                .toEqual({ status: 'refused', errorCode: 'action_disabled' });
            expect(account.settingsWrites).toHaveLength(writes);
            expect(account.artifacts.list()).toEqual([]);
            account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: { v: 1,
                actions: { 'plugins.settings.secret.delete': { approvalRequiredSurfaces: ['ui'] } },
            } }));
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            expect(accountLifetime?.isCurrent()).toBe(true);
            const mounted = await renderHook(() => useMountedPluginSettingsActionAdapter({ adapter, accountLifetime, target }));
            const before = await mounted.getCurrent().read(input);
            if (before.status !== 'ready') throw new Error('Acquired secret record is unavailable');
            let pending!: ReturnType<typeof adapter.write>;
            const declined = holdConfirmation();
            await act(async () => { pending = mounted.getCurrent().write({ ...input, expectedRevision: before.snapshot.revision, mutation: { kind: 'delete' } }); });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
            expect(account.settingsWrites).toHaveLength(writes);
            expect(account.artifacts.list()).toEqual([]);
            expect(JSON.stringify(vi.mocked(Modal.confirm).mock.calls)).not.toContain('synthetic-private-token');
            declined.settle(false);
            await act(async () => { expect(await pending).toEqual({ status: 'declined' }); });
            expect(await adapter.read(input)).toMatchObject({ status: 'ready', snapshot: { secretStates: { token: 'configured' } } });
            expect(account.settingsWrites).toHaveLength(writes);
            let current = true;
            const approved = holdConfirmation();
            await act(async () => { pending = mounted.getCurrent().write({ ...input, expectedRevision: before.snapshot.revision,
                mutation: { kind: 'delete' }, isCurrent: () => current }); });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
            current = false;
            approved.settle(true);
            await act(async () => { expect(await pending).toEqual({ status: 'refused', errorCode: 'plugin_settings_target_not_current' }); });
            expect(await adapter.read(input)).toMatchObject({ status: 'ready', snapshot: { secretStates: { token: 'configured' } } });
            expect(account.settingsWrites).toHaveLength(writes);
        } finally { clearPluginAccountAvailabilityProjection(); standardCleanup(); await account.dispose(); }
    });
    // The in-place confirmation has one negative answer, Cancel; an Inbox Reject belongs to explicit proposals.
    it('keeps cancel quiet through independent mounted authors and still reports real failures', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ memoryUseInNewSessions: false,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
        }) });
        let feedback: ReturnType<typeof useSettingActionFeedback> | undefined;
        let declared: ReturnType<typeof useSettingActionFeedback>['setSetting'] | undefined;
        function Probe() {
            feedback = useSettingActionFeedback();
            declared = useSettingActionFeedback().setSetting;
            return null;
        }
        const setting = PROMPTS_CONTEXT_SETTINGS.settings.memoryUseInNewSessions;
        try {
            await renderScreen(<Probe />);
            vi.mocked(Modal.alert).mockClear();
            for (const index of [0, 1]) {
                let pending!: Promise<boolean>;
                const confirmation = holdConfirmation();
                await act(async () => { pending = index === 0 ? feedback!.setSetting(setting, true) : declared!(setting, true); });
                await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
                expect(account.settingsWrites).toEqual([]);
                expect(account.artifacts.list()).toEqual([]);
                confirmation.settle(false);
                await act(async () => { expect(await pending).toBe(false); });
                expect(Modal.alert).not.toHaveBeenCalled();
                expect(account.persistedSettings.memoryUseInNewSessions).toBe(false);
            }
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            account.setRejectSettingsWrites(true);
            // One part of a shared value goes to the Home directly; a whole value would wait on this device instead.
            const before = account.persistedSettings;
            for (const write of [feedback!.setSetting, declared!]) {
                vi.mocked(Modal.alert).mockClear();
                await act(async () => { expect(await write({ anchor: 'notifications.soundReady' }, 'none')).toBe(false); });
                expect(Modal.alert).toHaveBeenCalled();
                expect(account.persistedSettings).toEqual(before);
            }
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('presents an Action turned off in Settings as a calm notice that leads there, never as an error', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ memoryUseInNewSessions: false,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        let feedback: ReturnType<typeof useSettingActionFeedback> | undefined;
        let declared: ReturnType<typeof useSettingActionFeedback>['setSetting'] | undefined;
        function Probe() {
            feedback = useSettingActionFeedback();
            declared = useSettingActionFeedback().setSetting;
            return null;
        }
        const setting = PROMPTS_CONTEXT_SETTINGS.settings.memoryUseInNewSessions;
        try {
            await renderScreen(<Probe />);
            for (const write of [feedback!.setSetting, declared!]) {
                vi.mocked(Modal.alert).mockClear();
                routerPush.mockClear();
                await act(async () => { expect(await write(setting, true)).toBe(false); });
                expect(Modal.alert).toHaveBeenCalledTimes(1);
                const [title, , buttons] = vi.mocked(Modal.alert).mock.calls[0]!;
                // The notice names the Action that is off (its catalog title), not a generic "Action".
                expect(title).toMatch(/^actionConfirmations\.turnedOffTitle\(action=.+\)$/);
                expect(title).not.toContain('workflows.page.blocks.menuAction');
                await act(async () => { buttons!.find(button => button.style !== 'cancel')!.onPress!(); });
                expect(routerPush).toHaveBeenCalledWith('/settings/actions/settings.set');
                expect(account.persistedSettings.memoryUseInNewSessions).toBe(false);
            }
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('reopens the Connected services view after its mutable hook commits through Settings policy', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: {
            v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } },
        } }), handleRequest: async path => path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1
            ? Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] })) : null });
        let view: ReturnType<typeof useLocalSettingMutable<'connectedServicesIndexViewV1'>> | undefined;
        function Probe() {
            view = useLocalSettingMutable('connectedServicesIndexViewV1');
            return <ConnectedServicesIndexView model={{ sheets: [], connectable: [] }} labelsByKey={{}}
                present={() => ({ label: null, email: null, accountId: null })} now={0}
                presentation={view[0]} onPresentationChange={view[1]} compact={false}
                summary={{ needsYouCount: 0 }} connectMore={null} fixProminence="secondary" settled={null}
                renderAccount={() => <React.Fragment />} renderPool={() => <React.Fragment />} renderStar={() => null}
                onAddAccount={() => {}} onSignInAgain={() => {}} onOpenAccount={() => {}} onOpenPool={() => {}} />;
        }
        try {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const anchor = 'connectedServices.indexView';
            const agent = { surface: 'agent', authority: 'account_automation', serverId: account.scope.serverId } as const;
            storage.getState().applyLocalSettings({ connectedServicesIndexViewV1: 'list' });
            const screen = await renderScreen(<Probe />);
            const switcher = () => screen.findAll(node => node.props.testIDPrefix === 'connected-services-index.view'
                && typeof node.props.onSelectTab === 'function')[0]!;
            await act(async () => { switcher().props.onSelectTab('grid'); });
            expect(view![0]).toBe('list');
            await act(async () => { account.replaceSettings(settingsParse({ actionsSettingsV1: { v: 1,
                approvalWaivedSurfaces: { 'settings.set': ['ui'] },
            } })); });
            await act(async () => { expect(await executor.execute('settings.set', { anchor, value: 'grid' }, agent))
                .toEqual({ ok: true, result: { anchor, value: 'grid' } }); });
            await vi.waitFor(() => expect(view![0]).toBe('grid'));
            expect(switcher().props.activeTabId).toBe('grid');
            await act(async () => { switcher().props.onSelectTab('list'); });
            await vi.waitFor(() => expect(view![0]).toBe('list'));
            expect(await executor.execute('settings.get', { anchor }, agent)).toMatchObject({ ok: true, result: { value: 'list' } });
            await screen.unmount();
            const reopened = await renderScreen(<Probe />);
            expect(reopened.findAll(node => node.props.testIDPrefix === 'connected-services-index.view'
                && typeof node.props.onSelectTab === 'function')[0]!.props.activeTabId).toBe('list');
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('admits device-local hook edits and bulk Reset values through settings.set policy', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        let density: ReturnType<typeof useLocalSettingMutable<'uiItemDensity'>> | undefined;
        let apply: ReturnType<typeof useApplyLocalSettings> | undefined;
        function Probe() { density = useLocalSettingMutable('uiItemDensity'); apply = useApplyLocalSettings(); return null; }
        try {
            storage.getState().applyLocalSettings({ uiItemDensity: 'comfortable', uiFontScale: 1.2 });
            await renderScreen(<Probe />);
            await act(async () => { density![1]('compact'); await apply!({ uiFontScale: 1.3 }); });
            expect(storage.getState().localSettings).toMatchObject({ uiItemDensity: 'comfortable', uiFontScale: 1.2 });
            // Reset uses the same bulk writer, so defaults must be admitted too.
            await act(async () => { await apply!({ uiItemDensity: localSettingsDefaults.uiItemDensity, uiFontScale: localSettingsDefaults.uiFontScale }); });
            expect(storage.getState().localSettings).toMatchObject({ uiItemDensity: 'comfortable', uiFontScale: 1.2 });
            await act(async () => { account.replaceSettings(settingsParse({ actionsSettingsV1: { v: 1,
                approvalWaivedSurfaces: { 'settings.set': ['ui'] },
            } })); });
            await act(async () => { await apply!({ uiItemDensity: 'compact', uiFontScale: 1.3 }); });
            expect(storage.getState().localSettings).toMatchObject({ uiItemDensity: 'compact', uiFontScale: 1.3 });
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('keeps local edits unchanged while Ask-first holds their Action on the originating device', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
        }) });
        let apply: ReturnType<typeof useApplyLocalSettings> | undefined;
        function Probe() { apply = useApplyLocalSettings(); return null; }
        try {
            storage.getState().applyLocalSettings({ uiFontScale: 1 });
            await renderScreen(<Probe />);
            const confirmation = holdConfirmation();
            let pending: void | Promise<void> = undefined;
            await act(async () => { pending = apply!({ uiFontScale: 1.3 }); });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
            // The person's own control confirms where it is; no Inbox request is created for it.
            expect(account.artifacts.list()).toEqual([]);
            expect(storage.getState().localSettings.uiFontScale).toBe(1);
            expect(routerPush).not.toHaveBeenCalledWith(expect.stringContaining('/inbox/approvals/'));
            confirmation.settle(true);
            await act(async () => { await pending; });
            expect(storage.getState().localSettings.uiFontScale).toBe(1.3);
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('keeps signed-out local preferences usable through the same declaration admission', async () => {
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        await disconnectActiveServerConnection();
        storage.setState({ settingsScope: null, settings: settingsParse({}) });
        storage.getState().applyLocalSettings({ uiFontScale: 1 });
        let apply: ReturnType<typeof useApplyLocalSettings> | undefined;
        function Probe() { apply = useApplyLocalSettings(); return null; }
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><Probe /></AuthProvider>);
        expect(getCurrentAuth()).toMatchObject({ credentialAuthorityKind: 'none', isAuthenticated: false });
        await act(async () => { await apply!({ uiFontScale: 1.3 }); });
        expect(storage.getState().localSettings.uiFontScale).toBe(1.3);
        // A local write never falls back to raw persistence if policy refuses it.
        await act(async () => { storage.setState({ settings: settingsParse({ actionsSettingsV1: { v: 1,
            actions: { 'settings.set': { disabledSurfaces: ['ui'] } },
        } }) }); });
        await act(async () => { await apply!({ uiFontScale: 1.1 }); });
        expect(storage.getState().localSettings.uiFontScale).toBe(1.3);
        await screen.unmount();
    });
    it.each(['narrowed', 'ask', 'account-setting'] as const)('keeps the signed-out local interaction bound (%s)', async scenario => {
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        await disconnectActiveServerConnection();
        storage.setState({ settingsScope: null, settings: settingsParse(scenario === 'ask' ? {
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
        } : {}) });
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><React.Fragment /></AuthProvider>);
        expect(getCurrentAuth()).toMatchObject({ credentialAuthorityKind: 'none', isAuthenticated: false });
        storage.getState().applyLocalSettings({ uiFontScale: 1 });
        const before = storage.getState().settings;
        const result = await createDefaultActionExecutor().execute('settings.set', scenario === 'account-setting'
            ? { anchor: 'transcript.showToolCalls', value: false }
            : { anchor: 'appearance.textSize', value: 1.3 }, {
            surface: 'ui', actionCaller: { kind: 'host' },
            authority: scenario === 'narrowed' ? 'account_automation' : 'present_user',
        });
        expect(result).toMatchObject({ ok: false });
        expect(storage.getState().localSettings.uiFontScale).toBe(1);
        expect(storage.getState().settings).toBe(before);
        await screen.unmount();
    });
    it('does not promote a terminal local-setting caller past Ask-first', async () => {
        const terminalToken = `test.${Buffer.from(JSON.stringify({ sub: 'account-a',
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
        })).toString('base64url')}.test`;
        const account = await createSecretSettingsTestHarness({ token: terminalToken, settings: settingsParse({}) });
        const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const screen = await renderScreen(<AuthProvider initialCredentials={account.credentials}><React.Fragment /></AuthProvider>);
        try {
            expect(getCurrentAuth()?.credentialAuthorityKind).toBe('terminal');
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const captured = await captureLazyActionAccountContext(account.scope.serverId);
            try { expect(captured.credentialAuthorityKind).toBe('terminal'); }
            finally { captured.dispose(); }
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            storage.getState().applyLocalSettings({ uiFontScale: 1 });
            const result = await createDefaultActionExecutor().execute('settings.set', {
                anchor: 'appearance.textSize', value: 1.3,
            }, { surface: 'ui', serverId: account.scope.serverId, authority: 'present_user', actionCaller: { kind: 'host' } });
            expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            expect(storage.getState().localSettings.uiFontScale).toBe(1);
            expect(account.artifacts.list()).toHaveLength(1);
            expect(account.settingsWrites).toEqual([]);
        } finally { await screen.unmount(); await account.dispose(); }
    });
    it('admits device-local mode selection without replacing tagged theme references', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        let apply: ReturnType<typeof useApplyThemeSelection> | undefined;
        let write: ReturnType<typeof useSettingActionWriter> | undefined;
        function Probe() { apply = useApplyThemeSelection(); write = useSettingActionWriter(); return null; }
        try {
            const initialSelection = { light: null, dark: { kind: 'artifact' as const, id: 'unloaded-theme' } };
            storage.getState().applyLocalSettings({ themePreference: 'light', themeProfileSelection: initialSelection });
            await renderScreen(<Probe />);
            await act(async () => { await apply!('dark'); });
            expect(storage.getState().localSettings.themePreference).toBe('light');
            expect(storage.getState().localSettings.themeProfileSelection).toEqual(initialSelection);
            await act(async () => { account.replaceSettings(settingsParse({})); });
            await act(async () => { expect(await apply!('dark')).toBe(true); });
            expect(storage.getState().localSettings).toMatchObject({ themePreference: 'dark',
                themeProfileSelection: initialSelection });
            await act(async () => {
                // Scalar consumers remain supported; structured input is strict and does not weaken neighbors.
                expect(await write!({ anchor: 'appearance.themeMode' }, 'light')).toMatchObject({ ok: true });
                for (const value of ['invalid', { themePreference: 'dark', themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE }, { themePreference: 'dark', themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE, extra: true },
                    { themePreference: 'dark', themeProfiles: { ...DEFAULT_THEME_PROFILES_LOCAL_STATE, extra: true } }]) {
                    expect(await write!({ anchor: 'appearance.themeMode' }, SettingsDeclarationValueV1Schema.parse(value)))
                        .toMatchObject({ ok: false, errorCode: 'invalid_setting_value' });
                }
                expect(await write!({ anchor: 'appearance.textSize' }, { scale: 1.3 })).toMatchObject({ ok: false, errorCode: 'invalid_setting_value' });
            });
            expect(storage.getState().localSettings.themePreference).toBe('light');
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('preserves signed-out theme selection and retires its mounted writer', async () => {
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        await disconnectActiveServerConnection();
        storage.setState({ settingsScope: null, settings: settingsParse({}) });
        storage.getState().applyLocalSettings({ themePreference: 'light', themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE });
        let apply: ReturnType<typeof useApplyThemeSelection> | undefined;
        function Probe() { apply = useApplyThemeSelection(); return null; }
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><Probe /></AuthProvider>);
        expect(getCurrentAuth()).toMatchObject({ credentialAuthorityKind: 'none', isAuthenticated: false });
        const retained = apply!;
        await act(async () => { await retained('dark'); });
        expect(storage.getState().localSettings.themePreference).toBe('dark');
        await screen.unmount();
        await retained('light');
        expect(storage.getState().localSettings.themePreference).toBe('dark');
    });
    it('rechecks the theme caller guard at persistence after approval', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1,
            actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } },
        } }) });
        let current = true;
        const assertCurrent = () => { if (!current) throw new Error('retired theme editor'); };
        let answer: ((accepted: boolean) => void) | undefined;
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockImplementationOnce(() => new Promise<boolean>(resolve => { answer = resolve; }));
        let apply: ReturnType<typeof useApplyThemeSelection> | undefined;
        function Probe() { apply = useApplyThemeSelection(assertCurrent); return null; }
        try {
            storage.getState().applyLocalSettings({ themePreference: 'light', themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE });
            await renderScreen(<Probe />);
            let pending!: Promise<boolean>;
            await act(async () => { pending = apply!('dark'); });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledOnce());
            expect(account.artifacts.list()).toEqual([]);
            current = false;
            await act(async () => { answer!(true); expect(await pending).toBe(false); });
            expect(storage.getState().localSettings.themePreference).toBe('light');
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('retains an uncommitted theme editor draft when activation is Off', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1,
            actions: { [THEME_ACTION_IDS.save]: { disabledSurfaces: ['ui'] } },
        } }) });
        try {
            storage.getState().applyLocalSettings({ themePreference: 'light', themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE });
            routeParams.current = { profileId: 'new' };
            const { ThemeProfileEditorScreen } = await import('@/components/settings/appearance/themeProfiles/ThemeProfileEditorScreen');
            const screen = await renderScreen(<ThemeProfileEditorScreen />);
            await act(async () => { screen.tree.changeTextByTestId('settings-theme-profile-name', 'Unsaved theme'); });
            await act(async () => { await pressTestInstanceAsync(screen.findByTestId('settings-theme-profile-save')!); });
            expect(storage.getState().localSettings.themeProfiles.profiles).toEqual([]);
            expect(screen.findByTestId('settings-theme-profile-name')?.props.value).toBe('Unsaved theme');
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('keeps theme activation in originating custody and retains a declined draft', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1,
            actions: { [THEME_ACTION_IDS.save]: { approvalRequiredSurfaces: ['ui'] } },
        } }) });
        let answer: ((accepted: boolean) => void) | undefined;
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockImplementationOnce(() => new Promise<boolean>(resolve => { answer = resolve; }));
        try {
            storage.getState().applyLocalSettings({ themePreference: 'light', themeProfiles: DEFAULT_THEME_PROFILES_LOCAL_STATE });
            routeParams.current = { profileId: 'new' };
            const { ThemeProfileEditorScreen } = await import('@/components/settings/appearance/themeProfiles/ThemeProfileEditorScreen');
            const screen = await renderScreen(<ThemeProfileEditorScreen />);
            await act(async () => { screen.tree.changeTextByTestId('settings-theme-profile-name', 'Pending theme'); });
            let saving!: Promise<void>;
            await act(async () => { saving = pressTestInstanceAsync(screen.findByTestId('settings-theme-profile-save')!); });
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledOnce());
            expect(account.artifacts.list()).toEqual([]);
            expect(storage.getState().localSettings.themeProfiles.profiles).toEqual([]);
            vi.mocked(Modal.alert).mockClear();
            await act(async () => { answer!(false); await saving; await flushHookEffects(); });
            expect(storage.getState().localSettings.themeProfiles.profiles).toEqual([]);
            expect(screen.findByTestId('settings-theme-profile-name')?.props.value).toBe('Pending theme');
            expect(Modal.alert).not.toHaveBeenCalled();
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('admits direct Account preferences at the shared settings ingress', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            usePathPickerSearch: false, useMachinePickerSearch: false, analyticsOptOut: false, sessionTmuxTmpDir: '/custom/tmp',
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        let profile: ReturnType<typeof useSettingMutable<'usePathPickerSearch'>> | undefined;
        let apply: ReturnType<typeof useApplySettings> | undefined;
        function Probe() { profile = useSettingMutable('usePathPickerSearch'); apply = useApplySettings(); return null; }
        try {
            await renderScreen(<Probe />);
            await act(async () => {
                profile![1](true);
                await expect(apply!({ useMachinePickerSearch: true, analyticsOptOut: true }))
                    .rejects.toMatchObject({ code: 'action_disabled' });
            });
            expect(storage.getState().settings).toMatchObject({ usePathPickerSearch: false, useMachinePickerSearch: false, analyticsOptOut: false });
            expect(account.settingsWrites).toEqual([]);
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            const retained = profile![1];
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings, usePathPickerSearch: true })); });
            await act(async () => { retained(current => !current); });
            await act(async () => { await vi.waitFor(() => expect(account.persistedSettings.usePathPickerSearch).toBe(false)); });
            await act(async () => { await apply!({ useMachinePickerSearch: true, analyticsOptOut: true, sessionTmuxTmpDir: null }); });
            await act(async () => { await vi.waitFor(() => expect(account.persistedSettings).toMatchObject({ useMachinePickerSearch: true, analyticsOptOut: true, sessionTmuxTmpDir: null })); });
            const writes = account.settingsWrites.length;
            await act(async () => { profile![1](() => null); });
            expect(account.settingsWrites).toHaveLength(writes);
            await act(async () => {
                // The Action consumer must reject malformed runtime values, rather than storage coercing them.
                // @ts-expect-error Deliberate runtime boundary input with the wrong scalar type.
                await expect(apply!({ usePathPickerSearch: 'true' })).rejects.toMatchObject({ code: 'invalid_setting_value' });
            });
            expect(account.persistedSettings.usePathPickerSearch).toBe(false);
            expect(account.settingsWrites).toHaveLength(writes);
            await act(async () => {
                await expect(apply!({ usePathPickerSearch: undefined })).rejects.toMatchObject({ code: 'invalid_setting_value' });
            });
            expect(account.persistedSettings.usePathPickerSearch).toBe(false);
            expect(account.settingsWrites).toHaveLength(writes);
            account.setRejectSettingsWrites(true);
            // A whole value that did not get through yet waits on this device instead of failing the press.
            await act(async () => { await apply!({ usePathPickerSearch: true }); });
            expect(account.persistedSettings.usePathPickerSearch).toBe(false);
            expect(storage.getState().settings.usePathPickerSearch).toBe(true);
            account.setRejectSettingsWrites(false);
            await act(async () => { await vi.waitFor(() => expect(account.persistedSettings.usePathPickerSearch).toBe(true)); });
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('preserves JSON values, equivalent aliases and incumbent sparse writes without reviving a retired ingress', async () => {
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'connectedServices.quotas', true)).toBe(true);
        const account = await createSecretSettingsTestHarness({ features, settings: settingsParse({
            usePathPickerSearch: false, sessionUsageGaugeLabels: false,
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        }) });
        let apply: ReturnType<typeof useApplySettings> | undefined;
        function Probe() { apply = useApplySettings(); return null; }
        try {
            const screen = await renderScreen(<Probe />);
            await act(async () => { await apply!({ usePathPickerSearch: true, sessionListLayoutV1: 'recent_activity',
                usageCoachPreferencesV1: settingsParse({ usageCoachPreferencesV1: { modelSuggestion: 'off' } }).usageCoachPreferencesV1,
                sessionUsageGaugeLabels: true }); });
            await act(async () => { await vi.waitFor(() => expect(account.persistedSettings).toMatchObject({
                usePathPickerSearch: true, sessionListLayoutV1: 'recent_activity', usageCoachPreferencesV1: { modelSuggestion: 'off' }, sessionUsageGaugeLabels: true,
            })); });
            const retained = apply!;
            const writes = account.settingsWrites.length;
            await act(async () => { screen.tree.update(<></>); });
            await act(async () => {
                await expect(retained({ usePathPickerSearch: false })).rejects.toMatchObject({ code: 'action_account_scope_changed' });
            });
            expect(account.persistedSettings.usePathPickerSearch).toBe(true);
            expect(storage.getState().settings.usePathPickerSearch).toBe(true);
            expect(account.settingsWrites).toHaveLength(writes);
            const updater = vi.fn(() => ({ usePathPickerSearch: false }));
            await act(async () => { storage.setState({ settingsScope: { serverId: account.scope.serverId, accountId: 'another-account' } }); });
            await act(async () => {
                await expect(retained(updater)).rejects.toMatchObject({ code: 'action_account_scope_changed' });
            });
            expect(updater).not.toHaveBeenCalled();
            expect(account.settingsWrites).toHaveLength(writes);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('routes the mounted Machine connection choice through admitted keyed Settings Actions in the exact Home', async () => {
        const preferences = { v: 1, flows: { machine_rpc: { direct: 'disabled' } },
            byMachineId: { other: { flows: { machine_rpc: { direct: 'enabled' } } } } } as const;
        const features = createRootLayoutFeaturesResponse();
        for (const featureId of ['machines.rpc.directPeer', 'machines.transfer.directPeer', 'machines.tunnel.directPeer', 'machines.liveStream.directPeer'] as const) {
            expect(tryWriteServerEnabledBitInPlace(features, featureId, true)).toBe(true);
        }
        const account = await createSecretSettingsTestHarness({ features, settings: settingsParse({
            peerMediationPreferencesV1: preferences,
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        }) });
        try {
            const { MachineDirectConnectionSection } = await import('@/components/settings/connections/DirectConnectionSettings');
            const screen = await renderScreen(<MachineDirectConnectionSection serverId={account.scope.serverId} machineId="machine-a" machineName="Laptop" />);
            const choose = async (choice: 'direct' | 'relay' | 'default') => {
                await act(async () => { await pressTestInstanceAsync(screen.findByTestId(`machine-direct-connection:${choice}`)!); });
            };
            await choose('direct');
            expect(account.persistedSettings.peerMediationPreferencesV1).toEqual(preferences);
            await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings, actionsSettingsV1: {
                v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] },
            } })); });
            for (const choice of ['direct', 'relay', 'default'] as const) {
                await choose(choice);
                await vi.waitFor(() => expect(account.persistedSettings.peerMediationPreferencesV1.byMachineId['machine-a']?.flows.machine_rpc?.direct)
                    .toBe(choice === 'default' ? undefined : choice === 'direct' ? 'enabled' : 'disabled'));
                expect(account.persistedSettings.peerMediationPreferencesV1.flows).toEqual(preferences.flows);
                expect(account.persistedSettings.peerMediationPreferencesV1.byMachineId.other).toEqual(preferences.byMachineId.other);
            }
            await act(async () => { screen.tree.update(<MachineDirectConnectionSection serverId="another-home" machineId="machine-a" machineName="Laptop" />); });
            const before = account.settingsWrites.length;
            await choose('direct');
            expect(account.settingsWrites).toHaveLength(before);
            expect(account.persistedSettings.peerMediationPreferencesV1.byMachineId['machine-a']).toBeUndefined();
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('writes keyed Agent preferences through the public Account Action without replacing another target', async () => {
        const other = 'agent:happier.agent.claude/claude';
        const target = 'agent:happier.agent.codex/codex';
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            backendEnabledByTargetKey: { [other]: false },
        }) });
        let write: ReturnType<typeof useSettingActionWriter> | undefined;
        function Probe() { write = useSettingActionWriter(); return null; }
        try {
            await renderScreen(<Probe />);
            await act(async () => {
                expect(await write!({ anchor: 'agents.enabled' }, { agentTargetKey: target, value: true })).toMatchObject({ ok: true });
                expect(await write!({ anchor: 'agents.defaultPermission' }, { agentTargetKey: target, value: 'default' })).toMatchObject({ ok: true });
                expect(await write!({ anchor: 'agents.executableSource' }, { agentTargetKey: target, value: 'managed-first' })).toMatchObject({ ok: true });
            });
            expect(account.persistedSettings.backendEnabledByTargetKey).toEqual({ [other]: false, [target]: true });
            expect(account.persistedSettings.sessionDefaultPermissionModeByTargetKey[target]).toBe('default');
            expect(account.persistedSettings.backendCliSourcePreferenceByTargetKey[target]).toBe('managed-first');
        } finally { await account.dispose(); }
    });
    it('switches All machines to Grid through admitted Settings Actions and opens the same machine page', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: {
            v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] },
        } }) });
        const serverId = account.scope.serverId;
        const machine = createMachineFixture({ id: 'machine-a1', active: false, activeAt: 0,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Machine A1', host: 'a.local', platform: 'darwin' } });
        try {
            routerPush.mockClear();
            await publishMachineInventoryForTest(account.scope, [machine]);
            storage.getState().applyLocalSettings({ machinesIndexViewV1: 'list' });
            const screen = await renderScreen(<AllMachinesIndex />);
            const tree = screen.tree;
            const viewSwitch = () => tree.findAll(node => node.props?.testIDPrefix === 'machines.index.view'
                && typeof node.props?.onSelectTab === 'function')[0]!;
            await act(async () => { viewSwitch().props.onSelectTab('grid'); });
            await vi.waitFor(() => expect(tree.findAll(node => node.props?.testID === 'machines.index.collection'
                && node.props?.presentation === 'grid').length).toBeGreaterThan(0));
            const stage = tree.findAll(node => node.props?.testID === 'machines.index.collection:stage'
                && typeof node.props?.onLayout === 'function')[0]!;
            await act(async () => stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 900 } } }));
            const card = stage.findAll(node => node.props?.testID === `machines.index.row.machine:${serverId}:${machine.id}`
                && typeof node.props?.onPress === 'function')[0]!;
            expect(card).toBeDefined();
            await act(async () => { await pressTestInstanceAsync(card); });
            expect(routerPush).toHaveBeenCalledWith(`/settings/machines/${machine.id}?serverId=${encodeURIComponent(serverId)}`);
            expect(storage.getState().localSettings.machinesIndexViewV1).toBe('grid');
            await act(async () => { viewSwitch().props.onSelectTab('list'); });
            await vi.waitFor(() => expect(storage.getState().localSettings.machinesIndexViewV1).toBe('list'));
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('keeps a phone in List while admitting desktop shape and sort through the same local Action owner', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: {
            v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } },
        } }) });
        const key = machineStorageViewKey(account.scope.serverId, 'machine');
        let desktop: ReturnType<typeof useMachineStorageViewSetting> | undefined;
        let phone: ReturnType<typeof useMachineStorageViewSetting> | undefined;
        function Probe() {
            desktop = useMachineStorageViewSetting(account.scope.serverId, 'machine', false);
            phone = useMachineStorageViewSetting(account.scope.serverId, 'machine', true);
            return null;
        }
        try {
            writeMachineStorageViewSetting(key, { shape: 'rings', sort: { by: 'size', direction: 'desc' } });
            await renderScreen(<Probe />);
            await act(async () => { desktop!.remember({ shape: 'map' }); });
            expect(desktop!.shape).toBe('rings');
            expect(phone!.shape).toBe('list');
            await act(async () => { account.replaceSettings(settingsParse({ actionsSettingsV1: { v: 1,
                approvalWaivedSurfaces: { 'settings.set': ['ui'] },
            } })); });
            await act(async () => { desktop!.remember({ shape: 'map' }); phone!.remember({ sort: { by: 'name', direction: 'asc' } }); });
            await vi.waitFor(() => expect(readMachineStorageViewSetting(key))
                .toEqual({ shape: 'map', sort: { by: 'name', direction: 'asc' } }));
            expect(desktop!.shape).toBe('map');
            expect(phone!.shape).toBe('list');
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('retains the keyed Storage operand at the mounted Settings Action ingress', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: {
            v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] },
        } }) });
        let write: ReturnType<typeof useSettingActionWriter> | undefined;
        function Probe() { write = useSettingActionWriter(); return null; }
        const key = machineStorageViewKey(account.scope.serverId, 'machine');
        try {
            await renderScreen(<Probe />);
            const setting = { anchor: 'machines.storage.view', key };
            let result: Awaited<ReturnType<NonNullable<typeof write>>> | undefined;
            await act(async () => { result = await write!(setting, { shape: 'rings' }); });
            expect(result).toMatchObject({ ok: true });
            expect(readMachineStorageViewSetting(key)).toEqual({ shape: 'rings', sort: { by: 'size', direction: 'desc' } });
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('applies Summary and All machines choices only when their UI Settings Action is admitted', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: {
            v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } },
        } }) });
        let controls: Readonly<{ summary: ReturnType<typeof useMachineSummarySetting>; index: ReturnType<typeof useMachinesIndexView> }> | undefined;
        function Probe() { controls = { summary: useMachineSummarySetting(), index: useMachinesIndexView() }; return null; }
        try {
            storage.getState().applyLocalSettings({ uiMachineSummaryStyle: 'sparklines', uiMachineSummaryMetrics: ['cpu'], machinesIndexViewV1: 'list' });
            await renderScreen(<Probe />);
            await act(async () => {
                controls!.summary.setStyle('rings');
                controls!.summary.toggleMetric('cpu');
                controls!.index[1]('grid');
            });
            expect(storage.getState().localSettings).toMatchObject({
                uiMachineSummaryStyle: 'sparklines', uiMachineSummaryMetrics: ['cpu'], machinesIndexViewV1: 'list',
            });
            await act(async () => { account.replaceSettings(settingsParse({ actionsSettingsV1: { v: 1,
                approvalWaivedSurfaces: { 'settings.set': ['ui'] },
            } })); });
            await act(async () => {
                controls!.summary.setStyle('rings');
                controls!.summary.toggleMetric('cpu');
                controls!.index[1]('grid');
            });
            await vi.waitFor(() => expect(storage.getState().localSettings).toMatchObject({
                uiMachineSummaryStyle: 'rings', uiMachineSummaryMetrics: [], machinesIndexViewV1: 'grid',
            }));
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('propagates an admitted Account setting result from the real Action owner', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: {
            v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] },
        } }) });
        let write: ReturnType<typeof useSettingActionWriter> | undefined;
        function Probe() { write = useSettingActionWriter(); return null; }
        try {
            await renderScreen(<Probe />);
            if (!write) throw new Error('Writer missing');
            let result: Awaited<ReturnType<typeof write>> | undefined;
            await act(async () => { result = await write!(PROMPTS_CONTEXT_SETTINGS.settings.memoryUseInNewSessions, true); });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
            expect(account.persistedSettings.memoryUseInNewSessions).toBe(true);
        } finally { standardCleanup(); await account.dispose(); }
    });
    it('refuses the same Account setting when the viewed Home is not its captured owner', async () => {
        const account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        let write: ReturnType<typeof useSettingActionWriter> | undefined;
        function Probe() { write = useSettingActionWriter({ serverId: 'another-home' }); return null; }
        try {
            await renderScreen(<Probe />);
            if (!write) throw new Error('Writer missing');
            let result: Awaited<ReturnType<typeof write>> | undefined;
            await act(async () => { result = await write!(PROMPTS_CONTEXT_SETTINGS.settings.memoryUseInNewSessions, true); });
            expect(result).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
            expect(account.persistedSettings.memoryUseInNewSessions).toBe(false);
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });
});

describe('compound and platform control Settings Action ingress', () => {
    it.each(['wizard', 'direct-connections', 'enter-web'] as const)(
        'admits the mounted %s control under Off, Ask rejected, Ask approved and Allowed', async control => {
            const features = createRootLayoutFeaturesResponse();
            for (const feature of ['machines.rpc.directPeer', 'machines.transfer.directPeer', 'machines.tunnel.directPeer', 'machines.liveStream.directPeer'] as const) {
                expect(tryWriteServerEnabledBitInPlace(features, feature, true)).toBe(true);
            }
            const account = await createSecretSettingsTestHarness({ features, settings: settingsParse({
                newSessionWizardSectionPresentationV1: { models: 'dropdown' },
                peerMediationPreferencesV1: { v: 1, flows: { machine_rpc: { direct: 'disabled' } },
                    byMachineId: { other: { flows: { machine_rpc: { direct: 'enabled' } } } } },
                agentInputEnterToSend: false, agentInputEnterToSendNative: false,
                actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
            }) });
            const enterKey = 'agentInputEnterToSend';
            const otherEnterKey = 'agentInputEnterToSendNative';
            const readValue = (settings: Settings) => control === 'wizard'
                ? settings.newSessionWizardSectionPresentationV1.machines === 'dropdown'
                : control === 'direct-connections'
                    ? readDirectConnectionsEnabled(settings.peerMediationPreferencesV1)
                    : settings[enterKey];
            try {
                const screen = await renderScreen(control === 'wizard' ? <NewSessionWizardSettingsView />
                    : control === 'direct-connections' ? <AccountDirectConnectionsSection /> : <SessionComposerSettingsView />);
                const wizardRow = () => screen.tree.findAll(node => node.props?.testID === 'settings-new-session-wizard-machines'
                    && typeof node.props?.onChange === 'function')[0]!;
                const directSwitch = () => screen.tree.findAll(node => node.props?.testID === 'settings-account-direct-connections-switch'
                    && typeof node.props?.onValueChange === 'function')[0]!;
                const enterRow = () => screen.tree.findAll(node => node.props?.testID === 'settings-composer-enter-to-send'
                    && typeof node.props?.onPress === 'function')[0]!;
                const choose = async (enabled: boolean) => {
                    await act(async () => {
                        if (control === 'wizard') wizardRow().props.onChange(enabled ? 'dropdown' : 'auto');
                        else if (control === 'direct-connections') directSwitch().props.onValueChange(enabled);
                        else enterRow().props.onPress();
                        await flushHookEffects({ cycles: 2, turns: 2 });
                    });
                };
                const expectStored = (enabled: boolean) => {
                    expect(readValue(account.persistedSettings)).toBe(enabled);
                    expect(readValue(storage.getState().settings)).toBe(enabled);
                };
                const expectValue = (enabled: boolean) => {
                    expectStored(enabled);
                    if (control === 'wizard') expect(wizardRow().props.value).toBe(enabled ? 'dropdown' : 'auto');
                    else if (control === 'direct-connections') expect(directSwitch().props.value).toBe(enabled);
                    else expect(enterRow().props.rightElement.props.value).toBe(enabled);
                };
                const setPolicy = async (policy: 'ask' | 'allowed') => {
                    await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                        actionsSettingsV1: policy === 'ask'
                            ? { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } }
                            : { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
                    })); });
                };
                await choose(true);
                expectValue(false);
                expect(account.settingsWrites).toEqual([]);
                await setPolicy('ask');
                const rejected = holdConfirmation();
                await choose(true);
                await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
                // The row previews the pressed value while the in-place confirmation is open; nothing is stored.
                expectStored(false);
                expect(account.settingsWrites).toEqual([]);
                rejected.settle(false);
                await act(async () => { await flushHookEffects({ cycles: 2, turns: 2 }); });
                expectValue(false);
                expect(account.settingsWrites).toEqual([]);

                const approved = holdConfirmation();
                await choose(true);
                await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
                // A neighboring preference changes while approval waits. The owner must
                // rebase the scalar intent, never replay a caller's stale whole record.
                await act(async () => { account.replaceSettings(settingsParse({ ...account.persistedSettings,
                    newSessionWizardSectionPresentationV1: { models: 'list' },
                    peerMediationPreferencesV1: { ...account.persistedSettings.peerMediationPreferencesV1,
                        byMachineId: { other: { flows: { machine_rpc: { direct: 'disabled' } } } } },
                    [otherEnterKey]: true,
                })); });
                approved.settle(true);
                await waitForHomeGovernance(() => expectValue(true));
                const expectNeighbor = () => {
                    expect(account.persistedSettings.newSessionWizardSectionPresentationV1.models).toBe('list');
                    expect(account.persistedSettings.peerMediationPreferencesV1.byMachineId.other?.flows.machine_rpc?.direct).toBe('disabled');
                    expect(account.persistedSettings[otherEnterKey]).toBe(true);
                };
                expectNeighbor();
                await setPolicy('allowed');
                await choose(false);
                await vi.waitFor(() => expectValue(false));
                expectNeighbor();
                expect(account.artifacts.list()).toEqual([]);
                if (control === 'wizard') expect(account.persistedSettings.newSessionWizardSectionPresentationV1).not.toHaveProperty('machines');
            } finally {
                await standardCleanup();
                await account.dispose();
            }
        },
    );
});
