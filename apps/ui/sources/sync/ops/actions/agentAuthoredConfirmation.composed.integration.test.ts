import { expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ProviderEnforcedPermissionHandler } from '../../../../../cli/src/agent/permissions/providerEnforced/handler';
import { createNativeAgentCurrentSessionUiServices, createNativeAgentSessionServices } from '../../../../../cli/src/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createMutableApiSessionClientFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-file-system', async () => (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);

const SESSION_ID = 'confirmation-session';
// Only the server's relay between the app and the daemon is replaced: it forwards the app's bytes
// and adds the signed-in person's stamp, which the server mints for this RPC.
let relay: (request: SocketRpcRequestPayload) => Promise<unknown>;
const relayed: SocketRpcRequestPayload[] = [];
const configureSocket: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['configureSocket']> = socket => {
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
        if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
        const request = { method: payload.method, params: payload.params } as SocketRpcRequestPayload;
        relayed.push(request);
        return { ok: true, result: await relay(request) };
    });
};
installDisconnectedServerSocketBoundary(configureSocket);
const homes = createHomeGovernanceHarness();
const request = createSessionReadBatchFetchBoundary(homes.request);
installHomeGovernanceBoundaries({ ...homes, request });
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { runActionAsAgentDocument } = await import('@/dev/testkit/harness/approvalInbox');
const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');

async function signInWithSession() {
    const originalState = storage.getState();
    const home = { serverUrl: 'https://confirmation.test', serverIdentityId: 'srv_confirmation_home', accountId: 'alice',
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) } };
    const serverId = await homes.addHome({ name: 'Confirmation Home', ...home });
    const connection = await restoreServerAccountForTest({ ...home, request, configureSocket });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const machineRow = createPlainMachineRowFixture({ id: 'machine-a', accountId: 'alice' });
    const machine = createMachineFixture({ id: machineRow.id, activeAt: machineRow.activeAt,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
    homes.answer(serverId, '/v1/machines', { body: [machineRow] });
    homes.answer(serverId, '/v1/machines/machine-a', { body: { machine: machineRow } });
    const metadata = { path: '/repo', host: 'tester.local', machineId: 'machine-a', flavor: 'cursor' };
    const session = createSessionFixture({ id: SESSION_ID, serverId, active: true, metadata });
    storage.setState({ sessions: { ...storage.getState().sessions, [SESSION_ID]: session } });
    const row = SessionCurrentProjectionRecordV1Schema.parse({ ...session, metadataLayoutVersion: 0, metadata: JSON.stringify(metadata),
        effectiveAccess: { v: 1, level: session.access!.level, sources: [{ kind: 'owner' }], capabilities: session.access!.capabilities },
        responsibleAccountId: null, responsibleAccount: null, share: null, archivedAt: null,
        agentState: null, dataEncryptionKey: null, pendingCount: 0, pendingVersion: 0 });
    homes.answer(serverId, `/v2/sessions/${SESSION_ID}`, { body: { session: row } });
    homes.answer(serverId, `/v2/sessions/${SESSION_ID}?accessProjectionVersion=1`, { body: { session: row } });
    return { serverId, async dispose() {
        await connection.dispose();
        serverScopedRpcSocketPool.resetForTests();
        resetScopedMachineTransportCacheForTests();
        await homes.reset();
        storage.setState(originalState, true);
        vi.restoreAllMocks();
    } };
}

/** The daemon's own Session: its RPC handlers, permission handler and the confirm() an agent plugin calls. */
function startDaemonSession() {
    const session = createMutableApiSessionClientFixture({ sessionId: SESSION_ID });
    const permissionHandler = new ProviderEnforcedPermissionHandler(session, {
        logPrefix: '[confirmation test]', getWorkspaceWrites: () => 'allow', getMcpToolContext: () => null,
    });
    permissionHandler.setPermissionMode('default');
    const lifetime = new AbortController();
    const params = { permissionHandler, pluginId: 'happier.agent.cursor', contributionId: 'cursor', runtimeId: 'cursor/runtime',
        sessionId: SESSION_ID, occurrenceId: 'occurrence-1', immutableGenerationId: 'generation-1',
        sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'generation-1', installSource: 'npm' as const },
        isCurrent: () => true, signal: lifetime.signal };
    const { interactions } = createNativeAgentSessionServices({ ...params, currentSessionUi: createNativeAgentCurrentSessionUiServices(params) });
    // The server's relay (`forwardRpcCall`) stamps the signed-in app's authority on every call, also on one a document started.
    relay = async ({ method, params: sent }) => await session.rpcHandlerManager.handleRequest({ method, params: sent,
        callerAuthority: 'present_user',
        authorization: { kind: 'session.permission.respond', sessionId: SESSION_ID,
            actor: { kind: 'accountUser', accountId: 'alice', relationship: 'owner' } } } as never, undefined, 'authenticated_home_socket');
    return { session, interactions, async stop() {
        lifetime.abort();
        await permissionHandler.abortPendingRequestsAndFlush('test cleanup');
        await session.close();
    } };
}

it.each(['html', 'board_button'] as const)('keeps an agent plan waiting when %s confirms it, and settles it for the person', async (document) => {
    const { serverId, dispose } = await signInWithSession();
    const daemon = startDaemonSession();
    try {
        const plan = daemon.interactions.confirm({ kind: 'confirmation', title: 'Plan', message: 'Build the fixture' });
        const outcome = () => Promise.race([plan.then(result => result.status), new Promise(resolve => setTimeout(resolve, 100, 'waiting'))]);
        const open = () => Object.entries(daemon.session.__getAgentState().requests ?? {});
        await vi.waitFor(() => expect(open()).toHaveLength(1));
        const [requestId, prompt] = open()[0]!;
        const { questions } = prompt.arguments as { questions: readonly { id?: string; question: string }[] };
        const question = questions[0]!.id ?? questions[0]!.question;
        relayed.length = 0;

        const answer = (actionInput: Record<string, unknown>) => runActionAsAgentDocument({ document, serverId, accountId: 'alice',
            sessionId: SESSION_ID, actionId: 'session.user_action.answer', actionInput: { sessionId: SESSION_ID, requestId, ...actionInput } });
        const refusals = [await answer({ answers: [{ question, values: ['confirm'] }] }), await answer({ decision: 'reject' })];
        expect({ plan: await outcome(), refusals }).toEqual({ plan: 'waiting',
            refusals: [expect.stringContaining('present_user_required'), expect.stringContaining('present_user_required')] });
        expect(open().map(([id]) => id)).toEqual([requestId]);
        expect(relayed).toEqual([]);

        // The person confirms the same plan from the transcript.
        await createAppSessionTranscriptActions(SESSION_ID, serverId).answerUserAction({ id: requestId, answers: { [question]: ['confirm'] } });
        expect(relayed.map(({ method }) => method)).toEqual([`${SESSION_ID}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`]);
        expect(await outcome()).toBe('approved');
        expect(open()).toEqual([]);
    } finally {
        await daemon.stop();
        await dispose();
    }
});
