import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliAuthStatusData } from '@/sync/api/capabilities/capabilitiesProtocol';
import type { ActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { profileDefaults, type Profile } from '@/sync/domains/profiles/profile';
import type { ProviderSettingsPlugin } from '@/agents/providers/shared/providerSettingsPlugin';
import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { createReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';

import { createReactiveStorageStoreMock, createStorageModuleMock, createStoreHooksModuleMock } from '@/dev/testkit/mocks/storage';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createTextModuleMock } from '@/dev/testkit/mocks/text';
import { createUnistylesMock } from '@/dev/testkit/mocks/unistyles';
import { createExpoVectorIconsMock } from '@/dev/testkit/mocks/icons';
import {
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { installSessionSettingsEntryModuleMocks } from '../sessionSettingsEntryTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let mockProviderId: string | null = 'codex';
let shouldThrowOnAppPaneScope = false;
const routerPushSpy = vi.fn();
const modalShowSpy = vi.fn();
const mockProviderSettingsPlugin = vi.hoisted(
    () => vi.fn<(providerId: string) => ProviderSettingsPlugin | null>(() => null),
);
const featureEnabledById = new Map<string, boolean>();

const machineCapabilitiesInvokeMock = vi.fn(async () => ({
    supported: true,
    response: { ok: true, result: { plan: null } },
}));
const applySettingsMock = vi.fn();
const tauriDesktopState = vi.hoisted(() => ({ value: true }));
const cliDetectionState = {
    available: { codex: false } as Record<string, boolean | null>,
    login: { codex: null } as Record<string, boolean | null>,
    authStatus: { codex: null } as Record<string, CliAuthStatusData | null>,
    resolvedPath: { codex: null } as Record<string, string | null>,
    resolutionSource: { codex: null } as Record<string, 'override' | 'system' | 'managed' | null>,
    tmux: null,
    isDetecting: false,
    timestamp: 1,
    refresh: vi.fn(),
};
const paneApi = {
    scopeId: 'settings:provider:codex',
    scopeState: null as any,
    openRight: vi.fn(),
    closeRight: vi.fn(),
    setRightTab: vi.fn(),
    setRightTabState: vi.fn(),
    openBottom: vi.fn(),
    closeBottom: vi.fn(),
    setBottomTab: vi.fn(),
    setBottomTabState: vi.fn(),
    openDetailsTab: vi.fn(),
    setDetailsTabState: vi.fn(),
    pinDetailsTab: vi.fn(),
    unpinDetailsTab: vi.fn(),
    closeDetails: vi.fn(),
    closeDetailsTab: vi.fn(),
    setActiveDetailsTab: vi.fn(),
};
const useCLIDetectionMock = vi.fn();
const useCapabilityInstallabilityMock = vi.fn();
function createConnectedServiceProfile(
    profileId = 'work',
): Profile['connectedServicesV2'][number]['profiles'][number] {
    return {
        profileId,
        status: 'connected',
        kind: 'oauth',
        providerEmail: null,
        providerAccountId: null,
        expiresAt: null,
        lastUsedAt: null,
        health: null,
    };
}

function createCodexConnectedService(
    overrides: Partial<Profile['connectedServicesV2'][number]> = {},
): Profile['connectedServicesV2'][number] {
    return {
        serviceId: 'openai-codex',
        profiles: [createConnectedServiceProfile()],
        groups: [],
        ...overrides,
    };
}

let profileState: Profile = {
    ...profileDefaults,
    id: 'profile-1',
    connectedServicesV2: [createCodexConnectedService()],
};
let machinesState = [
    { id: 'm1', metadata: { displayName: 'Machine One', host: 'm1', homeDir: '/Users/m1' } },
    { id: 'm2', metadata: { displayName: 'Machine Two', host: 'm2', homeDir: '/Users/m2' } },
    { id: 'm3', metadata: { displayName: 'Machine Three', host: 'm3', homeDir: '/Users/m3' } },
];
let machineListByServerIdState = {
    server1: [
        { id: 'm1', revokedAt: null },
        { id: 'm2', revokedAt: null },
    ],
    server2: [
        { id: 'm3', revokedAt: null },
    ],
};
let machineListStatusByServerIdState = {
    server1: { status: 'ready' },
    server2: { status: 'ready' },
};
const sessionStore = createReactiveStorageStoreMock({ isDataReady: true });

function backendSession(machineId: string, updatedAt: number) {
    return createSessionFixture({
        id: `session-${machineId}`,
        updatedAt,
        metadata: { machineId, path: `/Users/${machineId}/p`, host: machineId, homeDir: `/Users/${machineId}` },
    });
}

function sessionRows(...sessions: ReturnType<typeof backendSession>[]) {
    return Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)]));
}

let activeServerSnapshot: ActiveServerSnapshot = {
    serverId: 'server1',
    serverUrl: 'http://localhost:3000',
    generation: 1,
};
let activeServerSubscriber: ((snapshot: ActiveServerSnapshot) => void) | null = null;
const passThrough = (componentName: string) => createPassThroughModule([componentName]);

