import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationContext } from 'expo-router/build/react-navigation/native/index';

import type { PluginDiagnosticRecordV1 } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { InstalledPluginCapabilityEntryV1 } from '@happier-dev/protocol/capabilities';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
    clearDaemonMergedProjectionCacheForTests,
    loadDaemonMergedProjectionCacheEntry,
} from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { createDeferred, createRootLayoutFeaturesResponse, flattenTestStyle, renderHook, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { clearMachineAdministrationTargetObservation } from '@/sync/domains/state/machineAdministrationUiState';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { getActiveServerId, resolveServerProfileScopeIdForIdentifier, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

/**
 * The page renders under the app root's pane state: its details pane stands in the app's pane host
 * (`AppScopePaneHost`), exactly as in the app. Re-renders of the tree go through the same wrapper.
 */
function inAppPanes(element: React.ReactElement): React.ReactElement {
    // The native navigation SDK is a presentation boundary. Its context must be present for the
    // real optional-focus owner to read useIsFocused instead of its outside-a-screen default.
    const navigation = createNavigationPropMock({
        isFocused: () => screenFocusState.value,
        setOptions: (options: Readonly<Record<string, unknown>>) => navigationSetOptionsSpy(options),
    });
    return React.createElement(NavigationContext.Provider, { value: navigation },
        React.createElement(AppPaneProvider, null, element));
}

async function renderInAppPanes(
    element: React.ReactElement,
    options: Parameters<typeof renderSettingsView>[1] = {},
): ReturnType<typeof renderSettingsView> {
    return renderSettingsView(inAppPanes(element), options);
}


type InstalledPluginDiagnostic = Readonly<{
    code: string;
    message: string;
}>;

type InstalledPluginEntry = Readonly<{
    pluginId: string;
    desiredGeneration?: string | null;
    appliedGeneration?: string | null;
    admittedIntegrity?: string | null;
    title: string;
    description: string | null;
    version: string;
    enabled: boolean;
    rollbackAvailability?: 'available' | 'unavailable';
    source: Readonly<{
        kind: string;
        locator: string;
        devWatch?: boolean;
        trustPolicy?: string;
        installPolicy?: string;
        resolvedPath?: string;
    }>;
    install: Readonly<{
        mode: string;
        manifestVersion: string;
        installedPath?: string | null;
        updatePolicy?: InstalledPluginCapabilityEntryV1['install']['updatePolicy'];
        trust?: InstalledPluginCapabilityEntryV1['install']['trust'];
    }>;
    compatibility: Readonly<{
        status: string;
        diagnostics: readonly InstalledPluginDiagnostic[];
    }>;
    diagnostics: readonly InstalledPluginDiagnostic[];
    organizationPolicy?: InstalledPluginCapabilityEntryV1['organizationPolicy'];
}>;

type MachineCapabilitiesResponse = Readonly<{
    protocolVersion: 1;
    results: Readonly<Record<string, Readonly<{
        ok: true;
        checkedAt: number;
        data?: {
            installedPlugins?: readonly InstalledPluginEntry[];
            developmentActions?: Readonly<{ create: boolean; develop?: boolean; unregister?: boolean }>;
            developmentStatus?: Readonly<{
              roots: readonly Readonly<{ kind: 'home' | 'workspace' | 'explicit'; rootPath: string; trusted: boolean; persisted: boolean }>[];
              plugins: readonly Readonly<{
                pluginId?: string;
                sourceRootPath: string;
                phase: 'observing' | 'preparing_dependencies' | 'compiling' | 'validating' | 'active' | 'retained_incumbent' | 'unavailable';
                occurrenceId?: string;
                uiArtifactDigest?: string;
                diagnostic?: InstalledPluginDiagnostic;
              }>[];
            }>;
            pendingChanges?: readonly unknown[];
        } | null;
    }>>>;
}>;

const machineCapabilityInvokeRpc = vi.hoisted(() => vi.fn());
const machineCapabilityDetectRpc = vi.hoisted(() => vi.fn());
// The external Home Action response is the lifecycle boundary. Admission,
// Account capture, confirmation and mounted execution remain production code.
const lifecycleActionBoundary = vi.hoisted(() => vi.fn());
const machineContributionRegistryProjectionDescribeMock = vi.hoisted(() => vi.fn());
const projectionDescribeRpc = vi.hoisted(() => vi.fn());
const machineRpcWithServerScopeMock = vi.hoisted(() => vi.fn());
const routerPushSpy = vi.hoisted(() => vi.fn());
const navigationSetOptionsSpy = vi.hoisted(() => vi.fn());
const modalAlertMock = vi.hoisted(() => vi.fn());
const modalShowMock = vi.hoisted(() => vi.fn());
const modalPromptMock = vi.hoisted(() => vi.fn());
const modalConfirmMock = vi.hoisted(() => vi.fn());

// Static destination imports retain the navigation boundary before the Settings
// helper is configured. Register the canonical router factory for those imports.
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: '/settings/plugins',
        router: { push: value => routerPushSpy(value) },
        navigation: { setOptions: (options: Readonly<Record<string, unknown>>) => navigationSetOptionsSpy(options) },
    }).module;
});

// This suite statically loads New Session draft plumbing before the shared
// Settings harness is configured. Register the genuine modal host boundary at
// module setup time so those early imports cannot retain the real singleton.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            alert: (...args) => modalAlertMock(...args),
            alertAsync: (...args) => modalAlertAsyncMock(...args),
            show: (...args) => modalShowMock(...args),
            confirm: (...args) => modalConfirmMock(...args),
            prompt: (...args) => modalPromptMock(...args),
        },
    }).module;
});
const accountId = 'account-a';
const initialHomeScope = { serverId: 'srv_identity-a', accountId };
const machineAdministrationFixture = vi.hoisted(() => ({
    activeMachines: [] as Machine[],
    machineListByServerId: {} as Record<string, Machine[]>,
    machineListStatusByServerId: {} as Record<string, 'idle' | 'loading' | 'signedOut' | 'error'>,
    target: null as { serverIdentityId: string; machineId: string } | null,
}));
// A choice alert resolves after the pressed button's handler runs. The default
// picks the first button so the create flow exercises its real UI-mode branch.
const modalAlertAsyncMock = vi.hoisted(() => vi.fn(async (
    _title: string,
    _message?: string,
    buttons?: readonly { text: string; onPress?: () => void }[],
    _options?: unknown,
) => {
    buttons?.[0]?.onPress?.();
}));
const screenFocusState = vi.hoisted(() => ({ value: true }));
const MARKETPLACE_CAPABILITY_ID = 'tool.plugins';

vi.mock('expo-router/build/react-navigation/native/index', async () => ({
    ...(await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
    useIsFocused: () => screenFocusState.value,
}));

async function setMachineAdministrationTargetFixture(params: Readonly<{
    serverIdentityId?: string;
    serverId?: string;
    machineId?: string;
    daemonStateVersion?: number;
}> = {}): Promise<void> {
    const activeAt = Date.now();
    const target = {
        serverIdentityId: params.serverIdentityId ?? 'srv_identity-a',
        machineId: params.machineId ?? 'machine-1',
    };
    const serverId = params.serverId ?? 'server-a';
    const daemonStateVersion = params.daemonStateVersion ?? 1;
    function machine(id: string, version: number, displayName: string): Machine {
        const fixture = createHydratedPlainMachineFixture({ id, accountId: 'account-a' });
        return { ...fixture, active: true, activeAt, daemonStateVersion: version,
            metadata: { ...fixture.metadata!, displayName } };
    }
    const activeMachine = machine('machine-1', 1, 'Active machine');
    const selectedMachine = machine(target.machineId, daemonStateVersion, target.machineId);
    machineAdministrationFixture.activeMachines = [
        serverId === 'server-a' ? selectedMachine : activeMachine,
    ];
    machineAdministrationFixture.machineListByServerId = {
        'server-a': [activeMachine],
        [serverId]: [selectedMachine],
    };
    machineAdministrationFixture.machineListStatusByServerId = {
        'server-a': 'idle',
        [serverId]: 'idle',
    };
    machineAdministrationFixture.target = target;
    for (const [serverId, machines] of Object.entries(machineAdministrationFixture.machineListByServerId)) {
        await publishMachineInventoryForTest({ serverId, accountId }, machines);
    }
    syncAdministrationTargetBoundary();
}

function syncAdministrationTargetBoundary(): void {
    const { target, activeMachines, machineListByServerId, machineListStatusByServerId } = machineAdministrationFixture;
    const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins;
    const settingsScope = storage.getState().settingsScope;
    if (target === null && settingsScope) clearMachineAdministrationTargetObservation(settingsScope, selectionKey);
    storage.setState(state => ({
        isDataReady: true,
        settingsScope: state.profileScope ?? initialHomeScope,
        settingsVersion: 1,
        machines: Object.fromEntries(activeMachines.map(machine => [machine.id, machine])),
        machineListByServerId: Object.fromEntries(Object.entries(machineListByServerId).map(([id, machines]) => [id, [...machines]])),
        machineListStatusByServerId: { ...machineListStatusByServerId },
        settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture(target ? { [selectionKey]: target } : {})},
        localSettings: { ...state.localSettings, pluginsCollectionViewV1: { installed: 'list', discover: 'list' } },
    }));
}

async function publishSelectedMachinePresence(active: boolean): Promise<void> {
    const selectedMachine = machineAdministrationFixture.activeMachines[0];
    if (!selectedMachine) throw new Error('Expected the selected machine fixture.');
    const machine = { ...selectedMachine, active, activeAt: active ? Date.now() : 0 };
    await act(async () => {
        machineAdministrationFixture.activeMachines = [machine];
        machineAdministrationFixture.machineListByServerId['server-a'] = [machine];
        await publishMachineInventoryForTest({ serverId: 'server-a', accountId }, [machine]);
        syncAdministrationTargetBoundary();
    });
}

function clearMachineAdministrationTargetFixture(): void {
    machineAdministrationFixture.target = null;
    syncAdministrationTargetBoundary();
}

function createInstalledPlugin(overrides: Partial<InstalledPluginEntry> & Pick<InstalledPluginEntry, 'pluginId' | 'title' | 'version'>): InstalledPluginEntry {
    return {
        description: 'Installed plugin',
        enabled: true,
        source: {
            kind: 'catalog',
            locator: 'https://marketplace.example.test/catalog.json',
            trustPolicy: 'trusted',
            installPolicy: 'allow',
            resolvedPath: '/plugins/sample',
        },
        install: {
            mode: 'catalog',
            manifestVersion: '1',
            installedPath: '/plugins/sample',
        },
        compatibility: {
            status: 'compatible',
            diagnostics: [],
        },
        diagnostics: [],
        rollbackAvailability: 'unavailable',
        ...overrides,
    };
}

function createPluginDiagnosticRecord(params: Readonly<{
    id: string;
    pluginId: string;
    code: string;
    message: string;
    severity: PluginDiagnosticRecordV1['data']['severity'];
}>): PluginDiagnosticRecordV1 {
    return {
        version: 1,
        id: params.id,
        data: {
            code: params.code,
            message: params.message,
            severity: params.severity,
        },
        plugin: {
            id: params.pluginId,
            version: '1.0.0',
            source: 'localPath',
        },
        stage: 'normalization',
        occurrenceId: '12',
        host: 'daemon',
        platform: 'test',
        occurredAtMs: 1,
        resolution: { state: 'current' },
    };
}

function createCapabilitiesResponse(
    installedPlugins: readonly InstalledPluginEntry[],
    developmentPlugins: NonNullable<NonNullable<NonNullable<MachineCapabilitiesResponse['results'][string]>['data']>['developmentStatus']>['plugins'] = [],
    pendingChanges: readonly unknown[] = [],
    developmentRoots: NonNullable<NonNullable<NonNullable<MachineCapabilitiesResponse['results'][string]>['data']>['developmentStatus']>['roots'] = [],
): MachineCapabilitiesResponse {
    return {
        protocolVersion: 1,
        results: {
            [MARKETPLACE_CAPABILITY_ID]: {
                ok: true,
                checkedAt: Date.now(),
                data: {
                    installedPlugins,
                    developmentActions: { create: true },
                    developmentStatus: { roots: developmentRoots, plugins: developmentPlugins },
                    pendingChanges,
                },
            },
        },
    };
}

function capabilityRefreshRequests() {
    return machineCapabilityDetectRpc.mock.calls.map(([request]) => request).filter(request => request.payload.bypassCache === true);
}

function flushAsync(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Walks up from a rendered node to the nearest accessible/live-region
 * announcement parent. Detail rows that assistive technology can traverse
 * individually have no such ancestor; rows swallowed by an aggregate
 * accessible parent do.
 */
function closestAccessibleAnnouncementAncestor(node: ReactTestInstance | null): ReactTestInstance | null {
    let current = node?.parent ?? null;
    while (current !== null) {
        if (current.props?.accessible === true || typeof current.props?.accessibilityLiveRegion === 'string') {
            return current;
        }
        current = current.parent;
    }
    return null;
}

function findDevelopmentPluginAction(
    screen: Awaited<ReturnType<typeof renderSettingsView>>,
    pluginId: string,
    actionId: 'editWithAgent' | 'test' | 'pack' | 'unregister',
): ItemAction | undefined {
    const rowActions = screen.findAllByType(ItemRowActions).find((node) =>
        node.props.overflowTriggerTestID === `settings.plugins.management.development.${pluginId}.actions.overflow`);
    const actions: ItemAction[] = rowActions?.props.actions ?? [];
    return actions.find((action) => action.id === actionId);
}




function findDiscoverSourceFilter(screen: Awaited<ReturnType<typeof renderSettingsView>>): ReactTestInstance | null {
    return screen.findAll((node) => node.props?.testID === 'settings.plugins.marketplace.sourceFilter'
        && Array.isArray(node.props.items))[0] ?? null;
}

/** A rare operation in a plugin page's header `⋯` menu (update, roll back). */
function findDetailMenuAction(
    screen: Awaited<ReturnType<typeof renderSettingsView>>,
    pluginId: string,
    actionId: 'update' | 'rollback',
): Readonly<{ id: string; disabled?: boolean; onSelect: () => void }> | null {
    const menu = screen.findAll((node) => node.props?.testID === `settings.plugins.detail.${pluginId}.menu`
        && Array.isArray(node.props.actions))[0];
    return menu?.props.actions.find((action: { id: string }) => action.id === actionId) ?? null;
}

/**
 * An installed row's one inline control: its Enabled switch. Everything rarer
 * (update, roll back, uninstall) lives on the plugin's own page.
 */
function findInstalledRowToggle(
    screen: Awaited<ReturnType<typeof renderSettingsView>>,
    pluginId: string,
): Readonly<{ action: 'enable' | 'disable'; disabled: boolean; toggle: () => void }> | null {
    const prefix = `settings.plugins.marketplace.installed.${pluginId}.action.`;
    const toggle = screen.findAll((node) => typeof node.props?.testID === 'string'
        && node.props.testID.startsWith(prefix)
        && typeof node.props.onValueChange === 'function')[0];
    if (!toggle) return null;
    // Capture the handler of this render, as a pressed control would hold it.
    const onValueChange = toggle.props.onValueChange as (value: boolean) => void;
    const value = Boolean(toggle.props.value);
    return {
        action: toggle.props.testID.slice(prefix.length) as 'enable' | 'disable',
        disabled: Boolean(toggle.props.disabled),
        toggle: () => onValueChange(!value),
    };
}

/**
 * Starts one lifecycle operation from a plugin page: roll back lives in the
 * header `⋯` menu, uninstall and forget trust in the leave row.
 */
function pressDetailLifecycleAction(
    screen: Awaited<ReturnType<typeof renderSettingsView>>,
    pluginId: string,
    method: 'rollback' | 'uninstall' | 'forgetTrust',
): void {
    if (method === 'rollback') {
        const action = findDetailMenuAction(screen, pluginId, 'rollback');
        if (!action) throw new Error(`Expected the ${pluginId} page menu to offer rollback`);
        action.onSelect();
        return;
    }
    screen.pressRow(`settings.plugins.detail.${pluginId}.action.${method}`);
}

/** Flips a plugin page's header "Enabled" switch. */
function toggleDetailEnabled(screen: Awaited<ReturnType<typeof renderSettingsView>>, testID: string): void {
    const toggle = screen.findAll((node) => node.props?.testID === testID
        && typeof node.props.onValueChange === 'function')[0];
    if (!toggle) throw new Error(`Expected the enabled switch ${testID}`);
    toggle.props.onValueChange(!toggle.props.value);
}

/** Whether `node` renders inside `ancestor`, used to prove a fact belongs to one row. */
function isRenderedWithin(node: ReactTestInstance | null, ancestor: ReactTestInstance | null): boolean {
    if (!node || !ancestor) return false;
    let current: ReactTestInstance | null = node.parent ?? null;
    while (current !== null) {
        if (current === ancestor) return true;
        current = current.parent;
    }
    return false;
}

installSettingsViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Pressable: 'Pressable',
            Text: 'Text',
            TextInput: 'TextInput',
            Platform: {
                OS: 'web',
                select: (options: any) => (options && 'default' in options ? options.default : undefined),
            },
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: (...args) => modalAlertMock(...args),
                alertAsync: (...args) => modalAlertAsyncMock(...args),
                show: (...args) => modalShowMock(...args),
                confirm: (...args) => modalConfirmMock(...args),
                prompt: (...args) => modalPromptMock(...args),
            },
        }).module;
    },
    storage: 'real',
    // The shared runtime's own mock convention (`key` or `key(param=value,...)`)
    // is used verbatim — no suite-local translation override, so every
    // parameterized-string assertion below describes the one shape the testkit
    // produces for any suite.
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock();
    },
});

