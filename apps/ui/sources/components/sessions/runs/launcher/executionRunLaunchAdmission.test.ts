import { reviewReviewersForEngineIdsV1, reviewReviewerIdsForStartV1, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AIBackendProfileSchema, SavedSecretSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { FeatureGatesSchema } from '@happier-dev/protocol/features/payload/featureGatesSchema';
import { SessionCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialProviderModelSelectionV1Schema, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceDiscoverInputV1Schema } from '@happier-dev/protocol/teams';
import { RPC_METHODS, SESSION_RPC_METHODS, DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc';
import { createProviderBindingSecurityFingerprintV1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { projectProviderModelSourceStateV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { MachineAgentInventoryItemSchema, type CapabilitiesDescribeResponse } from '@happier-dev/protocol/capabilities';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol/providers/model-selection';
import { buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { SessionExecutionRunPendingEnqueueRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { StoredSessionSharedMetadataV1Schema, createSessionOwnerMetadataV1, projectAdmittedSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewEngineListItemSchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { ScmComparisonCaptureOutputSchema, ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';
import { createScmCapabilities } from '@happier-dev/protocol/scm/capabilities';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';

import { createDeferred, createMachineFixture, createPlainMachineRowFixture, createPlainAccountEncryptionCurrentnessFixture, createRenderCommitCounter, createSessionFixture, renderHook, renderScreen, standardCleanup, useRenderCommitCounter } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { isConcurrentOrdinarySessionListHome, startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { useSessionExecutionRunLaunchability } from '@/hooks/session/useSessionExecutionRunLaunchability';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createModalModuleMock } from '@/dev/testkit/mocks/modal';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveSessionActionDefaultBackend } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { Modal } from '@/modal';
import { t } from '@/text';
import { createPluginActionInputSelectionHostApiHandler } from '@/components/plugins/surfaces/pluginActionInputSelectionHostApi';
import type { ConnectSheetContentProps } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { teamCapabilitiesFixture, teamCredentialDisplayNameFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS, BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import { createAccountTokenForTests, createHomeGovernanceHarness, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderModelProjectionFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { resetTeamsDirectoryEngineForTests } from '@/sync/engine/teams/teamsDirectoryEngine';
import { resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';
import { ensureSessionDraftRepositoryHydrated } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createArtifactListHttpResponse, createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS } from '@/dev/testkit/fixtures/accountToken';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import type { AuthCredentials } from '@/auth/storage/authCredentials';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import '@/sync/syncEngine';
import { SessionInteractiveExecutionRunDraftView } from './SessionInteractiveExecutionRunDraftView';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRowsListResponseV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { applyProfileCatalogSnapshot, getProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } from '@/sync/store/settings/profileCatalogSnapshot';
import { refreshProfileCatalog, resetProfileCatalogEngineForTests } from '@/sync/engine/settings/profileCatalogEngine';
import { applyAcpCatalogSnapshot, beginAcpCatalogLoad, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { resetAcpCatalogEngineForTests } from '@/sync/engine/settings/acpCatalogEngine';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsCatalogV1Schema,
    ProviderConnectionsRowReadResponseV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';

import { useSessionAgentLauncher } from '@/components/sessions/agents/launch/useSessionAgentLauncher';
import { admitExecutionRunLaunchTarget } from './executionRunLaunchAdmission';
import { useExecutionRunLaunchContext } from './useExecutionRunLaunchContext';

type RpcRequest = Readonly<{ method: string; payload: unknown; serverId: string; serverUrl: string;
    token: string | undefined; requestId?: string; machineId?: string; sessionId?: string }>;
const boundary = vi.hoisted(() => ({
    rpc: vi.fn<(input: RpcRequest) => Promise<unknown>>(),
    sessionRpc: vi.fn<(input: RpcRequest) => Promise<unknown>>(),
    accountId: 'launch-account',
    frames: [] as Array<Readonly<{ event: string; payload: unknown }>>,
    httpPaths: [] as string[],
}));
let restoreExecutorModuleLoader: (() => void) | undefined;
let homeHarness: ReturnType<typeof createHomeGovernanceHarness> | undefined;
let reviewInventoryBoundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | undefined;
let mountedConcurrentHome = false;
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;

// Secure persistence, Home HTTP/RPC and native styling are replaced boundaries.
// Admission, exact scope retirement, credential policy, Action execution and resume are real.
installDisconnectedServerSocketBoundary((socket, serverUrl) => {
    configureConnectedServerSocketBoundary(socket);
    socket.emit = vi.fn((event: string, payload?: unknown) => {
        boundary.frames.push({ event, payload });
        return socket;
    });
    socket.emitWithAck = vi.fn(async (event: string, raw?: unknown): Promise<unknown> => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) {
            throw new Error('Malformed Socket RPC boundary request');
        }
        const separator = raw.method.indexOf(':');
        const targetId = raw.method.slice(0, separator);
        const method = raw.method.slice(separator + 1);
        const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        const profile = listServerProfiles().find(candidate => candidate.serverUrl === serverUrl);
        if (!profile || !serverUrl) throw new Error('RPC peer has no saved Home');
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { ok: true, result: { protocolVersion: 1, projection: reviewAgentProjection } };
        }
        const auth = socket.auth;
        const token = typeof auth === 'object' && typeof auth.token === 'string' ? auth.token : undefined;
        const request: RpcRequest = { method, payload: raw.params, serverId: resolveServerProfileScopeIdForIdentifier(profile.id),
            serverUrl, token,
            ...('requestId' in raw && typeof raw.requestId === 'string' ? { requestId: raw.requestId } : {}),
            ...(targetId === 'rejoined-session' ? { sessionId: targetId } : { machineId: targetId }) };
        return { ok: true, result: await (request.sessionId ? boundary.sessionRpc(request) : boundary.rpc(request)) };
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 1200, height: 800, scale: 1, fontScale: 1 }),
}));
vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const { createBrowserRecordStorageModuleMock } = await import('@/dev/testkit/mocks/browserRecordStorage');
    return createBrowserRecordStorageModuleMock();
});

function capabilityResponse(features: Readonly<{ secretReferenceOverlay: boolean; runScopedAgentBindings: boolean }>) {
    return { protocolVersion: 1, results: { 'cli.claude': { ok: true, checkedAt: Date.now(), data: MachineAgentInventoryItemSchema.parse({
        agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'status_only' },
        platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
    }) }, 'tool.executionRuns': {
        ok: true, checkedAt: 1, data: { protocolVersion: 2,
            backends: { claude: { available: true, intents: ['review'], supportsVendorResume: true } }, features: {
            detachedScope: true, startAndWait: true, exactInputResults: true, ...features,
        } },
    } } };
}

function describeCapabilityResponse(features: Readonly<{ secretReferenceOverlay: boolean; runScopedAgentBindings: boolean }>) {
    return { protocolVersion: 1, capabilities: [{ id: 'tool.executionRuns', kind: 'tool', protocol: {
        version: 2, available: true, features: { detachedScope: true, startAndWait: true, exactInputResults: true, ...features },
    } }], checklists: {} } satisfies CapabilitiesDescribeResponse;
}

const reviewAgentProjection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, installedPackagesById: {},
    agentsById: { claude: { id: 'claude', title: 'Claude', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude,
        providerRequirements: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude?.providerRequirements,
        capabilities: { surfaces: [], sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
    } }, actionsById: {}, familiesById: { providers: { family: 'providers', entriesById: Object.fromEntries(
        Object.values(BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS).map(row => [row.contributionKey, {
            id: row.contributionKey, pluginId: row.contributionKey.split('/')[0],
            provenance: row.provenance, sourceKind: 'bundled', definition: row.definition,
        }]),
    ) } }, resourcesById: {}, settingsById: {}, diagnostics: [] });

const supportedCapabilities = capabilityResponse({ secretReferenceOverlay: true, runScopedAgentBindings: true });
const supportedDescribeCapabilities = describeCapabilityResponse({ secretReferenceOverlay: true, runScopedAgentBindings: true });

/** Home HTTP remains below the real requester admission and resume owners. */
function installLaunchHomeHttpBoundary(request?: RuntimeFetch, recipient = false) {
    const sessionHttp = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
    setRuntimeFetch(createSessionReadBatchFetchBoundary(async (url, init) => {
        boundary.httpPaths.push(new URL(String(url)).pathname);
        const handled = await request?.(url, init);
        if (handled && handled.status !== 404) return handled;
        const inventoryResponse = recipient ? undefined : await reviewInventoryBoundary?.handle(new URL(String(url)), init);
        if (inventoryResponse) return inventoryResponse;
        const path = new URL(String(url)).pathname;
        if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
        if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
            return Response.json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [] }));
        }
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_launch_admission' },
                    ...(recipient ? { session: SessionCapabilitiesSchema.parse({
                        pendingInput: { protocolVersion: 3 },
                    }) } : {}) },
            }));
        }
        const machine = reviewInventoryBoundary?.machine ?? createPlainMachineRowFixture({ id: 'launch-machine', accountId: boundary.accountId });
        if (path === '/v1/machines') return Response.json(recipient ? [] : [machine]);
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body,
            id => !recipient && id === machine.id ? machine : null);
        if (path === '/v1/machines/launch-machine' && !recipient) return Response.json({ machine });
        if (path === '/v2/sessions/rejoined-session') {
            const session = storage.getState().sessions['rejoined-session'];
            if (!session) return Response.json({ error: 'Session not found' }, { status: 404 });
            const response = createPlainSessionByIdResponseFixture(session);
            return Response.json(recipient ? {
                ...response, session: { ...response.session, metadata: JSON.stringify(session.metadata) },
            } : response);
        }
        const sessionResponse = sessionHttp.handle(url, init);
        if (sessionResponse) return sessionResponse;
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
        return handled ?? Response.json({}, { status: 404 });
    }));
}

function activeProfileCatalog(profile: ReturnType<typeof AIBackendProfileSchema.parse>): Extract<ProfileCatalogSnapshotV1, { status: 'ready' }> {
    return { status: 'ready', authority: 'active', source: 'destination', diagnostics: [], referenceGuardRevision: 1,
        records: [{ record: { v: 1, id: profile.id, definition: { kind: 'legacy', profile },
            enabled: true, secretBindings: {}, promptStack: [], skillSeeds: [] }, revision: 1 }],
        controlRevision: 1, control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 0,
            migratedLogicalRevision: 1, inventory: [{ kind: 'account_row', id: profile.id, revision: 1 }] } } };
}

