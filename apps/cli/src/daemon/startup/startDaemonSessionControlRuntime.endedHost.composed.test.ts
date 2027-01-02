import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { afterEach, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from '@/daemon/machine/bootstrapMachineSyncRuntime';
import { endRunnerForItsPerson } from '@/daemon/plannedRunnerRestart/endRunnerForItsPerson';
import type { PendingSessionActivationInput } from '@/daemon/sessions/pendingSessionActivationRecovery';
import { legacyPidSessionTrackingKey, mintSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { keepScopedSessionStoppedByPerson, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import type { StoredCredentials } from '@/persistence';
import * as processCensus from '@/processes/census/processCensus';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { projectSpawnValidationFailure, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { readRestrictedSessionHttpAuthority } from '@/daemon/spawn/commitRestrictedDaemonSessionBirth';
import { resolveRestrictedDaemonSessionAttach } from '@/daemon/spawn/resolveRestrictedDaemonSessionAttach';
import { logger } from '@/ui/logger';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createDeferred } from '@/testkit/async/deferred';
import { createCompactSessionListRowFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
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

vi.mock('@/processes/census/processCensus', async importOriginal => {
    const actual = await importOriginal<typeof processCensus>();
    return { ...actual, readProcessCensus: vi.fn(actual.readProcessCensus) };
});
const readCensus = vi.mocked(processCensus.readProcessCensus);

// A living host's answer comes over its Session socket.
vi.mock('@/session/transport/rpc/sessionRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(),
    callSessionRpc: vi.fn(async ({ method }: { method: string }) => method.endsWith(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1)
        ? { ok: true, result: 'wake_published' }
        : { ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1 }),
}));

const envScope = createEnvKeyScope([
    'HAPPIER_HOME_DIR',
    'HAPPIER_DAEMON_SPAWN_EXISTING_SESSION_WAIT_FOR_EXIT_MS',
    'HAPPIER_DAEMON_SPAWN_EXISTING_SESSION_WAIT_FOR_EXIT_POLL_INTERVAL_MS',
    'HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_MS',
    'HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_POLL_INTERVAL_MS',
]);
afterEach(() => { envScope.restore(); reloadConfiguration(); readCensus.mockReset(); vi.restoreAllMocks(); });

const sessionId = 'session-ended-host';
const machineId = 'machine-ended-host';
const accountId = 'owner-account';
const waiting = { requestId: 'waiting-message', requestedAt: 1050 };

/**
 * A person's message waits while the Session's old host finishes its turn, and Resume was answered "already running".
 * The Home's HTTP and the start of an Agent process are replaced; the daemon's exit road, its check for waiting
 * starts and its decision about each of them are real, wired as the daemon wires them.
 */
async function daemonWithWorkingHost(start: (options: SpawnSessionOptions, host: (pid: number) => TrackedSession) => SpawnSessionResult,
    endedIsGuests = false, oldPid = 2147482911, endedIsSealed = false, sharedExit = false,
    scopedAccountId = 'guest-account') {
    const home = await mkdtemp(join(tmpdir(), 'happier-ended-host-'));
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    const { installationId } = await readOrCreateInstallationIdentity();
    const metadata = { ...createTestMetadata({ flavor: 'codex', happyHomeDir: home }), machineId, path: home, host: 'host' };
    // An encrypted guest's Session: this computer keeps only the start their Home signed, and can't read the Session.
    const messageAccountId = endedIsSealed ? scopedAccountId : accountId;
    const attribution = { serverId: 'home', accountId: messageAccountId, machineId, installationId };
    const scopedSessionRequester = { homeServerIdentityId: 'home', sessionKeyDigest: 'c'.repeat(64), attribution,
        start: { v: 1, token: 'signed-start', binding: { serverIdentityId: 'home', accountId: messageAccountId, machineId, installationId,
            actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', custodianAccountId: accountId,
            requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, target: { kind: 'machine', machineId } } } } satisfies TrackedSession['scopedSessionRequester'];
    const host = (pid: number, id = sessionId): TrackedSession => ({
        ...(endedIsSealed ? { scopedSessionRequester } : {}),
        trackingKey: sharedExit ? mintSessionTrackingKey() : legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: id,
        ...(pid === process.pid ? {} : { processStartTimeMs: 1000 }),
        spawnOptions: { directory: home, existingSessionId: id }, happySessionMetadataFromLocalWebhook: { ...metadata, hostPid: pid },
    });
    const oldHost = host(oldPid);
    const tracked = new Map([[oldHost.trackingKey, oldHost]]);
    const messages = new Map([
        [sessionId, 'host_retired_before_dispatch'],
        ['also-returned', 'host_retired_before_dispatch'],
        ['previously-returned', 'host_retired_before_dispatch'],
        ['hand-stopped', 'host_retired_before_dispatch'],
        ['possibly-dispatched', 'delivery_outcome_uncertain'],
    ]);
    const remember = async (runner: TrackedSession) => await writeSessionMarker({
        trackingKey: runner.trackingKey, pid: oldPid, processStartTimeMs: 1000, happySessionId: runner.happySessionId!,
        respawn: { version: 1, directory: home }, scopedSessionRequester,
    });
    if (endedIsSealed) await remember(oldHost);
    if (sharedExit) {
        for (const id of messages.keys()) {
            if (id === sessionId) continue;
            const runner = host(oldPid, id);
            await remember(runner);
            if (id === 'previously-returned') await removeSessionMarker(runner.trackingKey);
            else tracked.set(runner.trackingKey, runner);
        }
        await keepScopedSessionStoppedByPerson('hand-stopped');
    }
    const reconnectReading = createDeferred<void>();
    const finishReconnectRead = createDeferred<void>();
    let holdingReconnectRead = false;
    const consumed: string[] = [];
    let status: 'waiting' | 'failed' | null = sharedExit ? null : 'waiting';
    let request = waiting;
    let queued = [waiting];
    const admittedTarget = { homeId: 'home', accountId: messageAccountId, sessionId, machineId, installationId };
    const session = () => createSessionRecordFixture({
        id: sessionId, seq: 1, createdAt: 1000, updatedAt: 1100, active: false, activeAt: 1000, archivedAt: null,
        encryptionMode: 'plain', metadata: JSON.stringify(metadata), metadataVersion: 0, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
        pendingCount: queued.length, pendingVersion: 1,
        ...(status === 'waiting' ? { pendingActivationAuthorization: { ...request, admittedTarget, status } }
            : status === 'failed' ? { pendingActivationAuthorization: { ...request, admittedTarget, status, failureCode: 'runtime_start_failed' } }
            : {}),
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        const { pathname } = new URL(String(url));
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (pathname === '/v2/sessions') return { status: 200, data: { sessions: status === 'waiting' && !endedIsSealed ? [createCompactSessionListRowFixture(session())] : [], nextCursor: null, hasNext: false } };
        if (sharedExit) {
            const [, id, pending] = /^\/v2\/sessions\/([^/]+)(\/pending)?$/u.exec(pathname) ?? [];
            if (id && messages.has(id)) {
                expect(options?.headers).toHaveProperty(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER);
                const reason = messages.get(id);
                const waiting = !consumed.includes(id);
                if (pending) return { status: 200, data: { pendingVersion: 1, pending: waiting ? [{
                    localId: `message-${id}`, status: 'blocked', deliveryStatus: { status: 'blocked', reason },
                    requestedAction: { v: 1, kind: 'enqueue' }, createdAt: 1050, updatedAt: 1050,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Go on.' } } },
                    personMessageAt: 1050,
                }] : [] } };
                // The reconnect read captured its snapshot before the runner returned the input.
                const beforeReturn = holdingReconnectRead && id === sessionId;
                if (beforeReturn) {
                    holdingReconnectRead = false;
                    reconnectReading.resolve();
                    await finishReconnectRead.promise;
                }
                const pendingCount = waiting && !beforeReturn ? 1 : 0;
                return { status: 200, data: V2SessionByIdResponseSchema.parse({
                    session: { ...session(), id, pendingCount, pendingBlockedCount: pendingCount }, accessKey: { machineEnvelope: null },
                    restrictedRuntimeAdmission: { v: 1 },
                }) };
            }
            if (pathname === '/v2/follows/pending-receivers') return { status: 200, data: { ok: true, v: 1, sessionIds: [] } };
        }
        // The Home shows another person's Session only beside the start it signed.
        if (endedIsSealed && pathname === `/v2/sessions/${sessionId}` && !(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER in (options?.headers ?? {}))) return { status: 404, data: { error: 'Session not found' } };
        if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: session(),
            ...(endedIsSealed ? { accessKey: { machineEnvelope: null }, restrictedRuntimeAdmission: { v: 1 } } : {}) }) };
        if (pathname === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pendingVersion: 1, pending: queued.map(message => ({
            localId: message.requestId, messageRole: 'user', status: 'queued', deliveryStatus: { status: 'queued' }, authorAccountId: messageAccountId, personMessageAt: message.requestedAt,
            startAskedByOwner: true, requestedAction: { v: 1, kind: 'enqueue' }, createdAt: message.requestedAt, updatedAt: message.requestedAt,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Go on.' } } } })) } };
        throw new Error(`Unexpected Home read: ${pathname}`);
    });
    const refusals: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (sharedExit && String(url).endsWith('/v2/follows/pending-receivers')) return { status: 200, data: { ok: true, v: 1, sessionIds: [] } };
        if (!String(url).endsWith('/pending/activation/fail')) throw new Error(`Unexpected Home write: ${String(url)}`);
        refusals.push(body);
        status = 'failed';
        return { status: 200, data: { ok: true, didFail: true } };
    });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null } satisfies StoredCredentials;
    const resolveCurrentMachineExecutionOriginContext = async () => ({ serverIdentityId: 'home', machineId });
    const starts: SpawnSessionOptions[] = [];
    const guestReads: string[] = [];
    const resumeAttempts: SpawnSessionResult[] = [];
    let activateMessage: ((hint: PendingSessionActivationInput) => void | Promise<void>) | undefined;
    let recoverAfterAccessReset: (() => void | Promise<void>) | undefined;
    // The daemon's machine connection; only its socket to the Home is replaced.
    const machine = await bootstrapMachineSyncRuntime({
        cliVersion: 'test', machineId, credentials, preferredHost: 'host', happyHomeDir: home, happyLibDir: home,
        machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
        filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
        createConnectedApiMachine: () => ({ ...createApiMachineTransportFixture(), connect: () => {},
            setRPCHandlers: () => ({ restoreSessionAccountUsageLimitRecovery: async () => {} }), registerLiveStreamRelayRoutes: () => {},
            listPendingRequesterSessionBootstraps: async () => [], listWaitingGuestStarts: async () => [],
            onPendingSessionActivationHint: (activate: NonNullable<typeof activateMessage>) => {
                activateMessage = activate;
                return () => {};
            },
            onSessionAccessReset: (recover: () => void | Promise<void>) => {
                recoverAfterAccessReset = recover;
                return () => {};
            },
            waitForStartupAgentIsolation: async () => true,
            requestSessionMessageReplyRecoveryForSession: async () => {},
            emitExternalSessionTranscriptUpdate: () => {}, sendMachineLiveStreamRelayEnvelope: () => {},
        }) as never,
        attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
        startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
        spawnSession: async () => { throw new Error('A waiting start is an internal resume'); },
        spawnSessionForInternalResume: async (options, pendingActivation) => {
            // While a host lives, the daemon itself answers "already running" and refreshes what it keeps about that host.
            const id = options.existingSessionId ?? options.scopedSessionReopen?.sessionId;
            if ([...tracked.values()].some(runner => runner.happySessionId === id)) {
                const result = await runtime.spawnSessionForInternalResume(options, pendingActivation);
                resumeAttempts.push(result);
                return result;
            }
            if (sharedExit && id) {
                const authorization = options.spawnActionContext?.externalActionExecutionAuthorization;
                const reopen = options.scopedSessionReopen;
                const authority = authorization && readRestrictedSessionHttpAuthority(authorization, token);
                if (!authority || !reopen || !authorization) throw new Error('A scoped start needs its signed attach');
                const attach = await resolveRestrictedDaemonSessionAttach({
                    sessionId: id, binding: authorization.binding, authority, token, sessionKeyDigest: reopen.requester.sessionKeyDigest,
                    waitingMessageId: reopen.waitingMessageId, localPersonStopAt: reopen.localPersonStopAt,
                });
                if (attach && 'resumeRefusal' in attach && attach.resumeRefusal) return projectSpawnValidationFailure(attach.resumeRefusal);
                expect(attach?.ok).toBe(true);
                // The new Agent process is the boundary. Like the publisher, it consumes the returned row before replying.
                expect(messages.get(id)).toBe('host_retired_before_dispatch');
                expect(options.scopedSessionReopen?.waitingMessageId).toBe(`message-${id}`);
                expect(consumed).not.toContain(id);
                consumed.push(id);
            }
            starts.push(options);
            return start(options, pid => {
                const next = { ...host(pid, id), spawnOptions: options };
                tracked.set(next.trackingKey, next);
                return next;
            });
        },
        stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async id => [...tracked.values()].some(runner => runner.happySessionId === id),
        resolveCurrentMachineExecutionOriginContext,
        readRequesterSessionCredentialBindings: async () => ({ status: 'ready', bindings: [...endedIsGuests ? [sessionId] : [], 'guest-session-1', 'guest-session-2'].map(id => ({
            happyHomeDir: home, sessionId: id, attribution: { serverId: 'home', accountId: 'guest-account', machineId, installationId } })) }),
        requesterServerId: 'home', releaseRequesterSessionRuntimeContext: async () => {},
        resolveRequesterSessionRuntimeContext: async id => { guestReads.push(String(id)); return null; },
        loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
        directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
        connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null, daemonServerWorkScheduler: {} as never,
    });
    const plannedRestarts = new Set<SessionTrackingKey>();
    let shuttingDown = false;
    const checks = vi.fn((...ended: Parameters<typeof machine.recoverWaitingSessionStart>) => machine.recoverWaitingSessionStart(...ended));
    const custody = createDaemonSessionMutationCustody({ credentials });
    let connected = false;
    const runtime = await startDaemonSessionControlRuntime({
        machineId, serverId: configuration.activeServerId, serverBaseUrl: configuration.apiServerUrl, externalActionAccountId: accountId,
        credentials, daemonSessionMutationCustody: custody, connectedServicesMaterializationBaseDir: join(home, 'connected-services'),
        api: {} as never, resolveCurrentMachineExecutionOriginContext, recoverWaitingSessionStart: checks,
        getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
        trackedSessionsByKey: tracked, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
        spawnWebhookTimeoutByKey: new Map(),
        getApiMachineForSessions: () => connected ? {
            // The Home already sees the ended host's Session as inactive.
            captureMachineSessionTerminal: async (id: string) => ({ v: 1, status: 'already_inactive', sessionId: id }),
            enqueueDaemonTerminalExactTurnEnd: async () => {}, retireDaemonTerminalSessionMutationOutbox: () => {},
        } as never : null,
        spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), connectedServicesRestartRequestedSessions: plannedRestarts, isShuttingDown: () => shuttingDown,
        startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
        beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {}, processEnv: {},
    });
    connected = true;
    return {
        runtime, tracked, oldHost, starts, checks, refusals, guestReads, consumed, resumeAttempts,
        activateMessage: async (message: typeof waiting) =>
            await activateMessage!({ ...message, sessionId, source: 'live', pendingVersion: 1, target: admittedTarget }),
        reconnectReading: reconnectReading.promise, finishReconnectRead: () => finishReconnectRead.resolve(),
        recoverAfterReconnect: async () => { holdingReconnectRead = true; await recoverAfterAccessReset!(); },
        /** The Home names the waiting message again, as it does each time a host connects. */
        messageNamedAgain: async () => await machine.recoverWaitingSessionStart(sessionId),
        messageTaken: () => { status = null; return queued.splice(0); },
        messageSent: (next: typeof waiting) => { request = next; status = 'waiting'; queued = [next]; },
        queueMessage: (next: typeof waiting) => { queued.push(next); },
        planRestart: (runner: TrackedSession) => { plannedRestarts.add(runner.trackingKey); },
        shutDown: () => { shuttingDown = true; },
        /** A Session's process that ends by itself, as after a sign-in refused for good. */
        end: async (runner: TrackedSession, code = 0) => {
            await runtime.onChildExited(runner.pid, { reason: 'process-exited', code, signal: null });
        },
        async close() {
            await runtime.stopControlServer();
            await retireMachineSyncRuntimeAttempt(machine);
            await custody.close();
            await rm(home, { recursive: true, force: true });
        },
    };
}