// Whether a side pane exists is the platform's answer; a test that follows a plugin to its own page
// says it runs where there is none (a phone).
const deviceTypeOverride = vi.hoisted(() => ({ value: null as 'phone' | null }));
afterEach(() => {
    deviceTypeOverride.value = null;
});
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return { ...actual, useDeviceType: () => deviceTypeOverride.value ?? actual.useDeviceType() };
});

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { answerMachineProjectionDescribeAtRpcBoundary } = await import('@/dev/testkit/mocks/machineProjectionRpc');
    const { waitForNetworkResponseForTests } = await import('@/dev/testkit/mocks/runtimeFetch');
    const describe = answerMachineProjectionDescribeAtRpcBoundary(machineContributionRegistryProjectionDescribeMock);
    return {
        machineRpcWithServerScope(input: Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')['machineRpcWithServerScope']>[0]) {
            input.onIssued?.();
            switch (input.method) {
                case RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE:
                    projectionDescribeRpc(input);
                    return describe(input);
                case RPC_METHODS.CAPABILITIES_DETECT:
                    return waitForNetworkResponseForTests(Promise.resolve(machineCapabilityDetectRpc(input)), input.signal);
                case RPC_METHODS.CAPABILITIES_INVOKE:
                    return machineCapabilityInvokeRpc(input);
                case RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_GET:
                case RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_MUTATE:
                    return Promise.resolve({
                        status: 'success',
                        snapshot: { protocolVersion: 1, revision: 1, profiles: [], pausedSources: [] },
                    });
                default:
                    return machineRpcWithServerScopeMock(input);
            }
        },
    };
});

afterEach(async () => {
    // Retire mounted readers before clearing their HTTP/credential boundaries.
    standardCleanup();
    clearDaemonMergedProjectionCacheForTests();
    resetSessionDraftRepositoryForTests();
    publishAppliedActiveServerRuntimeAvailability(false);
    storage.setState(storage.getInitialState(), true);
    await lifecycleHomes.reset();
    machineCapabilityInvokeRpc.mockReset();
    machineCapabilityDetectRpc.mockReset();
    machineContributionRegistryProjectionDescribeMock.mockReset();
    projectionDescribeRpc.mockClear();
    machineRpcWithServerScopeMock.mockReset();
    routerPushSpy.mockReset();
    navigationSetOptionsSpy.mockReset();
    modalAlertMock.mockReset();
    modalShowMock.mockReset();
    modalPromptMock.mockReset();
    modalConfirmMock.mockReset();
    modalAlertAsyncMock.mockClear();
    screenFocusState.value = true;
    resetServerFeaturesClientForTests();
    vi.unstubAllGlobals();
});

beforeEach(async () => {
    clearDaemonMergedProjectionCacheForTests();
    lifecycleActionBoundary.mockReset();
    lifecycleActionBoundary.mockImplementation(async ({ actionId, input }: { actionId: string; input: { pluginId?: string; id?: string; targetDir?: string } }) => ({
        ok: true, result: actionId === 'plugins.scaffold'
            ? { ok: true, kind: 'plugins_scaffold', plugin: { pluginId: input.id }, createdPaths: { targetDir: input.targetDir } }
            : { ok: true, kind: actionId.replaceAll('.', '_'),
                action: actionId === 'plugins.trust.forget' ? 'forgetTrust'
                    : actionId === 'plugins.update_policy.set' ? 'setUpdatePolicy' : actionId.slice('plugins.'.length),
                pluginId: input.pluginId, change: { kind: 'committed' } },
    }));
    for (const [name, serverUrl, serverIdentityId] of [
        ['Server A', 'https://server-a', 'srv_identity-a'],
        ['Server B', 'https://server-b', 'srv_identity-b'],
    ] as const) {
        const homeId = await lifecycleHomes.addHome({ name, serverUrl, serverIdentityId,
            accountId: 'account-a', currentAccount: true, active: false });
        const features = marketplaceFeatures(serverIdentityId, true);
        lifecycleHomes.answer(homeId, '/v1/features', { body: features });
        lifecycleHomes.answer(homeId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId: homeId, snapshot: { status: 'ready', features } });
        lifecycleHomes.answer(homeId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: Object.fromEntries(lifecycleActionIds.map(id => [id, ['ui']])) },
        } } } });
        const machines = ['machine-1', 'machine-2'].map(id => ({
            ...createPlainMachineRowFixture({ id, accountId: 'account-a' }),
            installationId: `${id}-installation`, runnerContentKeyBinding: null,
        }));
        lifecycleHomes.answer(homeId, '/v1/machines', { body: machines });
        // Exact admission and its batched transport share these same published
        // rows through the Home testkit; a census alone grants no authority.
        for (const machine of machines) {
            lifecycleHomes.answer(homeId, `/v1/machines/${machine.id}`, { body: { machine } });
        }
        for (const actionId of lifecycleActionIds) lifecycleHomes.answer(homeId, `/v1/actions/${actionId}`, { select: async body => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
            const execution = await lifecycleActionBoundary({ actionId, ...request });
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: request.requestId, execution }) };
        } });
    }
    await selectActiveHome('server-a');
    await setMachineAdministrationTargetFixture();
    initialContentProjectionRevision = readContentProjectionRevision();
    machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
    machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
        supported: true,
        projection: {
            v: 2,
            generation: 1,
            familiesById: {},
            installedPackagesById: {},
            agentsById: {},
            actionsById: {},
            resourcesById: {},
            diagnostics: [],
        },
    });
    modalPromptMock.mockResolvedValue(null);
    modalConfirmMock.mockResolvedValue(true);
    modalShowMock.mockImplementation((config: Readonly<{
        chrome?: Readonly<{ testID?: string }>;
        props?: Readonly<{
            review?: Readonly<{ optionalHostAccess: readonly Readonly<{ id: string }>[] }>;
            onResolve?: (result: Readonly<{
                approved: boolean;
                optionalSelections: readonly Readonly<{ accessId: string; selected: boolean }>[];
            }>) => void;
        }>;
    }>) => {
        if (config.chrome?.testID === 'settings.plugins.installReview') {
            config.props?.onResolve?.({
                approved: true,
                optionalSelections: (config.props.review?.optionalHostAccess ?? []).map((entry) => ({
                    accessId: entry.id,
                    selected: false,
                })),
            });
        }
        return 'plugin-install-review-modal';
    });
});

// Load real screen owners after boundary setup, outside behavior deadlines.
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } =
    await import('@/dev/testkit/harness/homeGovernanceHarness');
const lifecycleActionIds = ['plugins.enable', 'plugins.disable', 'plugins.rollback', 'plugins.uninstall', 'plugins.trust.forget', 'plugins.update_policy.set', 'plugins.scaffold'] as const;
const lifecycleHomes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(lifecycleHomes);
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { getMachineContributionRegistryProjectionRevision, getMachineContributionRegistryProjectionAuthorityRevision } =
    await import('@/sync/ops/machineContributionRegistryProjectionRevision');

function readContentProjectionRevision(): number {
    const scope = { machineId: 'machine-1', serverId: initialHomeScope.serverId };
    return getMachineContributionRegistryProjectionRevision(scope) - getMachineContributionRegistryProjectionAuthorityRevision(scope);
}

let initialContentProjectionRevision: number;
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');

function marketplaceFeatures(serverIdentityId: string, webhooksEnabled: boolean) {
    return createRootLayoutFeaturesResponse({
        features: { plugins: { enabled: true, webhooks: { enabled: webhooksEnabled } } },
        capabilities: { serverIdentity: { serverIdentityId } },
    });
}

async function selectActiveHome(serverId: string): Promise<void> {
    await setActiveServerId(serverId, { scope: 'device' });
    const snapshot = getActiveServerSnapshot();
    storage.getState().activateProfileScope({ serverId: snapshot.serverId, accountId });
    storage.setState({ endpointStatus: 'online' });
    publishAppliedActiveServerSnapshot(snapshot);
}
const { Switch: NativeSwitch } = await import('react-native');
const { usePluginSettingsScreenState } = await import('./model/usePluginSettingsScreenState');
const { PluginDevelopmentScreen } = await import('./development/PluginDevelopmentScreen');
const { PluginSettingsHomeScreen } = await import('./PluginSettingsHomeScreen');
const { PluginDetailScreen } = await import('./detail/PluginDetailScreen');
const { PluginDiagnosticsScreen } = await import('./diagnostics/PluginDiagnosticsScreen');
const { PluginListingScreen } = await import('./listing/PluginListingScreen');

async function refreshPresentedMachineTruth(arrangeRpcResponse: () => void): Promise<void> {
    const model = await renderHook(() => usePluginSettingsScreenState());
    await waitForHomeGovernance(() => expect(model.getCurrent().daemonOperationsAvailable).toBe(true));
    arrangeRpcResponse();
    await act(async () => { model.getCurrent().refreshPluginTruth(); });
    await waitForHomeGovernance(() => expect(capabilityRefreshRequests()).toHaveLength(1));
    await act(async () => { await flushAsync(); });
}