async function launchFixture(credentials?: AuthCredentials, recipient = false) {
    homeHarness = createHomeGovernanceHarness();
    const serverId = await homeHarness.addHome({ serverUrl: 'https://launch-admission.example.test', name: 'Launch test Home',
        serverIdentityId: 'srv_launch_admission', accountId: boundary.accountId, currentAccount: true, active: false,
        ...(credentials ? { credentials } : {}) });
    const profile = getServerProfileById(serverId);
    if (!profile) throw new Error('Launch fixture Home identity was not admitted');
    const home = { id: resolveServerProfileScopeIdForIdentifier(serverId), profileId: serverId, serverUrl: profile.serverUrl };
    reviewInventoryBoundary = recipient ? undefined : await createExternalActionAccountHttpBoundary({
        serverUrl: home.serverUrl, serverIdentityId: 'srv_launch_admission', accountId: boundary.accountId,
        machineId: 'launch-machine', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
        execute: () => ({ sessionId: null, items: [ReviewEngineListItemSchema.parse({
            engineId: 'claude', label: 'Claude', enabled: true, capabilities: { structuredNarration: true },
        })] }),
    });
    const requestedServerIds = [home.id];
    const bindingHook = await renderHook(() => useServerCredentialAccountScopeBindings(requestedServerIds));
    const accountLifetime = bindingHook.getCurrent().get(home.id);
    expect(accountLifetime?.isCurrent()).toBe(true);
    if (!accountLifetime) throw new Error('Credential boundary did not bind the test Account');
    applyAcpCatalogSnapshot(accountLifetime.scope, { status: 'ready', revision: 1, record: { v: 1, definitions: [] } }, true);
    const session = createSessionFixture({
        id: 'rejoined-session', serverId: home.id, active: recipient,
        ...(recipient ? { accessLevel: 'edit', metadataLayoutVersion: 1, metadata: MetadataSchema.parse(
            projectSessionSharedMetadataV1({ metadata: {
                agentPresentation: { agentId: 'opencode', label: 'OpenCode' },
                sessionModelsV1: { currentModelId: 'selected-model' },
                permissionMode: 'plan',
            } })),
        } : { metadata: {
            path: '/work/rejoined', host: 'test-host', homeDir: '/work', machineId: 'launch-machine',
            flavor: 'claude', claudeSessionId: 'retained-vendor-session',
        } }),
    });
    const machine = createHydratedPlainMachineFixture({ id: 'launch-machine', accountId: boundary.accountId, machine: { activeAt: Date.now(), metadata: {
        host: 'test-host', platform: 'linux', happyCliVersion: '0.0.0-test', homeDir: '/work', happyHomeDir: '/work/.happier',
    } } });
    storage.setState({
        // The focused Account is deliberately another Account. Exact resume must
        // retain the chooser's credential scope instead of borrowing this one.
        profileScope: { serverId: home.id, accountId: 'focused-other-account' },
        settingsScope: { serverId: home.id, accountId: 'focused-other-account' },
        sessions: { [session.id]: session }, machines: recipient ? {} : { [machine.id]: machine },
        machineListByServerId: { [home.id]: recipient ? [] : [machine] },
    });
    const input = {
        sessionId: session.id, serverId: home.id, session,
        exactSettings: settingsDefaults, settings: settingsDefaults, accountLifetime,
        machineId: machine.id, machineTarget: { machineId: machine.id, basePath: '/work/rejoined' },
        machineReachable: true, resumeCapabilityOptions: { accountSettings: settingsDefaults },
        defaultBackend: resolveSessionActionDefaultBackend({ session }),
        requirements: { secretReferenceOverlay: true, teamCredentialModel: true },
        readinessOperationId: 'review-selection',
    } satisfies Parameters<typeof admitExecutionRunLaunchTarget>[0];
    installLaunchHomeHttpBoundary(undefined, recipient);
    await publishMachineInventoryForTest(accountLifetime.scope, recipient ? [] : [machine]);
    return { home, bindingHook, input, session, machine };
}

/** The person's Machine runs the whole Review start and answers with its receipt. */
async function createReviewStartBoundary(params: Readonly<{ home: Awaited<ReturnType<typeof launchFixture>>['home'];
    machineId: string; sessionId: string | null; runId: string }>) {
    const relayedStarts: unknown[] = [];
    const { handle } = await createExternalActionAccountHttpBoundary({
        serverUrl: params.home.serverUrl, serverIdentityId: 'srv_launch_admission', accountId: boundary.accountId,
        machineId: params.machineId, actionId: 'review.start', tokenEpoch: 0,
        execute: (raw, { target }) => {
            const input = ReviewStartInputSchema.parse(raw);
            relayedStarts.push({ target, input });
            return { intent: 'review', sessionId: params.sessionId, reviewRound: { reviewId: 'started-review', roundOrdinal: 1 }, results: reviewReviewerIdsForStartV1(input).map(key => ({ key, ok: true,
                result: ExecutionRunStartResponseSchema.parse({ runId: params.runId, callId: `${params.runId}-call`, sidechainId: `${params.runId}-sidechain` }) })) };
        },
    });
    return { relayedStarts, handle };
}

/** Configure Home HTTP before the retained Account lifecycle can start catalog reads. */
async function retainInteractiveLaunchHome(home: Awaited<ReturnType<typeof launchFixture>>['home']) {
    await homeHarness!.selectHomes([home.profileId]);
    startConcurrentSessionCacheSync();
    mountedConcurrentHome = true;
    await vi.waitFor(() => expect(isConcurrentOrdinarySessionListHome(home.id)).toBe(true));
}

it('opens and sends the recipient’s conversation using only its Session projection', async () => {
    const { home, input, session } = await launchFixture(undefined, true);
    await retainInteractiveLaunchHome(home);
    storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
        sessions: { [session.id]: session } });
    await ensureSessionDraftRepositoryHydrated(input.accountLifetime.scope);
    boundary.sessionRpc.mockResolvedValue({ runId: 'run-shared', callId: 'call-shared', sidechainId: 'call-shared' });
    const onRunStarted = vi.fn();
    const pendingInputs: unknown[] = [];
    installLaunchHomeHttpBoundary(async (url, init) => {
        if (new URL(String(url)).pathname !== `/v2/sessions/${session.id}/execution-runs/run-shared/pending`
            || init?.method !== 'POST') return Response.json({}, { status: 404 });
        const input = SessionExecutionRunPendingEnqueueRequestV1Schema.parse(JSON.parse(String(init.body)));
        pendingInputs.push(input);
        const recipient = { kind: 'execution_run', runId: 'run-shared' };
        return Response.json({ didWrite: true, recipient, pendingVersion: 1, requestedAction: input.requestedAction,
            pending: { localId: input.localId, recipient, messageRole: input.messageRole, content: input.content,
                requestedAction: input.requestedAction, status: 'queued', position: 0, createdAt: 1, updatedAt: 1 },
        });
    }, true);
    const screen = await renderScreen(React.createElement(SessionInteractiveExecutionRunDraftView, {
        sessionId: session.id, serverId: home.id, initialText: 'Ask the Session’s Agent', onRunStarted,
    }));
    expect(screen.findByTestId('execution-run-session-selection'), screen.getTextContent()).not.toBeNull();
    expect(screen.getTextContent()).toContain('OpenCode · selected-model · Plan');
    expect(screen.getTextContent()).not.toContain('Checking which agents can run here');
    expect(screen.findByTestId('execution-run-start-blocked')).toBeNull();
    await screen.pressByTestIdAsync('session-composer-send');
    await vi.waitFor(() => expect(boundary.sessionRpc).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: session.id, method: SESSION_RPC_METHODS.EXECUTION_RUN_START,
    })));
    await vi.waitFor(() => expect(onRunStarted).toHaveBeenCalledWith('run-shared', undefined, expect.anything()));
    expect(pendingInputs).toEqual([expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({
        content: expect.objectContaining({ text: 'Ask the Session’s Agent' }),
    }) } })]);
    expect(pendingInputs[0]).not.toHaveProperty('targetMachineId');
});

it('offers a recipient no Agent work that only the owner can start', async () => {
    const { home, session } = await launchFixture(undefined, true);
    const launcher = await renderHook(() => useSessionAgentLauncher({
        sessionId: session.id, serverId: home.id, scopeId: 'recipient-launcher', session, subagents: [],
    }));
    expect(launcher.getCurrent()).toMatchObject({ unavailableReason: null, intents: [] });
});

it('admits an exact detached workspace without resuming or acquiring a Session', async () => {
    const { input, bindingHook } = await launchFixture();
    boundary.rpc.mockResolvedValue(supportedDescribeCapabilities);
    await expect(admitExecutionRunLaunchTarget({ ...input, sessionId: null, session: null,
        cwd: '/work/rejoined', defaultBackend: null })).resolves.toBeUndefined();
    expect(boundary.rpc.mock.calls.some(([call]) => call.machineId === 'launch-machine')).toBe(true);
    expect(boundary.sessionRpc).not.toHaveBeenCalled();
    await bindingHook.unmount();
});

it('probes the exact detached host only after its explicit Start wakes it', async () => {
    const { input, bindingHook } = await launchFixture();
    const wake = createDeferred<void>();
    let awake = false;
    let wakeRequested = false;
    boundary.rpc.mockImplementation(async request => {
        if (!awake || request.machineId !== input.machineId) throw new Error('probed before the exact Machine woke');
        return supportedDescribeCapabilities;
    });
    try {
        const admitted = admitExecutionRunLaunchTarget({ ...input, sessionId: null, session: null,
            cwd: '/work/rejoined', defaultBackend: null, machineReachable: false,
            wakeDetachedMachine: () => { wakeRequested = true; return wake.promise; } });
        void admitted.catch(() => {});
        expect(wakeRequested).toBe(true);
        expect(boundary.rpc).not.toHaveBeenCalled();
        awake = true;
        wake.resolve();
        await expect(admitted).resolves.toBeUndefined();
        expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({
            machineId: input.machineId, method: RPC_METHODS.CAPABILITIES_DESCRIBE,
        }));
        expect(boundary.sessionRpc).not.toHaveBeenCalled();
    } finally { await bindingHook.unmount(); }
});

it('keeps the typed wake refusal without probing a sleeping detached host', async () => {
    const { input, bindingHook } = await launchFixture();
    const failure = { ok: false as const, error: 'managed_power_required', errorCode: 'managed_power_required' };
    try {
        const admitted = admitExecutionRunLaunchTarget({ ...input, sessionId: null, session: null,
            cwd: '/work/rejoined', defaultBackend: null, machineReachable: false,
            wakeDetachedMachine: async () => { throw createActionExecuteFailureError(failure); } });
        await expect(admitted.catch(readActionFailureEnvelope)).resolves.toMatchObject(failure);
        expect(boundary.rpc).not.toHaveBeenCalled();
    } finally { await bindingHook.unmount(); }
});