// The OS acknowledges the signal but keeps the old process live until its exit is reported.
function keepRunnerAliveUntilExit(pid: number) {
    const signaled = createDeferred<void>();
    let alive = true;
    const osKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
        if (target !== pid) return osKill(target, signal);
        if (!alive) throw Object.assign(new Error('Process exited'), { code: 'ESRCH' });
        if (signal && signal !== '0') signaled.resolve();
        return true;
    });
    const nativeCensus = readCensus.getMockImplementation()!;
    readCensus.mockImplementation(async input => {
        const snapshot = await nativeCensus(input);
        if (!alive || snapshot.status !== 'ok' || (input.pids && !input.pids.includes(pid))) return snapshot;
        return { ...snapshot, rows: [...snapshot.rows, {
            pid, ppid: process.pid, start: { startTimeMs: 1000 }, name: 'session-runner',
            principal: snapshot.rows.find(row => row.pid === process.pid)?.principal ?? null,
            memory: null, cpuTimeUs: null, state: 'sleeping',
        }] };
    });
    return { signaled: signaled.promise, exit: () => { alive = false; } };
}

it.each([
    { person: 'guest', owner: 'guest-account', timing: 'after both waits', exitCode: 0 },
    { person: 'owner', owner: accountId, timing: 'after both waits', exitCode: 1 },
    { person: 'guest', owner: 'guest-account', timing: 'while refresh waits', exitCode: 0 },
    { person: 'owner', owner: accountId, timing: 'before the Home accepts the message', exitCode: 0 },
])('starts one host for the $person when the old runner exits $timing (code $exitCode)', async ({ owner, timing, exitCode }) => {
    envScope.patch({
        HAPPIER_DAEMON_SPAWN_EXISTING_SESSION_WAIT_FOR_EXIT_MS: '30',
        HAPPIER_DAEMON_SPAWN_EXISTING_SESSION_WAIT_FOR_EXIT_POLL_INTERVAL_MS: '10',
        HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_MS: '150',
        HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_POLL_INTERVAL_MS: '10',
    });
    const pid = 2147482911;
    const runner = keepRunnerAliveUntilExit(pid);
    let daemon: Awaited<ReturnType<typeof daemonWithWorkingHost>>;
    const delivered: Array<typeof waiting> = [];
    let replacement: TrackedSession | undefined;
    daemon = await daemonWithWorkingHost((_options, host) => {
        replacement = host(pid + 1);
        // The Agent process takes the Home's queued rows before it replies.
        delivered.push(...daemon.messageTaken());
        return { type: 'success', sessionId };
    }, false, pid, true, false, owner);
    daemon.messageTaken();
    const replacing = endRunnerForItsPerson({ sessionId, tracked: daemon.oldHost, stopSession: daemon.runtime.stopSession,
        readLiveWork: async () => ({ session: 'settled', input: 'settled', agents: 'settled', attention: 'settled',
            nativeRuntimeActivity: 'settled', settledAt: 1 }),
    });
    try {
        await Promise.race([runner.signaled, replacing.then(() => { throw new Error('Refresh completed without signaling'); })]);
        expect(daemon.oldHost.stopRequestedAtMs).toBeDefined();
        const later = { requestId: 'later-message', requestedAt: 2050 };
        const acceptMessages = () => {
            daemon.messageSent(waiting);
            daemon.queueMessage(later);
        };
        const exitsBeforeSend = timing === 'before the Home accepts the message';
        if (!exitsBeforeSend) acceptMessages();
        if (timing === 'after both waits') {
            await daemon.activateMessage(waiting);
            expect(daemon.resumeAttempts).toMatchObject([{ type: 'success', sessionId }]);
            await expect(replacing).resolves.toMatchObject({ signaled: true, completion: { ok: false,
                status: 'stop_failed', diagnostics: { stopStatus: 'incomplete' } } });
        }
        expect(daemon.starts).toEqual([]);
        expect([...daemon.tracked.values()]).toEqual([daemon.oldHost]);
        expect(daemon.checks).not.toHaveBeenCalled();
        runner.exit();
        await daemon.end(daemon.oldHost, exitCode);
        await replacing;
        await vi.waitFor(() => expect(daemon.checks).toHaveBeenCalledWith(sessionId, undefined));
        await Promise.all(daemon.checks.mock.results.map(result => result.value));
        if (exitsBeforeSend) {
            expect(daemon.starts).toEqual([]);
            acceptMessages();
            await daemon.activateMessage(waiting);
        }
        expect(daemon.starts).toMatchObject([{
            scopedSessionReopen: { waitingMessageId: waiting.requestId, requester: { attribution: { accountId: owner } } },
        }]);
        expect(delivered).toEqual([waiting, later]);
        expect([...daemon.tracked.values()]).toEqual([replacement]);
        await daemon.messageNamedAgain();
        expect(daemon.starts).toHaveLength(1);
        expect(daemon.refusals).toEqual([]);
    } finally {
        runner.exit();
        await replacing;
        await daemon.close();
    }
}, 20_000);

