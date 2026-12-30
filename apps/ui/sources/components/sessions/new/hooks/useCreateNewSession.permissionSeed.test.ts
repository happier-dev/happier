import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import 'fake-indexeddb/auto';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createExistingSessionDirectoryPreflightResult, createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import {
    createHydratedPlainMachineFixture, createMachineFixture, createMachineReadBatchResponseFixture,
    createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse, createEmptyAccountMigrationCensusHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createUnservedHttpReadLedger } from '@/dev/testkit/harness/unservedHttpReads';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { ConnectedAccountCatalogRowReadResponseV1Schema, emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import React from 'react';
import { createAuthoringMemoryHttpBoundary } from '@/dev/testkit/mocks/authoringMemoryHttp';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { buildNewSessionAuthoringDraft, buildNewSessionAuthoringDraftFromTempData } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { PermissionMode, ModelMode } from '@/sync/domains/permissions/permissionTypes';
import type { Settings } from '@/sync/domains/settings/settings';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';
import type { UseMachineEnvPresenceResult } from '@/hooks/machine/useMachineEnvPresence';
import { normalizeSessionAuthoringConnectedServices } from '@/sync/domains/sessionAuthoring/sessionAuthoringNormalization';
import {
    buildBackendTargetKey} from '@happier-dev/protocol/backends/targets/backendTargetRef';
import {
    buildBackendTargetKeyV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
    buildQualifiedPluginContributionKey} from '@happier-dev/protocol/plugins/contribution-key';
import {
    buildMentionRefForKindV1,
    MENTION_KIND_V1} from '@happier-dev/protocol/runtime/input/mentionRefV1';
import {
    SessionModelSelectionV1Schema} from '@happier-dev/protocol/providers/selection/v1';
import {
    SessionSpawnNewInputV2Schema,
    type SessionSpawnNewInputV2} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import {
    type SessionCapabilitySelectionV1} from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import {
    type SessionSpawnNewResultV1,
} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildMachineTerminalHostSettingMutation } from '@happier-dev/protocol/actions/settings/machineTerminalHostSetting';
import { AIBackendProfileSchema, type AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { renderScreen as renderTestScreen } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createTextModuleMock } from '@/dev/testkit/mocks/text';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import type {
    HandleCreateSessionOptions,
    NewSessionAfterCreatedSettlement,
} from './useCreateNewSession';
import {
    PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1,
    ProfileRecordV1Schema, ProfileRowsListResponseV1Schema, ProfileRowReadRequestV1Schema,
    ProfileRowReadResponseV1Schema, ProfileRowReadWithTransferV1Schema, type ProfileRecordV1,
} from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { buildManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';

import { installNewSessionScreenModelCommonModuleMocks, selectNewSessionTestHome } from './newSessionScreenModelTestHelpers';

const ANTHROPIC_CONNECTED_ACCOUNT_KEY = buildQualifiedPluginContributionKey({
    pluginId: 'happier.agent.claude',
    localId: 'anthropic',
});
const GITHUB_CONNECTED_ACCOUNT_KEY = buildQualifiedPluginContributionKey({
    pluginId: 'happier.scm.forge.github',
    localId: 'github-account',
});


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function invokeHandleCreateSession(
    handleCreateSession: null | ((options?: HandleCreateSessionOptions) => void),
    options?: HandleCreateSessionOptions,
): Promise<void> {
    // The UI handler intentionally exposes a void callback to production callers,
    // while its async implementation remains observable to this hook test.
    await Promise.resolve(handleCreateSession?.(options));
}

const routerSearchParamsState = vi.hoisted(() => ({
    value: {} as Record<string, string | string[] | undefined>,
}));

type SpawnPayloadCapture = SessionSpawnNewInputV2 | null;
type SessionSpawnNewRpcRequest = ServerScopedMachineRpcParams<SessionSpawnNewInputV2>;
type SessionSpawnNewSuccessResult = Extract<SessionSpawnNewResultV1, Readonly<{ type: 'success' }>>;

function createCompatibleTestProfile(id = 'profile-test', defaultPermissionMode?: AIBackendProfile['defaultPermissionMode']) {
    return AIBackendProfileSchema.parse({
        id,
        name: 'Profile Test',
        defaultPermissionMode,
        description: undefined,
        environmentVariables: [],
        envVarRequirements: [],
        compatibility: {},
        defaultPermissionModeByAgent: {},
        defaultPermissionModeByTargetKey: {},
        defaultPersistenceModeByAgent: {},
        defaultPersistenceModeByTargetKey: {},
        compatibilityByTargetKey: {
            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: true,
        },
        isBuiltIn: false,
        createdAt: 1,
        updatedAt: 1,
        version: '1.0.0',
    });
}

function createScheduleAutomationDraft(params: Readonly<{
    name: string;
    description?: string;
    everyMinutes?: number;
}>): NewSessionAutomationDraft {
    return {
        pendingAutomationId: 'automation-11111111-1111-4111-8111-111111111111',
        enabled: true,
        name: params.name,
        description: params.description ?? '',
        triggers: [{
            clientId: '22222222-2222-4222-8222-222222222222',
            definition: {
                kind: 'schedule',
                enabled: true,
                schedule: {
                    kind: 'interval',
                    everyMs: (params.everyMinutes ?? 15) * 60_000,
                    scheduleExpr: null,
                    timezone: null,
                },
            },
        }],
    };
}

function buildAutomationAuthoringDraft(params: Readonly<{
    prompt: string;
    modelMode: ModelMode;
    permissionMode: PermissionMode;
    permissionModeUpdatedAt?: number | null;
    automation: NewSessionAutomationDraft;
    connectedServices?: unknown;
    capabilitySelection?: SessionCapabilitySelectionV1 | null;
    transcriptStorage?: 'persisted' | 'direct' | null;
    checkoutCreationDraft?: {
        kind: 'git_worktree';
        displayName: string;
        baseRef: string | null;
    } | null;
    acpSessionModeId?: string | null;
}>){
    return buildNewSessionAuthoringDraft({
        executionTarget: null,
        directory: '/tmp',
        checkoutCreationDraft: params.checkoutCreationDraft ?? null,
        organizationPlacement: { folderId: null, tagIds: [] },
        prompt: params.prompt,
        displayText: params.prompt,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        transcriptStorage: params.transcriptStorage ?? null,
        profileId: null,
        environmentVariables: null,
        resumeSessionId: null,
        permissionMode: params.permissionMode,
        permissionModeUpdatedAt: params.permissionModeUpdatedAt ?? null,
        modelId: params.modelMode === 'default' ? null : params.modelMode,
        modelUpdatedAt: null,
        capabilitySelection: params.capabilitySelection ?? null,
        connectedServices: normalizeSessionAuthoringConnectedServices(params.connectedServices ?? null),
        terminal: null,
        windowsRemoteSessionLaunchMode: null,
        windowsRemoteSessionConsole: null,
        acpSessionModeId: params.acpSessionModeId ?? null,
        sessionConfigOptionOverrides: null,
        automation: params.automation,
    });
}

// These launch-envelope cases serve a plain Machine/socket boundary. Keep its
// Account credential mode consistent; Account cipher behavior is covered by owner suites.
const localStorageBoundary = installLocalStorageMock();

async function createUseCreateNewSessionHarness(accountMode: 'plain' | 'e2ee' = 'plain') {
    const accountId = accountMode === 'plain' ? 'account-plain' : 'account-a';
    const createdSessions = new Map<string, ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>>();
    const captured: { value: SpawnPayloadCapture } = { value: null };
    const sessionSpawnNewRpcRequest: { value: SessionSpawnNewRpcRequest | null } = { value: null };
    let scopeStorage: (typeof import('@/sync/domains/state/storageStore'))['storage'];
    const modalAlertSpy = vi.fn((..._args: unknown[]) => {});
    const modalConfirmSpy = vi.fn(async () => false);
    let poolResolveMachineId: string | null = null;
    const servedMachines = new Map<string, Machine>();
    let profileInventory: ReturnType<typeof createReadyMachineAgentInventoryFixture> | null = null;
    const profileInventoryRpc = (method: string): unknown => {
        if (!profileInventory) return undefined;
        switch (method) {
            case RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE:
                return { protocolVersion: 1, projection: profileInventory.projection };
            case RPC_METHODS.CAPABILITIES_DETECT:
                return profileInventory.capabilities;
            case RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST:
                return { jobs: [] };
            default:
                return undefined;
        }
    };
    const poolResolveRequests: unknown[] = [];
    const captureSessionSpawnNewRequest = (request: SessionSpawnNewRpcRequest): void => {
        sessionSpawnNewRpcRequest.value = request;
        captured.value = request.payload;
    };
    const sessionSpawnNewRpcSpy = vi.fn(async (request: SessionSpawnNewRpcRequest): Promise<SessionSpawnNewResultV1> => {
        captureSessionSpawnNewRequest(request);
        return { type: 'error', code: 'spawn_failed', retryable: false };
    });
    const mockSessionSpawnSuccess = (sessionId: string, receipt?: Pick<SessionSpawnNewSuccessResult, 'worktreeInclude'>): void => {
        sessionSpawnNewRpcSpy.mockImplementationOnce(async (
            request: SessionSpawnNewRpcRequest,
        ): Promise<SessionSpawnNewSuccessResult> => {
            captureSessionSpawnNewRequest(request);
            const created = createPlainSessionCurrentProjectionRecordFixture({
                id: sessionId,
                metadata: { path: '/tmp', host: 'test-machine', machineId: request.machineId },
            });
            createdSessions.set(sessionId, created);
            sessionMetadata.replaceSession(sessionId, created);
            return {
                type: 'success',
                disposition: 'created',
                sessionId,
                executionTarget: request.payload.executionTarget,
                organizationPlacement: request.payload.organizationPlacement ?? { folderId: null, tagIds: [] },
                ...receipt,
                initialInput: request.payload.initialInput
                    ? { status: 'accepted', localId: `input-${sessionId}` }
                    : { status: 'notRequested' },
            };
        });
    };
    const machineBashSpy = vi.fn<(...args: unknown[]) => Promise<{
        success: boolean;
        stderr: string;
        stdout: string;
        exitCode: number;
    }>>(async () => ({
        success: true,
        stderr: '',
        stdout: '',
        exitCode: 0,
    }));
    let lastCreatedAutomation: Record<string, unknown> | null = null;
    const automationWriteRequests: string[] = [];
    const authoringMemoryHttp = createAuthoringMemoryHttpBoundary();
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: accountMode });
    const profileRows = new Map<string, ProfileRecordV1>();
    const unservedReads = createUnservedHttpReadLedger();
    const sessionMetadata = createSessionMetadataHttpBoundary(() => ({}));
    const fetchSpy = vi.fn(createSessionReadBatchFetchBoundary(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const authoringResponse = await authoringMemoryHttp.handle(input, init);
        if (authoringResponse) return authoringResponse;
        const url = String(input instanceof Request ? input.url : input);
        const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
        const path = new URL(url).pathname;
        const artifactResponse = artifacts.handle(`${path}${new URL(url).search}`, init);
        if (artifactResponse) return await artifactResponse;
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            return Response.json({ ...features, features: { ...features.features,
                machines: { ...features.features.machines, pools: { enabled: true } } }, capabilities: { ...features.capabilities,
                serverIdentity: { serverIdentityId: null } } });
        }
        if (path === '/v1/account/profile') return Response.json({ id: accountId });
        if (path === PROFILE_ROWS_ROUTE_V1) return Response.json(ProfileRowsListResponseV1Schema.parse({
            status: 'listed', rows: [...profileRows.values()].map(record => ({ id: record.id, revision: 1,
                content: { t: 'plain', v: record } })), nextCursor: null, complete: true, diagnostics: [],
            referenceGuardRevision: 1, transferControl: { status: 'absent' },
        }));
        if (path === PROFILE_RECORD_READ_ROUTE_V1 && method === 'POST') {
            const body = input instanceof Request ? await input.clone().text() : String(init?.body);
            const request = ProfileRowReadRequestV1Schema.parse(JSON.parse(body));
            const record = profileRows.get(request.id);
            const row = ProfileRowReadResponseV1Schema.parse(record
                ? { status: 'present', revision: 1, content: { t: 'plain', v: record } }
                : { status: 'absent' });
            return Response.json(request.includeTransferControl
                ? ProfileRowReadWithTransferV1Schema.parse({ row, transferControl: { status: 'absent' } })
                : row);
        }
        if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 1 });
        if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
        if ((path === '/v2/sessions' || path === '/v2/sessions/active') && method === 'GET') {
            return Response.json(createSessionListSourceFixture({
                sessions: [...createdSessions.values()], nextCursor: null, hasNext: false,
            }));
        }
        if (path === '/v2/sessions/lookup-by-tags' && method === 'POST') {
            return Response.json({ sessions: [...createdSessions.values()] });
        }
        if (method === 'PATCH' && /^\/v2\/sessions\/[^/]+$/.test(path)) {
            const patched = sessionMetadata.handle(url, init ?? { method, body: input instanceof Request ? await input.clone().text() : undefined });
            if (patched) return patched;
        }
        if (method === 'GET' && /^\/v1\/sessions\/[^/]+\/messages$/.test(path)) return Response.json({ messages: [], hasMore: false });
        if (path === '/v1/account/entity-rows/connected-accounts/purposes') return Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({
            status: 'present', revision: 1, content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') } }));
        const sessionRead = /^\/v2\/sessions\/([^/]+)$/.exec(path);
        if (sessionRead && method === 'GET') {
            const session = createdSessions.get(decodeURIComponent(sessionRead[1]));
            return session ? Response.json({ session }) : Response.json({ error: 'not_found' }, { status: 404 });
        }
        if (url.endsWith('/health')) {
            return Response.json({ status: 'ok' });
        }
        if (url.endsWith('/v1/auth/ping')) {
            return Response.json({ ok: true });
        }
        if (path === '/v1/machines' && method === 'GET') {
            return Response.json([...servedMachines.values()].map(machine =>
                createPlainMachineRowFixture({ id: machine.id, accountId, machine })));
        }
        if (path === '/v1/machines/read-batch' && method === 'POST') {
            return createMachineReadBatchResponseFixture(init?.body, id => id === 'm1' ? createPlainMachineRowFixture({ id, accountId, machine: servedMachines.get(id) }) : null);
        }
        if (path === '/v1/machines/pools/resolve' && method === 'POST' && poolResolveMachineId) {
            const body = input instanceof Request ? await input.clone().text() : String(init?.body);
            const request = JSON.parse(body) as Readonly<{ poolId: string }>;
            poolResolveRequests.push(request);
            return Response.json({ kind: 'resolved', poolId: request.poolId,
                machineId: poolResolveMachineId, priorityTier: 0, repositoryLocality: 'matched' });
        }
        if (url.endsWith('/v1/machines/m1')) {
            return Response.json({ machine: createPlainMachineRowFixture({ id: 'm1', accountId, machine: servedMachines.get('m1') }) });
        }
        if (path === '/v1/machines/m1/access') {
            const custodian = { accountId, displayName: 'Test Account' };
            return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
                machineId: 'm1', custodian,
                access: { custodian, role: 'manage', resourceMode: accountMode, accessState: 'ready' },
                canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
            }));
        }
        if (url.endsWith('/v1/account/encryption')) {
            return Response.json({ mode: accountMode, updatedAt: 1 });
        }
        if (path === '/v1/account/encryption/currentness' && accountMode === 'plain') {
            return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        }
        if (url.endsWith('/v2/account/settings') && method === 'GET') {
            return Response.json({ content: accountMode === 'plain' ? { t: 'plain', v: {} } : null, version: 1 });
        }
        if (url.includes('/v3/automations?')) {
            const automation = lastCreatedAutomation
                ? (() => {
                    const { executionRecipe: _recipe, triggers, ...summary } = lastCreatedAutomation;
                    return {
                        ...summary,
                        triggers: (triggers as ReadonlyArray<Record<string, unknown>>).map((trigger) => {
                            const { triggerDefinitionEnvelope: _privateEnvelope, ...publicTrigger } = trigger;
                            return publicTrigger;
                        }),
                    };
                })()
                : null;
            return Response.json({
                automations: automation ? [automation] : [],
                nextCursor: null,
            });
        }
        if (url.endsWith('/v3/automations') && method === 'POST') {
            const body = input instanceof Request
                ? await input.clone().text()
                : String(init?.body ?? '{}');
            automationWriteRequests.push(body);
            const request = JSON.parse(body) as Record<string, any>;
            const createdAt = 1_786_257_600_000;
            const executionRecipe = request.executionRecipe as Record<string, any>;
            const target = executionRecipe.target as Record<string, any>;
            const created = {
                id: request.automationId,
                name: request.name,
                description: request.description ?? null,
                enabled: request.enabled,
                targetType: target.kind,
                existingSessionId: target.kind === 'existingSession' ? target.sessionId : null,
                templateVersion: executionRecipe.templateVersion,
                lastRunAt: null,
                createdAt,
                updatedAt: createdAt,
                assignments: (request.assignments ?? []).map((assignment: Record<string, unknown>) => ({
                    ...assignment,
                    enabled: assignment.enabled ?? true,
                    priority: assignment.priority ?? 0,
                    updatedAt: createdAt,
                })),
                executionRecipe,
                triggers: (request.triggers ?? []).map((entry: Record<string, any>) => ({
                    id: entry.triggerId,
                    revision: 0,
                    enabled: entry.trigger.enabled,
                    createdAt,
                    updatedAt: createdAt,
                    ...entry.trigger,
                    nextRunAt: null,
                    triggerDefinitionEnvelope: null,
                })),
            };
            lastCreatedAutomation = created;
            return Response.json(created);
        }
        const bootstrapResponse = createEmptyAccountMigrationCensusHttpResponse(path, init) ?? createEmptyAccountBootstrapHttpResponse(path, init);
        if (bootstrapResponse) return bootstrapResponse;
        return unservedReads.refuse(method, url);
    }));

    installNewSessionScreenModelCommonModuleMocks({
        // The default testkit translate renders `key(param=value)`, so an alert
        // that names WHICH reference it refused stays observable here. A key
        // called without params still renders as the bare key.
        text: () => createTextModuleMock(),
        modal: async () => ({
            Modal: {
                alert: modalAlertSpy,
                confirm: modalConfirmSpy,
            },
        }),
        routerConfig: {
            router: {
                push: vi.fn(),
                replace: vi.fn(),
                back: vi.fn(),
                setParams: vi.fn(),
            },
            params: () => routerSearchParamsState.value,
            navigation: {},
            pathname: '/new',
        },
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(fetchSpy);
    vi.doUnmock('@/sync/domains/state/storage');
    vi.doUnmock('@/sync/domains/state/persistence');
    const persistence = await import('@/sync/domains/state/persistence');
    const clearNewSessionDraftSpy = vi.spyOn(persistence, 'clearNewSessionDraft');
    const saveSessionDraftsSpy = vi.spyOn(persistence, 'saveSessionDrafts');
    await loadSyncSingletonForTests();
    await selectNewSessionTestHome();
    ({ storage: scopeStorage } = await import('@/sync/domains/state/storageStore'));
    // Automation authoring captures the same canonical Account lifetime that owns
    // stored-content availability. The test server and credential fixtures
    // above are both for server-a/account-a, so mount that scope through the
    // incumbent store owner instead of registering a test-only reader.
    scopeStorage.getState().activateProfileScope({ serverId: 'server-a', accountId });
    scopeStorage.getState().activateSettingsScope({ serverId: 'server-a', accountId });
    scopeStorage.getState().applySettings(scopeStorage.getState().settings, 1);
    scopeStorage.getState().applyMachines([createMachineFixture({ id: 'm1' })], true, { sourceServerId: 'server-a' });
    const upsertPendingMessageSpy = vi.spyOn(scopeStorage.getState(), 'upsertPendingMessage');
    const markSessionOptimisticThinkingSpy = vi.spyOn(scopeStorage.getState(), 'markSessionOptimisticThinking');
    const { sync } = await import('@/sync/syncEngine');
    const secret = new Uint8Array(32).fill(7);
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = accountMode === 'plain' ? { token } : { token, secret: Buffer.from(secret).toString('base64url') };
    await sync.switchServer(credentials);
    scopeStorage.getState().applySettings(scopeStorage.getState().settings, 1);
    scopeStorage.getState().applyMachines([createMachineFixture({ id: 'm1' })], true, { sourceServerId: 'server-a' });
    // Scheduled Automation persistence uses the real Account-encryption reader,
    // which in turn uses the canonical reachability-supervised fetch boundary.
    // Retain the same Home lifetime a mounted application would own so those
    // tests exercise the real writer without waiting for an absent app shell.
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const activeHome = getActiveServerSnapshot();
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const saveHomeCredentials = async () => {
        expect(await TokenStorage.setCredentialsForServerUrl(activeHome.serverUrl, {
            serverId: activeHome.serverId,
        }, credentials)).toBe(true);
    };
    await saveHomeCredentials();
    const {
        acquireServerReachabilitySupervisor,
        invalidateServerReachabilitySupervisor,
        peekServerReachabilityState,
        waitForServerReachable,
    } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    const reachabilityLease = await acquireServerReachabilitySupervisor({
        serverUrl: activeHome.serverUrl,
        token,
    });
    await waitForServerReachable({
        serverUrl: activeHome.serverUrl,
        token,
        timeoutMs: 1_000,
    });
    const refreshAutomationsSpy = vi.spyOn(sync, 'refreshAutomations');
    const syncSendMessageSpy = vi.spyOn(sync, 'sendMessage');
    const automationCaptured = {
        get value() {
            return lastCreatedAutomation;
        },
    };
    // The daemon transport is the boundary; Action dispatch and local launch custody stay real.
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    vi.spyOn(apiSocket, 'machineRPC').mockImplementation(async (machineId, method, input, options) => {
        options?.onIssued?.();
        const inventoryReply = profileInventoryRpc(method);
        if (inventoryReply !== undefined) return inventoryReply;
        if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return createExistingSessionDirectoryPreflightResult(input);
        if (method === 'bash') {
            const request = input as Readonly<{ command?: string; argv?: readonly string[]; cwd: string }>;
            return await machineBashSpy(machineId, request, request.cwd, { serverId: 'server-a' });
        }
        const payload = SessionSpawnNewInputV2Schema.parse(input);
        return await sessionSpawnNewRpcSpy({
            serverId: payload.executionTarget.serverId,
            machineId,
            method,
            payload,
        });
    });
    const { createSocketIoBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
    const socketFactory = await import('@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient');
    // The remote socket is the network boundary; scoped credential/encryption/RPC owners stay real.
    vi.spyOn(socketFactory, 'createEphemeralServerSocketClient').mockImplementation(async () => {
        const { socket } = createSocketIoBoundaryStub();
        socket.emitWithAck.mockImplementation(async (event, input) => {
            expect(event).toBe('rpc-call');
            // This remote-server fixture receives the canonical plain Socket RPC envelope.
            const request = input as Readonly<{ method: string; params: unknown }>;
            const inventoryReply = request.method.startsWith('m1:') ? profileInventoryRpc(request.method.slice(3)) : undefined;
            if (inventoryReply !== undefined) return { ok: true, result: inventoryReply };
            if (request.method === `m1:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
                return { ok: true, result: createExistingSessionDirectoryPreflightResult(request.params) };
            }
            expect(request.method).toBe(`m1:${RPC_METHODS.SESSION_SPAWN_NEW}`);
            const payload = SessionSpawnNewInputV2Schema.parse(request.params);
            const result = await sessionSpawnNewRpcSpy({
                serverId: payload.executionTarget.serverId, machineId: 'm1',
                method: RPC_METHODS.SESSION_SPAWN_NEW, payload,
            });
            return { ok: true, result };
        });
        // The real pool returns an acquired, connected socket to the RPC owner.
        socket.connect();
        return { ...socket, getSocketId: () => socket.id };
    });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { executeSessionSpawnNewAction } = await import('@/sync/ops/actions/sessionSpawnNewAction');
    const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const actionExecutor = createDefaultActionExecutor();
    const spawnActions: Array<Awaited<ReturnType<typeof executeSessionSpawnNewAction>>> = [];
    const { useCreateNewSession: useCreateNewSessionOwner } = await import('./useCreateNewSession');
    type UseCreateNewSessionTestParams = Omit<Parameters<typeof useCreateNewSessionOwner>[0], 'resolveSavedSecretReference'> & Readonly<{
        resolveSavedSecretReference?: Parameters<typeof useCreateNewSessionOwner>[0]['resolveSavedSecretReference'];
        secrets?: readonly NonNullable<ReturnType<Parameters<typeof useCreateNewSessionOwner>[0]['resolveSavedSecretReference']>['secret']>[];
    }>;
    const useCreateNewSession = (params: UseCreateNewSessionTestParams) => useCreateNewSessionOwner({
        ...params,
        draftScope: params.draftScope ?? { serverId: 'server-a', accountId },
        resolveSavedSecretReference: params.resolveSavedSecretReference ?? ((ref) => {
            const secret = params.secrets?.find((candidate) => candidate.id === ref) ?? null;
            return {
                ref,
                kind: 'personal' as const,
                status: secret ? 'ready' as const : 'temporarily_unavailable' as const,
                entry: null,
                secret,
                revision: secret ? 1 : null,
                fingerprint: secret ? `test:${ref}` : null,
            };
        }),
    });
    const initialStore = scopeStorage.getState();
    const defaultSpawn = sessionSpawnNewRpcSpy.getMockImplementation()!;
    return {
        async reset() {
            unservedReads.reset();
            authoringMemoryHttp.reset();
            artifacts.clear();
            createdSessions.clear();
            profileRows.clear();
            profileInventory = null;
            servedMachines.clear();
            captured.value = null;
            spawnActions.length = 0;
            sessionSpawnNewRpcRequest.value = null;
            poolResolveMachineId = null;
            poolResolveRequests.length = 0;
            lastCreatedAutomation = null;
            automationWriteRequests.length = 0;
            sessionSpawnNewRpcSpy.mockReset().mockImplementation(defaultSpawn);
            refreshAutomationsSpy.mockClear();
            syncSendMessageSpy.mockClear();
            scopeStorage.setState({ sessions: {}, sessionPending: {} });
            const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
            actionOperationStore.reset();
            vi.stubGlobal('fetch', fetchSpy);
            setRuntimeFetch(fetchSpy);
            await selectNewSessionTestHome();
            await saveHomeCredentials();
            await sync.switchServer(credentials);
            scopeStorage.getState().applySettings(
                initialStore.settings,
                Math.max(scopeStorage.getState().settingsVersion ?? 0, 1),
            );
            scopeStorage.getState().applyMachines([createMachineFixture({ id: 'm1' })], true, { sourceServerId: 'server-a' });
            // The shared Vitest setup resets `runtimeFetch` and unstubs `fetch`
            // after every test, while the retained reachability supervisor above
            // keeps probing through that boundary. Re-arm it before each test so a
            // real-owner write (scheduled Automation persistence) reaches this
            // fixture instead of the platform network, which would first mark
            // server-a unreachable and then burn the full reachability wait.
            vi.stubGlobal('fetch', fetchSpy);
            setRuntimeFetch(fetchSpy);
            if (peekServerReachabilityState(activeHome.serverUrl, token)?.phase !== 'online') {
                const endpoint = { serverUrl: activeHome.serverUrl, token };
                await invalidateServerReachabilitySupervisor({ ...endpoint, supersede: true });
                await waitForServerReachable({ ...endpoint, timeoutMs: 1_000 });
            }
            expect(peekServerReachabilityState(activeHome.serverUrl, token)?.phase).toBe('online');
        },
        useCreateNewSession,
        async seedProfile(profile: ReturnType<typeof createCompatibleTestProfile>, secretBindings: Readonly<Record<string, string>> = {}) {
            // The sparse Preset inherits the Machine's available Agent. Supply the daemon
            // declaration and readiness at their wire boundary, leaving admission real.
            const machine = createHydratedPlainMachineFixture({ id: 'm1', accountId, machine: { activeAt: Date.now() } });
            servedMachines.set(machine.id, machine);
            profileInventory = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
            await publishMachineInventoryForTest({ serverId: 'server-a', accountId }, [machine]);
            // This fixture represents a retained Profile, read through the real
            // Account catalog. Historical definitions are import-only writes.
            profileRows.set(profile.id, ProfileRecordV1Schema.parse({ v: 1, id: profile.id,
                definition: { kind: 'legacy', profile }, enabled: true, promptStack: [], secretBindings,
            }));
            const { refreshProfileCatalog } = await import('@/sync/engine/settings/profileCatalogEngine');
            await refreshProfileCatalog({ serverId: 'server-a', accountId });
            const { getProfileCatalogSnapshot } = await import('@/sync/store/settings/profileCatalogSnapshot');
            const snapshot = getProfileCatalogSnapshot({ serverId: 'server-a', accountId });
            const replies = await Promise.allSettled(fetchSpy.mock.results.map(result => result.value));
            const failedReplies = replies.flatMap(reply => reply.status === 'rejected' ? [String(reply.reason)] : []);
            const paths = fetchSpy.mock.calls.map(([input]) => new URL(String(input instanceof Request ? input.url : input)).pathname);
            expect(snapshot?.catalog, `The real Account catalog must admit the seeded Profile: ${JSON.stringify({ catalog: snapshot?.catalog, failedReplies, paths })}`).toMatchObject({
                status: 'ready', records: expect.arrayContaining([expect.objectContaining({
                    record: expect.objectContaining({ id: profile.id }),
                })]),
            });
        },
        renderWithAuth: async (children: React.ReactElement) => await renderTestScreen(
            React.createElement(InjectedAuthProvider, { credentials, children }),
        ),
        renderWithActionExecutor: async (children: React.ReactElement) => await renderTestScreen(
            React.createElement(InjectedAuthProvider, {
                credentials,
                children: React.createElement(NewSessionEmbeddedHostProvider, {
                    host: {
                        params: {}, setParams() {}, openDraft() {}, onHandedOff() {}, demanded: true,
                        // Exercise real Action admission; only replace the bundler-only lazy module load.
                        executeSpawnAction: async (input, context) => {
                            const result = await executeSessionSpawnNewAction(input, context, actionExecutor);
                            spawnActions.push(result);
                            return result;
                        },
                    },
                    children,
                }),
            }),
        ),
        spawnActions,
        fetchSpy,
        poolResolveRequests,
        setPoolResolveMachineId(machineId: string) { poolResolveMachineId = machineId; },
        serveMachine(machine: Machine) { servedMachines.set(machine.id, machine); },
        storage: scopeStorage,
        setLocalSearchParams(nextParams: Record<string, string | string[] | undefined>) {
            routerSearchParamsState.value = { ...nextParams };
        },
        captured,
        unservedReads,
        automationCaptured,
        modalAlertSpy,
        modalConfirmSpy,
        clearNewSessionDraftSpy,
        refreshAutomationsSpy,
        upsertPendingMessageSpy,
        markSessionOptimisticThinkingSpy,
        saveSessionDraftsSpy,
        syncSendMessageSpy,
        sessionSpawnNewRpcSpy,
        sessionSpawnNewRpcRequest,
        mockSessionSpawnSuccess,
        servePersistedSession(session: ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>) {
            createdSessions.set(session.id, session);
            sessionMetadata.replaceSession(session.id, session);
        },
        machineBashSpy,
        dispose: async () => await reachabilityLease.release(),
    };
}

let harness: Awaited<ReturnType<typeof createUseCreateNewSessionHarness>> | null = null;
let restoreExecutorModuleLoader: (() => void) | undefined;
async function renderScreen(children: React.ReactElement) {
    if (!harness) throw new Error('useCreateNewSession permission harness was not initialized');
    // Sync's transport credentials do not authenticate the UI Action caller.
    return await harness.renderWithAuth(children);
}
async function setupUseCreateNewSessionHarness() {
    if (!harness) {
        throw new Error('useCreateNewSession permission harness was not initialized');
    }
    await harness.reset();
    return harness;
}

// Compile the cold Sync/Action graph during collection; per-test setup owns
// restoring the admitted Account and the observed launch journey.
harness = await createUseCreateNewSessionHarness();
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
await prepareSessionDraftPersistenceStorage();

describe('useCreateNewSession permission seeding', () => {
    beforeAll(async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
    });
    afterAll(async () => {
        restoreExecutorModuleLoader?.();
        await harness?.dispose();
        harness = null;
        const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        resetRuntimeFetch();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        localStorageBoundary.restore();
    });
    beforeEach(() => {
        harness?.unservedReads.reportOnFailure();
        routerSearchParamsState.value = {};
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it.each(['server', 'acp'] as const)('launches OpenCode %s without promoting the saved Home address to a launch override', async (mode) => {
        const launchHarness = await setupUseCreateNewSessionHarness();
        const { useCreateNewSession, captured, storage, renderWithActionExecutor, spawnActions, modalAlertSpy } = launchHarness;
        let handleCreateSession: (() => Promise<void>) | null = null;
        const telemetry = await import('@/utils/system/sentry');
        const errors = vi.spyOn(telemetry, 'captureExceptionIfEnabled');
        function Test() {
            const hook = useCreateNewSession({
                launchIntentSignature: `opencode-${mode}`,
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1', selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(), setIsResumeSupportChecking: vi.fn(),
                pluginSettings: { account: {
                    opencodeBackendMode: mode,
                    opencodeServerBaseUrlByServerIdV1: { 'server-a': 'https://opencode.example.test/path' },
                } },
                pluginSettingsReadiness: { ready: true, settled: true, loading: false, error: null },
                selectedProfileId: null, profileMap: new Map(),
                agentType: 'opencode', permissionMode: 'default', modelMode: 'default',
                promptStore: createNewSessionPromptStore('hello'), resumeSessionId: '', agentNewSessionOptions: null,
                machineEnvPresence: { isPreviewEnvSupported: false, isLoading: false, meta: {}, refreshedAt: null, refresh: () => {} },
                secretBindingsByProfileId: {}, selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {}, selectedMachineCapabilities: null,
                targetServerId: 'server-a', allowedTargetServerIds: ['server-a'],
            });
            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }
        try {
            await renderWithActionExecutor(React.createElement(Test));
            expect(handleCreateSession).toBeTypeOf('function');
            await act(async () => { await invokeHandleCreateSession(handleCreateSession); });
            expect(captured.value, JSON.stringify({ actions: spawnActions, alerts: modalAlertSpy.mock.calls, errors: errors.mock.calls.map(([error]) => String(error)) })).not.toBeNull();
            expect(captured.value?.configuration?.options).toMatchObject({
                opencodeBackendMode: { value: mode },
            });
            expect(captured.value?.configuration?.options).not.toHaveProperty('opencodeServerBaseUrl');
            expect(captured.value).not.toHaveProperty('environmentVariables');
        } finally {
            errors.mockRestore();
        }
    });

    it.each([true, false])('passes continuation intent with qualified Project context and canonical permissions into the strict Action request (%s)', async continuation => {
        const { useCreateNewSession, captured, modalAlertSpy } = await setupUseCreateNewSessionHarness();
        const projectContext = { projectRef: { serverId: 'server-a', projectKey: 'project-a' },
            sourceRef: { serverId: 'server-a', sourceId: 'source-a' } };

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                backendTarget: { kind: 'backend', backendId: 'codex' },
                authoringDraft: buildNewSessionAuthoringDraftFromTempData({ prompt: '', agentType: 'codex', projectContext }),
                managedDefaultsContext: buildManagedSessionDefaultsContext({}),
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                resumeSessionId: '',
                sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'parent', forkPoint: { type: 'latest' }, ...(continuation ? { continuation: true } : {}) },
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
        const writes = vi.spyOn(getPersistenceStorage(), 'set');
        // The other case spied on the same store; preparing this one is not its launch.
        writes.mockClear();

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value, JSON.stringify(modalAlertSpy.mock.calls)).not.toBeNull();
        expect(writes.mock.calls.map(([key]) => key).filter(key => key === 'settings' || key.startsWith('account-settings:'))).toEqual([]);
        const { renderHook } = await import('@/dev/testkit');
        const { useNewSessionBackendTargetState } = await import('./screenModel/useNewSessionBackendTargetState');
        const next = await renderHook(() => useNewSessionBackendTargetState({ entries: [], projectionPhase: 'ready' }));
        const { resolveBackendTargetKeyV2 } = await import('@/agents/backendCatalog/backendTargetKeyV2');
        expect(resolveBackendTargetKeyV2(next.getCurrent().backendTarget)).toBe(
            buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
        );
        await next.unmount();
        expect(captured.value?.permissionMode).toBe('safe-yolo');
        expect(captured.value?.projectContext).toEqual(projectContext);
        expect(captured.value?.sourceContext).toEqual({ v: 1, kind: 'session_replay', sourceSessionId: 'parent',
            forkPoint: { type: 'latest' }, ...(continuation ? { continuation: true } : {}) });
        expect(typeof captured.value?.configuration?.permissionIntent.updatedAtMs).toBe('number');
        expect(Number.isFinite(captured.value?.configuration?.permissionIntent.updatedAtMs)).toBe(true);
        expect((captured.value?.configuration?.permissionIntent.updatedAtMs ?? 0)).toBeGreaterThan(0);
    });

    it('preserves persisted last-used agent settings when the draft has no canonical backendTarget', async () => {
        const { useCreateNewSession, storage } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const { readLastUsedBackendSelection, rememberLastUsedBackendSelection } =
            await import('@/sync/domains/state/newSessionTargetUiState');
        const scope = storage.getState().settingsScope;
        expect(scope).not.toBeNull();
        rememberLastUsedBackendSelection(scope, { lastUsedAgent: 'codex', lastUsedBackendTarget: null });
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        await vi.waitFor(() => expect(storage.getState().authoringMemory.recentMachinePaths).toEqual([{ machineId: 'm1', path: '/tmp' }]));
        expect(readLastUsedBackendSelection(scope)).toEqual({ lastUsedAgent: 'codex', lastUsedBackendTarget: null });
    });

    it('passes resumeSessionId through without pre-spawn capability probing', async () => {
        const { useCreateNewSession, captured } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex' as any,
                permissionMode: 'default' as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                // An opaque Agent-issued session id, not a user-shaped token:
                // the spawn request must carry these bytes unchanged.
                resumeSessionId: 'fx/AB+cd==/01JQ',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value?.configuration?.providerSessionResume).toEqual({ kind: 'provider_session.v1', providerSessionId: 'fx/AB+cd==/01JQ' });
    });

    it('includes the selected model and initial message in the strict Action request', async () => {
        const {
            useCreateNewSession,
            captured,
            mockSessionSpawnSuccess,
            syncSendMessageSpy,
        } = await setupUseCreateNewSessionHarness();

        mockSessionSpawnSuccess('sess_target');

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex' as any,
                permissionMode: 'default' as PermissionMode,
                modelMode: 'gpt' as any,
                promptStore: createNewSessionPromptStore('hello'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value).toEqual(expect.objectContaining({
            initialInput: { text: 'hello' },
            configuration: expect.objectContaining({
                model: expect.objectContaining({ value: 'gpt' }),
            }),
        }));
        expect(syncSendMessageSpy).not.toHaveBeenCalled();
    });

    it('uses canonical provider selection in the strict Action request when presentation mode is Automatic', async () => {
        const {
            useCreateNewSession,
            captured,
            mockSessionSpawnSuccess,
            syncSendMessageSpy,
        } = await setupUseCreateNewSessionHarness();

        mockSessionSpawnSuccess('sess_target');

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };
        const authoringDraft = buildNewSessionAuthoringDraft({
            executionTarget: null,
            directory: '/tmp',
            checkoutCreationDraft: null,
            organizationPlacement: { folderId: null, tagIds: [] },
            prompt: 'hello',
            displayText: 'hello',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            transcriptStorage: null,
            profileId: null,
            environmentVariables: null,
            resumeSessionId: null,
            permissionMode: 'default',
            permissionModeUpdatedAt: null,
            modelSelection: SessionModelSelectionV1Schema.parse({
                v: 1,
                updatedAt: 456,
                ref: {
                    agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }),
                    providerConnectionId: 'pc_openrouter',
                    modelId: 'default',
                },
            }),
            capabilitySelection: null,
            connectedServices: null,
            terminal: null,
            windowsRemoteSessionLaunchMode: null,
            windowsRemoteSessionConsole: null,
            acpSessionModeId: null,
            sessionConfigOptionOverrides: null,
            automation: null,
        });

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex' as any,
                permissionMode: 'default' as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('hello'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
                authoringDraft,
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));
        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value).toEqual(expect.objectContaining({
            initialInput: { text: 'hello' },
            modelSelection: authoringDraft.modelSelection,
        }));
        expect(syncSendMessageSpy).not.toHaveBeenCalled();
    });

    it.each([
        ['matching Home and Machine on a supporting daemon', 'server-a', 'm1', true, true],
        ['matching Home and Machine on an unsupported daemon', 'server-a', 'm1', false, false],
        ['different Home', 'server-b', 'm1', true, false],
        ['different Machine', 'server-a', 'm2', true, false],
    ] as const)('emits Machine Pool origin only for a %s', async (_case, originServerId, originMachineId, supportsOrigin, expectedOrigin) => {
        const { useCreateNewSession, captured, serveMachine, renderWithActionExecutor, spawnActions, modalAlertSpy } = await setupUseCreateNewSessionHarness();
        let handleCreateSession: null | (() => Promise<void>) = null;
        const poolId = '3a948f0c-bc30-491c-b764-37f0e6744d1f';
        // The origin assertion must cross an available Machine's actual spawn transport.
        const selectedMachine = createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-plain', machine: {
            activeAt: Date.now(),
            operationProtocolCapabilities: {
                sessionSpawn: { protocolVersions: [1] },
                ...(supportsOrigin ? { sessionSpawnPlacementOrigin: { protocolVersions: [1] } } : {}),
            },
            operationProtocolCapabilitiesRevision: 1,
        } });
        serveMachine(selectedMachine);
        await publishMachineInventoryForTest({ serverId: 'server-a', accountId: 'account-plain' }, [selectedMachine]);
        const authoringDraft = buildNewSessionAuthoringDraft({
            executionTarget: {
                kind: 'machine',
                target: { serverId: originServerId, machineId: originMachineId },
                selectionOrigin: { kind: 'machine_pool', poolId },
            },
            directory: '/tmp',
            checkoutCreationDraft: null,
            organizationPlacement: { folderId: null, tagIds: [] },
            prompt: 'hello',
            displayText: 'hello',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            transcriptStorage: null,
            profileId: null,
            environmentVariables: null,
            resumeSessionId: null,
            permissionMode: 'default',
            permissionModeUpdatedAt: null,
            capabilitySelection: null,
            connectedServices: null,
            terminal: null,
            windowsRemoteSessionLaunchMode: null,
            windowsRemoteSessionConsole: null,
            acpSessionModeId: null,
            sessionConfigOptionOverrides: null,
            automation: null,
        });

        function Test() {
            const hook = useCreateNewSession({
                launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine,
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'default' as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('hello'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence: {
                    isPreviewEnvSupported: false,
                    isLoading: false,
                    meta: {},
                    refreshedAt: null,
                    refresh: () => {},
                },
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
                authoringDraft,
            });
            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderWithActionExecutor(React.createElement(Test));
        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value, JSON.stringify({ actions: spawnActions, alerts: modalAlertSpy.mock.calls })).not.toBeNull();
        if (expectedOrigin) {
            expect(captured.value?.placementOrigin).toEqual({ kind: 'machine_pool', poolId });
        } else {
            expect(captured.value).not.toHaveProperty('placementOrigin');
        }
    });

    it.each([false, true])('resolves once in the placement popover and Send consumes its pin (stale: %s)', async (stale) => {
        const { useCreateNewSession, captured, setPoolResolveMachineId, poolResolveRequests, sessionSpawnNewRpcSpy, modalAlertSpy, spawnActions, renderWithActionExecutor } = await setupUseCreateNewSessionHarness();
        const { useSessionMachineChoicePopover } = await import('../placement/sessionPlacementPopovers');
        const poolId = '3a948f0c-bc30-491c-b764-37f0e6744d1f';
        const selectedMachine = createMachineFixture({ id: 'm1' });
        const onResolvedPoolMachine = vi.fn();
        const source = { provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const,
            displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'acme/web', defaultBranch: 'main' }, protocol: 'https' as const };
        const authoringDraft = buildNewSessionAuthoringDraft({
            executionTarget: { kind: 'machine', target: { serverId: 'server-a', machineId: 'm1' },
                selectionOrigin: { kind: 'machine_pool', poolId } },
            sessionPlacement: { kind: 'machine', target: { serverId: 'server-a', machineId: 'm1' },
                projectFiles: { kind: 'git_clone', source, branch: 'main' } },
            directory: '/tmp', checkoutCreationDraft: null, organizationPlacement: { folderId: null, tagIds: [] },
            prompt: 'hello', displayText: 'hello',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            transcriptStorage: null, profileId: null, environmentVariables: null, resumeSessionId: null,
            permissionMode: 'default', permissionModeUpdatedAt: null, capabilitySelection: null,
            connectedServices: null, terminal: null, windowsRemoteSessionLaunchMode: null,
            windowsRemoteSessionConsole: null, acpSessionModeId: null, sessionConfigOptionOverrides: null, automation: null,
        });
        setPoolResolveMachineId('m1');
        let send: (() => Promise<void>) | null = null;
        const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/web' };
        const pool = { pool: { id: poolId, name: 'Development', description: null, revision: 1,
            createdAt: 1, updatedAt: 1, members: [] },
            availability: { state: 'known' as const, connectedCount: 1, enabledCount: 1 } };
        function Test() {
            useSessionMachineChoicePopover({ selectedMachine, selectedServerId: 'server-a', targetServerId: 'server-a',
                selectMachineTarget: vi.fn(), executionTarget: authoringDraft.executionTarget, repository,
                machinePoolRequestKey: 'draft-pool-repo', selectMachinePoolTarget: onResolvedPoolMachine,
                machinePoolGroups: [{ serverId: 'server-a', serverName: 'Home', accountId: 'account-plain',
                    pools: [pool] }] });
            const hook = useCreateNewSession({
                launchIntentSignature: 'draft-pool-repo', router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1', selectedPath: '/tmp', selectedMachine,
                setIsCreating: vi.fn(), setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null, profileMap: new Map(),
                agentType: 'codex', permissionMode: 'default', modelMode: 'default',
                promptStore: createNewSessionPromptStore('hello'), resumeSessionId: '', agentNewSessionOptions: null,
                machineEnvPresence: { isPreviewEnvSupported: false, isLoading: false, meta: {}, refreshedAt: null, refresh: () => {} },
                secretBindingsByProfileId: {}, selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {}, selectedMachineCapabilities: null,
                targetServerId: 'server-a', allowedTargetServerIds: ['server-a'], authoringDraft,
                draftId: 'draft-pool-repo',
            });
            send = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }
        await renderWithActionExecutor(React.createElement(Test));
        await vi.waitFor(() => expect(onResolvedPoolMachine).toHaveBeenCalledExactlyOnceWith({
            serverId: 'server-a', poolId, machineId: 'm1',
        }));
        expect(poolResolveRequests).toHaveLength(1);
        // A second selection would pick another Machine. Send must retain the selected pin.
        setPoolResolveMachineId('m2');
        if (stale) sessionSpawnNewRpcSpy.mockResolvedValueOnce({ type: 'error', code: 'machine_offline', retryable: true });
        await act(async () => { await send?.(); });
        expect(poolResolveRequests).toHaveLength(1);
        expect(onResolvedPoolMachine).toHaveBeenCalledTimes(1);
        expect(sessionSpawnNewRpcSpy, JSON.stringify(modalAlertSpy.mock.calls)).toHaveBeenCalledTimes(1);
        if (stale) {
            expect(spawnActions.at(-1)).toMatchObject({ ok: false, errorCode: 'machine_offline' });
        } else {
            expect(captured.value).toMatchObject({ executionTarget: { serverId: 'server-a', machineId: 'm1' },
                sessionPlacement: { kind: 'machine', target: { serverId: 'server-a', machineId: 'm1' },
                    projectFiles: { kind: 'git_clone', source, branch: 'main' } } });
        }
    });

    it.each(['/h.runs', '/pet'])('runs %s for the created session without sending the slash text as the first message', async (command) => {
        const {
            useCreateNewSession,
            captured,
            mockSessionSpawnSuccess,
            syncSendMessageSpy,
        } = await setupUseCreateNewSessionHarness();

        mockSessionSpawnSuccess('sess_runs');
        const replace = vi.fn();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false, featureToggles: { 'execution.runs': true } } as unknown as Settings;
        (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex' as any,
                permissionMode: 'default' as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(command),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
                // The Runs feature decision reaches the launcher as this flag, not through settings.
                executionRunsEnabled: true,
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value?.initialInput).toBeUndefined();
        expect(syncSendMessageSpy).not.toHaveBeenCalled();
        if (command === '/pet') expect(replace.mock.calls.map(([href]) => href)).toContain('/settings/pets');
    });

    it('passes connectedServices bindings into the strict Action request when provided', async () => {
        const { useCreateNewSession, captured } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                resumeSessionId: '',
                agentNewSessionOptions: {
                    connectedServices: {
                        v: 1,
                        bindingsByServiceId: {
                            [ANTHROPIC_CONNECTED_ACCOUNT_KEY]: {
                                source: 'connected',
                                selection: 'profile',
                                profileId: 'work',
                            },
                        },
                    },
                },
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value).not.toBeNull();
        expect(captured.value?.connectedServices).toEqual({
            v: 2,
            bindingsByServiceId: {
                [ANTHROPIC_CONNECTED_ACCOUNT_KEY]: {
                    source: 'connected',
                    selection: 'profile',
                    profileId: 'work',
                },
            },
        });
    });

    it('passes capabilitySelection into the strict Action request when provided', async () => {
        const { useCreateNewSession, captured } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'default' as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                capabilitySelection: { mcp: {
                    v: 1,
                    managedServersEnabled: false,
                    forceIncludeServerIds: ['server-portable'],
                    forceExcludeServerIds: [],
                } },
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value?.capabilitySelection).toEqual({
            mcp: {
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['server-portable'],
                forceExcludeServerIds: [],
            },
        });
    });

    // The hook accepts every `BackendTargetRefV2Input`, including the string key form; reading
    // the consent definition id must not assume an object target.
    it.each([
        ['the default object target', undefined],
        ['a string backend target key', 'backend:claude'],
    ] as const)('starts a new Session that asks for Direct as Direct, asking no install consent before the Agent inventory is known (%s)', async (_label, spawnBackendTarget) => {
        const { useCreateNewSession, captured, modalConfirmSpy } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'claude',
                permissionMode: 'default' as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                transcriptStorage: 'direct',
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
                ...(spawnBackendTarget ? { spawnBackendTarget } : {}),
            } as any);

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value?.transcriptStorage).toBe('direct');
        expect(captured.value).not.toHaveProperty('agentInstallConsent');
        expect(modalConfirmSpy).not.toHaveBeenCalled();
    });

    it('routes spawn to the target server without switching global active server', async () => {
        const {
            useCreateNewSession,
            captured,
            sessionSpawnNewRpcRequest,
        } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value?.executionTarget.serverId).toBe('server-a');
        expect(sessionSpawnNewRpcRequest.value).toEqual(expect.objectContaining({
            serverId: 'server-a',
            machineId: 'm1',
            method: RPC_METHODS.SESSION_SPAWN_NEW,
            payload: expect.objectContaining({
                executionTarget: { serverId: 'server-a', machineId: 'm1' },
            }),
        }));
    });

    it('does not call the active Home when upstream rejects an explicit device-global target', async () => {
        const {
            useCreateNewSession,
            captured,
            modalAlertSpy,
        } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: null,
                allowedTargetServerIds: [],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        // The launch dialog passes its optional buttons through; `undefined` keeps the default OK.
        // e5c68e969e6 gives this pre-flight refusal its own typed code and message.
        expect(modalAlertSpy).toHaveBeenCalledWith('common.error',
            'errors.errorWithCode(message=newSession.targetHomeUnavailable,code=session_target_home_unavailable)', undefined);
        expect(captured.value).toBeNull();
    });

    it.each([
        { copiedPaths: ['.env.local'], skippedPaths: [], refusedPaths: [{ path: '../outside.cfg', reason: 'path_traversal' as const }], notice: true },
        { copiedPaths: ['.env.local'], skippedPaths: [], refusedPaths: [], notice: true },
        { copiedPaths: [], skippedPaths: ['tracked.txt'], refusedPaths: [], notice: true },
        { copiedPaths: [], skippedPaths: [], refusedPaths: [], notice: false },
    ])('admits scoped repo-native first prompts and publishes only useful noninterrupting copy notices: $notice / $copiedPaths / $skippedPaths', async ({ copiedPaths, skippedPaths, refusedPaths, notice }) => {
        const {
            useCreateNewSession,
            captured,
            syncSendMessageSpy,
            mockSessionSpawnSuccess,
            modalAlertSpy,
        } = await setupUseCreateNewSessionHarness();

        const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        retirePresentationNotice();
        mockSessionSpawnSuccess('sess_target', { worktreeInclude: { copiedPaths, skippedPaths, refusedPaths } });

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                checkoutCreationDraft: {
                    kind: 'git_worktree',
                    displayName: 'feature/scope-fix',
                    baseRef: 'main',
                },
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('Ship the scoped follow-up fix'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value).toEqual(expect.objectContaining({
            executionTarget: { serverId: 'server-a', machineId: 'm1' },
            checkoutCreationDraft: {
                kind: 'git_worktree',
                displayName: 'feature/scope-fix',
                baseRef: 'main',
            },
            initialInput: { text: 'Ship the scoped follow-up fix' },
        }));
        expect(syncSendMessageSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();
        const copyNotices = readPresentationNotices().filter((entry) => entry.key === 'worktree-include:sess_target');
        expect(copyNotices).toHaveLength(notice ? 1 : 0);
        if (notice) {
            expect(copyNotices[0]?.severity).toBe(refusedPaths.length > 0 ? 'warning' : 'info');
            for (const path of [...copiedPaths, ...skippedPaths]) {
                expect(copyNotices[0]?.message).toContain(path);
            }
            if (refusedPaths.length > 0) expect(copyNotices[0]?.message).toContain('../outside.cfg');
        }
        retirePresentationNotice();
    });

    it.each([
        { kind: 'mixed', boundary: 'Git copy receipt' }, { kind: 'copied', boundary: 'Git copy receipt' },
        { kind: 'skipped', boundary: 'Git copy receipt' }, { kind: 'unchanged', boundary: 'Git copy receipt' },
        { kind: 'code', boundary: 'Session start facts' }, { kind: 'project', boundary: 'Session start facts' },
        { kind: 'untouched-code', boundary: 'Session start facts' },
        { kind: 'project-model', boundary: 'Session start facts' },
        { kind: 'team-model', boundary: 'Session start facts' },
        { kind: 'reopened-code', boundary: 'Session start facts' },
    ] as const)(
        'carries real $boundary through New Session: $kind',
        async ({ kind }) => {
        const { useCreateNewSession, sessionSpawnNewRpcSpy, modalAlertSpy, servePersistedSession,
            fetchSpy, renderWithActionExecutor, spawnActions, seedProfile, serveMachine, storage } = await setupUseCreateNewSessionHarness();
        const isSend = kind !== 'mixed' && kind !== 'copied' && kind !== 'skipped' && kind !== 'unchanged';
        const projectContext = kind === 'project' ? { projectRef: { serverId: 'server-a', projectKey: 'project-a' },
            sourceRef: { serverId: 'server-a', sourceId: 'source-a' } } : undefined;
        const project = createCompatibleTestProfile('project-preset', 'read-only');
        const recent = createCompatibleTestProfile('last-used-preset', 'plan');
        if (isSend) {
            await seedProfile(project);
            await seedProfile(recent);
            storage.getState().applyAuthoringMemory({ lastUsedProfile: recent.id });
            expect(storage.getState().authoringMemory.lastUsedProfile).toBe(recent.id);
        }
        const { execFileSync } = await import('node:child_process');
        const { mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const { t } = await import('@/text');
        // Real source owners from the candidate tree. Their private @ imports use
        // the canonical importer-aware workspace alias, not a second CLI mock.
        const { createCliActionDeps } = await import('../../../../../../cli/src/session/actions/createCliActionDeps');
        const { createActionSettingsProvider } = await import('../../../../../../cli/src/settings/actionsSettingsProvider');
        const { prepareSessionCreationTarget } = await import('../../../../../../cli/src/session/creation/prepareSessionCreationTarget');
        const { registerSessionCreationDirectoryPreflightRpc } = await import('../../../../../../cli/src/session/creation/registerSessionCreationTargetPreparationRpc');
        const { createScmBackendRegistry } = await import('../../../../../../cli/src/scm/registry');
        const { createRegisteredScmBackendAdapter } = await import('../../../../../../cli/src/scm/pluginBackends/registeredScmBackendAdapter');
        const { createGitScmBackendRuntimeRegistration } = await import('../../../../../../../packages/plugins/scm-git/src/backend');
        const { createScmHostingProviderRuntimeServicesForTest } = await import('../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support');
        const { accountSettingsParse, createActionExecutor, SessionSpawnNewResultV1Schema, SessionCurrentProjectionRecordV1Schema, projectSessionOwnerCompatibilityViewV1 } = await import('@happier-dev/protocol');
        const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { useNewSessionPermissionModeState } = await import('./screenModel/useNewSessionPermissionModeState');
        const { useNewSessionAgentAuthoringOptionsState } = await import('./screenModel/useNewSessionAgentAuthoringOptionsState');
        const { buildCommittedLaunchMetadata } = await import('../../../../../../cli/src/agent/runtime/createSessionMetadata');
        const { buildSessionMetadataEnvelopeCreateFields } = await import('../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields');
        const { registerSessionSpawnNewRpcHandlers } = await import('../../../../../../cli/src/rpc/handlers/sessionLifecycle');
        const axios = (await import('axios')).default;
        const machineRpc = await import('../../../../../../cli/src/session/transport/rpc/machineRpc');
        const root = await mkdtemp(join(tmpdir(), 'happier-copy-spawn-notice-'));
        const repo = join(root, 'repo');
        const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        const sessionId = `copy-spawn-notice-${kind}`;
        let persisted: ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture> | undefined;
        let boundKey: string | null = null;
        let prepared: Awaited<ReturnType<typeof prepareSessionCreationTarget>> | undefined;
        let physicalLaunchDirectory: string | undefined;
        let firstInput: string | undefined;
        let firstPermission: string | undefined;
        let firstModel: string | undefined;
        let restoreActionTransport: (() => void) | undefined;
        const originalNoticeKeys = new Set(readPresentationNotices().map(notice => notice.key));
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-plain' })).toString('base64url')}.signature`, encryption: null };
        const registration = createGitScmBackendRuntimeRegistration();
        if (!registration.runtime) throw new Error('Expected the Git backend runtime');
        const scmRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' },
            qualifiedId: 'happier.scm.backend.git/git',
            executableDefinition: registration.runtime,
            registration,
            hostingProviderRuntimeServices: createScmHostingProviderRuntimeServicesForTest(),
        })]);
        // Home HTTP/persistence and the physical runner are genuine boundaries.
        // Every checkout, preparation and final spawn-result mapper stays real.
        const preparationHandlers: import('../../../../../../cli/src/api/rpc/types').RpcHandlerMap = new Map();
        registerSessionCreationDirectoryPreflightRpc({
            rpcHandlerManager: { registerHandler: (method, handler) => { preparationHandlers.set(method, handler); } },
            prepare: async input => {
                prepared = await prepareSessionCreationTarget({ ...input, scmRegistry });
                return prepared;
            },
        });
        const readHome = async (url: string) => {
            const path = new URL(String(url)).pathname;
            if (kind === 'project' && path === '/v1/projects/sources/source-a') return { status: 200, data: {
                ok: true, source: { id: 'source-a', name: 'Project A', revision: 1,
                    owner: { kind: 'account', accountId: 'account-plain' }, audience: [], createdByAccountId: 'account-plain' },
                canManage: true, sessionDefaults: { revision: 1, defaults: { startAsPresetId: project.id } },
            } };
            if (path === '/v1/machines/m1') return { status: 200, data: { machine: createPlainMachineRowFixture({ id: 'm1', accountId: 'account-plain' }) } };
            if (path === `/v1/access-keys/${sessionId}/m1`) return { status: 200, data: { accessKey: boundKey ? { data: boundKey } : null } };
            if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: persisted } };
            if (path === '/v2/session-organization') return { status: 200, data: { snapshot: {
                schemaVersion: 1, version: 0, pins: [], folders: [], tags: [], folderAssignments: [], tagAssignments: [], orderEntries: [], labels: [],
            } } };
            const response = await fetchSpy(String(url));
            return { status: response.status, data: await response.json() };
        };
        const writeHome = async (url: string, raw: unknown) => {
            const path = new URL(String(url)).pathname;
            if (isSend && path === `/v2/sessions/${sessionId}/pending`) {
                const pending = raw as { localId: string; content?: { t: string; v?: { role: string; content?: { text?: string } } } };
                if (pending.content?.t !== 'plain' || pending.content.v?.role !== 'user') throw new Error('Expected plaintext user input');
                firstInput = pending.content.v.content?.text;
                return { status: 200, data: { didWrite: true, message: { localId: pending.localId } } };
            }
            if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: persisted ? [persisted] : [] } };
            if (path === `/v1/access-keys/${sessionId}/m1`) {
                if (!raw || typeof raw !== 'object' || typeof Reflect.get(raw, 'data') !== 'string') throw new Error('Missing real Machine binding');
                boundKey = Reflect.get(raw, 'data');
                return { status: 200, data: { success: true, accessKey: { data: boundKey } } };
            }
            const response = await fetchSpy(String(url), { method: 'POST', body: JSON.stringify(raw) });
            return { status: response.status, data: await response.json() };
        };
        const getSpy = vi.spyOn(axios, 'get').mockImplementation(readHome);
        const postSpy = vi.spyOn(axios, 'post').mockImplementation(writeHome);
        const requestSpy = vi.spyOn(axios, 'request').mockImplementation(async request => {
            if (!request.url) throw new Error('Missing Home request URL');
            if ((request.method ?? 'get').toLowerCase() === 'get') return readHome(request.url);
            if (request.method?.toLowerCase() === 'post') return writeHome(request.url, request.data);
            throw new Error(`Unexpected Home method ${request.method}`);
        });
        // Machine RPC is the Home/network boundary. A direct-target port does
        // not bypass authenticated ingress for every readiness child method.
        const invokeMachineBoundary = async (method: string, payload: unknown): Promise<unknown> => {
                    const handlePreparation = preparationHandlers.get(method);
                    if (handlePreparation) return handlePreparation(payload, {
                        signal: new AbortController().signal, callerAuthority: 'present_user',
                    });
                    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
                        protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                            codex: { id: 'codex', title: 'Codex', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
                        } },
                    };
                    if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1,
                        results: { 'cli.codex': { ok: false, checkedAt: 1,
                            error: { code: 'unknown-capability', message: 'Fixture has no physical Agent probe' } } } };
                    throw new Error(`Unexpected Machine boundary method ${method}`);
        };
        const exactMachineRpcSpy = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request =>
            await invokeMachineBoundary(request.method, request.request));
        const ordinaryMachineRpcSpy = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async request =>
            await invokeMachineBoundary(request.method, request.request));
        try {
            await mkdir(repo);
            git('init', '-b', 'main');
            git('config', 'user.name', 'Fixture');
            git('config', 'user.email', 'fixture@example.invalid');
            await writeFile(join(repo, '.gitignore'), '.env.*\n');
            await writeFile(join(repo, 'tracked.txt'), 'tracked\n');
            git('add', '.'); git('commit', '-m', 'initial');
            if (!isSend && kind !== 'unchanged') {
                await writeFile(join(repo, '.env.one'), 'private one\n');
                await writeFile(join(repo, '.env.two'), 'private two\n');
                await writeFile(join(repo, '.worktreeinclude'), kind === 'mixed'
                    ? '.env.one\n.env.two\ntracked.txt\n../outside.cfg\n'
                    : kind === 'skipped' ? 'tracked.txt\n' : '.env.one\n.env.two\n');
            }
            const deps = createCliActionDeps({ credentials, token: credentials.token, sessionId: '', mode: 'plain', ctx: null,
                serverId: 'server-a', serverIdentityId: isSend ? 'srv_start_facts' : 'server-a', serverHttpBaseUrl: 'https://server-a.test',
                isCredentialCurrent: async () => true,
                actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ memoryUpkeepInNewBots: false }) }),
                machineActionDirectTargetTransport: { machineId: 'm1', invoke: invokeMachineBoundary },
                sessionSpawnDirectTargetTransport: { machineId: 'm1',
                    readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
                    prepare: async request => {
                        prepared = await prepareSessionCreationTarget({ request, scmRegistry });
                        return prepared;
                    },
                    spawnedSession: { spawn: async request => {
                        if (request.type === 'resume-session') throw new Error('Expected fresh physical Session launch');
                        physicalLaunchDirectory = request.directory;
                        firstPermission = request.permissionMode;
                        firstModel = request.modelSelection?.ref.modelId;
                        expect(request.existingSessionId).toBeUndefined();
                        // The native launch boundary creates the fresh Session before reporting its outcome.
                        const fields = buildSessionMetadataEnvelopeCreateFields({
                            credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', agentState: null,
                            writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                            metadata: buildCommittedLaunchMetadata({ options: request, directory: request.directory }),
                        });
                        persisted = { ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }),
                            metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
                            ownerMetadata: fields.ownerMetadata };
                        servePersistedSession(persisted);
                        return { type: 'success', sessionId, sessionCreationOutcome: {
                            disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
                    }, resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }) },
                },
            });
            const executor = createActionExecutor(deps);
            const handlers: import('../../../../../../cli/src/api/rpc/types').RpcHandlerMap = new Map();
            registerSessionSpawnNewRpcHandlers({
                rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } },
                actionExecutor: executor,
            });
            const handleSpawn = handlers.get(RPC_METHODS.SESSION_SPAWN_NEW);
            if (!handleSpawn) throw new Error('Session spawn RPC handler did not register');
            const supportingMachine = createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-plain', machine: {
                activeAt: Date.now(),
                operationProtocolCapabilities: { sessionStartProvenance: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            if (isSend) {
                serveMachine(supportingMachine);
                await publishMachineInventoryForTest({ serverId: 'server-a', accountId: 'account-plain' }, [supportingMachine]);
                const accountContext = await import('@/sync/ops/actions/actionAccountContext');
                const capture = accountContext.captureLazyActionAccountContext;
                const home = vi.spyOn(accountContext, 'captureLazyActionAccountContext').mockImplementation(async (...args) => {
                    const account = await capture(...args);
                    if (account.requestHomeAction === undefined) return account;
                    return { ...account, serverIdentityId: 'srv_start_facts' };
                });
                const accountTransport = await import('@/sync/api/externalActionAccountTransport');
                const { ExternalActionRequesterInvocationV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
                const original = accountTransport.executeOriginalAccountMachineAction;
                const boundary = vi.spyOn(accountTransport, 'executeOriginalAccountMachineAction').mockImplementation(async request => {
                    if (request.actionId !== 'session.spawn_new') return original(request);
                    // The Account transport (Home and Machine network) is replaced. The
                    // receiver only gets the invocation that the actual UI producer sent.
                    const invocation = ExternalActionRequesterInvocationV1Schema.parse(
                        JSON.parse(JSON.stringify(request.invocation)),
                    );
                    return executor.execute(request.actionId, JSON.parse(JSON.stringify(request.input)), {
                        surface: invocation.surface, authority: invocation.authority, actionCaller: invocation.caller,
                        sessionCreationDefaults: invocation.sessionCreationDefaults,
                    });
                });
                restoreActionTransport = () => {
                    boundary.mockRestore();
                    home.mockRestore();
                };
            }
            sessionSpawnNewRpcSpy.mockImplementationOnce(async ({ payload }) => {
                const response = await handleSpawn(payload, {
                    signal: new AbortController().signal,
                    callerAuthority: 'present_user',
                });
                const parsed = SessionSpawnNewResultV1Schema.safeParse(response);
                if (!parsed.success) {
                    throw new Error(`Session spawn RPC returned ${JSON.stringify({
                        response, issues: parsed.error.issues.map(({ code, path }) => ({ code, path })),
                        prepared: prepared?.ok, physicalLaunchReached: physicalLaunchDirectory !== undefined,
                    })}`);
                }
                return parsed.data;
            });
        let handleCreateSession: ReturnType<typeof useCreateNewSession>['handleCreateSession'] | null = null;
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };
        const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const targetKey = 'agent:happier.agent.codex/codex';
        const projectModel = 'gpt-5.2-codex';
        const teamModel = 'gpt-5.1-codex';
        const expectedModel = kind === 'project-model' ? projectModel
            : kind === 'team-model' || kind === 'reopened-code' ? teamModel : undefined;
        const modelChoice = (modelId: string) => ({ modelByAgentTargetKey: {
            [targetKey]: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1, ref: {
                agentTargetKey: targetKey, providerConnectionId: null, modelId,
            } }),
        } });
        const defaults = (oldDefault = false) => buildManagedSessionDefaultsContext({ context: {
            ...(kind === 'project-model' ? { projectDefaults: modelChoice(oldDefault ? teamModel : projectModel) } : {}),
            ...(kind === 'team-model' || kind === 'reopened-code' ? {
                primaryTeamId: 'team-a', teamDefaults: { groups: {}, team: modelChoice(oldDefault ? projectModel : teamModel) },
            } : {}),
        } });
        const displayedDefaults = defaults();
        // Pin the picker value even if the defaults seen at admission differ from the display.
        const admittedDefaults = kind === 'project-model' ? defaults(true) : displayedDefaults;

        function Test({ beforeReopen = false, reopened }: Readonly<{
            beforeReopen?: boolean;
            reopened?: ReturnType<typeof buildNewSessionAuthoringDraftFromTempData>;
        }>) {
            const permission = useNewSessionPermissionModeState({
                agentType: 'codex', agentTarget: target, backendTarget: target, enabledAgentIds: ['codex'], sessionDefaultPermissionModeByTargetKey: {},
                hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: reopened ?? null,
                managedDefaults: displayedDefaults,
            });
            const model = useNewSessionAgentAuthoringOptionsState({
                agentType: 'codex', agentTarget: target, backendTargetKey: targetKey,
                hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: reopened ?? null,
                managedDefaults: beforeReopen ? defaults(true) : displayedDefaults,
            });
            if (beforeReopen) {
                expect(model.modelSelection?.ref.modelId).toBe(projectModel);
                expect(model.modelSelectionForPersistence).toBeUndefined();
            }
            const hook = useCreateNewSession({
                launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: repo,
                selectedMachine: isSend ? supportingMachine : createMachineFixture({ id: 'm1' }),
                checkoutCreationDraft: isSend ? undefined : {
                    kind: 'git_worktree',
                    displayName: `copy-witness-${kind}`,
                    baseRef: 'main',
                },
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: kind === 'project' ? project.id : null,
                selectedProfileInheritsProjectDefault: kind === 'project',
                profileMap: new Map([[project.id, project], [recent.id, recent]]),
                permissionModeExplicit: permission.permissionModeExplicit,
                ...(isSend && kind !== 'project' ? {
                    sessionStartComposerSources: { target: 'none', model: model.modelStartSource,
                        permission: permission.permissionStartSource, directory: 'none' },
                    managedDefaultsContext: admittedDefaults,
                    ...(expectedModel ? { authoringDraft: {
                        ...buildNewSessionAuthoringDraftFromTempData({ prompt: '', agentType: 'codex' }),
                        modelSelection: model.modelSelection,
                    } } : {}),
                } : {}),
                ...(projectContext ? {
                    startDefaultsLeaveOpen: { agent: true, model: true },
                    authoringDraft: buildNewSessionAuthoringDraftFromTempData({ prompt: '', agentType: 'codex', projectContext }),
                    managedDefaultsContext: buildManagedSessionDefaultsContext({
                        projectSourceDefaults: { sourceId: 'source-a', owner: { kind: 'account', accountId: 'account-plain' },
                            defaults: { startAsPresetId: project.id } },
                    }),
                } : {}),
                agentType: 'codex',
                permissionMode: isSend ? permission.permissionMode : 'acceptEdits',
                modelMode: model.modelMode,
                promptStore: createNewSessionPromptStore('Ship the scoped follow-up fix'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession;
            if (kind === 'code') chooseDefaultPermission = () => permission.handlePermissionModeChange('default');
            if (beforeReopen) savedAuthoring = buildNewSessionAuthoringDraftFromTempData({
                prompt: 'Ship the scoped follow-up fix', agentType: 'codex',
                modelSelection: model.modelSelectionForPersistence,
            });
            return React.createElement('View');
        }

        let chooseDefaultPermission: (() => void) | undefined;
        let savedAuthoring: ReturnType<typeof buildNewSessionAuthoringDraftFromTempData> | undefined;
        if (kind === 'reopened-code') {
            await renderWithActionExecutor(React.createElement(Test, { key: 'old', beforeReopen: true }));
            expect(savedAuthoring).toBeDefined();
        }
        await renderWithActionExecutor(React.createElement(Test, { key: 'current', reopened: savedAuthoring }));
        if (chooseDefaultPermission) await act(async () => { chooseDefaultPermission?.(); });

        await act(async () => {
            await handleCreateSession?.(isSend ? undefined : { initialMessage: 'skip' });
        });


            const spawnAction = spawnActions.at(-1);
            const result = isSend && spawnAction?.ok ? spawnAction.result : await sessionSpawnNewRpcSpy.mock.results.at(-1)?.value;
            expect(result, JSON.stringify({ spawnAction,
                result, prepared: prepared?.ok, physicalLaunchReached: physicalLaunchDirectory !== undefined,
            })).toMatchObject({ type: 'success', sessionId });
            expect(spawnActions.at(-1)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
            if (isSend) {
                expect(firstInput).toBe('Ship the scoped follow-up fix');
                expect(result).toMatchObject({ initialInput: { status: 'accepted' } });
                const { data } = await readHome(`https://server-a.test/v2/sessions/${sessionId}`);
                const row = SessionCurrentProjectionRecordV1Schema.parse(data.session);
                if (row.ownerMetadata?.t !== 'plain' || !row.metadata) throw new Error('Expected persisted plaintext owner metadata');
                const metadata = projectSessionOwnerCompatibilityViewV1({
                    sharedMetadata: JSON.parse(row.metadata), ownerMetadata: row.ownerMetadata.v,
                });
                expect(firstPermission).toBe(kind === 'project' ? 'read-only' : 'default');
                expect(metadata?.sessionCreationCorrespondenceV1?.recipe.requestedPermissionMode).toBe(firstPermission);
                if (expectedModel) {
                    expect(firstModel).toBe(expectedModel);
                    expect(metadata?.sessionCreationCorrespondenceV1?.recipe.modelSelection?.ref.modelId).toBe(expectedModel);
                }
                expect(metadata?.work).toMatchObject({
                    sessionStartProvenanceV1: kind === 'project' ? { profileId: project.id, permission: 'project' } : {
                        target: 'none',
                        directory: 'none',
                        permission: kind === 'code' ? 'composer' : 'none',
                        model: kind === 'project-model' ? 'project' : expectedModel ? 'team' : 'none',
                    },
                });
                return;
            }
            expect(prepared).toMatchObject({ ok: true, directory: physicalLaunchDirectory });
            expect(physicalLaunchDirectory).not.toBe(repo);
            expect(persisted?.ownerMetadata).toMatchObject({ t: 'plain', v: { workspace: { path: physicalLaunchDirectory } } });
            const notices = readPresentationNotices().filter(entry => entry.key === `worktree-include:${sessionId}`);
            expect(modalAlertSpy, 'copy receipts must publish a noninterrupting notice').not.toHaveBeenCalled();
            if (kind === 'unchanged') {
                expect(result).not.toHaveProperty('worktreeInclude');
                expect(notices).toEqual([]);
            } else {
                const copiedPaths = kind === 'skipped' ? [] : ['.env.one', '.env.two'];
                const skippedPaths = kind === 'copied' ? [] : ['tracked.txt'];
                expect(result).toMatchObject({ worktreeInclude: {
                    copiedPaths, skippedPaths,
                    refusedPaths: kind === 'mixed' ? [{ path: '../outside.cfg', reason: 'path_traversal' }] : [],
                } });
                for (const name of copiedPaths) {
                    expect(await readFile(join(physicalLaunchDirectory!, name), 'utf8')).toContain('private');
                }
                expect(notices, 'copy receipts must publish a noninterrupting notice').toHaveLength(1);
                expect(notices[0]?.severity).toBe(kind === 'mixed' ? 'warning' : 'info');
                for (const name of copiedPaths) expect(notices[0]?.message).toContain(name);
                for (const name of skippedPaths) expect(notices[0]?.message).toContain(name);
                if (kind === 'mixed') {
                    expect(notices[0]?.message).toContain(t('sessionGitBranches.worktreeInclude.refused', { count: 1 }));
                    expect(notices[0]?.message).toContain('../outside.cfg');
                    expect(notices[0]?.message).toContain(t('sessionGitBranches.worktreeInclude.reasons.path_traversal'));
                }
            }
        } finally {
            restoreActionTransport?.();
            ordinaryMachineRpcSpy.mockRestore(); exactMachineRpcSpy.mockRestore();
            requestSpy.mockRestore(); postSpy.mockRestore(); getSpy.mockRestore();
            for (const notice of readPresentationNotices()) if (!originalNoticeKeys.has(notice.key)) retirePresentationNotice(notice.key);
            await rm(root, { recursive: true, force: true });
        }
    });

    /**
     * New Session does not write Automations. A draft saved before creation
     * moved to the shared Automation editor can still hydrate with an enabled
     * inline Automation; the screen hands that work to the shared editor, so
     * this submit path never reaches the Automation writer.
     */
    it('never writes an Automation from New Session submit, even for a hydrated enabled draft', async () => {
        const {
            useCreateNewSession,
            automationCaptured,
            refreshAutomationsSpy,
        } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | ReturnType<typeof useCreateNewSession>['handleCreateSession'] = null;
        const routerReplace = vi.fn();
        const settings = { experiments: false } as unknown as Settings;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
                launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: routerReplace },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('Run the nightly maintenance checklist'),
                resumeSessionId: '',
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
                authoringDraft: buildAutomationAuthoringDraft({
                    prompt: 'Run the nightly maintenance checklist',
                    modelMode: 'default' as ModelMode,
                    permissionMode: 'acceptEdits' as unknown as PermissionMode,
                    automation: createScheduleAutomationDraft({ name: 'Nightly', description: 'desc' }),
                }),
            });

            handleCreateSession = hook.handleCreateSession;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await invokeHandleCreateSession(handleCreateSession);
        });

        expect(automationCaptured.value).toBeNull();
        expect(refreshAutomationsSpy).not.toHaveBeenCalled();
        expect(routerReplace).not.toHaveBeenCalledWith('/automations');
    });

    it.each(['local', 'cloud'] as const)('keeps %s provider configuration and the first message in the strict Action request', async source => {
        const isCloud = source === 'cloud';
        const providerEnvironment = { selection: { savedEnvironmentId: 'env/Ab+1=' } } as const;
        const controller = { machineId: 'm1', serverId: 'server-a' };
        const sessionPlacement = { kind: 'machine', target: controller, projectFiles: { kind: 'none' } } as const;
        const {
            useCreateNewSession,
            captured,
            syncSendMessageSpy,
            mockSessionSpawnSuccess,
            storage,
        } = await setupUseCreateNewSessionHarness();

        mockSessionSpawnSuccess('sess_new');
        const { writeNewSessionDraft, getSessionComposerDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        const draftId = 'permission-success-draft';
        const draftScope = storage.getState().profileScope;
        if (!draftScope) throw new Error('Expected the restored authoring Account');
        const otherScope = { serverId: 'server-a', accountId: 'other-account' };
        writeNewSessionDraft({ scope: draftScope, draftId, patch: { text: 'PROMPT' }, materializationIntent: 'userEdit' });
        writeNewSessionDraft({ scope: otherScope, draftId, patch: { text: 'Keep this draft' }, materializationIntent: 'userEdit' });


        let handleCreateSession: null | (() => Promise<void>) = null;
        const routerReplace = vi.fn();
        const disableDraftPersistence = vi.fn();
        const settings = {
            experiments: false,
            sessionReplayEnabled: true,
            sessionReplayStrategy: 'recent_messages',
            sessionReplayRecentMessagesCount: 100,
        } as unknown as Settings;
        (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                draftScope,
                draftId,
                router: { push: vi.fn(), replace: routerReplace },
                selectedMachineId: 'm1',
                selectedPath: isCloud ? '' : '/tmp',
                ...(isCloud ? {
                    directoryKind: 'managed' as const,
                    authoringDraft: {
                        ...buildAutomationAuthoringDraft({ prompt: 'PROMPT', modelMode: 'default' as ModelMode,
                            permissionMode: 'default' as PermissionMode, automation: createScheduleAutomationDraft({ name: 'Cloud' }) }),
                        automation: null, directoryKind: 'managed' as const,
                        executionTarget: { kind: 'machine' as const, target: controller },
                        sessionPlacement, providerEnvironment,
                    },
                } : {}),
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('PROMPT'),
                resumeSessionId: isCloud ? '' : 'sess_old',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
                disableDraftPersistence,
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(disableDraftPersistence).toHaveBeenCalledTimes(1);
        expect(getSessionComposerDraftSnapshot(draftScope, { kind: 'newSession', draftId })?.composer.text?.value ?? '').toBe('');
        expect(getSessionComposerDraftSnapshot(otherScope, { kind: 'newSession', draftId })?.composer.text?.value).toBe('Keep this draft');
        expect(captured.value).toEqual(expect.objectContaining({
            initialInput: { text: 'PROMPT' },
            configuration: expect.objectContaining({
                ...(isCloud ? { providerEnvironment } : {
                    providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'sess_old' },
                }),
            }),
        }));
        if (isCloud) expect(captured.value).toMatchObject({ directory: { kind: 'managed' }, sessionPlacement });
        expect(syncSendMessageSpy).not.toHaveBeenCalled();
    });

    it('passes the selected profile id through the strict Action request', async () => {
        const {
            useCreateNewSession,
            captured,
            syncSendMessageSpy,
            mockSessionSpawnSuccess,
            seedProfile,
            renderWithActionExecutor,
            spawnActions,
            modalAlertSpy,
        } = await setupUseCreateNewSessionHarness();

        mockSessionSpawnSuccess('sess_new');
        const profile = createCompatibleTestProfile();
        await seedProfile(profile);

        let handleCreateSession: null | (() => Promise<void>) = null;
        const routerReplace = vi.fn();
        const settings = {
            experiments: false,
            sessionReplayEnabled: false,
        } as unknown as Settings;
        (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: routerReplace },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: 'profile-test',
                profileMap: new Map([[profile.id, profile]]),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('PROMPT'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderWithActionExecutor(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(captured.value, JSON.stringify({ actions: spawnActions, alerts: modalAlertSpy.mock.calls })).toEqual(expect.objectContaining({
            profileId: 'profile-test',
            initialInput: { text: 'PROMPT' },
        }));
        expect(syncSendMessageSpy).not.toHaveBeenCalled();
    });

    it('sends a persisted Profile Saved Secret binding by profile id without browser materialization', async () => {
        const {
            useCreateNewSession,
            captured,
            sessionSpawnNewRpcSpy,
            seedProfile,
            renderWithActionExecutor,
            spawnActions,
        } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const profile = AIBackendProfileSchema.parse({
            ...createCompatibleTestProfile('profile-with-secret'),
            environmentVariables: [{ name: 'PROFILE_MODE', value: 'reviewed' }],
            envVarRequirements: [{ name: 'ANTHROPIC_API_KEY', required: true, kind: 'secret' }],
        });
        await seedProfile(profile, { ANTHROPIC_API_KEY: 'personal-profile-secret' });
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: true,
            isLoading: false,
            meta: { ANTHROPIC_API_KEY: { isSet: false, display: 'unset' } },
            refreshedAt: 1,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
                launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: profile.id,
                profileMap: new Map([[profile.id, profile]]),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('PROMPT'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secrets: [{
                    id: 'personal-profile-secret',
                    name: 'Profile token',
                    kind: 'token',
                    encryptedValue: { _isSecretValue: true, value: 'browser-must-not-send-this' },
                    createdAt: 1,
                    updatedAt: 1,
                }],
                secretBindingsByProfileId: {
                    [profile.id]: { ANTHROPIC_API_KEY: 'personal-profile-secret' },
                },
                selectedSecretIdByProfileIdByEnvVarName: {
                    [profile.id]: { ANTHROPIC_API_KEY: 'personal-profile-secret' },
                },
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });
            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderWithActionExecutor(React.createElement(Test));
        await act(async () => {
            await handleCreateSession?.();
        });

        expect(sessionSpawnNewRpcSpy, JSON.stringify(spawnActions)).toHaveBeenCalledOnce();
        expect(captured.value).toMatchObject({ profileId: profile.id });
        expect(captured.value).not.toHaveProperty('environmentVariables');
        expect(JSON.stringify(captured.value)).not.toContain('browser-must-not-send-this');
        expect(JSON.stringify(captured.value)).not.toContain('personal-profile-secret');
    });

    it('records the selected profile only after Session creation succeeds', async () => {
        const {
            useCreateNewSession,
            storage,
            mockSessionSpawnSuccess,
            sessionSpawnNewRpcSpy,
            seedProfile,
            renderWithActionExecutor,
            spawnActions,
        } = await setupUseCreateNewSessionHarness();
        const profile = createCompatibleTestProfile();
        await seedProfile(profile);

        let handleCreateSession: null | (() => Promise<void>) = null;
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
                launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: 'profile-test',
                profileMap: new Map([[profile.id, profile]]),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('PROMPT'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });
            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderWithActionExecutor(React.createElement(Test));
        await act(async () => {
            await handleCreateSession?.();
        });

        expect(sessionSpawnNewRpcSpy, JSON.stringify(spawnActions)).toHaveBeenCalledOnce();
        expect(storage.getState().authoringMemory.lastUsedProfile).not.toBe('profile-test');

        mockSessionSpawnSuccess('sess_profile_success');
        await act(async () => {
            await handleCreateSession?.();
        });

        await vi.waitFor(() => expect(storage.getState().authoringMemory.lastUsedProfile).toBe('profile-test'));
    });

    it('does not record an invalid profile selection as last used', async () => {
        const {
            useCreateNewSession,
            storage,
            sessionSpawnNewRpcSpy,
        } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const incompatibleProfile = AIBackendProfileSchema.parse({
            ...createCompatibleTestProfile(),
            compatibilityByTargetKey: {
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: false,
                [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'claude' })]: true,
            },
        });
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
                launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: 'profile-test',
                profileMap: new Map([['profile-test', incompatibleProfile]]),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('PROMPT'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: 'server-a',
                allowedTargetServerIds: ['server-a'],
            });
            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));
        await act(async () => {
            await handleCreateSession?.();
        });

        expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
        expect(storage.getState().authoringMemory.lastUsedProfile).not.toBe('profile-test');
    });

    it('blocks creation when the selected profile is incompatible with the current backend target', async () => {
        const {
            useCreateNewSession,
            modalAlertSpy,
            sessionSpawnNewRpcSpy,
            syncSendMessageSpy,
        } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | (() => Promise<void>) = null;
        const settings = {
            experiments: false,
            sessionReplayEnabled: false,
        } as unknown as Settings;
        (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: 'profile-test',
                profileMap: new Map([[
                    'profile-test',
                    AIBackendProfileSchema.parse({
                        id: 'profile-test',
                        name: 'Profile Test',
                        description: undefined,
                        environmentVariables: [],
                        envVarRequirements: [],
                        compatibility: {},
                        defaultPermissionModeByAgent: {},
                        defaultPermissionModeByTargetKey: {},
                        defaultPersistenceModeByAgent: {},
                        defaultPersistenceModeByTargetKey: {},
                        compatibilityByTargetKey: {
                            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'claude' })]: true,
                            [buildBackendTargetKey({ kind: 'builtInAgent', agentId: 'codex' })]: false,
                        },
                        isBuiltIn: false,
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                        version: '1.0.0',
                    }),
                ]]),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('PROMPT'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession as () => Promise<void>;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await handleCreateSession?.();
        });

        expect(modalAlertSpy).toHaveBeenCalledWith('common.error', 'newSession.aiBackendNotCompatibleWithSelectedProfile', undefined);
        expect(sessionSpawnNewRpcSpy).not.toHaveBeenCalled();
        expect(syncSendMessageSpy).not.toHaveBeenCalled();
    });

    it('can skip sending the initial message when requested', async () => {
        const {
            useCreateNewSession,
            captured,
            syncSendMessageSpy,
            mockSessionSpawnSuccess,
        } = await setupUseCreateNewSessionHarness();

        mockSessionSpawnSuccess('sess_new');

        let handleCreateSession: null | ReturnType<typeof useCreateNewSession>['handleCreateSession'] = null;
        const routerReplace = vi.fn();
        const settings = {
            experiments: false,
            sessionReplayEnabled: false,
        } as unknown as Settings;
        (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: routerReplace },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore('PROMPT'),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            await invokeHandleCreateSession(handleCreateSession, { initialMessage: 'skip' });
        });

        expect(captured.value?.initialInput).toBeUndefined();
        expect(syncSendMessageSpy).toHaveBeenCalledTimes(0);
        expect(routerReplace).toHaveBeenCalledWith('/session/sess_new?serverId=server-a', expect.anything());
    });

    it.each([
        { label: 'a cleared folder', legacyDir: undefined, change: { tmpDir: null }, expectedDir: null },
        { label: 'a cleared legacy folder', legacyDir: '/tmp/machine', change: { tmpDir: null }, expectedDir: null },
        { label: 'a legacy record that never had a folder', legacyDir: null, change: { sessionName: 'machine-work' }, expectedDir: '/tmp/account' },
        { label: 'a name-only override', legacyDir: undefined, change: { sessionName: 'machine-work' }, expectedDir: '/tmp/account' },
    ])('uses the effective tmux folder in the start request for $label', async ({ legacyDir, change, expectedDir }) => {
        const { useCreateNewSession, captured, storage } = await setupUseCreateNewSessionHarness();
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const settings = settingsParse({
            ...storage.getState().settings,
            sessionTerminalHost: 'tmux',
            sessionTmuxSessionName: 'account-work',
            sessionTmuxIsolated: true,
            sessionTmuxTmpDir: '/tmp/account',
            sessionTmuxByMachineId: legacyDir !== undefined
                ? { m1: { useTmux: true, sessionName: 'machine-work', isolated: true, tmpDir: legacyDir } }
                : {},
            sessionTmuxOptionsByMachineId: legacyDir === undefined && change.tmpDir === null
                ? { m1: { sessionName: 'machine-work', tmpDir: '/tmp/machine' } }
                : {},
        });
        const patch = buildMachineTerminalHostSettingMutation(settings, 'm1', { tmux: change });
        expect(patch).not.toBeNull();
        storage.getState().applySettings(settingsParse({ ...settings, ...patch }), (storage.getState().settingsVersion ?? 0) + 1);

        let handleCreateSession: ReturnType<typeof useCreateNewSession>['handleCreateSession'] | null = null;
        function Test() {
            ({ handleCreateSession } = useCreateNewSession({
                launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1', selectedPath: '/tmp',
                selectedMachine: createMachineFixture({ id: 'm1' }),
                setIsCreating: vi.fn(), setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null, profileMap: new Map(),
                agentType: 'codex', permissionMode: 'default', modelMode: 'default',
                promptStore: createNewSessionPromptStore(''), resumeSessionId: '', agentNewSessionOptions: null,
                machineEnvPresence: { isPreviewEnvSupported: false, isLoading: false, meta: {}, refreshedAt: null, refresh: () => {} },
                secretBindingsByProfileId: {}, selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {}, selectedMachineCapabilities: null,
                targetServerId: 'server-a', allowedTargetServerIds: ['server-a'],
            }));
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));
        await act(async () => { await invokeHandleCreateSession(handleCreateSession, { initialMessage: 'skip' }); });

        expect(captured.value?.terminal).toMatchObject({
            mode: 'tmux', tmux: { sessionName: 'machine-work', isolated: true, tmpDir: expectedDir },
        });
    });

    it.each([
        ['win32', { launchMode: 'windows_terminal', windowName: 'happier-current' }],
        ['linux', undefined],
    ] as const)('sends the current Windows settings to a %s computer only where they apply', async (platform, windows) => {
        const {
            useCreateNewSession,
            captured,
        } = await setupUseCreateNewSessionHarness();

        let handleCreateSession: null | ReturnType<typeof useCreateNewSession>['handleCreateSession'] = null;
        const settings = {
            experiments: false,
            sessionWindowsRemoteSessionLaunchMode: 'hidden',
            sessionWindowsTerminalWindowName: 'happier-qa',
        } as unknown as Settings;
        (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal(settings);
        const machineEnvPresence: UseMachineEnvPresenceResult = {
            isPreviewEnvSupported: false,
            isLoading: false,
            meta: {},
            refreshedAt: null,
            refresh: () => {},
        };
        const canonicalMachineMetadata = createMachineFixture({ id: 'm1' }).metadata;
        if (!canonicalMachineMetadata) {
            throw new Error('createMachineFixture must provide canonical Machine metadata');
        }
        const windowsMachine = createMachineFixture({
            id: 'm1',
            metadata: {
                ...canonicalMachineMetadata,
                platform,
                windowsRemoteSessionLaunchMode: 'console',
            },
        });

        function Test() {
            const hook = useCreateNewSession({
        launchIntentSignature: 'test-launch-intent',
                router: { push: vi.fn(), replace: vi.fn() },
                selectedMachineId: 'm1',
                selectedPath: '/tmp',
                selectedMachine: windowsMachine,
                setIsCreating: vi.fn(),
                setIsResumeSupportChecking: vi.fn(),
                selectedProfileId: null,
                profileMap: new Map(),
                agentType: 'codex',
                permissionMode: 'acceptEdits' as unknown as PermissionMode,
                modelMode: 'default' as ModelMode,
                promptStore: createNewSessionPromptStore(''),
                resumeSessionId: '',
                agentNewSessionOptions: null,
                windowsRemoteSessionLaunchModeOverride: 'windows_terminal',
                machineEnvPresence,
                secretBindingsByProfileId: {},
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueByProfileIdByEnvVarName: {},
                selectedMachineCapabilities: null,
                targetServerId: undefined,
                allowedTargetServerIds: ['server-a'],
            });

            handleCreateSession = hook.handleCreateSession;
            return React.createElement('View');
        }

        await renderScreen(React.createElement(Test));

        await act(async () => {
            (await import('@/sync/domains/state/storageStore')).storage.getState().applySettingsLocal({
                sessionWindowsTerminalWindowName: 'happier-current',
            });
            await invokeHandleCreateSession(handleCreateSession, { initialMessage: 'skip' });
        });

        expect(captured.value?.terminal?.windows).toEqual(windows);
    });
});