describe('PluginSettingsHomeScreen', () => {
    it.each(['create', 'createWithAgent'])('keeps the complete %s draft editable until scaffold submission', async (action) => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await act(async () => { screen.pressByTestId(`settings.plugins.management.development.action.${action}`); });
        const form = modalShowMock.mock.calls.at(-1)?.[0]?.props?.form as import('@/components/plugins/actions/actionInputForm').ActionInputForm | undefined;
        expect(form).toBeDefined();
        if (!form) throw new Error('Expected the canonical authoring form');
        expect(form.getFields().map((field) => field.path)).toEqual(['targetDir', 'displayName', 'pluginId', 'ui']);
        const draft = { targetDir: '/workspace/plugin', displayName: 'Working Plugin', pluginId: 'com.example.working', ui: 'hostedWeb' };
        form.replaceInput(draft);
        expect(form.isRetired()).toBe(false);
        expect(form.getInput()).toEqual(draft);
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(modalPromptMock).not.toHaveBeenCalled();
    });

    it('does not claim an empty installation list before the first successful read', async () => {
        const response = createDeferred<MachineCapabilitiesResponse>();
        machineCapabilityDetectRpc.mockReturnValue(response.promise);
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(screen.findRow('settings.plugins.marketplace.installed.empty')).toBeFalsy();
        expect(screen.findByTestId('settings.plugins.marketplace.installed:skeleton-row')).toBeTruthy();

        await act(async () => { response.resolve(createCapabilitiesResponse([])); });
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('settings.plugins.marketplace.installed:skeleton-row')).toBeFalsy();
            expect(screen.findRow('settings.plugins.marketplace.installed.empty')).toBeTruthy();
        });
        // Nothing installed and nothing included: one Add, in the body; the header has none.
        expect(screen.findByTestId('settings.plugins.add')).toBeNull();
        await act(async () => { screen.pressByTestId('settings.plugins.marketplace.installed.empty.add'); });
        expect(modalShowMock.mock.calls.at(-1)?.[0]?.chrome?.testID).toBe('plugins.add');
        expect(screen.findByTestId('settings.plugins.management.view:discover')).toBeNull();
    });

    it('keeps the header Add and says quietly that nothing was added when only included plugins are listed', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([createInstalledPlugin({
            pluginId: 'happier.agent.claude', title: 'Claude', version: '1.0.0',
            source: { kind: 'bundled', locator: 'claude' } as InstalledPluginEntry['source'],
        })]));
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        // Settled first: once the machine answered, the page says that nothing was added, as an invitation or a line.
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('settings.plugins.marketplace.installed.nothingAdded')
                ?? screen.findByTestId('settings.plugins.marketplace.installed.empty')).toBeTruthy();
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.nothingAdded')).toBeTruthy();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.empty.add')).toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.empty')).toBeNull();
        await act(async () => { screen.pressByTestId('settings.plugins.add'); });
        expect(modalShowMock.mock.calls.at(-1)?.[0]?.chrome?.testID).toBe('plugins.add');
    });

    it.each(['unselected', 'offline', 'missing'] as const)('only describes a disconnected machine when a target is selected: %s', async (kind) => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        if (kind === 'unselected') {
            machineAdministrationFixture.activeMachines = [];
            machineAdministrationFixture.machineListByServerId = {};
            clearMachineAdministrationTargetFixture();
        } else if (kind === 'offline') {
            const offlineMachine = { ...machineAdministrationFixture.activeMachines[0]!, active: false, activeAt: 0 };
            const home = lifecycleHomes.findByServerUrl('https://server-a');
            if (!home) throw new Error('Expected the selected Home fixture');
            const publishedRow = createPlainMachineRowFixture({ id: offlineMachine.id, accountId, machine: offlineMachine });
            lifecycleHomes.answer(home.serverId, '/v1/machines', { body: [publishedRow] });
            lifecycleHomes.answer(home.serverId, `/v1/machines/${offlineMachine.id}`, { body: { machine: publishedRow } });
            machineAdministrationFixture.activeMachines = [offlineMachine];
            machineAdministrationFixture.machineListByServerId['server-a'] = [offlineMachine];
            await publishMachineInventoryForTest({ serverId: 'server-a', accountId }, [offlineMachine]);
            syncAdministrationTargetBoundary();
        } else {
            machineAdministrationFixture.activeMachines = [];
            machineAdministrationFixture.machineListByServerId = {};
            syncAdministrationTargetBoundary();
        }
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await waitForHomeGovernance(() => {
            expect(Boolean(screen.findRow('settings.plugins.marketplace.readOnlySnapshot'))).toBe(kind !== 'unselected');
        });
        expect(screen.findRow('settings.plugins.marketplace.installed.empty')).toBeFalsy();
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
    });

    it('reads an online machine it cannot resolve yet as checking, never as disconnected or empty', async () => {
        const pending = { ...machineAdministrationFixture.activeMachines[0]!, availability: undefined } satisfies Machine;
        machineAdministrationFixture.activeMachines = [pending];
        machineAdministrationFixture.machineListByServerId['server-a'] = [pending];
        syncAdministrationTargetBoundary();
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });
        expect(screen.findRow('settings.plugins.marketplace.readOnlySnapshot')).toBeFalsy();
        expect(screen.findRow('settings.plugins.marketplace.installed.empty')).toBeFalsy();
        expect(screen.findByTestId('settings.plugins.marketplace.installed:skeleton-row')).toBeTruthy();
    });

    it('keeps Account data recovery for removed plugins on Diagnostics, off the everyday Plugins page', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        const home = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(home.findRow('settings.plugins.accountDataErase')).toBeFalsy();
        expect(home.findRow('settings.plugins.diagnostics')?.props.onPress).toBeTypeOf('function');
        await act(async () => { home.pressRow('settings.plugins.diagnostics'); });
        expect(routerPushSpy).toHaveBeenCalledWith('/settings/plugins/diagnostics');
        const diagnostics = await renderInAppPanes(React.createElement(PluginDiagnosticsScreen));
        expect(diagnostics.findRow('settings.plugins.accountDataErase')?.props.onPress).toBeTypeOf('function');
    });

    it.each(['home', 'detail'] as const)('offers cold capability failure recovery on %s without claiming absence', async (route) => {
        machineCapabilityDetectRpc.mockRejectedValueOnce(new Error('Capability transport unavailable'));
        const element = route === 'home'
            ? React.createElement(PluginSettingsHomeScreen)
            : React.createElement(PluginDetailScreen, { pluginId: 'unread-plugin' });
        const screen = await renderInAppPanes(element);
        await act(async () => { await flushAsync(); await flushAsync(); });
        const retryTestID = route === 'home'
            ? 'settings.plugins.marketplace.readOnlySnapshot-retry'
            : 'settings.plugins.detail.readOnlySnapshot-retry';
        expect(screen.findRow(retryTestID)).toBeTruthy();
        expect(screen.findRow('settings.plugins.marketplace.installed.empty')).toBeFalsy();
        // The Account-wide inventory is an independent read while the selected
        // daemon's failed read remains recoverable from the notice above it.
        expect(Boolean(screen.findByTestId('settings.plugins.marketplace.installed:skeleton-row'))).toBe(route === 'home');
        await act(async () => {
            screen.pressRow(retryTestID);
            await flushAsync();
        });
        expect(capabilityRefreshRequests()).toHaveLength(1);
    });

    it('routes plugin capabilities to the exact Administration target rather than active first-machine selection', async () => {
        await setMachineAdministrationTargetFixture({
            serverIdentityId: 'srv_identity-b',
            serverId: 'server-b',
            machineId: 'admin-machine-b',
            daemonStateVersion: 7,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));

        await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        await waitForHomeGovernance(() => expect(machineCapabilityDetectRpc).toHaveBeenCalledWith(
            expect.objectContaining({ machineId: 'admin-machine-b', serverId: 'server-b', accountId }),
        ));
    });

    it('links to plugin webhook administration from the canonical Plugins settings surface', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        expect(screen.findRow('settings.plugins.webhooks')).toBeTruthy();

        await act(async () => {
            screen.pressRow('settings.plugins.webhooks');
        });

        expect(routerPushSpy).toHaveBeenCalledWith('/settings/plugins/webhooks');
    });

    it('links to Sources & registries outside the Discover view', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        expect(screen.findRow('settings.plugins.sources')).toBeTruthy();
        await act(async () => { screen.pressRow('settings.plugins.sources'); });
        expect(routerPushSpy).toHaveBeenCalledWith('/settings/plugins/sources');
    });

    it('hides the webhook administration entry when the server webhook feature is unavailable', async () => {
        const activeServerId = getActiveServerId();
        primeServerFeaturesSnapshot({
            serverId: activeServerId,
            snapshot: { status: 'ready', features: marketplaceFeatures(initialHomeScope.serverId, false) },
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        expect(screen.findRow('settings.plugins.webhooks')).toBeNull();
    });

    it('keeps installed management and its tools in Settings while discovery opens the Store', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'com.acme.installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
            rollbackAvailability: 'available',
        });
        const capabilityState = createCapabilitiesResponse([installedPlugin]);
        machineCapabilityDetectRpc.mockResolvedValue(capabilityState);
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 12,
                familiesById: {},
                installedPackagesById: {
                    'com.acme.installed-plugin': {
                        id: 'com.acme.installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        occurrenceId: '12',
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                diagnostics: [createPluginDiagnosticRecord({
                    id: 'com.acme.installed-plugin:normalization:capability-missing:0',
                    pluginId: 'com.acme.installed-plugin',
                    severity: 'warning',
                    code: 'plugin_runtime_capability_missing',
                    message: 'Missing actions capability',
                })],
            },
        });

        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        const developmentEntry = screen.findRow('settings.plugins.development');
        const diagnosticsEntry = screen.findRow('settings.plugins.diagnostics');

        expect(screen.findByTestId('settings.plugins.management.view:installed')).toBeNull();
        expect(screen.findByTestId('settings.plugins.management.view:discover')).toBeNull();
        expect(screen.findByTestId('settings.plugins.add')).toBeTruthy();
        expect(developmentEntry).toBeTruthy();
        expect(diagnosticsEntry).toBeTruthy();
        expect(screen.findRow('settings.plugins.sources')).toBeTruthy();

        await act(async () => { screen.pressByTestId('settings.plugins.browseInStore'); });
        expect(routerPushSpy).toHaveBeenCalledWith('/plugins?view=browse');
        expect(screen.findRow('settings.plugins.marketplace.search')).toBeFalsy();
        expect(findDiscoverSourceFilter(screen)).toBeNull();
        expect(screen.findRow('settings.plugins.marketplace.installed.com.acme.installed-plugin')).toBeTruthy();
        expect(screen.findRow('settings.plugins.management.development.empty')).toBeFalsy();
        expect(screen.findRow('settings.plugins.registryDiagnostic.plugin_runtime_capability_missing.0')).toBeFalsy();
        expect(screen.findByTestId('settings.plugins.management.view:activity')).toBeFalsy();
    }, 120_000);



    it('uses daemon-projected development diagnostics and exposes only source-scoped safe author actions', async () => {
        const ordinaryPathPlugin = createInstalledPlugin({
            pluginId: 'ordinary-path-plugin',
            title: 'Ordinary Path Plugin',
            version: '1.0.0',
            source: {
                kind: 'path',
                locator: '/plugins/ordinary-path-plugin',
            },
        });
        const archivePlugin = createInstalledPlugin({
            pluginId: 'archive-plugin',
            title: 'Archive Plugin',
            version: '2.0.0',
            source: {
                kind: 'archive',
                locator: '/plugins/archive-plugin.tgz',
                devWatch: true,
            },
        });
        const developmentPlugin = createInstalledPlugin({
            pluginId: 'development-plugin',
            title: 'Development Plugin',
            version: '3.0.0-dev',
            source: {
                kind: 'path',
                locator: '/plugins/development-plugin',
                devWatch: true,
            },
            compatibility: {
                status: 'incompatible',
                diagnostics: [],
            },
            diagnostics: [],
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([
                ordinaryPathPlugin,
                archivePlugin,
                developmentPlugin,
            ], [{
                pluginId: 'development-plugin',
                sourceRootPath: '/plugins/development-plugin',
                phase: 'retained_incumbent',
                occurrenceId: 'occurrence-development-plugin',
                diagnostic: {
                    code: 'plugin_development_watch_warning',
                    message: 'Development watch diagnostic',
                },
            }], [], [{
                kind: 'explicit',
                rootPath: '/plugins/development-plugin',
                trusted: true,
                persisted: true,
            }]));
        machineCapabilityInvokeRpc.mockResolvedValue({ ok: true, result: { action: 'test', pluginId: 'development-plugin' } });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        const developmentRow = screen.findRow('settings.plugins.management.development.development-plugin');
        expect(developmentRow).toBeTruthy();
        expect(screen.findByTestId('settings.plugins.management.development.development-plugin.details')?.props.selectable).toBe(true);
        expect(screen.getTextContent()).toContain('Development Plugin');
        expect(screen.getTextContent()).toContain('3.0.0-dev');
        expect(screen.getTextContent()).toContain('development-plugin');
        expect(screen.getTextContent()).toContain('/plugins/development-plugin');
        expect(screen.getTextContent()).toContain('Not compatible');
        expect(screen.getTextContent()).toContain('Development watch diagnostic');
        expect(developmentRow?.props.onPress).toBeUndefined();

        expect(screen.findRow('settings.plugins.management.development.ordinary-path-plugin')).toBeFalsy();
        expect(screen.findRow('settings.plugins.management.development.archive-plugin')).toBeFalsy();
        expect(screen.findRow('settings.plugins.management.development.empty')).toBeFalsy();
        expect(screen.findRow('settings.plugins.management.development.development-plugin.action.reload')).toBeFalsy();
        expect(screen.findRow('settings.plugins.management.development.action.create')?.props.disabled).toBeFalsy();
        expect(findDevelopmentPluginAction(screen, 'development-plugin', 'test')?.disabled).toBe(false);
        expect(findDevelopmentPluginAction(screen, 'development-plugin', 'pack')?.disabled).toBe(false);
        expect(findDevelopmentPluginAction(screen, 'development-plugin', 'unregister')?.disabled).toBe(false);

        await act(async () => {
            screen.pressByTestId('settings.plugins.management.development.action.create');
            await flushAsync();
            await flushAsync();
            await flushAsync();
            await flushAsync();
        });

        const createForm = modalShowMock.mock.calls.at(-1)?.[0]?.props?.form as import('@/components/plugins/actions/actionInputForm').ActionInputForm;
        createForm.replaceInput({ targetDir: '/workspace/plugins/new-plugin', displayName: 'New Plugin', pluginId: 'acme.new-plugin', ui: 'reactNative' });
        await act(async () => { await createForm.submit(); await flushAsync(); });

        // Submitting the complete scaffold form is the creation decision; no
        // redundant confirmation sits between the author and the daemon.
        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.scaffold')).toEqual([
            expect.objectContaining({ input: expect.objectContaining({
                target: { kind: 'machine', machineId: 'machine-1' },
                input: {
                    machineId: 'machine-1',
                    targetDir: '/workspace/plugins/new-plugin',
                    name: 'New Plugin',
                    id: 'acme.new-plugin',
                    ui: 'reactNative',
                },
            }) }),
        ]);


        // The author sees every canonical scaffold surface, including the
        // declarative default shared with the CLI.
        expect(createForm.getFields().find((field) => field.path === 'ui')?.options?.map((option) => option.value)).toEqual(['declarative', 'hostedWeb', 'reactNative']);

        await act(async () => {
            screen.pressByTestId('settings.plugins.management.development.action.create');
            await flushAsync();
            await flushAsync();
            await flushAsync();
            await flushAsync();
        });
        const plainForm = modalShowMock.mock.calls.at(-1)?.[0]?.props?.form as import('@/components/plugins/actions/actionInputForm').ActionInputForm;
        plainForm.replaceInput({ targetDir: '/workspace/plugins/plain-plugin', displayName: 'Plain Plugin', pluginId: 'acme.plain-plugin', ui: 'declarative' });
        await act(async () => { await plainForm.submit(); await flushAsync(); });
        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.scaffold').at(-1)).toMatchObject({
            input: { input: {
                    machineId: 'machine-1',
                    targetDir: '/workspace/plugins/plain-plugin',
                    name: 'Plain Plugin',
                    id: 'acme.plain-plugin',
                    ui: 'declarative',
            } },
        });
    });

    it('re-resolves Edit with Agent through the selected daemon before opening an ordinary New Session', async () => {
        const accountScope = initialHomeScope;
        const developmentPlugin = createInstalledPlugin({
            pluginId: 'development-plugin',
            title: 'Development Plugin',
            version: '3.0.0-dev',
            source: {
                kind: 'path',
                locator: '/plugins/development-plugin',
                devWatch: true,
            },
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([developmentPlugin], [{
                pluginId: 'development-plugin',
                sourceRootPath: '/plugins/development-plugin',
                phase: 'active',
                occurrenceId: 'occurrence-development-plugin',
            }]));
        machineCapabilityInvokeRpc.mockResolvedValue({
            ok: true,
            result: {
                action: 'edit',
                pluginId: 'development-plugin',
                sourceRootPath: '/plugins/current-development-plugin',
                sessionDirectory: '/plugins/current-development-plugin',
            },
        });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });

        await act(async () => {
            findDevelopmentPluginAction(screen, 'development-plugin', 'editWithAgent')?.onPress?.();
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalled());
        });

        expect(machineCapabilityInvokeRpc).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            method: RPC_METHODS.CAPABILITIES_INVOKE,
            payload: {
                id: MARKETPLACE_CAPABILITY_ID,
                method: 'edit',
                params: { pluginId: 'development-plugin' },
            },
        }));
        const route = routerPushSpy.mock.calls.at(-1)?.[0] as Readonly<{
            pathname: string;
            params: Readonly<{ draftId: string }>;
        }>;
        expect(route).toEqual({
            pathname: '/new',
            params: { draftId: expect.any(String) },
        });
        const draftScope = { ...accountScope, serverId: resolveServerProfileScopeIdForIdentifier(accountScope.serverId) };
        expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId: route.params.draftId })).toMatchObject({
            input: '/plugins/current-development-plugin\n\nsettingsPlugins.developmentEditWithAgentPrompt(pluginId=development-plugin)',
            selectedMachineId: 'machine-1',
            targetServerId: 'server-a',
            selectedPath: '/plugins/current-development-plugin',
            executionTarget: {
                kind: 'machine',
                target: { serverId: 'server-a', machineId: 'machine-1' },
            },
            entryIntent: 'session',
        });
    });

    it('keeps a single-file Edit subject in the prompt while seeding its containing directory', async () => {
        const accountScope = initialHomeScope;
        const developmentPlugin = createInstalledPlugin({
            pluginId: 'development-plugin',
            title: 'Development Plugin',
            version: '3.0.0-dev',
            source: {
                kind: 'path',
                locator: '/plugins/stale-plugin.ts',
                devWatch: true,
            },
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([developmentPlugin], [{
                pluginId: 'development-plugin',
                sourceRootPath: '/plugins/stale-plugin.ts',
                phase: 'active',
                occurrenceId: 'occurrence-development-plugin',
            }]));
        machineCapabilityInvokeRpc.mockResolvedValue({
            ok: true,
            result: {
                action: 'edit',
                pluginId: 'development-plugin',
                sourceRootPath: '/plugins/current-plugin.ts',
                sessionDirectory: '/plugins',
            },
        });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });

        await act(async () => {
            findDevelopmentPluginAction(screen, 'development-plugin', 'editWithAgent')?.onPress?.();
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalled());
        });

        const route = routerPushSpy.mock.calls.at(-1)?.[0] as Readonly<{
            pathname: string;
            params: Readonly<{ draftId: string }>;
        }>;
        const draftScope = { ...accountScope, serverId: resolveServerProfileScopeIdForIdentifier(accountScope.serverId) };
        expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId: route.params.draftId })).toMatchObject({
            input: '/plugins/current-plugin.ts\n\nsettingsPlugins.developmentEditWithAgentPrompt(pluginId=development-plugin)',
            selectedMachineId: 'machine-1',
            targetServerId: 'server-a',
            selectedPath: '/plugins',
        });
    });

    it.each([
        ['plugin-not-found', 'Installed plugin was not found'],
        ['plugin-development-source-unavailable', 'Installed plugin is not an admitted development source'],
    ])('does not open New Session when the daemon rejects a stale Edit target with %s', async (code, message) => {
        const developmentPlugin = createInstalledPlugin({
            pluginId: 'development-plugin',
            title: 'Development Plugin',
            version: '3.0.0-dev',
            source: {
                kind: 'path',
                locator: '/plugins/stale-development-plugin',
                devWatch: true,
            },
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([developmentPlugin], [{
                pluginId: 'development-plugin',
                sourceRootPath: '/plugins/stale-development-plugin',
                phase: 'active',
                occurrenceId: 'occurrence-development-plugin',
            }]));
        machineCapabilityInvokeRpc.mockResolvedValue({
            ok: false,
            error: { code, message },
        });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });

        await act(async () => {
            findDevelopmentPluginAction(screen, 'development-plugin', 'editWithAgent')?.onPress?.();
            await flushAsync();
        });

        expect(machineCapabilityInvokeRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: RPC_METHODS.CAPABILITIES_INVOKE,
            payload: {
                id: MARKETPLACE_CAPABILITY_ID,
                method: 'edit',
                params: { pluginId: 'development-plugin' },
            },
        }));
        expect(modalAlertMock).toHaveBeenCalledWith('common.error', expect.any(String));
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('creates through the deterministic scaffold owner before opening Create with Agent in that plugin root', async () => {
        const accountScope = initialHomeScope;
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        lifecycleActionBoundary.mockResolvedValue({ ok: true, result: { ok: true, kind: 'plugins_scaffold',
            plugin: { pluginId: 'acme.agent-plugin' }, createdPaths: { targetDir: '/workspace/plugins/agent-plugin' } } });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });

        await act(async () => {
            screen.pressByTestId('settings.plugins.management.development.action.createWithAgent');
            await flushAsync();
            await flushAsync();
            await flushAsync();
            await flushAsync();
            await flushAsync();
        });
        const agentForm = modalShowMock.mock.calls.at(-1)?.[0]?.props?.form as import('@/components/plugins/actions/actionInputForm').ActionInputForm;
        agentForm.replaceInput({ targetDir: '/workspace/plugins/agent-plugin', displayName: 'Agent Plugin', pluginId: 'acme.agent-plugin', ui: 'reactNative' });
        await act(async () => {
            await agentForm.submit();
            await vi.waitFor(() => expect(routerPushSpy).toHaveBeenCalled());
        });

        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.scaffold')).toEqual([
            expect.objectContaining({ input: expect.objectContaining({
                target: { kind: 'machine', machineId: 'machine-1' },
                input: {
                    machineId: 'machine-1',
                    targetDir: '/workspace/plugins/agent-plugin',
                    name: 'Agent Plugin',
                    id: 'acme.agent-plugin',
                    ui: 'reactNative',
                },
            }) }),
        ]);
        const route = routerPushSpy.mock.calls.at(-1)?.[0] as Readonly<{
            pathname: string;
            params: Readonly<{ draftId: string }>;
        }>;
        expect(route.pathname).toBe('/new');
        const draftScope = { ...accountScope, serverId: resolveServerProfileScopeIdForIdentifier(accountScope.serverId) };
        expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId: route.params.draftId })).toMatchObject({
            input: 'settingsPlugins.developmentCreateWithAgentPrompt(pluginId=acme.agent-plugin)',
            selectedMachineId: 'machine-1',
            targetServerId: 'server-a',
            selectedPath: '/workspace/plugins/agent-plugin',
            executionTarget: {
                kind: 'machine',
                target: { serverId: 'server-a', machineId: 'machine-1' },
            },
            entryIntent: 'session',
        });
    });

    it('keeps create pending until the daemon settles and preserves the draft after failure', async () => {
        const deferred = createDeferred<void>();
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        lifecycleActionBoundary.mockImplementationOnce(async () => {
            await deferred.promise;
            return { ok: false, errorCode: 'scaffold_failed', error: 'Could not create scaffold' };
        });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await act(async () => {
            screen.pressByTestId('settings.plugins.management.development.action.create');
            await flushAsync();
        });
        const form = modalShowMock.mock.calls.at(-1)?.[0]?.props?.form as import('@/components/plugins/actions/actionInputForm').ActionInputForm;
        const draft = {
            targetDir: '/workspace/plugins/failed-plugin',
            displayName: 'Failed Plugin',
            pluginId: 'acme.failed-plugin',
            ui: 'declarative',
        };
        form.replaceInput(draft);
        let submitOutcome: Awaited<ReturnType<typeof form.submit>> | undefined;
        await act(async () => {
            void form.submit().then((outcome) => { submitOutcome = outcome; });
            await flushAsync();
        });

        expect(form.isSubmitting()).toBe(true);
        expect(form.isRetired()).toBe(false);
        expect(form.getInput()).toEqual(draft);

        deferred.resolve();
        await act(async () => { await flushAsync(); await flushAsync(); });

        expect(submitOutcome).toEqual({ kind: 'settled', outcome: { ok: false } });
        expect(form.isRetired()).toBe(false);
        expect(form.getInput()).toEqual(draft);
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('does not settle create successfully after the selected daemon authority changes', async () => {
        const deferred = createDeferred<void>();
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        lifecycleActionBoundary.mockImplementationOnce(async () => {
            await deferred.promise;
            return { ok: true, result: { ok: true, kind: 'plugins_scaffold',
                plugin: { pluginId: 'acme.stale-plugin' }, createdPaths: { targetDir: '/workspace/canonical/stale-plugin' } } };
        });

        const RerenderableDevelopmentScreen = PluginDevelopmentScreen as unknown as React.ComponentType<{ scopeToken: string }>;
        const screen = await renderInAppPanes(React.createElement(RerenderableDevelopmentScreen, { scopeToken: 'machine-1' }));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await act(async () => {
            screen.pressByTestId('settings.plugins.management.development.action.create');
            await flushAsync();
        });
        const form = modalShowMock.mock.calls.at(-1)?.[0]?.props?.form as import('@/components/plugins/actions/actionInputForm').ActionInputForm;
        const draft = {
            targetDir: '/workspace/requested/stale-plugin',
            displayName: 'Stale Plugin',
            pluginId: 'acme.stale-plugin',
            ui: 'declarative',
        };
        form.replaceInput(draft);
        let submitOutcome: Awaited<ReturnType<typeof form.submit>> | undefined;
        await act(async () => {
            void form.submit().then((outcome) => { submitOutcome = outcome; });
            await flushAsync();
        });

        await setMachineAdministrationTargetFixture({
            serverIdentityId: 'srv_identity-b',
            serverId: 'server-b',
            machineId: 'machine-2',
        });
        await selectActiveHome('server-b');
        await act(async () => {
            await screen.update(inAppPanes(React.createElement(RerenderableDevelopmentScreen, { scopeToken: 'machine-2' })));
            await flushAsync();
        });
        deferred.resolve();
        await act(async () => { await flushAsync(); await flushAsync(); });

        expect(submitOutcome).toEqual({ kind: 'settled', outcome: { ok: false } });
        expect(form.isRetired()).toBe(false);
        expect(form.getInput()).toEqual(draft);
        expect(screen.findByTestId('settings.plugins.management.development.createSettlement')).toBeFalsy();
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('retains the daemon create result inline and starts development from its exact source root without a success alert', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        lifecycleActionBoundary.mockResolvedValueOnce({ ok: true, result: { ok: true, kind: 'plugins_scaffold',
            plugin: { pluginId: 'acme.created-plugin' }, createdPaths: { targetDir: '/workspace/canonical/created-plugin' } } });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await act(async () => {
            screen.pressByTestId('settings.plugins.management.development.action.create');
            await flushAsync();
        });
        const form = modalShowMock.mock.calls.at(-1)?.[0]?.props?.form as import('@/components/plugins/actions/actionInputForm').ActionInputForm;
        form.replaceInput({
            targetDir: '/workspace/requested/created-plugin',
            displayName: 'Created Plugin',
            pluginId: 'acme.created-plugin',
            ui: 'declarative',
        });
        await act(async () => { await form.submit(); await flushAsync(); await flushAsync(); });

        const settlement = screen.findByTestId('settings.plugins.management.development.createSettlement');
        expect(settlement?.props.accessibilityLiveRegion).toBe('polite');
        expect(screen.getTextContent()).toContain('/workspace/canonical/created-plugin');
        expect(modalAlertMock).not.toHaveBeenCalledWith('common.success', expect.anything());

    });

    it('keeps daemon trust reviews out of Plugins because Inbox owns the decision', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([], [], [{
                kind: 'reviewRequired',
                reviewKind: 'projectTrust',
                pendingChangeId: 'pending-agent-1',
                review: { source: { kind: 'path', locator: '/workspace/plugins/agent-authored' } },
            }]));

        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await act(async () => {
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.management.pendingChanges.pending-agent-1')).toBeNull();
        expect(machineRpcWithServerScopeMock.mock.calls.some(([input]) => (input as { method?: string }).method === 'daemon.plugins.install.review.decide')).toBe(false);
    });
    it('cancels the inline development source draft without trusting or installing it', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await act(async () => { screen.pressByTestId('settings.plugins.management.development.action.develop'); });
        expect(screen.findByTestId('settings.plugins.development.sourceRootPath')).toBeTruthy();
        await act(async () => {
            screen.findByTestId('settings.plugins.development.sourceRootPath')?.props.onChangeText('/workspace/plugins/draft.mjs');
        });
        await act(async () => { screen.pressByTestId('settings.plugins.development.sourceRootPath.cancel'); });
        expect(screen.findByTestId('settings.plugins.development.sourceRootPath')).toBeNull();
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
        expect(modalConfirmMock).not.toHaveBeenCalled();
    });


    it('fails the local development affordance closed without admitted daemon development status', async () => {
        machineCapabilityDetectRpc.mockResolvedValue({
            protocolVersion: 1,
            results: { [MARKETPLACE_CAPABILITY_ID]: { ok: true, checkedAt: Date.now(), data: { installedPlugins: [] } } },
        });

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => {
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.management.development.action.develop')?.props.disabled).toBe(true);
        await act(async () => {
            screen.pressByTestId('settings.plugins.management.development.action.develop');
            await flushAsync();
        });
        expect(modalPromptMock).not.toHaveBeenCalled();
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
    });

    it('keeps cached development actions visible but disabled and non-mutating while daemon truth is stale', async () => {
        const developmentPlugin = createInstalledPlugin({
            pluginId: 'development-plugin',
            title: 'Development Plugin',
            version: '1.0.0-dev',
            source: { kind: 'path', locator: '/plugins/development-plugin', devWatch: true },
        });
        const capabilities = createCapabilitiesResponse([developmentPlugin], [{
            pluginId: 'development-plugin',
            sourceRootPath: '/plugins/development-plugin',
            phase: 'active',
            occurrenceId: 'occurrence-development-plugin',
        }]);
        machineCapabilityDetectRpc.mockResolvedValue(capabilities);

        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        await refreshPresentedMachineTruth(() => {
            machineCapabilityDetectRpc.mockRejectedValueOnce(new Error('Capability transport unavailable'));
        });
        expect(screen.findRow('settings.plugins.management.development.development-plugin')).toBeTruthy();
        expect(screen.findRow('settings.plugins.management.development.action.create')?.props.disabled).toBe(true);
        expect(findDevelopmentPluginAction(screen, 'development-plugin', 'test')?.disabled).toBe(true);
        expect(findDevelopmentPluginAction(screen, 'development-plugin', 'pack')?.disabled).toBe(true);

        await act(async () => {
            findDevelopmentPluginAction(screen, 'development-plugin', 'pack')?.onPress?.();
            await flushAsync();
        });
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
    });

    it('keeps the last approved development-source snapshot visible when disconnect removes the active capability snapshot', async () => {
        const developmentPlugin = createInstalledPlugin({
            pluginId: 'development-plugin',
            title: 'Development Plugin',
            version: '1.0.0-dev',
            source: { kind: 'path', locator: '/plugins/development-plugin', devWatch: true },
        });
        const capabilities = createCapabilitiesResponse([developmentPlugin], [{
            pluginId: 'development-plugin',
            sourceRootPath: '/plugins/development-plugin',
            phase: 'active',
            occurrenceId: 'occurrence-development-plugin',
        }]);
        machineCapabilityDetectRpc.mockResolvedValue(capabilities);
        const screen = await renderInAppPanes(React.createElement(PluginDevelopmentScreen));
        await waitForHomeGovernance(() => {
            expect(screen.findRow('settings.plugins.management.development.development-plugin')).toBeTruthy();
        });
        await publishSelectedMachinePresence(false);

        expect(screen.findRow('settings.plugins.development.readOnlySnapshot')).toBeTruthy();
        expect(screen.findRow('settings.plugins.management.development.development-plugin')).toBeTruthy();
        expect(screen.findRow('settings.plugins.management.development.action.create')?.props.disabled).toBe(true);
        expect(findDevelopmentPluginAction(screen, 'development-plugin', 'test')?.disabled).toBe(true);
        expect(findDevelopmentPluginAction(screen, 'development-plugin', 'pack')?.disabled).toBe(true);
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
    });

    it('reports a projection failure instead of a disconnect and retries the projection from the notice', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: false,
            reason: 'error',
        });

        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        const notice = screen.findRow('settings.plugins.marketplace.readOnlySnapshot');
        expect(notice).toBeTruthy();
        expect(notice?.props.accessibilityLabel).not.toBe('settingsPlugins.readOnlySnapshot');
        expect(screen.findRow('settings.plugins.marketplace.readOnlySnapshot-retry')).toBeTruthy();
        expect(projectionDescribeRpc).toHaveBeenCalledTimes(1);

        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: { v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {}, resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [] },
        });
        await act(async () => {
            screen.pressRow('settings.plugins.marketplace.readOnlySnapshot-retry');
            await flushAsync();
            await flushAsync();
        });

        await vi.waitFor(() => expect(projectionDescribeRpc).toHaveBeenCalledTimes(2));
        expect(screen.findRow('settings.plugins.marketplace.readOnlySnapshot')).toBeFalsy();
    });


    it('keeps a loaded cached plugin snapshot read-only until same-version reconnect refreshes its Machine inventory', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
            rollbackAvailability: 'available',
        });
        const capabilities = createCapabilitiesResponse([installedPlugin]);
        const freshCapabilities = createDeferred<void>();
        const freshProjection = createDeferred<void>();
        let reconnecting = false;
        machineCapabilityDetectRpc.mockImplementation(async () => {
            if (reconnecting) await freshCapabilities.promise;
            return capabilities;
        });
        const readProjection = machineContributionRegistryProjectionDescribeMock.getMockImplementation()!;
        machineContributionRegistryProjectionDescribeMock.mockImplementation(async () => {
            if (reconnecting) await freshProjection.promise;
            return readProjection();
        });
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await waitForHomeGovernance(() => {
            expect(findInstalledRowToggle(screen, 'installed-plugin')?.disabled).toBe(false);
        });

        expect(screen.findRow('settings.plugins.marketplace.readOnlySnapshot')).toBeFalsy();
        expect(projectionDescribeRpc).toHaveBeenCalledTimes(1);
        const staleOnlineToggle = findInstalledRowToggle(screen, 'installed-plugin');
        expect(staleOnlineToggle).toMatchObject({ action: 'disable', disabled: false });
        const staleOnlineDisable = staleOnlineToggle?.toggle as (() => void);
        const detailScreen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await waitForHomeGovernance(() => {
            expect(detailScreen.findRow('settings.plugins.detail.installed-plugin.action.disable')?.props.disabled).toBe(false);
        });
        const initialCapabilityRequests = machineCapabilityDetectRpc.mock.calls.length;
        const initialProjectionRequests = projectionDescribeRpc.mock.calls.length;

        await publishSelectedMachinePresence(false);

        expect(screen.findRow('settings.plugins.marketplace.installed.installed-plugin')).toBeTruthy();
        expect(screen.findRow('settings.plugins.marketplace.readOnlySnapshot')).toBeTruthy();
        expect(screen.findByTestId('settings.plugins.management.view:installed')).toBeNull();

        // The retained row stays visible, but its one inline control (the
        // Enabled switch) is inert while the machine is away.
        const disconnectedToggle = findInstalledRowToggle(screen, 'installed-plugin');
        expect(disconnectedToggle).toMatchObject({ action: 'disable', disabled: true });

        await act(async () => {
            disconnectedToggle?.toggle();
            staleOnlineDisable();
            await flushAsync();
        });

        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.disable')).toHaveLength(0);
        expect(projectionDescribeRpc).toHaveBeenCalledTimes(initialProjectionRequests);

        expect(detailScreen.findRow('settings.plugins.detail.readOnlySnapshot')).toBeTruthy();
        expect(detailScreen.findRow('settings.plugins.detail.installed-plugin.action.reload')).toBeFalsy();
        expect(detailScreen.findRow('settings.plugins.detail.installed-plugin.action.disable')?.props.disabled).toBe(true);
        expect(findDetailMenuAction(detailScreen, 'installed-plugin', 'rollback')?.disabled).toBe(true);
        expect(detailScreen.findRow('settings.plugins.detail.installed-plugin.action.uninstall')?.props.disabled).toBe(true);
        expect(detailScreen.findRow('settings.plugins.detail.installed-plugin.action.forgetTrust')?.props.disabled).toBe(true);
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();

        await detailScreen.unmount();
        reconnecting = true;
        await publishSelectedMachinePresence(true);

        try {
            await waitForHomeGovernance(() => expect(machineCapabilityDetectRpc).toHaveBeenCalledTimes(initialCapabilityRequests + 1));
            expect(screen.findRow('settings.plugins.marketplace.installed.installed-plugin')).toBeTruthy();
            expect(screen.findRow('settings.plugins.marketplace.readOnlySnapshot')).toBeFalsy();
            expect(findInstalledRowToggle(screen, 'installed-plugin')?.disabled).toBe(true);
            await act(async () => { freshCapabilities.resolve(); });
            expect(projectionDescribeRpc).toHaveBeenCalledTimes(initialProjectionRequests + 1);
            // The switch acts on that inventory; the contribution projection is still being read.
            await waitForHomeGovernance(() => expect(findInstalledRowToggle(screen, 'installed-plugin')?.disabled).toBe(false));
        } finally {
            await act(async () => {
                freshCapabilities.resolve();
                freshProjection.resolve();
            });
        }
        await waitForHomeGovernance(() => {
            expect(findInstalledRowToggle(screen, 'installed-plugin')?.disabled).toBe(false);
        });

        expect(screen.findRow('settings.plugins.marketplace.readOnlySnapshot')).toBeFalsy();
        expect(screen.findByTestId('settings.plugins.management.view:installed')).toBeNull();
        expect(findInstalledRowToggle(screen, 'installed-plugin')).toMatchObject({ action: 'disable', disabled: false });
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
        expect(projectionDescribeRpc).toHaveBeenCalledTimes(initialProjectionRequests + 1);
        expect(projectionDescribeRpc).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            accountId,
            operationTimeoutMs: null,
        }));

        // Update is offered from the installed record itself (its page's `⋯`
        // menu) once the daemon is current again — never re-created as a
        // Discover-row action.
        const reconnectedDetail = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await act(async () => {
            await flushAsync();
        });
        expect(findDetailMenuAction(reconnectedDetail, 'installed-plugin', 'update')?.disabled).toBe(false);
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
    });

    it('navigates installed plugin rows to a detail route instead of inlining plugin details on the home screen', async () => {
        deviceTypeOverride.value = 'phone';
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 12,
                familiesById: {},
                installedPackagesById: {
                    'installed-plugin': {
                        id: 'installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        occurrenceId: '12',
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                diagnostics: [],
            },
        });

        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.marketplace.installed.installed-plugin')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.installed-plugin.status')).toBeFalsy();

        await act(async () => {
            screen.pressRow('settings.plugins.marketplace.installed.installed-plugin');
        });

        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/(app)/settings/plugins/[pluginId]',
            params: { pluginId: 'installed-plugin' },
        });
    });

    it('renders host-projected plugin details, diagnostics, and only supported mutation actions', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'com.acme.installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
            rollbackAvailability: 'available',
            diagnostics: [{ code: 'install.note', message: 'Installed via host-owned flow' }],
        });
        const capabilityState = createCapabilitiesResponse([installedPlugin]);
        machineCapabilityDetectRpc.mockResolvedValue(capabilityState);
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 12,
                familiesById: {},
                installedPackagesById: {
                    'com.acme.installed-plugin': {
                        id: 'com.acme.installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        occurrenceId: '12',
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {
                    'com.acme.installed-plugin.refresh': {
                        id: 'com.acme.installed-plugin.refresh',
                        pluginId: 'com.acme.installed-plugin',
                        occurrenceId: '12',
                        title: 'Refresh installed plugin',
                        description: 'Refresh plugin-owned resources',
                        scopes: ['settings'],
                        surfaces: ['ui'],
                        execution: { target: 'daemon' },
                        placementBindings: ['detailsPanel'],
                        dangerLevel: 'safe',
                        available: true,
                    },
                    'com.acme.installed-plugin.runSetup': {
                        id: 'com.acme.installed-plugin.runSetup',
                        pluginId: 'com.acme.installed-plugin',
                        occurrenceId: '12',
                        title: 'Run setup',
                        description: 'Run plugin setup',
                        scopes: ['settings'],
                        surfaces: ['ui'],
                        execution: { target: 'daemon' },
                        placementBindings: ['detailsPanel'],
                        dangerLevel: 'safe',
                        available: true,
                    },
                },
                resourcesById: {
                    'com.acme.installed-plugin.prompt': {
                        id: 'com.acme.installed-plugin.prompt',
                        pluginId: 'com.acme.installed-plugin',
                        resourceKind: 'prompt',
                        path: 'resources/review.md',
                        digest: 'sha256:prompt',
                        contentType: 'text/markdown',
                    },
                },
                diagnostics: [
                    createPluginDiagnosticRecord({
                        id: 'com.acme.installed-plugin:normalization:warning:0',
                        pluginId: 'com.acme.installed-plugin',
                        severity: 'warning',
                        code: 'registry.warning',
                        message: 'Registry rebuilt with warnings',
                    }),
                    createPluginDiagnosticRecord({
                        id: 'com.acme.installed-plugin:activation:info:0',
                        pluginId: 'com.acme.installed-plugin',
                        severity: 'info',
                        code: 'plugin.activated',
                        message: 'Plugin activated',
                    }),
                ],
            },
        });
        lifecycleActionBoundary.mockResolvedValue({ ok: true, result: {
            ok: true, kind: 'plugins_disable', action: 'disable', pluginId: 'com.acme.installed-plugin', change: { kind: 'committed' },
        } });

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: 'com.acme.installed-plugin' }));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        expect(projectionDescribeRpc).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
        }));
        // One title: the page header names the plugin; the native header is never retitled with it.
        expect(navigationSetOptionsSpy).not.toHaveBeenCalledWith(expect.objectContaining({
            headerTitle: 'Installed Plugin',
        }));
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.header')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.technicalDetails.header')).toBeTruthy();
        expect(screen.getTextContent()).toContain('trusted');
        // Actions and resources rest behind one disclosure and open in place.
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.contribution.action.com.acme.installed-plugin.refresh')).toBeFalsy();
        await act(async () => { screen.pressRow('settings.plugins.detail.com.acme.installed-plugin.contributions.toggle'); });
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.contribution.action.com.acme.installed-plugin.refresh')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.contribution.resource.com.acme.installed-plugin.prompt')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.action.reload')).toBeFalsy();
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.action.disable')).toBeTruthy();
        expect(findDetailMenuAction(screen, 'com.acme.installed-plugin', 'rollback')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.action.uninstall')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.action.forgetTrust')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Plugin activated');
        expect(screen.getTextContent()).toContain('Registry rebuilt with warnings');
        await act(async () => {
            toggleDetailEnabled(screen, 'settings.plugins.detail.com.acme.installed-plugin.action.disable');
            await flushAsync();
        });

        await waitForHomeGovernance(() => expect(lifecycleHomes.requestsFor('/v1/actions/plugins.disable')).toEqual([
            expect.objectContaining({ serverUrl: 'https://server-a', input: expect.objectContaining({
                target: { kind: 'machine', machineId: 'machine-1' },
                input: { machineId: 'machine-1', pluginId: 'com.acme.installed-plugin' },
            }) }),
        ]));
        await waitForHomeGovernance(() => expect(capabilityRefreshRequests()).toHaveLength(1));
        expect(readContentProjectionRevision()).toBeGreaterThan(initialContentProjectionRevision);
        expect(projectionDescribeRpc).toHaveBeenCalledTimes(2);
    });

    it('says in full why a required plugin is missing on this machine, and offers no version of it', async () => {
        // The record the machine lists for a required plugin it could not get.
        const pluginId = 'acme.required';
        const reason = { code: 'plugin_runtime_capability_missing', message: 'Your organization has not configured a plugin catalog on this computer.' };
        const required = createInstalledPlugin({
            pluginId, title: pluginId, description: null, version: '', enabled: false,
            organizationPolicy: { rule: 'required', organization: 'Example' },
            source: { kind: 'marketplace', locator: pluginId, trustPolicy: 'prompt', installPolicy: 'managed_install', resolvedPath: '' },
            install: { mode: 'managed_install', manifestVersion: 'unknown', installedPath: null },
            compatibility: { status: 'load_error', diagnostics: [reason] },
            diagnostics: [reason],
        });
        const versionRow = 'settingsPlugins.accountReleaseSelection.entryTitle';
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([required]));
        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId }));
        await waitForHomeGovernance(() => expect(screen.findRowByTitle('settingsPlugins.enablement.machine')).toBeTruthy());
        const machineRow = screen.findRowByTitle('settingsPlugins.enablement.machine')!;
        const lines = machineRow.findAll(node => node.props.children === reason.message);
        expect.soft(lines.length).toBeGreaterThan(0);
        expect(lines.every(line => line.props.numberOfLines === undefined)).toBe(true);
        expect(screen.getTextContent()).toContain('organizationPolicy.managedBy');
        expect.soft(screen.findRowByTitle(versionRow)).toBeFalsy();

        await refreshPresentedMachineTruth(() => {
            machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([{
                ...required, version: '1.0.0', enabled: true, compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [],
            }]));
        });
        await waitForHomeGovernance(() => expect(screen.findRowByTitle(versionRow)).toBeTruthy());
        expect(screen.getTextContent()).not.toContain(reason.message);
    });

    it.each([
        ['missing', undefined],
        ['unavailable', 'unavailable' as const],
    ])('does not advertise rollback when host-private byte verification is %s', async (_label, rollbackAvailability) => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            rollbackAvailability,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await act(async () => {
            await flushAsync();
        });

        expect(findDetailMenuAction(screen, installedPlugin.pluginId, 'rollback')).toBeFalsy();
        expect(screen.findRow(`settings.plugins.detail.${installedPlugin.pluginId}.action.uninstall`)).toBeTruthy();
        expect(screen.findRow(`settings.plugins.detail.${installedPlugin.pluginId}.action.forgetTrust`)).toBeTruthy();
    });

    it('rejects a stale rollback control after the daemon withdraws byte-verified availability', async () => {
        const plugin = createInstalledPlugin({
            pluginId: 'installed-plugin', title: 'Installed Plugin', version: '1.0.0', rollbackAvailability: 'available',
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([plugin]));
        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: plugin.pluginId }));
        await waitForHomeGovernance(() => expect(findDetailMenuAction(screen, plugin.pluginId, 'rollback')?.disabled).toBe(false));
        const staleRollbackPress = findDetailMenuAction(screen, 'installed-plugin', 'rollback')?.onSelect;
        expect(staleRollbackPress).toBeTypeOf('function');

        await refreshPresentedMachineTruth(() => {
            machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([{ ...plugin, rollbackAvailability: 'unavailable' }]));
        });
        expect(findDetailMenuAction(screen, 'installed-plugin', 'rollback')).toBeFalsy();

        await act(async () => {
            staleRollbackPress?.();
            await flushAsync();
        });
        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.rollback')).toHaveLength(0);
    });

    it.each([
        ['rollback', 'plugins.rollback'],
        ['uninstall', 'plugins.uninstall'],
        ['forgetTrust', 'plugins.trust.forget'],
    ] as const)('admits %s through Action policy and delivers the exact plugin and Machine', async (method, actionId) => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            rollbackAvailability: method === 'rollback' ? 'available' : 'unavailable',
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        lifecycleActionBoundary.mockResolvedValue({ ok: true, result: {
            ok: true, kind: actionId.replaceAll('.', '_'), action: method, pluginId: installedPlugin.pluginId, change: { kind: 'committed' },
        } });

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await act(async () => {
            await flushAsync();
        });

        await act(async () => {
            pressDetailLifecycleAction(screen, installedPlugin.pluginId, method);
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(lifecycleHomes.requestsFor(`/v1/actions/${actionId}`)).toEqual([
            expect.objectContaining({ serverUrl: 'https://server-a', input: expect.objectContaining({
                target: { kind: 'machine', machineId: 'machine-1' },
                input: { machineId: 'machine-1', pluginId: installedPlugin.pluginId },
            }) }),
        ]));
        // Waiving the Account's default approval reaches the effect directly;
        // the caller cannot insert an independent confirmation decision.
        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
    });

    it('refuses lifecycle dispatch when exact Machine admission is bound only on another Home', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'acme.admission', title: 'Admission plugin', version: '1.0.0',
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        // Keep Home A active, where this machine ID is also published. Home B
        // owns the mounted target and must supply its own admission row.
        await setMachineAdministrationTargetFixture({ serverIdentityId: 'srv_identity-b', serverId: 'server-b', machineId: 'machine-1' });
        const home = lifecycleHomes.findByServerUrl('https://server-b');
        if (!home) throw new Error('Expected the selected Home fixture');
        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await vi.waitFor(() => {
            const uninstall = screen.findAllByTestId(`settings.plugins.detail.${installedPlugin.pluginId}.action.uninstall`)
                .find(node => typeof node.props.onPress === 'function');
            expect(uninstall).toBeTruthy();
            expect(uninstall?.props.disabled).not.toBe(true);
        });
        // The visible census is still current for presentation. Only the exact
        // Machine admission read on the selected Home now refuses.
        lifecycleHomes.answer(home.serverId, '/v1/machines/machine-1', { status: 404 });
        await act(async () => {
            pressDetailLifecycleAction(screen, installedPlugin.pluginId, 'uninstall');
            await flushAsync();
        });
        await vi.waitFor(() => expect(lifecycleHomes.requestsFor('/v1/machines/read-batch'), JSON.stringify({
            alerts: modalAlertMock.mock.calls,
            requests: lifecycleHomes.requests.map(({ serverUrl, path }) => ({ serverUrl, path })),
        })).toContainEqual(expect.objectContaining({
            serverUrl: 'https://server-b', input: { machineIds: ['machine-1'] },
        })));
        const admissionReads = lifecycleHomes.requestsFor('/v1/machines/read-batch');
        expect(admissionReads.every(request => request.serverUrl === 'https://server-b')).toBe(true);
        await vi.waitFor(() => expect(modalAlertMock).toHaveBeenCalledWith('common.error', expect.any(String)));
        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.uninstall')).toEqual([]);
        expect(capabilityRefreshRequests()).toHaveLength(0);
        expect(screen.findRow(`settings.plugins.detail.${installedPlugin.pluginId}.header`)).toBeTruthy();
    });

    it.each([
        ['uninstall', 'plugins.uninstall', 'approval_rejected'],
        ['forgetTrust', 'plugins.trust.forget', 'approval_canceled'],
    ] as const)('keeps an admitted %s Action decline quiet', async (method, actionId, errorCode) => {
        const approvalId = 'daemon-uninstall-review';
        const daemonReplyReady = createDeferred<void>();
        let daemonReplyError: unknown;
        if (method === 'uninstall') {
            // A Machine-placed Action returns its daemon-owned approval, not a
            // second app-side confirmation. Keep another Home active to prove
            // that review and the mounted continuation retain the exact Home.
            await setMachineAdministrationTargetFixture({ serverIdentityId: 'srv_identity-b', serverId: 'server-b', machineId: 'machine-2' });
            const home = lifecycleHomes.findByServerUrl('https://server-b');
            if (!home) throw new Error('Expected the lifecycle Home fixture');
            await lifecycleHomes.requireUiApproval(home.serverId, actionId);
            // Validate the daemon fixture before entering the transport: a
            // schema failure is setup evidence, never lost-ACK evidence.
            const approvalTemplate = ApprovalRequestV2Schema.parse({
                v: 2, status: 'open', createdAtMs: Date.now(), updatedAtMs: Date.now(),
                createdBy: { surface: 'system' }, requestedSurface: 'ui',
                executionOriginV1: {
                    v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                    serverId: 'server-b', serverIdentityId: 'srv_identity-b', accountId: 'account-a',
                    machineId: 'machine-2', target: { kind: 'machine', machineId: 'machine-2' },
                    actionId, requestId: 'daemon-uninstall-request',
                },
                approval: getActionSpec(actionId).approval, actionId,
                actionArgs: { machineId: 'machine-2', pluginId: 'installed-plugin' },
                summary: 'Uninstall Installed Plugin',
            });
            lifecycleHomes.answer(home.serverId, `/v1/actions/${actionId}`, { select: async body => {
                try {
                    const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
                    const request = ApprovalRequestV2Schema.parse({ ...approvalTemplate, actionArgs: envelope.input,
                        executionOriginV1: { ...approvalTemplate.executionOriginV1,
                            target: envelope.target, requestId: envelope.requestId },
                    });
                    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                    const account = await captureLazyActionAccountContext('server-b');
                    try {
                        await account.createArtifactDocument({ artifactId: approvalId,
                            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) });
                    } finally { account.dispose(); }
                    return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
                        requestId: envelope.requestId, execution: { ok: true, result: {
                            kind: 'approval_request_created', actionId, artifactId: approvalId,
                        } },
                    }) };
                } catch (error) {
                    daemonReplyError = error;
                    throw error;
                } finally { daemonReplyReady.resolve(); }
            } });
        }
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([
            createInstalledPlugin({ pluginId: 'installed-plugin', title: 'Installed Plugin', version: '1.0.0' }),
        ]));
        // The real Action path decodes the Home's decline. Confirmation policy
        // stays with the Action/daemon owner, not this caller.
        lifecycleActionBoundary.mockResolvedValueOnce({ ok: false, errorCode, error: errorCode });
        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: 'installed-plugin' }));
        await act(async () => { await flushAsync(); await flushAsync(); });
        const control = () => screen.findAll(node => node.props?.testID === `settings.plugins.detail.installed-plugin.action.${method}`
            && typeof node.props.onPress === 'function')[0];
        await waitForHomeGovernance(() => {
            expect(control()).toBeTruthy();
            expect(control()?.props.disabled).not.toBe(true);
        });
        await act(async () => {
            pressDetailLifecycleAction(screen, 'installed-plugin', method);
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(lifecycleHomes.requestsFor(`/v1/actions/${actionId}`)).toEqual([
            expect.objectContaining({ serverUrl: method === 'uninstall' ? 'https://server-b' : 'https://server-a', input: expect.objectContaining({
                target: { kind: 'machine', machineId: method === 'uninstall' ? 'machine-2' : 'machine-1' },
                input: { machineId: method === 'uninstall' ? 'machine-2' : 'machine-1', pluginId: 'installed-plugin' },
            }) }),
        ]));
        if (method === 'uninstall') {
            await daemonReplyReady.promise;
            expect(daemonReplyError).toBeUndefined();
            const home = lifecycleHomes.findByServerUrl('https://server-b');
            if (!home) throw new Error('Expected the lifecycle Home fixture');
            expect(lifecycleHomes.artifacts(home.serverId).readPlainBody(approvalId),
                JSON.stringify({ alerts: modalAlertMock.mock.calls, paths: lifecycleHomes.requests.map(request => request.path) }))
                .not.toBeNull();
            await act(async () => { await flushAsync(); await flushAsync(); });
            // Registration starts the exact-Home reader for the shared in-place review.
            expect(lifecycleHomes.requestsFor(`/v1/artifacts/${approvalId}`),
                JSON.stringify({ alerts: modalAlertMock.mock.calls, paths: lifecycleHomes.requests.map(request => request.path) }))
                .toContainEqual(expect.objectContaining({ serverUrl: 'https://server-b' }));
            expect(modalShowMock).toHaveBeenCalledWith(expect.objectContaining({
                props: expect.objectContaining({ artifactId: approvalId, serverId: home.serverId }),
                chrome: expect.objectContaining({ testID: 'approvals.in-place.modal' }),
            }));
            expect(routerPushSpy).not.toHaveBeenCalled();
            expect(resolveServerProfileScopeIdForIdentifier(getActiveServerId())).toBe(initialHomeScope.serverId);
            expect(control()?.props.disabled).toBe(true);
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            expect(await createDefaultActionExecutor().execute('approval.request.decide', {
                artifactId: approvalId, decision: 'reject',
            }, { serverId: 'server-b', surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }))
                .toMatchObject({ ok: true });
            expect(ApprovalRequestV2Schema.parse(JSON.parse(
                lifecycleHomes.artifacts(home.serverId).readPlainBody(approvalId) ?? 'null',
            )).status).toBe('rejected');
        }
        await act(async () => { await flushAsync(); await flushAsync(); });
        await waitForHomeGovernance(() => expect(control()?.props.disabled).not.toBe(true));
        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(lifecycleHomes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
        expect(capabilityRefreshRequests()).toHaveLength(0);
        expect(modalAlertMock).not.toHaveBeenCalled();
        expect(screen.getTextContent()).not.toContain('common.done');
    });

    it('does not refresh plugin truth after a destructive lifecycle capability failure', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        lifecycleActionBoundary.mockResolvedValue({ ok: false, errorCode: 'plugin-not-found', error: 'Installed plugin was not found' });

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await act(async () => {
            await flushAsync();
            screen.pressRow(`settings.plugins.detail.${installedPlugin.pluginId}.action.uninstall`);
            await flushAsync();
        });

        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.uninstall')).toHaveLength(1);
        expect(capabilityRefreshRequests()).toHaveLength(0);
        expect(readContentProjectionRevision()).toBe(initialContentProjectionRevision);
    });

    it('keeps update policy on the selected Home while another Home stays active', async () => {
        await setMachineAdministrationTargetFixture({ serverIdentityId: 'srv_identity-b', serverId: 'server-b', machineId: 'machine-2' });
        const installedPlugin = createInstalledPlugin({
            pluginId: 'acme.policy', title: 'Policy plugin', version: '1.0.0',
            install: { mode: 'managed_install', manifestVersion: '1', updatePolicy: 'allowed', trust: {
                pluginId: 'acme.policy', state: 'trusted', approvedAtMs: 1,
                distribution: { kind: 'npm', registryOrigin: 'https://registry.npmjs.org', packageName: '@acme/policy' },
            } },
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: installedPlugin.pluginId }));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await act(async () => {
            screen.pressByTestId('settings.plugins.detail.acme.policy.updatePolicy:pinned');
            await flushAsync();
        });
        expect(resolveServerProfileScopeIdForIdentifier(getActiveServerId())).toBe(initialHomeScope.serverId);
        await waitForHomeGovernance(() => expect(lifecycleHomes.requestsFor('/v1/actions/plugins.update_policy.set')).toEqual([
            expect.objectContaining({ serverUrl: 'https://server-b', input: expect.objectContaining({
                target: { kind: 'machine', machineId: 'machine-2' },
                input: { machineId: 'machine-2', pluginId: 'acme.policy', policy: 'pinned' },
            }) }),
        ]));
        await waitForHomeGovernance(() => expect(capabilityRefreshRequests()).toHaveLength(1));
        expect(machineCapabilityInvokeRpc).not.toHaveBeenCalled();
    });

    it('does not refresh or report success when an admitted update-policy effect refuses the change', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'acme.policy', title: 'Policy plugin', version: '1.0.0',
            install: { mode: 'managed_install', manifestVersion: '1', updatePolicy: 'allowed', trust: {
                pluginId: 'acme.policy', state: 'trusted', approvedAtMs: 1,
                distribution: { kind: 'npm', registryOrigin: 'https://registry.npmjs.org', packageName: '@acme/policy' },
            } },
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        lifecycleActionBoundary.mockResolvedValue({ ok: true, result: { ok: false, kind: 'plugins_update_policy_set',
            action: 'setUpdatePolicy', pluginId: installedPlugin.pluginId,
            change: { kind: 'failed', code: 'plugin-not-found', message: 'Installed plugin was not found' } } });
        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: installedPlugin.pluginId }));
        await act(async () => { await flushAsync(); await flushAsync(); });
        await act(async () => {
            screen.pressByTestId('settings.plugins.detail.acme.policy.updatePolicy:pinned');
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(lifecycleHomes.requestsFor('/v1/actions/plugins.update_policy.set')).toHaveLength(1));
        expect(capabilityRefreshRequests()).toHaveLength(0);
        await waitForHomeGovernance(() => expect(modalAlertMock).toHaveBeenCalledWith('common.error', expect.any(String)));
        expect(screen.getTextContent()).not.toContain('common.done');
    });

    it.each([
        ['rollback', (entry: InstalledPluginEntry) => [{ ...entry, version: '0.9.0' }]],
        ['uninstall', () => []],
        ['forgetTrust', (entry: InstalledPluginEntry) => [{
            ...entry,
            enabled: false,
            source: { ...entry.source, trustPolicy: 'untrusted' },
        }]],
    ] as const)(
        'keeps an outcome-unknown %s uncertain after refreshing installed truth without replaying the mutation',
        async (method, createInstalledAfter) => {
            const installedPlugin = createInstalledPlugin({
                pluginId: 'installed-plugin',
                title: 'Installed Plugin',
                version: '1.0.0',
                rollbackAvailability: method === 'rollback' ? 'available' : 'unavailable',
            });
            machineCapabilityDetectRpc.mockImplementation(({ payload }) => createCapabilitiesResponse(
                payload.bypassCache ? createInstalledAfter(installedPlugin) : [installedPlugin],
            ));
            lifecycleActionBoundary.mockResolvedValueOnce({ ok: false, errorCode: 'outcomeUnknown',
                error: 'The daemon may have committed the requested mutation' });

            const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
                pluginId: installedPlugin.pluginId,
            }));
            await act(async () => {
                await flushAsync();
                pressDetailLifecycleAction(screen, installedPlugin.pluginId, method);
                await flushAsync();
                await flushAsync();
            });

            // STORE-INTENT-CHALLENGE CA-18: refresh presentation, never infer
            // the mutation's receipt from a matching installed inventory.
            await waitForHomeGovernance(() => expect(capabilityRefreshRequests()).toHaveLength(1));
            expect(lifecycleActionBoundary).toHaveBeenCalledTimes(1);
            expect(readContentProjectionRevision()).toBeGreaterThan(initialContentProjectionRevision);
            expect(modalAlertMock).toHaveBeenCalledWith('settingsPlugins.pluginChangeOutcomeUnknownTitle', expect.any(String));
            expect(modalAlertMock).not.toHaveBeenCalledWith('common.success', expect.anything());
            if (method !== 'uninstall') {
                expect(screen.findRow('settings.plugins.installed.operationSettlement.row')?.props.title)
                    .toBe('settingsPlugins.pluginChangeOutcomeUnknownTitle');
            }
        },
    );

    it.each(['transport loss', 'empty 502 acknowledgement', 'canonical Action uncertainty'] as const)(
        'retains commit-intended %s uncertainty while refreshing truth without retrying uninstall', async failure => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
        });
        const initialState = createCapabilitiesResponse([installedPlugin]);
        machineCapabilityDetectRpc.mockResolvedValue(initialState);
        if (failure === 'transport loss') {
            lifecycleActionBoundary.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        } else {
            const home = lifecycleHomes.findByServerUrl('https://server-a');
            if (!home) throw new Error('Expected the lifecycle Home fixture');
            if (failure === 'canonical Action uncertainty') {
                lifecycleHomes.answer(home.serverId, '/v1/actions/plugins.uninstall', { select: body => {
                    const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
                    return { body: { v: 1, actionId: 'plugins.uninstall', requestId: request.requestId,
                        execution: { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' } } };
                } });
            } else {
                // The real Action route loses the daemon acknowledgement after
                // dispatch and answers with no response body, not an error envelope.
                lifecycleHomes.answer(home.serverId, '/v1/actions/plugins.uninstall', { status: 502 });
            }
        }

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await act(async () => {
            await flushAsync();
            screen.pressRow(`settings.plugins.detail.${installedPlugin.pluginId}.action.uninstall`);
            await flushAsync();
            await flushAsync();
        });

        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.uninstall')).toHaveLength(1);
        expect(capabilityRefreshRequests()).toHaveLength(1);
        expect(readContentProjectionRevision()).toBeGreaterThan(initialContentProjectionRevision);
        expect(modalAlertMock).not.toHaveBeenCalledWith('common.error', expect.anything());
        expect(modalAlertMock).not.toHaveBeenCalledWith('common.success', expect.anything());
        expect(modalAlertMock).toHaveBeenCalledWith('settingsPlugins.pluginChangeOutcomeUnknownTitle', expect.any(String));
        expect(screen.findRow('settings.plugins.installed.operationSettlement.row')?.props.title)
            .toBe('settingsPlugins.pluginChangeOutcomeUnknownTitle');
    });

    it('does not interpret a missing authoritative snapshot as a committed uninstall', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
        });
        machineCapabilityDetectRpc.mockImplementation(({ payload }) => payload.bypassCache
            ? { errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, error: 'Method not found' }
            : createCapabilitiesResponse([installedPlugin]));
        lifecycleActionBoundary.mockResolvedValueOnce({ ok: false, errorCode: 'outcomeUnknown',
            error: 'The daemon may have committed the requested mutation' });

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
        }));
        await act(async () => {
            await flushAsync();
            screen.pressRow(`settings.plugins.detail.${installedPlugin.pluginId}.action.uninstall`);
            await flushAsync();
            await flushAsync();
        });

        await waitForHomeGovernance(() => expect(capabilityRefreshRequests()).toHaveLength(1));
        expect(lifecycleActionBoundary).toHaveBeenCalledTimes(1);
        expect(modalAlertMock).not.toHaveBeenCalledWith('common.success', 'common.done');
        // Reconciliation could not read authoritative truth, so the uninstall
        // may already have landed. Reporting a definite failure here invites a
        // retry of a change that is not necessarily outstanding.
        expect(modalAlertMock).not.toHaveBeenCalledWith(
            'common.error',
            'settingsPlugins.marketplaceChangeDecisionFailed',
        );
        expect(modalAlertMock).toHaveBeenCalledWith(
            'settingsPlugins.pluginChangeOutcomeUnknownTitle',
            'settingsPlugins.pluginChangeOutcomeUnknownBody(action=settingsPlugins.uninstall,name=Installed Plugin,machine=machine-1,server=Server A)',
        );
        expect(readContentProjectionRevision()).toBeGreaterThan(initialContentProjectionRevision);
    });

    it('does not publish an ambiguous mutation to the replacement machine authority', async () => {
        const mutation = createDeferred<Awaited<ReturnType<typeof lifecycleActionBoundary>>>();
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        lifecycleActionBoundary.mockReturnValueOnce(mutation.promise);

        const RerenderablePluginDetailScreen = PluginDetailScreen as unknown as React.ComponentType<{
            pluginId: string;
            scopeToken: string;
        }>;
        const screen = await renderInAppPanes(React.createElement(RerenderablePluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
            scopeToken: 'machine-1',
        }));
        await act(async () => {
            await flushAsync();
            screen.pressRow(`settings.plugins.detail.${installedPlugin.pluginId}.action.uninstall`);
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(lifecycleActionBoundary).toHaveBeenCalledTimes(1));

        await setMachineAdministrationTargetFixture({
            serverIdentityId: 'srv_identity-b',
            serverId: 'server-b',
            machineId: 'machine-2',
        });
        await selectActiveHome('server-b');
        await act(async () => {
            await screen.update(inAppPanes(React.createElement(RerenderablePluginDetailScreen, {
                pluginId: installedPlugin.pluginId,
                scopeToken: 'machine-2',
            })));
            await flushAsync();
        });

        await act(async () => {
            mutation.resolve({ ok: false, errorCode: 'outcomeUnknown',
                error: 'The daemon may have committed the requested mutation' });
            await mutation.promise;
            await flushAsync();
            await flushAsync();
        });

        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.uninstall')).toHaveLength(1);
        expect(modalAlertMock).not.toHaveBeenCalledWith('common.success', 'common.done');
        expect(readContentProjectionRevision()).toBe(initialContentProjectionRevision);
    });

    it('renders and edits hooks-only generic plugin settings from settingsById without leaking redacted values', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'acme.hooks',
            title: 'Acme hooks',
            version: '1.0.0',
            enabled: true,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 21,
                familiesById: {},
                installedPackagesById: {
                    'acme.hooks': {
                        id: 'acme.hooks',
                        displayName: 'Acme hooks',
                        version: '1.0.0',
                        enabled: true,
                        occurrenceId: '12',
                        source: {
                            kind: 'path',
                            locator: '/plugins/acme.hooks',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                settingsById: {
                    'acme.hooks.settings': {
                        id: 'acme.hooks.settings',
                        pluginId: 'acme.hooks',
                        version: 1,
                        title: 'Hooks settings',
                        scope: { kind: 'daemon' },
                        target: { kind: 'plugin' },
                        presentation: { sections: [], subagentSections: [] },
                        fields: [
                            {
                                id: 'endpoint',
                                kind: 'settings.field',
                                version: '1.0.0',
                                valueSchema: { type: 'string' },
                                valueType: 'string',
                                control: 'text',
                                displayKey: 'Endpoint URL',
                                descriptionKey: 'Used when hook handlers call the remote API.',
                                capabilityGates: [],
                                permissionGates: [],
                                secretCustody: null,
                                redaction: 'none',
                                clearWhenEmpty: 'persist',
                                order: 1,
                            },
                            {
                                id: 'apiToken',
                                kind: 'settings.field',
                                version: '1.0.0',
                                valueSchema: { type: 'string' },
                                valueType: 'string',
                                control: 'password',
                                displayKey: 'API token',
                                descriptionKey: 'Stored locally for this plugin.',
                                capabilityGates: [],
                                permissionGates: [],
                                secretCustody: 'daemon',
                                redaction: 'secret',
                                clearWhenEmpty: 'omit',
                                order: 2,
                            },
                            {
                                id: 'enabled',
                                kind: 'settings.field',
                                version: '1.0.0',
                                valueSchema: { type: 'boolean' },
                                valueType: 'boolean',
                                control: 'switch',
                                displayKey: 'Enable hooks',
                                capabilityGates: [],
                                permissionGates: [],
                                secretCustody: null,
                                redaction: 'none',
                                clearWhenEmpty: 'persist',
                                defaultBooleanValue: true,
                                order: 3,
                            },
                            {
                                id: 'notes',
                                kind: 'settings.field',
                                version: '1.0.0',
                                valueSchema: { type: 'string' },
                                valueType: 'string',
                                control: 'textarea',
                                displayKey: 'Notes',
                                capabilityGates: [],
                                permissionGates: [],
                                secretCustody: null,
                                redaction: 'none',
                                clearWhenEmpty: 'persist',
                                order: 4,
                            },
                        ],
                    },
                },
                diagnostics: [
                    createPluginDiagnosticRecord({
                        id: 'acme.hooks:normalization:settings-field-duplicate:0',
                        pluginId: 'acme.hooks',
                        severity: 'error',
                        code: 'settings_field_duplicate',
                        message: 'Duplicate settings field rejected for acme.hooks.',
                    }),
                ],
            },
        });

        let currentValues: Record<string, unknown> = {
            endpoint: 'https://api.example.test',
            apiToken: 'raw-secret-token',
            enabled: true,
            notes: 'Persisted note',
        };
        let currentRevision = 0;
        machineRpcWithServerScopeMock.mockImplementation(async (input: Readonly<{
            method?: string;
            payload?: Readonly<{
                fieldId?: string;
                mutation?: Readonly<{ kind: 'set'; value: unknown }> | Readonly<{ kind: 'delete' }>;
                pluginId?: string;
                secretId?: string;
            }>;
        }>) => {
            if (input.method === 'daemon.plugins.settings.get') {
                return {
                    protocolVersion: 1,
                    pluginId: 'acme.hooks',
                    scope: { kind: 'daemon' },
                    revision: String(currentRevision),
                    values: currentValues,
                    redactedKeys: ['apiToken'],
                };
            }
            if (input.method === 'daemon.plugins.settings.set') {
                const mutation = input.payload?.mutation;
                if (!mutation || mutation.kind !== 'set') {
                    throw new Error('Expected a canonical Settings set mutation.');
                }
                currentValues = {
                    ...currentValues,
                    [String(input.payload?.fieldId)]: mutation.value,
                };
                currentRevision += 1;
                return {
                    protocolVersion: 1,
                    pluginId: 'acme.hooks',
                    scope: { kind: 'daemon' },
                    revision: String(currentRevision),
                    values: currentValues,
                    redactedKeys: ['apiToken'],
                };
            }
            if (input.method === 'daemon.plugins.secrets.status') {
                return {
                    protocolVersion: 1,
                    pluginId: input.payload?.pluginId ?? 'acme.hooks',
                    secretId: input.payload?.secretId ?? 'apiToken',
                    state: 'configured',
                    revision: 'secret-0',
                };
            }
            if (input.method === 'daemon.plugins.secrets.set') {
                return {
                    protocolVersion: 1,
                    pluginId: input.payload?.pluginId ?? 'acme.hooks',
                    secretId: input.payload?.secretId ?? 'apiToken',
                    state: 'configured',
                    revision: 'secret-1',
                };
            }
            throw new Error(`Unexpected RPC method: ${input.method ?? '<missing>'}`);
        });

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: 'acme.hooks' }));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.endpoint.input')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.apiToken.input')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.enabled')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.notes.input')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Duplicate settings field rejected for acme.hooks.');
        expect(screen.getTextContent()).not.toContain('raw-secret-token');

        const endpointInput = screen.findRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.endpoint.input');
        const tokenInput = screen.findRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.apiToken.input');
        const notesInput = screen.findRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.notes.input');
        await waitForHomeGovernance(() => expect(endpointInput?.props.value).toBe('https://api.example.test'));
        expect(tokenInput?.props.value).toBe('');
        expect(tokenInput?.props.secureTextEntry).toBe(true);
        expect(notesInput?.props.multiline).toBe(true);
        expect(notesInput?.props.value).toBe('Persisted note');

        await act(async () => {
            endpointInput?.props.onChangeText('https://api.changed.test');
            await flushAsync();
        });
        expect(machineRpcWithServerScopeMock.mock.calls
            .map(([input]) => input as { method?: string })
            .filter((input) => input.method === 'daemon.plugins.settings.set')).toHaveLength(0);
        await act(async () => {
            screen.pressRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.endpoint.save');
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(screen.findRow(
            'settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.endpoint.save',
        )?.props.loading).toBe(false));
        await act(async () => {
            screen.pressRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.enabled');
            await flushAsync();
        });
        await act(async () => {
            tokenInput?.props.onChangeText('new-secret-token');
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(machineRpcWithServerScopeMock.mock.calls
            .map(([input]) => input as { method?: string })
            .filter((input) => input.method === 'daemon.plugins.settings.set')).toHaveLength(2));
        await act(async () => {
            screen.pressRow('settings.plugins.detail.acme.hooks.settings.acme.hooks.settings.apiToken.save');
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(machineRpcWithServerScopeMock.mock.calls
            .filter(([input]) => input.method === 'daemon.plugins.secrets.set')).toHaveLength(1));

        const setCalls = machineRpcWithServerScopeMock.mock.calls
            .map(([input]) => input as { method?: string; payload?: Record<string, unknown> })
            .filter((input) => input.method === 'daemon.plugins.settings.set');
        expect(setCalls.map((call) => call.payload)).toEqual([
            {
                serverIdentityId: 'srv_identity-a',
                machineId: 'machine-1',
                pluginId: 'acme.hooks',
                scope: { kind: 'daemon' },
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://api.changed.test' },
                expectedRevision: '0',
            },
            {
                serverIdentityId: 'srv_identity-a',
                machineId: 'machine-1',
                pluginId: 'acme.hooks',
                scope: { kind: 'daemon' },
                fieldId: 'enabled',
                mutation: { kind: 'set', value: false },
                expectedRevision: '1',
            },
        ]);
        expect(machineRpcWithServerScopeMock.mock.calls
            .map(([input]) => input as { method?: string; payload?: Record<string, unknown> })
            .filter((input) => input.method === 'daemon.plugins.secrets.set')
            .map((call) => call.payload)).toEqual([{
                serverIdentityId: 'srv_identity-a',
                machineId: 'machine-1',
                pluginId: 'acme.hooks',
                secretId: 'apiToken',
                value: 'new-secret-token',
                expectedRevision: 'secret-0',
            }]);
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('raw-secret-token');
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('new-secret-token');
    });

    it('keeps projected plugin details visible on the detail screen while installed inventory refreshes', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 12,
                familiesById: {},
                installedPackagesById: {
                    'installed-plugin': {
                        id: 'installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        occurrenceId: '12',
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                diagnostics: [],
            },
        });

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: 'installed-plugin' }));

        const pending = createDeferred<MachineCapabilitiesResponse>();
        try {
            await refreshPresentedMachineTruth(() => {
                machineCapabilityDetectRpc.mockReturnValue(pending.promise);
            });
            expect(screen.findRow('settings.plugins.detail.installed-plugin.header')).toBeTruthy();
            expect(screen.findRow('settings.plugins.detail.installed-plugin.technicalDetails.header')).toBeTruthy();
        } finally {
            await act(async () => { pending.resolve(createCapabilitiesResponse([installedPlugin])); });
        }
    });

    it('reuses the shared daemon projection cache on the detail screen when the scoped projection is already warm', async () => {
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([
                createInstalledPlugin({
                    pluginId: 'installed-plugin',
                    title: 'Installed Plugin',
                    version: '1.0.0',
                }),
            ]));
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 7,
                familiesById: {},
                installedPackagesById: {
                    'installed-plugin': {
                        id: 'installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                diagnostics: [],
            },
        });

        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const credential = await renderHook(() => useServerCredentialAccountScopeBinding('server-a'));
        const accountLifetime = credential.getCurrent().binding;
        if (!accountLifetime) throw new Error('Expected the credential-backed projection scope');
        await loadDaemonMergedProjectionCacheEntry({ sections: 'complete',
            machineId: 'machine-1',
            serverId: 'server-a',
            accountLifetime,
        });

        expect(projectionDescribeRpc).toHaveBeenCalledTimes(1);

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, { pluginId: 'installed-plugin' }));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.detail.installed-plugin.technicalDetails.header')).toBeTruthy();
        expect(projectionDescribeRpc).toHaveBeenCalledTimes(1);
    });

    it('clears machine-scoped projection when the selected machine changes', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
        });

        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        machineContributionRegistryProjectionDescribeMock.mockImplementation(async (machineId: string) => (
            machineId === 'machine-1'
                ? {
                    supported: true,
                    projection: {
                        v: 2,
                        generation: 12,
                        familiesById: {},
                        installedPackagesById: {
                            'installed-plugin': {
                                id: 'installed-plugin',
                                displayName: 'Installed Plugin',
                                version: '1.0.0',
                                enabled: true,
                                source: {
                                    kind: 'path',
                                    locator: '/plugins/installed-plugin',
                                },
                            },
                        },
                        agentsById: {},
                        actionsById: {},
                        resourcesById: {},
                        diagnostics: [],
                    },
                }
                : { supported: false, reason: 'not-supported' }
        ));

        const RerenderablePluginSettingsHomeScreen = PluginSettingsHomeScreen as unknown as React.ComponentType<{
            scopeToken: string;
        }>;
        const screen = await renderInAppPanes(React.createElement(RerenderablePluginSettingsHomeScreen, {
            scopeToken: 'machine-1',
        }));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });


        await act(async () => {
            await flushAsync();
            await flushAsync();
        });
        expect(projectionDescribeRpc).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-1',
            serverId: 'server-a',
            accountId,
            operationTimeoutMs: null,
        }));

        await setMachineAdministrationTargetFixture({
            serverIdentityId: 'srv_identity-b',
            serverId: 'server-b',
            machineId: 'machine-2',
        });
        await selectActiveHome('server-b');

        await act(async () => {
            await screen.update(inAppPanes(React.createElement(RerenderablePluginSettingsHomeScreen, {
                scopeToken: 'machine-2',
            })));
            await flushAsync();
            await flushAsync();
        });

        expect(projectionDescribeRpc).toHaveBeenCalledWith(expect.objectContaining({
            machineId: 'machine-2',
            serverId: 'server-b',
            accountId,
            operationTimeoutMs: null,
        }));
    });

    it('fences a late destructive lifecycle response from the previously selected machine authority', async () => {
        const machineOneAction = createDeferred<void>();
        const machineTwoAction = createDeferred<void>();
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
            rollbackAvailability: 'available',
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        lifecycleActionBoundary.mockImplementation(async ({ target }: { target: { machineId: string } }) => {
            const machineId = target.machineId;
            await (machineId === 'machine-1' ? machineOneAction.promise : machineTwoAction.promise);
            return { ok: true, result: { ok: true, kind: 'plugins_rollback', action: 'rollback',
                pluginId: installedPlugin.pluginId, change: { kind: 'committed' } } };
        });

        const RerenderablePluginDetailScreen = PluginDetailScreen as unknown as React.ComponentType<{
            pluginId: string;
            scopeToken: string;
        }>;
        const screen = await renderInAppPanes(React.createElement(RerenderablePluginDetailScreen, {
            pluginId: installedPlugin.pluginId,
            scopeToken: 'machine-1',
        }));
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        const findRollbackAction = () => findDetailMenuAction(screen, installedPlugin.pluginId, 'rollback');

        await act(async () => {
            findRollbackAction()?.onSelect();
            await flushAsync();
        });
        expect(findRollbackAction()?.disabled).toBe(true);

        await setMachineAdministrationTargetFixture({
            serverIdentityId: 'srv_identity-b',
            serverId: 'server-b',
            machineId: 'machine-2',
        });
        await selectActiveHome('server-b');
        await act(async () => {
            await screen.update(inAppPanes(React.createElement(RerenderablePluginDetailScreen, {
                pluginId: installedPlugin.pluginId,
                scopeToken: 'machine-2',
            })));
            await flushAsync();
            await flushAsync();
        });

        expect(findRollbackAction()?.disabled).not.toBe(true);
        await act(async () => {
            findRollbackAction()?.onSelect();
            await flushAsync();
        });
        expect(findRollbackAction()?.disabled).toBe(true);

        machineOneAction.resolve();
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });
        expect(findRollbackAction()?.disabled).toBe(true);

        machineTwoAction.resolve();
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });
        expect(findRollbackAction()?.disabled).not.toBe(true);
    });

    it('deduplicates repeated same-plugin mutations before the busy state rerenders', async () => {
        const action = createDeferred<void>();
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));
        lifecycleActionBoundary.mockImplementation(async () => {
            await action.promise;
            return { ok: true, result: { ok: true, kind: 'plugins_disable', action: 'disable',
                pluginId: installedPlugin.pluginId, change: { kind: 'committed' } } };
        });

        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        const findDisableAction = () => {
            const toggle = findInstalledRowToggle(screen, 'installed-plugin');
            return toggle?.action === 'disable' ? toggle : undefined;
        };
        const actionBeforeBusyRender = findDisableAction();
        expect(actionBeforeBusyRender?.disabled).toBe(false);

        act(() => {
            actionBeforeBusyRender?.toggle();
            actionBeforeBusyRender?.toggle();
        });
        await act(async () => { await flushAsync(); });
        await waitForHomeGovernance(() => expect(lifecycleHomes.requestsFor('/v1/actions/plugins.disable')).toHaveLength(1));
        expect(findDisableAction()?.disabled).toBe(true);

        action.resolve();
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });
        expect(findDisableAction()?.disabled).toBe(false);
    });

    it('drops an in-flight projection response when the selected machine becomes unavailable', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
        });
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([installedPlugin]));

        let resolveProjection!: (value: Readonly<{
            supported: true;
            projection: Readonly<{
                v: 2;
                generation: number;
                familiesById: Record<string, never>;
                installedPackagesById: Readonly<Record<string, Readonly<{
                    id: string;
                    displayName: string;
                    version: string | null;
                    enabled: boolean | null;
                    source: Readonly<{
                        kind: string;
                        locator: string;
                    }>;
                }>>>;
                agentsById: Record<string, never>;
                actionsById: Record<string, never>;
                resourcesById: Record<string, never>;
                diagnostics: readonly [];
            }>;
        }>) => void;
        const projectionPromise = new Promise<Parameters<typeof resolveProjection>[0]>((resolve) => {
            resolveProjection = resolve;
        });
        machineContributionRegistryProjectionDescribeMock.mockImplementation(async (machineId: string) => {
            if (machineId === 'machine-1') {
                return await projectionPromise;
            }
            return { supported: false, reason: 'not-supported' };
        });

        const RerenderablePluginSettingsHomeScreen = PluginSettingsHomeScreen as unknown as React.ComponentType<{
            scopeToken: string;
        }>;
        const screen = await renderInAppPanes(React.createElement(RerenderablePluginSettingsHomeScreen, {
            scopeToken: 'machine-1',
        }));

        await act(async () => {
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.detail.installed-plugin.generation')).toBeFalsy();

        clearMachineAdministrationTargetFixture();
        await act(async () => {
            await screen.update(inAppPanes(React.createElement(RerenderablePluginSettingsHomeScreen, {
                scopeToken: 'machine-none',
            })));
            await flushAsync();
        });

        resolveProjection({
            supported: true,
            projection: {
                v: 2,
                generation: 12,
                familiesById: {},
                installedPackagesById: {
                    'installed-plugin': {
                        id: 'installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                diagnostics: [],
            },
        });

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.detail.installed-plugin.generation')).toBeFalsy();
    });

    it('renders duplicate plugin diagnostic codes with stable unique rows', async () => {
        const installedPlugin = createInstalledPlugin({
            pluginId: 'com.acme.installed-plugin',
            title: 'Installed Plugin',
            version: '1.0.0',
            enabled: true,
        });
        const capabilityState = createCapabilitiesResponse([installedPlugin]);
        machineCapabilityDetectRpc.mockResolvedValue(capabilityState);
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 12,
                familiesById: {},
                installedPackagesById: {
                    'com.acme.installed-plugin': {
                        id: 'com.acme.installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        occurrenceId: '12',
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                diagnostics: [
                    createPluginDiagnosticRecord({
                        id: 'com.acme.installed-plugin:normalization:capability-missing:0',
                        pluginId: 'com.acme.installed-plugin',
                        severity: 'warning',
                        code: 'plugin_runtime_capability_missing',
                        message: 'Missing actions capability',
                    }),
                    createPluginDiagnosticRecord({
                        id: 'com.acme.installed-plugin:normalization:capability-missing:1',
                        pluginId: 'com.acme.installed-plugin',
                        severity: 'warning',
                        code: 'plugin_runtime_capability_missing',
                        message: 'Missing resources capability',
                    }),
                ],
            },
        });

        const screen = await renderInAppPanes(React.createElement(PluginDetailScreen, {
            pluginId: 'com.acme.installed-plugin',
        }));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.diagnostic.plugin_runtime_capability_missing.0')).toBeTruthy();
        expect(screen.findRow('settings.plugins.detail.com.acme.installed-plugin.diagnostic.plugin_runtime_capability_missing.1')).toBeTruthy();
        expect(screen.getTextContent()).toContain('Missing actions capability');
        expect(screen.getTextContent()).toContain('Missing resources capability');
    });











    it('routes installed-row enable and disable through admitted public Actions', async () => {
        const enabledPlugin = createInstalledPlugin({
            pluginId: 'existing-plugin',
            title: 'Existing Plugin',
            version: '1.0.0',
            enabled: true,
            source: {
                kind: 'catalog',
                locator: 'https://marketplace.example.test/catalog.json',
                trustPolicy: 'trusted',
                installPolicy: 'allow',
                resolvedPath: '/plugins/existing-plugin',
            },
            compatibility: {
                status: 'compatible',
                diagnostics: [],
            },
            diagnostics: [],
        });

        const disabledPlugin = createInstalledPlugin({
            pluginId: 'disabled-plugin',
            title: 'Disabled Plugin',
            version: '2.0.0',
            enabled: false,
            source: {
                kind: 'catalog',
                locator: 'https://marketplace.example.test/catalog.json',
                trustPolicy: 'trusted',
                installPolicy: 'allow',
                resolvedPath: '/plugins/disabled-plugin',
            },
            compatibility: {
                status: 'compatible',
                diagnostics: [],
            },
            diagnostics: [],
        });

        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([enabledPlugin, disabledPlugin]));
        lifecycleActionBoundary.mockImplementation(async ({ actionId, input }: { actionId: string; input: { pluginId: string } }) => ({
            ok: true, result: { ok: true, kind: actionId.replaceAll('.', '_'), action: actionId.slice('plugins.'.length),
                pluginId: input.pluginId, change: { kind: 'committed' } },
        }));

        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        // Enable/disable live on the installed row (its Enabled switch);
        // Discover renders no lifecycle actions for installed listings at all.
        const disableAction = findInstalledRowToggle(screen, 'existing-plugin');
        const enableAction = findInstalledRowToggle(screen, 'disabled-plugin');
        expect(disableAction).toMatchObject({ action: 'disable', disabled: false });
        expect(enableAction).toMatchObject({ action: 'enable', disabled: false });

        await act(async () => {
            disableAction?.toggle();
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(capabilityRefreshRequests()).toHaveLength(1));
        await waitForHomeGovernance(() => expect(findInstalledRowToggle(screen, 'disabled-plugin'))
            .toMatchObject({ action: 'enable', disabled: false }));

        await act(async () => {
            findInstalledRowToggle(screen, 'disabled-plugin')?.toggle();
            await flushAsync();
        });
        await waitForHomeGovernance(() => expect(capabilityRefreshRequests()).toHaveLength(2));

        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.disable')).toEqual([
            expect.objectContaining({ input: expect.objectContaining({ input: { machineId: 'machine-1', pluginId: 'existing-plugin' } }) }),
        ]);
        expect(lifecycleHomes.requestsFor('/v1/actions/plugins.enable')).toEqual([
            expect.objectContaining({ input: expect.objectContaining({ input: { machineId: 'machine-1', pluginId: 'disabled-plugin' } }) }),
        ]);
        expect(capabilityRefreshRequests()).toHaveLength(2);
    });


    it('keeps unrelated plugin rows interactive while a plugin action is in flight', async () => {
        const deferred = createDeferred<void>();
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([
                createInstalledPlugin({
                    pluginId: 'installed-plugin',
                    title: 'Installed Plugin',
                    version: '1.0.0',
                    enabled: true,
                }),
                createInstalledPlugin({
                    pluginId: 'other-plugin',
                    title: 'Other Plugin',
                    version: '1.0.0',
                    enabled: true,
                }),
            ]));
        machineContributionRegistryProjectionDescribeMock.mockResolvedValue({
            supported: true,
            projection: {
                v: 2,
                generation: 12,
                familiesById: {},
                installedPackagesById: {
                    'installed-plugin': {
                        id: 'installed-plugin',
                        displayName: 'Installed Plugin',
                        version: '1.0.0',
                        enabled: true,
                        source: {
                            kind: 'path',
                            locator: '/plugins/installed-plugin',
                        },
                    },
                },
                agentsById: {},
                actionsById: {},
                resourcesById: {},
                diagnostics: [],
            },
        });
        lifecycleActionBoundary.mockImplementation(async () => {
            await deferred.promise;
            return { ok: true, result: { ok: true, kind: 'plugins_disable', action: 'disable',
                pluginId: 'installed-plugin', change: { kind: 'committed' } } };
        });

        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        await act(async () => {
            await flushAsync();
            await flushAsync();
        });
        const installedAction = findInstalledRowToggle(screen, 'installed-plugin');
        const otherAction = findInstalledRowToggle(screen, 'other-plugin');
        expect(installedAction).toMatchObject({ action: 'disable', disabled: false });
        expect(otherAction).toMatchObject({ action: 'disable', disabled: false });

        await act(async () => {
            installedAction?.toggle();
            await flushAsync();
        });

        expect(findInstalledRowToggle(screen, 'installed-plugin')?.disabled).toBe(true);
        expect(findInstalledRowToggle(screen, 'other-plugin')?.disabled).toBe(false);

        deferred.resolve();
        await act(async () => {
            await flushAsync();
            await flushAsync();
        });

        expect(capabilityRefreshRequests()).toHaveLength(1);
    });
});