installSessionSettingsEntryModuleMocks({
    reactNative: () =>
        createReactNativeWebMock({
            View: 'View',
            TextInput: 'TextInput',
            Easing: {
                bezier: () => 'bezier',
                linear: 'linear',
            },
            Platform: {
                OS: 'ios',
                select: (value: any) => (value && typeof value === 'object' ? (value.ios ?? value.default) : value),
            },
        }),
    unistyles: () => createUnistylesMock(),
    routerModule: () => {
        const routerMock = createExpoRouterMock({
            router: {
                push: (value) => routerPushSpy(value),
                back: () => undefined,
                replace: () => undefined,
                setParams: vi.fn(),
            },
        });
        return {
            ...routerMock.module,
            useLocalSearchParams: () => ({ providerId: mockProviderId }),
            Redirect: (props: any) => React.createElement('Redirect', props),
        };
    },
    textModule: () => createTextModuleMock({ translate: (key) => key }),
    modalModule: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                show: (...args: any[]) => modalShowSpy(...args),
            },
        }).module;
    },
    featureEnabled: (featureId) =>
        featureEnabledById.get(featureId) ?? false,
    storageModule: (importOriginal) =>
        createStorageModuleMock({
            importOriginal,
            overrides: {
                // Test boundary fixture: this route reads a small subset of the storage contract.
                useSettings: (() => settingsState) as any,
                useAllMachines: (() => machinesState) as any,
                useMachineListByServerId: (() => machineListByServerIdState) as any,
                useMachineListStatusByServerId: (() => machineListStatusByServerIdState) as any,
                useLocalSetting: ((key: string) => {
                    if (key === 'bottomPaneHeightPx') return 320;
                    if (key === 'bottomPaneHeightBasisPx') return 900;
                    return undefined;
                }) as any,
                useLocalSettingMutable: ((key: string) => {
                    if (key === 'bottomPaneHeightPx') return [320, vi.fn()] as const;
                    if (key === 'bottomPaneHeightBasisPx') return [900, vi.fn()] as const;
                    if (key === 'contextSelectionsV1') {
                        return [
                            settingsState.contextSelectionsV1,
                            (next: any) => {
                                settingsState.contextSelectionsV1 = next;
                            },
                        ] as const;
                    }
                    return [undefined, vi.fn()] as const;
                }) as any,
                useSettingMutable: ((key: string) => {
                    if (key === 'contextSelectionsV1') {
                        return [
                            settingsState.contextSelectionsV1,
                            (next: any) => {
                                settingsState.contextSelectionsV1 = next;
                            },
                        ] as const;
                    }
                    return [undefined, vi.fn()] as const;
                }) as any,
                useSetting: (key: string) => {
                    if (key === 'serverSelectionGroups') return {};
                    if (key === 'serverSelectionActiveTargetKind') return 'server';
                    if (key === 'serverSelectionActiveTargetId') return 'server1';
                    return undefined;
                },
                useMachine: () => null,
                storage: sessionStore,
                useSessionsReady: () => sessionStore(state => state.isDataReady),
            },
        }),
    storeHooksModule: (importOriginal) =>
        createStoreHooksModuleMock({
            importOriginal,
            overrides: {
                useProfile: () => profileState,
            },
        }),
});

vi.mock('@expo/vector-icons', () => createExpoVectorIconsMock());

vi.mock('@/components/ui/lists/ItemList', () => passThrough('ItemList'));

vi.mock('@/components/ui/lists/ItemGroup', () => passThrough('ItemGroup'));

vi.mock('@/components/ui/lists/Item', () => passThrough('Item'));
vi.unmock('@/components/ui/icons/Icon');

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: 'Switch',
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => {
        const toggle = () => props.onOpenChange?.(!props.open);
        const openMenu = () => props.onOpenChange?.(true);
        const closeMenu = () => props.onOpenChange?.(false);
        const triggerNode =
            typeof props.trigger === 'function'
                ? props.trigger({ open: Boolean(props.open), toggle, openMenu, closeMenu, selectedItem: null })
                : props.trigger;
        const itemTriggerNode = props.itemTrigger
            ? React.createElement('Item', {
                ...(props.itemTrigger.itemProps ?? {}),
                title: props.itemTrigger.title,
                subtitle: props.itemTrigger.subtitle,
                icon: props.itemTrigger.icon,
                detail: undefined,
                onPress: toggle,
                showChevron: false,
                selected: false,
            })
            : null;
        return React.createElement('DropdownMenu', props, itemTriggerNode ?? triggerNode ?? null);
    },
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
    TextInput: 'TextInput',
}));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => tauriDesktopState.value,
}));

vi.mock('@/sync/sync', () => ({
    sync: {
        applySettings: applySettingsMock,
    },
}));

vi.mock('@/sync/store/settingsWriters', () => ({
    useApplySettings: () => applySettingsMock,
}));

vi.mock('@/sync/domains/server/serverProfiles', () => ({
    getActiveServerSnapshot: () => activeServerSnapshot,
    listServerProfiles: () => [{ id: 'server1', serverUrl: 'http://localhost:3000', webappUrl: 'http://localhost:8081', name: 'server1' }],
}));

vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: () => activeServerSnapshot,
    subscribeActiveServer: (listener: (snapshot: ActiveServerSnapshot) => void) => {
        activeServerSubscriber = listener;
        return () => {
            if (activeServerSubscriber === listener) {
                activeServerSubscriber = null;
            }
        };
    },
}));

vi.mock('@/sync/domains/server/selection/serverSelectionResolution', () => ({
    getEffectiveServerSelectionFromRawSettings: () => ({ serverIds: ['server1'] }),
}));

vi.mock('@/hooks/auth/useCLIDetection', () => ({
    useCLIDetection: (...args: any[]) => useCLIDetectionMock(...args),
}));

vi.mock('@/hooks/machine/useCapabilityInstallability', () => ({
    useCapabilityInstallability: (...args: any[]) => useCapabilityInstallabilityMock(...args),
}));

vi.mock('@/sync/ops', async (importOriginal) => {
    const actual: any = await importOriginal();
    return { ...actual, machineCapabilitiesInvoke: machineCapabilitiesInvokeMock };
});

vi.mock('@/agents/catalog/catalog', async (importOriginal) => {
    const actual: any = await importOriginal();
    const createMockAgentCore = (agentId: string) => {
        if (agentId === 'claude') {
            return {
                id: agentId,
                displayNameKey: 'Claude',
                subtitleKey: 'subtitle',
                availability: { experimental: false },
                resume: { supportsVendorResume: false, experimental: false },
                sessionModes: { kind: 'none' },
                model: {
                    supportsSelection: true,
                    supportsFreeform: true,
                    defaultMode: 'claude-sonnet-4-6',
                    allowedModes: ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5'],
                    dynamicProbe: 'static-only',
                    nonAcpApplyScope: 'spawn_only',
                    acpApplyBehavior: 'set_model',
                    acpModelConfigOptionId: null,
                },
                cli: {
                    detectKey: agentId,
                    installBanner: { installKind: 'installer', installCommand: null, guideUrl: null },
                },
                uiConnectedService: { serviceId: null, label: 'cloud', connectRoute: null },
                connectedServices: {
                    supportedServiceIds: ['anthropic'],
                },
                localControl: { supported: false },
                ui: { agentPickerIconName: 'code-slash' },
            };
        }

        return {
            id: agentId,
            displayNameKey:
                agentId === 'customAcp'
                    ? 'agentInput.agent.customAcp'
                    : agentId === 'opencode'
                        ? 'agentInput.agent.opencode'
                        : 'Codex',
            subtitleKey: 'subtitle',
            availability: { experimental: false },
            resume: { supportsVendorResume: false, experimental: false },
            sessionModes: { kind: 'none' },
            model: {
                supportsSelection: true,
                supportsFreeform: true,
                defaultMode: 'default',
                allowedModes: ['default'],
                dynamicProbe: 'static-only',
                nonAcpApplyScope: 'spawn_only',
                acpApplyBehavior: 'set_model',
                acpModelConfigOptionId: null,
            },
            cli: {
                detectKey: agentId === 'cursor' ? 'cursor-agent' : agentId,
                installBanner: { installKind: 'installer', installCommand: null, guideUrl: null },
            },
            uiConnectedService: {
                serviceId: null,
                label: agentId === 'customAcp' ? 'Custom ACP' : 'cloud',
                connectRoute: null,
            },
            connectedServices: {
                supportedServiceIds: ['openai-codex'],
            },
            localControl: { supported: false },
            ui: { agentPickerIconName: agentId === 'customAcp' ? 'git-network-outline' : 'code-slash' },
        };
    };
    return {
        ...actual,
        isAgentId: (v: any) => v === 'codex' || v === 'customAcp' || v === 'opencode' || v === 'claude' || v === 'cursor',
        getAgentCore: (agentId: string) => createMockAgentCore(agentId),
    };
});

