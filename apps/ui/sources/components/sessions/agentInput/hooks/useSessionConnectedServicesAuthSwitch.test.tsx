import { createDeferred, renderHook as renderBaseHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { SessionModelSourceBrowseHandoffContext, type SessionModelSourceBrowseHandoff } from '@/components/sessions/modelPicker/SessionModelSourceBrowseHandoff';
import * as React from 'react';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { t, type TranslationKey } from '@/text';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { createRpcCallError, MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, ConnectedServicePoolSelectionGetResponseV1Schema } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { SESSION_AGENT_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { MultiProviderPoolPinV1Schema } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import type { SessionConnectedServiceAuthSwitchOption } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import type { SessionConnectedServiceAuthSwitchErrorCode } from '@/sync/ops/connectedServices/sessionAuthSwitch';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { RenderHookOptions } from '@/dev/testkit/hooks/renderHook';
import { storage } from '@/sync/domains/state/storageStore';
import type { IModal } from '@/modal';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createServedHomeAccountToken, installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { deriveSessionIntentionalRestartSignals, type SessionIntentionalRestartSourceEvent } from './sessionIntentionalRestartSignal';
import {
    CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS,
    CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES} from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import {
    AccountProfileSchema} from '@happier-dev/protocol/account/profile';
import {
    type PluginProjectedAgentConnectedAccountPurposeV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { act } from 'react-test-renderer';
import {
    createConnectedAccountDescriptorProjectionLoadingState,
    type ConnectedAccountDescriptorProjectionState,
} from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { applyConnectedAccountCatalogSnapshot } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { SelectionList } from '@/components/ui/selectionList';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { buildNewSessionConnectedServicesSelectionListModel, createConnectedServiceOptionId, foldUnavailableSelectionRows, type ConnectedServicesSelectionOptionAvailability } from '@/components/sessions/new/components/buildNewSessionConnectedServicesSelectionListModel';

const useFeatureEnabledMock = vi.hoisted(() => vi.fn());
const setSessionConnectedServiceAuthBindingMock = vi.hoisted(() => vi.fn());
const modalAlertMock = vi.hoisted(() => vi.fn());
const modalConfirmMock = vi.hoisted(() => vi.fn());
const routerPushMock = vi.hoisted(() => vi.fn());
const modalShowMock = vi.hoisted(() => vi.fn((_config: Parameters<IModal['show']>[0]) => 'connect-sheet'));
const authOptionsRpc = vi.fn<(params: ServerScopedMachineRpcParams<unknown>) => Promise<unknown>>();
const poolSelectionRpc = vi.fn<(params: ServerScopedMachineRpcParams<unknown>) => Promise<unknown>>();

function expectConnectSheet(service: { pluginId: string; localId: string }, accountId?: string) {
    expect(modalShowMock).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({
        request: { scope: null, service, intent: 'link', ...(accountId ? { intent: 'reconnect', account: { service, accountId } } : {}) },
    }) }));
}


// The draft repository imports Sync before file setup; install its external
// Socket boundary before those imports through the canonical harness.
vi.mock('socket.io-client', async (importOriginal) => (
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal)
));

vi.mock('@/components/ui/popover/Popover', async (importOriginal) => (
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal)
));

// Canonical qualified Connected Account service keys used across this suite.
const CLAUDE_SERVICE_KEY = 'happier.agent.claude/anthropic';
const CODEX_SERVICE_KEY = 'happier.agent.codex/openai-codex';
const GEMINI_SERVICE_KEY = 'happier.agent.gemini/gemini-account';
const OPENAI_SERVICE_KEY = 'happier.voice.openai/openai';
// Novel external plugin service: no bundled enum member, no generated legacy
// mapping, no built-in Agent identity.
const NOVEL_SERVICE_KEY = 'acme.review/reviewer-service';

const profileState = vi.hoisted(() => ({
    current: {
        connectedAccountsV4: [] as Array<Record<string, unknown>>,
        connectedAccountGroupsV4: [] as Array<Record<string, unknown>>,
        connectedServiceCredentialRevisionsV1: [] as Array<Record<string, unknown>>,
    },
}));

installDisconnectedServerSocketBoundary();
const initialStorage = storage.getState();

async function renderHook<Value, Props = void>(
    useValue: (props: Props) => Value,
    options?: Partial<RenderHookOptions<Props>>,
) {
    storage.setState({
        profileScope: { serverId: 'server-1', accountId: 'account-a' },
        profile: AccountProfileSchema.parse({ ...profileDefaults, id: 'account-a', ...profileState.current }),
    });
    return renderBaseHook<Value, Props>(useValue, options);
}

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

const authSwitchConnectedAccountProjection = {
    scopeKey: 'auth-switch-test',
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
        id: 'openai',
        serviceId: 'openai',
        pluginId: 'happier.voice.openai',
        provenance: 'first_party',
        sourceKind: 'bundled',
        title: 'OpenAI API key',
        authentication: {
            defaultModeId: 'api-key',
            modes: [{
                id: 'api-key',
                kind: 'manual',
                outcomeReconciliation: 'none',
                fields: [{
                    id: 'token',
                    title: 'OpenAI API key',
                    schema: { type: 'string', minLength: 1 },
                    secret: true,
                }],
            }],
        },
        capabilities: [],
        availability: { state: 'available', reason: 'resolved' },
        diagnostics: [],
    }, {
        // Public descriptor for the novel external plugin service: the exact
        // machine-published presentation used by every neutral/public surface.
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

const CLAUDE_CONNECTED_ACCOUNTS = [
    {
        purpose: 'primary',
        service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
    },
    {
        purpose: 'primary',
        service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
    },
] satisfies readonly PluginProjectedAgentConnectedAccountPurposeV2[];
const CODEX_CONNECTED_ACCOUNTS = [
    {
        purpose: 'primary',
        service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
    },
    {
        purpose: 'model_upstream',
        service: { pluginId: 'happier.voice.openai', localId: 'openai' },
    },
] satisfies readonly PluginProjectedAgentConnectedAccountPurposeV2[];
const CLAUDE_SUBSCRIPTION_SERVICE_KEY = 'happier.agent.claude/claude-subscription';
const GEMINI_CONNECTED_ACCOUNTS = [{
    purpose: 'primary',
    service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' },
}] satisfies readonly PluginProjectedAgentConnectedAccountPurposeV2[];
const NOVEL_CONNECTED_ACCOUNTS = [{
    purpose: 'primary',
    service: { pluginId: 'acme.review', localId: 'reviewer-service' },
}] satisfies readonly PluginProjectedAgentConnectedAccountPurposeV2[];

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

function seedCodexProfile(): void {
    profileState.current = {
        connectedAccountsV4: [
            v4Account({
                pluginId: 'happier.agent.codex',
                localId: 'openai-codex',
                accountId: 'happier',
                email: 'happier@example.com',
                kind: 'oauth',
                displayName: 'Happier',
            }),
            v4Account({
                pluginId: 'happier.voice.openai',
                localId: 'openai',
                accountId: 'api',
                email: 'api@example.com',
                kind: 'token',
                displayName: 'API',
            }),
        ],
        connectedAccountGroupsV4: [],
        connectedServiceCredentialRevisionsV1: [],
    };
}

function seedNovelProfile(): void {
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
}

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

// Mock factories must import the leaf testkit mock modules, never the full
// `@/dev/testkit` barrel: the barrel's own evaluation transitively imports
// product modules (e.g. `@/text` via the Agent catalog fixtures), so awaiting
// the barrel inside a factory that is itself invoked during that evaluation
// deadlocks module evaluation and the runner collects no tests.
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        router: { push: routerPushMock },
    }).module;
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (...args: unknown[]) => useFeatureEnabledMock(...args),
}));

// Leaf import, not the barrel — see the factory-deadlock note above.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            show: modalShowMock,
            alert: (...args) => modalAlertMock(...args),
            confirm: (...args) => modalConfirmMock(...args),
        },
    }).module;
});

// Leaf import, not the barrel — see the factory-deadlock note above.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { en } = await import('@/text/translations/en');
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) => {
            if (key === 'errors.errorWithCode') {
                return `${String(params?.message)} (${String(params?.code)})`;
            }
            if (key === 'connectedServices.authChip.connectedCountLabel') {
                return `Auth: ${String(params?.count ?? '')}`;
            }
            if (key === 'connectedServices.authChip.popoverDescription') {
                return en.connectedServices.authChip.popoverDescription({ agent: String(params?.agent) });
            }
            if (key === 'connectedServicesCollection.accountLabelNumbered') return `${String(params?.service)} account ${String(params?.number)}`;
            if (key === 'connectedServices.purposeTargets.ownSignIn') return `${String(params?.agent)}’s own sign-in`;
            if (key === 'connectedServices.authSwitch.status.restarting') {
                return 'Restarting session';
            }
            if (key === 'usage.board.plans.cellLeft') return `${key}:${String(params?.percent)}`;
            if (key === 'connectedServices.authSwitch.status.partialApplicationServiceFailed') {
                return `${String(params?.service ?? '')} auth failed`;
            }
            if (key === 'connectedServices.authSwitch.status.partialApplicationServiceNotApplied') {
                return `${String(params?.service ?? '')} auth not applied`;
            }
            if (key === 'connectedServices.diagnostics.body.provider_session_state_unavailable_for_resume') {
                return params ? `${key}:${JSON.stringify(params)}` : key;
            }
            return key;
        },
    });
});

vi.mock('@/components/ui/rendering/normalizeNodeForView', () => ({
    normalizeNodeForView: (node: unknown) => node,
}));

vi.mock('@/components/sessions/agentInput/components/AgentInputChipLabel', () => ({
    AgentInputChipLabel: 'AgentInputChipLabel',
}));

// Load the canonical runtime once, after its transport boundaries are installed.
// Cold source-module compilation is file setup, not a per-test lifecycle hook.
await loadSyncSingletonForTests();

const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
function observePickerRpc() {
    const original = machineRpc.machineRpcWithServerScope;
    return vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(params: ServerScopedMachineRpcParams<A, R>) => {
        const reply = params.method === RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS ? authOptionsRpc
            : params.method === CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD ? poolSelectionRpc : null;
        if (!reply) return original<R, A>(params);
        params.onIssued?.();
        return await reply(params) as R;
    });
}

const { useSessionConnectedServicesAuthSwitch: useAuthSwitch } = await import('./useSessionConnectedServicesAuthSwitch');
type AuthSwitchParams = Parameters<typeof useAuthSwitch>[0];
const routingReadFailure = vi.hoisted(() => ({ current: null as Error | null }));
const routingReadGate = vi.hoisted(() => ({ current: null as Promise<void> | null }));
type RoutingOption = Awaited<ReturnType<AuthSwitchParams['readRoutingOptions']>>[number];

function useSessionConnectedServicesAuthSwitch(params: Omit<AuthSwitchParams, 'readRoutingOptions' | 'applyBinding'> & { applyBinding: typeof setSessionConnectedServiceAuthBindingMock }) {
    return useAuthSwitch({
        ...params,
        // The Home/daemon boundary supplies the switch operands. This fixture
        // exercises picker behavior with the same accounts used in the UI scenario.
        readRoutingOptions: async () => {
            await routingReadGate.current;
            if (routingReadFailure.current) throw routingReadFailure.current;
            const agentId = params.agentId;
            if (!agentId) return [];
            const profile = AccountProfileSchema.parse({ ...profileDefaults, id: 'account-a', ...profileState.current });
            const serviceIds = [...new Set(params.connectedAccounts.map(item => buildQualifiedPluginContributionKey(item.service)))];
            const current = {
                ...Object.fromEntries(serviceIds.map(service => [service, { source: 'native' as const }])),
                ...readSessionConnectedServiceBindings({ metadata: params.sessionMetadata, agentId })?.bindingsByServiceId,
            };
            const options: RoutingOption[] = [];
            const add = (service: string, binding: NonNullable<RoutingOption['bindings']['bindingsByServiceId']>[string],
                operands: Partial<RoutingOption> = {}) => {
                options.push({ agentId, selectedServiceId: service, bindings: {
                    v: 2, bindingsByServiceId: { ...current, [service]: binding },
                }, ...operands });
            };
            for (const service of serviceIds) add(service, { source: 'native' });
            for (const account of profile.connectedAccountsV4) {
                add(buildQualifiedPluginContributionKey(account.ref.service), {
                    source: 'connected', selection: 'profile', profileId: account.ref.accountId,
                });
            }
            for (const group of profile.connectedAccountGroupsV4) {
                const service = buildQualifiedPluginContributionKey(group.ref.service);
                add(service, { source: 'connected', selection: 'group', groupId: group.ref.groupId }, {
                    expectedGroupGenerationByServiceId: { [service]: group.generation },
                });
            }
            for (const resource of params.teamCredentialResources ?? []) {
                if (resource.sourcePresentation?.kind !== 'connected_service') continue;
                const service = buildQualifiedPluginContributionKey(resource.sourcePresentation.service);
                for (const selection of resource.connectedServiceSelections) {
                    const declaration = params.connectedAccounts.find(item => buildQualifiedPluginContributionKey(item.service) === service);
                    const slot = params.agentIdentity && declaration ? { kind: 'connected_service_purpose' as const,
                        purpose: { consumer: params.agentIdentity, purpose: declaration.purpose } } : undefined;
                    add(service, selection, slot ? {
                        teamCredentialBindings: [{ v: 1, slot, resourceId: resource.id,
                            expectedResourceRevision: resource.resourceRevision, deliveryMode: selection.deliveryMode }],
                        previousTeamCredentialBindings: [{ v: 1, slot, resourceId: null }],
                        ...(resource.teamId !== null && resource.sessionUsePolicy === 'team_visibility_required' ? {
                            teamVisibilityGrantConsent: { teamId: resource.teamId },
                        } : {}),
                    } : {});
                }
            }
            return options;
        },
        applyBinding: ({ routing: { selectedServiceId: _selectedServiceId, ...routing }, ...target }) =>
            params.applyBinding({ ...target, ...routing }),
    });
}

type PopoverConnectedBinding = {
    source: 'connected';
    selection: 'profile' | 'group';
    profileId?: string;
    groupId?: string;
};
type PopoverTeamResourceBinding = {
    source: 'team_resource';
    resourceId: string;
    deliveryMode: 'brokered' | 'direct';
    disclosedMember: {
        service: { pluginId: string; localId: string };
        accountId: string;
    };
};
type PopoverBinding = PopoverConnectedBinding | PopoverTeamResourceBinding | { source: 'native' };
type PopoverContentProps = {
    bindingsByServiceId: Readonly<Record<string, PopoverBinding | undefined>>;
    /** Exactly the services the current Agent declaration lets the picker offer. */
    supportedServiceIds: ReadonlyArray<string>;
    resolveOptionAvailability: (params: {
        serviceId: string;
        binding: import('@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings').ConnectedServicesServiceBinding;
    }) => ConnectedServicesSelectionOptionAvailability;
    setBindingForService: (serviceId: string, binding: PopoverBinding) => void;
    teamCredentialResources?: readonly unknown[];
    teamNameById?: Readonly<Record<string, string>>;
};

type AuthSwitchHookLike = {
    getCurrent: () => {
        connectedServicesAuthChip: import('@/components/sessions/agentInput/agentInputContracts').AgentInputExtraActionChip | null;
    };
};

function renderChipPopover(
    hook: AuthSwitchHookLike,
    maxHeight = 320,
): PopoverContentProps {
    const renderContent = hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.renderContent;
    expect(typeof renderContent).toBe('function');
    if (typeof renderContent !== 'function') throw new Error('Expected renderContent');
    const content = renderContent({ requestClose: vi.fn(), maxHeight }) as { props: PopoverContentProps };
    return content.props;
}