/**
 * A Home with no Machine chosen yet, read through the real selection owner: its settled list is empty,
 * it is still loading, or it offers two Machines to choose from (two, so none is picked for the person).
 */
async function presentUnselectedMachineInventory(inventory: 'settledEmpty' | 'loading' | 'twoMachines'): Promise<() => void> {
    const home = lifecycleHomes.findByServerUrl('https://server-a');
    if (!home) throw new Error('Expected the selected Home fixture');
    const machines = inventory === 'twoMachines' ? ['machine-1', 'machine-2'].map((id) => {
        const fixture = createHydratedPlainMachineFixture({ id, accountId: 'account-a' });
        return { ...fixture, active: true, activeAt: Date.now(), metadata: { ...fixture.metadata!, displayName: id } };
    }) : [];
    if (inventory === 'settledEmpty') lifecycleHomes.answer(home.serverId, '/v1/machines', { body: [] });
    // The Home's list read stays open until the caller releases it: the inventory is genuinely still loading.
    const held = createDeferred<void>();
    if (inventory === 'loading') lifecycleHomes.answer(home.serverId, '/v1/machines', { body: [], respondAfter: held.promise });
    await act(async () => {
        machineAdministrationFixture.activeMachines = machines;
        machineAdministrationFixture.machineListByServerId = { 'server-a': machines };
        machineAdministrationFixture.machineListStatusByServerId = { 'server-a': inventory === 'loading' ? 'loading' : 'idle' };
        if (inventory !== 'loading') await publishMachineInventoryForTest({ serverId: 'server-a', accountId }, machines);
        clearMachineAdministrationTargetFixture();
    });
    return () => held.resolve();
}