const settle = () => new Promise(resolve => setTimeout(resolve, 500));

it('starts a new host for the message that waited while the old host finished its turn', async () => {
    let next: TrackedSession | undefined;
    const daemon = await daemonWithWorkingHost((_options, host) => {
        next = host(2147482912);
        return { type: 'success', sessionId };
    });
    try {
        // The old host still works, so nothing starts beside it.
        expect(daemon.starts).toEqual([]);
        await daemon.end(daemon.oldHost);
        await vi.waitFor(() => expect(daemon.starts).toMatchObject([{ existingSessionId: sessionId,
            executionAuthorization: { provenance: 'user_request', ...waiting } }]), { timeout: 10_000 });
        expect([...daemon.tracked.values()]).toEqual([next]);
        // The guests' Sessions on this computer didn't end: nothing is read for them.
        expect(daemon.guestReads).toEqual([]);
        // It takes the message; its own end later starts nothing more.
        daemon.messageTaken();
        await daemon.end(next!);
        await vi.waitFor(() => expect(daemon.checks).toHaveBeenCalledTimes(2));
        await settle();
        expect(daemon.starts).toHaveLength(1);
    } finally { await daemon.close(); }
});

it('checks a guest\'s ended Session only with their own sign-in', async () => {
    const daemon = await daemonWithWorkingHost(() => { throw new Error('Nothing may start as the computer\'s owner'); }, true);
    try {
        await daemon.end(daemon.oldHost);
        await vi.waitFor(() => expect(daemon.guestReads).toEqual([sessionId]), { timeout: 10_000 });
        await settle();
        expect(daemon.guestReads).toEqual([sessionId]);
        expect(daemon.starts).toEqual([]);
    } finally { await daemon.close(); }
});

