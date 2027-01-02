import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { createMachineFixture, createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { CONNECTED_SERVICES_BINDINGS_KEY } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { projectMachineAgent } from '@/agents/machineAgents/machineAgentModel';
import { projectMachineAgentConnectedServices } from '@/agents/machineAgents/machineAgentConnectedServices';
import { isMachineAgentReady } from '@/agents/machineAgents/resolveMachineAgentState';
import { resolveAgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { resolveAgentSessionStartBlock } from '@/components/machines/agents/machineAgentPresentation';
import { getConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { storage } from '@/sync/domains/state/storage';
import { saveAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
import { AccountProfileSchema} from '@happier-dev/protocol/account/profile';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { en } from '@/text/translations/en';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { DaemonMergedProjectionInputsState } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import type { NewSessionConnectedServicesSelectionContentProps } from '../components/NewSessionConnectedServicesSelectionContent';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { createConnectedServiceGroupOptionId, createConnectedServiceOptionId, createReauthServiceOptionId, createTeamResourceServiceOptionId } from '../components/buildNewSessionConnectedServicesSelectionListModel';
import { act } from 'react-test-renderer';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createConnectedAccountDescriptorProjectionLoadingState,
    type ConnectedAccountDescriptorProjectionState,
} from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import {
    installConnectedAccountDescriptorProjection,
} from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { applyConnectedAccountCatalogSnapshot } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { TeamCredentialResourceCatalogEntryV1Schema, type ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams';
import { writeAgentConnectedAccountPurposeDefault } from '@happier-dev/protocol/account/settings/connected-services';
import { SessionInstrumentStrip } from '@/components/sessions/agentInput/instrumentStrip';
import { buildNewSessionLaunchStatus } from '../hooks/screenModel/newSessionLaunchStatusBadges';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();

(
    globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT?: boolean;
    }
).IS_REACT_ACT_ENVIRONMENT = true;

// Canonical qualified Connected Account service keys used across this suite.
const CLAUDE_SERVICE_KEY = 'happier.agent.claude/anthropic';
const CODEX_SERVICE_KEY = 'happier.agent.codex/openai-codex';
// Novel external plugin service: no bundled enum member and no generated
// legacy mapping.
const NOVEL_SERVICE_KEY = 'acme.review/reviewer-service';

const modalShowMock = vi.hoisted(() => vi.fn((..._args: unknown[]) => 'modal-1'));
const modalConfirmMock = vi.hoisted(() => vi.fn(async () => false));
const newSessionConnectedAccountProjection = {
    scopeKey: 'new-session-test',
    status: 'ready',
    descriptors: [{
        id: 'openai-codex',
        serviceId: 'openai-codex',
        pluginId: 'happier.agent.codex',
        provenance: 'first_party',
        sourceKind: 'bundled',
        title: 'Codex',
        authentication: {
            defaultModeId: 'oauth',
            modes: [{
                id: 'oauth',
                kind: 'oauthAuthorizationCode',
                callbackUrl: 'http://127.0.0.1:4000/auth/callback',
                scopes: ['openid', 'profile', 'email', 'offline_access'],
                pkce: 'required',
                outcomeReconciliation: 'none',
            }],
        },
        capabilities: [],
        availability: { state: 'available', reason: 'resolved' },
        diagnostics: [],
    }, {
        id: 'anthropic',
        serviceId: 'anthropic',
        pluginId: 'happier.agent.claude',
        provenance: 'first_party',
        sourceKind: 'bundled',
        title: 'Anthropic API key',
        authentication: {
            defaultModeId: 'api-key',
            modes: [{
                id: 'api-key',
                kind: 'manual',
                outcomeReconciliation: 'none',
                fields: [{
                    id: 'token',
                    title: 'Anthropic API key',
                    schema: { type: 'string', minLength: 1 },
                    secret: true,
                }],
            }],
        },
        capabilities: [],
        availability: { state: 'available', reason: 'resolved' },
        diagnostics: [],
    }, {
        id: 'reviewer-service',
        serviceId: 'reviewer-service',
        pluginId: 'acme.review',
        provenance: 'first_party',
        sourceKind: 'bundled',
        title: 'Acme Reviewer Auth',
        authentication: {
            defaultModeId: 'api-key',
            modes: [{
                id: 'api-key',
                kind: 'manual',
                outcomeReconciliation: 'none',
                fields: [{
                    id: 'token',
                    title: 'Acme token',
                    schema: { type: 'string', minLength: 1 },
                    secret: true,
                }],
            }],
        },
        capabilities: [],
        availability: { state: 'available', reason: 'resolved' },
        diagnostics: [],
    }],
    conflicts: [],
    errorReason: null,
} satisfies ConnectedAccountDescriptorProjectionState;

type TestAccountProfile = {
    connectedAccountsV4: Array<Record<string, unknown>>;
    connectedAccountGroupsV4: Array<Record<string, unknown>>;
    connectedServiceCredentialRevisionsV1?: Array<Record<string, unknown>>;
};

function v4Account(params: Readonly<{
    pluginId: string;
    localId: string;
    accountId: string;
    email?: string;
    displayName?: string;
    kind?: 'oauth' | 'token';
    status?: string;
}>): Record<string, unknown> {
    return {
        revisionSemantics: 'legacy_unfenced',
        credentialRevision: null,
        ref: {
            service: { pluginId: params.pluginId, localId: params.localId },
            accountId: params.accountId,
        },
        status: params.status ?? 'connected',
        authenticationModeId: null,
        configurationReady: true,
        configurationRevision: null,
        kind: params.kind ?? null,
        expiresAt: null,
        lastUsedAt: null,
        providerIdentity: params.email ? { email: params.email } : {},
        ...(params.displayName ? { displayName: params.displayName } : {}),
    };
}

const profileState = {
    set current(profile: TestAccountProfile) {
        const parsed = AccountProfileSchema.parse({ ...profileDefaults, id: storage.getState().profile?.id ?? profileDefaults.id, ...profile });
        legacyProfile = parsed;
        storage.setState({ profile: parsed });
    },
};
const initialStorageState = storage.getState();
let activeHomeId = '';
let targetHomeId = '';
let activeGroupsEnabled = true;
let legacyConnection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let legacyBridge: Awaited<ReturnType<typeof loadSyncSingletonForTests>> | null = null;
let legacyHttp: ReturnType<typeof createHomeHubArtifactHttpBoundary> | null = null;
let legacyPurposeBindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [] };
let legacyProfile: ReturnType<typeof AccountProfileSchema.parse> | null = null;

function publishLegacyTestPurposeBindings(value: QualifiedConnectedAccountPurposeBindingsV1): void {
    legacyPurposeBindings = value;
    applyConnectedAccountCatalogSnapshot({ serverId: activeHomeId, accountId: 'legacy-controls' }, 'purposes',
        { status: 'ready', revision: 1, record: { key: 'purposes', value } }, true);
}

async function arrangeAccountGroupFeatures(preload = true) {
    const { resetServerFeaturesClientForTests, getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    resetServerFeaturesClientForTests();
    const request: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === '/v1/account/profile' && url.hostname === 'active-connected-services.test') {
            return Response.json(AccountProfileSchema.parse({ ...legacyProfile, id: 'legacy-controls' }));
        }
        if (url.pathname === '/v1/account/entity-rows/connected-accounts/purposes') return Response.json({
            status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: legacyPurposeBindings } },
        });
        if (url.pathname !== '/v1/features') return legacyHttp?.request(input, init) ?? new Response('{}', { status: 404 });
        const response = buildServerFeaturesResponse();
        response.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
        response.features.connectedServices.accountGroups.enabled = url.hostname === 'target-connected-services.test' || activeGroupsEnabled;
        return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    setRuntimeFetch(request);
    vi.stubGlobal('fetch', request);
    if (preload) {
        await Promise.all([activeHomeId, targetHomeId].map((serverId) => getServerFeaturesSnapshot({ serverId, force: true })));
    }
    return request;
}

function seedClaudeProfile(): void {
    profileState.current = {
        connectedAccountsV4: [
            v4Account({
                pluginId: 'happier.agent.claude',
                localId: 'anthropic',
                accountId: 'work',
                email: 'work@example.com',
                kind: 'token',
                displayName: 'Work',
            }),
        ],
        connectedAccountGroupsV4: [],
        connectedServiceCredentialRevisionsV1: [],
    };
}

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Native Markdown reveal is outside the prompt authentication journey'); },
}));
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 380, placement: 'bottom' });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { show: modalShowMock, confirm: modalConfirmMock } }).module;
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Pressable: 'Pressable',
        Platform: {
            OS: 'web',
            select: (spec: Record<string, unknown>) => spec.web ?? spec.default,
        },
    });
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { en } = await import('@/text/translations/en');
    return createTextModuleMock({
        translate: (key: string, params) => key === 'errors.errorWithCode'
            ? en.errors.errorWithCode({ message: String(params?.message), code: String(params?.code) })
            : key === 'machineAgents.useConnectedAccount' && typeof params?.account === 'string'
            ? en.machineAgents.useConnectedAccount({ account: params.account })
            : key === 'connectedServices.authChip.runsThrough' && typeof params?.source === 'string'
            ? en.connectedServices.authChip.runsThrough({ source: params.source })
            : key === 'connectedServices.authChip.runsThroughOwnSignIn'
                ? en.connectedServices.authChip.runsThroughOwnSignIn
                : key === 'agentInput.agent.claude'
                    ? en.agentInput.agent.claude
                    : key === 'connectedServices.authChip.popoverTitle'
                        ? en.connectedServices.authChip.popoverTitle
                        : key === 'connectedServices.authChip.popoverDescription' && typeof params?.agent === 'string'
                            ? en.connectedServices.authChip.popoverDescription({ agent: params.agent }) : key,
    });
});

// Load real owners during collection, after native boundary factories are set.
const { publishDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters');
const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
const { resolveNewSessionConnectedServicesAgent, useNewSessionConnectedServicesAgentOptions } = await import('../hooks/screenModel/useNewSessionConnectedServicesAgentOptions');
const { useAgentInputSelectionOverlayController } = await import('@/components/sessions/agentInput/selection/useAgentInputSelectionOverlayController');

function requireCollapsedContentPopover(chip: AgentInputExtraActionChip | null) {
    const popover = chip?.collapsedContentPopover;
    if (!popover) {
        throw new Error('Expected connected services collapsed content popover');
    }
    return popover;
}

function renderedAccountOptionIds(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const step: SelectionListStep = screen.findByType(SelectionList).props.rootStep;
    return step.sections.flatMap(section => 'options' in section ? section.options.map(option => option.id) : []);
}

type ConnectedAccountsParam = ReadonlyArray<Readonly<{
    purpose: string;
    service: { pluginId: string; localId: string };
}>>;

const CLAUDE_CONNECTED_ACCOUNTS: ConnectedAccountsParam = [
    { purpose: 'primary', service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } },
];
const NOVEL_CONNECTED_ACCOUNTS: ConnectedAccountsParam = [
    { purpose: 'primary', service: { pluginId: 'acme.review', localId: 'reviewer-service' } },
];

afterEach(async () => {
    await standardCleanup();
    await legacyConnection?.dispose();
    legacyConnection = null;
    legacyBridge?.dispose();
    legacyBridge = null;
    legacyHttp = null;
    resetRuntimeFetch();
    vi.unstubAllGlobals();
    storage.setState(initialStorageState, true);
    installConnectedAccountDescriptorProjection(
        createConnectedAccountDescriptorProjectionLoadingState('new-session-test-cleanup'),
    );
});

