import * as React from 'react';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { V2SessionByIdNotFoundSchema } from '@happier-dev/protocol/sessions/control/contract';
import { afterAll, vi } from 'vitest';
import { AccountProfileSchema} from '@happier-dev/protocol/account/profile';
import { AccountSettingsV2GetResponseSchema} from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema} from '@happier-dev/protocol/account/authoringMemory';
import { MACHINE_PLAIN_DATA_KEY_MARKER} from '@happier-dev/protocol/machines/machineStoredContent';
import { ScmWorkingSnapshotSchema } from '@happier-dev/protocol/scm/workingSnapshot';
import { createScmCapabilities } from '@happier-dev/protocol/scm/capabilities';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createAuthoringMemoryHttpBoundary } from '@/dev/testkit/mocks/authoringMemoryHttp';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import { isFilesystemActionId, type FilesystemActionId } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_ID_FAMILIES_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

export type FileViewRpcRequest = Readonly<{ targetId: string; method: string; payload: unknown }>;
type FileViewTransport = Readonly<{
    rpc: (request: FileViewRpcRequest) => unknown | Promise<unknown>;
    http: RuntimeFetch;
    emissions: { event: string; payload: unknown }[];
    sockets: import('socket.io-client').Socket[];
}>;
// Fake network routing, not application state: two real Homes must not share a responder.
const transportsByOrigin = new Map<string, FileViewTransport>();
let disposeActionLoader: (() => void) | undefined;
afterAll(() => disposeActionLoader?.());

installDisconnectedServerSocketBoundary((socket, serverUrl) => {
    const origin = serverUrl ? new URL(serverUrl).origin : null;
    if (origin) transportsByOrigin.get(origin)?.sockets.push(socket);
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    vi.spyOn(socket, 'emit').mockImplementation((event, payload) => {
        if (origin) transportsByOrigin.get(origin)?.emissions.push({ event, payload });
        return socket;
    });
    vi.spyOn(socket, 'disconnect').mockImplementation(() => {
        if (origin) transportsByOrigin.get(origin)?.emissions.push({ event: 'disconnect', payload: null });
        socket.connected = false;
        for (const listener of socket.listeners('disconnect')) listener('io client disconnect');
        return socket;
    });
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
        if (event === SESSION_CONSUMPTION_REPLACE_EVENT) return { ok: true, ...SessionConsumptionReplaceV1Schema.parse(payload) };
        if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
        const request = payload as { method: string; params: unknown };
        const separator = request.method.indexOf(':');
        const transport = origin ? transportsByOrigin.get(origin) : undefined;
        if (!transport) throw new Error(`No file-view RPC boundary for ${origin ?? 'an unaddressed socket'}`);
        return { ok: true, result: await transport.rpc({ targetId: request.method.slice(0, separator), method: request.method.slice(separator + 1), payload: request.params }) };
    });
});

/** Only native/Expo presentation and the embedded editor cross this renderer boundary. */
export function installSessionFilesViewBoundaries(options: Readonly<{
    platformOS?: 'ios' | 'android' | 'web';
    reactNativeOverrides?: import('@/dev/testkit/mocks/reactNative').TestReactNativeOverrides;
    confirmResult?: boolean;
    renderItemLimit?: number;
    emitViewability?: boolean;
    memoizeItems?: boolean;
    onRenderItem?: () => void;
    onRecycler?: (state: import('@/dev/testkit/mocks/legendList').CapturingLegendListMockState) => void;
    onRecyclerCommit?: (props: Readonly<Record<string, unknown>>) => void;
}> = {}) {
    vi.doMock('react-native', async () => {
        const { createReactNativeNativeMock, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return options.platformOS === 'web' ? createReactNativeWebMock(options.reactNativeOverrides)
            : createReactNativeNativeMock({ platformOS: options.platformOS ?? 'ios' }, options.reactNativeOverrides);
    });
    vi.doMock('react-native-unistyles', async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock();
    });
    // The host renderer has no native measured viewport. Replace only the external
    // recycler; the canonical backend, row projection, and browser stay real.
    vi.doMock('@legendapp/list/react-native', async importOriginal => {
        const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
        const recycler = createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(),
            renderItemLimit: options.renderItemLimit, emitViewability: options.emitViewability ?? true,
            memoizeItems: options.memoizeItems, onRenderItem: options.onRenderItem, onCommit: options.onRecyclerCommit });
        options.onRecycler?.(recycler.state);
        return recycler.module;
    });
    vi.doMock('@/modal', async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ confirmResult: options.confirmResult }).module;
    });
    vi.doMock('@/components/ui/popover', async importOriginal => {
        const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
        return createInlinePopoverModuleMock(importOriginal);
    });
    vi.doMock('expo-router', async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock().module;
    });
    vi.doMock('@/components/ui/code/editor/CodeEditor', () => ({ CodeEditor: () => null }));
}