// The computer can't start this Session by itself; a message does, as in a Session of its owner.
it.each(['still waits', 'was followed by a newer one', 'was taken'])("opens an encrypted guest's ended Session for the waiting message, and after a message that %s its next end does as for the owner", async (kind) => {
    let next: TrackedSession | undefined;
    const daemon = await daemonWithWorkingHost((_options, host) => {
        next = host(next ? next.pid + 1 : 2147482940);
        return { type: 'success', sessionId };
    }, false, 2147482911, true);
    try {
        await daemon.end(daemon.oldHost);
        const opened = (message: typeof waiting) => ({ scopedSessionReopen: { sessionId, waitingMessageId: message.requestId } });
        await vi.waitFor(() => expect(daemon.starts).toMatchObject([opened(waiting)]), { timeout: 10_000 });
        expect(daemon.refusals).toEqual([]);
        const newer = { requestId: 'newer-message', requestedAt: 2050 };
        if (kind === 'was taken') daemon.messageTaken();
        else if (kind !== 'still waits') daemon.messageSent(newer);
        await daemon.end(next!);
        await settle();
        expect(daemon.starts).toMatchObject(kind === 'was followed by a newer one' ? [opened(waiting), opened(newer)] : [opened(waiting)]);
        expect(daemon.refusals).toMatchObject(kind === 'still waits' ? [{ ...waiting, failureCode: 'runtime_start_failed' }] : []);
    } finally { await daemon.close(); }
});