it('reuses mounted detached protocol support without another Describe RPC', async () => {
    const { input, bindingHook } = await launchFixture();
    boundary.rpc.mockResolvedValue(supportedDescribeCapabilities);
    try {
        const { machineCapabilitiesDescribe } = await import('@/sync/ops/capabilities');
        const capability = await machineCapabilitiesDescribe(input.machineId!, {
            serverId: input.serverId, accountId: input.accountLifetime.scope.accountId });
        const detachedProtocolObservation = { machineId: input.machineId!, scope: input.accountLifetime.scope, capability };
        const describes = () => boundary.rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.CAPABILITIES_DESCRIBE).length;
        expect(describes()).toBe(1);
        await expect(admitExecutionRunLaunchTarget({ ...input, sessionId: null, session: null,
            cwd: '/work/rejoined', defaultBackend: null,
            detachedProtocolObservation, requirements: { secretReferenceOverlay: false, teamCredentialModel: false } })).resolves.toBeUndefined();
        expect(describes()).toBe(1);
        // The same Describe also contains the actual credential feature facts.
        await admitExecutionRunLaunchTarget({ ...input, sessionId: null, session: null, cwd: '/work/rejoined', defaultBackend: null,
            detachedProtocolObservation, requirements: { secretReferenceOverlay: true, teamCredentialModel: false } });
        expect(describes()).toBe(1);
        // A different Account's observation must never establish this launch's support.
        await admitExecutionRunLaunchTarget({ ...input, sessionId: null, session: null, cwd: '/work/rejoined', defaultBackend: null,
            detachedProtocolObservation: { ...detachedProtocolObservation,
                scope: { ...input.accountLifetime.scope, accountId: 'another-account' } } });
        expect(describes()).toBe(2);
    } finally { await bindingHook.unmount(); }
});

beforeEach(() => {
    resetAcpCatalogEngineForTests();
    resetAcpCatalogSnapshotsForTests();
    resetProfileCatalogEngineForTests();
    resetProfileCatalogSnapshotsForTests();
    boundary.accountId = 'launch-account';
    reviewInventoryBoundary = undefined;
    boundary.rpc.mockReset();
    boundary.sessionRpc.mockReset();
    boundary.frames.length = 0;
    boundary.httpPaths.length = 0;
    storage.setState(storage.getInitialState(), true);
    resetServerFeaturesClientForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
});

afterEach(async () => {
    restoreExecutorModuleLoader?.();
    restoreExecutorModuleLoader = undefined;
    standardCleanup();
    if (mountedConcurrentHome) stopConcurrentSessionCacheSync();
    mountedConcurrentHome = false;
    try { await homeHarness?.reset(); }
    finally { homeHarness = undefined; browser?.restore(); browser = undefined; }
    resetRuntimeFetch();
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    vi.restoreAllMocks();
    storage.setState(storage.getInitialState(), true);
});

