import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { SessionFollowObserveInactiveResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { afterEach, expect, it, vi } from 'vitest';

import { ApiMachineClient } from '@/api/apiMachine';
import type { Machine } from '@/api/types';
import { configuration, reloadConfiguration } from '@/configuration';
import { startDaemonControlServer } from '@/daemon/controlServer';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from '@/daemon/machine/bootstrapMachineSyncRuntime';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { writeSessionMarker } from '@/daemon/sessionRegistry';
import type { StoredCredentials } from '@/persistence';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import type { TrackedSession } from '../types';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';

const launches = vi.hoisted(() => vi.fn(() => { throw new Error('Unexpected OS process launch'); }));
// The listener and OS subprocess launch are external boundaries.
vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    const blockedLaunches = { spawn: launches, fork: launches, exec: launches, execFile: launches,
        spawnSync: launches, execSync: launches, execFileSync: launches };
    return { ...actual, ...blockedLaunches, default: { ...actual, ...blockedLaunches } };
});
vi.mock('@/daemon/controlServer', () => ({
    startDaemonControlServer: vi.fn(async () => ({ port: 44322, stop: async () => {} })),
}));

const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
afterEach(() => { envScope.restore(); reloadConfiguration(); vi.restoreAllMocks(); });

const machineId = 'machine-of-a-colleague';
const accountId = 'colleague';
const guestAccountId = 'guest';
const guestSession = 'session-of-the-guest';
const ownSession = 'session-of-the-colleague';
const sourceSessionId = 'where-it-was-asked';

/**
 * A colleague's computer, which starts a Session for an encrypted guest. The Home's HTTP, the machine socket and the
 * Agent's process are replaced; what the daemon does at a Session's report and after a connect is real, wired as the daemon wires it.
 */