it('gives a refused start its reason once', async () => {
    const daemon = await daemonWithWorkingHost(() => ({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'Refused' }));
    try {
        await daemon.end(daemon.oldHost);
        await vi.waitFor(() => expect(daemon.refusals).toHaveLength(1), { timeout: 10_000 });
        await settle();
        expect(daemon.refusals).toMatchObject([{ ...waiting, failureCode: 'runtime_start_failed' }]);
        expect(daemon.starts).toHaveLength(1);
        expect(daemon.checks).toHaveBeenCalledTimes(1);
    } finally { await daemon.close(); }
});

// Its conversation can't be opened, and the Home hands the message to no runner.
it.each(['still waits', 'was followed by a newer one'])('starts no second host for a message that %s when its own host ends', async (kind) => {
    let next: TrackedSession | undefined;
    const daemon = await daemonWithWorkingHost((_options, host) => {
        next = host(next ? next.pid + 1 : 2147482920);
        return { type: 'success', sessionId };
    });
    try {
        await daemon.end(daemon.oldHost);
        await vi.waitFor(() => expect(daemon.starts).toHaveLength(1), { timeout: 10_000 });
        const newer = { requestId: 'newer-message', requestedAt: 2050 };
        if (kind !== 'still waits') daemon.messageSent(newer);
        await daemon.end(next!);
        await settle();
        if (kind === 'still waits') {
            expect(daemon.starts).toHaveLength(1);
            expect(daemon.refusals).toMatchObject([{ ...waiting, failureCode: 'runtime_start_failed' }]);
        } else {
            expect(daemon.starts).toMatchObject([{ executionAuthorization: waiting }, { executionAuthorization: newer }]);
            expect(daemon.refusals).toEqual([]);
        }
    } finally { await daemon.close(); }
});