describe('useSessionConnectedServicesAuthSwitch', () => {
    it.each([false, true])('keeps the incumbent payer until the exclusive switch takes effect (legacy dual bindings: %s)', async (legacyDual) => {
        const key = { source: 'connected', selection: 'profile', profileId: 'old-key' } as const;
        const chat = { source: 'connected', selection: 'profile', profileId: 'chat' } as const;
        const next: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
            [OPENAI_SERVICE_KEY]: { source: 'native' }, [CODEX_SERVICE_KEY]: chat,
        } };
        const before: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
            [OPENAI_SERVICE_KEY]: key, ...(legacyDual ? { [CODEX_SERVICE_KEY]: chat } : {}),
        } };
        const reply = createDeferred<{ ok: true; action: 'restart_requested'; normalizedBindings: ConnectedServiceBindingsV2 }>();
        const applyBinding = vi.fn(() => reply.promise);
        type Props = Readonly<{
            connectedServices: ConnectedServiceBindingsV2;
            events: readonly SessionIntentionalRestartSourceEvent[];
        }>;
        const initialProps: Props = { connectedServices: before, events: [] };
        const hook = await renderHook((props: Props) => useAuthSwitch({
            sessionId: 'exclusive-switch', agentId: 'codex', machineId: 'machine-1', sessionActive: true,
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS.map(account => ({ ...account, exclusiveGroup: 'model_upstream' })),
            sessionMetadata: { connectedServices: props.connectedServices }, applyBinding,
            intentionalRestartSourceEvents: props.events,
            readRoutingOptions: async () => [{ agentId: 'codex', selectedServiceId: CODEX_SERVICE_KEY, bindings: next }],
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
        }), { initialProps });
        try {
            await act(async () => { renderChipPopover(hook).setBindingForService(CODEX_SERVICE_KEY, chat); });
            expect(applyBinding).toHaveBeenCalledOnce();
            const shown = renderChipPopover(hook).bindingsByServiceId;
            expect(shown[CODEX_SERVICE_KEY]).not.toEqual(chat);
            if (!legacyDual) expect(shown[OPENAI_SERVICE_KEY]).toEqual(key);
            await act(async () => { reply.resolve({ ok: true, action: 'restart_requested', normalizedBindings: next }); });
            expect(renderChipPopover(hook).bindingsByServiceId[CODEX_SERVICE_KEY]).not.toEqual(chat);
            await hook.rerender({ connectedServices: next, events: [] });
            expect(renderChipPopover(hook).bindingsByServiceId[CODEX_SERVICE_KEY]).not.toEqual(chat);
            await hook.rerender({ connectedServices: next, events: [{ createdAtMs: Date.now() + 1, event: {
                type: 'connected-service-account-switch', serviceId: OPENAI_SERVICE_KEY, groupId: null,
                fromProfileId: 'old-key', toProfileId: null, reason: 'manual',
            } }] });
            expect(renderChipPopover(hook).bindingsByServiceId).toMatchObject(next.bindingsByServiceId);
        } finally { await hook.unmount(); }
    });

    it.each([[true, false], [false, false], [true, true]])('names the retained Gateway Account while the model picker is closed (Account present: %s, matching names: %s)', async (present, matchingNames) => {
        profileState.current.connectedAccountsV4 = present ? [v4Account({ pluginId: 'happier.agent.codex', localId: 'openai-codex',
            accountId: 'work', displayName: 'Work account', ...(matchingNames ? { email: 'work@example.com' } : {}) }),
            ...(matchingNames ? [v4Account({ pluginId: 'happier.agent.codex', localId: 'openai-codex',
                accountId: 'personal', displayName: 'Work account', email: 'personal@example.com' })] : [])] : [];
        const source = matchingNames ? 'Gateway · Work account · work@example.com' : 'Gateway · Work account';
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const selected = { agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('gateway'), modelId: 'same-model' };
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            sessionId: 'retained-route', agentId: 'codex', machineId: null,
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS, sessionMetadata: {}, applyBinding: setSessionConnectedServiceAuthBindingMock,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
            route: { phase: 'running', selection: selected, reportedSelection: selected,
                appliedProviderSource: { connectionId: 'gateway', providerName: 'Gateway', connectionName: 'Gateway',
                    connectionRole: 'default', connectionDisplayNameMode: 'automatic' },
                appliedConnectedAccountBindings: [{ purpose: { consumer: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                    purpose: 'model-inference' }, target: { kind: 'account', account: { service, accountId: 'work' } } }],
            },
        }));
        try {
            expect(hook.getCurrent().routePresentation?.reported).toMatchObject(present
                ? { kind: 'provider', sourceLabel: source } : { kind: 'unknown' });
            expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label).toBe(present
                ? t('connectedServices.authChip.runsThrough', { source }) : t('common.unavailable'));
        } finally { await hook.unmount(); }
    });

    it('names an unnamed account as New Session does, by its place in the whole list', async () => {
        const service = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' };
        profileState.current.connectedAccountsV4 = [v4Account({ ...service, accountId: 'vercel-named', displayName: 'Studio' }),
            v4Account({ ...service, accountId: 'vercel-first' }), v4Account({ ...service, accountId: 'vercel-work' })];
        const purpose = { consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' }, purpose: 'model-inference' };
        const selection = { source: 'connected_account' as const, agentTargetKey: 'agent:happier.agent.codex/codex',
            modelId: 'anthropic/claude-sonnet-4.6', purpose, endpointTemplateId: 'vercel-anthropic' };
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            sessionId: 'unnamed-account', agentId: 'codex', machineId: null,
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS, sessionMetadata: {}, applyBinding: setSessionConnectedServiceAuthBindingMock,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
            route: { phase: 'running', selection, appliedSelection: selection,
                appliedConnectedAccountBindings: [{ purpose, target: { kind: 'account', account: { service, accountId: 'vercel-work' } } }] },
        }));
        try {
            // The same literal as New Session's `account-provider-picked` case; the service itself is titled "Vercel account".
            expect(hook.getCurrent().routePresentation?.applied).toMatchObject({ kind: 'provider', sourceLabel: 'Vercel account account 2' });
        } finally { await hook.unmount(); }
    });

    beforeEach(() => {
        installConnectedAccountDescriptorProjection(authSwitchConnectedAccountProjection);
        useFeatureEnabledMock.mockReset();
        useFeatureEnabledMock.mockReturnValue(true);
        setSessionConnectedServiceAuthBindingMock.mockReset();
        setSessionConnectedServiceAuthBindingMock.mockResolvedValue({ ok: true, action: 'restart_requested' });
        modalAlertMock.mockReset();
        modalConfirmMock.mockReset();
        modalConfirmMock.mockResolvedValue(true);
        routerPushMock.mockClear();
        modalShowMock.mockClear();
        seedClaudeProfile();
    });

    afterEach(() => {
        standardCleanup();
        storage.setState(initialStorage, true);
        installConnectedAccountDescriptorProjection(
            createConnectedAccountDescriptorProjectionLoadingState('auth-switch-test-cleanup'),
        );
    });

    it.each(['ready', 'retry', 'timeout', 'empty', 'lagging profile', 'removed account', 'pinned legs', 'pinned Session retarget', 'provider model'] as const)('renders the Muse route options with %s', async (scenario) => {
        const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
        const serviceId = buildQualifiedPluginContributionKey(service);
        const consumer = { pluginId: service.pluginId, localId: 'muse' };
        const purpose = 'muse-native';
        const agentTargetKey = 'agent:happier.agent.muse/muse';
        const providerModel = { source: 'connected_account' as const, agentTargetKey, modelId: 'provider-only',
            purpose: { consumer: { pluginId: 'happier.provider.muse', localId: 'muse' }, purpose: 'model-inference' },
            endpointTemplateId: 'connected-responses' };
        const browse = vi.fn<SessionModelSourceBrowseHandoff['browse']>();
        const requestClose = vi.fn();
        const failedBinding = { source: 'connected', selection: 'profile', profileId: 'rejected-key' } as const;
        const healthyBinding = { source: 'connected', selection: 'profile', profileId: 'healthy-subscription' } as const;
        const options = [failedBinding, healthyBinding].map(binding => ({
            label: binding === failedBinding ? 'Muse API key' : 'Muse subscription',
            routing: {
                agentId: 'muse', selectedServiceId: serviceId, bindings: { v: 2, bindingsByServiceId: { [serviceId]: binding } },
                previousTeamCredentialBindings: [{ v: 1, slot: { kind: 'connected_service_purpose', purpose: { consumer, purpose } }, resourceId: null }],
                teamCredentialBindings: [{ v: 1, slot: { kind: 'connected_service_purpose', purpose: { consumer, purpose } }, resourceId: null }],
            },
        } satisfies SessionConnectedServiceAuthSwitchOption));
        const profile = AccountProfileSchema.parse({ ...profileDefaults, id: 'account-a', connectedAccountsV4: scenario === 'ready' || scenario === 'retry' || scenario === 'pinned legs' || scenario === 'provider model' ? [{
            ...v4Account({ ...service, accountId: healthyBinding.profileId, displayName: 'Muse subscription', kind: 'oauth' }),
            configurationReady: false, accessMode: 'subscription',
        }] : [], connectedAccountGroupsV4: scenario === 'pinned legs' || scenario === 'provider model' ? [{
            v: 1, ref: { service, groupId: 'backup' }, incarnation: 'backup:1', displayName: 'Backup Pool',
            policy: {}, activeConnectedAccountId: healthyBinding.profileId,
            generation: 1, runtimeStateRevision: 1, state: {},
            createdAt: 0, updatedAt: 0,
            members: [{ v: 1, connectedAccountId: healthyBinding.profileId, priority: 1, enabled: true, state: {}, createdAt: 0, updatedAt: 0 }],
        }] : [] });
        const reply = createDeferred<unknown>();
        const nextReply = createDeferred<unknown>();
        authOptionsRpc.mockReset().mockReturnValueOnce(reply.promise).mockResolvedValue({ ok: true, options });
        if (scenario === 'pinned Session retarget') authOptionsRpc.mockReturnValueOnce(nextReply.promise);
        poolSelectionRpc.mockReset().mockResolvedValue({ status: 'unavailable' });
        const pin = MultiProviderPoolPinV1Schema.parse({ v: 1, activeLegIndex: 0, pool: {
            id: 'muse-pool', label: 'Pinned plan', models: [], legs: ['current', 'work', 'current', 'backup'].map(groupId => ({ group: { service, groupId } })),
        } });
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, agentSwitching: { enabled: true } } } });
        const sessionId = 'muse-route-picker';
        const nextSessionId = 'muse-next-route-picker';
        const pinned = scenario === 'pinned legs' || scenario === 'pinned Session retarget';
        const source = createSessionFixture({ id: sessionId, active: true, metadata: { machineId: 'machine-1', flavor: 'muse', host: 'test', path: '/test' } });
        const transition = vi.fn((_input: unknown) => ({ type: 'accepted', localId: 'muse-pool-transition' }));
        const host = { serverUrl: 'https://muse-route-picker.test', serverIdentityId: 'srv_muse_route_picker_home', accountId: 'account-a' };
        const transitions = scenario === 'pinned legs' ? await createExternalActionAccountHttpBoundary({
            ...host, sessionId, machineId: 'machine-1', actionId: SESSION_AGENT_TRANSITION_ACTION_ID_V1, tokenEpoch: 0, execute: transition,
        }) : undefined;
        const connection = await restoreServerAccountForTest({ ...host,
            ...(transitions ? { credentials: { token: createServedHomeAccountToken(host.accountId, true) } } : {}),
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v1/account/profile') return Response.json(profile);
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(source));
                if (path === `/v2/sessions/${nextSessionId}`) return Response.json(createPlainSessionByIdResponseFixture({ ...source, id: nextSessionId }));
                if (transitions && path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) {
                    return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: {
                        v: 1, entries: [{ v: 1, subject: { kind: 'group', service, groupId: 'work' }, label: 'Work Pool' }],
                    } } });
                }
                const transitioned = await transitions?.handle(new URL(String(url)), init);
                if (transitioned) return transitioned;
                const machine = createPlainMachineReadHttpResponseFixture(path, init, 'account-a');
                if (machine) return machine;
                return createEmptyAccountBootstrapHttpResponse(path, init);
            },
        });
        if (transitions) {
            const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            primeServerFeaturesSnapshot({ serverId: connection.home.id, snapshot: { status: 'ready', features } });
        }
        const transport = observePickerRpc();
        const restoreExecutor = await installRealActionExecutorModuleLoader();
        const account = await captureLazyActionAccountContext(connection.home.id);
        try {
            storage.setState({ profileScope: { serverId: connection.home.id, accountId: 'account-a' }, profile });
            const lifetime = account.accountLifetime;
            const hook = await renderBaseHook((targetSessionId: string) => useAuthSwitch({
                sessionId: targetSessionId, machineId: 'machine-1', serverId: connection.home.id, agentId: 'muse', agentIdentity: consumer,
                connectedAccounts: [{ purpose, service }], connectedToNativeSwitchUnsupported: true,
                sessionMetadata: { connectedServices: { v: 2, bindingsByServiceId: scenario === 'empty' ? {} : { [serviceId]: failedBinding } } },
                settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
                applyBinding: setSessionConnectedServiceAuthBindingMock, readRoutingOptions: async () => [],
                ...(scenario === 'provider model' ? {
                    nativeAgentTargetKey: agentTargetKey,
                    route: { phase: 'running' as const, selection: providerModel, appliedSelection: providerModel,
                        appliedConnectedAccountBindings: [{
                            purpose: providerModel.purpose,
                            target: { kind: 'group' as const, service, groupId: 'backup' },
                        }] },
                } : {}),
                ...(pinned ? { pinnedPool: { pin, lifetime } } : {}),
            }), { initialProps: sessionId });
            try {
                expect(lifetime.isCurrent()).toBe(true);
                expect(authOptionsRpc).toHaveBeenCalledTimes(0);
                expect(poolSelectionRpc).toHaveBeenCalledTimes(0);
                const renderPicker = () => {
                    const renderContent = hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.renderContent;
                    if (typeof renderContent !== 'function') throw new Error('Expected a route picker render function');
                    const content = renderContent({ requestClose, maxHeight: 320 });
                    if (!React.isValidElement(content)) throw new Error('Expected a route picker');
                    return <InjectedAuthProvider credentials={connection.credentials}>
                        <SessionModelSourceBrowseHandoffContext.Provider value={{ request: null, taken: vi.fn(), browse }}>
                            {content}
                        </SessionModelSourceBrowseHandoffContext.Provider>
                    </InjectedAuthProvider>;
                };
                const picker = await renderScreen(renderPicker());
                try {
                    const empty = 'connectedServices.authModal.notConnectedTitle';
                    if (scenario === 'retry') {
                        expect(picker.getTextContent()).toContain('common.loading');
                        expect(picker.getTextContent()).not.toContain(empty);
                    }
                    await vi.waitFor(() => expect(authOptionsRpc, picker.getTextContent()).toHaveBeenCalledWith(expect.objectContaining({
                        machineId: 'machine-1', authorization: { kind: 'session.read', sessionId },
                        payload: { sessionId, ...(pinned ? { includeManualPinnedLegs: true } : {}) },
                        requestId: expect.any(String),
                    })));
                    if (scenario === 'pinned Session retarget') {
                        await hook.rerender(nextSessionId);
                        await picker.update(renderPicker());
                        await vi.waitFor(() => expect(authOptionsRpc).toHaveBeenLastCalledWith(expect.objectContaining({
                            authorization: { kind: 'session.read', sessionId: nextSessionId },
                            payload: { sessionId: nextSessionId, includeManualPinnedLegs: true },
                        })));
                        await act(async () => { reply.resolve({ ok: true, options, manualPinnedLegs: {
                            label: 'Previous Session', agentId: 'muse', choices: [{ legIndex: 1, serviceId }],
                        } }); });
                        expect(picker.getTextContent()).not.toContain('Previous Session');
                        expect(picker.findByTestId('provider-pool-leg-1')).toBeFalsy();
                        await act(async () => { nextReply.resolve({ ok: true, options, manualPinnedLegs: {
                            label: 'Current Session', agentId: 'muse', choices: [{ legIndex: 2, serviceId }],
                        } }); });
                        await vi.waitFor(() => expect(picker.findByTestId('provider-pool-leg-2')).toBeTruthy());
                        expect(authOptionsRpc).toHaveBeenCalledTimes(2);
                        expect(poolSelectionRpc).not.toHaveBeenCalled();
                        return;
                    }
                    const requestId = authOptionsRpc.mock.calls[0]?.[0]?.requestId;
                    await act(async () => {
                        if (scenario === 'timeout') {
                            reply.reject(Object.assign(new Error('Machine RPC timed out'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE }));
                        } else {
                            reply.resolve(scenario === 'retry' ? { ok: false, errorCode: 'unavailable' }
                                : { ok: true, options: scenario === 'empty' ? [] : scenario === 'removed account' ? options.slice(1) : options,
                                    ...(scenario === 'pinned legs' ? { manualPinnedLegs: {
                                        label: pin.pool.label, agentId: 'muse', choices: [{ legIndex: 1, serviceId }, { legIndex: 3, serviceId }],
                                    } } : {}) });
                        }
                    });
                    if (scenario === 'pinned legs') {
                        expect(authOptionsRpc).toHaveBeenCalledTimes(1);
                        expect(poolSelectionRpc).toHaveBeenCalledTimes(0);
                        await vi.waitFor(() => expect(picker.getTextContent()).toContain('Pinned plan'));
                        expect(picker.findByTestId('provider-pool-leg-2')).toBeFalsy();
                        const choices = [[1, 'Work Pool'], [3, 'Backup Pool']] as const;
                        for (const [legIndex, name] of choices) {
                            const testID = `provider-pool-leg-${legIndex}`;
                            await vi.waitFor(() => {
                                const row = picker.findByTestId(testID);
                                expect(row).toBeTruthy();
                                expect(picker.getTextContent(row ?? undefined)).toContain(name);
                                expect(picker.getTextContent(row ?? undefined)).toContain('Muse');
                            });
                            await picker.pressByTestIdAsync(testID);
                            await vi.waitFor(() => expect(transition, JSON.stringify(modalAlertMock.mock.calls)).toHaveBeenLastCalledWith(expect.objectContaining({
                                sessionId, selection: expect.objectContaining({ multiProviderPoolLegIndex: legIndex }),
                            }), expect.anything()));
                        }
                    }
                    if (scenario === 'empty') {
                        await vi.waitFor(() => expect(picker.getTextContent()).toContain(empty));
                        return;
                    }
                    if (scenario === 'retry' || scenario === 'timeout') {
                        await vi.waitFor(() => expect(picker.getTextContent()).toContain('workflows.start.choicesFailed'));
                        const code = scenario === 'timeout' ? 'timeout' : 'unavailable';
                        await picker.pressByTestIdAsync('session-auth-switch-options-details-toggle');
                        expect(picker.getTextContent()).toContain(`${code}\n${requestId}`);
                        expect(picker.getTextContent()).not.toContain(empty);
                        await picker.pressByTestIdAsync('session-auth-switch-options-action');
                    }
                    const rowId = `new-session.connected-services.selection-list:new-session-connected-services-root:option:connected-service:${encodeURIComponent(serviceId)}:profile:${healthyBinding.profileId}`;
                    await vi.waitFor(() => expect(picker.findByTestId(rowId)).toBeTruthy());
                    expect(picker.getTextContent()).not.toContain(empty);
                    expect(Boolean(picker.findByTestId(rowId.replace(':option:', ':option-selected-mark:'))))
                        .toBe(false);
                    await picker.pressByTestIdAsync(rowId);
                    if (scenario === 'provider model') {
                        expect(browse).toHaveBeenCalledWith(agentTargetKey,
                            { connectionId: null, label: expect.stringContaining('Muse subscription') }, expect.any(Function));
                        expect(setSessionConnectedServiceAuthBindingMock).not.toHaveBeenCalled();
                        expect(requestClose).not.toHaveBeenCalled();
                        await act(async () => { browse.mock.calls[0]?.[2]?.(); });
                    }
                    expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith(expect.objectContaining({
                        routing: options[1]?.routing,
                    }));
                } finally { await picker.unmount(); }
            } finally { await hook.unmount(); }
        } finally { account.dispose(); restoreExecutor(); transport.mockRestore(); await connection.dispose(); }
    });

    it('reads the selected routing-hint pool instead of the Account default, and clears it on a profile or Account switch', async () => {
        const restoreExecutor = await installRealActionExecutorModuleLoader();
        const { SessionModelRoutingHint } = await import('@/components/sessions/modelPicker/SessionModelRoutingHint');
        const { resolveAgentCatalogProjection } = await import('@/agents/backendCatalog/agentCatalogProjection');
        const catalogEntry = resolveAgentCatalogProjection('codex', { enabledAgentIds: ['codex'] });
        const { identity } = catalogEntry;
        const declaration = catalogEntry.connectedAccounts[0];
        if (!identity || !declaration) throw new Error('Expected the bundled Agent purpose');
        const { service } = declaration;
        const group = { service, groupId: 'selected-pool' };
        const serviceKey = buildQualifiedPluginContributionKey(service);
        const entry = { ...catalogEntry, connectedAccounts: [declaration, { ...declaration, purpose: 'another-pool-purpose' }] };
        const record = { key: 'purposes', value: { v: 1, bindings: entry.connectedAccounts.map(({ purpose }) => ({
            purpose: { consumer: identity, purpose }, target: { kind: 'group' as const, service, groupId: 'default-pool' },
        })) } } as const;
        const poolBindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
            [serviceKey]: { source: 'connected', selection: 'group', groupId: group.groupId },
        } };
        const profileBindings: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
            [serviceKey]: { source: 'connected', selection: 'profile', profileId: 'ready-account' },
        } };
        const accountA = createDeferred<unknown>();
        const nextModel = createDeferred<unknown>();
        const accountB = createDeferred<unknown>();
        poolSelectionRpc.mockReset().mockReturnValueOnce(accountA.promise).mockReturnValueOnce(nextModel.promise).mockReturnValueOnce(accountB.promise);
        const features = createRootLayoutFeaturesResponse();
        const requestFor = (accountId: string): NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['request']> => async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ ...profileDefaults, id: accountId }));
            if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: record } });
            }
            const machine = createPlainMachineReadHttpResponseFixture(path, init, accountId);
            if (machine) return machine;
            return createEmptyAccountBootstrapHttpResponse(path, init);
        };
        const install = (serverId: string, accountId: string) => {
            storage.setState({ profileScope: { serverId, accountId }, profile: AccountProfileSchema.parse({ ...profileDefaults, id: accountId }) });
            applyConnectedAccountCatalogSnapshot({ serverId, accountId }, 'purposes', {
                status: 'ready', revision: 1, record: { ...record, value: { ...record.value, bindings: [...record.value.bindings] } },
            }, true);
        };
        const selection = (remainingPercent: number) => {
            const profileId = 'ready-account';
            const candidate = { profileId, priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: null };
            return ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group, observedAtMs: 1, selection: { selected: candidate, reason: 'selected', excluded: [],
                decisionTrace: { activeProfileId: profileId, reason: 'selected', strategy: 'priority', selectionBasis: 'preference', sticky: false,
                    orderedEligibleCandidates: [candidate], candidates: [{ profileId, decision: 'selected', quotaEvidence: { status: 'fresh', remainingPercent } }] },
            } });
        };
        const first = await restoreServerAccountForTest({ serverUrl: 'https://hint-account-switch.test', accountId: 'account-a', request: requestFor('account-a') });
        const transport = observePickerRpc();
        try {
            install(first.home.id, 'account-a');
            let credentials = first.credentials;
            const body = (connectedServices: ConnectedServiceBindingsV2, modelId = 'initial-model') => (
                <InjectedAuthProvider credentials={credentials}>
                    <SessionModelRoutingHint entry={entry} machineId="machine-1" connectedServices={connectedServices} modelId={modelId} />
                </InjectedAuthProvider>
            );
            const picker = await renderScreen(body(poolBindings));
            try {
                await vi.waitFor(() => expect(poolSelectionRpc, picker.getTextContent()).toHaveBeenCalledTimes(1));
                expect(poolSelectionRpc).toHaveBeenLastCalledWith(expect.objectContaining({ payload: expect.objectContaining({ group, modelId: 'initial-model' }) }));
                await act(async () => { accountA.resolve(selection(18)); });
                await vi.waitFor(() => expect(picker.getTextContent()).toContain(t('usage.board.plans.cellLeft', { percent: '18%' })));
                await picker.update(body(poolBindings, 'other-model'));
                expect(picker.getTextContent()).not.toContain(t('usage.board.plans.cellLeft', { percent: '18%' }));
                await vi.waitFor(() => expect(poolSelectionRpc).toHaveBeenCalledTimes(2));
                expect(poolSelectionRpc).toHaveBeenLastCalledWith(expect.objectContaining({ payload: expect.objectContaining({ group, modelId: 'other-model' }) }));
                await act(async () => { nextModel.resolve(selection(39)); });
                await vi.waitFor(() => expect(picker.getTextContent()).toContain(t('usage.board.plans.cellLeft', { percent: '39%' })));
                let next: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
                try {
                    await act(async () => {
                        next = await restoreServerAccountForTest({ serverUrl: 'https://hint-account-switch.test',
                            accountId: 'account-b', activation: 'switch', request: requestFor('account-b') });
                        install(next.home.id, 'account-b');
                        // An Account switch replaces the App's sign-in together with its scope.
                        credentials = next.credentials;
                    });
                    await picker.update(body(poolBindings, 'other-model'));
                    expect(picker.getTextContent()).not.toContain(t('usage.board.plans.cellLeft', { percent: '39%' }));
                    await vi.waitFor(() => expect(poolSelectionRpc).toHaveBeenCalledTimes(3));
                    await act(async () => { accountB.resolve(selection(72)); });
                    await vi.waitFor(() => expect(picker.getTextContent()).toContain(t('usage.board.plans.cellLeft', { percent: '72%' })));
                    await picker.update(body(profileBindings));
                    expect(picker.getTextContent()).not.toContain(t('usage.board.plans.cellLeft', { percent: '72%' }));
                    expect(poolSelectionRpc).toHaveBeenCalledTimes(3);
                } finally { await next?.dispose(); }
            } finally { await picker.unmount(); }
        } finally { transport.mockRestore(); await first.dispose(); restoreExecutor(); }
    });

    it('retains absent status badges when only fresh-session configuration changes', async () => {
        const base = createSessionFixture({ id: 'status-producer' });
        const session = { ...base, metadata: { ...base.metadata!, flavor: 'codex', path: '/first' } };
        const hook = await renderHook(({ path }: { path: string }) => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: session.id, agentId: 'codex', machineId: 'machine-1',
            sessionConfiguration: { ...session, metadata: { ...session.metadata!, path } },
            sessionMetadata: session.metadata, connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
        }), { initialProps: { path: '/first' } });
        try {
            const before = hook.getCurrent().statusBadges;
            expect(before).toEqual([]);
            await hook.rerender({ path: '/second' });
            expect(hook.getCurrent().statusBadges).toBe(before);
        } finally { await hook.unmount(); }
    });

    it.each([
        { machineId: 'machine-1', reason: 'read_only' as const, label: 'connectedServices.authSwitch.readOnlyDisabled' },
        { machineId: null, reason: null, label: 'session.collaboration.readiness.cause.machineMissing' },
    ])('keeps usable personal accounts outside Unavailable while switching is blocked by $reason / $machineId', async ({ machineId, reason, label }) => {
        seedCodexProfile();
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1', agentId: 'codex', machineId, serverId: 'server-1',
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            sessionMetadata: { connectedServices: { v: 2, bindingsByServiceId: {
                [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'group', groupId: 'pool' },
            } } },
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: reason,
        }));
        try {
            const props = renderChipPopover(hook);
            const availability = props.resolveOptionAvailability({ serviceId: CODEX_SERVICE_KEY,
                binding: { source: 'connected', selection: 'profile', profileId: 'happier' } });
            expect(availability).toMatchObject({ disabled: true, availability: 'available', subtitle: label });
            const model = buildNewSessionConnectedServicesSelectionListModel({
                supportedServiceIds: [CODEX_SERVICE_KEY],
                profileOptionsByServiceId: { [CODEX_SERVICE_KEY]: [{ profileId: 'happier', status: 'connected', label: 'Happier', providerEmail: 'codex4@happier.dev' }] },
                groupOptionsByServiceId: {}, bindingsByServiceId: props.bindingsByServiceId,
                includeNativeAuthOption: false, resolveOptionAvailability: props.resolveOptionAvailability,
                setBindingForService: vi.fn(), onOpenSettings: vi.fn(), translate: t,
                resolveServiceTitle: () => 'Codex', renderRowIcon: () => null, renderBrowseMark: () => null, renderSettingsIcon: () => null,
            });
            expect(foldUnavailableSelectionRows(model.rootStep.sections, model.optionAvailabilityById, 'Unavailable')
                .some(section => section.id === 'unavailable')).toBe(false);
        } finally { await hook.unmount(); }
    });

    it.each([
        ['a real return to the own sign-in', 'pc_router', 'Claude’s own sign-in'],
        ['a model change within the own sign-in', null, null],
    ] as const)('names the armed source for %s', async (_case, runningConnectionId, expected) => {
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-armed-source', agentId: 'claude', agentTitle: 'Claude', machineId: 'machine-1', serverId: 'server-1',
            connectedAccounts: [], sessionMetadata: {},
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
            route: { phase: 'running', transitionPending: true, appliedSelection: null,
                selection: { agentTargetKey, providerConnectionId: null, modelId: 'sonnet' },
                reportedSelection: runningConnectionId === null ? { agentTargetKey, providerConnectionId: null, modelId: 'opus' }
                    : { agentTargetKey, providerConnectionId: ProviderConnectionIdSchema.parse(runningConnectionId), modelId: 'opus' } },
        }));
        expect(hook.getCurrent().armedRouteSourceLabel).toBe(expected);
    });

    it('names the connected service while its selected account is no longer there', async () => {
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-removed-account', agentId: 'claude', agentTitle: 'Claude', machineId: 'machine-1', serverId: 'server-1',
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            sessionMetadata: { connectedServices: { v: 1, bindingsByServiceId: {
                [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'removed-account' } } } },
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
            route: { phase: 'running', transitionPending: false, appliedSelection: null,
                selection: { agentTargetKey, providerConnectionId: null, modelId: 'sonnet' },
                reportedSelection: { agentTargetKey, providerConnectionId: null, modelId: 'sonnet' } },
        }));
        const chip = hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover;
        expect(chip?.label).toBe('connectedServices.authChip.runsThrough');
        expect(chip?.fieldValue).toBe('Anthropic API key');
    });

    it('retains the auth chip when the Account profile republishes with equal connected accounts', async () => {
        const base = createSessionFixture({ id: 'chip-producer' });
        const session = { ...base, metadata: { ...base.metadata!, flavor: 'codex', path: '/first' } };
        const settings = { connectedServicesDefaultProfileByServiceId: {} };
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: session.id, agentId: 'codex', machineId: 'machine-1',
            sessionConfiguration: session, sessionMetadata: session.metadata, connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            settings, switchingDisabledReason: null,
        }));
        try {
            const before = hook.getCurrent().connectedServicesAuthChip;
            expect(before).not.toBeNull();
            // A profile refresh restamps the profile; its connected accounts are unchanged.
            await act(async () => {
                const profile = storage.getState().profile;
                storage.getState().applyProfile({ ...profile, timestamp: profile.timestamp + 1 });
            });
            expect(hook.getCurrent().connectedServicesAuthChip).toBe(before);
        } finally { await hook.unmount(); }
    });

    it.each(['provider_session_state_unavailable_for_resume', 'continuity_unsupported'] as const)('opens a fresh editable session under the selected account without retrying %s', async (errorCode) => {
        let sourceSession: ReturnType<typeof createSessionFixture> | undefined;
        seedCodexProfile();
        const profile = AccountProfileSchema.parse({ ...profileDefaults, id: 'account-a', ...profileState.current });
        const features = createRootLayoutFeaturesResponse();
        const connection = await restoreServerAccountForTest({ serverUrl: 'http://auth-switch-fresh.example.test', accountId: 'account-a',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v1/account/profile') return Response.json(profile);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if (sourceSession && path === `/v2/sessions/${sourceSession.id}`) return Response.json(createPlainSessionByIdResponseFixture(sourceSession));
                return createEmptyAccountBootstrapHttpResponse(path, init);
            } });
        const previousBinding = errorCode === 'continuity_unsupported'
            ? { source: 'connected', selection: 'profile', profileId: 'happier' } as const
            : { source: 'native' } as const;
        const selectedBinding = errorCode === 'continuity_unsupported'
            ? { source: 'native' } as const
            : { source: 'connected', selection: 'profile', profileId: 'happier' } as const;
        storage.setState({ profileScope: { serverId: connection.home.id, accountId: 'account-a' },
            profile });
        const session = createSessionFixture({ id: 'fresh-source', serverId: connection.home.id, metadata: {
            path: '/workspace/checkout-service', host: 'test', machineId: 'machine-1',
            flavor: 'codex',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            connectedServices: { v: 2, bindingsByServiceId: { [CODEX_SERVICE_KEY]: previousBinding } },
        } });
        sourceSession = session;
        storage.getState().applySessions([session]);
        setSessionConnectedServiceAuthBindingMock.mockResolvedValue({ ok: false,
            errorCode, serviceId: CODEX_SERVICE_KEY,
            diagnostics: { uxDiagnostic: { code: errorCode,
                failurePhase: 'continuity', source: 'manual_auth_switch', serviceId: CODEX_SERVICE_KEY,
                agentId: 'codex', retryable: false,
                suggestedActions: [CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.startFreshUnderSelectedAccount],
            } },
        });
        try {
            const hook = await renderBaseHook(() => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: session.id, sessionConfiguration: session, agentId: 'codex', machineId: 'machine-1',
                serverId: connection.home.id, connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: session.metadata, settings: { connectedServicesDefaultProfileByServiceId: {} },
                switchingDisabledReason: null,
            }));
            await act(async () => { await Promise.resolve(); });
            await act(async () => {
                renderChipPopover(hook).setBindingForService(CODEX_SERVICE_KEY, selectedBinding);
                await Promise.resolve();
            });
            const buttons = modalAlertMock.mock.calls.at(-1)?.[2] as Array<{ text: string; onPress?: () => void }>;
            const startFresh = buttons.find(button => button.text === 'newSession.connectedServiceSwitchUnavailable.startFreshAction')?.onPress;
            expect(startFresh).toBeTypeOf('function');
            await act(async () => {
                await startFresh?.();
                await vi.waitFor(() => expect(routerPushMock).toHaveBeenCalled());
            });
            expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledTimes(1);
            expect(modalConfirmMock).not.toHaveBeenCalled();
            const route = routerPushMock.mock.calls.at(-1)?.[0];
            expect(route).toMatchObject({ pathname: '/new', params: { draftId: expect.any(String), spawnServerId: connection.home.id } });
            const draft = readNewSessionDraftFromRepository({ scope: { serverId: connection.home.id, accountId: 'account-a' }, draftId: route.params.draftId });
            expect(draft).toMatchObject({ selectedMachineId: 'machine-1', selectedPath: '/workspace/checkout-service',
                backendNewSessionOptionStateByTargetKey: { 'agent:happier.agent.codex/codex': { connectedServices: {
                    v: 2, bindingsByServiceId: { [CODEX_SERVICE_KEY]: selectedBinding },
                } } },
            });
            expect(draft?.resumeSessionId).toBeFalsy();
            expect(session.metadata?.connectedServices).toEqual({ v: 2, bindingsByServiceId: { [CODEX_SERVICE_KEY]: previousBinding } });
            expect(hook.getCurrent().actionableState).toBeNull();
            await hook.unmount();
        } finally { await connection.dispose(); }
    });

    it('uses the account picker to choose the armed target login without switching the source', async () => {
        const consumer = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = { pluginId: consumer.pluginId, localId: 'anthropic' };
        const serviceId = `${service.pluginId}/${service.localId}`;
        const setArmedBinding = vi.fn();
        const target = { agentId: 'happier.agent.claude/claude', agentTitle: 'Claude',
            agentIdentity: consumer, connectedAccounts: [{ purpose: 'primary', service }] };
        const hook = await renderHook((armed: boolean) => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1', agentId: 'codex', agentTitle: 'Codex', machineId: 'machine-1',
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS, sessionMetadata: {},
            armedAuthoringTarget: armed ? target : undefined,
            setArmedBinding,
            settings: { connectedServicesDefaultProfileByServiceId: {} },
            switchingDisabledReason: null,
        }), { initialProps: false });
        const renderRunsThrough = async () => {
            const popover = hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover;
            if (!popover) throw new Error('Expected the Runs through picker');
            return renderScreen(<InjectedAuthProvider credentials={null}>
                <AgentInputContentPopover
                    open anchorRef={{ current: null }} header={popover.header}
                    content={popover.renderContent} onRequestClose={() => {}}
                />
            </InjectedAuthProvider>);
        };
        const currentPicker = await renderRunsThrough();
        expect(currentPicker.getTextContent()).toContain(t('connectedServices.authChip.popoverDescription', { agent: 'Codex' }));
        await currentPicker.unmount();
        await hook.rerender(true);
        await act(async () => { applyConnectedAccountCatalogSnapshot({ serverId: 'server-1', accountId: 'account-a' }, 'purposes', {
            status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: [] } },
        }, true); });
        const picker = renderChipPopover(hook);
        expect(picker.supportedServiceIds).toEqual([serviceId]);
        await act(async () => {
            picker.setBindingForService(serviceId, { source: 'connected', selection: 'profile', profileId: 'work' });
        });
        expect(setArmedBinding).toHaveBeenCalledWith(serviceId, {
            source: 'connected', selection: 'profile', profileId: 'work',
        });
        expect(setSessionConnectedServiceAuthBindingMock).not.toHaveBeenCalled();
        const armedPicker = await renderRunsThrough();
        expect(armedPicker.getTextContent()).toContain(t('connectedServices.authChip.popoverDescription', { agent: 'Claude' }));
        await armedPicker.unmount();
    });

    it.each(['work', 'missing-profile', null])('previews the armed qualified Agent purpose default without offering source auth changes (%s)', async (profileId) => {
        const consumer = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const hook = await renderHook(({ withdrawn }: { withdrawn: boolean }) => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1', agentId: 'happier.agent.codex/codex', machineId: 'machine-1',
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            sessionMetadata: { connectedServices: { v: 2, bindingsByServiceId: {
                [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'happier' },
            } } },
            armedAuthoringTarget: withdrawn ? null : {
                agentId: 'happier.agent.claude/claude', agentIdentity: consumer,
                agentTitle: 'Claude',
                connectedAccounts: [{ purpose: 'primary', service }],
            },
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
            },
            switchingDisabledReason: null,
        }), { initialProps: { withdrawn: false } });
        await act(async () => { applyConnectedAccountCatalogSnapshot({ serverId: 'server-1', accountId: 'account-a' }, 'purposes', {
            status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: profileId === null ? [] : [{
                purpose: { consumer, purpose: 'primary' },
                target: { kind: 'account', account: { service, accountId: profileId } },
            }] } },
        }, true); });
        const chip = hook.getCurrent().connectedServicesAuthChip;
        expect(chip?.collapsedContentPopover?.label).toBe(profileId === null
            ? 'connectedServices.authModal.nativeAuthTitle' : `Anthropic API key: ${profileId === 'work' ? 'Work' : t('common.unavailable')}`);
        if (profileId !== null) expect(chip?.collapsedContentPopover?.label).not.toBe('connectedServices.authModal.nativeAuthTitle');
        const renderContent = chip?.collapsedContentPopover?.renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected target auth preview content');
        const content = renderContent({ requestClose: vi.fn(), maxHeight: 320 });
        if (!React.isValidElement<{ actions: readonly { disabled?: boolean; onPress?: () => void }[] }>(content)) {
            throw new Error('Expected target auth preview element');
        }
        expect(content.props.actions).toEqual([expect.objectContaining({ disabled: true })]);
        expect(content.props.actions[0].onPress).toBeUndefined();
        expect(setSessionConnectedServiceAuthBindingMock).not.toHaveBeenCalled();
        await hook.rerender({ withdrawn: true });
        expect(hook.getCurrent().connectedServicesAuthChip).toBeNull();
        expect(setSessionConnectedServiceAuthBindingMock).not.toHaveBeenCalled();
    });

    it.each(['available', 'missing', 'stale'] as const)('previews the exact armed Team default and its catalog readiness (%s)', async (availability) => {
        const consumer = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const selection = { source: 'team_resource' as const, resourceId: 'resource-1', deliveryMode: 'brokered' as const };
        const resource: TeamCredentialResourceCatalogEntryV1 = {
            id: 'resource-1', teamId: 'team-1', displayName: { content: { t: 'plain', v: 'Shared Claude' }, recipientEnvelope: null }, sourceOwnerDisplayName: null, resourceRevision: 4,
            readiness: { kind: 'available' as const }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered' as const,
            sessionUsePolicy: 'personal_allowed' as const, providerModels: [],
            connectedServiceSelections: [selection], sourcePresentation: { kind: 'connected_service' as const, service },
        };
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1', agentId: 'codex', machineId: 'machine-1', connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            armedContinuationAgent: { agentId: 'claude', agentIdentity: consumer, connectedAccounts: [{ purpose: 'primary', service }] },
            teamCredentialResources: availability === 'missing' ? [] : [resource],
            teamCredentialDisplayNames: availability === 'missing' ? {} : { 'resource-1': 'Shared Claude' },
            teamCredentialResourceStatusByKey: new Map((availability === 'available' ? ['team-1:resource-1'] : []).map(key => [key, { kind: 'current' as const }])),
            teamNameById: { 'team-1': 'Acme' }, sessionMetadata: {}, switchingDisabledReason: null,
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
            },
        }));
        await act(async () => { applyConnectedAccountCatalogSnapshot({ serverId: 'server-1', accountId: 'account-a' }, 'purposes', {
            status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: [], teamResourceSelections: [{
                purpose: { consumer, purpose: 'primary' }, teamId: 'team-1', selection,
            }] } },
        }, true); });
        const chip = hook.getCurrent().connectedServicesAuthChip;
        expect(chip?.collapsedContentPopover?.label).toContain(availability === 'missing' ? 'common.unavailable' : 'Shared Claude');
        const renderContent = chip?.collapsedContentPopover?.renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected target auth content renderer');
        const content = renderContent({ requestClose: vi.fn(), maxHeight: 320 }) as {
            props: { actions: readonly { disabled?: boolean; subtitle?: string; onPress?: () => void }[] };
        };
        expect(content.props.actions[0]).toMatchObject({ disabled: true });
        expect(content.props.actions[0].subtitle).toBe(availability === 'available' ? undefined : 'common.unavailable');
        expect(content.props.actions[0].onPress).toBeUndefined();
        expect(setSessionConnectedServiceAuthBindingMock).not.toHaveBeenCalled();
    });

    it('disables changed auth options when no reachable machine target is available', async () => {

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: null,
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            [CLAUDE_SERVICE_KEY]: { source: 'native' },
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        expect(props.resolveOptionAvailability({
            serviceId: CLAUDE_SERVICE_KEY,
            binding: { source: 'connected', selection: 'profile', profileId: 'work' },
        })).toEqual({ disabled: true, availability: 'available', subtitle: 'session.collaboration.readiness.cause.machineMissing' });
    });

    it('routes Gemini native-to-connected session switches to the daemon with the qualified key', async () => {

        profileState.current = {
            connectedAccountsV4: [
                v4Account({
                    pluginId: 'happier.agent.gemini',
                    localId: 'gemini-account',
                    accountId: 'work',
                    email: 'work@example.com',
                    kind: 'token',
                    displayName: 'Work',
                }),
            ],
            connectedAccountGroupsV4: [],
            connectedServiceCredentialRevisionsV1: [],
        };

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'gemini',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: GEMINI_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            [GEMINI_SERVICE_KEY]: { source: 'native' },
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        expect(props.resolveOptionAvailability({
            serviceId: GEMINI_SERVICE_KEY,
            binding: { source: 'connected', selection: 'profile', profileId: 'work' },
        })).toEqual({});

        await act(async () => {
            props.setBindingForService(GEMINI_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'work',
            });
            await Promise.resolve();
        });

        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith({
            sessionId: 'session-1',
            agentId: 'gemini',
            machineId: 'machine-1',
            serverId: 'server-1',
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    [GEMINI_SERVICE_KEY]: {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'work',
                    },
                },
            },
        });
    });

    it('offers a NOVEL external plugin service with neutral/public presentation and never a bundled identity', async () => {
        seedNovelProfile();

        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-novel',
            agentId: 'acme.review/reviewer',
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: NOVEL_CONNECTED_ACCOUNTS,
            sessionMetadata: {
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: {
                        [NOVEL_SERVICE_KEY]: { source: 'native' },
                    },
                },
            },
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
            },
            switchingDisabledReason: null,
        }));

        // A native session binding keeps the Agent's own sign-in name; the
        // public descriptor presentation is asserted on the connected binding
        // after the switch below.
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
            .toBe('connectedServices.authModal.nativeAuthTitle');

        const props = renderChipPopover(hook);
        expect(props.resolveOptionAvailability({
            serviceId: NOVEL_SERVICE_KEY,
            binding: { source: 'connected', selection: 'profile', profileId: 'reviewer' },
        })).toEqual({});

        await act(async () => {
            props.setBindingForService(NOVEL_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'reviewer',
            });
            await Promise.resolve();
        });

        // Public presentation: the applied machine descriptor title, not a
        // borrowed Codex/Claude brand name, and not a raw service id.
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
            .toBe('Acme Reviewer Auth · Reviewer');

        // The canonical switch RPC receives the exact qualified key.
        const rpcParams = setSessionConnectedServiceAuthBindingMock.mock.calls[0]?.[0];
        expect(rpcParams).toEqual(expect.objectContaining({
            sessionId: 'session-novel',
            agentId: 'acme.review/reviewer',
            machineId: 'machine-1',
        }));
        expect(rpcParams.bindings).toEqual({
            v: 2,
            bindingsByServiceId: {
                [NOVEL_SERVICE_KEY]: {
                    source: 'connected',
                    selection: 'profile',
                    profileId: 'reviewer',
                },
            },
        });
        // The novel service must not collapse onto a bundled Agent identity.
        expect(Object.keys(rpcParams.bindings.bindingsByServiceId))
            .toEqual([NOVEL_SERVICE_KEY]);
        expect(rpcParams.bindings.bindingsByServiceId[CODEX_SERVICE_KEY]).toBeUndefined();
        expect(rpcParams.bindings.bindingsByServiceId[CLAUDE_SERVICE_KEY]).toBeUndefined();
    });

    it('settles a novel-service switch from refreshed session state and survives rerender', async () => {
        seedNovelProfile();

        const nativeMetadata: unknown = {
            connectedServices: {
                v: 1,
                bindingsByServiceId: { [NOVEL_SERVICE_KEY]: { source: 'native' } },
            },
        };
        const connectedMetadata: unknown = {
            connectedServices: {
                v: 1,
                bindingsByServiceId: {
                    [NOVEL_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'reviewer' },
                },
            },
        };

        const hook = await renderHook(
            (props: { sessionActive: boolean; sessionMetadata: unknown }) => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-novel',
                agentId: 'acme.review/reviewer',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: NOVEL_CONNECTED_ACCOUNTS,
                sessionMetadata: props.sessionMetadata,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
                sessionActive: props.sessionActive,
            }),
            { initialProps: { sessionActive: false, sessionMetadata: nativeMetadata } },
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(NOVEL_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'reviewer',
            });
            await Promise.resolve();
        });

        expect(hook.getCurrent().restartState?.status).toBe('restarting');

        // Refreshed session evidence carries the requested qualified binding.
        await hook.rerender({ sessionActive: true, sessionMetadata: connectedMetadata });
        expect(hook.getCurrent().statusBadges).toEqual([]);
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
            .toBe('Acme Reviewer Auth · Reviewer');
    });

    it('displays bundled legacy persisted bindings through the compatibility adapter while new writes stay qualified', async () => {
        seedClaudeProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-legacy',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                // Released bundled Sessions persisted the scalar service id;
                // the provenance-named ingress maps it to the canonical key.
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            anthropic: { source: 'connected', selection: 'profile', profileId: 'work' },
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        // Display: the legacy binding is shown through the compatibility adapter
        // under the canonical qualified identity.
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
            .toBe('Anthropic API key · Work');

        // New writes are qualified: switching away emits ONLY canonical keys.
        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CLAUDE_SERVICE_KEY, { source: 'native' });
            await Promise.resolve();
        });
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith(expect.objectContaining({
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: { source: 'native' },
                    [CLAUDE_SUBSCRIPTION_SERVICE_KEY]: { source: 'native' },
                },
            },
        }));
        const writtenKeys = Object.keys(
            setSessionConnectedServiceAuthBindingMock.mock.calls[0]?.[0].bindings.bindingsByServiceId,
        );
        // The canonical writer emits the full declared service set under
        // canonical qualified keys only (same contract as the sibling
        // materialization and Codex switch tests).
        expect(writtenKeys).toEqual([CLAUDE_SERVICE_KEY, CLAUDE_SUBSCRIPTION_SERVICE_KEY]);
        expect(writtenKeys).not.toContain('anthropic');
    });

    /**
     * The current Agent declaration governs what the picker may OFFER; it is not
     * a licence to delete an unrelated authored choice. A qualified binding that
     * was valid when authored survives an edit to a visible service unchanged,
     * so switching Codex auth cannot silently drop the novel service's stored
     * account. Malformed and bare keys are a separate contract, asserted below.
     */
    it('offers declared services only while preserving a valid authored undeclared binding', async () => {
        seedCodexProfile();

        const preservedNovelBinding = {
            source: 'connected' as const,
            selection: 'profile' as const,
            profileId: 'reviewer',
        };
        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                // The Agent declares ONLY the Codex services.
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                // Metadata carries a binding for an undeclared novel service.
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            [CODEX_SERVICE_KEY]: { source: 'native' },
                            [NOVEL_SERVICE_KEY]: preservedNovelBinding,
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        // The undeclared connected binding never surfaces as connected auth.
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label).toBe('connectedServices.authModal.nativeAuthTitle');

        const props = renderChipPopover(hook);
        // The picker offers exactly the declared services — never the stored one.
        expect(props.supportedServiceIds).toEqual([CODEX_SERVICE_KEY, OPENAI_SERVICE_KEY]);

        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        const rpcParams = setSessionConnectedServiceAuthBindingMock.mock.calls[0]?.[0];
        expect(rpcParams.bindings.bindingsByServiceId).toEqual({
            [OPENAI_SERVICE_KEY]: { source: 'native' },
            [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'happier' },
            [NOVEL_SERVICE_KEY]: preservedNovelBinding,
        });
    });

    /**
     * Preservation is for VALID qualified authored bindings only. A bare
     * unqualified key with no bundled legacy mapping, and a qualified key whose
     * stored selection is not a valid V2 binding, both fail closed: they never
     * surface in the picker and never reach the switch payload.
     */
    it('fails closed for bare and malformed persisted service bindings', async () => {
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            // Bare local id of an external plugin service: no
                            // qualified identity, no bundled legacy mapping.
                            'reviewer-service': { source: 'connected', selection: 'profile', profileId: 'reviewer' },
                            // Qualified key, but the selection is incomplete.
                            [NOVEL_SERVICE_KEY]: { source: 'connected', selection: 'profile' },
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label).toBe('connectedServices.authModal.nativeAuthTitle');

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        const rpcParams = setSessionConnectedServiceAuthBindingMock.mock.calls[0]?.[0];
        expect(rpcParams.bindings.bindingsByServiceId).toEqual({
            [OPENAI_SERVICE_KEY]: { source: 'native' },
            [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'happier' },
        });
        expect(Object.keys(rpcParams.bindings.bindingsByServiceId)).not.toContain('reviewer-service');
    });

    it('fails closed with neutral actions when the daemon rejects an unsupported service', async () => {
        seedNovelProfile();
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'unsupported_service',
            serviceId: NOVEL_SERVICE_KEY,
        });

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-novel',
                agentId: 'acme.review/reviewer',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: NOVEL_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [NOVEL_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(NOVEL_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'reviewer',
            });
            await Promise.resolve();
        });

        // The refusal retains its code and offers account review without routing
        // automatically; the optimistic binding is reverted.
        expect(modalAlertMock).toHaveBeenCalledWith(
            'common.error',
            'connectedServices.authSwitch.errors.unsupportedService (unsupported_service)',
            expect.arrayContaining([
                expect.objectContaining({ text: 'connectedServices.title', onPress: expect.any(Function) }),
            ]),
        );
        expect(routerPushMock).not.toHaveBeenCalled();
        expect(hook.getCurrent().statusBadges).toEqual([]);
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label).toBe('connectedServices.authModal.nativeAuthTitle');
    });

    it.each([
        { selected: 'happier', version: 0, refused: false, active: 'happier', label: 'Happier' },
        { selected: 'other', version: 0, refused: true, active: 'happier', label: 'Happier' },
        { selected: 'other', version: 1, refused: true, active: 'other', label: 'Other' },
    ])('names and checks $active after reopening a guest Session (pick $version, refusal $refused)', async ({
        selected, version, refused, active, label,
    }) => {
        const appTime = Date.UTC(2026, 11, 30);
        const computerTime = appTime + 24 * 60 * 60 * 1000;
        seedCodexProfile();
        profileState.current.connectedAccountsV4?.push(v4Account({
            pluginId: 'happier.agent.codex', localId: 'openai-codex', accountId: 'other',
            email: 'other@example.com', kind: 'oauth', displayName: 'Other',
        }));
        const events = !refused ? [] : [{
            createdAtMs: 21,
            event: TranscriptRawAgentEventV1Schema.parse({
                type: 'connected-service-account-switch-attempt', ok: false, action: 'restart_requested',
                attemptedContinuityMode: 'restart', outcome: 'failed', errorCode: 'restart_failed',
                guestSelectionRefusal: { selectionUpdatedAt: computerTime, serviceId: CODEX_SERVICE_KEY, profileId: 'happier' },
            }),
        }];
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            guestAccountPicker: true,
            sessionId: 'session-shared-native',
            sessionActive: true,
            agentId: 'codex',
            agentTitle: 'Codex',
            nativeAgentTargetKey: agentTargetKey,
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            sessionMetadata: {
                connectedServicesUpdatedAt: appTime + version,
                ...(refused ? { deferredGuestConnectedAccountSelectionV1: {
                    selectionUpdatedAt: computerTime, bindingsUpdatedAt: appTime,
                } } : {}),
                connectedServices: { v: 2, bindingsByServiceId: {
                    [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: selected },
                } },
            },
            intentionalRestartSourceEvents: events,
            intentionalRestartSignals: deriveSessionIntentionalRestartSignals({ events, runtimeIssue: null }),
            settings: { connectedServicesDefaultProfileByServiceId: {} },
            switchingDisabledReason: null,
            route: { phase: 'running', selection: null, appliedSelection: null,
                reportedSelection: { agentTargetKey, providerConnectionId: null, modelId: 'reported-model' } },
        }));
        try {
            const chip = hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover;
            expect(chip?.label).toBe(t('connectedServices.authChip.runsThrough', { source: `Codex · ${label}` }));
            const renderContent = chip?.renderContent;
            if (typeof renderContent !== 'function') throw new Error('Expected an account picker renderer');
            const content = renderContent({ requestClose: vi.fn(), maxHeight: 320 });
            if (!React.isValidElement(content)) throw new Error('Expected the account picker');
            const picker = await renderScreen(<InjectedAuthProvider credentials={null}>{content}</InjectedAuthProvider>);
            try {
                expect(picker.findByType(SelectionList).props.selectedOptionId)
                    .toBe(createConnectedServiceOptionId(CODEX_SERVICE_KEY, active));
            } finally { await picker.unmount(); }
        } finally { await hook.unmount(); }
    });

    it.each([
        ['session_connected_account_new_session_required', 'connectedServices.authChip.popoverTitle', 'connectedServices.authSwitch.errors.newSessionRequired'],
        ['target_unavailable', 'common.error', 'errors.actionTargetUnavailable'],
    ] as const)('shows a guest the %s refusal without opening connected services', async (errorCode, title, message) => {
        seedNovelProfile();
        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: vi.fn().mockResolvedValue({ ok: false, errorCode }),
                guestAccountPicker: true,
                sessionId: 'session-novel',
                agentId: 'acme.review/reviewer',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: NOVEL_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: { v: 1, bindingsByServiceId: { [NOVEL_SERVICE_KEY]: { source: 'native' } } },
                },
                settings: { connectedServicesDefaultProfileByServiceId: {} },
                switchingDisabledReason: null,
            }),
        );
        await act(async () => {
            renderChipPopover(hook).setBindingForService(NOVEL_SERVICE_KEY, { source: 'connected', selection: 'profile', profileId: 'reviewer' });
            await Promise.resolve();
        });
        expect(modalAlertMock.mock.calls).toEqual([
            [title, message],
        ]);
    });

    it('enables Codex native-to-connected session switches when provider state sharing is shared', async () => {
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            [CODEX_SERVICE_KEY]: { source: 'native' },
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'isolated' },
                        byAgentId: {
                            codex: { stateMode: 'shared' },
                        },
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        expect(props.resolveOptionAvailability({
            serviceId: CODEX_SERVICE_KEY,
            binding: { source: 'connected', selection: 'profile', profileId: 'happier' },
        })).toEqual({});

        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith({
            sessionId: 'session-1',
            agentId: 'codex',
            machineId: 'machine-1',
            serverId: 'server-1',
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    [OPENAI_SERVICE_KEY]: { source: 'native' },
                    [CODEX_SERVICE_KEY]: {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'happier',
                    },
                },
            },
        });
    });

    it('lets the daemon decide Codex native-to-connected switches that require shared provider state', async () => {
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            [CODEX_SERVICE_KEY]: { source: 'native' },
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'isolated' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        expect(props.resolveOptionAvailability({
            serviceId: CODEX_SERVICE_KEY,
            binding: { source: 'connected', selection: 'profile', profileId: 'happier' },
        })).toEqual({});

        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-1',
            agentId: 'codex',
            machineId: 'machine-1',
            serverId: 'server-1',
        }));
    });

    it.each([
        ['group_generation_conflict', 'connectedServices.authSwitch.errors.groupGenerationConflict'],
        ['restart_failed', 'connectedServices.authSwitch.errors.restartFailed'],
    ] satisfies ReadonlyArray<readonly [SessionConnectedServiceAuthSwitchErrorCode, TranslationKey]>)('explains a rejected authentication switch (%s) and retains the current selection', async (errorCode, messageKey) => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode,
            serviceId: CODEX_SERVICE_KEY,
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(modalAlertMock).toHaveBeenCalledWith(
            'common.error',
            t('errors.errorWithCode', { message: t(messageKey), code: errorCode }),
            expect.arrayContaining([expect.objectContaining({ text: 'connectedServices.title', onPress: expect.any(Function) })]),
        );
        expect(renderChipPopover(hook).bindingsByServiceId[CODEX_SERVICE_KEY]).toEqual({ source: 'native' });
    });

    it.each([
        { agentId: 'claude', serviceId: CLAUDE_SUBSCRIPTION_SERVICE_KEY, pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
        { agentId: 'codex', serviceId: CODEX_SERVICE_KEY, pluginId: 'happier.agent.codex', localId: 'openai-codex' },
        { agentId: 'acme.review/reviewer', serviceId: NOVEL_SERVICE_KEY, pluginId: 'acme.review', localId: 'reviewer-service' },
    ])('retains the current account and exposes the typed refusal and account recovery for $agentId', async ({ agentId, serviceId, pluginId, localId }) => {
        profileState.current = {
            connectedAccountsV4: ['ai3', 'ai1'].map(accountId => v4Account({ pluginId, localId, accountId, kind: 'oauth' })),
            connectedAccountGroupsV4: [], connectedServiceCredentialRevisionsV1: [],
        };
        const previousBinding = { source: 'connected', selection: 'profile', profileId: 'ai3' } as const;
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock, sessionId: 'session-1', agentId,
            machineId: 'machine-1', serverId: 'server-1', sessionActive: true,
            connectedAccounts: [{ purpose: 'primary', service: { pluginId, localId } }],
            sessionMetadata: { connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: previousBinding } } },
            settings: { connectedServicesDefaultProfileByServiceId: {} }, switchingDisabledReason: null,
        }));
        // A settled owner refusal and a typed transport refusal reach distinct branches.
        for (const failure of ['owner', 'transport'] as const) {
            const code = failure === 'owner' ? 'provider_session_state_unavailable_for_resume' : RPC_ERROR_CODES.METHOD_NOT_AVAILABLE;
            if (failure === 'owner') {
                setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({ ok: false, errorCode: code, serviceId,
                    diagnostics: { uxDiagnostic: {
                        code, failurePhase: 'continuity', source: 'manual_auth_switch', serviceId, retryable: false,
                        suggestedActions: ['start_fresh_under_selected_account', 'resume_current_account', 'open_connected_accounts'],
                    } },
                });
            } else {
                setSessionConnectedServiceAuthBindingMock.mockRejectedValueOnce(createRpcCallError({
                    error: 'private upstream diagnostic', errorCode: code,
                }));
            }
            await act(async () => {
                renderChipPopover(hook).setBindingForService(serviceId, { source: 'connected', selection: 'profile', profileId: 'ai1' });
                await Promise.resolve();
                await Promise.resolve();
            });
            const alert = modalAlertMock.mock.calls.at(-1);
            expect(alert?.[1]).toContain(code);
            expect(alert?.[1]).not.toContain('private upstream diagnostic');
            const buttons = alert?.[2] as Array<{ text: string; onPress?: () => void }> | undefined;
            const reviewAccounts = buttons?.find(button => button.text === 'connectedServices.title');
            expect(reviewAccounts?.onPress).toBeTypeOf('function');
            await act(async () => { reviewAccounts?.onPress?.(); await Promise.resolve(); });
            expectConnectSheet({ pluginId, localId });
            expect(renderChipPopover(hook).bindingsByServiceId[serviceId]).toEqual(previousBinding);
        }
    });

    it('surfaces per-service non-applied badges when multi-service hot apply partially succeeds', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'hot_apply_failed',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                failurePhase: 'hot_apply',
                serviceResultsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: { status: 'applied' },
                    [CODEX_SERVICE_KEY]: { status: 'failed', errorCode: 'hot_apply_failed' },
                    [OPENAI_SERVICE_KEY]: { status: 'not_attempted' },
                },
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: [
                    ...CODEX_CONNECTED_ACCOUNTS,
                    { purpose: 'model_upstream', service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } },
                    { purpose: 'model_upstream', service: { pluginId: 'happier.voice.openai', localId: 'openai' } },
                ] satisfies readonly PluginProjectedAgentConnectedAccountPurposeV2[],
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(hook.getCurrent().statusBadges).toEqual([
            expect.objectContaining({
                key: 'connected-services-auth-switch-service-happier.agent.codex_openai-codex-failed',
                testID: 'session-connected-services-auth-switch-service-happier.agent.codex_openai-codex-failed-status',
                label: 'Codex auth failed',
                tone: 'warning',
            }),
            expect.objectContaining({
                key: 'connected-services-auth-switch-service-happier.voice.openai_openai-not-attempted',
                testID: 'session-connected-services-auth-switch-service-happier.voice.openai_openai-not-attempted-status',
                label: 'OpenAI API key auth not applied',
                tone: 'warning',
            }),
        ]);
    });

    it('preserves generic diagnostic recovery actions in the alert buttons', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'provider_account_adoption_mismatch',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                uxDiagnostic: {
                    code: 'provider_account_adoption_mismatch',
                    failurePhase: 'post_switch_recovery',
                    source: 'manual_auth_switch',
                    serviceId: CODEX_SERVICE_KEY,
                    agentId: 'codex',
                    retryable: true,
                    suggestedActions: ['retry', 'open_connected_accounts', 'dismiss'],
                    diagnostics: {
                        reason: 'selected_account_not_adopted',
                    },
                },
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(modalAlertMock).toHaveBeenCalledWith(
            'connectedServices.diagnostics.title.provider_account_adoption_mismatch',
            'connectedServices.diagnostics.body.provider_account_adoption_mismatch',
            expect.arrayContaining([
                expect.objectContaining({ text: 'common.retry', onPress: expect.any(Function) }),
                expect.objectContaining({ text: 'connectedServices.title', onPress: expect.any(Function) }),
                expect.objectContaining({ text: 'common.cancel' }),
            ]),
        );

        const buttons = modalAlertMock.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void | Promise<void> }>;
        const retryButton = buttons.find((button) => button.text === 'common.retry');
        const connectedAccountsButton = buttons.find((button) => button.text === 'connectedServices.title');
        if (!retryButton?.onPress || !connectedAccountsButton?.onPress) throw new Error('Expected diagnostic actions');

        await act(async () => {
            retryButton.onPress?.();
            await Promise.resolve();
        });
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledTimes(2);

        connectedAccountsButton.onPress();
        expectConnectSheet({ pluginId: 'happier.agent.codex', localId: 'openai-codex' });
        expect(routerPushMock).not.toHaveBeenCalledWith('/(app)/settings/connected-services');
    });

    it('keeps a generic partial-application badge when only legacy partial state is available', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'partial_applied_pending_reconciliation',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                partialState: 'runtime_auth_partially_applied',
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(hook.getCurrent().statusBadges).toContainEqual(expect.objectContaining({
            key: 'connected-services-auth-switch-partial-application',
            testID: 'session-connected-services-auth-switch-partial-application-status',
            label: 'connectedServices.authSwitch.status.partialApplication',
            tone: 'warning',
        }));
    });

    it('offers Retry and Revert on a partial hot-apply badge and re-applies through the canonical apply path', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'partial_applied_pending_reconciliation',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                partialState: 'runtime_auth_partially_applied',
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        modalAlertMock.mockClear();
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(modalAlertMock).not.toHaveBeenCalled();
        const partialBadge = hook.getCurrent().statusBadges.find(
            (badge) => badge.testID === 'session-connected-services-auth-switch-partial-application-status',
        );
        expect(partialBadge?.onPress).toEqual(expect.any(Function));

        await act(async () => {
            partialBadge?.onPress?.();
            await Promise.resolve();
        });
        const alertButtons = modalAlertMock.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void }> | undefined;
        expect(alertButtons).toEqual([
            expect.objectContaining({ text: 'connectedServices.authSwitch.partialApply.retry', onPress: expect.any(Function) }),
            expect.objectContaining({ text: 'connectedServices.authSwitch.partialApply.revert', onPress: expect.any(Function) }),
            expect.objectContaining({ text: 'common.cancel' }),
        ]);

        const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
        routingReadFailure.current = new WorkflowActionError({
            message: 'Options owner is offline', rawCode: 'target_unavailable', requestId: 'options-retry-1',
        });
        try {
            modalAlertMock.mockClear();
            await act(async () => {
                alertButtons?.find(button => button.text === 'connectedServices.authSwitch.partialApply.retry')?.onPress?.();
            });
            const { presentSessionAuthSwitchFailure } = await import('@/components/sessions/presentation/sessionRuntimeIssuePresentation');
            expect(modalAlertMock).toHaveBeenCalledWith('common.error', presentSessionAuthSwitchFailure('target_unavailable'),
                expect.arrayContaining([expect.objectContaining({ text: 'approvals.technicalDetails' })]));
            const diagnostic = (modalAlertMock.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void }>)
                .find(button => button.text === 'approvals.technicalDetails');
            diagnostic?.onPress?.();
            expect(modalAlertMock).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('options-retry-1'));
        } finally {
            routingReadFailure.current = null;
        }

        setSessionConnectedServiceAuthBindingMock.mockClear();
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({ ok: true, action: 'metadata_updated' });
        modalConfirmMock.mockClear();
        modalConfirmMock.mockResolvedValue(false);
        await act(async () => {
            alertButtons?.find((button) => button.text === 'connectedServices.authSwitch.partialApply.retry')?.onPress?.();
            await Promise.resolve();
        });
        expect(setSessionConnectedServiceAuthBindingMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
            bindings: expect.objectContaining({
                bindingsByServiceId: expect.objectContaining({
                    [CODEX_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'happier' },
                }),
            }),
        }));
        expect(modalConfirmMock).not.toHaveBeenCalled();
    });

    it('reverts a partial hot-apply to the previous binding via the canonical apply path', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'partial_applied_pending_reconciliation',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                partialState: 'runtime_auth_partially_applied',
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        const partialBadge = hook.getCurrent().statusBadges.find(
            (badge) => badge.testID === 'session-connected-services-auth-switch-partial-application-status',
        );
        modalAlertMock.mockClear();
        await act(async () => {
            partialBadge?.onPress?.();
            await Promise.resolve();
        });
        const alertButtons = modalAlertMock.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void }> | undefined;

        setSessionConnectedServiceAuthBindingMock.mockClear();
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({ ok: true, action: 'metadata_updated' });
        await act(async () => {
            alertButtons?.find((button) => button.text === 'connectedServices.authSwitch.partialApply.revert')?.onPress?.();
            await Promise.resolve();
        });
        expect(setSessionConnectedServiceAuthBindingMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
            bindings: expect.objectContaining({
                bindingsByServiceId: expect.objectContaining({
                    [CODEX_SERVICE_KEY]: { source: 'native' },
                }),
            }),
        }));
        expect(hook.getCurrent().statusBadges.find(
            (badge) => badge.testID === 'session-connected-services-auth-switch-partial-application-status',
        )).toBeUndefined();
    });

    it.each([
        [
            'provider_state_sharing_required',
            {
                kind: 'provider_state_sharing_required',
                route: '/(app)/settings/connected-services/provider-state-sharing',
            },
            '/(app)/settings/connected-services/provider-state-sharing',
        ],
        [
            'not_group_selection',
            {
                kind: 'not_group_selection',
                route: '/(app)/settings/connected-services',
            },
            '/(app)/settings/connected-services',
        ],
        [
            'connected_service_required',
            {
                kind: 'connected_service_required',
                route: '/(app)/settings/connected-services',
            },
            '/(app)/settings/connected-services',
        ],
        [
            'profile_action_required',
            {
                kind: 'profile_action_required',
                route: '/(app)/settings/connected-services',
            },
            '/(app)/settings/connected-services',
        ],
    ] as const)('surfaces daemon action-required error %s as actionable state', async (errorCode, expectedState, expectedRoute) => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode,
            serviceId: CODEX_SERVICE_KEY,
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(modalAlertMock).not.toHaveBeenCalled();
        if (expectedRoute === '/(app)/settings/connected-services/provider-state-sharing') {
            expect(routerPushMock.mock.calls.map(([route]) => route)).toContain(expectedRoute);
        } else {
            expectConnectSheet({ pluginId: 'happier.agent.codex', localId: 'openai-codex' });
            expect(routerPushMock).not.toHaveBeenCalled();
        }
        expect((hook.getCurrent() as { actionableState?: unknown }).actionableState).toEqual(expectedState);
    });

    it('routes a reconnect-profile action requirement to the exact qualified account owner', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'profile_action_required',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                actionRequired: {
                    kind: 'reconnect_profile',
                    profileId: 'happier',
                },
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expectConnectSheet({ pluginId: 'happier.agent.codex', localId: 'openai-codex' }, 'happier');
        expect((hook.getCurrent() as { actionableState?: unknown }).actionableState).toEqual({
            kind: 'reconnect_profile',
            profileId: 'happier',
        });

        await hook.unmount();
    });

    it('retries the selected account from the Provider switch warning', async () => {
        seedCodexProfile();
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'provider_session_state_unavailable_for_resume',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                uxDiagnostic: {
                    code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerSessionStateUnavailableForResume,
                    failurePhase: 'continuity',
                    source: 'manual_auth_switch',
                    serviceId: CODEX_SERVICE_KEY,
                    agentId: 'codex',
                    profileId: 'happier',
                    retryable: true,
                    suggestedActions: ['retry', 'dismiss'],
                    diagnostics: { reason: 'no_resumable_session_file' },
                },
            },
        });
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1',
            agentId: 'codex',
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            sessionMetadata: {
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                },
            },
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
                connectedServicesProviderStateSharingSettingsV1: {
                    v: 1,
                    defaults: { configMode: 'linked', stateMode: 'shared' },
                    byAgentId: {},
                    acknowledgedRisksByAgentId: {},
                },
            },
            switchingDisabledReason: null,
        }));
        const selectedBinding = { source: 'connected', selection: 'profile', profileId: 'happier' } as const;
        const props = renderChipPopover(hook);
        await act(async () => { await props.setBindingForService(CODEX_SERVICE_KEY, selectedBinding); });

        const warning = hook.getCurrent().statusBadges.find(
            badge => badge.testID === 'session-connected-services-auth-switch-retry-required',
        );
        if (!warning?.onPress) throw new Error('Expected Provider switch warning');
        modalAlertMock.mockClear();
        await act(async () => { warning.onPress?.(); });
        const buttons = modalAlertMock.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void }>;
        expect(buttons.map(button => button.text)).toEqual(['common.retry', 'common.cancel']);
        const retry = buttons.find(button => button.text === 'common.retry');
        await act(async () => { retry?.onPress?.(); });
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledTimes(2);
        expect(setSessionConnectedServiceAuthBindingMock.mock.calls[1]?.[0]).toMatchObject({
            bindings: { bindingsByServiceId: { [CODEX_SERVICE_KEY]: selectedBinding } },
        });
        await hook.unmount();
    });

    it.each([
        ['no_resumable_session_file', 'connectedServices.diagnostics.body.provider_session_state_unavailable_for_resume'],
        ['AGENT_RESUME_PROVIDER_STATE_MISSING', 'workflows.problem.conversationUnavailable'],
    ] as const)('explains provider session-state resume gaps (%s) and keeps recovery actions', async (reason, bodyKey) => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'provider_session_state_unavailable_for_resume',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                uxDiagnostic: {
                    code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerSessionStateUnavailableForResume,
                    failurePhase: 'continuity',
                    source: 'manual_auth_switch',
                    serviceId: CODEX_SERVICE_KEY,
                    agentId: 'codex',
                    profileId: 'happier',
                    retryable: false,
                    suggestedActions: [
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.startFreshUnderSelectedAccount,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.resumeCurrentAccount,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.openConnectedAccounts,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.reconnectProfile,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.enableStateSharing,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.dismiss,
                    ],
                    diagnostics: {
                        reason,
                    },
                },
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                sessionConfiguration: createSessionFixture({ metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null }),
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                    connectedServicesProviderStateSharingSettingsV1: {
                        v: 1,
                        defaults: { configMode: 'linked', stateMode: 'shared' },
                        byAgentId: {},
                        acknowledgedRisksByAgentId: {},
                    },
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect((hook.getCurrent() as { actionableState?: unknown }).actionableState).toEqual({
            kind: 'provider_session_state_unavailable_for_resume',
            recovery: 'retry_required',
            diagnostic: expect.objectContaining({
                code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerSessionStateUnavailableForResume,
            }),
        });
        expect(hook.getCurrent().statusBadges).toContainEqual(expect.objectContaining({
            label: 'connectedServices.diagnostics.status.provider_session_state_unavailable_for_resume',
            testID: 'session-connected-services-auth-switch-retry-required',
            tone: 'warning',
            onPress: expect.any(Function),
        }));
        expect(modalAlertMock).toHaveBeenCalledWith(
            'connectedServices.diagnostics.title.provider_session_state_unavailable_for_resume',
            bodyKey,
            expect.any(Array),
        );

        const alertButtons = modalAlertMock.mock.calls[0]?.[2] as Array<{
            text: string;
            onPress?: () => void;
        }>;
        expect(alertButtons).toEqual([
            expect.objectContaining({
                text: 'common.continue',
                onPress: expect.any(Function),
            }),
            expect.objectContaining({
                text: 'connectedServices.title',
                onPress: expect.any(Function),
            }),
            expect.objectContaining({
                text: 'connectedServices.detail.actions.reconnect',
                onPress: expect.any(Function),
            }),
            expect.objectContaining({
                text: 'connectedServices.providerStateSharing.title',
                onPress: expect.any(Function),
            }),
            expect.objectContaining({
                text: 'common.cancel',
                onPress: expect.any(Function),
            }),
        ]);

        alertButtons.find((button) => button.text === 'connectedServices.title')?.onPress?.();
        expectConnectSheet({ pluginId: 'happier.agent.codex', localId: 'openai-codex' });
        expect(routerPushMock).not.toHaveBeenCalledWith('/(app)/settings/connected-services');
        alertButtons.find((button) => button.text === 'connectedServices.providerStateSharing.title')?.onPress?.();
        expect(routerPushMock.mock.calls.map(([route]) => route)).toContain('/(app)/settings/connected-services/provider-state-sharing');
        alertButtons.find((button) => button.text === 'connectedServices.detail.actions.reconnect')?.onPress?.();
        expectConnectSheet({ pluginId: 'happier.agent.codex', localId: 'openai-codex' }, 'happier');

        modalAlertMock.mockClear();
        hook.getCurrent().statusBadges[0]?.onPress?.();
        expect(modalAlertMock).toHaveBeenCalledWith(
            'connectedServices.diagnostics.title.provider_session_state_unavailable_for_resume',
            bodyKey,
            expect.any(Array),
        );

        await act(async () => {
            alertButtons.find((button) => button.text === 'common.continue')?.onPress?.();
            await Promise.resolve();
        });
        expect((hook.getCurrent() as { actionableState?: unknown }).actionableState).toBeNull();

        await act(async () => {
            alertButtons.find((button) => button.text === 'newSession.connectedServiceSwitchUnavailable.startFreshAction')?.onPress?.();
            await Promise.resolve();
        });
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledTimes(1);
        expect(modalConfirmMock).not.toHaveBeenCalled();
    });

    it('surfaces switch verification diagnostics through the shared presentation instead of generic failure copy', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'provider_account_adoption_mismatch',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                uxDiagnostic: {
                    code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerAccountAdoptionMismatch,
                    failurePhase: 'post_switch_verification',
                    source: 'manual_auth_switch',
                    serviceId: CODEX_SERVICE_KEY,
                    agentId: 'codex',
                    profileId: 'happier',
                    retryable: true,
                    suggestedActions: [
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.retry,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.startFreshUnderSelectedAccount,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.resumeCurrentAccount,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.openConnectedAccounts,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.reconnectProfile,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.enableStateSharing,
                        CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.dismiss,
                    ],
                },
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(routerPushMock).not.toHaveBeenCalled();
        expect(modalAlertMock.mock.calls[0]?.[0]).toBe('connectedServices.diagnostics.title.provider_account_adoption_mismatch');
        expect(modalAlertMock.mock.calls[0]?.[1]).toBe('connectedServices.diagnostics.body.provider_account_adoption_mismatch');
        const alertButtons = modalAlertMock.mock.calls[0]?.[2] as Array<{
            text: string;
            onPress?: () => void;
        }>;
        expect(alertButtons).toEqual([
            expect.objectContaining({ text: 'common.retry', onPress: expect.any(Function) }),
            expect.objectContaining({ text: 'common.continue', onPress: expect.any(Function) }),
            expect.objectContaining({ text: 'connectedServices.title', onPress: expect.any(Function) }),
            expect.objectContaining({ text: 'connectedServices.detail.actions.reconnect', onPress: expect.any(Function) }),
            expect.objectContaining({ text: 'connectedServices.providerStateSharing.title', onPress: expect.any(Function) }),
            expect.objectContaining({ text: 'common.cancel', onPress: expect.any(Function) }),
        ]);
        alertButtons.find((button) => button.text === 'connectedServices.title')?.onPress?.();
        expectConnectSheet({ pluginId: 'happier.agent.codex', localId: 'openai-codex' });
        expect(routerPushMock).not.toHaveBeenCalledWith('/(app)/settings/connected-services');
        alertButtons.find((button) => button.text === 'connectedServices.providerStateSharing.title')?.onPress?.();
        expect(routerPushMock.mock.calls.map(([route]) => route)).toContain('/(app)/settings/connected-services/provider-state-sharing');
        alertButtons.find((button) => button.text === 'connectedServices.detail.actions.reconnect')?.onPress?.();
        expectConnectSheet({ pluginId: 'happier.agent.codex', localId: 'openai-codex' }, 'happier');
        await act(async () => {
            alertButtons.find((button) => button.text === 'newSession.connectedServiceSwitchUnavailable.startFreshAction')?.onPress?.();
            await Promise.resolve();
        });
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledTimes(1);
        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(modalAlertMock).not.toHaveBeenCalledWith(
            'common.error',
            'connectedServices.authSwitch.switchFailed',
        );
    });

    it('shows the saved-secret refusal returned by the account switch Action', async () => {
        const { readSessionConnectedServiceAuthSwitchActionResult } = await import('@/sync/ops/connectedServices/sessionAuthSwitch');
        const { presentSessionAuthSwitchFailure } = await import('@/components/sessions/presentation/sessionRuntimeIssuePresentation');
        const code = 'saved_secret_account_snapshot_unavailable';
        seedCodexProfile();
        setSessionConnectedServiceAuthBindingMock.mockImplementationOnce(async () =>
            readSessionConnectedServiceAuthSwitchActionResult({ ok: false, errorCode: code, error: code }));

        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
            applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1',
            agentId: 'codex',
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
            sessionMetadata: { connectedServices: { v: 1, bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } } } },
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
                connectedServicesProviderStateSharingSettingsV1: {
                    v: 1,
                    defaults: { configMode: 'linked', stateMode: 'shared' },
                    byAgentId: {},
                    acknowledgedRisksByAgentId: {},
                },
            },
            switchingDisabledReason: null,
        }));

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected', selection: 'profile', profileId: 'happier',
            });
        });

        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledOnce();
        expect(modalAlertMock).toHaveBeenCalledWith(
            'common.error', presentSessionAuthSwitchFailure(code), expect.any(Array),
        );
    });

    it('uses structured switch diagnostics with body params instead of generic provider-state-sharing copy', async () => {
        setSessionConnectedServiceAuthBindingMock.mockResolvedValueOnce({
            ok: false,
            errorCode: 'provider_state_sharing_unavailable',
            serviceId: CODEX_SERVICE_KEY,
            diagnostics: {
                uxDiagnostic: {
                    code: 'provider_session_state_unavailable_for_resume',
                    failurePhase: 'continuity',
                    source: 'manual_auth_switch',
                    serviceId: CODEX_SERVICE_KEY,
                    agentId: 'opencode',
                    retryable: false,
                    suggestedActions: ['dismiss'],
                    diagnostics: {
                        reason: 'opencode_restart_rematerialize_required',
                    },
                },
            },
        });
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CODEX_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CODEX_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'happier',
            });
            await Promise.resolve();
        });

        expect(modalAlertMock).toHaveBeenCalledWith(
            'connectedServices.diagnostics.title.provider_session_state_unavailable_for_resume',
            'connectedServices.diagnostics.body.provider_session_state_unavailable_for_resume',
            expect.any(Array),
        );
        expect(modalAlertMock).not.toHaveBeenCalledWith(
            'common.error',
            'connectedServices.authSwitch.errors.providerStateSharingUnavailable',
        );
    });

    it('recovers the active Codex connected profile from the runtime descriptor when session bindings are missing', async () => {
        seedCodexProfile();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'codex',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CODEX_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    agentRuntimeDescriptorV1: {
                        v: 1,
                        agentId: 'codex',
                        provider: {
                            backendMode: 'appServer',
                            home: 'connectedService',
                            connectedServiceId: 'openai-codex',
                            connectedServiceProfileId: 'happier',
                            providerExtra: {
                                owner: 'codex',
                                schemaId: 'codex.agentRuntimeDescriptorExtra',
                                v: 1,
                                runtimeAffinity: {
                                    backendMode: 'appServer',
                                    home: 'connectedService',
                                    connectedServiceId: 'openai-codex',
                                    connectedServiceProfileId: 'happier',
                                },
                            },
                        },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
            .toBe('Codex · Happier');
    });

    it('labels native session auth with the compact native label', async () => {

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label).toBe('connectedServices.authModal.nativeAuthTitle');
    });

    it('renders a stable existing-session auth chip test id', async () => {

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const chip = hook.getCurrent().connectedServicesAuthChip;
        const renderedChip = chip?.render({
            chipStyle: () => null,
            iconColor: 'currentColor',
            showLabel: true,
            textStyle: null,
            countTextStyle: null,
            chipAnchorRef: { current: null },
            popoverAnchorRef: { current: null },
            toggleCollapsedPopover: vi.fn(),
        }) as React.ReactElement<{ testID?: string }> | undefined;

        expect(renderedChip?.props.testID).toBe('session-connected-services-auth-chip');
    });

    it('opens connected service settings from the existing-session auth chip', async () => {

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const requestClose = vi.fn();
        const props = renderChipPopover(hook);
        props.resolveOptionAvailability({
            serviceId: CLAUDE_SERVICE_KEY,
            binding: { source: 'connected', selection: 'profile', profileId: 'work' },
        });

        const popoverRenderer = hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.renderContent;
        if (typeof popoverRenderer !== 'function') throw new Error('Expected renderContent');
        const content = popoverRenderer({ requestClose, maxHeight: 320 }) as {
            props: { onOpenSettings: (serviceId: string, anchor?: import('@/components/ui/popover/_types').PopoverAnchor) => void };
        };
        content.props.onOpenSettings(CLAUDE_SERVICE_KEY);

        expect(requestClose).toHaveBeenCalledOnce();
        expectConnectSheet({ pluginId: 'happier.agent.claude', localId: 'anthropic' });
        expect(routerPushMock).not.toHaveBeenCalled();
        const modalProps = modalShowMock.mock.calls.at(-1)?.[0].props;
        if (typeof modalProps?.onResult !== 'function') throw new Error('Expected the sheet result boundary');
        await act(async () => {
            modalProps.onResult({ kind: 'selected', account: {
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work',
            } });
        });
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith(expect.objectContaining({
            bindings: expect.objectContaining({ v: 2, bindingsByServiceId: expect.objectContaining({
                [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
            }) }),
        }));
    });

    it.each(['available', 'limit_reached', 'rule changed meanwhile'] as const)('applies a Team account at the press with its witnesses and the Team visibility it requires (%s)', async (readinessKind) => {
        const selection = {
            source: 'team_resource' as const,
            resourceId: 'resource-1',
            deliveryMode: 'direct' as const,
            disclosedMember: {
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
                accountId: 'shared-account',
            },
        };
        const resource: TeamCredentialResourceCatalogEntryV1 = {
            id: 'resource-1',
            teamId: 'team-1',
            displayName: { content: { t: 'plain', v: 'Shared Claude' }, recipientEnvelope: null },
            sourceOwnerDisplayName: null,
            resourceRevision: 4,
            readiness: readinessKind !== 'limit_reached' ? { kind: 'available' as const }
                : { kind: 'limit_reached' as const, metric: 'inference_requests' as const, resetsAtUtc: '2026-11-18T00:00:00Z' },
            recoveryAction: null,
            mayBroker: false,
            mayReceiveDirect: true,
            directMaterialState: 'current' as const,
            sessionUsePolicy: 'team_visibility_required' as const,
            usageCapabilities: {
                inferenceRequests: 'available' as const,
                totalTokens: 'unavailable' as const,
                costUsd: 'unavailable' as const,
                limitCoverage: 'unavailable' as const,
            },
            providerModels: [],
            connectedServiceSelections: [selection],
            sourcePresentation: {
                kind: 'connected_service' as const,
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
            },
        };
        const catalog = { resources: [readinessKind === 'rule changed meanwhile'
            ? { ...resource, sessionUsePolicy: 'personal_allowed' as const } : resource] };
        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1',
            agentId: 'claude',
            // A bundled Agent keeps its unqualified released routing id, so its
            // durable identity cannot be parsed back out of `agentId`. The
            // session surface supplies it from the Agent catalog entry, exactly
            // as the sibling quota-profile reader does; without it a Team
            // credential slot has no consumer and the switch fails closed.
            agentIdentity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            teamCredentialResources: catalog.resources,
            teamCredentialDisplayNames: { 'resource-1': 'Shared Claude' },
            teamNameById: { 'team-1': 'Acme' },
            sessionMetadata: {
                connectedServices: {
                    v: 2,
                    bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                },
            },
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
            },
            switchingDisabledReason: null,
            sessionActive: false,
        }));

        const props = renderChipPopover(hook);
        expect(props.teamCredentialResources).toEqual(catalog.resources);
        expect(props.teamNameById).toEqual({ 'team-1': 'Acme' });
        if (readinessKind === 'rule changed meanwhile') {
            // The picker said nothing about the Team; the rule arrives while the computer is still being asked.
            let answer = () => {};
            routingReadGate.current = new Promise(resolve => { answer = resolve; });
            props.setBindingForService(CLAUDE_SERVICE_KEY, selection);
            catalog.resources = [resource];
            await hook.rerender();
            routingReadGate.current = null;
            answer();
            await vi.waitFor(() => expect(modalAlertMock).toHaveBeenCalledWith('common.error', 'teams.credentials.edit.conflict'));
            expect(setSessionConnectedServiceAuthBindingMock).not.toHaveBeenCalled();
            return;
        }
        await act(async () => {
            props.setBindingForService(CLAUDE_SERVICE_KEY, selection);
            await Promise.resolve();
        });
        expect(modalConfirmMock).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledOnce());
        // The canonical writer emits the full declared service set: the Team
        // selection under its qualified key, and native for the declared
        // service this edit did not touch.
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith(expect.objectContaining({
            teamVisibilityGrantConsent: { teamId: 'team-1' },
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: selection,
                    [CLAUDE_SUBSCRIPTION_SERVICE_KEY]: { source: 'native' },
                },
            },
            // The Team witness rides the same mutation: one intent per declared
            // purpose for this service, under the explicitly supplied Agent
            // catalog identity (never parsed back out of the unqualified routing
            // id), binding resource-1 at its observed revision 4 for the direct
            // route the picker authored.
            teamCredentialBindings: [{
                v: 1,
                slot: {
                    kind: 'connected_service_purpose',
                    purpose: {
                        consumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                        purpose: 'primary',
                    },
                },
                resourceId: 'resource-1',
                expectedResourceRevision: 4,
                deliveryMode: 'direct',
            }],
            // The previous slot held no Team resource (it was native), so the
            // previous-slot witness is the explicit clear: same slot identity,
            // null resource.
            previousTeamCredentialBindings: [{
                v: 1,
                slot: {
                    kind: 'connected_service_purpose',
                    purpose: {
                        consumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
                        purpose: 'primary',
                    },
                },
                resourceId: null,
            }],
        }));
    });

    it('closes the auth popover before starting an existing-session auth switch', async () => {
        const switchOrder: string[] = [];
        setSessionConnectedServiceAuthBindingMock.mockImplementationOnce(() => {
            switchOrder.push('rpc');
            return Promise.resolve({ ok: true, action: 'restart_requested' });
        });

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
            }),
        );

        const requestClose = vi.fn(() => {
            switchOrder.push('close');
        });
        const popoverRenderer = hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.renderContent;
        if (typeof popoverRenderer !== 'function') throw new Error('Expected renderContent');
        const content = popoverRenderer({ requestClose, maxHeight: 320 }) as { props: PopoverContentProps };

        await act(async () => {
            content.props.setBindingForService(CLAUDE_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'work',
            });
            await Promise.resolve();
        });

        expect(requestClose).toHaveBeenCalledOnce();
        expect(switchOrder.slice(0, 2)).toEqual(['close', 'rpc']);
    });

    it('delegates active-session consent and mutation to the Action callback', async () => {

        const hook = await renderHook(() => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1',
            agentId: 'claude',
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            sessionMetadata: {
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                },
            },
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
            },
            switchingDisabledReason: null,
            sessionActive: true,
        }));

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CLAUDE_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'work',
            });
            await Promise.resolve();
        });

        expect(modalConfirmMock).not.toHaveBeenCalled();
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledOnce();
    });

    it('says once that the Session restarts while an account change waits for the running answer', async () => {
        const { SessionInstrumentStrip } = await import('@/components/sessions/agentInput/instrumentStrip/SessionInstrumentStrip');
        const { resolveSessionViewConnectionStatus } = await import('@/components/sessions/shell/view/resolveSessionViewConnectionStatus');
        const metadataOn = (binding: object): unknown => ({ connectedServices: { v: 1, bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: binding } } });
        const work = { source: 'connected', selection: 'profile', profileId: 'work' } as const;
        const settings = { connectedServicesDefaultProfileByServiceId: {} };
        const restartingText = t('connectedServices.authSwitch.status.restarting');
        let current: ReturnType<typeof useSessionConnectedServicesAuthSwitch> | null = null;
        // What stands above the field: the Session's status line, with the badges of this switch beside it.
        function StatusLine(props: Readonly<{ sessionActive: boolean; sessionMetadata: unknown }>) {
            const authSwitch = useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock, sessionId: 'session-1', agentId: 'claude', machineId: 'machine-1',
                serverId: 'server-1', connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, settings, switchingDisabledReason: null, ...props,
            });
            current = authSwitch;
            return <SessionInstrumentStrip statusBadges={authSwitch.statusBadges} connectionStatus={resolveSessionViewConnectionStatus({
                connectedServicesRestartState: authSwitch.restartState, restartingText, switchFailedText: 'Switch failed',
                inactiveStatusText: null, sessionStatusResuming: false, sessionStatusState: 'thinking', sessionStatusText: 'Working',
                sessionStatusColor: '#000', sessionStatusDotColor: '#000', sessionStatusPulsing: true,
            })} />;
        }
        const screen = await renderScreen(<StatusLine sessionActive={false} sessionMetadata={metadataOn({ source: 'native' })} />);
        const said = () => screen.getTextContent().split(restartingText).length - 1;
        expect(said()).toBe(0);

        const popover = renderChipPopover({ getCurrent: () => current! });
        await act(async () => { popover.setBindingForService(CLAUDE_SERVICE_KEY, work); await Promise.resolve(); });
        expect(said()).toBe(1);

        await screen.update(<StatusLine sessionActive sessionMetadata={metadataOn({ source: 'native' })} />);
        expect(said()).toBe(1);

        await screen.update(<StatusLine sessionActive sessionMetadata={metadataOn(work)} />);
        expect(said()).toBe(0);
        await screen.unmount();
    });

    it('stops restarting when daemon materializes the selected group with its active profile id', async () => {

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
                v4Account({ pluginId: 'happier.agent.claude', localId: 'anthropic',
                    accountId: 'backup', kind: 'token', displayName: 'Backup' }),
                v4Account({
                    pluginId: 'happier.agent.claude',
                    localId: 'claude-subscription',
                    accountId: 'pro',
                    email: 'pro@example.com',
                    kind: 'oauth',
                    displayName: 'Pro',
                }),
            ],
            connectedAccountGroupsV4: [{
                v: 1,
                ref: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, groupId: 'team' },
                incarnation: 'team:1',
                displayName: 'Team pool',
                policy: { v: 1, strategy: 'least_limited', autoSwitch: true, switchOn: { usageLimit: true, authExpired: true, accountChanged: false, refreshFailure: true } },
                activeConnectedAccountId: 'work',
                generation: 3,
                runtimeStateRevision: 1,
                state: { status: 'ready' },
                createdAt: 0,
                updatedAt: 0,
                members: [
                    { v: 1, connectedAccountId: 'work', priority: 100, enabled: true, state: {}, createdAt: 0, updatedAt: 0 },
                    { v: 1, connectedAccountId: 'backup', priority: 90, enabled: true, state: {}, createdAt: 0, updatedAt: 0 },
                ],
            }],
            connectedServiceCredentialRevisionsV1: [],
        };

        type HookProps = Readonly<{
            sessionActive: boolean;
            sessionMetadata: unknown;
        }>;
        const nativeSessionMetadata: unknown = {
            connectedServices: {
                v: 1,
                bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
            },
        };
        const materializedGroupSessionMetadata: unknown = {
            connectedServices: {
                v: 1,
                bindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: {
                        source: 'connected',
                        selection: 'group',
                        groupId: 'team',
                        profileId: 'work',
                    },
                },
            },
        };
        const buildHookProps = (props: HookProps) => ({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1',
            agentId: 'claude',
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            sessionMetadata: props.sessionMetadata,
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
            },
            switchingDisabledReason: null,
            sessionActive: props.sessionActive,
        } as const);

        const hook = await renderHook(
            (props: HookProps) => useSessionConnectedServicesAuthSwitch(buildHookProps(props)),
            {
                initialProps: {
                    sessionActive: false,
                    sessionMetadata: nativeSessionMetadata,
                },
            },
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CLAUDE_SERVICE_KEY, {
                source: 'connected',
                selection: 'group',
                groupId: 'team',
            });
            await Promise.resolve();
        });

        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledWith(expect.objectContaining({
            expectedGroupGenerationByServiceId: { [CLAUDE_SERVICE_KEY]: 3 },
            bindings: {
                v: 2,
                bindingsByServiceId: {
                    [CLAUDE_SERVICE_KEY]: {
                        source: 'connected',
                        selection: 'group',
                        groupId: 'team',
                    },
                    'happier.agent.claude/claude-subscription': { source: 'native' },
                },
            },
        }));

        expect(hook.getCurrent().restartState?.status).toBe('restarting');

        await hook.rerender({
            sessionActive: true,
            sessionMetadata: materializedGroupSessionMetadata,
        });

        expect(hook.getCurrent().statusBadges).toEqual([]);

        await hook.rerender({ sessionActive: true, sessionMetadata: {
            connectedServices: { v: 2, bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: {
                source: 'connected', selection: 'group', groupId: 'team',
                profileId: 'work', appliedProfileId: 'backup',
            } } },
        } });
        expect(renderChipPopover(hook).bindingsByServiceId[CLAUDE_SERVICE_KEY])
            .toMatchObject({ groupId: 'team', appliedProfileId: 'backup' });
        expect(hook.getCurrent().nativeSourceLabel).toContain('Backup');
        // A new runtime observation updates presentation; it cannot initiate a switch.
        expect(setSessionConnectedServiceAuthBindingMock).toHaveBeenCalledOnce();
    });

    it('exposes manual and daemon restart signals as shared restart state', async () => {
        const startedAtMs = Date.now();

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
                sessionActive: false,
                intentionalRestartSignals: [{
                    status: 'restarting',
                    attemptId: `connected-service-account-switch:manual:${startedAtMs}`,
                    reason: 'manual_auth_switch',
                    startedAtMs,
                }],
            } as Parameters<typeof useSessionConnectedServicesAuthSwitch>[0] & {
                intentionalRestartSignals: ReadonlyArray<{
                    status: 'restarting';
                    attemptId: string;
                    reason: 'manual_auth_switch';
                    startedAtMs: number;
                }>;
            }),
        );

        expect((hook.getCurrent() as { restartState?: unknown }).restartState).toEqual({
            status: 'restarting',
            attemptId: `connected-service-account-switch:manual:${startedAtMs}`,
            reason: 'manual_auth_switch',
            startedAtMs,
        });
    });

    it('keeps restart state when the restart acknowledgement times out', async () => {
        setSessionConnectedServiceAuthBindingMock.mockRejectedValueOnce(
            Object.assign(new Error('RPC timeout'), { rpcErrorCode: 'timeout' }),
        );

        const hook = await renderHook(() =>
            useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                    },
                },
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
                sessionActive: false,
            }),
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CLAUDE_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'work',
            });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(modalAlertMock).not.toHaveBeenCalled();
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
            .toContain('Work');
        expect(hook.getCurrent().restartState?.status).toBe('restarting');
    });

    it('exits a timed-out restart when active session evidence still has the old binding', async () => {
        setSessionConnectedServiceAuthBindingMock.mockRejectedValueOnce(
            Object.assign(new Error('RPC timeout'), { rpcErrorCode: 'timeout' }),
        );

        type HookProps = Readonly<{
            sessionActive: boolean;
            sessionMetadata: unknown;
        }>;
        const nativeSessionMetadata: unknown = {
            connectedServices: {
                v: 1,
                bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
            },
        };
        const buildHookProps = (props: HookProps) => ({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
            sessionId: 'session-1',
            agentId: 'claude',
            machineId: 'machine-1',
            serverId: 'server-1',
            connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
            sessionMetadata: props.sessionMetadata,
            settings: {
                connectedServicesDefaultProfileByServiceId: {},
            },
            switchingDisabledReason: null,
            sessionActive: props.sessionActive,
        } as const);

        const hook = await renderHook(
            (props: HookProps) => useSessionConnectedServicesAuthSwitch(buildHookProps(props)),
            {
                initialProps: {
                    sessionActive: false,
                    sessionMetadata: nativeSessionMetadata,
                },
            },
        );

        const props = renderChipPopover(hook);
        await act(async () => {
            props.setBindingForService(CLAUDE_SERVICE_KEY, {
                source: 'connected',
                selection: 'profile',
                profileId: 'work',
            });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(hook.getCurrent().restartState?.status).toBe('restarting');

        await hook.rerender({
            sessionActive: true,
            sessionMetadata: nativeSessionMetadata,
        });

        expect(modalAlertMock).not.toHaveBeenCalled();
        expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
            .not.toContain('Work');
        expect(hook.getCurrent().statusBadges).toEqual([
            expect.objectContaining({
                key: 'connected-services-auth-switch-retry',
                testID: 'session-connected-services-auth-switch-retry-status',
                tone: 'warning',
            }),
        ]);
    });

    it.each(['failed', 'terminal'] as const)('settles a timed-out restart on typed %s evidence without scheduling timers', async (outcome) => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        try {
            setSessionConnectedServiceAuthBindingMock.mockImplementationOnce(async () => {
                // The daemon can commit its failure before the request times out locally.
                vi.setSystemTime(2_000);
                throw Object.assign(new Error('RPC timeout'), { rpcErrorCode: 'timeout' });
            });
            type HookProps = Readonly<{ events: readonly SessionIntentionalRestartSourceEvent[] }>;
            const initialProps: HookProps = { events: [] };
            const hook = await renderHook((props: HookProps) => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1', agentId: 'claude', machineId: 'machine-1', serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: { connectedServices: { v: 1, bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } } } },
                settings: { connectedServicesDefaultProfileByServiceId: {} },
                switchingDisabledReason: null, sessionActive: false,
                intentionalRestartSignals: deriveSessionIntentionalRestartSignals({ runtimeIssue: null, events: props.events }),
            }), { initialProps });
            const props = renderChipPopover(hook);
            await act(async () => {
                props.setBindingForService(CLAUDE_SERVICE_KEY, { source: 'connected', selection: 'profile', profileId: 'work' });
            });
            expect(hook.getCurrent().restartState?.status).toBe('restarting');
            expect(vi.getTimerCount()).toBe(0);
            // Elapsed time is not failure evidence; there must be no guessing wakeups.
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(hook.getCurrent().restartState?.status).toBe('restarting');
            expect(vi.getTimerCount()).toBe(0);
            await hook.rerender({ events: [{ createdAtMs: 1_500, event: {
                type: 'connected-service-account-switch-attempt', ok: false, action: 'restart_requested',
                attemptedContinuityMode: 'restart', outcome,
            } }] });
            expect(hook.getCurrent().restartState?.status).toBe('failed');
            expect(hook.getCurrent().statusBadges).toEqual([expect.objectContaining({ key: 'connected-services-auth-switch-retry' })]);
            expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label).not.toContain('Work');
            expect(modalAlertMock).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
            await hook.unmount();
        } finally { vi.useRealTimers(); }
    });

    it.each([
        { activeAt: 2_500 },
        { latestReadyEventAt: 2_500 },
        { latestTurnStatus: 'completed' as const, latestTurnStatusObservedAt: 2_500 },
    ])('consumes typed recovery after restart failure without timers: %j', async (evidence) => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        try {
            const nativeMetadata = { connectedServices: { v: 1, bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } } } };
            const connectedMetadata = { connectedServices: { v: 1, bindingsByServiceId: {
                [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
            } } };
            type HookProps = Readonly<{
                events: readonly SessionIntentionalRestartSourceEvent[];
                sessionMetadata: unknown;
            }>;
            storage.getState().applySessions([createSessionFixture({ id: 'session-1', serverId: 'server-1', activeAt: 999 })]);
            const initialProps: HookProps = { events: [], sessionMetadata: nativeMetadata };
            const hook = await renderHook((props: HookProps) => useSessionConnectedServicesAuthSwitch({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1', agentId: 'claude', machineId: 'machine-1', serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS, sessionMetadata: props.sessionMetadata,
                settings: { connectedServicesDefaultProfileByServiceId: {} },
                switchingDisabledReason: null, sessionActive: false,
                intentionalRestartSignals: deriveSessionIntentionalRestartSignals({ runtimeIssue: null, events: props.events }),
            }), { initialProps });
            await act(async () => {
                renderChipPopover(hook).setBindingForService(CLAUDE_SERVICE_KEY, { source: 'connected', selection: 'profile', profileId: 'work' });
            });
            expect(hook.getCurrent().restartState?.status).toBe('restarting');
            expect(vi.getTimerCount()).toBe(0);
            const events: readonly SessionIntentionalRestartSourceEvent[] = [{ createdAtMs: 2_000, event: {
                type: 'connected-service-account-switch-attempt', ok: false, action: 'restart_requested',
                attemptedContinuityMode: 'restart', outcome: 'failed',
            } }];
            await hook.rerender({ events, sessionMetadata: nativeMetadata });
            expect(hook.getCurrent().restartState?.status).toBe('failed');
            await act(async () => {
                if (typeof evidence.latestReadyEventAt === 'number') {
                    storage.getState().applyMessages('session-1', [{
                        id: 'recovery-ready', localId: null, createdAt: evidence.latestReadyEventAt,
                        isSidechain: false, role: 'event', content: { type: 'ready' },
                    }]);
                } else {
                    storage.getState().applySessions([{ ...storage.getState().sessions['session-1'], ...evidence }]);
                }
            });
            await hook.rerender({ events, sessionMetadata: connectedMetadata });
            expect(hook.getCurrent().restartState).toBeNull();
            expect(hook.getCurrent().statusBadges).toEqual([]);
            expect(vi.getTimerCount()).toBe(0);
            await hook.unmount();
        } finally { vi.useRealTimers(); }
    });

    it('clears retry state when late authoritative evidence applies the requested binding', async () => {
        vi.useFakeTimers();
        try {
            setSessionConnectedServiceAuthBindingMock.mockRejectedValueOnce(
                Object.assign(new Error('RPC timeout'), { rpcErrorCode: 'timeout' }),
            );

            type HookProps = Readonly<{
                sessionActive: boolean;
                sessionMetadata: unknown;
            }>;
            const nativeSessionMetadata: unknown = {
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: { [CLAUDE_SERVICE_KEY]: { source: 'native' } },
                },
            };
            const connectedSessionMetadata: unknown = {
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: {
                        [CLAUDE_SERVICE_KEY]: { source: 'connected', selection: 'profile', profileId: 'work' },
                    },
                },
            };
            const buildHookProps = (props: HookProps) => ({
                applyBinding: setSessionConnectedServiceAuthBindingMock,
                sessionId: 'session-1',
                agentId: 'claude',
                machineId: 'machine-1',
                serverId: 'server-1',
                connectedAccounts: CLAUDE_CONNECTED_ACCOUNTS,
                sessionMetadata: props.sessionMetadata,
                settings: {
                    connectedServicesDefaultProfileByServiceId: {},
                },
                switchingDisabledReason: null,
                sessionActive: props.sessionActive,
            } as const);

            const hook = await renderHook(
                (props: HookProps) => useSessionConnectedServicesAuthSwitch(buildHookProps(props)),
                {
                    initialProps: {
                        sessionActive: false,
                        sessionMetadata: nativeSessionMetadata,
                    },
                },
            );

            const props = renderChipPopover(hook);
            await act(async () => {
                props.setBindingForService(CLAUDE_SERVICE_KEY, {
                    source: 'connected',
                    selection: 'profile',
                    profileId: 'work',
                });
                await Promise.resolve();
                await Promise.resolve();
            });

            await hook.rerender({ sessionActive: true, sessionMetadata: nativeSessionMetadata });
            expect(hook.getCurrent().statusBadges).toEqual([
                expect.objectContaining({
                    key: 'connected-services-auth-switch-retry',
                }),
            ]);

            await hook.rerender({
                sessionActive: true,
                sessionMetadata: connectedSessionMetadata,
            });

            expect(hook.getCurrent().connectedServicesAuthChip?.collapsedContentPopover?.label)
                .toContain('Work');
            expect(hook.getCurrent().statusBadges).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });
});