vi.mock('@/agents/providers/registry/providerSettingsRegistry', () => ({
    PROVIDER_SETTINGS_PLUGINS: [],
    getProviderSettingsPlugin: (providerId: string) => mockProviderSettingsPlugin(providerId),
}));

vi.mock('@/agents/providers/registry/providerLocalAuthRegistry', () => ({
    getProviderLocalAuthPlugin: () => ({
        providerId: 'codex',
        support: 'login_terminal',
        docsUrl: 'https://example.com/codex',
        buildAuthLaunches: () => [{ kind: 'primary', initialCommand: 'codex login' }],
    }),
}));

vi.mock('@/sync/domains/permissions/permissionModeOptions', () => ({
    getPermissionModeLabelForAgentType: () => 'Ask',
    getPermissionModeOptionsForAgentType: () => [
        { value: 'default', label: 'Default', description: 'Use the global default', icon: 'list' },
        { value: 'ask', label: 'Ask', description: 'Ask each time', icon: 'question' },
    ],
}));

vi.mock('@happier-dev/agents', async (importOriginal) => {
    const actual: any = await importOriginal();
    return {
        ...actual,
        getAgentAdvancedModeCapabilities: () => ({ supportsRuntimeModeSwitch: false }),
        getProviderCliRuntimeSpec: () => ({
            id: 'codex',
            binaryName: 'codex',
            sourcePreferenceDefault: 'system-first',
            managedInstall: {
                kind: 'github_release_binary',
                githubRepo: 'openai/codex',
                binaryName: 'codex',
            },
            manualInstallKind: 'command',
            docsUrl: 'https://github.com/openai/codex',
        }),
    };
});

vi.mock('@/components/settings/providers/ProviderCliInstallItem', () => passThrough('ProviderCliInstallItem'));

vi.mock('@/components/contextBar/ContextBar', () => passThrough('ContextBar'));

vi.mock('@/components/ui/layout/BadgeGrid', () => passThrough('BadgeGrid'));

vi.mock(
    '@/components/settings/providers/authentication/ProviderAuthenticationTerminalPane',
    () => passThrough('ProviderAuthenticationTerminalPane'),
);

vi.mock('@/components/appShell/panes/AppPaneScopeHost', () => ({
    AppPaneScopeHost: (props: any) => React.createElement('AppPaneScopeHost', props, props.main),
}));

vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
    useAppPaneScope: () => {
        if (shouldThrowOnAppPaneScope) {
            throw new Error('useAppPaneScope called unexpectedly');
        }
        return paneApi;
    },
}));

vi.mock('@/components/settings/providers/authentication/useProviderAuthenticationState', () => ({
    useProviderAuthenticationState: (params: any) => {
        const providerId = params.providerId;
        const authStatus = cliDetectionState.authStatus?.[providerId] ?? null;
        return {
            canLaunchAuth: true,
            machineId: params.primaryMachine?.id ?? null,
            machineHomeDir: params.primaryMachine?.metadata?.homeDir ?? null,
            authLaunches: [
                { kind: 'primary', initialCommand: 'codex login' },
                { kind: 'device_code', initialCommand: 'codex login --device-auth' },
            ],
            authStatus,
            canCheckNow: true,
            loginActionKind: authStatus?.state === 'logged_in' ? 'reauthenticate' : 'login',
            docsUrl: null,
        };
    },
}));

async function renderProviderSettingsScreen() {
    const Screen = (await import('@/app/(app)/settings/providers/[providerId]')).default;
    return renderScreen(React.createElement(Screen));
}

function createClaudeUnifiedTerminalSettingsPlugin(): ProviderSettingsPlugin {
    return {
        providerId: 'claude',
        title: { key: 'settingsProviders.plugins.claude.title' },
        icon: { ionName: 'sparkles-outline', color: { kind: 'theme', token: 'orange' } },
        settings: {},
        uiSections: [
            {
                id: 'claudeUnifiedTerminal',
                featureId: 'providers.claude.unifiedTerminal',
                title: { key: 'settingsProviders.plugins.claude.sections.claudeUnifiedTerminal.title' },
                fields: [
                    {
                        key: 'claudeUnifiedTerminalEnabled',
                        kind: 'boolean',
                        title: { key: 'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalEnabled.title' },
                    },
                    {
                        key: 'claudeUnifiedTerminalHost',
                        kind: 'enum',
                        title: { key: 'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalHost.title' },
                        enumOptions: [
                            { id: 'auto', title: { key: 'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalHost.options.auto.title' } },
                            { id: 'tmux', title: { key: 'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalHost.options.tmux.title' } },
                            { id: 'zellij', title: { key: 'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalHost.options.zellij.title' } },
                        ],
                    },
                ],
            },
        ],
        buildOutgoingMessageMetaExtras: () => ({}),
    };
}