async function colleaguesComputer() {
    const home = await mkdtemp(join(tmpdir(), 'happier-guest-question-'));
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    const { installationId } = await readOrCreateInstallationIdentity();
    const metadata = (pid: number) => ({ ...createTestMetadata({ flavor: 'codex', happyHomeDir: home }), machineId, path: home, host: 'host', hostPid: pid });
    const scopedSessionRequester = { homeServerIdentityId: 'home', sessionKeyDigest: 'c'.repeat(64),
        attribution: { serverId: 'home', accountId: guestAccountId, machineId, installationId },
        start: { v: 1, token: 'signed-start', binding: { serverIdentityId: 'home', accountId: guestAccountId, machineId, installationId,
            actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', custodianAccountId: accountId,
            requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, restrictedSessionSpawnCodec: true,
            target: { kind: 'machine', machineId } } } } satisfies TrackedSession['scopedSessionRequester'];
    // Built here, so an answer the Home could never give stops the test instead of reading as "nothing waits".
    const [nothingWaits, somethingWaits] = [false, true].map(waits => SessionFollowObserveInactiveResponseV1Schema.parse({ ok: true, v: 1, sessionId: guestSession,
        target: { homeId: 'home', accountId: guestAccountId, sessionId: guestSession, machineId, installationId },
        currentSourceSessionIds: waits ? [sourceSessionId] : [],
        observations: waits ? [{ sourceSessionId, destinationSessionId: guestSession, relation: 'follower', policy: { preset: 'important' },
            delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1, observed: { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, transcriptSeq: 1 } }] : [] }));
    let asked = false;
    /** Each read of what waits for a Session, with the start it was made under. */
    const reads: Array<Readonly<{ sessionId: string; start: unknown }>> = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        const { pathname } = new URL(String(url));
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (pathname === '/v2/sessions') return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
        if (pathname === `/v2/sessions/${guestSession}`) return { status: 200, data: V2SessionByIdResponseSchema.parse({
            session: createSessionRecordFixture({ id: guestSession, seq: 1, createdAt: 1000, updatedAt: 1100, active: false, activeAt: 1000, archivedAt: null,
                encryptionMode: 'e2ee', metadata: 'sealed', metadataVersion: 0, agentState: null, agentStateVersion: 0, dataEncryptionKey: null, pendingCount: 0, pendingVersion: 1 }),
            accessKey: { machineEnvelope: null }, restrictedRuntimeAdmission: { v: 1 } }) };
        throw new Error(`Unexpected Home read: ${pathname}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, _body, options) => {
        const { pathname } = new URL(String(url));
        // The Home lists only the computer owner's own waiting Sessions here.
        if (pathname === '/v2/follows/pending-receivers') return { status: 200, data: { ok: true, v: 1, sessionIds: [] } };
        const [, sessionId] = /^\/v2\/sessions\/([^/]+)\/follows\/inactive-observations$/u.exec(pathname) ?? [];
        if (!sessionId) throw new Error(`Unexpected Home write: ${pathname}`);
        reads.push({ sessionId, start: (options?.headers as Record<string, unknown> | undefined)?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] });
        return { status: 200, data: asked ? somethingWaits : nothingWaits };
    });
    const brought: string[] = [];
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null } satisfies StoredCredentials;
    const machineRow: Machine = { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
    const client = new ApiMachineClient(token, machineRow);
    const resolveCurrentMachineExecutionOriginContext = async () => ({ serverIdentityId: 'home', machineId });
    let homeWakes: Parameters<ApiMachineClient['onSessionFollowRulesChanged']>[0] | undefined;
    let reconnected: (() => void | Promise<void>) | undefined;
    const machine = await bootstrapMachineSyncRuntime({
        cliVersion: 'test', machineId, credentials, preferredHost: 'host', happyHomeDir: home, happyLibDir: home, machine: machineRow,
        filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
        createConnectedApiMachine: () => ({ ...createApiMachineTransportFixture(), connect: () => {},
            onSessionFollowRulesChanged: (listener: NonNullable<typeof homeWakes>) => {
                homeWakes ??= listener;
                return client.onSessionFollowRulesChanged(listener);
            },
            setRPCHandlers: () => ({ restoreSessionAccountUsageLimitRecovery: async () => {} }), registerLiveStreamRelayRoutes: () => {},
            listPendingRequesterSessionBootstraps: async () => [], listWaitingGuestStarts: async () => [],
            onSessionAccessReset: (recover: () => void | Promise<void>) => { reconnected = recover; return () => {}; },
            waitForStartupAgentIsolation: async () => true, requestSessionMessageReplyRecoveryForSession: async () => {},
            emitExternalSessionTranscriptUpdate: () => {}, sendMachineLiveStreamRelayEnvelope: () => {},
        }) as never,
        // The delivery itself starts here; what it brings is proven with a real Home in `sessionDiscussionScope`.
        dispatchSessionFollowOccurrence: (async (request: { destinationSessionId?: string; observations?: readonly unknown[] }) => {
            if (!request.observations?.length) return;
            brought.push(request.destinationSessionId!);
            asked = false;
        }) as never,
        attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
        startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
        spawnSession: async () => { throw new Error('Nothing starts here'); },
        spawnSessionForInternalResume: async () => { throw new Error('Nothing starts here'); },
        stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
        resolveCurrentMachineExecutionOriginContext,
        readRequesterSessionCredentialBindings: async () => ({ status: 'ready', bindings: [] }),
        requesterServerId: 'home', releaseRequesterSessionRuntimeContext: async () => {}, resolveRequesterSessionRuntimeContext: async () => null,
        loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
        directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
        connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null, daemonServerWorkScheduler: {} as never,
    });
    const tracked = new Map<TrackedSession['trackingKey'], TrackedSession>();
    const custody = createDaemonSessionMutationCustody({ credentials });
    const runtime = await startDaemonSessionControlRuntime({
        machineId, serverId: configuration.activeServerId, serverBaseUrl: configuration.apiServerUrl, externalActionAccountId: accountId,
        credentials, daemonSessionMutationCustody: custody, connectedServicesMaterializationBaseDir: join(home, 'connected-services'),
        api: {} as never, resolveCurrentMachineExecutionOriginContext, recoverWaitingSessionStart: machine.recoverWaitingSessionStart,
        getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
        trackedSessionsByKey: tracked, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
        spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => client,
        spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), connectedServicesRestartRequestedSessions: new Set(), isShuttingDown: () => false,
        startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
        beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {}, processEnv: {},
    });
    const report = vi.mocked(startDaemonControlServer).mock.lastCall![0].onHappySessionWebhook;
    return {
        reads, brought,
        /** Their question reaches the Home, which wakes this computer at once. */
        ask: async () => {
            asked = true;
            await homeWakes!({ full: false, workflowRunIds: [], receiverSessionIds: [guestSession], requesterOnly: true });
        },
        askWhileAway: () => { asked = true; },
        reconnect: async () => { await reconnected!(); },
        /** The process of a Session is started here, and this computer keeps the start. */
        start: async (sessionId: string, pid: number) => {
            const runner: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: sessionId, processStartTimeMs: 1000,
                spawnOptions: { directory: home }, happySessionMetadataFromLocalWebhook: metadata(pid),
                ...(sessionId === guestSession ? { scopedSessionRequester } : {}) };
            tracked.set(runner.trackingKey, runner);
            await writeSessionMarker({ trackingKey: runner.trackingKey, pid, processStartTimeMs: 1000, happySessionId: sessionId,
                respawn: { version: 1, directory: home }, ...(sessionId === guestSession ? { scopedSessionRequester } : {}) });
            /** Its process says that it runs. */
            return async () => { await report(sessionId, metadata(pid)); };
        },
        async close() {
            await runtime.stopControlServer();
            await retireMachineSyncRuntimeAttempt(machine);
            await client.shutdown();
            await custody.close();
            await rm(home, { recursive: true, force: true });
        },
    };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 500));

it("brings a guest's Session the question that was asked before it started, once", async () => {
    const computer = await colleaguesComputer();
    try {
        // As it happens: the question is posted with the start, and the start takes seconds.
        await computer.ask();
        expect(computer.reads).toEqual([]);
        const runs = await computer.start(guestSession, 2147482950);
        await runs();
        await vi.waitFor(() => expect(computer.brought).toEqual([guestSession]), { timeout: 10_000 });
        // A second report, as after a reconnect of the process, brings nothing again.
        await runs();
        await vi.waitFor(() => expect(computer.reads).toHaveLength(2));
        await settle();
        expect(computer.brought).toEqual([guestSession]);
        expect(computer.reads).toEqual(Array(2).fill({ sessionId: guestSession, start: 'signed-start' }));
    } finally { await computer.close(); }
});

it("brings a guest's Session the question that was asked while the computer was away, once", async () => {
    const computer = await colleaguesComputer();
    try {
        await computer.start(guestSession, 2147482951);
        computer.askWhileAway();
        await computer.reconnect();
        expect(computer.brought).toEqual([guestSession]);
        await computer.reconnect();
        expect(computer.brought).toEqual([guestSession]);
        expect(computer.reads).toEqual(Array(2).fill({ sessionId: guestSession, start: 'signed-start' }));
    } finally { await computer.close(); }
});

it("asks for nothing when a Session of the computer's owner starts, which reads its questions itself", async () => {
    const computer = await colleaguesComputer();
    try {
        await (await computer.start(ownSession, 2147482952))();
        await computer.reconnect();
        await settle();
        expect(computer.reads).toEqual([]);
    } finally { await computer.close(); }
});
