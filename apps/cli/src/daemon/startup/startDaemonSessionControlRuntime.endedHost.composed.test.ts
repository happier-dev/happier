import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { afterEach, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentitySync } from '@/daemon/identity/store';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from '@/daemon/machine/bootstrapMachineSyncRuntime';
import { legacyPidSessionTrackingKey, mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { keepScopedSessionStoppedByPerson, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import type { StoredCredentials } from '@/persistence';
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

// A living host's answer comes over its Session socket.
vi.mock('@/session/transport/rpc/sessionRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(),
    callSessionRpc: vi.fn(async ({ method }: { method: string }) => method.endsWith(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1)
        ? { ok: true, result: 'wake_published' }
        : { ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1 }),
}));

const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
afterEach(() => { envScope.restore(); reloadConfiguration(); vi.restoreAllMocks(); });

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
    endedIsGuests = false, oldPid = 2147482911, endedIsSealed = false, sharedExit = false) {
    const home = await mkdtemp(join(tmpdir(), 'happier-ended-host-'));
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    const { installationId } = readOrCreateInstallationIdentitySync();
    const metadata = { ...createTestMetadata({ flavor: 'codex', happyHomeDir: home }), machineId, path: home, host: 'host' };
    // An encrypted guest's Session: this computer keeps only the start their Home signed, and can't read the Session.
    const messageAccountId = endedIsSealed ? 'guest-account' : accountId;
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
    const session = () => createSessionRecordFixture({
        id: sessionId, seq: 1, createdAt: 1000, updatedAt: 1100, active: false, activeAt: 1000, archivedAt: null,
        encryptionMode: 'plain', metadata: JSON.stringify(metadata), metadataVersion: 0, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
        pendingCount: status ? 1 : 0, pendingVersion: 1, ...(status ? { pendingActivationAuthorization: { ...request, status, ...(status === 'failed' ? { failureCode: 'runtime_start_failed' } : {}),
            admittedTarget: { homeId: 'home', accountId: messageAccountId, sessionId, machineId, installationId } } } : {}),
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
        if (pathname === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pendingVersion: 1, pending: status ? [{
            localId: request.requestId, messageRole: 'user', status: 'queued', deliveryStatus: { status: 'queued' }, authorAccountId: accountId,
            startAskedByOwner: true, requestedAction: { v: 1, kind: 'enqueue' }, createdAt: 1050, updatedAt: 1050,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Go on.' } } } }] : [] } };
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
    let recoverAfterAccessReset: (() => void | Promise<void>) | undefined;
    // The daemon's machine connection; only its socket to the Home is replaced.
    const machine = await bootstrapMachineSyncRuntime({
        cliVersion: 'test', machineId, credentials, preferredHost: 'host', happyHomeDir: home, happyLibDir: home,
        machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
        filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
        createConnectedApiMachine: () => ({ ...createApiMachineTransportFixture(), connect: () => {},
            setRPCHandlers: () => ({ restoreSessionAccountUsageLimitRecovery: async () => {} }), registerLiveStreamRelayRoutes: () => {},
            listPendingRequesterSessionBootstraps: async () => [], listWaitingGuestStarts: async () => [],
            onPendingSessionActivationHint: () => () => {},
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
                return await runtime.spawnSessionForInternalResume(options, pendingActivation);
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
    const plannedRestarts = new Set<string>();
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
        runtime, tracked, oldHost, starts, checks, refusals, guestReads, consumed,
        reconnectReading: reconnectReading.promise, finishReconnectRead: () => finishReconnectRead.resolve(),
        recoverAfterReconnect: async () => { holdingReconnectRead = true; await recoverAfterAccessReset!(); },
        /** The Home names the waiting message again, as it does each time a host connects. */
        messageNamedAgain: async () => await machine.recoverWaitingSessionStart(sessionId),
        messageTaken: () => { status = null; },
        messageSent: (next: typeof waiting) => { request = next; status = 'waiting'; },
        planRestart: (runner: TrackedSession) => { plannedRestarts.add(runner.trackingKey); },
        shutDown: () => { shuttingDown = true; },
        /** A Session's process that ends by itself, as after a sign-in refused for good. */
        end: async (runner: TrackedSession) => {
            await runtime.onChildExited(runner.pid, { reason: 'process-exited', code: 0, signal: null });
        },
        async close() {
            await runtime.stopControlServer();
            await retireMachineSyncRuntimeAttempt(machine);
            await custody.close();
            await rm(home, { recursive: true, force: true });
        },
    };
}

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