describe('real execution Run launch admission', () => {
    it.each([true, false])('uses the reported Run inventory (populated: %s)', async (populated) => {
        const { input, session, machine, home } = await launchFixture();
        const activeMachine = { ...machine, active: true, activeAt: Date.now() };
        storage.setState({ settingsScope: input.accountLifetime.scope, profileScope: input.accountLifetime.scope,
            settings: { ...settingsDefaults, experiments: true, featureToggles: { 'execution.runs': true } },
            machines: { [machine.id]: activeMachine }, machineListByServerId: { [home.id]: [activeMachine] },
        });
        await publishMachineInventoryForTest(input.accountLifetime.scope, [activeMachine]);
        const tool = supportedCapabilities.results['tool.executionRuns'];
        const backends = populated ? tool.data.backends : {};
        boundary.rpc.mockResolvedValue({ ...supportedCapabilities, results: { ...supportedCapabilities.results,
            'tool.executionRuns': { ...tool, data: { ...tool.data, backends } },
        } });
        const hook = await renderHook(() => ({
            backends: useSessionExecutionRunLaunchability(session.id, session, input.serverId).executionRunsBackends,
            launcher: useSessionAgentLauncher({ sessionId: session.id, serverId: input.serverId,
                scopeId: 'owner-launcher', session, subagents: [] }),
        }));
        await vi.waitFor(() => expect(hook.getCurrent().backends).toMatchObject(backends));
        expect(hook.getCurrent().launcher.intents).toEqual(populated ? ['review'] : []);
        await hook.unmount();
    });

    it('does not rerender inactive launchability for unrelated settings while backend enablement still reaches admission', async () => {
        const { input, session, machine, home } = await launchFixture();
        storage.setState({ settingsScope: input.accountLifetime.scope, profileScope: input.accountLifetime.scope,
            settings: { ...settingsDefaults, experiments: true, featureToggles: { 'execution.runs': true } },
            machines: { [machine.id]: { ...machine, active: true, activeAt: Date.now() } },
            machineListByServerId: { [home.id]: [{ ...machine, active: true, activeAt: Date.now() }] },
        });
        await publishMachineInventoryForTest(input.accountLifetime.scope, [{ ...machine, active: true, activeAt: Date.now() }]);
        boundary.rpc.mockResolvedValue(supportedCapabilities);
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useSessionExecutionRunLaunchability(session.id, session, input.serverId);
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(hook.getCurrent().launchUnavailableReason).toBeNull();
        });
        counter.reset();
        await act(async () => storage.setState(state => ({ settings: { ...state.settings, showLineNumbers: !state.settings.showLineNumbers } })));
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        await act(async () => storage.setState(state => ({ settings: { ...state.settings,
            backendEnabledByTargetKey: { ...state.settings.backendEnabledByTargetKey, 'agent:happier.agent.claude/claude': false },
        } })));
        expect(counter.read().commits).toBeGreaterThan(0);
        expect(hook.getCurrent().launchUnavailableReason).toBe('sessionInactive');
        await act(async () => storage.setState(state => ({ settings: { ...state.settings,
            backendEnabledByTargetKey: { ...state.settings.backendEnabledByTargetKey, 'agent:happier.agent.claude/claude': true },
        } })));
        expect(hook.getCurrent().launchUnavailableReason).toBeNull();
    });

    it('keeps the shared launcher quiet for unrelated settings and delivers each consumed live preference', async () => {
        const { input, session } = await launchFixture();
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
            sessions: { [session.id]: { ...session, active: true } },
        });
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useExecutionRunLaunchContext(session.id, input.serverId);
        });
        expect(hook.getCurrent().enabledAgentIds).toContain('claude');
        counter.reset();
        await act(async () => storage.setState(state => ({ settings: { ...state.settings, showLineNumbers: !state.settings.showLineNumbers } })));
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        await act(async () => storage.setState(state => ({ settings: { ...state.settings,
            backendEnabledByTargetKey: { ...state.settings.backendEnabledByTargetKey, 'agent:happier.agent.claude/claude': false },
        } })));
        expect(hook.getCurrent().enabledAgentIds).not.toContain('claude');
        await act(async () => storage.setState(state => ({ settings: { ...state.settings,
            executionRunsNotifyParentOnCompletionDefault: !state.settings.executionRunsNotifyParentOnCompletionDefault,
        } })));
        expect(hook.getCurrent().settings.executionRunsNotifyParentOnCompletionDefault).toBe(!settingsDefaults.executionRunsNotifyParentOnCompletionDefault);
        const secrets = [SavedSecretSchema.parse({ id: 'legacy-launch-secret', name: 'Synthetic legacy secret',
            encryptedValue: { _isSecretValue: true, value: 'synthetic-test-value' }, createdAt: 1, updatedAt: 1 })];
        await act(async () => storage.setState(state => ({ settings: { ...state.settings, secrets } })));
        expect(hook.getCurrent().settings.secrets).toBe(secrets);
    });

    it('updates the mounted launch choices when the addressed background Home accepts new preferences', async () => {
        boundary.accountId = 'background-launch-account';
        const { input, session } = await launchFixture();
        const focusedAccountId = 'focused-launch-account';
        const focusedId = await homeHarness!.addHome({ serverUrl: 'https://focused-launch.example.test', name: 'Focused Home',
            serverIdentityId: 'srv_focused_launch', accountId: focusedAccountId, currentAccount: true, active: false });
        const focusedScope = { serverId: resolveServerProfileScopeIdForIdentifier(focusedId), accountId: focusedAccountId };
        const target = 'agent:happier.agent.claude/claude';
        const disabled = { ...settingsDefaults, backendEnabledByTargetKey: { [target]: false } };
        storage.setState({ settingsScope: focusedScope, settingsVersion: 1, settings: disabled });
        saveAccountSettings(focusedScope, disabled, 1);

        const counter = createRenderCommitCounter();
        const picker = await renderHook(() => {
            useRenderCommitCounter(counter);
            const launch = useExecutionRunLaunchContext(session.id, input.serverId);
            return { ready: launch.exactSettings !== null, enabledAgents: launch.enabledAgentIds };
        });
        expect(picker.getCurrent().ready).toBe(false);
        await act(async () => saveAccountSettings(input.accountLifetime.scope, settingsDefaults, 1));
        expect(picker.getCurrent().ready).toBe(true);
        expect(picker.getCurrent().enabledAgents).toContain('claude');

        counter.reset();
        await act(async () => saveAccountSettings(input.accountLifetime.scope,
            { ...settingsDefaults, showLineNumbers: !settingsDefaults.showLineNumbers }, 2));
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });

        await act(async () => saveAccountSettings(input.accountLifetime.scope, disabled, 3));
        expect(picker.getCurrent().enabledAgents).not.toContain('claude');
        await act(async () => saveAccountSettings(input.accountLifetime.scope, settingsDefaults, 4));
        expect(picker.getCurrent().enabledAgents).toContain('claude');
    });

    it('rechecks exact Account settings when a retained launch callback runs', async () => {
        const { input, session } = await launchFixture();
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
            sessions: { [session.id]: { ...session, active: true } },
        });
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, input.serverId));
        const admit = hook.getCurrent().admitExactTarget;
        await expect(admit({ secretReferenceOverlay: false, teamCredentialModel: false }, 'exact-account')).resolves.toBeUndefined();
        await act(async () => storage.setState({
            settingsScope: { ...input.accountLifetime.scope, accountId: 'focused-other-account' },
            settings: { ...settingsDefaults, executionRunsNotifyParentOnCompletionDefault: !settingsDefaults.executionRunsNotifyParentOnCompletionDefault },
        }));
        expect(hook.getCurrent().exactSettings).toBeNull();
        await expect(admit({ secretReferenceOverlay: false, teamCredentialModel: false }, 'retired-settings')).rejects.toThrow();
        expect(boundary.rpc).not.toHaveBeenCalled();
        expect(boundary.sessionRpc).not.toHaveBeenCalled();
    });

    it.each(['deleted', 'loading'] as const)('refuses a qualified configured Run whose row is %s before any host effect', async (state) => {
        const { input, bindingHook } = await launchFixture();
        if (state === 'loading') beginAcpCatalogLoad(input.accountLifetime.scope);
        await expect(admitExecutionRunLaunchTarget({ ...input, session: { ...input.session, active: true },
            runBackendTargets: [{ kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'removed' }],
            requirements: { secretReferenceOverlay: false, teamCredentialModel: false },
        })).rejects.toMatchObject({ code: 'acp_catalog_unavailable' });
        expect(boundary.rpc).not.toHaveBeenCalled();
        expect(boundary.sessionRpc).not.toHaveBeenCalled();
        await bindingHook.unmount();
    });
    it.each(['without renewal', 'across renewal'] as const)('starts a detached review through the real launch context without injecting a Session (%s)', async transition => {
        const renewWhilePending = transition === 'across renewal';
        if (renewWhilePending) browser = await installBrowserRuntimeForTests({ url: 'https://run-launch-renewal-app.test' });
        const signInId = 'review-launcher';
        const credentials = { token: createAccountTokenForTests(boundary.accountId, { currentAccount: true, signInId }),
            refreshCredential: 'review-launcher-refresh' };
        const successor = { token: createAccountTokenForTests(boundary.accountId, { currentAccount: true, signInId,
            expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60 }), refreshCredential: 'review-launcher-renewed-refresh' };
        const releaseMint = createDeferred<void>();
        let restoreStorage: (() => void) | undefined;
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        await loadSyncSingletonForTests();
        const { input, home, machine } = await launchFixture(renewWhilePending ? credentials : undefined);
        const launchSettings = settingsParse({ ...settingsDefaults, experiments: true,
            featureToggles: { 'execution.runs': true } });
        const comparisonId = 'a'.repeat(64);
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => boundary.accountId, encryptionMode: 'plain' });
        const { relayedStarts, handle: handleReviewStart } = await createReviewStartBoundary({ home, machineId: machine.id, sessionId: null, runId: 'detached-review-run' });
        const startedWithSuccessor: boolean[] = [];
        let mintStarted = false;
        installLaunchHomeHttpBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            const artifactResponse = artifacts.handle(`${path}${new URL(String(url)).search}`, init);
            if (artifactResponse) return artifactResponse;
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture());
            if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                const body = JSON.parse(String(init?.body));
                return body?.refreshCredential === credentials.refreshCredential ? Response.json(successor)
                    : Response.json({ error: 'invalid_refresh_credential' }, { status: 401 });
            }
            if (path === '/v1/actions/review.start/execution-authorization') {
                mintStarted = true;
                if (renewWhilePending) await releaseMint.promise;
                return await handleReviewStart(new URL(String(url)), init) ?? Response.json({ error: 'not_found' }, { status: 404 });
            }
            if (path === '/v1/actions/review.start') {
                if (renewWhilePending) {
                    const correctBearer = new Headers(init?.headers).get('authorization') === 'Bearer ' + successor.token;
                    startedWithSuccessor.push(correctBearer);
                    if (!correctBearer) return Response.json({ error: 'invalid_token' }, { status: 401 });
                }
                return await handleReviewStart(new URL(String(url)), init) ?? Response.json({ error: 'not_found' }, { status: 404 });
            }
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: launchSettings }, version: 0 });
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(AcpCatalogRowReadResponseV1Schema.parse({
                status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } },
            }));
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: launchSettings, sessions: {},
            machines: { [machine.id]: { ...machine, activeAt: Date.now() } },
            machineListByServerId: { [home.id]: [{ ...machine, activeAt: Date.now() }] },
        });
        await retainInteractiveLaunchHome(home);
        await publishMachineInventoryForTest(input.accountLifetime.scope, [{ ...machine, activeAt: Date.now() }]);
        boundary.rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return supportedCapabilities;
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return supportedDescribeCapabilities;
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return ScmComparisonCaptureOutputSchema.parse({
                success: true, comparison: { id: comparisonId, source: { kind: 'workingTree' },
                    repository: { rootPath: '/work/rejoined' }, endpoints: { before: 'HEAD', after: 'workingTree' },
                    inventory: { state: 'complete', reasons: [], files: [] } },
                metadata: { source: { kind: 'workingTree' }, sourceKey: comparisonId },
            });
            return { error: 'Method not found', errorCode: 'METHOD_NOT_FOUND' };
        });
        const hook = await renderHook(() => useExecutionRunLaunchContext(null, home.id, { machineId: machine.id, cwd: '/work/rejoined' }));
        await waitForHomeGovernance(async () => { await act(async () => {});
            expect(hook.getCurrent().machineReachable).toBe(true);
            expect(hook.getCurrent().exactSettings).not.toBeNull();
        });
        const { startReviewOfComparison, listReviewEngines, projectReviewWalkthroughEngines } = await import('@/sync/ops/reviews/reviewWalkthrough');
        const { resolveReviewWalkthroughPlan } = await import('@/sync/domains/reviews/reviewWalkthroughPlan');
        const inventory = await listReviewEngines({ sessionId: null, machineId: machine.id, serverId: home.id });
        expect(inventory, JSON.stringify({ inventory, methods: boundary.rpc.mock.calls.map(([request]) => request.method) }))
            .toMatchObject({ ok: true, inventory: { items: expect.arrayContaining([expect.objectContaining({ engineId: 'claude', enabled: true })]) } });
        const plan = resolveReviewWalkthroughPlan({ engines: inventory.ok ? projectReviewWalkthroughEngines(inventory.inventory) : [],
            reviewers: reviewReviewersForEngineIdsV1(['claude']), walkthrough: false, narratorEngineId: null });
        if (!renewWhilePending) {
            // A retained comparison from somebody else's launcher Account must never capture from the signed-in one.
            const startUnexpectedReview = vi.fn(async () => ({ ok: false as const, error: 'unexpected', errorCode: 'unexpected' }));
            const refused = await startReviewOfComparison({ sessionId: null, machineId: machine.id, serverId: home.id,
                cwd: '/work/rejoined', comparison: { kind: 'workingTree' }, instructions: 'Review.', plan, start: startUnexpectedReview,
                authority: { scope: { ...input.accountLifetime.scope, accountId: 'retired-other-requester' }, signal: new AbortController().signal },
            });
            expect(refused.ok).toBe(false);
            expect(boundary.rpc.mock.calls.some(([request]) => request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE)).toBe(false);
            expect(startUnexpectedReview).not.toHaveBeenCalled();
        }
        const start = startReviewOfComparison({ sessionId: null, machineId: machine.id, serverId: home.id,
            cwd: '/work/rejoined', comparison: { kind: 'workingTree' }, comparisonId, instructions: 'Review.', plan,
            start: actionInput => hook.getCurrent().startAction('review.start', actionInput, 'detached-review'),
        });
        void start.catch(() => {});
        try {
            if (browser) {
                const { subscribeHomeCredentialMutations } = await import('@/auth/storage/tokenStorage');
                const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
                const { retryServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
                const browserStorage = browser.storage;
                const key = Array.from({ length: browserStorage.length }, (_, index) => browserStorage.key(index))
                    .find(key => key !== null && browserStorage.getItem(key)?.includes(credentials.token));
                if (!key) throw new Error('The saved launcher sign-in is missing');
                let unavailable = false;
                const unsubscribe = subscribeHomeCredentialMutations(event => {
                    if (event.kind === 'credentials_set' && event.credentials?.token === successor.token) unavailable = true;
                });
                const prototype: Storage = Object.getPrototypeOf(browserStorage);
                const originalGetItem = prototype.getItem;
                const getItem = vi.spyOn(prototype, 'getItem').mockImplementation(function (this: Storage, entry) {
                    if (unavailable && entry === key) throw new Error('Browser credential storage unavailable');
                    return originalGetItem.call(this, entry);
                });
                restoreStorage = () => { unsubscribe(); getItem.mockRestore(); };
                await waitForHomeGovernance(() => expect(mintStarted).toBe(true));
                expect(relayedStarts).toHaveLength(0);
                await act(async () => {
                    const renewed = await refreshStoredCredentialsForServer({ serverUrl: home.serverUrl, serverId: home.id, credentials, force: true });
                    expect(renewed?.token === successor.token).toBe(true);
                });
                await waitForHomeGovernance(() => expect(hook.getCurrent().accountBinding).toBeNull());
                restoreStorage();
                restoreStorage = undefined;
                await act(async () => retryServerCredentialAccountScope(home.id));
                await waitForHomeGovernance(() => expect(hook.getCurrent().isStartCurrent()).toBe(true));
                releaseMint.resolve();
            }
            const outcome = await start;
            expect(startedWithSuccessor).toEqual(renewWhilePending ? [true] : []);
            expect(outcome, JSON.stringify({ outcome, methods: boundary.rpc.mock.calls.map(([request]) => request.method) }))
                .toMatchObject({ ok: true, reviewRunIds: ['detached-review-run'] });
            expect(relayedStarts).toEqual([
                { target: { kind: 'machine', machineId: machine.id }, input: expect.objectContaining({
                    target: { kind: 'detached' }, cwd: '/work/rejoined', comparisonId,
                }) },
            ]);
            expect(boundary.rpc.mock.calls.filter(([request]) => request.method === 'execution.run.start')).toEqual([]);
            expect(boundary.sessionRpc).not.toHaveBeenCalled();
            expect(storage.getState().sessions).toEqual({});
        } finally {
            restoreStorage?.();
            releaseMint.resolve();
            await start.catch(() => undefined);
            await hook.unmount();
        }
    });

    it("preselects the Agent of a Session started on somebody else's Machine, whose private facts name none", async () => {
        const { input, session: hostSession } = await launchFixture();
        const identity = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.opencode;
        const owner = createSessionOwnerMetadataV1({ metadata: buildScopedSessionBirthMetadata('machine-shared', {
            directory: { kind: 'path', path: '/work/shared' },
        }) });
        if (!owner.ok) throw new Error('guest birth facts were refused');
        const sharedMetadata = StoredSessionSharedMetadataV1Schema.parse({ v: 1, agentPresentation: { agentId: 'opencode' } });
        const session = createSessionFixture({ ...hostSession, active: true, metadataLayoutVersion: 1,
            metadata: MetadataSchema.parse(sharedMetadata),
            ownerMetadataView: MetadataSchema.parse(projectAdmittedSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata })) });
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults, sessions: { [session.id]: session } });
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, input.serverId));
        expect(hook.getCurrent().backendTarget).toEqual({ kind: 'agent', identity });
    });

    it("names the person's own Provider for a Session with its model on somebody else's Machine", async () => {
        const { input, session: hostSession } = await launchFixture();
        const agentTargetKey = 'agent:happier.agent.opencode/opencode';
        const chosen = ProviderBoundModelRefSchema.parse({ agentTargetKey, providerConnectionId: 'pc_own', modelId: 'own-model' });
        const owner = createSessionOwnerMetadataV1({ metadata: {
            ...buildScopedSessionBirthMetadata('machine-shared', {
                directory: { kind: 'path', path: '/work/shared' }, modelSelection: { v: 1, updatedAt: 1, ref: chosen },
            }),
            // The person's App adds the models it had read before the start.
            sessionModelsV1: { v: 1, agentId: 'opencode', updatedAt: 2, currentModelId: 'own-model', availableModels: [{ id: 'own-model', name: 'own-model' }] },
        } });
        if (!owner.ok) throw new Error('guest birth facts were refused');
        const sharedMetadata = StoredSessionSharedMetadataV1Schema.parse({ v: 1, agentPresentation: { agentId: 'opencode' } });
        const session = createSessionFixture({ ...hostSession, active: true, metadataLayoutVersion: 1,
            metadata: MetadataSchema.parse(sharedMetadata),
            ownerMetadataView: MetadataSchema.parse(projectAdmittedSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata })) });
        const { applyProviderCatalogSnapshot, resetProviderCatalogSnapshotsForTests } = await import('@/sync/store/settings/providerCatalogSnapshot');
        const { resetProviderCatalogEngineForTests } = await import('@/sync/engine/settings/providerCatalogEngine');
        // Another test of this file may have read this Account's saved Providers.
        const resetProviders = () => { resetProviderCatalogEngineForTests(); resetProviderCatalogSnapshotsForTests(); };
        resetProviders();
        onTestFinished(resetProviders);
        const catalog = ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{ v: 1, id: 'pc_own', role: 'named', displayName: 'My gateway',
                source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' }, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        installLaunchHomeHttpBoundary(async url => new URL(String(url)).pathname === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1
            ? Response.json(ProviderConnectionsRowReadResponseV1Schema.parse({ status: 'present', revision: 1, content: { t: 'plain', v: catalog } }))
            : new Response(null, { status: 404 }));
        applyProviderCatalogSnapshot(input.accountLifetime.scope, { status: 'ready', revision: 1, catalog }, true);
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults, sessions: { [session.id]: session } });
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, input.serverId));
        expect(hook.getCurrent().inheritedModelSelection).toEqual(chosen);
        expect(hook.getCurrent().inheritedRoutePresentation?.applied).toMatchObject({
            kind: 'provider', connectionId: 'pc_own', sourceLabel: 'My gateway', modelId: 'own-model', unavailable: false,
        });
    });

    it('projects the owner-applied draft selection instead of visible pending intent', async () => {
        const { input, session } = await launchFixture();
        const applied = { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'applied-model' };
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
            sessions: { [session.id]: { ...session, active: true, modelMode: 'pending-model',
                metadataLayoutVersion: 1, ownerMetadataView: { ...session.metadata!, connectedServices: {
                    v: 2, bindingsByServiceId: { 'happier.agent.claude/anthropic': {
                        source: 'connected', selection: 'group', groupId: 'parent-pool',
                    } },
                }, sessionAppliedModelV1: {
                    v: 1, provider: 'claude', modelId: 'applied-model', selection: applied, updatedAt: 1,
                } },
            } },
        });
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, input.serverId));
        expect(hook.getCurrent().inheritedModelSelection).toEqual(applied);
        expect(hook.getCurrent().inheritedRoutePresentation?.applied).toMatchObject({
            kind: 'native', authSource: 'connected', connectedCount: 1, modelId: 'applied-model',
        });
        expect(hook.getCurrent().inheritedConnectedServicesSelection?.bindingsByServiceId['happier.agent.claude/anthropic'])
            .toEqual({ source: 'connected', selection: 'group', groupId: 'parent-pool' });
        await act(async () => storage.setState({ sessions: { [session.id]: {
            ...storage.getState().sessions[session.id]!, ownerMetadataView: null,
        } } }));
        expect(hook.getCurrent().inheritedModelSelection).toBeNull();
        expect(hook.getCurrent().inheritedRoutePresentation?.applied).toEqual({ kind: 'unknown' });
    });

    it('takes the model the Session names when its runner never confirmed one', async () => {
        const { input, session } = await launchFixture();
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const chosen = { agentTargetKey, providerConnectionId: 'pc_gateway', modelId: 'deepseek/deepseek-v4.1-flash' };
        const model = { id: chosen.modelId, name: 'DeepSeek V4.1 Flash' };
        const contributionKey = 'plugin.gateway/gateway';
        const prepared = { v: 1, materialization: 'engineConfig', adapterBindingKey: 'gateway' };
        const runtimeBindingBasis = { v: 1, deployment: { kind: 'external' }, agentTargetKey, connectionId: 'pc_gateway', contributionKey,
            endpoint: { endpointTemplateId: 'responses', normalizedUrl: 'https://gateway.example.test/v1', protocol: 'openai-responses', publicHeaders: {} },
            runtimeCredentialTransport: { id: 'runtime-bearer', protocols: ['openai-responses'], uses: ['runtime'],
                destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
            prepared, adapterVersion: 1,
            credentialAuthorization: { connectionSecurityFingerprint: 'connection-v1', grantFingerprint: 'grant-v1',
                selectedSecretBindingId: 'binding-v1', selectedSecretRecordFingerprint: 'record-v1' },
            agentSupport: { acceptsProtocols: ['openai-responses'], required: { streaming: true }, credentialSupport: { supportsNoAuth: false,
                apiKeyTransports: [{ protocol: 'openai-responses', destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] } }] },
                authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: ['OPENAI_API_KEY'] },
                materialization: 'engineConfig', applyPolicy: 'live', supportsFreeformModelIds: true } } as const;
        const providerBindingV1 = { v: 1, connectionId: 'pc_gateway', contributionKey, connectionRevision: 1, protocol: 'openai-responses',
            materialization: 'engineConfig', adapterBindingKey: 'gateway', compatibilityFingerprint: 'compatibility-v1', model, runtimeBindingBasis,
            bindingSecurityFingerprint: createProviderBindingSecurityFingerprintV1({ agentTargetKey, connectionId: 'pc_gateway', modelId: model.id,
                credentialAuthorization: runtimeBindingBasis.credentialAuthorization,
                endpointTemplateId: 'responses', endpointUrl: runtimeBindingBasis.endpoint.normalizedUrl,
                protocol: 'openai-responses', publicHeaders: {}, materialization: 'engineConfig', adapterBindingKey: 'gateway',
                credentialDestination: runtimeBindingBasis.runtimeCredentialTransport.destination,
                adapterVersion: 1 }),
            displaySnapshot: { providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom' } };
        const show = async (active: boolean, owner: Record<string, unknown>) => {
            storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
                sessions: { [session.id]: { ...session, active, metadataLayoutVersion: 1,
                    ownerMetadataView: MetadataSchema.parse({ ...session.metadata!, ...owner }) } } });
        };
        const unconfirmed = { sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 1, currentModelId: 'claude-native', availableModels: [] } };
        const named = { ...unconfirmed, providerBindingV1, modelSelectionIntentV1: { v: 1, updatedAt: 3, selection: chosen } };
        await show(false, named);
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, input.serverId));
        const names = () => { const { inheritedModelSelection, resolveInheritedModelLabel } = hook.getCurrent();
            return [inheritedModelSelection, resolveInheritedModelLabel(inheritedModelSelection)]; };
        expect(names()).toEqual([chosen, 'DeepSeek V4.1 Flash']);
        await act(() => show(true, named));
        expect(names()).toEqual([chosen, 'DeepSeek V4.1 Flash']);

        // Waking a stopped Session applies its own choice; a running one stays on what its runner confirmed.
        const confirmed = { modelSelectionIntentV1: named.modelSelectionIntentV1, sessionModelsV1: { ...unconfirmed.sessionModelsV1, activeSelectionV1: { v: 1, source: 'runtime_apply',
            runner: { pid: 42, processStartTimeMs: 1 }, selection: { agentTargetKey, providerConnectionId: null, modelId: 'claude-native' } } } };
        await act(() => show(true, confirmed));
        expect(hook.getCurrent().inheritedModelSelection?.modelId).toBe('claude-native');
        await act(() => show(false, confirmed));
        expect(hook.getCurrent().inheritedModelSelection).toEqual(chosen);

        // It never named or reported a model.
        await act(() => show(false, {}));
        expect(names()).toEqual([null, null]);
    });

    it('projects the applied browser Team model without a Connected Service binding or pending-intent substitution', async () => {
        const { input, session } = await launchFixture();
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const teamCredentialModel = TeamCredentialProviderModelSelectionV1Schema.parse({
            kind: 'team_credential_provider_model', teamId: 'team-applied', resourceId: 'resource-applied',
            expectedResourceRevision: 0, deliveryMode: 'brokered', agentTargetKey, modelId: 'applied-model',
        });
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
            sessions: { [session.id]: { ...session, active: true, metadataLayoutVersion: 1, ownerMetadataView: {
                ...session.metadata!, connectedServices: undefined,
                modelSelectionIntentV2: { v: 2, updatedAt: 3, ref: {
                    source: 'native', agentTargetKey, modelId: 'pending-model',
                } },
                sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 2, currentModelId: 'applied-model',
                    availableModels: [{ id: 'applied-model', name: 'Applied model' }],
                    activeSelectionV1: { v: 2, source: 'runtime_apply', runner: { pid: 42, processStartTimeMs: 1 },
                        selection: { agentTargetKey, providerConnectionId: null, modelId: 'applied-model' }, teamCredentialModel },
                },
            } } },
        });
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, input.serverId));
        expect(hook.getCurrent().inheritedRoutePresentation?.applied).toMatchObject({
            kind: 'team', teamId: teamCredentialModel.teamId, resourceId: teamCredentialModel.resourceId,
            deliveryMode: 'brokered', modelId: 'applied-model',
        });
        expect(hook.getCurrent().inheritedTeamCredentialModel).toEqual(teamCredentialModel);
        expect(hook.getCurrent().inheritedConnectedServicesSelection).toBeNull();
    });

    it('admits the exact configured ACP target from a ready Account row', async () => {
        const { input } = await launchFixture();
        const record = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
            id: 'review-bot', name: 'review-bot', title: 'Review Bot', launch: { kind: 'command' as const, command: 'acp', args: [] }, createdAt: 1, updatedAt: 1,
        }] });
        applyAcpCatalogSnapshot(input.accountLifetime.scope, { status: 'ready', revision: 2, record }, true);
        await expect(admitExecutionRunLaunchTarget({ ...input, session: { ...input.session, active: true },
            defaultBackend: { ...input.defaultBackend!, agentTarget: null, backendTarget: { kind: 'backend', backendId: 'review-bot', configuredBackendId: 'review-bot' } },
            requirements: { secretReferenceOverlay: false, teamCredentialModel: false },
        })).resolves.toBeUndefined();
    });
    it('refuses an authored configured ACP Run from a bundled host after the Account catalog starts loading', async () => {
        const { input, session } = await launchFixture();
        storage.setState({
            settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
            sessions: { [session.id]: { ...session, active: true } },
        });
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, input.serverId));
        await act(async () => {
            applyAcpCatalogSnapshot(input.accountLifetime.scope, { status: 'ready', revision: 1, record: { v: 1, definitions: [] } }, true);
            beginAcpCatalogLoad(input.accountLifetime.scope);
        });
        await expect(hook.getCurrent().startAction('subagents.delegate.start', {
            backendTargetKeys: ['acpBackend:review-bot'], instructions: 'Inspect the work', permissionMode: 'read_only',
        }, 'configured-run')).rejects.toMatchObject({ code: 'acp_catalog_unavailable' });
    });
    it('refuses a retained configured ACP launch after its Account catalog starts loading', async () => {
        const { input } = await launchFixture();
        applyAcpCatalogSnapshot(input.accountLifetime.scope, { status: 'ready', revision: 1, record: { v: 1, definitions: [] } }, true);
        beginAcpCatalogLoad(input.accountLifetime.scope);
        const launch = { ...input,
            session: { ...input.session, active: true },
            defaultBackend: { ...input.defaultBackend!, agentTarget: null, backendTarget: { kind: 'backend' as const, backendId: 'review-bot', configuredBackendId: 'review-bot' } },
            requirements: { secretReferenceOverlay: false, teamCredentialModel: false },
        };
        await expect(admitExecutionRunLaunchTarget(launch)).rejects.toMatchObject({ code: 'acp_catalog_unavailable' });
        expect(boundary.rpc).not.toHaveBeenCalled();
    });
    it.each(['loading', 'partial', 'legacy', 'unavailable'] as const)('refuses a Session profile from a %s catalog before launch', async (state) => {
        const { input } = await launchFixture();
        const profile = AIBackendProfileSchema.parse({ id: 'admission-profile', name: 'Admission profile' });
        const ready = activeProfileCatalog(profile);
        const catalog: ProfileCatalogSnapshotV1 = state === 'loading' ? { status: 'loading' }
            : state === 'unavailable' ? { status: 'unavailable', reason: 'unreachable' }
            : state === 'partial' ? { ...ready, status: 'partial' }
            : { ...ready, source: 'legacy' };
        applyProfileCatalogSnapshot(input.accountLifetime.scope, catalog, true);
        const launch = { ...input, session: { ...input.session, active: true, metadata: { ...input.session.metadata!, profileId: profile.id } },
            requirements: { secretReferenceOverlay: false, teamCredentialModel: false } };

        await expect(admitExecutionRunLaunchTarget(launch)).rejects.toThrow();
        expect(boundary.rpc).not.toHaveBeenCalled();
    });

    it('admits a Session profile from a ready active catalog', async () => {
        const { input } = await launchFixture();
        const profile = AIBackendProfileSchema.parse({ id: 'admission-profile', name: 'Admission profile' });
        applyProfileCatalogSnapshot(input.accountLifetime.scope, activeProfileCatalog(profile), true);

        await expect(admitExecutionRunLaunchTarget({ ...input,
            session: { ...input.session, active: true, metadata: { ...input.session.metadata!, profileId: profile.id } },
            requirements: { secretReferenceOverlay: false, teamCredentialModel: false } })).resolves.toBeUndefined();
    });

    it('admits a fresh destination Profile catalog without a predecessor transfer control', async () => {
        const { input } = await launchFixture();
        applyProfileCatalogSnapshot(input.accountLifetime.scope, { status: 'ready', source: 'destination',
            authority: 'inactive', records: [], diagnostics: [], referenceGuardRevision: 'absent', control: null,
            controlRevision: 'absent' }, true);

        await expect(admitExecutionRunLaunchTarget({ ...input,
            session: { ...input.session, active: true, metadata: { ...input.session.metadata!, profileId: 'codex' } },
            requirements: { secretReferenceOverlay: false, teamCredentialModel: false } })).resolves.toBeUndefined();
    });

    it.each(['Triage host selection', 'Review composition', 'comparison Run form'] as const)('composes %s with real Secret and Team controls and stopped Session resume', async (entry) => {
        await loadSyncSingletonForTests();
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const { input, home, session, machine } = await launchFixture();
        const profile = AIBackendProfileSchema.parse({ id: 'review-profile', name: 'Review profile',
            envVarRequirements: [{ name: 'OPENAI_API_KEY', required: true, kind: 'secret' }] });
        const profileCatalog = activeProfileCatalog(profile);
        const profileTransfer = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
            content: { t: 'plain', v: profileCatalog.control!.record } });
        const secret = { id: formatSharedSavedSecretRefV1('review-secret'), name: 'Review key', kind: 'apiKey',
            encryptedValue: { _isSecretValue: true, value: 'synthetic-test-value' }, createdAt: 1, updatedAt: 1 };
        const settings = settingsParse({ ...settingsDefaults, experiments: true,
            featureToggles: { 'execution.runs': true, teams: true } });
        const secretMaterials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
            resourceId: 'review-secret', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: secret.name, kind: secret.kind, value: secret.encryptedValue.value } },
            entry: { ref: secret.id, source: 'shared_resource', relationship: 'owner', name: secret.name, kind: secret.kind,
                encryptionMode: 'plain', revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] });
        const teamId = 'review-team';
        const teamModel = TeamCredentialProviderModelSelectionV1Schema.parse({
            kind: 'team_credential_provider_model', teamId, resourceId: 'review-resource',
            expectedResourceRevision: 3, deliveryMode: 'brokered', agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }), modelId: 'shared-review-model',
        });
        const teamResource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: teamModel.resourceId, teamId: teamModel.teamId, displayName: teamCredentialDisplayNameFixture('Shared review provider'), resourceRevision: 3,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'team_visibility_required',
            providerModels: [{ selection: teamModel, descriptor: { id: teamModel.modelId, name: 'Shared review model' },
                application: { agentTargetKey: teamModel.agentTargetKey,
                    implementationIdentity: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
                    endpointTemplateId: 'anthropic', protocol: 'anthropic' },
                compatibility: projectProviderModelSourceStateV1({ endpoint: { id: 'anthropic', protocol: 'anthropic',
                    capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } } },
                    { id: teamModel.modelId, name: 'Shared review model' }),
                sourceRevision: 'source-1', availability: 'available' }],
            sourcePresentation: { kind: 'provider', provider: {
                identity: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, definitionRevision: 1 } },
        });
        const httpRequests: { path: string; authorization: string | null }[] = [];
        const comparisonId = 'b'.repeat(64);
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => boundary.accountId, encryptionMode: 'plain' });
        const { relayedStarts, handle: handleReviewStart } = await createReviewStartBoundary({ home, machineId: machine.id, sessionId: session.id, runId: 'review-run' });
        // D23: neither the recipient nor the custodian has experimental consent stored.
        const providerCatalog = ProviderConnectionsCatalogV1Schema.parse(DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1);
        // Actual Home feature, directory and catalog HTTP responses. Exact
        // Account authorization, parsing, snapshot loading and picker policy stay real.
        installLaunchHomeHttpBoundary(async (url, init) => {
            const path = new URL(String(url)).pathname;
            httpRequests.push({ path, authorization: new Headers(init?.headers).get('Authorization') });
            const artifactResponse = artifacts.handle(`${path}${new URL(String(url)).search}`, init);
            if (artifactResponse) return artifactResponse;
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json(ProfileRowsListResponseV1Schema.parse({ status: 'listed',
                rows: profileCatalog.records.map(row => ({ id: row.record.id, revision: row.revision, content: { t: 'plain', v: row.record } })),
                nextCursor: null, complete: true, referenceGuardRevision: 1, transferControl: profileTransfer, diagnostics: [],
            }));
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 1 });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(profileTransfer);
            if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return Response.json(ProviderConnectionsRowReadResponseV1Schema.parse({
                status: 'present', revision: 1, content: { t: 'plain', v: providerCatalog },
            }));
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(AcpCatalogRowReadResponseV1Schema.parse({
                status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } },
            }));
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json(secretMaterials);
            if (path === '/v1/account/saved-secrets/resources') return Response.json({
                resources: secretMaterials.resources.map(resource => resource.entry),
            });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 0 });
            if (path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
                const { applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(JSON.parse(String(init?.body)));
                const page = { resources: [teamResource], nextCursor: null };
                return Response.json({ ...page, failures: [], ...(applications ? { applicationPages: applications.map(() => page) } : {}) });
            }
            if (path.startsWith('/v1/actions/review.start')) return await handleReviewStart(new URL(String(url)), init) ?? Response.json({}, { status: 404 });
            const body = path === '/v1/features' || path === '/v1/features/authenticated'
                ? FeaturesResponseSchema.parse(createRootLayoutFeaturesResponse({ features: { teams: FeatureGatesSchema.shape.teams.parse({
                    enabled: true, credentialResources: { enabled: true } }) } }))
                : path === '/v1/teams/list'
                    ? { items: [teamSummaryFixture({ id: teamId, capabilities: teamCapabilitiesFixture({}) })], nextCursor: null }
                    : path === '/v1/teams/credential-resources/entitled/list'
                        ? { resources: [teamResource], nextCursor: null } : null;
            return Response.json(body, { status: body ? 200 : 404 });
        });
        storage.setState({ settings, settingsVersion: 1, settingsScope: input.accountLifetime.scope,
            sessions: { [session.id]: { ...session, metadata: { ...session.metadata!, profileId: profile.id } } },
            machines: { [machine.id]: { ...machine, activeAt: Date.now() } },
            machineListByServerId: { [home.id]: [{ ...machine, activeAt: Date.now() }] },
        });
        await retainInteractiveLaunchHome(home);
        await publishMachineInventoryForTest(input.accountLifetime.scope, [{ ...machine, activeAt: Date.now() }]);
        await refreshProfileCatalog(input.accountLifetime.scope);
        expect(getProfileCatalogSnapshot(input.accountLifetime.scope)?.catalog,
            JSON.stringify({ catalog: getProfileCatalogSnapshot(input.accountLifetime.scope)?.catalog,
                requests: httpRequests.map(request => request.path),
                governanceRequests: homeHarness!.requests.map(request => request.path) })).toMatchObject({ status: 'ready', source: 'destination' });
        await ensureSessionDraftRepositoryHydrated(input.accountLifetime.scope);
        const readiness = createDeferred<unknown>();
        boundary.rpc.mockImplementation(async (request) => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return ScmStatusSnapshotResponseSchema.parse({
                success: true, snapshot: {
                    projectKey: `${machine.id}:/work/rejoined`, fetchedAt: 1,
                    repo: { isRepo: true, rootPath: '/work/rejoined', backendId: 'git', mode: '.git' },
                    branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                    capabilities: createScmCapabilities({ readStatus: true }), hasConflicts: false, entries: [],
                    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0,
                        includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
                },
            });
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return ScmComparisonCaptureOutputSchema.parse({
                success: true, comparison: { id: comparisonId, source: { kind: 'workingTree' },
                    repository: { rootPath: '/work/rejoined' }, endpoints: { before: 'HEAD', after: 'workingTree' },
                    inventory: { state: 'complete', reasons: [], files: [] } },
                metadata: { source: { kind: 'workingTree' }, sourceKey: comparisonId },
            });
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return supportedCapabilities;
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return supportedDescribeCapabilities;
            if (request.method === RPC_METHODS.CAPABILITIES_INVOKE) return { ok: true, result: {
                availableModels: [{ id: 'native-review-model', name: 'Native review model' }],
                supportsFreeform: false, source: 'dynamic', observedAt: Date.now(),
            } };
            if (request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION) return createProviderModelProjectionFixture({
                agentTargetKey: teamModel.agentTargetKey, groups: [],
                teamCredentialResources: DaemonProviderModelProjectionRequestV1Schema.parse(request.payload).teamCredentialResources ?? [],
            });
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                const payload = request.payload as { spawnNonce?: string };
                return { type: 'success', sessionIdStatus: 'pending', spawnNonce: payload.spawnNonce };
            }
            if (request.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE) return readiness.promise;
            // Undeclared methods remain unavailable; the Socket boundary above supplies
            // this Machine's Agent requirements, and native Session resume stays real.
            return { error: 'Method not found', errorCode: 'METHOD_NOT_FOUND' };
        });
        const shown = createDeferred<Parameters<typeof Modal.show>[0]>();
        const presentations: Parameters<typeof Modal.show>[0][] = [];
        const modalBoundary = createModalModuleMock({ renderCustomModals: true });
        vi.spyOn(Modal, 'show').mockImplementation((config) => {
            presentations.push(config);
            if (presentations.length === 1) shown.resolve(config);
            return modalBoundary.module.Modal.show(config);
        });
        vi.spyOn(Modal, 'hide').mockImplementation(modalBoundary.module.Modal.hide);
        const consent = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        boundary.sessionRpc.mockImplementation(async request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST
            ? { runs: [] } : { runId: 'review-run', callId: 'review-call', sidechainId: 'review-sidechain' });
        const handler = createPluginActionInputSelectionHostApiHandler({
            host: { machineId: machine.id, serverId: home.id, targetPluginId: 'acme.triage',
                accountLifetime: input.accountLifetime }, isCurrent: () => true,
        });
        if (!handler) throw new Error('Review selection handler was not admitted');
        let settled = false;
        const composition = entry === 'Review composition';
        const compositionSteps = [{ kind: 'review', reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Inspect correctness' },
            { kind: 'review', reviewers: [{ kind: 'person', principal: { kind: 'account', accountId: 'requested-person' }, required: true }], instructions: 'Approve the result' }];
        const selecting = entry !== 'comparison Run form'
            ? Promise.resolve(handler({ version: 1, requestId: 'review-selection', surface: {
                pluginId: 'acme.triage', contributionId: 'pull-request', surfaceId: 'review-selection',
                placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
            }, method: 'selectActionInput', payload: {
                hostAction: { action: 'review.start', projection: composition ? 'composition' : 'executionRunLaunch' },
                sessionId: session.id, serverId: home.id,
                draft: { reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Review the selected comparison',
                    ...(composition ? { steps: compositionSteps, then: 'report' } : {}) },
            } })).then((result) => { settled = true; return result; }) : null;
        const started = createDeferred<void>();
        const runStarted = vi.fn();
        const screen = selecting
            ? await (async () => {
                await shown.promise;
                return renderScreen(React.createElement(modalBoundary.module.ModalProvider));
            })()
            : await renderScreen(React.createElement(SessionInteractiveExecutionRunDraftView, {
                sessionId: session.id, serverId: home.id, intent: 'review',
                initialText: 'Review the selected comparison', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] },
                comparisonReview: { cwd: '/work/rejoined', comparison: { kind: 'workingTree' },
                    comparisonId, scopeLabel: 'Pending changes',
                    preselectedEngineIds: ['claude'], defaultWalkthrough: false },
                onRunStarted: runStarted,
                onStartAccepted: () => { settled = true; started.resolve(); },
            }));
        // Credential selection edits the same Run body before admission; opening it
        // must not create a Run or resume its stopped Session.
        if (selecting) {
            expect(screen.findByTestId('execution-run-start-form')).not.toBeNull();
            expect(boundary.sessionRpc.mock.calls.some(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(false);
            expect(boundary.rpc.mock.calls.some(([request]) =>
                request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)).toBe(false);
        }
        if (entry !== 'Triage host selection') {
            await screen.pressByTestIdAsync('review-start-advanced:header');
        }
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(screen.findByTestId('execution-run-secret-overlay-edit'), screen.getTextContent()).not.toBeNull();
        });
        await screen.pressByTestIdAsync('execution-run-secret-overlay-edit');
        const secretPresentation = presentations.at(-1);
        const resolveSecret = secretPresentation?.props?.onResult as ConnectSheetContentProps['onResult'] | undefined;
        expect(resolveSecret).toBeTypeOf('function');
        await act(async () => resolveSecret?.({ kind: 'selected', secretRef: secret.id }));
        if (entry !== 'Triage host selection') {
            await waitForHomeGovernance(async () => {
                await act(async () => {});
                expect(screen.findByTestId(`contextual-start-change:${teamModel.agentTargetKey}`), screen.getTextContent()).not.toBeNull();
            });
            await screen.pressByTestIdAsync(`contextual-start-change:${teamModel.agentTargetKey}`);
        }
        const teamOptionTestId = `model-picker-overlay-option:${sessionModelSelectionKey(teamModel)}`;
        await waitForHomeGovernance(async () => {
            await act(async () => {});
            expect(screen.findByTestId(teamOptionTestId), JSON.stringify({ httpRequests: httpRequests.map(request => ({
                path: request.path, authenticated: request.authorization !== null,
            })), text: screen.getTextContent() })).not.toBeNull();
        });
        await screen.pressByTestIdAsync(teamOptionTestId);
        await vi.waitFor(async () => { await act(async () => {});
            expect(screen.findByTestId(`model-picker-overlay-option-selected-indicator:${sessionModelSelectionKey(teamModel)}`),
                screen.getTextContent()).not.toBeNull();
        });
        // Choosing a Team's shared account is the choice; nothing asks again.
        expect(consent).not.toHaveBeenCalled();
        const submit = () => screen.root.findAll(node => (selecting
            ? node.props.testID === 'review-start-footer-use-selection'
            : ['session-composer-send', 'new-session-composer-send'].includes(node.props.testID))
            && typeof node.props.onPress === 'function').at(-1);
        const readinessProbe = await renderHook(() => {
            const context = useExecutionRunLaunchContext(session.id, home.id);
            const launchability = useSessionExecutionRunLaunchability(session.id, context.session, home.id);
            return { settingsReady: context.exactSettings !== null, profileReady: context.profileCatalogReady,
                profileCatalog: getProfileCatalogSnapshot(input.accountLifetime.scope)?.catalog,
                machineReachable: context.machineReachable, active: context.session?.active,
                metadataKeys: Object.keys(context.session?.metadata ?? {}), launchability };
        });
        await waitForHomeGovernance(async () => { await act(async () => {});
            expect(submit()?.props.disabled, JSON.stringify({ text: screen.getTextContent(),
                readiness: readinessProbe.getCurrent(), requests: httpRequests.map(request => request.path),
                methods: boundary.rpc.mock.calls.map(([request]) => request.method) })).toBe(false);
        });
        await act(async () => { submit()?.props.onPress(); });
        if (!composition) {
            await vi.waitFor(() => expect(boundary.rpc.mock.calls.some(([request]) =>
                request.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE), JSON.stringify({
                    text: screen.getTextContent(), settled, methods: boundary.rpc.mock.calls.map(([request]) => request.method),
                })).toBe(true));
            expect(settled).toBe(false);
            expect(boundary.sessionRpc.mock.calls.some(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(false);
            expect(boundary.rpc.mock.calls.find(([request]) => request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)?.[0])
                .toMatchObject({ machineId: machine.id, serverId: home.id, serverUrl: home.serverUrl,
                    token: createAccountTokenForTests('launch-account', { currentAccount: true }),
                    payload: { sessionId: session.id, resume: 'retained-vendor-session' } });
            await act(async () => {
                storage.setState((state) => ({ sessions: { ...state.sessions, [session.id]: { ...state.sessions[session.id]!, active: true } } }));
                readiness.resolve({ status: 'success', sessionId: session.id });
            });
        }
        const credentials = {
            secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: secret.id, revision: 1 } } },
            teamCredentialModel: teamModel,
            teamCredentialSessionBindingConsent: { v: 1, sessionId: session.id, teamId: teamModel.teamId,
                resourceId: teamModel.resourceId, expectedResourceRevision: teamModel.expectedResourceRevision },
        };
        if (selecting) {
            await waitForHomeGovernance(async () => { await act(async () => {});
                expect(settled, screen.getTextContent()).toBe(true);
            });
            const selected = await selecting;
            if (composition) {
                expect(selected).toMatchObject({ kind: 'reviewComposition', input: {
                    instructions: t('reviewWalkthrough.dialog.defaultInstructions'), then: 'report',
                    secretReferenceOverlay: credentials.secretReferenceOverlay,
                    steps: [{ ...compositionSteps[0], reviewers: [{ kind: 'engine', engineId: 'claude',
                        teamCredentialModel: teamModel,
                        teamCredentialSessionBindingConsent: credentials.teamCredentialSessionBindingConsent }] }, compositionSteps[1]],
                } });
                expect(boundary.rpc.mock.calls.some(([request]) =>
                    request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)).toBe(false);
                expect(JSON.stringify([...boundary.rpc.mock.calls, ...boundary.sessionRpc.mock.calls]))
                    .not.toContain('"review.start"');
            } else expect(selected).toEqual({ kind: 'executionRunLaunch', input: credentials });
            expect(boundary.sessionRpc.mock.calls.some(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(false);
        } else {
            await waitForHomeGovernance(async () => { await act(async () => {}); expect(settled, JSON.stringify({ text: screen.getTextContent(),
                requests: httpRequests.map(request => request.path), methods: boundary.rpc.mock.calls.map(([request]) => request.method) })).toBe(true); });
            await started.promise;
            expect(runStarted).not.toHaveBeenCalled();
            expect(relayedStarts).toEqual([{ target: { kind: 'machine', machineId: machine.id }, input: expect.objectContaining({
                sessionId: session.id, comparisonId, secretReferenceOverlay: credentials.secretReferenceOverlay,
                reviewers: [expect.objectContaining({ kind: 'engine', engineId: 'claude', teamCredentialModel: teamModel,
                    teamCredentialSessionBindingConsent: credentials.teamCredentialSessionBindingConsent })],
            }) }]);
            expect(boundary.sessionRpc.mock.calls.some(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(false);
            expect(JSON.stringify([relayedStarts, boundary.sessionRpc.mock.calls])).not.toContain(secret.encryptedValue.value);
        }
        expect(httpRequests.filter((request) => request.path.startsWith('/v1/teams/')))
            .toEqual(expect.arrayContaining([
                { path: '/v1/teams/list', authorization: expect.stringContaining('Bearer ') },
                { path: TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, authorization: expect.stringContaining('Bearer ') },
            ]));
        expect(boundary.rpc.mock.calls.some(([request]) => request.method.includes('action.invoke'))).toBe(false);
    });
    function observeLaunchAdmission(admission: ReturnType<typeof admitExecutionRunLaunchTarget>) {
        let outcome: { status: 'admitted' } | { status: 'refused'; error: unknown } | undefined;
        void admission.then(() => { outcome = { status: 'admitted' }; },
            (error: unknown) => { outcome = { status: 'refused', error }; });
        return {
            async waitForMachineRequest(method: string) {
                await vi.waitFor(() => {
                    const requests = boundary.rpc.mock.calls.map(([request]) => request.method);
                    const result = outcome?.status === 'refused' && outcome.error instanceof Error
                        ? { status: outcome.status, name: outcome.error.name, message: outcome.error.message } : outcome;
                    expect({ waitingFor: method, requests, outcome: result, httpPaths: [...new Set(boundary.httpPaths)] })
                        .toMatchObject({ requests: expect.arrayContaining([method]), outcome: undefined });
                }, { timeout: 5000 });
            },
        };
    }

    it.each([
        { entry: 'Start task', actionId: 'subagents.delegate.start', input: {
            backendTargetKeys: ['agent:happier.agent.claude/claude'], instructions: 'Inspect the work.', permissionMode: 'read_only',
        }, result: { results: [{ ok: true, result: { runId: 'run-after-resume' } }] } },
        { entry: 'Delegate conversation', actionId: 'execution.run.start', input: {
            intent: 'delegate', instructions: 'Inspect the work.', retentionPolicy: 'ephemeral',
            runClass: 'bounded', ioMode: 'request_response', permissionMode: 'read_only',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        }, result: { runId: 'run-after-resume' } },
    ] as const)('resumes the present owner’s manually stopped Session before $entry sends the Run', async ({ actionId, input: actionInput, result }) => {
        const { home, input, session } = await launchFixture();
        await retainInteractiveLaunchHome(home);
        const stopped = { ...session, metadata: { ...session.metadata!,
            sessionExplicitStopV1: { v: 1 as const, cause: 'explicit_stop' as const, requestId: 'owner-stop', requestedAtMs: 1 },
        } };
        storage.setState({ settingsScope: input.accountLifetime.scope, settingsVersion: 1, settings: settingsDefaults,
            sessions: { [session.id]: stopped } });
        const effects: string[] = [];
        boundary.rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return supportedCapabilities;
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return supportedDescribeCapabilities;
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                const authorization = (request.payload as { executionAuthorization?: { provenance?: string } }).executionAuthorization;
                const admission = authorization?.provenance === 'user_request' ? 'eligible' : resolveSessionAutoResumeAdmissionV1({
                    metadata: stopped.metadata, machineAvailable: true, authorityAvailable: true,
                });
                if (admission !== 'eligible') {
                    const errorDetail = { kind: 'launch_error', code: admission, message: 'Session is held after explicit Stop' };
                    return { type: 'error', errorCode: admission, errorMessage: errorDetail.message, errorDetail };
                }
                effects.push('resume');
                storage.setState({ sessions: { [session.id]: { ...stopped, active: true } } });
                return { type: 'success', sessionId: session.id };
            }
            return { error: 'Method not found', errorCode: 'METHOD_NOT_FOUND' };
        });
        boundary.sessionRpc.mockImplementation(async request => {
            if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) return { runs: [] };
            effects.push('run');
            return { runId: 'run-after-resume', callId: 'run-call', sidechainId: 'run-call' };
        });
        const hook = await renderHook(() => useExecutionRunLaunchContext(session.id, home.id));

        await expect(admitExecutionRunLaunchTarget({ ...input, session: stopped })).rejects.toMatchObject({
            errorCode: 'held_by_person',
        });
        const started = await hook.getCurrent().startAction(actionId, actionInput, 'pressed-delegate');
        expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result });
        expect(effects).toEqual(['resume', 'run']);
    });

    it('keeps the typed startup refusal when Run admission resumes a stopped host Session', async () => {
        const { input } = await launchFixture();
        const errorDetail = { kind: 'launch_error', code: 'SESSION_WEBHOOK_TIMEOUT', message: 'Agent startup timed out' };
        boundary.rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return supportedDescribeCapabilities;
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                return { type: 'error', errorCode: errorDetail.code, errorMessage: errorDetail.message, errorDetail };
            }
            throw new Error(`Unexpected network method: ${request.method}`);
        });

        await expect(admitExecutionRunLaunchTarget(input)).rejects.toMatchObject({
            ok: false,
            errorCode: 'SESSION_WEBHOOK_TIMEOUT',
            details: { errorDetail },
        });
        expect(boundary.sessionRpc).not.toHaveBeenCalled();
    });

    it('preflights Secret and Team on the exact Machine and waits for stopped rejoined Session readiness', async () => {
        const { input, home } = await launchFixture();
        const readiness = createDeferred<unknown>();
        boundary.rpc.mockImplementation(async (request) => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return supportedDescribeCapabilities;
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                return { type: 'success', sessionIdStatus: 'pending', spawnNonce: 'execution-run-host-review-selection' };
            }
            if (request.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE) return readiness.promise;
            throw new Error(`Unexpected network method: ${request.method}`);
        });
        const admission = admitExecutionRunLaunchTarget(input);
        await observeLaunchAdmission(admission).waitForMachineRequest(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE);
        const requests = boundary.rpc.mock.calls.map(([request]) => request);
        expect(requests.map((request) => request.method)).toEqual([
            RPC_METHODS.CAPABILITIES_DESCRIBE, RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE,
            RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
        ]);
        expect(requests.every((request) => request.machineId === 'launch-machine' && request.serverId === home.id)).toBe(true);
        expect(requests[0].payload).toEqual({});
        expect(requests[1]).toMatchObject({ token: createAccountTokenForTests('launch-account', { currentAccount: true }), serverUrl: home.serverUrl,
            payload: { type: 'resume-session', sessionId: input.sessionId, directory: '/work/rejoined',
                resume: 'retained-vendor-session', spawnNonce: 'execution-run-host-review-selection' } });
        expect(requests[2].payload).toMatchObject({ spawnNonce: 'execution-run-host-review-selection' });
        readiness.resolve({ status: 'success', sessionId: input.sessionId });
        await expect(admission).resolves.toBeUndefined();
    });

    it.each([
        { field: 'secretReferenceOverlay', requirements: { secretReferenceOverlay: true, teamCredentialModel: false }, code: 'execution_run_secret_reference_overlay_update_required' },
        { field: 'runScopedAgentBindings', requirements: { secretReferenceOverlay: false, teamCredentialModel: true }, code: 'execution_run_protocol_unsupported' },
    ] as const)('refuses unsupported $field before resuming a stopped Session', async ({ field, requirements, code }) => {
        const { input } = await launchFixture();
        boundary.rpc.mockResolvedValue(describeCapabilityResponse({ secretReferenceOverlay: true, runScopedAgentBindings: true, [field]: false }));
        await expect(admitExecutionRunLaunchTarget({ ...input, requirements })).rejects.toThrow(code);
        expect(boundary.rpc.mock.calls.map(([request]) => request.method)).toEqual([RPC_METHODS.CAPABILITIES_DESCRIBE]);
    });

    it('refuses a changed Machine after capability admission and before resume', async () => {
        const { input, session, machine, home } = await launchFixture();
        const capability = createDeferred<unknown>();
        boundary.rpc.mockReturnValue(capability.promise);
        const admission = admitExecutionRunLaunchTarget(input);
        await observeLaunchAdmission(admission).waitForMachineRequest(RPC_METHODS.CAPABILITIES_DESCRIBE);
        const replacement = createMachineFixture({ ...machine, id: 'replacement-machine' });
        storage.setState({
            sessions: { [session.id]: { ...session, metadata: { ...session.metadata!, machineId: replacement.id } } },
            machines: { [replacement.id]: replacement }, machineListByServerId: { [home.id]: [replacement] },
        });
        capability.resolve(supportedDescribeCapabilities);
        await expect(admission).rejects.toThrow('execution_run_target_changed');
        expect(boundary.rpc.mock.calls.map(([request]) => request.method)).toEqual([RPC_METHODS.CAPABILITIES_DESCRIBE]);
    });

    it('refuses an already retired exact Account without issuing network work', async () => {
        const { input, bindingHook } = await launchFixture();
        await bindingHook.unmount();
        expect(input.accountLifetime.isCurrent()).toBe(false);
        await expect(admitExecutionRunLaunchTarget(input)).rejects.toThrow();
        expect(boundary.rpc).not.toHaveBeenCalled();
    });

    it('aborts pending resume and refuses settlement when the exact Account credential is replaced', async () => {
        const { input, home, bindingHook } = await launchFixture();
        const spawn = createDeferred<unknown>();
        boundary.rpc.mockImplementation(async (request) => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return supportedDescribeCapabilities;
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                return spawn.promise;
            }
            throw new Error(`Unexpected network method: ${request.method}`);
        });
        const admission = admitExecutionRunLaunchTarget(input);
        await observeLaunchAdmission(admission).waitForMachineRequest(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE);
        await act(async () => {
            await homeHarness!.switchAccount(home.profileId, 'replacement-account', { currentAccount: true });
        });
        expect(input.accountLifetime.isCurrent()).toBe(false);
        expect(bindingHook.getCurrent().get(home.id)?.accountId).toBe('replacement-account');
        const spawnRequestId = boundary.rpc.mock.calls.find(([request]) =>
            request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)?.[0].requestId;
        expect(spawnRequestId).toEqual(expect.any(String));
        expect(boundary.frames).toContainEqual({ event: SOCKET_RPC_EVENTS.CANCEL, payload: { requestId: spawnRequestId } });
        spawn.resolve({ type: 'success', sessionId: input.sessionId });
        await expect(admission).rejects.toThrow();
    });

    it('ends stopped Session readiness when its mounted caller retires', async () => {
        const { input, session } = await launchFixture();
        const readiness = createDeferred<unknown>();
        boundary.rpc.mockImplementation(async request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return supportedDescribeCapabilities;
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                return { type: 'success', sessionIdStatus: 'pending', spawnNonce: 'pending-review-resume' };
            }
            if (request.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE) {
                return readiness.promise;
            }
            throw new Error(`Unexpected network method: ${request.method}`);
        });
        const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
        const hook = await renderHook(() => useMountedActionExecution(input.accountLifetime.scope));
        const start = admitExecutionRunLaunchTarget({ ...input, signal: hook.getCurrent().getSignal() });
        const observed = observeLaunchAdmission(start);
        try {
            await observed.waitForMachineRequest(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE);
            await act(async () => hook.getCurrent().cancel());
            const readinessRequestId = boundary.rpc.mock.calls.find(([request]) =>
                request.method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE)?.[0].requestId;
            expect(readinessRequestId).toEqual(expect.any(String));
            expect(boundary.frames).toContainEqual({ event: SOCKET_RPC_EVENTS.CANCEL, payload: { requestId: readinessRequestId } });
            await expect(start).rejects.toMatchObject({ name: 'AbortError' });
        } finally {
            readiness.resolve({ status: 'success', sessionId: session.id });
            await start.catch(() => undefined);
        }
        expect(boundary.sessionRpc).not.toHaveBeenCalled();
    });
});