describe('plugin pages with no Machine chosen', () => {
    // Each page's anchor renders whatever the Machine selection needs, so the page has settled before the notice is read.
    it.each([
        ['diagnostics', 'settings.plugins.diagnostics.readOnlySnapshot', 'settings.plugins.diagnostics.noTarget', 'settings.plugins.accountDataErase'],
        ['development', 'settings.plugins.development.readOnlySnapshot', 'settings.plugins.management.development.noTarget',
            'settings.plugins.management.development.action.create'],
    ] as const)('%s leads to adding a Machine only when the Home has none to choose', async (page, noticeID, chooseID, anchorID) => {
        const chipID = `settings.plugins.${page}.target.chip`;
        machineCapabilityDetectRpc.mockResolvedValue(createCapabilitiesResponse([]));
        const render = () => renderInAppPanes(React.createElement(page === 'diagnostics' ? PluginDiagnosticsScreen : PluginDevelopmentScreen));

        await presentUnselectedMachineInventory('settledEmpty');
        const empty = await render();
        await act(async () => { await flushAsync(); await flushAsync(); });
        await waitForHomeGovernance(() => expect(empty.findRow(anchorID)).toBeTruthy());
        expect(empty.findRow(noticeID)?.props.action?.onPress).toBeTypeOf('function');
        // The empty chooser is not asked to choose: the notice names the need once, and no chip offers a choice it can't open.
        expect(empty.findRow(chooseID)).toBeFalsy();
        expect(empty.findByTestId(chipID)).toBeNull();
        await act(async () => { empty.findRow(noticeID)?.props.action.onPress(); });
        expect(routerPushSpy).toHaveBeenCalledWith('/settings/machines/add');
        await empty.unmount();

        const releaseMachineList = await presentUnselectedMachineInventory('loading');
        const loading = await render();
        await act(async () => { await flushAsync(); await flushAsync(); });
        await waitForHomeGovernance(() => expect(loading.findRow(anchorID)).toBeTruthy());
        expect(loading.findRow(noticeID)?.props.action ?? null).toBeNull();
        expect(loading.findByTestId(chipID)).not.toBeNull();
        await loading.unmount();
        releaseMachineList();

        await presentUnselectedMachineInventory('twoMachines');
        const choosable = await render();
        await act(async () => { await flushAsync(); await flushAsync(); });
        await waitForHomeGovernance(() => expect(choosable.findRow(chooseID)).toBeTruthy());
        expect(choosable.findRow(noticeID)).toBeFalsy();
        expect(choosable.findByTestId(chipID)).not.toBeNull();
        await choosable.unmount();
    });
});