describe('ProviderSettingsScreen', () => {
    afterEach(() => {
        standardCleanup();
    });

    beforeEach(() => {
        mockProviderId = 'codex';
        shouldThrowOnAppPaneScope = false;
        tauriDesktopState.value = true;
        applySettingsMock.mockReset();
        cliDetectionState.available = { codex: false };
        cliDetectionState.login = { codex: null };
        cliDetectionState.authStatus = { codex: null };
        cliDetectionState.resolvedPath = { codex: null };
        cliDetectionState.resolutionSource = { codex: null };
        cliDetectionState.tmux = null;
        cliDetectionState.isDetecting = false;
        cliDetectionState.timestamp = 1;
        cliDetectionState.refresh = vi.fn();
        profileState = {
            ...profileDefaults,
            id: 'profile-1',
            connectedServicesV2: [createCodexConnectedService()],
        };
        paneApi.scopeState = null;
        paneApi.openRight.mockReset();
        paneApi.closeRight.mockReset();
        paneApi.setRightTab.mockReset();
        paneApi.setRightTabState.mockReset();
        paneApi.openBottom.mockReset().mockImplementation(({ tabId }) => {
            paneApi.scopeState = { bottom: { isOpen: true, activeTabId: tabId } };
        });
        paneApi.closeBottom.mockReset();
        paneApi.setBottomTab.mockReset();
        paneApi.setBottomTabState.mockReset();
        paneApi.openDetailsTab.mockReset();
        paneApi.setDetailsTabState.mockReset();
        paneApi.pinDetailsTab.mockReset();
        paneApi.unpinDetailsTab.mockReset();
        paneApi.closeDetails.mockReset();
        paneApi.closeDetailsTab.mockReset();
        paneApi.setActiveDetailsTab.mockReset();
        settingsState.backendEnabledByTargetKey = {};
        settingsState.sessionDefaultPermissionModeByTargetKey = {};
        settingsState.backendCliSourcePreferenceById = {};
        Reflect.deleteProperty(settingsState, 'claudeUnifiedTerminalQuestionResponseLocation');
        Reflect.deleteProperty(settingsState, 'claudeUnifiedTerminalPermissionResponseLocation');
        settingsState.contextSelectionsV1 = undefined;
        settingsState.opencodeServerBaseUrl = '';
        settingsState.opencodeServerBaseUrlByServerIdV1 = {};
        sessionStore.setState({ isDataReady: true, sessions: {}, sessionListRenderables: {}, machines: {} });
        machinesState = [
            { id: 'm1', metadata: { displayName: 'Machine One', host: 'm1', homeDir: '/Users/m1' } },
            { id: 'm2', metadata: { displayName: 'Machine Two', host: 'm2', homeDir: '/Users/m2' } },
            { id: 'm3', metadata: { displayName: 'Machine Three', host: 'm3', homeDir: '/Users/m3' } },
        ];
        machineListByServerIdState = {
            server1: [
                { id: 'm1', revokedAt: null },
                { id: 'm2', revokedAt: null },
            ],
            server2: [
                { id: 'm3', revokedAt: null },
            ],
        };
        machineListStatusByServerIdState = {
            server1: { status: 'ready' },
            server2: { status: 'ready' },
        };
        activeServerSnapshot = {
            serverId: 'server1',
            serverUrl: 'http://localhost:3000',
            generation: 1,
        };
        activeServerSubscriber = null;
        useCLIDetectionMock.mockReset();
        useCLIDetectionMock.mockImplementation(() => cliDetectionState);
        useCapabilityInstallabilityMock.mockReset();
        useCapabilityInstallabilityMock.mockReturnValue({ kind: 'installable' });
        routerPushSpy.mockReset();
        modalShowSpy.mockReset();
        mockProviderSettingsPlugin.mockReset();
        mockProviderSettingsPlugin.mockReturnValue(null);
        featureEnabledById.clear();
        featureEnabledById.set('connectedServices', true);
        featureEnabledById.set('connectedServices.accountGroups', true);
    });

    it('draws the CLI status indicator while detection is pending', async () => {
        cliDetectionState.available = { codex: null };
        cliDetectionState.isDetecting = true;

        const screen = await renderProviderSettingsScreen();
        const statusRow = screen.findAllByType('Item').find((item) => item.props.mode === 'info');
        expect(statusRow?.props.icon).toBeTruthy();
        const indicator = await renderScreen(statusRow!.props.icon);
        expect(indicator.findAllByType('Path').length).toBeGreaterThan(0);
    });

    it('surfaces provider CLI install via capability installer item', async () => {
        const screen = await renderProviderSettingsScreen();
        const installer = screen.findByType('ProviderCliInstallItem' as any);
        expect(installer.props.machineId).toBe('m1');
        expect(installer.props.serverId).toBe('server1');
        expect(installer.props.capabilityId).toBe('cli.codex');
        expect(installer.props.installed).toBe(false);
        expect(installer.props.managedInstalled).toBe(false);
        expect(installer.props.installability).toMatchObject({ kind: 'installable' });
    });

    it('uses provider capability ids for installability when the CLI detect key differs', async () => {
        mockProviderId = 'cursor';
        cliDetectionState.available = { cursor: true };
        cliDetectionState.login = { cursor: null };
        cliDetectionState.authStatus = { cursor: null };
        cliDetectionState.resolvedPath = { cursor: null };
        cliDetectionState.resolutionSource = { cursor: 'system' };

        const screen = await renderProviderSettingsScreen();
        const installer = screen.findByType('ProviderCliInstallItem' as any);
        expect(installer.props.capabilityId).toBe('cli.cursor');
        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m1', expect.objectContaining({
            agentIds: ['cursor'],
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            capabilityId: 'cli.cursor',
        }));
    });

    it('opens the machine login terminal for device-code sign-in outside desktop', async () => {
        tauriDesktopState.value = false;

        const screen = await renderProviderSettingsScreen();

        expect(screen.findAllByType('ProviderCliInstallItem' as any)).toHaveLength(1);
        expect(screen.findAllByType('ProviderAuthenticationTerminalPane' as any)).toHaveLength(0);
        expect(screen.findByTestId('settings-provider-auth-status')).toBeTruthy();
        expect(screen.findByTestId('settings-provider-auth-check-now')).toBeTruthy();

        await screen.pressByTestIdAsync('settings-provider-auth-device-code');

        const terminal = screen.findByType('AppPaneScopeHost' as any).props.bottomPane;
        expect(terminal.props).toMatchObject({
            machineId: 'm1',
            authLaunch: { kind: 'device_code' },
        });

        await act(async () => screen.findByType('ContextBar' as any).props.machine.onSelect('m2'));

        expect(screen.findByType('AppPaneScopeHost' as any).props.bottomPane).toBeNull();
    });

    it('renders a machine-only context bar scoped to the active server machines', async () => {
        const screen = await renderProviderSettingsScreen();
        const contextBar = screen.findByType('ContextBar' as any);
        expect(contextBar.props.mode).toBe('machine_only');
        expect(contextBar.props.machine.selectedId).toBe('m1');
        expect(contextBar.props.machine.items.map((item: any) => item.id)).toEqual(['m1', 'm2']);
    });

    it('uses the newest cached session on the active server when all its machines are offline', async () => {
        sessionStore.setState({ isDataReady: false });
        const older = backendSession('m1', 10);
        sessionStore.setState({
            sessions: { [older.id]: older },
            sessionListRenderables: sessionRows(older, backendSession('m2', 30), backendSession('m3', 50)),
        });

        const screen = await renderProviderSettingsScreen();
        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBe('m2');
        expect(settingsState.contextSelectionsV1).toBeUndefined();
    });

    it('uses the first eligible machine when history is late and saves it only if selected', async () => {
        sessionStore.setState({ isDataReady: false });
        const availableMachines = machinesState;
        machinesState = [];
        const screen = await renderProviderSettingsScreen();
        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBeNull();

        await act(async () => {
            machinesState = availableMachines;
            activeServerSnapshot = { ...activeServerSnapshot, generation: 2 };
            activeServerSubscriber?.(activeServerSnapshot);
        });

        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBe('m1');
        expect(settingsState.contextSelectionsV1).toBeUndefined();

        await act(async () => {
            sessionStore.setState({ sessionListRenderables: sessionRows(backendSession('m2', 30)) });
        });

        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBe('m1');
        expect(settingsState.contextSelectionsV1).toBeUndefined();

        await act(async () => screen.findByType('ContextBar' as any).props.machine.onSelect('m1'));

        expect(settingsState.contextSelectionsV1?.selectionsByKey['providerSettings.codex']?.machineId).toBe('m1');
    });

    it('honors a saved machine when it becomes available again', async () => {
        settingsState.contextSelectionsV1 = {
            v: 1,
            selectionsByKey: { 'providerSettings.codex': { machineId: 'm2', workspacePath: '' } },
        };
        const availableMachines = machinesState;
        machinesState = machinesState.filter(machine => machine.id !== 'm2');
        const screen = await renderProviderSettingsScreen();
        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBe('m1');

        await act(async () => {
            machinesState = availableMachines;
            activeServerSnapshot = { ...activeServerSnapshot, generation: 2 };
            activeServerSubscriber?.(activeServerSnapshot);
        });

        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBe('m2');
    });

    it('prefers an online machine when the machine of the newest session is offline', async () => {
        machinesState = machinesState.map(machine => ({ ...machine, active: machine.id === 'm2' }));
        const newest = backendSession('m1', 50);
        sessionStore.setState({
            sessions: { [newest.id]: newest },
            sessionListRenderables: sessionRows(backendSession('m2', 30), newest),
        });

        const screen = await renderProviderSettingsScreen();
        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBe('m2');
    });

    it('keeps a previously chosen offline machine when another machine has recent activity', async () => {
        machinesState = machinesState.map(machine => ({ ...machine, active: machine.id === 'm2' }));
        settingsState.contextSelectionsV1 = {
            v: 1,
            selectionsByKey: { 'providerSettings.codex': { machineId: 'm1', workspacePath: '' } },
        };
        sessionStore.setState({ sessionListRenderables: sessionRows(backendSession('m2', 30)) });

        const screen = await renderProviderSettingsScreen();
        expect(screen.findByType('ContextBar' as any).props.machine.selectedId).toBe('m1');
    });

    it('keeps the active sign-in on its machine when session recency changes', async () => {
        tauriDesktopState.value = false;
        const initial = backendSession('m1', 10);
        sessionStore.setState({ sessions: { [initial.id]: initial }, sessionListRenderables: sessionRows(initial) });
        const screen = await renderProviderSettingsScreen();
        await screen.pressByTestIdAsync('settings-provider-auth-device-code');

        expect(screen.findByType('AppPaneScopeHost' as any).props.bottomPane?.props.machineId).toBe('m1');

        const newer = backendSession('m2', 30);
        await act(async () => {
            sessionStore.setState({
                sessions: { [initial.id]: initial, [newer.id]: newer },
                sessionListRenderables: sessionRows(initial, newer),
            });
            machinesState = [...machinesState];
            activeServerSnapshot = { ...activeServerSnapshot, generation: 2 };
            activeServerSubscriber?.(activeServerSnapshot);
        });

        expect(screen.findByType('AppPaneScopeHost' as any).props.bottomPane?.props.machineId).toBe('m1');
    });

    it('falls back to active server machines when the server-scoped machine cache is not populated yet', async () => {
        machinesState = [
            { id: 'm1', metadata: { displayName: 'Machine One', host: 'm1', homeDir: '/Users/m1' } },
            { id: 'm2', metadata: { displayName: 'Machine Two', host: 'm2', homeDir: '/Users/m2' } },
            { id: 'm3', metadata: { displayName: 'Machine Three', host: 'm3', homeDir: '/Users/m3' } },
        ];
        machineListByServerIdState = {
            server1: [],
            server2: [
                { id: 'm3', revokedAt: null },
            ],
        };

        const screen = await renderProviderSettingsScreen();
        const contextBar = screen.findByType('ContextBar' as any);
        expect(contextBar.props.machine.selectedId).toBe('m1');
        expect(contextBar.props.machine.items.map((item: any) => item.id)).toEqual(['m1', 'm2']);

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m1', expect.objectContaining({
            serverId: 'server1',
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm1',
            serverId: 'server1',
        }));
    });

    it('uses the context bar machine selection for CLI detection and installability', async () => {
        const screen = await renderProviderSettingsScreen();
        const contextBar = screen.findByType('ContextBar' as any);
        await act(async () => {
            contextBar.props.machine.onSelect('m2');
        });
        await flushHookEffects();

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m2', expect.objectContaining({
            serverId: 'server1',
            agentIds: ['codex'],
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm2',
            serverId: 'server1',
        }));
    });

    it('marks the installer row as managed-installed when the detected CLI resolves inside Happier tools', async () => {
        cliDetectionState.available = { codex: true };
        cliDetectionState.resolutionSource = { codex: 'managed' };

        const screen = await renderProviderSettingsScreen();
        const installer = screen.findByType('ProviderCliInstallItem' as any);
        expect(installer.props.installed).toBe(true);
        expect(installer.props.managedInstalled).toBe(true);
    });

    it('updates the selected machine when the active server changes', async () => {
        const screen = await renderProviderSettingsScreen();

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m1', expect.objectContaining({
            autoDetect: true,
            includeLoginStatus: true,
            serverId: 'server1',
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm1',
            capabilityId: 'cli.codex',
            serverId: 'server1',
        }));

        await act(async () => {
            activeServerSnapshot = {
                serverId: 'server2',
                serverUrl: 'http://localhost:4000',
                generation: 2,
            };
            activeServerSubscriber?.(activeServerSnapshot);
        });
        await flushHookEffects();

        const contextBar = screen.findByType('ContextBar' as any);
        expect(contextBar.props.machine.selectedId).toBe('m3');
        expect(contextBar.props.machine.items.map((item: any) => item.id)).toEqual(['m3']);

        expect(useCLIDetectionMock).toHaveBeenLastCalledWith('m3', expect.objectContaining({
            autoDetect: true,
            includeLoginStatus: true,
            serverId: 'server2',
        }));
        expect(useCapabilityInstallabilityMock).toHaveBeenLastCalledWith(expect.objectContaining({
            machineId: 'm3',
            capabilityId: 'cli.codex',
            serverId: 'server2',
        }));

    });

    it('includes a permissions section to set the default permission mode for this backend', async () => {
        const screen = await renderProviderSettingsScreen();
        const items = screen.findAllByType('Item' as any);
        const permissionItem = items.find((item: any) => item?.props?.title === 'settingsSession.permissions.defaultPermissionModeTitle');
        expect(permissionItem).toBeTruthy();
    });

    it('shows the shared connected-services default auth row for providers that support connected services', async () => {
        const screen = await renderProviderSettingsScreen();
        const row = screen.findAllByType('Item' as any)
            .find((node: any) => node.props?.testID === 'settings-connected-services-default-auth-codex');
        expect(row).toBeTruthy();
    });

    it('routes the provider default-auth chooser settings action to the selected connected service settings screen', async () => {
        profileState = {
            ...profileDefaults,
            id: 'profile-1',
            connectedServicesV2: [createCodexConnectedService({ profiles: [] })],
        };
        const screen = await renderProviderSettingsScreen();
        const row = screen.findAllByType('Item' as any)
            .find((node: any) => node.props?.testID === 'settings-connected-services-default-auth-codex');
        expect(row).toBeTruthy();
        row?.props?.onPress?.();
        const modalDescriptor = modalShowSpy.mock.calls.at(-1)?.[0];
        modalDescriptor?.props?.onOpenSettings?.('openai-codex');
        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/settings/connected-services/[serviceId]',
            params: { serviceId: 'openai-codex' },
        });
    });

    it('shows the provider default model as a friendly model name instead of a raw model id', async () => {
        mockProviderId = 'claude';

        const screen = await renderProviderSettingsScreen();
        const items = screen.findAllByType('Item' as any);
        const defaultModelItem = items.find((item: any) => item?.props?.title === 'settingsProviders.defaultModelTitle');

        expect(defaultModelItem?.props?.subtitle).toBe('Sonnet 4.6');
    });

    it('lets users opt in to idle Claude reclamation and edit its duration', async () => {
        mockProviderId = 'claude';
        const { CLAUDE_PROVIDER_SETTINGS_PLUGIN } = await import('@/agents/providers/claude/settings/plugin');
        mockProviderSettingsPlugin.mockReturnValue(CLAUDE_PROVIDER_SETTINGS_PLUGIN);
        const { CLAUDE_REMOTE_PROVIDER_SETTINGS_DEFAULTS } = await import('@happier-dev/agents');
        // Storage normally supplies canonical defaults; this route harness uses a sparse boundary fixture.
        Object.assign(settingsState, CLAUDE_REMOTE_PROVIDER_SETTINGS_DEFAULTS);
        const screen = await renderProviderSettingsScreen();
        const toggle = screen.findByTestId('settings-provider-field-claudeRemoteIdleReclaimEnabled');
        expect(toggle).toBeTruthy();
        await screen.pressByTestIdAsync('settings-provider-field-claudeRemoteIdleReclaimEnabled');
        expect(applySettingsMock).toHaveBeenCalledWith({ claudeRemoteIdleReclaimEnabled: true });
        const field = screen.findByTestId('settings-provider-field-claudeRemoteIdleReclaimTimeoutMinutes');
        if (!field) throw new Error('Idle duration field is missing');
        const input = field.findByType('TextInput' as any);
        expect(input.props.value).toBe('30');
        await act(async () => { input.props.onChangeText('45'); });
        expect(applySettingsMock).toHaveBeenCalledWith({ claudeRemoteIdleReclaimTimeoutMinutes: 45 });
        applySettingsMock.mockClear();
        await act(async () => { input.props.onChangeText('0'); });
        expect(applySettingsMock).not.toHaveBeenCalled();
    });

    it('saves the chosen remote YOLO removal policy to Account settings', async () => {
        mockProviderId = 'claude';
        const { CLAUDE_PROVIDER_SETTINGS_PLUGIN } = await import('@/agents/providers/claude/settings/plugin');
        mockProviderSettingsPlugin.mockReturnValue(CLAUDE_PROVIDER_SETTINGS_PLUGIN);

        const screen = await renderProviderSettingsScreen();
        const menu = screen.findAllByType('DropdownMenu').find((node) =>
            node.findAllByProps({ testID: 'settings-provider-field-claudeYoloRemovalSafetyPolicy' }).length > 0);
        if (!menu) throw new Error('Remote YOLO removal policy menu is missing');
        expect(menu.props.selectedId).toBe('ask');
        expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual(['ask', 'deny', 'allow_once']);
        for (const policy of ['deny', 'allow_once', 'ask']) {
            await act(async () => { menu.props.onSelect(policy); });
            expect(applySettingsMock).toHaveBeenLastCalledWith({ claudeYoloRemovalSafetyPolicy: policy });
        }
    });

    it('hides feature-gated provider setting sections when the feature is disabled', async () => {
        mockProviderId = 'claude';
        mockProviderSettingsPlugin.mockReturnValue(createClaudeUnifiedTerminalSettingsPlugin());
        featureEnabledById.set('providers.claude.unifiedTerminal', false);

        const screen = await renderProviderSettingsScreen();

        expect(screen.findAllByType('Item' as any).some((item: any) => item.props?.title === 'settingsProviders.plugins.claude.fields.claudeUnifiedTerminalEnabled.title')).toBe(false);
    });

    it('renders and writes Claude unified terminal settings when the feature is enabled', async () => {
        mockProviderId = 'claude';
        mockProviderSettingsPlugin.mockReturnValue(createClaudeUnifiedTerminalSettingsPlugin());
        featureEnabledById.set('providers.claude.unifiedTerminal', true);

        const screen = await renderProviderSettingsScreen();

        expect(screen.findByTestId('settings-provider-field-claudeUnifiedTerminalEnabled')).toBeTruthy();
        expect(screen.findByTestId('settings-provider-field-claudeUnifiedTerminalHost')).toBeTruthy();

        await screen.pressByTestIdAsync('settings-provider-field-claudeUnifiedTerminalEnabled');
        await flushHookEffects();

        expect(applySettingsMock).toHaveBeenCalledWith({
            claudeUnifiedTerminalEnabled: true,
        });

        const hostMenu = screen.findAllByType('DropdownMenu' as any)
            .find((node: any) => Array.isArray(node.props?.items) && node.props.items.some((item: any) => item.id === 'zellij'));

        expect(hostMenu).toBeTruthy();
        await act(async () => {
            hostMenu?.props.onSelect('zellij');
        });
        await flushHookEffects();

        expect(applySettingsMock).toHaveBeenCalledWith({
            claudeUnifiedTerminalHost: 'zellij',
        });
    });

    it('renders independent question and permission response choices from the Claude provider owner', async () => {
        const { CLAUDE_PROVIDER_SETTINGS_PLUGIN } = await import('@/agents/providers/claude/settings/plugin');
        mockProviderId = 'claude';
        mockProviderSettingsPlugin.mockReturnValue(CLAUDE_PROVIDER_SETTINGS_PLUGIN);
        featureEnabledById.set('providers.claude.unifiedTerminal', true);
        Object.assign(settingsState, {
            claudeUnifiedTerminalQuestionResponseLocation: 'terminal_only',
            claudeUnifiedTerminalPermissionResponseLocation: 'app_only',
        });

        const screen = await renderProviderSettingsScreen();
        for (const [key, expectedLocation] of [
            ['claudeUnifiedTerminalQuestionResponseLocation', 'terminal_only'],
            ['claudeUnifiedTerminalPermissionResponseLocation', 'app_only'],
        ]) {
            const menus = screen.findAllByType('DropdownMenu');
            const menu = menus.find((node) => node.findAllByProps({ testID: `settings-provider-field-${key}` }).length > 0);
            expect(menu).toBeDefined();
            if (!menu) throw new Error(`Missing response location menu: ${key}`);
            expect(menu.props.selectedId).toBe(expectedLocation);
            expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual([
                'app_and_terminal', 'app_only', 'terminal_only',
            ]);
            for (const location of ['app_and_terminal', 'app_only', 'terminal_only']) {
                await act(async () => { menu.props.onSelect(location); });
                expect(applySettingsMock).toHaveBeenLastCalledWith({ [key]: location });
            }
        }
    });

    it('renders an authentication section when local CLI auth details are available', async () => {
        cliDetectionState.available = { codex: true };
        cliDetectionState.login = { codex: true };
        cliDetectionState.authStatus = {
            codex: {
                state: 'logged_in',
                accountLabel: 'alice@example.com',
                method: 'oauth_cli',
                source: 'command',
                checkedAt: 123,
            },
        };
        cliDetectionState.timestamp = 123;

        const screen = await renderProviderSettingsScreen();
        expect(screen.findByTestId('settings-provider-auth-status')).toBeTruthy();
        expect(screen.findByTestId('settings-provider-auth-account')).toBeTruthy();
    });

    it('renders a login action when local auth is supported but logged out', async () => {
        cliDetectionState.available = { codex: true };
        cliDetectionState.login = { codex: false };
        cliDetectionState.authStatus = {
            codex: {
                state: 'logged_out',
                reason: 'missing_credentials',
                checkedAt: 123,
            },
        };
        cliDetectionState.timestamp = 123;

        const screen = await renderProviderSettingsScreen();
        expect(screen.findByTestId('settings-provider-auth-login')).toBeTruthy();
    });

    it('uses the shared pane scope host for the provider auth terminal', async () => {
        cliDetectionState.available = { codex: true };
        cliDetectionState.login = { codex: false };
        cliDetectionState.authStatus = {
            codex: {
                state: 'logged_out',
                reason: 'missing_credentials',
                checkedAt: 123,
            },
        };
        cliDetectionState.timestamp = 123;

        const screen = await renderProviderSettingsScreen();
        const hostBefore = screen.findByType('AppPaneScopeHost' as any);
        expect(hostBefore.props.bottomPane).toBeNull();
        expect(hostBefore.props.scopeId).toBe('settings:provider:codex');

        await screen.pressByTestIdAsync('settings-provider-auth-login');
        await flushHookEffects();

        expect(paneApi.openBottom).toHaveBeenCalledWith({ tabId: 'provider-auth-terminal' });

        const hostAfter = screen.findByType('AppPaneScopeHost' as any);
        expect(hostAfter.props.bottomPane).toBeTruthy();
        expect(hostAfter.props.bottomPane.props.providerId).toBe('codex');
    });

    it.each(['toolbar', 'overlay'] as const)('refreshes provider auth detection when the %s closes the terminal', async (surface) => {
        cliDetectionState.available = { codex: true };
        cliDetectionState.login = { codex: false };
        cliDetectionState.authStatus = {
            codex: {
                state: 'logged_out',
                reason: 'missing_credentials',
                checkedAt: 123,
            },
        };
        cliDetectionState.timestamp = 123;

        const screen = await renderProviderSettingsScreen();
        await screen.pressByTestIdAsync('settings-provider-auth-login');
        const host = screen.findByType('AppPaneScopeHost' as any);
        expect(host.props.bottomPane).toBeTruthy();

        await act(async () => {
            if (surface === 'toolbar') host.props.bottomPane.props.onRequestClose();
            else host.props.onCloseBottom();
        });
        await flushHookEffects();

        expect(paneApi.closeBottom).toHaveBeenCalledTimes(1);
        expect(cliDetectionState.refresh).toHaveBeenCalledWith({
            bypassCache: true,
            includeLoginStatusForAgentIds: ['codex'],
        });
    });

    it('closes the auth terminal and refreshes provider auth detection when the auth terminal exits', async () => {
        cliDetectionState.available = { codex: true };
        cliDetectionState.login = { codex: false };
        cliDetectionState.authStatus = {
            codex: {
                state: 'logged_out',
                reason: 'missing_credentials',
                checkedAt: 123,
            },
        };
        cliDetectionState.timestamp = 123;

        const screen = await renderProviderSettingsScreen();
        await screen.pressByTestIdAsync('settings-provider-auth-login');
        const host = screen.findByType('AppPaneScopeHost' as any);
        expect(host.props.bottomPane).toBeTruthy();

        await act(async () => {
            host.props.bottomPane.props.onTerminalExit();
        });
        await flushHookEffects();

        expect(paneApi.closeBottom).toHaveBeenCalledTimes(1);
        expect(cliDetectionState.refresh).toHaveBeenCalledWith({
            bypassCache: true,
            includeLoginStatusForAgentIds: ['codex'],
        });
    });

    it('renders and updates the backend CLI source preference when a managed install exists', async () => {
        const screen = await renderProviderSettingsScreen();
        const sourceMenu = screen
            .findAllByType('DropdownMenu' as any)
            .find((node: any) => node.props?.itemTrigger?.title === 'settingsProviders.cliSourcePreference.title');
        expect(sourceMenu).toBeTruthy();
        expect(sourceMenu!.props.selectedId).toBe('system-first');

        await act(async () => {
            sourceMenu!.props.onSelect('managed-first');
        });
        await flushHookEffects();

        expect(applySettingsMock).toHaveBeenCalledWith({
            backendCliSourcePreferenceById: {
                codex: 'managed-first',
            },
        });
    });

    it('reflects configured runtime-kind capability overrides in the badges', async () => {
        mockProviderId = 'codex';
        (settingsState as any).codexBackendMode = 'mcp';
        const screen = await renderProviderSettingsScreen();
        const badgeGrid = screen.findByType('BadgeGrid' as any);
        const localControlItem = badgeGrid.props.items.find((item: any) => item.id === 'localControl');
        expect(localControlItem).toMatchObject({
            status: 'negative',
            detail: 'settingsProviders.notSupported',
        });

        delete (settingsState as any).codexBackendMode;
    });

    it('redirects the custom ACP provider route back to the providers index', async () => {
        mockProviderId = 'customAcp';
        const screen = await renderProviderSettingsScreen();
        const redirect = screen.findByType('Redirect' as any);
        expect(redirect.props.href).toBe('/settings/providers');
    });

    it('reads and writes the OpenCode server url per active server', async () => {
        mockProviderId = 'opencode';
        settingsState.opencodeServerBaseUrl = 'http://127.0.0.1:4999/';
        settingsState.opencodeServerBaseUrlByServerIdV1 = {
            server1: 'http://127.0.0.1:4096/',
            server2: 'http://127.0.0.1:4097/',
        };
        mockProviderSettingsPlugin.mockReturnValue({
            providerId: 'opencode',
            title: 'OpenCode',
            icon: { ionName: 'code-slash-outline', color: '#5AC8FA' },
            settings: {},
            uiSections: [
                {
                    id: 'opencodeServer',
                    title: 'Server connection',
                    fields: [{
                        key: 'opencodeServerBaseUrl',
                        kind: 'text',
                        title: 'Existing OpenCode server URL',
                        binding: {
                            kind: 'perActiveServer',
                            fallbackSettingKey: 'opencodeServerBaseUrl',
                            byServerIdSettingKey: 'opencodeServerBaseUrlByServerIdV1',
                        },
                    }],
                },
            ],
            buildOutgoingMessageMetaExtras: () => ({}),
        });

        const screen = await renderProviderSettingsScreen();
        let textInputs = screen.findAllByType('TextInput' as any);
        expect(textInputs).toHaveLength(1);
        expect(textInputs[0]?.props.value).toBe('http://127.0.0.1:4096/');

        await act(async () => {
            textInputs[0]?.props.onChangeText('http://127.0.0.1:5000/');
        });
        await flushHookEffects();

        expect(applySettingsMock).toHaveBeenCalledWith({
            opencodeServerBaseUrlByServerIdV1: {
                server1: 'http://127.0.0.1:5000/',
                server2: 'http://127.0.0.1:4097/',
            },
        });

        await act(async () => {
            activeServerSnapshot = {
                serverId: 'server2',
                serverUrl: 'http://localhost:4000',
                generation: 2,
            };
            activeServerSubscriber?.(activeServerSnapshot);
        });
        await flushHookEffects();

        textInputs = screen.findAllByType('TextInput' as any);
        expect(textInputs[0]?.props.value).toBe('http://127.0.0.1:4097/');
    });

    it('renders translated number placeholders for provider settings fields', async () => {
        mockProviderId = 'opencode';
        mockProviderSettingsPlugin.mockReturnValue({
            providerId: 'opencode',
            title: { key: 'settingsProviders.plugins.opencode.title' },
            icon: { ionName: 'code-slash-outline', color: '#5AC8FA' },
            settings: {},
            uiSections: [
                {
                    id: 'limits',
                    title: { key: 'settingsProviders.cliConnection' },
                    fields: [{
                        key: 'thinkingBudget',
                        kind: 'number',
                        title: { key: 'settingsProviders.targetMachineTitle' },
                        numberSpec: {
                            placeholder: { key: 'common.default' },
                        },
                    }],
                },
            ],
            buildOutgoingMessageMetaExtras: () => ({}),
        });

        const screen = await renderProviderSettingsScreen();
        const textInputs = screen.findAllByType('TextInput' as any);
        expect(textInputs).toHaveLength(1);
        expect(textInputs[0]?.props.placeholder).toBe('common.default');
    });

    it('renders the not found screen without requiring pane context', async () => {
        mockProviderId = 'unknown';
        shouldThrowOnAppPaneScope = true;
        const screen = await renderProviderSettingsScreen();
        const groups = screen.findAllByType('ItemGroup' as any);
        expect(groups.length).toBeGreaterThan(0);
    });
});
const settingsState = {
    backendEnabledByTargetKey: {},
    sessionDefaultPermissionModeByTargetKey: {},
    backendCliSourcePreferenceById: {},
    contextSelectionsV1: undefined as any,
    acpCatalogSettingsV1: { v: 2, backends: [] },
    opencodeServerBaseUrl: '',
    opencodeServerBaseUrlByServerIdV1: {} as Record<string, string>,
};