/** Await at collection after installing boundaries, before test lifecycle deadlines start. */
export async function prepareSessionFilesViewTestkit() {
    await loadSyncSingletonForTests();
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    disposeActionLoader = await installRealActionExecutorModuleLoader();
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
}

export async function createSessionFilesViewFixture(input: Readonly<{
    serverUrl?: string;
    accountId?: string;
    rootPath?: string;
    sessionId?: string;
    machineId?: string;
    machine?: import('@/sync/domains/state/storageTypes').Machine | null;
    credentials?: Parameters<typeof restoreServerAccountForTest>[0]['credentials'];
    serverIdentityId?: string;
    featureOverrides?: Parameters<typeof import('@/dev/testkit/fixtures/featureFixtures').createRootLayoutFeaturesResponse>[0];
    settings?: Partial<import('@/sync/domains/settings/settings').Settings>;
    rpc?: (request: FileViewRpcRequest) => unknown | Promise<unknown>;
    request?: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['request']>;
    machineCarrierOrigin?: string;
    sendMessage?: (payload: unknown) => Promise<import('@happier-dev/protocol/sessions/messages/sessionInputAdmission').SessionMessageSendResultV1>;
}> = {}) {
    const { createSessionFixture, renderScreen, flushHookEffects } = await import('@/dev/testkit');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { transferMachine, transferFeatures, installTransferProjection } = await import('../sessionFileTransferTestkit');
    const { storage } = await import('@/sync/domains/state/storage');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { resolveServerProfileScopeId } = await import('@/sync/domains/server/serverProfiles');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const machineId = input.machine?.id ?? input.machineId ?? 'm1';
    const accountId = input.accountId ?? 'alice';
    const serverUrl = input.serverUrl ?? 'https://session-file-views.test';
    // Fixture Homes use short .test URLs; distinct Homes retain distinct admitted identities.
    const serverIdentityId = input.serverIdentityId ?? `srv_${Buffer.from(serverUrl).toString('base64url')}`;
    const requests: FileViewRpcRequest[] = [];
    type ActionIssuer = Awaited<ReturnType<typeof import('@/dev/testkit/harness/externalActionAccountHttpBoundary').createExternalActionAccountHttpBoundary>>;
    const capturedFileActionId = ACTION_ID_FAMILIES_V1.scm_git.find(
        actionId => getActionSpec(actionId).bindings?.rpcMethod === RPC_METHODS.SCM_DIFF_FILE,
    );
    const blameFileActionId = ACTION_ID_FAMILIES_V1.scm_git.find(
        actionId => getActionSpec(actionId).bindings?.rpcMethod === RPC_METHODS.SCM_BLAME_FILE,
    );
    type FileViewActionId = FilesystemActionId | NonNullable<typeof capturedFileActionId | typeof blameFileActionId>
        | typeof ACTION_ID_FAMILIES_V1.scm_diff_summary[number] | typeof SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const actionIssuers = new Map<FileViewActionId, ActionIssuer>();
    const emissions: FileViewTransport['emissions'] = [];
    const dispatch = (request: FileViewRpcRequest) => {
        requests.push(request);
        // A Machine whose scenario does not script observation is an older daemon: it lacks the watch method, so the ordinary read path stays.
        const unscripted = request.method === RPC_METHODS.SCM_WORKSPACE_WATCH
            ? { success: false, error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }
            : { success: false, error: 'RPC method not available', errorCode: 'METHOD_NOT_AVAILABLE' };
        return input.rpc?.(request) ?? unscripted;
    };
    const features = createRootLayoutFeaturesResponse({ ...input.featureOverrides,
        features: { machines: transferFeatures().features.machines, ...input.featureOverrides?.features },
        capabilities: { ...input.featureOverrides?.capabilities, serverIdentity: { serverIdentityId: serverIdentityId ?? null } } });
    const authoringMemory = createAuthoringMemoryHttpBoundary();
    // The Account-carrier Action transport admits only a Home Machine row that proves its custodian and ready access.
    const { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const issuerFor = async (actionId: FileViewActionId) => {
        if (!serverIdentityId) return null;
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        let issuer = actionIssuers.get(actionId);
        if (!issuer) {
            issuer = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId,
                machineId: machineId, actionId, tokenEpoch: 0,
                execute: (actionInput, context) => {
                    if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && input.sendMessage) return input.sendMessage(actionInput);
                    const { machineId: targetId = context.target.machineId, ...payload } = actionInput as Record<string, unknown> & { machineId?: string };
                    return dispatch({ targetId, method: getActionSpec(actionId).bindings?.rpcMethod ?? actionId, payload });
                } });
            actionIssuers.set(actionId, issuer);
        }
        return issuer;
    };
    // With an advertised Home identity (required by the Account-carrier Action transport), the Machine's installation key is shared by every Action issuer, so its rows publish the one the carrier seals to.
    const installationMlDsa65PublicKey = (await issuerFor('daemon.filesystem.listDirectory'))?.machine.installationMlDsa65PublicKey;
    const machine = input.machine === null ? null
        : { ...(input.machine ?? transferMachine({ id: input.machineId ?? 'm1', storageMode: 'plain', presenceProtocolVersion: 1 })), active: true, activeAt: Date.now(),
            // Seed the same content/installation identity the HTTP boundary serves during bootstrap.
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, ...(installationMlDsa65PublicKey ? { installationMlDsa65PublicKey } : {}) };
    // Own-Machine Action admission reads the Machine's ready custody from the full row.
    const ownedMachine = machine && serverIdentityId && !machine.access
        ? { ...machine, access: createPlainMachineRowFixture({ id: machine.id, accountId }).access, installationId: machine.installationId ?? 'test-installation', installationMlDsa65PublicKey }
        : machine;
    const machineRow = machine ? { ...(serverIdentityId ? createPlainMachineRowFixture({ id: machine.id, accountId }) : {}), ...machine, ...(installationMlDsa65PublicKey ? { installationMlDsa65PublicKey } : {}),
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        metadata: encodePlainMachineStoredContent(machine.metadata),
        daemonState: machine.daemonState ? encodePlainMachineStoredContent(machine.daemonState) : null } : null;
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const homeRequest: RuntimeFetch = async (url, init) => {
        const requestUrl = new URL(String(url));
        const path = requestUrl.pathname;
        const handled = await input.request?.(url, init);
        if (handled && handled.status !== 404) return handled;
        const fileViewAction = /^\/v1\/actions\/([^/]+)(?:\/execution-authorization)?$/.exec(path)?.[1];
        if (fileViewAction && (isFilesystemActionId(fileViewAction) || fileViewAction === capturedFileActionId || fileViewAction === blameFileActionId
            || (ACTION_ID_FAMILIES_V1.scm_diff_summary as readonly string[]).includes(fileViewAction)
            || (fileViewAction === SESSION_MESSAGE_SEND_ACTION_ID_V1 && input.sendMessage)) && machine) {
            // The admitted Account carrier: the Home issues the authorization and the Machine executes the Action.
            const issuer = await issuerFor(fileViewAction as FileViewActionId);
            const issued = await issuer?.handle(requestUrl, init);
            if (issued) return issued;
        }
        const memoryResponse = await authoringMemory.handle(url, init);
        if (memoryResponse) return memoryResponse;
        if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
        const artifactResponse = artifacts.handle(path + requestUrl.search, init);
        if (artifactResponse) return artifactResponse;
        if (path === '/health') return Response.json({ status: 'ok' });
        if (path === '/v1/features') return Response.json(features);
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
        // These fixture Machines are user-run, so wake preparation observes no
        // managed enrollment through the real Home HTTP contract.
        if (path === managedMachineActionEndpointPathV1('machines.managed.list') && init?.method === 'POST') {
            return Response.json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [] }));
        }
        if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
        if (path === '/v2/account/settings') return Response.json(AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: input.settings ?? {} }, version: 0 }));
        if (path === AUTHORING_MEMORY_ROUTE_V1) return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
        if (path.endsWith('/messages')) return Response.json({ messages: [], hasMore: false });
        if (machine && path === `/v1/machines/${machine.id}`) return Response.json({ machine: machineRow });
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
            // The published row is the wire shape; `availability` is derived on the client from presence.
            const { availability: _clientDerived, ...publishedRow } = machineRow ?? {};
            return createMachineReadBatchResponseFixture(init.body, id => machine && machineRow && id === machine.id ? publishedRow : null);
        }
        if (path === '/v1/machines') return Response.json(machineRow ? [machineRow] : []);
        const bootstrap = createEmptyAccountBootstrapHttpResponse(path + requestUrl.search, init);
        if (bootstrap) return bootstrap;
        if ((init?.method ?? 'GET') === 'GET' && /^\/v2\/sessions\/[^/]+$/.test(path)) {
            return Response.json(V2SessionByIdNotFoundSchema.parse({ error: 'Session not found' }), { status: 404 });
        }
        return Response.json({}, { status: 404 });
    };
    const origin = new URL(serverUrl).origin;
    const transport: FileViewTransport = { rpc: dispatch, http: homeRequest, emissions, sockets: [] };
    transportsByOrigin.set(origin, transport);
    // An Account Action is signed only by a present-user Account token with its epoch.
    const accountToken = serverIdentityId && !input.credentials
        ? { token: (await import('@/dev/testkit/harness/homeGovernanceHarness')).createAccountTokenForTests(accountId, { currentAccount: true }) } : undefined;
    const connection = await restoreServerAccountForTest({ serverUrl, accountId, request: homeRequest,
        credentials: input.credentials ?? accountToken,
        serverIdentityId });
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(async (url, init) => {
        const requestUrl = new URL(String(url));
        if (requestUrl.origin === input.machineCarrierOrigin) {
            if (!input.request) throw new Error('No machine carrier HTTP responder');
            const response = await input.request(url, init);
            if (!response) throw new Error(`Unhandled machine carrier request: ${requestUrl.pathname}`);
            return response;
        }
        const addressed = transportsByOrigin.get(requestUrl.origin);
        if (!addressed) throw new Error(`Unexpected file view Home: ${requestUrl.origin}`);
        if (requestUrl.pathname === '/v1/auth/ping') return Response.json({});
        return addressed.http(url, init);
    });
    const scope = { serverId: resolveServerProfileScopeId(connection.home), machineId: input.machineId ?? 'm1', rootPath: input.rootPath ?? '/workspace' };
    const session = createSessionFixture({ id: input.sessionId ?? 's1', serverId: scope.serverId, active: true, metadata: { path: scope.rootPath, machineId: scope.machineId, host: 'tester.local' } });
    const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
    if (ownedMachine) publishMachineActivityForTest([ownedMachine]);
    installTransferProjection({ serverId: scope.serverId, accountId, session, machine: ownedMachine, features });
    await vi.waitFor(() => {
        const accountScope = getActiveServerAccountScope();
        if (accountScope?.serverId !== scope.serverId || accountScope.accountId !== accountId) {
            throw new Error('File-view fixture is waiting for its admitted Account/Home');
        }
    });
    storage.getState().applySettingsLocal({ experiments: true, ...input.settings, featureToggles: {
        'scm.writeOperations': true, 'files.reviewComments': false, 'files.diffSyntaxHighlighting': false,
        'files.editor': false, ...input.settings?.featureToggles,
    } });
    storage.getState().applySessions([session]);
    return {
        ...connection, scope, session, requests, emissions, storage, artifacts,
        /** Finishes this active Home's change catch-up for the test's own writes, so a later read has another cause. */
        async settleAccountChanges() {
            const { sync } = await import('@/sync/sync');
            // Boot records the feed's starting cursor in the background; a catch-up before that has nothing to read from.
            await vi.waitFor(() => sync.resumeSync('changes-catch-up'), { timeout: 10_000 });
            // That call can join a catch-up that began before the writes; this one reads them.
            await sync.resumeSync('changes-catch-up');
        },
        /** Something this Home tells its open App over the socket. */
        receiveUpdate(body: Readonly<{ t: string }> & Readonly<Record<string, unknown>>) {
            const socket = transport.sockets.filter(candidate => candidate.listenersAny().length > 0).at(-1);
            if (!socket) throw new Error('The file-view Home has no open socket');
            for (const listener of socket.listenersAny()) listener('update', { id: `update-${body.t}`, seq: 20, createdAt: 20, body });
        },
        async dispose() {
            const { scmStatusSync } = await import('@/scm/scmStatusSync');
            scmStatusSync.clearForSession(session.id, scope.serverId);
            await connection.dispose();
            if (transportsByOrigin.get(origin) === transport) transportsByOrigin.delete(origin);
        },
        setSnapshot(snapshot: ScmWorkingSnapshot | null, error: { message: string; at: number; errorCode?: string } | null = null) {
            if (snapshot === null) {
                storage.getState().updateSessionProjectScmSnapshot(session.id, null, scope.serverId);
                storage.getState().updateSessionProjectScmStatus(session.id, null, scope.serverId);
            } else {
                storage.getState().publishSessionProjectScmSnapshots([{ sessionId: session.id, serverId: scope.serverId, snapshot, status: null }]);
            }
            storage.getState().updateSessionProjectScmSnapshotError(session.id, error, scope.serverId);
        },
        wrap(element: React.ReactElement) {
            return React.createElement(InjectedAuthProvider, { credentials: connection.credentials, children: React.createElement(AppPaneProvider, null, element) });
        },
        async render(element: React.ReactElement, options?: Parameters<typeof renderScreen>[1]) {
            const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: connection.credentials, children: React.createElement(AppPaneProvider, null, element) }), options);
            await flushHookEffects({ cycles: 20 });
            return screen;
        },
    };
}

export function fileViewSnapshot(input: Readonly<{
    rootPath?: string;
    isRepo?: boolean;
    entries?: ScmWorkingSnapshot['entries'];
    fetchedAt?: number;
    capabilities?: Partial<ScmWorkingSnapshot['capabilities']>;
}> = {}): ScmWorkingSnapshot {
    const rootPath = input.rootPath ?? '/workspace';
    return ScmWorkingSnapshotSchema.parse({
        projectKey: `m1:${rootPath}`, fetchedAt: input.fetchedAt ?? 1,
        repo: input.isRepo === false ? { isRepo: false, rootPath: null, backendId: null, mode: null } : { isRepo: true, rootPath, backendId: 'git', mode: '.git', worktrees: [] },
        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
        hasConflicts: false, entries: input.entries ?? [],
        totals: { includedFiles: 0, pendingFiles: input.entries?.length ?? 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
        // The canonical builder fills every declared capability; this fixture turns on only what it reads.
        capabilities: createScmCapabilities({ readStatus: true, readLog: true, writeDiscard: true, ...input.capabilities }),
    });
}