describe('new Session Connected Accounts from the machine catalog', () => {
    // Pi and OpenCode reach Muse through a managed Provider, not through its account.
    it.each(['muse', 'ohMyPi'] as const)('offers own Muse for %s and authors the direct launch binding', async (agentId) => {
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
        const serviceKey = buildQualifiedPluginContributionKey(service);
        const catalog = { enabledAgentIds: [agentId] };
        const entry = getResolvedBackendCatalogEntries(catalog).find(candidate => candidate.builtInAgentId === agentId);
        if (!entry) throw new Error('Expected bundled target');
        const accountAgent = resolveNewSessionConnectedServicesAgent({
            projection: { phase: 'ready', inputs: null }, selectedBackendTargetKey: entry.backendTargetKey, catalog,
        });
        expect(accountAgent?.connectedAccounts).toContainEqual(expect.objectContaining({ service }));
        profileState.current = { connectedAccountsV4: [v4Account({ ...service, accountId: 'own-muse', kind: 'oauth' })],
            connectedAccountGroupsV4: [] };
        const hook = await renderHook(() => {
            const [options, setOptions] = React.useState<Record<string, Record<string, unknown>>>({});
            return useNewSessionConnectedServicesAgentOptions({
                staticAgentId: entry.catalogAgentId, runtimeCarrierAgentId: entry.agentId,
                selectedMachineId: 'machine-muse', targetServerId: null, selectedBackendTargetKey: entry.backendTargetKey,
                connectedAccounts: accountAgent?.connectedAccounts, agentIdentity: accountAgent?.identity,
                setBackendNewSessionOptionStateByTargetKey: setOptions,
                agentOptionState: options[entry.backendTargetKey] ?? null,
                settings: { connectedServicesDefaultProfileByServiceId: {} }, router: { push: vi.fn() },
            });
        });
        const popover = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip);
        if (typeof popover.renderContent !== 'function') throw new Error('Expected picker');
        const content = popover.renderContent({ maxHeight: 560, requestClose: vi.fn() }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
        const picker = await renderScreen(<AuthProvider initialCredentials={null}>{content}</AuthProvider>);
        const step: SelectionListStep = picker.findByType(SelectionList).props.rootStep;
        const option = step.sections.flatMap(section => 'options' in section ? section.options : [])
            .find(row => row.id === createConnectedServiceOptionId(serviceKey, 'own-muse'));
        expect(option).toBeDefined();
        expect(option?.disabled).not.toBe(true);
        await act(async () => { option?.onSelect?.(); });
        expect(hook.getCurrent().agentNewSessionOptions).toMatchObject({ connectedServices: {
            v: 2, bindingsByServiceId: { [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'own-muse' } },
        } });
    });

    it('keeps both Claude subscription choices and the open overlay through offline recovery and background projection refresh', async () => {
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const wrapPicker = (content: React.ReactElement) => <AuthProvider initialCredentials={null}>{content}</AuthProvider>;
        const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
        const serviceKey = 'happier.agent.claude/claude-subscription';
        // This is the daemon's public declaration, not the bundled scalar catalog.
        const projection = PluginProjectionV2Schema.parse({
            v: 2,
            generation: 7,
            agentsById: {
                claude: {
                    id: 'claude',
                    identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
                    isBuiltIn: true,
                    connectedAccounts: [{
                        purpose: 'model_upstream', service, required: false,
                        materializationKinds: ['environment', 'files', 'httpHeaders'],
                        credentialKinds: ['oauth', 'token'],
                    }],
                    providerOwnedEnvironmentKeys: [],
                },
            },
        });
        const inputs = publishDaemonMergedProjectionInputs({ projection });
        const catalog = {
            enabledAgentIds: ['claude'],
        };
        const entries = getResolvedBackendCatalogEntries({ ...catalog, ...inputs });
        const entry = entries.find((candidate) => candidate.builtInAgentId === 'claude');
        expect(entry).toBeDefined();
        if (!entry) throw new Error('Expected projected Claude target');
        profileState.current = {
            connectedAccountsV4: ['personal', 'work'].map((accountId) => v4Account({
                ...service, accountId, displayName: accountId,
            })),
            connectedAccountGroupsV4: [],
        };
        const hook = await renderHook((phase: DaemonMergedProjectionInputsState['phase']) => {
            const [optionStateByTarget, setOptionStateByTarget] = React.useState<Record<string, Record<string, unknown>>>({});
            const accountAgent = resolveNewSessionConnectedServicesAgent({
                projection: { phase, inputs }, selectedBackendTargetKey: entry.backendTargetKey, catalog,
            });
            const connected = useNewSessionConnectedServicesAgentOptions({
                staticAgentId: entry.catalogAgentId,
                runtimeCarrierAgentId: entry.agentId,
                selectedMachineId: 'machine-claude',
                targetServerId: null,
                selectedBackendTargetKey: entry.backendTargetKey,
                connectedAccounts: accountAgent?.connectedAccounts,
                agentIdentity: accountAgent?.identity,
                setBackendNewSessionOptionStateByTargetKey: setOptionStateByTarget,
                agentOptionState: optionStateByTarget[entry.backendTargetKey] ?? null,
                settings: { connectedServicesDefaultProfileByServiceId: {} },
                router: { push: vi.fn() },
            });
            const overlay = useAgentInputSelectionOverlayController({
                extraActionChips: connected.connectedServicesAuthChip ? [connected.connectedServicesAuthChip] : [],
                shouldRenderSessionModeChip: false, canChangePermission: false, hasMachinePopover: false,
                hasPathPopover: false, hasResumePopover: false, hasProfilePopover: false,
                hasEnvVarsPopover: false, hasAgentPickerOptions: false,
            });
            return { ...connected, overlay };
        }, { initialProps: 'ready' });
        const popover = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip);
        if (typeof popover.renderContent !== 'function') throw new Error('Expected account picker content renderer');
        const content = popover.renderContent({ maxHeight: 560, requestClose: vi.fn() }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
        expect(content.props.supportedServiceIds).toEqual([serviceKey]);
        const picker = await renderScreen(wrapPicker(content));
        expect(renderedAccountOptionIds(picker)).toEqual(expect.arrayContaining([
            createConnectedServiceOptionId(serviceKey, 'personal'), createConnectedServiceOptionId(serviceKey, 'work'),
        ]));
        await act(async () => {
            hook.getCurrent().overlay.openSelectionOverlay('collapsedExtra', 'chip', 'new-session-connected-services-auth');
        });
        // The projection owner retains the same scope's metadata while offline,
        // after a transport failure and during the reconnect/refresh read.
        for (const phase of ['idle', 'error', 'loading', 'ready'] as const) {
            await hook.rerender(phase);
            const current = hook.getCurrent();
            expect(current.connectedServicesAuthChip, phase).not.toBeNull();
            expect(current.overlay.activeSelectionOverlay, phase).toMatchObject({
                id: 'collapsedExtra', chipKey: 'new-session-connected-services-auth',
            });
            const currentPopover = requireCollapsedContentPopover(current.overlay.activeExtraCollapsedPopoverChip);
            if (typeof currentPopover.renderContent !== 'function') throw new Error('Expected picker renderer');
            const currentContent = currentPopover.renderContent({ maxHeight: 560, requestClose: vi.fn() }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
            await act(async () => { picker.update(wrapPicker(currentContent)); });
            expect(renderedAccountOptionIds(picker), phase).toEqual(expect.arrayContaining([
                createConnectedServiceOptionId(serviceKey, 'personal'), createConnectedServiceOptionId(serviceKey, 'work'),
            ]));
        }
        await act(async () => {
            await content.props.setBindingForService(serviceKey, { source: 'connected', selection: 'profile', profileId: 'work' });
        });
        expect(hook.getCurrent().agentNewSessionOptions).toMatchObject({
            connectedServices: { v: 2, bindingsByServiceId: {
                [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'work' },
            } },
        });
        // Bundled Agent declarations remain available without a Machine
        // projection; credential admission still belongs to the scoped owner.
        const withdrawnAgent = resolveNewSessionConnectedServicesAgent({
            projection: { phase: 'loading', inputs: null },
            selectedBackendTargetKey: entry.backendTargetKey,
            catalog,
        });
        expect(withdrawnAgent?.identity).toEqual(entry.agentCatalogEntry.identity);
        expect(withdrawnAgent?.connectedAccounts).toContainEqual(expect.objectContaining({ service }));
    });
});

async function arrangeLegacyConnectedServicesHomes() {
        storage.setState(initialStorageState, true);
        activeGroupsEnabled = true;
        legacyHttp = createHomeHubArtifactHttpBoundary('legacy-controls');
        legacyBridge = await loadSyncSingletonForTests();
        // The Profile producer must serve the same accounts as the retained UI
        // fixture; a late real hydration must not replace them with an empty row.
        seedClaudeProfile();
        const boundaryRequest = await arrangeAccountGroupFeatures(false);
        legacyConnection = await restoreServerAccountForTest({ serverUrl: 'https://active-connected-services.test',
            accountId: 'legacy-controls', request: boundaryRequest });
        const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
        const target = await upsertServerProfileOnly({ serverUrl: 'https://target-connected-services.test', name: 'Target' });
        activeHomeId = legacyConnection.home.id;
        targetHomeId = target.id;
        storage.setState({ profileScope: { serverId: activeHomeId, accountId: 'legacy-controls' },
            profile: AccountProfileSchema.parse({ id: 'legacy-controls' }) });
        publishLegacyTestPurposeBindings({ v: 1, bindings: [] });
        await arrangeAccountGroupFeatures();
        installConnectedAccountDescriptorProjection(newSessionConnectedAccountProjection);
        modalShowMock.mockReset().mockReturnValue('modal-1');
        modalConfirmMock.mockReset();
        modalConfirmMock.mockResolvedValue(false);
        seedClaudeProfile();
        const { sync } = await import('@/sync/syncEngine');
        await sync!.refreshProfile();
}

describe('New Session purpose catalog authority', () => {
    beforeEach(() => {
        storage.setState(initialStorageState, true);
        installConnectedAccountDescriptorProjection(newSessionConnectedAccountProjection);
    });

    it('keeps unresolved Home credentials pending, then presents a settled refusal', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { ServerCredentialAccountScopeBindingProvider } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
        const home = await upsertServerProfileOnly({ serverUrl: 'https://pending-sign-in.test', name: 'Pending' });
        type Resolution = { kind: 'resolving' } | { kind: 'signed_out' };
        let resolution: Resolution = { kind: 'resolving' };
        const wrapper = ({ children }: React.PropsWithChildren) => (
            <ServerCredentialAccountScopeBindingProvider serverId={home.id} state={{ binding: null, resolution }}>
                {children}
            </ServerCredentialAccountScopeBindingProvider>
        );
        const hook = await renderHook(() => useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'claude',
            defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, agentOptionState: null,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: home.id,
            router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
        }), { wrapper });
        try {
            expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('loading');
            expect(hook.getCurrent().connectedAccountDefaultsBlockLine).toBeNull();
            expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label).toBe('common.loading');
            expect(() => hook.getCurrent().requireConnectedAccountDefaultsReady()).toThrow();
            resolution = { kind: 'signed_out' };
            await hook.rerender();
            expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('unavailable');
            expect(hook.getCurrent().connectedAccountDefaultsBlockLine).not.toBeNull();
            expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label).toBe('common.unavailable');
        } finally { await hook.unmount(); }
    });

    it.each([
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, defaultKind: 'absent' },
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, defaultKind: 'own-sign-in' },
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, defaultKind: 'removed' },
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, poolRecovery: true },
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, duplicateNames: true },
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, noDefaultPool: true },
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, unavailableSharedPool: true },
        { native: 'signedOut' as const, connected: true, selected: 'native', ready: false, shared: true },
        { native: 'signedOut' as const, connected: false, selected: 'native', ready: false, shared: true },
        { native: 'signedIn' as const, connected: true, selected: 'native', ready: true },
        { native: 'signedOut' as const, connected: true, selected: 'connected', ready: true },
        { native: 'signedOut' as const, connected: false, selected: 'native', ready: false },
        { native: 'signedOut' as const, connected: true, selected: 'connected', ready: true, status: 'refresh_failed_retryable' as const },
        { native: 'signedOut' as const, connected: true, selected: 'connected', ready: false, status: 'needs_reauth' as const },
        { native: 'signedOut' as const, connected: true, selected: 'inherited', ready: true, withdrawPurposeCatalog: true },
        { native: 'signedIn' as const, connected: true, selected: 'inherited', ready: true },
        { native: 'signedIn' as const, connected: true, selected: 'inherited', ready: false, status: 'needs_reauth' as const },
    ])('launch readiness follows the selected credential and offers account recovery: %j', async (scenario) => {
        const bridge = await loadSyncSingletonForTests();
        const accountId = 'selected-launch-credential';
        const status = 'status' in scenario ? scenario.status : 'connected';
        const poolRecovery = 'poolRecovery' in scenario;
        const duplicateNames = 'duplicateNames' in scenario;
        const availablePool = poolRecovery || 'noDefaultPool' in scenario;
        const unavailableSharedPool = 'unavailableSharedPool' in scenario;
        const shared = 'shared' in scenario;
        const push = vi.fn();
        const features = buildServerFeaturesResponse();
        features.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
        features.features.connectedServices.accountGroups.enabled = true;
        const consumer = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = CLAUDE_CONNECTED_ACCOUNTS[0]!.service;
        const target = { kind: 'account' as const, account: { service, accountId: 'work' } };
        const selection = { source: 'team_resource', resourceId: 'lent', deliveryMode: 'direct',
            disclosedMember: { service, accountId: 'lent-work' } } as const;
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'lent', teamId: 'team-1', displayName: null, sourceOwnerDisplayName: null, resourceRevision: 1,
            readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current',
            sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [selection],
            sourcePresentation: { kind: 'connected_service', service },
        });
        const defaultKind = 'defaultKind' in scenario ? scenario.defaultKind : undefined;
        const savedDefault: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: poolRecovery ? [{
            purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'primary' },
            target: { kind: 'group', service: CLAUDE_CONNECTED_ACCOUNTS[0]!.service, groupId: 'primary' },
        }] : scenario.selected === 'inherited' || duplicateNames ? [{
            purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'primary' },
            target: { kind: 'account', account: { service: CLAUDE_CONNECTED_ACCOUNTS[0]!.service, accountId: 'work' } },
        }] : defaultKind === 'own-sign-in' || defaultKind === 'removed' ? [{
            purpose: { consumer, purpose: 'primary' },
            target: defaultKind === 'removed' ? { ...target, account: { ...target.account, accountId: 'removed' } } : target,
        }] : [] };
        const value = defaultKind === 'own-sign-in' ? writeAgentConnectedAccountPurposeDefault({
            purposeBindings: savedDefault, consumer, purpose: 'primary', target: null,
        }).connectedAccountPurposeBindingsV1 : savedDefault;
        const profile = AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: scenario.connected
            ? [{ ...v4Account({ ...CLAUDE_CONNECTED_ACCOUNTS[0]!.service, accountId: 'work', displayName: 'Work', kind: 'token', email: 'work@example.com' }),
                revisionSemantics: 'revisioned', credentialRevision: `csr_${'a'.repeat(22)}`, authenticationModeId: 'api-key', status },
                ...(availablePool || duplicateNames ? [{ ...v4Account({ ...CLAUDE_CONNECTED_ACCOUNTS[0]!.service,
                    accountId: 'backup', displayName: duplicateNames ? 'Work' : 'Backup', email: 'backup@example.com', kind: 'token' }),
                    revisionSemantics: 'revisioned', credentialRevision: `csr_${'b'.repeat(22)}`, authenticationModeId: 'api-key' }] : [])] : [],
            connectedAccountGroupsV4: availablePool || unavailableSharedPool ? [{ v: 1,
                ref: { service, groupId: 'primary' },
                incarnation: 'primary:1', displayName: 'Primary pool', policy: {},
                activeConnectedAccountId: unavailableSharedPool ? null : 'backup',
                ...(unavailableSharedPool ? { activeTeamCredentialMemberKey: 'member-one' } : {}),
                generation: 1, runtimeStateRevision: 1, state: { status: 'ready' }, createdAt: 0, updatedAt: 0,
                members: unavailableSharedPool ? [{ v: 1, memberKey: 'member-one', teamCredential: { teamId: 'team-1', resourceId: 'removed' },
                    priority: 0, enabled: true, state: {}, createdAt: 0, updatedAt: 0 }]
                    : ['work', 'backup'].map(connectedAccountId => ({ v: 1, connectedAccountId, priority: 0,
                        enabled: true, state: {}, createdAt: 0, updatedAt: 0 })),
            }] : [],
        });
        const http = createHomeHubArtifactHttpBoundary(accountId, profile);
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://selected-launch-credential.test', accountId,
            request: (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/features') return Promise.resolve(Response.json(features));
                if (path === '/v1/account/entity-rows/connected-accounts/purposes') return Promise.resolve(Response.json({
                    status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value } },
                }));
                return http.request(input, init);
            } });
        const scope = { serverId: connection.home.id, accountId };
        storage.setState({ profileScope: scope, profile });
        installConnectedAccountDescriptorProjection(newSessionConnectedAccountProjection);
        applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 1, record: { key: 'purposes', value } }, true);
        const connectedServices = projectMachineAgentConnectedServices({ agents: [{ agentId: 'claude', connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS }],
            profile, accountTransport: 'advertised-v4', entries: getConnectedServiceRegistrySnapshot().entries, now: Date.now() }).claude;
        const machineAgent = projectMachineAgent({ agentId: 'claude', title: 'Claude', checking: false, stale: false, job: null, connectedServices,
            facts: { agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: '1', update: { supported: false, command: null },
                signIn: { status: scenario.native, loginSupport: 'login_terminal' }, platform: { supported: true },
                install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] } });
        const hook = await renderHook(() => {
            const [options, setOptions] = React.useState<Record<string, Record<string, unknown>>>(scenario.selected === 'connected' ? {
                'agent:happier.agent.claude/claude': { connectedServicesBindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
                } },
            } : poolRecovery || duplicateNames ? {
                'agent:happier.agent.claude/claude': { connectedServicesBindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: { source: 'native' },
                } },
            } : {});
            const requestAccountPickerRef = React.useRef<(chipKey: string) => void>(() => {});
            const requestAccountPicker = React.useCallback((chipKey: string) => requestAccountPickerRef.current(chipKey), []);
            const connected = useNewSessionConnectedServicesAgentOptions({ staticAgentId: 'claude', runtimeCarrierAgentId: 'claude', selectedMachineId: 'devbox',
                targetServerId: connection.home.id, selectedBackendTargetKey: 'agent:happier.agent.claude/claude',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, agentIdentity: { pluginId: 'happier.agent.claude', localId: 'claude' }, machineAgent,
                settings: { connectedServicesDefaultProfileByServiceId: {} }, agentOptionState: options['agent:happier.agent.claude/claude'] ?? null,
                setBackendNewSessionOptionStateByTargetKey: setOptions, router: { push }, requestAccountPicker,
                teamCredentialResources: shared ? [resource] : undefined, teamCredentialDisplayNames: { lent: 'Lent Work' },
            });
            const overlay = useAgentInputSelectionOverlayController({
                extraActionChips: connected.connectedServicesAuthChip ? [connected.connectedServicesAuthChip] : [],
                shouldRenderSessionModeChip: false, canChangePermission: false, hasMachinePopover: false,
                hasPathPopover: false, hasResumePopover: false, hasProfilePopover: false,
                hasEnvVarsPopover: false, hasAgentPickerOptions: false,
            });
            requestAccountPickerRef.current = chipKey => overlay.openSelectionOverlay('collapsedExtra', 'chip', chipKey);
            return { ...connected, overlay };
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));
            if (availablePool || unavailableSharedPool) await waitForHomeGovernance(() =>
                expect(hook.getCurrent().connectedServicesRecoveryAction?.testID).toBe('new-session-agent-blocker.connected'));
            expect(isMachineAgentReady(hook.getCurrent().selectedCredentialMachineAgent)).toBe(scenario.ready);
            // Aggregate Machine/Agent rows retain their "any usable credential" contract.
            expect(isMachineAgentReady(machineAgent)).toBe((scenario.connected && status !== 'needs_reauth') || scenario.native === 'signedIn');
            const line = resolveAgentSessionStartBlockLine({ agent: hook.getCurrent().selectedCredentialMachineAgent,
                machineName: 'Devbox', onSetUp: () => {}, connectedServicesRecoveryAction: hook.getCurrent().connectedServicesRecoveryAction });
            expect(line !== null).toBe(!scenario.ready);
            if (defaultKind || duplicateNames || availablePool || unavailableSharedPool || shared) {
                const renderStrip = () => {
                    const current = hook.getCurrent();
                    const status = buildNewSessionLaunchStatus({
                        isCreating: false, startingText: 'Starting',
                        agentStartBlock: resolveAgentSessionStartBlockLine({
                            agent: current.selectedCredentialMachineAgent, machineName: 'Devbox', onSetUp: () => {},
                            connectedServicesRecoveryAction: current.connectedServicesRecoveryAction,
                        }),
                    }).line;
                    return <SessionInstrumentStrip connectionStatus={status && { ...status, color: '#222', dotColor: '#222' }} />;
                };
                const screen = await renderScreen(renderStrip());
                try {
                    const statusLine = screen.findByTestId('agent-input-connection-line');
                    expect(statusLine).not.toBeNull();
                    expect(screen.findByTestId('new-session-agent-blocker.action')).not.toBeNull();
                    expect(screen.findByTestId('new-session-agent-blocker.connected')).not.toBeNull();
                    const stripHost = () => screen.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')[0];
                    const initialStrip = stripHost();
                    expect(initialStrip).toBeDefined();
                    await act(async () => initialStrip!.props.onLayout({ nativeEvent: { layout: { width: 320, height: 28 } } }));
                    expect(screen.findByTestId('agent-input-connection-line')).toBe(statusLine);
                    expect(screen.findByTestId('agent-input-connection-status-text')?.props.numberOfLines).toBe(1);
                    const choose = duplicateNames || availablePool || (shared && scenario.connected);
                    expect(screen.getTextContent()).toContain(choose ? 'projects.sources.chooseAccount' : 'Work');
                    expect(hook.getCurrent().authoredConnectedServices?.bindingsByServiceId[CLAUDE_SERVICE_KEY]?.source ?? 'native').toBe('native');
                    await screen.pressByTestIdAsync('new-session-agent-blocker.connected');
                    if (choose) {
                        expect(isMachineAgentReady(hook.getCurrent().selectedCredentialMachineAgent)).toBe(false);
                        const popover = requireCollapsedContentPopover(hook.getCurrent().overlay.activeExtraCollapsedPopoverChip);
                        const { AuthProvider } = await import('@/auth/context/AuthContext');
                        if (typeof popover.renderContent !== 'function') throw new Error('Expected the Runs through picker');
                        const picker = await renderScreen(<AuthProvider initialCredentials={null}>
                            {popover.renderContent({ maxHeight: 420, requestClose: vi.fn() })}
                        </AuthProvider>);
                        try {
                            const choiceId = shared ? createTeamResourceServiceOptionId(selection)
                                : availablePool ? createConnectedServiceGroupOptionId(CLAUDE_SERVICE_KEY, 'primary')
                                    : createConnectedServiceOptionId(CLAUDE_SERVICE_KEY, 'backup');
                            const step: SelectionListStep = picker.findByType(SelectionList).props.rootStep;
                            expect(renderedAccountOptionIds(picker)).toContain(choiceId);
                            await picker.pressByTestIdAsync(`new-session.connected-services.selection-list:${step.id}:option:${choiceId}`);
                        } finally { await picker.unmount(); }
                    }
                    expect(isMachineAgentReady(hook.getCurrent().selectedCredentialMachineAgent)).toBe(true);
                    await screen.update(renderStrip());
                    expect(screen.findByTestId('agent-input-connection-line')).toBeNull();
                    expect(stripHost()).toBe(initialStrip);
                    expect(hook.getCurrent().agentNewSessionOptions).toMatchObject({ connectedServices: { bindingsByServiceId: {
                        [CLAUDE_SERVICE_KEY]: shared ? selection
                            : availablePool ? { source: 'connected', selection: 'group', groupId: 'primary' }
                                : { source: 'connected', selection: 'profile', profileId: duplicateNames ? 'backup' : 'work' },
                    } } });
                    const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
                    expect(getConnectedAccountCatalogValue(scope, 'purposes').value).toEqual(value);
                } finally { await screen.unmount(); }
                return;
            }
            expect(line?.action?.testID).not.toBe('new-session-agent-blocker.connected');
            if (status === 'needs_reauth') {
                expect(line?.text).toBe('connectedServices.diagnostics.status.connected_service_credential_reconnect_required');
                expect(hook.getCurrent().selectedCredentialMachineAgent?.signIn.connectedAccountFailure).toMatchObject({
                    code: 'connected_service_credential_reconnect_required', profileId: 'work',
                });
                expect(line?.action?.testID).toBe('new-session-agent-blocker.reconnect');
                await act(async () => { line?.action?.onPress(); });
                expect(push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ accountId: 'work' }) }));
            }
            if ('withdrawPurposeCatalog' in scenario) {
                await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'unavailable', reason: 'forbidden' }, true); });
                const waiting = hook.getCurrent();
                expect(waiting.connectedAccountDefaultsStatus).toBe('unavailable');
                expect(() => waiting.requireConnectedAccountDefaultsReady()).toThrowError(expect.objectContaining({
                    code: 'connected_account_purpose_catalog_unavailable',
                }));
                expect(resolveAgentSessionStartBlock(waiting.selectedCredentialMachineAgent)).toBeNull();
                await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 1, record: { key: 'purposes', value } }, true); });
                expect(isMachineAgentReady(hook.getCurrent().selectedCredentialMachineAgent)).toBe(true);
            }
        } finally { await hook.unmount(); await connection.dispose(); bridge.dispose(); }
    });

    it.each(['default', 'empty', 'picker'] as const)('uses the credential-bound target Home for New Session (%s)', async (mode) => {
        const empty = mode === 'empty';
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const bridge = await loadSyncSingletonForTests();
        const focusedAccountId = `borrowed-purpose-focus-${mode}`;
        const targetAccountId = `borrowed-purpose-target-${mode}`;
        const focusedUrl = `https://borrowed-purpose-focus-${mode}.test`;
        const targetUrl = `https://borrowed-purpose-target-${mode}.test`;
        const focusedHttp = createHomeHubArtifactHttpBoundary(focusedAccountId);
        const targetHttp = createHomeHubArtifactHttpBoundary(targetAccountId);
        const features = buildServerFeaturesResponse();
        features.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
        const consumer = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = CLAUDE_CONNECTED_ACCOUNTS[0]!.service;
        const value: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: empty ? [] : [{
            purpose: { consumer, purpose: 'primary' },
            target: { kind: 'account', account: { service, accountId: 'target-work' } },
        }] };
        const targetCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: targetAccountId })).toString('base64url')}.signature` };
        const targetReadTokens: Array<string | null> = [];
        const request: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features') return Response.json(features);
            if (url.origin === targetUrl && url.pathname === '/v1/account/entity-rows/connected-accounts/purposes') {
                targetReadTokens.push(new Headers(init?.headers).get('authorization'));
                return Response.json({ status: 'present', revision: 5,
                    content: { t: 'plain', v: { key: 'purposes', value } } });
            }
            return (url.origin === targetUrl ? targetHttp : focusedHttp).request(input, init);
        };
        const connection = await restoreServerAccountForTest({ serverUrl: focusedUrl, accountId: focusedAccountId, request });
        const target = await upsertServerProfileOnly({ serverUrl: targetUrl, name: 'Target Home' });
        // A profile notification may start a shared credential read (53135463ad00).
        // Publish the real storage mutation so an earlier absent read is retired.
        expect(await TokenStorage.setCredentialsForServerUrl(targetUrl, { serverId: target.id }, targetCredentials)).toBe(true);
        setRuntimeFetch(request);
        const focusedScope = { serverId: connection.home.id, accountId: focusedAccountId };
        const targetProfileRevision = 'csr_bcdefghijklmnopqrstuvw';
        storage.setState({ profileScope: focusedScope, profile: AccountProfileSchema.parse({
            id: focusedAccountId, connectedAccountsV4: mode === 'picker'
                ? [v4Account({ ...service, accountId: 'focused-only', kind: 'token' })] : [],
        }) });
        if (mode === 'picker') {
            saveAccountProfile({ serverId: target.id, accountId: targetAccountId }, AccountProfileSchema.parse({
                id: targetAccountId, connectedAccountsV4: [
                    v4Account({ ...service, accountId: 'target-work', kind: 'token' }),
                    v4Account({ ...service, accountId: 'target-personal', kind: 'token' }),
                ],
                connectedServiceCredentialRevisionsV1: [{
                    serviceId: 'anthropic', profileId: 'target-personal', credentialRevision: targetProfileRevision,
                }],
            }));
        }
        const hook = await renderHook(() => ({
            targetBinding: useServerCredentialAccountScopeBinding(target.id),
            defaults: useNewSessionConnectedServices({
                agentCore: null, defaultAuthAgentId: 'claude', defaultAuthConsumer: consumer,
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, agentOptionState: null,
                settings: { connectedServicesDefaultProfileByServiceId: {} },
                targetServerId: target.id, sourceMachineId: 'target-machine',
                router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
            }),
        }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().targetBinding.resolution).toMatchObject({
                kind: 'bound', scope: { serverId: target.id, accountId: targetAccountId },
            }));
            expect(getActiveServerAccountScope()).toEqual(focusedScope);
            await vi.waitFor(() => expect(hook.getCurrent().defaults.connectedAccountDefaultsStatus).toBe('ready'));
            expect(targetReadTokens).toContain(`Bearer ${targetCredentials.token}`);
            if (empty) expect(hook.getCurrent().defaults.connectedServicesBindingsPayload).toBeNull();
            else expect(hook.getCurrent().defaults.connectedServicesBindingsPayload).toMatchObject({ bindingsByServiceId: {
                [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'target-work' },
            } });
            if (mode === 'picker') {
                const { AuthProvider } = await import('@/auth/context/AuthContext');
                const renderContent = requireCollapsedContentPopover(hook.getCurrent().defaults.connectedServicesAuthChip).renderContent;
                if (typeof renderContent !== 'function') throw new Error('Expected account picker content');
                const picker = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
                    {renderContent({ requestClose() {}, maxHeight: 420 })}
                </AuthProvider>);
                try {
                    const optionId = createConnectedServiceOptionId(CLAUDE_SERVICE_KEY, 'target-personal');
                    expect(renderedAccountOptionIds(picker)).toContain(optionId);
                    expect(renderedAccountOptionIds(picker)).not.toContain(createConnectedServiceOptionId(CLAUDE_SERVICE_KEY, 'focused-only'));
                    await picker.pressByTestIdAsync(`new-session.connected-services.selection-list:new-session-connected-services-root:option:${optionId}`);
                    const expected = { bindingsByServiceId: {
                        [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'target-personal' },
                    } };
                    expect(hook.getCurrent().defaults.authoredConnectedServices).toMatchObject(expected);
                    expect(hook.getCurrent().defaults.connectedServicesBindingsPayload).toMatchObject(expected);
                    expect(hook.getCurrent().defaults.connectedServicesModelProbeCacheIdentity).toContain(targetProfileRevision);
                } finally { await picker.unmount(); }
                return;
            }
            const admitted = hook.getCurrent().defaults.requireConnectedAccountDefaultsReady;
            expect(() => admitted()).not.toThrow();
            if (empty) {
                await hook.unmount();
                // A handed-off launch retains Account authority after its composer reader leaves.
                expect(() => admitted()).not.toThrow();
            }
            await act(async () => {
                expect(await TokenStorage.removeCredentialsForServerUrl(targetUrl, { serverId: target.id })).toBe(true);
            });
            expect(() => admitted()).toThrow();
            if (!empty) {
                await vi.waitFor(() => expect(hook.getCurrent().targetBinding.resolution.kind).toBe('signed_out'));
                expect(hook.getCurrent().defaults.connectedAccountDefaultsStatus).not.toBe('ready');
                expect(hook.getCurrent().defaults.connectedServicesBindingsPayload).toBeNull();
            }
            expect(getActiveServerAccountScope()).toEqual(focusedScope);
        } finally { await hook.unmount(); await connection.dispose(); bridge.dispose(); }
    });

    it('retires an optimistic authored authentication choice when its mounted Account scope changes before controlled echo', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const bridge = await loadSyncSingletonForTests();
        const http = createHomeHubArtifactHttpBoundary('optimistic-account-a');
        const features = buildServerFeaturesResponse();
        features.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://optimistic-account-scope.test', accountId: 'optimistic-account-a', request: (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return Promise.resolve(Response.json(features));
            if (path === '/v1/account/entity-rows/connected-accounts/purposes') return Promise.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
            return http.request(input, init);
        } });
        const scope = { serverId: connection.home.id, accountId: 'optimistic-account-a' };
        storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: scope.accountId }) });
        applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'unavailable', reason: 'account-mode-mismatch' }, true);
        const hook = await renderHook(() => useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'claude', defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, agentOptionState: null,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: connection.home.id,
            router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
        }));
        try {
            const popover = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip);
            if (typeof popover.renderContent !== 'function') throw new Error('Expected real auth selection content');
            const content = popover.renderContent({ maxHeight: 560, requestClose() {} }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
            await act(async () => { await content.props.setBindingForService(CLAUDE_SERVICE_KEY, { source: 'native' }); });
            expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready');
            const successor = { ...scope, accountId: 'optimistic-account-b' };
            await act(async () => {
                applyConnectedAccountCatalogSnapshot(successor, 'purposes', { status: 'unavailable', reason: 'account-mode-mismatch' }, true);
                storage.setState({ profileScope: successor, profile: AccountProfileSchema.parse({ id: successor.accountId }) });
                expect(() => hook.getCurrent().requireConnectedAccountDefaultsReady()).toThrow();
            });
            expect(hook.getCurrent().connectedAccountDefaultsStatus).not.toBe('ready');
        } finally { await hook.unmount(); await connection.dispose(); bridge.dispose(); }
    });

    it('inherits destination-only purpose defaults and refuses unavailable inheritance without blocking explicit or native-only auth', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const bridge = await loadSyncSingletonForTests();
        const features = buildServerFeaturesResponse();
        features.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
        const consumer = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = CLAUDE_CONNECTED_ACCOUNTS[0]!.service;
        const profile = AccountProfileSchema.parse({ id: 'catalog-inheritance',
            connectedAccountsV4: [v4Account({ ...service, accountId: 'work', displayName: 'Work' })] });
        const http = createHomeHubArtifactHttpBoundary('catalog-inheritance', profile);
        const value = { v: 1 as const, bindings: [{ purpose: { consumer, purpose: 'primary' },
            target: { kind: 'account' as const, account: { service, accountId: 'work' } } }] };
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://catalog-inheritance.test', accountId: 'catalog-inheritance', request: (input, init) => {
            if (new URL(String(input)).pathname === '/v1/features') return Promise.resolve(Response.json(features));
            if (new URL(String(input)).pathname === '/v1/account/entity-rows/connected-accounts/purposes') return Promise.resolve(Response.json({
                status: 'present', revision: 5, content: { t: 'plain', v: { key: 'purposes', value } },
            }));
            return http.request(input, init);
        } });
        const scope = { serverId: connection.home.id, accountId: 'catalog-inheritance' };
        storage.setState({ profileScope: scope, profile });
        applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 5, record: { key: 'purposes', value } }, true);
        let withdrawing = false;
        const withdrawnLabels: string[] = [];
        const hook = await renderHook<ReturnType<typeof useNewSessionConnectedServices>, Readonly<{ agentOptionState: Record<string, unknown> | null; connectedAccounts: ConnectedAccountsParam }>>((props) => {
            const result = useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'claude', defaultAuthConsumer: consumer, connectedAccounts: props.connectedAccounts,
            agentOptionState: props.agentOptionState, settings: { connectedServicesDefaultProfileByServiceId: {} },
            targetServerId: connection.home.id, router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
            });
            if (withdrawing) withdrawnLabels.push(requireCollapsedContentPopover(result.connectedServicesAuthChip).label ?? '');
            return result;
        }, { initialProps: { agentOptionState: null, connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS } });
        try {
            expect(hook.getCurrent().connectedServicesBindingsPayload).toMatchObject({ bindingsByServiceId: {
                [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
            } });
            const submittedAdmission = hook.getCurrent().requireConnectedAccountDefaultsReady;
            await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 6,
                record: { key: 'purposes', value } }, true); });
            expect(() => submittedAdmission()).toThrow();
            expect(() => hook.getCurrent().requireConnectedAccountDefaultsReady()).not.toThrow();
            withdrawing = true;
            await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'unavailable', reason: 'account-mode-mismatch' }, true); });
            expect(hook.getCurrent()).toMatchObject({ connectedAccountDefaultsStatus: 'unavailable', connectedServicesBindingsPayload: null });
            expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label).toBe('common.unavailable');
            expect(hook.getCurrent().connectedAccountDefaultsBlockLine).toMatchObject({
                text: 'session.startFailure.defaultAccountsUnavailable',
                detail: expect.stringContaining('account-mode-mismatch'),
                action: { label: 'common.retry' },
            });
            expect(hook.getCurrent().connectedAccountDefaultsBlockLine?.detail)
                .not.toContain('session.startFailure.defaultAccountsUnavailable');
            expect(withdrawnLabels.every((label) => !label.includes('Work'))).toBe(true);
            withdrawing = false;
            await hook.rerender({ agentOptionState: { connectedServicesBindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } } }, connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS });
            expect(hook.getCurrent()).toMatchObject({ connectedAccountDefaultsStatus: 'ready' });
            await hook.rerender({ agentOptionState: null, connectedAccounts: [] });
            expect(hook.getCurrent()).toMatchObject({ connectedAccountDefaultsStatus: 'ready' });
        } finally { await hook.unmount(); await connection.dispose(); bridge.dispose(); }
    });

    it('refuses inherited authentication without the projected Agent consumer while allowing an explicit Native recovery', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const bridge = await loadSyncSingletonForTests();
        const http = createHomeHubArtifactHttpBoundary('unknown-consumer');
        const features = buildServerFeaturesResponse();
        features.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://unknown-consumer.test', accountId: 'unknown-consumer', request: (input, init) =>
            new URL(String(input)).pathname === '/v1/features' ? Promise.resolve(Response.json(features)) : http.request(input, init) });
        const scope = { serverId: connection.home.id, accountId: 'unknown-consumer' };
        storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: scope.accountId }) });
        applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 1,
            record: { key: 'purposes', value: { v: 1, bindings: [] } } }, true);
        const hook = await renderHook<ReturnType<typeof useNewSessionConnectedServices>, Record<string, unknown> | null>((agentOptionState) => useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'claude', defaultAuthConsumer: null,
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, agentOptionState,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: connection.home.id,
            router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
        }), { initialProps: null });
        try {
            expect(hook.getCurrent()).toMatchObject({ connectedAccountDefaultsStatus: 'unavailable', connectedServicesBindingsPayload: null });
            expect(hook.getCurrent().connectedAccountDefaultsBlockLine?.action).toBeUndefined();
            await hook.rerender({ connectedServicesBindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } } });
            expect(hook.getCurrent()).toMatchObject({ connectedAccountDefaultsStatus: 'ready' });
        } finally { await hook.unmount(); await connection.dispose(); bridge.dispose(); }
    });
});

describe('useNewSessionConnectedServices', () => {
    beforeEach(arrangeLegacyConnectedServicesHomes);
    it('PC-6 keeps the closed account chip quiet with 1,000 Sessions and 121 Machines, then reads its inventory once on open', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const request = await arrangeAccountGroupFeatures();
        const requests: string[] = [];
        const countedRequest: typeof fetch = async (input, init) => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            requests.push(path);
            // The remote Account already owns current metadata rows; opening this
            // picker reads their catalog once, without legacy migration work.
            if (path.startsWith('/v1/account/entity-rows/connected-metadata/')) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } });
            }
            return request(input, init);
        };
        setRuntimeFetch(countedRequest);
        vi.stubGlobal('fetch', countedRequest);
        storage.setState({
            sessions: Object.fromEntries(Array.from({ length: 1_000 }, (_, index) => {
                const fixture = createSessionFixture({ id: `quiet-session-${index}` });
                if (!fixture.metadata) throw new Error('Expected readable Session fixture metadata');
                const session = { ...fixture, metadata: { ...fixture.metadata, machineId: `quiet-machine-${index % 121}` } };
                return [session.id, session];
            })),
            machineListByServerId: { [activeHomeId]: Array.from({ length: 121 }, (_, index) => createMachineFixture({ id: `quiet-machine-${index}` })) },
        });
        const hook = await renderHook(() => ({
            binding: useServerCredentialAccountScopeBinding(activeHomeId),
            value: useNewSessionConnectedServices({ agentCore: null, defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: { [CONNECTED_SERVICES_BINDINGS_KEY]: { [CLAUDE_SERVICE_KEY]: { source: 'native' } } },
                settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
                router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
            }),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().binding.resolution.kind).toBe('bound'));
        await act(async () => {});
        const presentationRead = '/v1/account/entity-rows/connected-metadata/presentation';
        expect(requests.filter(path => path.startsWith('/v1/account/entity-rows/connected-metadata/'))).toHaveLength(0);
        expect(requests.filter(path => path === '/v1/account/profile')).toHaveLength(0);
        expect(requests.filter(path => path.includes('/rpc'))).toHaveLength(0);
        const content = requireCollapsedContentPopover(hook.getCurrent().value.connectedServicesAuthChip).renderContent;
        if (typeof content !== 'function') throw new Error('Expected account picker content');
        const open = await renderScreen(<AuthProvider initialCredentials={legacyConnection!.credentials}>
            {content({ requestClose() {}, maxHeight: 420 })}
        </AuthProvider>);
        await waitForHomeGovernance(() => expect(requests.filter(path => path === presentationRead)).toHaveLength(1));
        expect(renderedAccountOptionIds(open)).toContain(createConnectedServiceOptionId(CLAUDE_SERVICE_KEY, 'work'));
        expect(requests.filter(path => path.includes('/rpc'))).toHaveLength(0);
        await open.unmount();
        await hook.unmount();
    });
    it('names every account in the open menu as the person named it, with one read and only once it is open', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        // Accounts without a provider name or email: only the person's own names tell them apart. The last
        // one carries an id as 0.3 creates it, the others an id kept from an earlier version.
        const names = {
            alpha: 'fixture-alpha', bravo: 'fixture-bravo', work: 'work',
            'ca_6f0d1c52-7c0e-4b51-9d0b-0b7f5f0f7a11': 'alex@example.test',
        };
        const accountIds = Object.keys(names);
        profileState.current = {
            connectedAccountsV4: accountIds.map(accountId => v4Account({ ...service, accountId, kind: 'token' })),
            connectedAccountGroupsV4: [{
                v: 1, ref: { service, groupId: 'pool' }, displayName: 'Pool', incarnation: 'pool:1', generation: 1,
                runtimeStateRevision: 1, activeConnectedAccountId: 'alpha', state: { status: 'ready' }, createdAt: 0, updatedAt: 0,
                policy: { v: 1, strategy: 'least_limited', autoSwitch: true, switchOn: { usageLimit: true, authExpired: true, accountChanged: false, refreshFailure: true } },
                members: [{ v: 1, connectedAccountId: 'alpha', priority: 1, enabled: true, state: {}, createdAt: 0, updatedAt: 0 }],
            }],
        };
        const request = await arrangeAccountGroupFeatures();
        const metadataReads: string[] = [];
        const homeRequest: typeof fetch = async (input, init) => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            if (!path.startsWith('/v1/account/entity-rows/connected-metadata/')) return request(input, init);
            metadataReads.push(path);
            const entries = path.endsWith('/presentation') ? [
                ...Object.entries(names).map(([accountId, label]) => ({
                    v: 1, subject: { kind: 'account', account: { service, accountId } }, label,
                })),
                { v: 1, subject: { kind: 'group', service, groupId: 'pool' }, label: 'Our pool' },
            ] : [];
            return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries } } });
        };
        setRuntimeFetch(homeRequest);
        vi.stubGlobal('fetch', homeRequest);
        const hook = await renderHook(() => {
            const [agentOptionState, setAgentOptionState] = React.useState<Record<string, unknown>>({
                [CONNECTED_SERVICES_BINDINGS_KEY]: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
            });
            return {
                binding: useServerCredentialAccountScopeBinding(activeHomeId),
                value: useNewSessionConnectedServices({ agentCore: null, defaultAuthAgentId: 'claude',
                    defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                    connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, agentOptionState,
                    settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
                    router: { push() {} },
                    setAgentOptionStateForCurrentAgent: (key, value) => setAgentOptionState(current => ({ ...current, [key]: value })),
                }),
            };
        });
        await waitForHomeGovernance(() => expect(hook.getCurrent().binding.resolution.kind).toBe('bound'));
        await act(async () => {});
        expect(metadataReads).toEqual([]);

        const content = requireCollapsedContentPopover(hook.getCurrent().value.connectedServicesAuthChip).renderContent;
        if (typeof content !== 'function') throw new Error('Expected account picker content');
        const open = await renderScreen(<AuthProvider initialCredentials={legacyConnection!.credentials}>
            {content({ requestClose() {}, maxHeight: 420 })}
        </AuthProvider>);
        const readOptions = () => {
            const step: SelectionListStep = open.findByType(SelectionList).props.rootStep;
            return step.sections.flatMap(section => 'options' in section ? section.options : []);
        };
        const accountOptionIds = accountIds.map(accountId => createConnectedServiceOptionId(CLAUDE_SERVICE_KEY, accountId));
        const readAccountLabels = () => readOptions().filter(option => accountOptionIds.includes(option.id)).map(option => option.label);
        const groupOptionId = createConnectedServiceGroupOptionId(CLAUDE_SERVICE_KEY, 'pool');
        await waitForHomeGovernance(() => expect(readOptions().find(option => option.id === groupOptionId)?.label).toBe('Our pool'));
        expect(readAccountLabels()).toEqual(Object.values(names));
        expect(metadataReads).toEqual(['/v1/account/entity-rows/connected-metadata/presentation']);

        // "Hide account emails and IDs" hides a name that is an address; other names stay.
        await act(async () => { storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: true }, { source: 'ui' }); });
        expect(readAccountLabels()).toEqual(['fixture-alpha', 'fixture-bravo', 'work', 'al•••@e•••.test']);

        await act(async () => { await readOptions().find(option => option.id === accountOptionIds[1])?.onSelect?.(); });
        // The composer's own row names the chosen account the same way.
        await waitForHomeGovernance(() => expect(hook.getCurrent().value).toMatchObject({
            connectedAccountDefaultsStatus: 'ready', nativeSourceLabel: 'Anthropic API key · fixture-bravo',
        }));
        expect(requireCollapsedContentPopover(hook.getCurrent().value.connectedServicesAuthChip).label)
            .toBe('Runs through Anthropic API key · fixture-bravo');
        await open.unmount();
        await hook.unmount();
    });
    it('authors only the picked purpose and retains underlying intent while another purpose is locked', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const target = 'happier.agent.claude/claude';
        const consumer = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const first = { purpose: 'primary', service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } };
        const second = { purpose: 'review', service: { pluginId: 'acme.review', localId: 'reviewer-service' } };
        const accountDefault = (declaration: typeof first, accountId: string) => ({
            purpose: { consumer, purpose: declaration.purpose }, service: declaration.service,
            target: { kind: 'account' as const, account: { service: declaration.service, accountId } }, teamResource: null,
        });
        const defaults = (secondAccount: string, locked = false): ManagedSessionDefaultsContext => ({
            teamDefaults: { groups: {}, team: { connectedServicesByAgentTargetKey: { [target]: [
                accountDefault(first, 'work'), accountDefault(second, secondAccount),
            ] } } },
            ...(locked ? { policyDefaults: { locked: true, organization: 'Acme', values: {
                connectedServicesByAgentTargetKey: { [target]: [accountDefault(second, 'required')] },
            } } } : {}),
        });
        const hook = await renderHook((managedSessionDefaults: ManagedSessionDefaultsContext) => {
            const [agentOptionState, setAgentOptionState] = React.useState<Record<string, unknown> | null>(null);
            const result = useNewSessionConnectedServices({ agentCore: null, defaultAuthAgentId: 'claude',
                defaultAuthConsumer: consumer, nativeAgentTargetKey: target,
                connectedAccounts: [first, second], agentOptionState, managedSessionDefaults,
                settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
                router: { push() {} }, setAgentOptionStateForCurrentAgent: (key, value) => {
                    setAgentOptionState(current => ({ ...current, [key]: value }));
                },
            });
            return { ...result, agentOptionState };
        }, { initialProps: defaults('review-one') });
        const pick = async (serviceId: string) => {
            const renderContent = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).renderContent;
            if (typeof renderContent !== 'function') throw new Error('Expected Connected Accounts picker');
            const content = renderContent({ requestClose() {}, maxHeight: 420 }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
            await act(async () => { await content.props.setBindingForService(serviceId, { source: 'native' }); });
        };
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));
            await pick(CLAUDE_SERVICE_KEY);
            expect(hook.getCurrent().agentOptionState?.[CONNECTED_SERVICES_BINDINGS_KEY]).toEqual({
                [CLAUDE_SERVICE_KEY]: { source: 'native' },
            });
            await hook.rerender(defaults('review-two'));
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[NOVEL_SERVICE_KEY])
                .toEqual({ source: 'connected', selection: 'profile', profileId: 'review-two' });
            await pick(NOVEL_SERVICE_KEY);
            await hook.rerender(defaults('review-two', true));
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[NOVEL_SERVICE_KEY])
                .toEqual({ source: 'connected', selection: 'profile', profileId: 'required' });
            await pick(CLAUDE_SERVICE_KEY);
            expect(hook.getCurrent().agentOptionState?.[CONNECTED_SERVICES_BINDINGS_KEY]).toEqual({
                [CLAUDE_SERVICE_KEY]: { source: 'native' }, [NOVEL_SERVICE_KEY]: { source: 'native' },
            });
            await hook.rerender(defaults('review-three'));
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[NOVEL_SERVICE_KEY])
                .toEqual({ source: 'native' });
        } finally { await hook.unmount(); }
    });

    it('derives Team defaults without authoring settings and applies policy locks after an optimistic native edit', async () => {
        const target = 'happier.agent.claude/claude';
        const purpose = { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'primary' };
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const work = { purpose, service, target: { kind: 'account' as const, account: { service, accountId: 'work' } }, teamResource: null };
        const sharedSelection = { source: 'team_resource' as const, resourceId: 'engineering-resource', deliveryMode: 'brokered' as const };
        const contexts: Record<'work' | 'shared' | 'locked', ManagedSessionDefaultsContext> = {
            work: { teamDefaults: { groups: {}, team: { connectedServicesByAgentTargetKey: { [target]: [work] } } } },
            shared: { teamDefaults: { groups: {}, team: { connectedServicesByAgentTargetKey: { [target]: [{ purpose, service,
                target: null, teamResource: { teamId: 'engineering', selection: sharedSelection } }] } } } },
            locked: { policyDefaults: { locked: true, organization: 'Acme',
                values: { connectedServicesByAgentTargetKey: { [target]: [work] } } } },
        };
        const setOptions = vi.fn();
        const settingsBefore = storage.getState().settings;
        const hook = await renderHook((context: keyof typeof contexts) => useNewSessionConnectedServicesAgentOptions({
            staticAgentId: 'claude', runtimeCarrierAgentId: 'claude', selectedBackendTargetKey: target,
            targetServerId: activeHomeId, agentIdentity: purpose.consumer, connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            managedSessionDefaults: contexts[context], setBackendNewSessionOptionStateByTargetKey: setOptions,
            agentOptionState: null, settings: { connectedServicesDefaultProfileByServiceId: {} }, router: { push() {} },
        }), { initialProps: 'work' });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CLAUDE_SERVICE_KEY])
                .toEqual({ source: 'connected', selection: 'profile', profileId: 'work' });
            await hook.rerender('shared');
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CLAUDE_SERVICE_KEY]).toEqual(sharedSelection);
            expect(setOptions).not.toHaveBeenCalled();
            expect(storage.getState().settings).toBe(settingsBefore);
            const renderContent = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).renderContent;
            if (typeof renderContent !== 'function') throw new Error('Expected Connected Accounts picker');
            const content = renderContent({ requestClose() {}, maxHeight: 420 }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
            await act(async () => { await content.props.setBindingForService(CLAUDE_SERVICE_KEY, { source: 'native' }); });
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CLAUDE_SERVICE_KEY]).toEqual({ source: 'native' });
            await hook.rerender('locked');
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CLAUDE_SERVICE_KEY])
                .toEqual({ source: 'connected', selection: 'profile', profileId: 'work' });
            expect(setOptions).toHaveBeenCalledTimes(1);
            expect(storage.getState().settings).toBe(settingsBefore);
        } finally { await hook.unmount(); }
    });
    it('opens the existing Connect sheet at the refused member and applies another selected account', async () => {
        await import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal');
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { Modal } = await import('@/modal');
        const setOption = vi.fn();
        const hook = await renderHook(() => useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'claude', defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, agentOptionState: null,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
            router: { push() {} }, setAgentOptionStateForCurrentAgent: setOption,
        }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));
            const failure = { type: 'error' as const, code: 'spawn_failed' as const, retryable: false,
                launchError: { kind: 'launch_error' as const, code: 'no_eligible_member', message: 'No eligible member',
                    connectedAccountPool: { serviceId: CLAUDE_SERVICE_KEY, excluded: [{ profileId: 'work', reason: 'auth_invalid' as const }] } } };
            expect(hook.getCurrent().presentConnectedAccountPoolFailure(failure)).toBe(true);
            const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
            expect(buttons).toHaveLength(3);
            // The recoveries lead (sign-in, then another account) and Cancel closes the stack.
            expect(buttons?.[2]).toMatchObject({ style: 'cancel' });
            await act(async () => { buttons?.[0]?.onPress?.();
                await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled()); });
            const reconnect = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
            expect(reconnect?.props).toMatchObject({ request: { intent: 'reconnect',
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
                account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' } } });
            // Modal is the real presentation boundary; settle its public result to drive the existing binding writer.
            const reconnectProps = reconnect?.props as import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal').ConnectSheetContentProps;
            await act(async () => { reconnectProps.onResult({ kind: 'dismissed' }); buttons?.[1]?.onPress?.();
                await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(2)); });
            const select = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
            expect(select?.props).toMatchObject({ request: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } } });
            const selectProps = select?.props as import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal').ConnectSheetContentProps;
            // Choosing an account for a new session links one, so the sheet offers what exists (owner 2026-11-11, 04).
            expect('intent' in selectProps.request && selectProps.request.intent).toBe('link');
            await act(async () => { selectProps.onResult({ kind: 'selected', account: {
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' } }); });
            expect(setOption).toHaveBeenCalledWith(CONNECTED_SERVICES_BINDINGS_KEY, expect.objectContaining({
                [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
            }));
        } finally { await hook.unmount(); }
    });
    it('admits a selected Provider without purpose defaults only for the native services its ready route suppresses', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { DaemonProviderModelProjectionGroupV1Schema } = await import('@happier-dev/protocol/rpc');
        const { readAccountAgentProviderRequirements, readAccountAgentQualifiedConnectedAccounts } = await import('@/providers/catalog/accountProviderDeclarations');
        const codexTarget = 'agent:happier.agent.codex/codex';
        const codexRequirements = readAccountAgentProviderRequirements(codexTarget, { kind: 'account' });
        const codexPurposes = readAccountAgentQualifiedConnectedAccounts(codexTarget, { kind: 'account' });
        if (!codexRequirements || !codexPurposes) throw new Error('Expected bundled Codex declaration');
        const originalRequest = globalThis.fetch;
        const purposeReads: string[] = [];
        const request: typeof fetch = async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === '/v1/account/entity-rows/connected-accounts/purposes') {
                purposeReads.push(url.pathname);
                return Response.json({ error: 'unavailable' }, { status: 503 });
            }
            return originalRequest(input, init);
        };
        setRuntimeFetch(request);
        vi.stubGlobal('fetch', request);
        const source = DaemonProviderModelProjectionGroupV1Schema.parse({
            connectionId: 'pc_no_key', providerName: 'No-key stub', connectionName: 'No-key stub',
            connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1,
            modelLoadAction: 'descriptor_absent', authorization: { authorized: true }, manualModelPolicy: 'allowed',
            supportsFreeformModelIds: true, suppressedConnectedServiceIds: codexRequirements.authIsolation.suppressConnectedServiceIds,
            rows: [{ ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_no_key', modelId: 'stub-model' },
                descriptor: { id: 'stub-model', name: 'Stub' }, sources: { manual: false, static: true, probe: false },
                confidence: 'verified_static', compatibility: { result: { status: 'experimental', selectedProtocol: 'openai-responses',
                    reasons: ['compatibility_evidence_missing'], confirmationScope: { kind: 'model', modelId: 'stub-model' } },
                    compatibilityFingerprint: 'compatibility:v1:stub', confirmed: true },
                endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible' }],
        });
        const scope = { serverId: activeHomeId, accountId: storage.getState().profile!.id };
        applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'unavailable', reason: 'forbidden' }, true);
        const extraPurpose = { purpose: 'unrelated', service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } };
        const hook = await renderHook((props: Readonly<{ selected: boolean; suppresses: boolean; available: boolean; extraPurpose: boolean }>) => useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'codex', defaultAuthConsumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
            connectedAccounts: props.extraPurpose ? [...codexPurposes, extraPurpose] : codexPurposes, agentOptionState: null,
            modelSelection: props.selected ? source.rows[0]!.ref : null,
            providerSources: [{ ...source, rows: props.available ? source.rows : [],
                suppressedConnectedServiceIds: props.suppresses ? source.suppressedConnectedServiceIds : [] }],
            sourceMachineId: 'machine-remote',
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
            router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
        }), { initialProps: { selected: true, suppresses: true, available: true, extraPurpose: false } });
        try {
            expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready');
            expect(() => hook.getCurrent().requireConnectedAccountDefaultsReady()).not.toThrow();
            expect(hook.getCurrent().connectedServicesBindingsPayload).toBeNull();
            expect(purposeReads).toHaveLength(0);
            for (const props of [
                { selected: false, suppresses: true, available: true, extraPurpose: false },
                { selected: true, suppresses: false, available: true, extraPurpose: false },
                { selected: true, suppresses: true, available: false, extraPurpose: false },
                { selected: true, suppresses: true, available: true, extraPurpose: true },
            ]) {
                await hook.rerender(props);
                await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('unavailable')); });
                expect(() => hook.getCurrent().requireConnectedAccountDefaultsReady()).toThrowError(expect.objectContaining({
                    code: 'connected_account_purpose_catalog_unavailable',
                }));
            }
        } finally { await hook.unmount(); }
    });

    it('uses a current selected Team model binding for credential readiness while retaining installation and native-auth checks', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { TeamCredentialResourceCatalogEntryV1Schema } = await import('@happier-dev/protocol/teams');
        const target = 'agent:happier.agent.codex/codex';
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'shared-model', teamId: 'engineering', displayName: { content: { t: 'plain', v: 'Engineering models' }, recipientEnvelope: null, legacyPlaintext: true } satisfies PrivateLabelReadV1, sourceOwnerDisplayName: null, resourceRevision: 2,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', sourcePresentation: null,
            providerModels: [{ selection: { kind: 'team_credential_provider_model', teamId: 'engineering', resourceId: 'shared-model',
                expectedResourceRevision: 2, agentTargetKey: target, modelId: 'gpt-5.5', deliveryMode: 'brokered' },
                descriptor: { id: 'gpt-5.5', name: 'GPT-5.5' }, availability: 'available', sourceRevision: 'source-2',
                application: { agentTargetKey: target, implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
                    endpointTemplateId: 'responses', protocol: 'openai-responses' } }],
        });
        const agent = projectMachineAgent({ agentId: 'codex', title: 'Codex', checking: false, stale: false, job: null,
            // Native inventory can arrive before Account profile rows. Agent declarations,
            // rather than hydrated profiles, own which authentication this route replaces.
            connectedServices: [],
            facts: { agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: null, update: { supported: false, command: null },
                signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, platform: { supported: true },
                install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] } });
        const selection = { ...resource.providerModels[0]!.selection, source: 'team_resource' as const };
        const scope = { serverId: activeHomeId, accountId: storage.getState().profile!.id };
        applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'unavailable', reason: 'forbidden' }, true);
        // The same model where its Team's catalog says the Team's key is needed.
        const paid = TeamCredentialResourceCatalogEntryV1Schema.parse({ ...resource,
            sourcePresentation: { kind: 'provider', provider: { identity: { pluginId: 'happier.provider.openai', localId: 'openai' }, definitionRevision: 1 } },
            providerModels: [{ ...resource.providerModels[0]!, sourceFacts: {
                endpoint: { id: 'responses', protocol: 'openai-responses', capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported' } },
                credential: { kind: 'apiKey', transports: [{ id: 'bearer', protocols: ['openai-responses'], destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' }, uses: ['runtime'] }] } } }] });
        type Props = Readonly<{ current: boolean; installed: boolean; selected: boolean; revision: number; paid?: boolean }>;
        const hook = await renderHook<ReturnType<typeof useNewSessionConnectedServices>, Props>(props => useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'codex', defaultAuthConsumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
            connectedAccounts: [{ purpose: 'primary', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }], agentOptionState: null,
            machineAgent: { ...agent, installed: props.installed }, nativeAgentTargetKey: target,
            modelSelection: props.selected ? { ...selection, expectedResourceRevision: props.revision } : null,
            teamCredentialResources: [props.paid ? paid : resource], teamNameById: { engineering: 'Harbor Studio' }, teamCredentialDisplayNames: { 'shared-model': 'Engineering key' },
            teamCredentialResourceStatusByKey: new Map((props.current ? ['engineering:shared-model'] : []).map(key => [key, { kind: 'current' as const }])),
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
            router: { push() {} }, setAgentOptionStateForCurrentAgent() {},
        }), { initialProps: { current: true, installed: true, selected: true, revision: 2 } });
        expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready');
        expect(() => hook.getCurrent().requireConnectedAccountDefaultsReady()).not.toThrow();
        expect(isMachineAgentReady(hook.getCurrent().selectedCredentialMachineAgent)).toBe(true);
        // The start names who pays only where the catalog says so.
        expect(hook.getCurrent().startAccount).toMatchObject({ withModel: true });
        expect(hook.getCurrent().startAccount?.paidBy).toBeUndefined();
        await hook.rerender({ current: true, installed: true, selected: true, revision: 2, paid: true });
        expect(hook.getCurrent().startAccount).toEqual({ value: expect.stringMatching(/^Harbor Studio.*Engineering key$/), paidBy: true, withModel: true });
        await hook.rerender({ current: true, installed: false, selected: true, revision: 2 });
        expect(hook.getCurrent().selectedCredentialMachineAgent?.state).toBe('notInstalled');
        await hook.rerender({ current: false, installed: true, selected: true, revision: 2 });
        expect(isMachineAgentReady(hook.getCurrent().selectedCredentialMachineAgent)).toBe(false);
        await hook.rerender({ current: true, installed: true, selected: true, revision: 1 });
        expect(isMachineAgentReady(hook.getCurrent().selectedCredentialMachineAgent)).toBe(false);
        await hook.rerender({ current: true, installed: true, selected: false, revision: 2 });
        await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 1,
            record: { key: 'purposes', value: { v: 1, bindings: [] } } }, true); });
        expect(resolveAgentSessionStartBlock(hook.getCurrent().selectedCredentialMachineAgent)).toBe('signedOut');
        await act(async () => { applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'unavailable', reason: 'forbidden' }, true); });
        expect(() => hook.getCurrent().requireConnectedAccountDefaultsReady()).toThrowError(expect.objectContaining({ code: 'connected_account_purpose_catalog_unavailable' }));
    });
    it('authors an Account prompt trigger with a profile picked through the New Session authentication owner', async () => {
        const { TriggerPopover } = await import('@/components/workflows/triggers/TriggerPopover');
        const { createDefaultWhen } = await import('@/components/workflows/triggers/sessionTriggerForm');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { resolveWorkflowStepSelectionV1 } = await import('@happier-dev/protocol/workflows/workflowStepSelectionV1');
        const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
        const submit = vi.fn<Extract<import('@/components/workflows/triggers/TriggerPopover').TriggerPopoverProps,
            { creatingSession?: false }>['onSubmit']>(async () => {});
        const screen = await renderScreen(<AuthProvider initialCredentials={legacyConnection!.credentials}><TriggerPopover testID="prompt-auth" anchorRef={React.createRef()}
            onRequestClose={vi.fn()} whenKinds={['schedule']} sessionId={null} serverId={activeHomeId}
            initial={{ when: createDefaultWhen('schedule'), enabled: true, then: { kind: 'sendPrompt', prompt: 'Review the project',
                selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } }}
            workflowOptions={[]} onSubmit={submit} /></AuthProvider>);
        await screen.pressByTestIdAsync('new-session-connected-services-auth-chip');
        expect(renderedAccountOptionIds(screen)).toContain(createConnectedServiceOptionId(CLAUDE_SERVICE_KEY, 'work'));
        await screen.pressByTestIdAsync(`new-session.connected-services.selection-list:new-session-connected-services-root:option:${createConnectedServiceOptionId(CLAUDE_SERVICE_KEY, 'work')}`);
        await screen.pressByTestIdAsync('prompt-auth-submit');
        const target = submit.mock.calls[0]?.[1].target;
        if (target?.kind !== 'inline') throw new Error('Expected the authored prompt target');
        const binding = { source: 'connected', selection: 'profile', profileId: 'work' };
        expect(target.definition.defaults.connectedServices?.bindingsByServiceId[CLAUDE_SERVICE_KEY]).toEqual(binding);
        expect(resolveWorkflowStepSelectionV1({ defaults: target.definition.defaults, purpose: 'authoring' })
            .selection.connectedServices?.bindingsByServiceId[CLAUDE_SERVICE_KEY]).toEqual(binding);
        const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: target.definition,
            context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
            admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
        expect(materialized.ok).toBe(true);
        if (!materialized.ok) throw new Error('Expected the bound prompt admission');
        const leaf = materialized.snapshot.materializedLeaves[0];
        expect(leaf?.kind).toBe('step');
        if (leaf?.kind !== 'step') throw new Error('Expected a materialized Agent step');
        expect(leaf.selection.connectedServices?.bindingsByServiceId[CLAUDE_SERVICE_KEY]).toEqual(binding);
    });
    it('updates chip content when the route sources its popover lists arrive', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        let routeSources = {
            machineId: 'machine-1', serverId: activeHomeId, agentTargetKey: 'agent:happier.agent.claude/claude',
            shownSources: [] as Array<{ connectionId: string; rows: readonly unknown[] }>,
            hiddenSources: [] as Array<{ connectionId: string; modelCount: number }>,
        };
        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
                routeSources,
            }),
        );
        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        const before = hook.getCurrent().connectedServicesAuthChip;

        // Sources arriving after the chip is built must reach its popover even when its label stays the same.
        routeSources = { ...routeSources, shownSources: [{ connectionId: 'pc_deepseek', rows: [{}, {}] }] };
        await hook.rerender();
        const after = hook.getCurrent().connectedServicesAuthChip;

        expect(after?.collapsedContentPopover?.label).toBe(before?.collapsedContentPopover?.label);
        expect(after?.collapsedContentPopover?.renderContent).toBeDefined();
        expect(after?.collapsedContentPopover?.renderContent).not.toBe(before?.collapsedContentPopover?.renderContent);
    });

    it('returns a connected-services chip that opens the anchored account picker popover', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        const routerPush = vi.fn();
        const setAgentOptionStateForCurrentAgent = vi.fn();

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: routerPush },
                setAgentOptionStateForCurrentAgent,
            }),
        );

        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        const chip = hook.getCurrent().connectedServicesAuthChip;
        expect(chip).toEqual(
            expect.objectContaining({
                key: 'new-session-connected-services-auth',
                controlId: 'connectedServices',
            }),
        );
        expect(chip?.collapsedAction).toBeUndefined();
        expect(chip?.collapsedContentPopover).toEqual(expect.objectContaining({
            title: en.connectedServices.authChip.runsThroughOwnSignIn,
            label: en.connectedServices.authChip.runsThroughOwnSignIn,
            scrollEnabled: false,
            renderContent: expect.any(Function),
            // The same titled, narrow source list a running session opens (RT1): one chip owner.
            header: {
                title: en.connectedServices.authChip.popoverTitle,
                description: en.connectedServices.authChip.popoverDescription({ agent: 'Claude' }),
            },
            maxWidthCap: 400,
        }));

        const toggleCollapsedPopover = vi.fn();
        const renderedChip = chip!.render({
            chipStyle: () => null,
            iconColor: '#000',
            showLabel: true,
            textStyle: null,
            countTextStyle: null,
            chipAnchorRef: { current: null },
            popoverAnchorRef: { current: null },
            toggleCollapsedPopover,
        }) as React.ReactElement<{
            onPress?: () => void;
            testID?: string;
            dataSet?: { authSource?: string };
        }>;
        const chipScreen = await renderScreen(renderedChip);
        expect(chipScreen.findByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource).toBe('native');
        await chipScreen.pressByTestIdAsync('new-session-connected-services-auth-chip');

        expect(toggleCollapsedPopover).toHaveBeenCalledWith('new-session-connected-services-auth');
        expect(modalShowMock).not.toHaveBeenCalled();
        await chipScreen.unmount();
        await hook.unmount();
    });

    it('updates the chip label and reopened popover selection after choosing a connected profile', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        const hook = await renderHook(() => {
            const [agentOptionState, setAgentOptionState] = React.useState<Record<string, unknown> | null>(null);
            const result = useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: (key, value) => setAgentOptionState(current => ({ ...current, [key]: value })),
            });
            return { ...result, agentOptionState };
        });

        const firstPopoverRenderer = requireCollapsedContentPopover(
            hook.getCurrent().connectedServicesAuthChip,
        ).renderContent;
        if (typeof firstPopoverRenderer !== 'function') {
            throw new Error('Expected connected services popover content renderer');
        }
        const firstPopover = firstPopoverRenderer({
            requestClose: vi.fn(),
            maxHeight: 420,
        }) as React.ReactElement<{ setBindingForService: (serviceId: string, binding: unknown) => void }>;

        await act(async () => {
            firstPopover.props.setBindingForService(CLAUDE_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'work',
            });
        });

        expect(hook.getCurrent().agentOptionState).toEqual({ connectedServicesBindingsByServiceId:
            { [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' } },
        });
        expect(hook.getCurrent().connectedServicesBindingsPayload).toMatchObject({ bindingsByServiceId: {
            [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
        } });
        expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label)
            .toBe('Runs through Anthropic API key · Work');
        // "Runs through <account>": the account is the route's native source.
        expect(hook.getCurrent().routePresentation.applied).toMatchObject({ kind: 'native', sourceLabel: 'Anthropic API key · Work' });
        expect(hook.getCurrent().nativeSourceLabel).toBe('Anthropic API key · Work');

        const reopenedPopoverRenderer = requireCollapsedContentPopover(
            hook.getCurrent().connectedServicesAuthChip,
        ).renderContent;
        if (typeof reopenedPopoverRenderer !== 'function') {
            throw new Error('Expected connected services popover content renderer');
        }
        const reopenedPopover = reopenedPopoverRenderer({
            requestClose: vi.fn(),
            maxHeight: 420,
        }) as React.ReactElement<{ bindingsByServiceId: Record<string, unknown> }>;

        expect(reopenedPopover.props.bindingsByServiceId).toEqual({
            [CLAUDE_SERVICE_KEY]: { source: 'connected', profileId: 'work' },
        });
        expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CLAUDE_SERVICE_KEY])
            .toEqual({ source: 'connected', selection: 'profile', profileId: 'work' });

        await act(async () => {
            (reopenedPopover as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>)
                .props.setBindingForService(CLAUDE_SERVICE_KEY, { source: 'native' });
        });
        expect(hook.getCurrent().agentOptionState).toEqual({ connectedServicesBindingsByServiceId:
            { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
        });
        // Explicit native is an override, not omitted intent that can inherit the Account's pool again.
        expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CLAUDE_SERVICE_KEY])
            .toEqual({ source: 'native' });

        await hook.unmount();
    });

    it('keeps an unavailable inherited account distinct from a usable account the draft can choose', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const consumer = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const service = { pluginId: consumer.pluginId, localId: 'openai-codex' };
        publishLegacyTestPurposeBindings({ v: 1, bindings: [{
            purpose: { consumer, purpose: 'primary' },
            target: { kind: 'account', account: { service, accountId: 'retired' } },
        }] });
        profileState.current = {
            connectedAccountsV4: [
                v4Account({ ...service, accountId: 'retired', kind: 'oauth', displayName: 'Retired', status: 'needs_reauth' }),
                v4Account({ ...service, accountId: 'work', kind: 'oauth', displayName: 'Work' }),
            ],
            connectedAccountGroupsV4: [],
        };
        const hook = await renderHook(() => {
            const [agentOptionState, setAgentOptionState] = React.useState<Record<string, unknown> | null>(null);
            return useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'codex',
                defaultAuthConsumer: consumer,
                connectedAccounts: [{ purpose: 'primary', service }],
                agentOptionState,
                settings: { connectedServicesDefaultProfileByServiceId: { [CODEX_SERVICE_KEY]: 'work' } },
                targetServerId: activeHomeId,
                router: { push() {} },
                setAgentOptionStateForCurrentAgent: (key, value) => setAgentOptionState(current => ({ ...current, [key]: value })),
            });
        });
        const openPicker = async () => {
            const renderContent = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).renderContent;
            if (typeof renderContent !== 'function') throw new Error('Expected the account picker');
            return renderScreen(<AuthProvider initialCredentials={null}>{
                renderContent({ requestClose() {}, maxHeight: 420 })
            }</AuthProvider>);
        };
        const readOptions = (picker: Awaited<ReturnType<typeof openPicker>>) => {
            const step: SelectionListStep = picker.findByType(SelectionList).props.rootStep;
            return step.sections.flatMap(section => 'options' in section ? section.options : []);
        };
        const workId = createConnectedServiceOptionId(CODEX_SERVICE_KEY, 'work');
        const retiredId = createReauthServiceOptionId(CODEX_SERVICE_KEY, 'retired');
        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));
        expect(hook.getCurrent().nativeSourceLabel).toBe('common.unavailable');

        const firstPicker = await openPicker();
        const firstOptions = readOptions(firstPicker);
        const work = firstOptions.find(row => row.id === workId);
        expect(work?.label).toBe('Work');
        expect(firstOptions.find(row => row.id === retiredId)?.label).toBe('Retired');
        await act(async () => { await work?.onSelect?.(); });
        await firstPicker.unmount();

        expect(hook.getCurrent().nativeSourceLabel).toBe('Codex · Work');
        expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CODEX_SERVICE_KEY])
            .toMatchObject({ source: 'connected', profileId: 'work' });
        const reopened = await openPicker();
        expect(readOptions(reopened).find(row => row.id === workId)?.selected).toBe(true);
        await reopened.unmount();
        await hook.unmount();

        expect(work?.selected).toBe(false);
        expect(firstOptions.find(row => row.id === retiredId)?.selected).toBe(true);
    });

    it('retains native auth for every declared service when one model selection authors them together', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const connectedAccounts = [...CLAUDE_CONNECTED_ACCOUNTS, ...NOVEL_CONNECTED_ACCOUNTS];
        const serviceIds = connectedAccounts.map(purpose => buildQualifiedPluginContributionKey(purpose.service));
        const hook = await renderHook(() => {
            const [agentOptionState, setAgentOptionState] = React.useState<Record<string, unknown>>({
                connectedServicesBindingsByServiceId: Object.fromEntries(serviceIds.map(id => [id,
                    { source: 'connected', selection: 'profile', profileId: 'work' }])),
            });
            const result = useNewSessionConnectedServices({ agentCore: null, connectedAccounts, agentOptionState,
                defaultAuthAgentId: 'claude', targetServerId: activeHomeId,
                settings: { connectedServicesDefaultProfileByServiceId: {} }, router: { push() {} },
                setAgentOptionStateForCurrentAgent: (key, value) => setAgentOptionState(current => ({ ...current, [key]: value })),
            });
            return { ...result, agentOptionState };
        });
        try {
            const renderContent = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).renderContent;
            if (typeof renderContent !== 'function') throw new Error('Expected the auth picker');
            const content = renderContent({ requestClose() {}, maxHeight: 420 }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
            await act(async () => {
                for (const serviceId of serviceIds) content.props.setBindingForService(serviceId, { source: 'native' });
            });
            const expected = Object.fromEntries(serviceIds.map(id => [id, { source: 'native' }]));
            expect(hook.getCurrent().agentOptionState.connectedServicesBindingsByServiceId).toEqual(expected);
            expect(hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId).toEqual(expected);
        } finally { await hook.unmount(); }
    });

    it('keeps the core chip available while scoping the account-groups decision to the target server', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        activeGroupsEnabled = false;
        await arrangeAccountGroupFeatures();

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: { connectedServicesBindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'feature-pool' },
                } },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: targetHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        expect(hook.getCurrent().connectedServicesAuthChip).toEqual(
            expect.objectContaining({
                key: 'new-session-connected-services-auth',
                controlId: 'connectedServices',
            }),
        );
        const renderContent = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected account-groups picker content');
        const content = renderContent({ requestClose: vi.fn(), maxHeight: 420 }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
        expect(content.props.resolveOptionAvailability?.({ serviceId: CLAUDE_SERVICE_KEY,
            optionId: `connected-service:${encodeURIComponent(CLAUDE_SERVICE_KEY)}:native`, binding: { source: 'native' },
        })).toMatchObject({ subtitle: 'connectedServices.defaultAuth.warning.connected_group_unavailable' });
        await hook.unmount();
    });

    it('keeps the core chip available while using the default scope for account groups', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        activeGroupsEnabled = false;
        await arrangeAccountGroupFeatures();

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: { connectedServicesBindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'feature-pool' },
                } },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: null,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        expect(hook.getCurrent().connectedServicesAuthChip).toEqual(
            expect.objectContaining({
                key: 'new-session-connected-services-auth',
                controlId: 'connectedServices',
            }),
        );
        const renderContent = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected account-groups picker content');
        const content = renderContent({ requestClose: vi.fn(), maxHeight: 420 }) as React.ReactElement<NewSessionConnectedServicesSelectionContentProps>;
        expect(content.props.resolveOptionAvailability?.({ serviceId: CLAUDE_SERVICE_KEY,
            optionId: `connected-service:${encodeURIComponent(CLAUDE_SERVICE_KEY)}:native`, binding: { source: 'native' },
        })).toMatchObject({ subtitle: 'connectedServices.defaultAuth.warning.connected_group_disabled' });
        await hook.unmount();
    });

    it('applies the per-agent default connected auth binding before the user opens the chip', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        publishLegacyTestPurposeBindings({ v: 1, bindings: [{
            purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'primary' },
            target: { kind: 'account', account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' } },
        }] });

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: { id: 'claude', connectedServices: null },
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        expect(hook.getCurrent().connectedServicesBindingsPayload).toEqual({
            v: 2,
            bindingsByServiceId: {
                [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
            },
        });
        expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label)
            .toBe('Runs through Anthropic API key · Work');
        // "Runs through <account>": the account is the route's native source.
        expect(hook.getCurrent().routePresentation.applied).toMatchObject({ kind: 'native', sourceLabel: 'Anthropic API key · Work' });

        await hook.unmount();
    });

    it('applies the Team resource purpose default chosen on the Agent page', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const teamSelection = {
            source: 'team_resource',
            resourceId: 'resource-acme',
            deliveryMode: 'direct',
            disclosedMember: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'source-member' },
        } as const;
        publishLegacyTestPurposeBindings({ v: 1, bindings: [], teamResourceSelections: [{
            purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'primary' },
            teamId: 'team-acme', selection: teamSelection,
        }] });

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: { id: 'claude', connectedServices: null },
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    // A stale released default for the same Agent never wins.
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        expect(hook.getCurrent().connectedServicesBindingsPayload).toEqual({
            v: 2,
            bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: teamSelection },
        });

        await hook.unmount();
    });

    it('applies an installed Agent default through its selected routing identity', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const installedAgentId = 'acme.review/reviewer';
        publishLegacyTestPurposeBindings({ v: 1, bindings: [{
            purpose: { consumer: { pluginId: 'acme.review', localId: 'reviewer' }, purpose: 'primary' },
            target: { kind: 'account', account: { service: { pluginId: 'acme.review', localId: 'reviewer-service' }, accountId: 'reviewer' } },
        }] });
        profileState.current = {
            connectedAccountsV4: [
                v4Account({
                    pluginId: 'acme.review',
                    localId: 'reviewer-service',
                    accountId: 'reviewer',
                    email: 'reviewer@acme.test',
                    kind: 'token',
                    displayName: 'Reviewer',
                }),
            ],
            connectedAccountGroupsV4: [],
            connectedServiceCredentialRevisionsV1: [],
        };

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: installedAgentId,
                defaultAuthConsumer: { pluginId: 'acme.review', localId: 'reviewer' },
                connectedAccounts: NOVEL_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        expect(hook.getCurrent().connectedServicesBindingsPayload).toEqual({
            v: 2,
            bindingsByServiceId: {
                [NOVEL_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'reviewer' },
            },
        });

        await hook.unmount();
    });

    it.each(['owned', 'shared'] as const)('keeps the default pool on the chip and in the launch payload with a %s active member', async active => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        publishLegacyTestPurposeBindings({ v: 1, bindings: [{
            purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
            target: { kind: 'group', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'primary' },
        }] });

        profileState.current = {
            connectedAccountsV4: active === 'shared' ? [] : [
                v4Account({
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                    accountId: 'fresh-profile',
                    email: 'fresh@example.com',
                    kind: 'oauth',
                    displayName: 'Fresh',
                }),
            ],
            connectedAccountGroupsV4: [{
                v: 1,
                ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'primary' },
                incarnation: 'primary:1',
                displayName: 'Primary pool',
                policy: { v: 1, strategy: 'least_limited', autoSwitch: true, switchOn: { usageLimit: true, authExpired: true, accountChanged: false, refreshFailure: true } },
                activeConnectedAccountId: active === 'shared' ? null : 'fresh-profile',
                ...(active === 'shared' ? { activeTeamCredentialMemberKey: 'member-one' } : {}),
                generation: 1,
                runtimeStateRevision: 1,
                state: { status: 'ready' },
                createdAt: 0,
                updatedAt: 0,
                members: active === 'shared' ? [{
                    v: 1, teamCredential: { teamId: 'team-one', resourceId: 'share-one' }, memberKey: 'member-one',
                    enabled: true, priority: 100, state: {}, createdAt: 0, updatedAt: 0,
                }] : [
                    { v: 1, connectedAccountId: 'fresh-profile', priority: 100, enabled: true, state: {}, createdAt: 0, updatedAt: 0 },
                ],
            }],
            connectedServiceCredentialRevisionsV1: [],
        };

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: { id: 'codex', connectedServices: null },
                defaultAuthConsumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                connectedAccounts: [
                    { purpose: 'primary', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
                ],
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        expect(hook.getCurrent().connectedServicesBindingsPayload).toEqual({
            v: 2,
            bindingsByServiceId: {
                [CODEX_SERVICE_KEY]: {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'primary',
                },
            },
        });
        await waitForHomeGovernance(() => expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label)
            .toBe('Runs through Codex · Primary pool'));
        const chip = hook.getCurrent().connectedServicesAuthChip;
        if (!chip) throw new Error('Expected the New Session sign-in chip');
        const chipScreen = await renderScreen(<>{chip.render({
            chipStyle: () => null,
            iconColor: '#000',
            showLabel: true,
            textStyle: null,
            countTextStyle: null,
            chipAnchorRef: { current: null },
            popoverAnchorRef: { current: null },
            toggleCollapsedPopover: vi.fn(),
        })}</>);
        expect(chipScreen.getTextContent()).toContain('Runs through Codex · Primary pool');
        expect(chipScreen.findByTestId('new-session-connected-services-auth-chip')?.props.dataSet?.authSource).toBe('connected');
        await chipScreen.unmount();
        // "Runs through <account>": the account is the route's native source.
        expect(hook.getCurrent().routePresentation.applied).toMatchObject({ kind: 'native', sourceLabel: 'Codex · Primary pool' });
        const { SessionModelPicker } = await import('@/components/sessions/modelPicker/SessionModelPicker');
        const { SelectionList } = await import('@/components/ui/selectionList/SelectionList');
        const picker = await renderScreen(<SessionModelPicker
            agentTargetKey="agent:happier.agent.codex/codex"
            nativeModels={[{ value: 'gpt-6-luna', label: 'GPT 6 Luna' }]}
            providerGroups={[]}
            providerProjectionAuthoritative={false}
            selected={null}
            nativeSourceLabel={hook.getCurrent().nativeSourceLabel}
            onSelect={() => {}}
        />);
        expect(picker.findByType(SelectionList).props.rootStep.sections[0].title).toBe('Codex · Primary pool');

        await hook.unmount();
    });

    it('keeps a removed default group selected without advertising native sign-in', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        publishLegacyTestPurposeBindings({ v: 1, bindings: [{
            purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
            target: { kind: 'group', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'missing-group' },
        }] });

        profileState.current = {
            connectedAccountsV4: [
                v4Account({
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                    accountId: 'work',
                    email: 'work@example.com',
                    kind: 'oauth',
                    displayName: 'Work',
                }),
            ],
            connectedAccountGroupsV4: [],
            connectedServiceCredentialRevisionsV1: [],
        };

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: { id: 'codex', connectedServices: null },
                defaultAuthConsumer: { pluginId: 'happier.agent.codex', localId: 'codex' },
                connectedAccounts: [
                    { purpose: 'primary', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
                ],
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        expect(hook.getCurrent().connectedServicesBindingsPayload).toEqual({
            v: 2,
            bindingsByServiceId: {
                [CODEX_SERVICE_KEY]: {
                    source: 'connected',
                    selection: 'group',
                    groupId: 'missing-group',
                },
            },
        });
        expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label)
            .toBe('common.unavailable');
        expect(hook.getCurrent().nativeSourceLabel).toBe('common.unavailable');

        const popoverRenderer = requireCollapsedContentPopover(
            hook.getCurrent().connectedServicesAuthChip,
        ).renderContent;
        if (typeof popoverRenderer !== 'function') {
            throw new Error('Expected connected services popover content renderer');
        }
        const popover = popoverRenderer({
            requestClose: vi.fn(),
            maxHeight: 420,
        }) as React.ReactElement<{
            resolveOptionAvailability?: (params: { serviceId: string; optionId: string }) => { subtitle?: string };
        }>;

        expect(popover.props.resolveOptionAvailability?.({
            serviceId: CODEX_SERVICE_KEY,
            optionId: `connected-service:${encodeURIComponent(CODEX_SERVICE_KEY)}:native`,
        })).toEqual({
            subtitle: 'connectedServices.defaultAuth.warning.connected_group_unavailable',
        });

        await hook.unmount();
    });

    it('offers a NOVEL external plugin service from its projected declaration and emits the qualified spawn payload', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        profileState.current = {
            connectedAccountsV4: [
                v4Account({
                    pluginId: 'acme.review',
                    localId: 'reviewer-service',
                    accountId: 'reviewer',
                    email: 'reviewer@acme.test',
                    kind: 'token',
                    displayName: 'Reviewer',
                }),
            ],
            connectedAccountGroupsV4: [],
            connectedServiceCredentialRevisionsV1: [],
        };

        const setAgentOptionStateForCurrentAgent = vi.fn();

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                // An installed external Agent has no bundled core and no bundled
                // scalar service declaration — only the machine projection.
                agentCore: null,
                defaultAuthAgentId: 'acme.review/reviewer',
                defaultAuthConsumer: { pluginId: 'acme.review', localId: 'reviewer' },
                connectedAccounts: NOVEL_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: vi.fn() },
                setAgentOptionStateForCurrentAgent,
            }),
        );

        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));

        // Neutral/public presentation from the applied descriptor projection.
        expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label)
            .toBe(en.connectedServices.authChip.runsThroughOwnSignIn);

        const popoverRenderer = requireCollapsedContentPopover(
            hook.getCurrent().connectedServicesAuthChip,
        ).renderContent;
        if (typeof popoverRenderer !== 'function') {
            throw new Error('Expected connected services popover content renderer');
        }
        const popover = popoverRenderer({
            requestClose: vi.fn(),
            maxHeight: 420,
        }) as React.ReactElement<{ setBindingForService: (serviceId: string, binding: unknown) => void }>;

        await act(async () => {
            popover.props.setBindingForService(NOVEL_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'reviewer',
            });
        });

        expect(setAgentOptionStateForCurrentAgent).toHaveBeenCalledWith(
            'connectedServicesBindingsByServiceId',
            { [NOVEL_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'reviewer' } },
        );
        expect(hook.getCurrent().connectedServicesBindingsPayload).toEqual({
            v: 2,
            bindingsByServiceId: {
                [NOVEL_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'reviewer' },
            },
        });
        await waitForHomeGovernance(() => expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label)
            .toBe('Runs through Acme Reviewer Auth · Reviewer'));
        expect(hook.getCurrent().routePresentation).toEqual({
            applied: { kind: 'native', sourceLabel: 'Acme Reviewer Auth · Reviewer',
                authSource: 'connected', connectedCount: 1, modelId: null },
            pending: null,
        });

        await hook.unmount();
    });

    it('deep-links the picker settings action to the tapped service settings screen (UI-2)', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        const requestClose = vi.fn();
        const routerPush = vi.fn();

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: routerPush },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        const popoverRenderer = requireCollapsedContentPopover(
            hook.getCurrent().connectedServicesAuthChip,
        ).renderContent;
        if (typeof popoverRenderer !== 'function') {
            throw new Error('Expected connected services popover content renderer');
        }
        const popover = popoverRenderer({
            requestClose,
            maxHeight: 420,
        }) as React.ReactElement<{
            onOpenSettings: (serviceId: string) => void;
        }>;

        expect(typeof popover.props.onOpenSettings).toBe('function');
        act(() => {
            popover.props.onOpenSettings(CLAUDE_SERVICE_KEY);
        });

        // UI-2: the picker's settings action deep-links to the tapped service's
        // settings screen instead of discarding the serviceId.
        expect(routerPush).toHaveBeenCalledWith({
            pathname: '/(app)/settings/connected-services/connect',
            params: {
                service: CLAUDE_SERVICE_KEY,
            },
        });

        await hook.unmount();
    });

    it('routes oauth profiles that need reauth from the new-session popover to the reconnect flow', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        profileState.current = {
            connectedAccountsV4: [
                v4Account({
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                    accountId: 'happier',
                    email: 'happier@example.com',
                    kind: 'oauth',
                    displayName: 'Happier',
                    status: 'needs_reauth',
                }),
            ],
            connectedAccountGroupsV4: [],
            connectedServiceCredentialRevisionsV1: [],
        };
        const requestClose = vi.fn();
        const routerPush = vi.fn();

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                connectedAccounts: [
                    { purpose: 'primary', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
                ],
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: routerPush },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        const popoverRenderer = requireCollapsedContentPopover(
            hook.getCurrent().connectedServicesAuthChip,
        ).renderContent;
        if (typeof popoverRenderer !== 'function') {
            throw new Error('Expected connected services popover content renderer');
        }
        const popover = popoverRenderer({
            requestClose,
            maxHeight: 420,
        }) as React.ReactElement<{
            onReconnectProfile?: (serviceId: string, profileId: string) => void;
        }>;

        expect(typeof popover.props.onReconnectProfile).toBe('function');
        act(() => {
            popover.props.onReconnectProfile?.(CODEX_SERVICE_KEY, 'happier');
        });

        expect(requestClose).not.toHaveBeenCalled();
        expect(routerPush).toHaveBeenCalledWith({
            pathname: '/(app)/settings/connected-services/account',
            params: {
                pluginId: 'happier.agent.codex',
                localId: 'openai-codex',
                accountId: 'happier',
            },
        });

        await hook.unmount();
    });

    it('routes token profiles that need reauth from the new-session popover to the profile action surface', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');

        profileState.current = {
            connectedAccountsV4: [
                v4Account({
                    pluginId: 'happier.agent.claude',
                    localId: 'anthropic',
                    accountId: 'work@example.com',
                    email: 'work@example.com',
                    kind: 'token',
                    displayName: 'Work',
                    status: 'needs_reauth',
                }),
            ],
            connectedAccountGroupsV4: [],
            connectedServiceCredentialRevisionsV1: [],
        };
        const requestClose = vi.fn();
        const routerPush = vi.fn();

        const hook = await renderHook(() =>
            useNewSessionConnectedServices({
                agentCore: null,
                defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                agentOptionState: null,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                targetServerId: activeHomeId,
                router: { push: routerPush },
                setAgentOptionStateForCurrentAgent: vi.fn(),
            }),
        );

        const popoverRenderer = requireCollapsedContentPopover(
            hook.getCurrent().connectedServicesAuthChip,
        ).renderContent;
        if (typeof popoverRenderer !== 'function') {
            throw new Error('Expected connected services popover content renderer');
        }
        const popover = popoverRenderer({
            requestClose,
            maxHeight: 420,
        }) as React.ReactElement<{
            onReconnectProfile?: (serviceId: string, profileId: string) => void;
        }>;

        expect(typeof popover.props.onReconnectProfile).toBe('function');
        act(() => {
            popover.props.onReconnectProfile?.(CLAUDE_SERVICE_KEY, 'work@example.com');
        });

        expect(requestClose).not.toHaveBeenCalled();
        expect(routerPush).toHaveBeenCalledWith({
            pathname: '/(app)/settings/connected-services/account',
            params: {
                pluginId: 'happier.agent.claude',
                localId: 'anthropic',
                accountId: 'work@example.com',
            },
        });

        await hook.unmount();
    });

    it('names the selected Team credential in the Actions summary', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const selection = { source: 'team_resource' as const, resourceId: 'resource-muse', deliveryMode: 'brokered' as const };
        const resource = {
            id: 'resource-muse', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'Muse Code' }, recipientEnvelope: null, legacyPlaintext: true } satisfies PrivateLabelReadV1, sourceOwnerDisplayName: null, resourceRevision: 1,
            readiness: { kind: 'available' as const }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
            sessionUsePolicy: 'personal_allowed' as const, providerModels: [], connectedServiceSelections: [selection],
            sourcePresentation: { kind: 'connected_service' as const, service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } },
        };
        const hook = await renderHook(() => useNewSessionConnectedServices({
            agentCore: null, defaultAuthAgentId: 'claude',
            defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            agentOptionState: { [CONNECTED_SERVICES_BINDINGS_KEY]: { [CLAUDE_SERVICE_KEY]: selection } },
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
            teamCredentialResources: [resource], teamCredentialDisplayNames: { [resource.id]: 'Muse Code' }, teamNameById: { 'team-1': 'Engineering' },
            router: { push: vi.fn() }, setAgentOptionStateForCurrentAgent: vi.fn(),
        }));
        await waitForHomeGovernance(() => expect(requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label)
            .toContain('Muse Code'));
        await hook.unmount();
    });

    it('shows the account the start will use: the pick, then the Preset, then the default', async () => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const purpose = { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'primary' };
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const own = { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' };
        publishLegacyTestPurposeBindings({ v: 1, bindings: [{ purpose, target: { kind: 'account', account: { service, accountId: 'work' } } }] });
        const selection = { source: 'team_resource' as const, resourceId: 'studio', deliveryMode: 'brokered' as const };
        const studio = {
            id: 'studio', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'Studio key' }, recipientEnvelope: null, legacyPlaintext: true } satisfies PrivateLabelReadV1, sourceOwnerDisplayName: null, resourceRevision: 1,
            readiness: { kind: 'available' as const }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
            sessionUsePolicy: 'personal_allowed' as const, providerModels: [], connectedServiceSelections: [selection],
            sourcePresentation: { kind: 'connected_service' as const, service },
        };
        const team = [{ purpose, choice: { account: 'team' as const, resourceId: 'studio' } }];
        type Case = { setup?: typeof team; shared: boolean; picked: boolean };
        const hook = await renderHook((props: Case) => useNewSessionConnectedServices({
            agentCore: { id: 'claude', connectedServices: null }, defaultAuthAgentId: 'claude',
            defaultAuthConsumer: purpose.consumer, connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            agentTarget: { kind: 'agent', identity: purpose.consumer }, nativeAgentTargetKey: 'claude',
            agentOptionState: props.picked ? { [CONNECTED_SERVICES_BINDINGS_KEY]: { [CLAUDE_SERVICE_KEY]: own } } : null,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, targetServerId: activeHomeId,
            ...(props.setup ? { setupConnectedAccounts: props.setup } : {}), teamCredentialResourcesCurrent: true,
            teamCredentialResources: props.shared ? [studio] : [], teamCredentialDisplayNames: { studio: 'Studio key' }, teamNameById: { 'team-1': 'Harbor Studio' },
            router: { push: vi.fn() }, setAgentOptionStateForCurrentAgent: vi.fn(),
        }), { initialProps: { shared: true, picked: false } as Case });
        await waitForHomeGovernance(() => expect(hook.getCurrent().connectedAccountDefaultsStatus).toBe('ready'));
        const shown = () => ({ label: requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).label,
            used: hook.getCurrent().connectedServicesBindingsPayload?.bindingsByServiceId[CLAUDE_SERVICE_KEY] });
        expect(shown()).toEqual({ label: expect.stringContaining('Work'), used: own });
        // The details of the start say the same account and who chose it; only a person's own account has limits to show.
        const usageRef = { service, accountId: 'work' };
        expect(hook.getCurrent().startAccount).toEqual({ value: expect.stringContaining('Work'), source: 'member', usageRef });

        await hook.rerender({ setup: team, shared: true, picked: false });
        expect(shown()).toEqual({ label: expect.stringContaining('Studio key'), used: selection });
        expect(hook.getCurrent().startAccount).toEqual({ value: expect.stringContaining('Studio key'), source: 'preset' });

        await hook.rerender({ setup: team, shared: false, picked: false });
        expect(shown()).toEqual({ label: expect.stringContaining('common.unavailable'), used: undefined });
        expect(hook.getCurrent().startAccount).toBeNull();

        await hook.rerender({ setup: team, shared: true, picked: true });
        expect(shown()).toEqual({ label: expect.stringContaining('Work'), used: own });
        expect(hook.getCurrent().startAccount).toEqual({ value: expect.stringContaining('Work'), source: 'request', usageRef });
        expect(hook.getCurrent().authoredConnectedServices?.bindingsByServiceId).toEqual({ [CLAUDE_SERVICE_KEY]: own });
        await hook.unmount();
    });

    it.each(['available', 'limit_reached'] as const)('applies a direct Team account at the press, with the Team visibility it requires (%s)', async (readinessKind) => {
        const { useNewSessionConnectedServices } = await import('./useNewSessionConnectedServices');
        const setAgentOptionStateForCurrentAgent = vi.fn();
        const applyTeamCredentialPolicy = vi.fn();
        const selection = {
            source: 'team_resource' as const,
            resourceId: 'resource-1',
            deliveryMode: 'direct' as const,
            disclosedMember: {
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
                accountId: 'shared-account',
            },
        };
        const resource = {
            id: 'resource-1', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'Shared Claude' }, recipientEnvelope: null, legacyPlaintext: true } satisfies PrivateLabelReadV1, sourceOwnerDisplayName: null, resourceRevision: 4,
            readiness: readinessKind === 'available' ? { kind: 'available' as const }
                : { kind: 'limit_reached' as const, metric: 'inference_requests' as const, resetsAtUtc: '2026-11-18T00:00:00Z' }, recoveryAction: null,
            deliveryMode: 'direct' as const, mayBroker: false, mayReceiveDirect: true,
            directMaterialState: 'current' as const,
            sessionUsePolicy: 'team_visibility_required' as const,
            providerModels: [], connectedServiceSelections: [selection],
            sourcePresentation: {
                kind: 'connected_service' as const,
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
            },
        };
        const hook = await renderHook(() => useNewSessionConnectedServices({
            agentCore: null,
            defaultAuthAgentId: 'claude',
                defaultAuthConsumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            agentOptionState: null,
            settings: {
                                connectedServicesDefaultProfileByServiceId: {},
            },
            targetServerId: 'server-1',
            teamCredentialResources: [resource],
            teamNameById: { 'team-1': 'Acme' },
            router: { push: vi.fn() },
            setAgentOptionStateForCurrentAgent, applyTeamCredentialPolicy,
        }));
        const renderContent = requireCollapsedContentPopover(hook.getCurrent().connectedServicesAuthChip).renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected connected services popover content renderer');
        const popover = renderContent({ requestClose: vi.fn(), maxHeight: 420 }) as React.ReactElement<{
            setBindingForService: (serviceId: string, binding: typeof selection) => Promise<void> | void;
        }>;

        await act(async () => {
            await popover.props.setBindingForService(CLAUDE_SERVICE_KEY, selection);
        });

        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(applyTeamCredentialPolicy).toHaveBeenCalledExactlyOnceWith(resource);
        expect(setAgentOptionStateForCurrentAgent).toHaveBeenCalledOnce();
        expect(setAgentOptionStateForCurrentAgent).toHaveBeenCalledWith(
            'connectedServicesBindingsByServiceId',
            { [CLAUDE_SERVICE_KEY]: selection },
        );
        await hook.unmount();
    });

});