it('ends a waiting start although its host was found "already running" for the same message', async () => {
    const hosts: TrackedSession[] = [];
    const daemon = await daemonWithWorkingHost((_options, host) => {
        hosts.push(host(process.pid));
        return { type: 'success', sessionId };
    }, false, process.pid);
    try {
        // This host replaced one that crashed, so it was started for no message.
        await daemon.messageNamedAgain();
        expect(daemon.starts).toEqual([]);
        await daemon.end(daemon.oldHost);
        await vi.waitFor(() => expect(daemon.starts).toHaveLength(1), { timeout: 10_000 });
        await daemon.messageNamedAgain();
        expect(daemon.starts).toHaveLength(1);
        await daemon.end(hosts[0]!);
        await settle();
        expect(daemon.refusals).toMatchObject([{ ...waiting, failureCode: 'runtime_start_failed' }]);
        expect(daemon.starts).toHaveLength(1);
    } finally { await daemon.close(); }
});

it.each(['a planned restart', 'the daemon going down'])('leaves the message waiting for the next host when its host ends for %s', async (kind) => {
    let next: TrackedSession | undefined;
    const daemon = await daemonWithWorkingHost((_options, host) => {
        next = host(2147482930);
        return { type: 'success', sessionId };
    });
    try {
        await daemon.end(daemon.oldHost);
        await vi.waitFor(() => expect(daemon.starts).toHaveLength(1), { timeout: 10_000 });
        if (kind === 'a planned restart') daemon.planRestart(next!);
        else daemon.shutDown();
        await daemon.end(next!);
        await settle();
        expect(daemon.refusals).toEqual([]);
    } finally { await daemon.close(); }
});

it('starts nothing after a person stopped the Session, though its host ends the same way', async () => {
    const daemon = await daemonWithWorkingHost(() => { throw new Error('Nothing may start'); });
    try {
        const stopping = daemon.runtime.stopSession(sessionId);
        await daemon.end(daemon.oldHost);
        await stopping;
        await settle();
        expect(daemon.tracked.size).toBe(0);
        expect(daemon.checks).not.toHaveBeenCalled();
    } finally { await daemon.close(); }
});

it('takes each returned input once after one shared runner exits during reconnect', async () => {
    const daemon = await daemonWithWorkingHost(options => ({ type: 'success', sessionId: options.scopedSessionReopen!.sessionId }),
        false, 2147482911, true, true);
    const warn = vi.spyOn(logger, 'warn');
    const reconnect = daemon.recoverAfterReconnect();
    try {
        await daemon.reconnectReading;
        await daemon.end(daemon.oldHost);
        await vi.waitFor(() => {
            for (const id of [sessionId, 'also-returned', 'hand-stopped', 'possibly-dispatched']) {
                expect(daemon.checks).toHaveBeenCalledWith(id, undefined);
            }
        });
        daemon.finishReconnectRead();
        await reconnect;
        await Promise.all(daemon.checks.mock.results.map(result => result.value));
        expect(daemon.consumed.toSorted()).toEqual([sessionId, 'also-returned', 'previously-returned'].toSorted());
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Scoped Session hand-stopped could not be reopened'),
            expect.objectContaining({ refusal: 'held_by_person' }));
    } finally {
        daemon.finishReconnectRead();
        await reconnect;
        await daemon.close();
    }
}, 15_000);
