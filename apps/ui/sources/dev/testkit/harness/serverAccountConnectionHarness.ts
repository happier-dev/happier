import { createEmptyActionAutomationIndexHttpResponse } from '../fixtures/actionAutomationIndex';
import { vi } from 'vitest';
import { resolveSocketIoBoundaryHomeUrl } from '../mocks/socketIo';
import { parseToken } from '@/utils/auth/parseToken';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import type { Socket } from 'socket.io-client';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { InvalidateSync } from '@/utils/sessions/sync';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import type { SessionSystemRecordStored } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import type { SessionEffectiveAccessV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { assertBoundaryImportOrder, recordBoundaryImportOriginal } from './assertBoundaryImportOrder';
import { createCompactSessionListFetchBoundary, createSessionReadBatchFetchBoundary } from './sessionReadBatchHttpBoundary';

/** Session/record HTTP fixture below the real Sync, authority, repository and codec owners. */
export function createSessionSystemRecordHttpFixture(params: Readonly<{
    sessionId: string;
    records: readonly SessionSystemRecordStored[];
    encryptionMode?: 'plain' | 'e2ee';
    dataEncryptionKey?: string | null;
    effectiveAccess?: SessionEffectiveAccessV1;
    accountRequest?: NonNullable<Parameters<typeof import('@/utils/system/runtimeFetch').setRuntimeFetch>[0]>;
}>) {
    const recordReads: string[] = [];
    const readSingle: NonNullable<Parameters<typeof import('@/utils/system/runtimeFetch').setRuntimeFetch>[0]> = async (url, init) => {
        const parsed = new URL(String(url));
        const prefix = `/v2/sessions/${encodeURIComponent(params.sessionId)}`;
        if (parsed.pathname === prefix) {
            const session = {
                id: params.sessionId, createdAt: 1, updatedAt: 2, seq: 0, active: true, activeAt: 2,
                encryptionMode: params.encryptionMode ?? 'plain', dataEncryptionKey: params.dataEncryptionKey ?? null,
                metadataVersion: 0, metadata: JSON.stringify({ path: '/repo', host: 'test' }),
                agentStateVersion: 1, agentState: null, share: null,
                ...(params.effectiveAccess ? { effectiveAccess: params.effectiveAccess,
                    responsibleAccountId: null, responsibleAccount: null } : {}),
            };
            // Negotiated access replies carry the complete responsibility projection;
            // the strict current reader must not reinterpret an omitted pair as unassigned.
            return Response.json({ session: params.effectiveAccess ? SessionCurrentProjectionRecordV1Schema.parse(session) : session });
        }
        if (parsed.pathname === `${prefix}/system-records/record`) {
            const localId = parsed.searchParams.get('localId');
            if (localId) recordReads.push(localId);
            const record = params.records.find(candidate => candidate.address.owner === parsed.searchParams.get('owner')
                && candidate.address.namespace === parsed.searchParams.get('namespace')
                && candidate.address.kind === parsed.searchParams.get('kind') && candidate.address.localId === localId);
            return Response.json({ record: record ?? null });
        }
        if (parsed.pathname === `${prefix}/system-records`) {
            // The host list route: one complete page of the matching records, or their count.
            const query = parsed.searchParams;
            const matching = params.records.filter(candidate => candidate.address.owner === query.get('owner')
                && candidate.address.namespace === query.get('namespace')
                && (!query.has('kind') || candidate.address.kind === query.get('kind'))
                && (!query.has('localId') || candidate.address.localId === query.get('localId')));
            return Response.json(query.get('projection') === 'count'
                ? { count: matching.length }
                : { records: matching, nextCursor: null, hasNext: false });
        }
        return params.accountRequest?.(url, init) ?? new Response('{}', { status: 404 });
    };
    // Session reads arrive on the batch wire; it composes the same single-Session facts.
    const request = createSessionReadBatchFetchBoundary(readSingle);
    return { request, recordReads };
}

type ConfigureSocketBoundary = (socket: Socket, serverUrl: string | undefined) => void;

/** The reachable authenticated Home probes shared by real connection fixtures. */
/**
 * A real Home reports the identity it was saved with on its public features. A fixture's features
 * answer without an identity gets that identity; an explicit identity (another Home), a failed
 * answer and no answer are kept as given.
 */
async function answerWithSavedIdentity(answer: Response | null, serverIdentityId: string): Promise<Response | null> {
    if (!answer?.ok) return answer;
    const body: unknown = await answer.clone().json().catch(() => null);
    if (!body || typeof body !== 'object') return answer;
    const features = body as { capabilities?: { serverIdentity?: { serverIdentityId?: unknown } } };
    if (features.capabilities?.serverIdentity?.serverIdentityId) return answer;
    return Response.json({ ...features, capabilities: { ...features.capabilities,
        serverIdentity: { ...features.capabilities?.serverIdentity, serverIdentityId } } },
    { status: answer.status, headers: answer.headers });
}

export function createServerAccountConnectionProbeHttpResponse(pathname: string): Response | null {
    return pathname === '/health' || pathname === '/v1/auth/ping' ? new Response('{}', { status: 200 }) : null;
}

/** Deliver the external SDK's successful dial through its real registered listeners. */
export function configureConnectedServerSocketBoundary(socket: Socket): void {
    connectServerSocketBoundary(socket, {});
}

/** Connect without the subscribed Account currentness snapshot, as a Home that predates it does. */
export function configureConnectedServerSocketBoundaryWithoutInitialCurrentness(socket: Socket): void {
    connectServerSocketBoundary(socket, { initialCurrentness: false });
}

function connectServerSocketBoundary(socket: Socket, options: Readonly<{ initialCurrentness?: false }>): void {
    socket.connected = false;
    socket.connect = vi.fn<typeof socket.connect>(() => {
        if (!socket.connected) {
            socket.connected = true;
            for (const listener of socket.listeners('connect')) listener();
            const scope = socketBoundary.initialScopes.get(socket);
            const auth = socket.auth;
            if (options.initialCurrentness !== false && typeof auth === 'object' && typeof auth.token === 'string'
                && auth.clientType === 'user-scoped' && auth.clientPurpose === 'sync') {
                const token = auth.token;
                queueMicrotask(() => {
                    if (!socket.connected) return;
                    const witness = scope && socketBoundary.initialCurrentness
                        ? socketBoundary.initialCurrentness(scope, token) ?? null
                        : null;
                    deliverServerSocketUpdate(socket, { id: 'connect-currentness', seq: 1, createdAt: 1,
                        body: { t: 'update-account', id: parseToken(token), encryptionCurrentness: witness } });
                });
            }
        }
        return socket;
    });
}

/** Deliver a schema-checked Home update through the registered SDK listeners. */
export function deliverServerSocketUpdate(socket: Socket, raw: unknown): void {
    const update = UpdateContainerSchema.parse(raw);
    for (const listener of [...socket.listeners('update')]) listener.call(socket, update);
    for (const listener of socket.listenersAny()) listener('update', update);
}

/** Socket and HTTP fixtures consume the same Home-owned Account fact. */
export function setSocketInitialCurrentnessBoundary(read: (serverUrl: string, token: string) => unknown): void {
    socketBoundary.initialCurrentness = read;
}

type SocketResponder = Readonly<{ configure: ConfigureSocketBoundary }>;
type SocketIoDial = typeof import('socket.io-client').io;
export type SocketIoClientFactory = (dialActual: SocketIoDial, ...args: Parameters<SocketIoDial>) => Socket;
type ServerSocketBoundaryState = {
    ownerFile: string | undefined;
    configure: ConfigureSocketBoundary | undefined;
    responders: Map<string, SocketResponder>;
    realOrigins: Set<string>;
    installed: boolean;
    factory: SocketIoClientFactory | undefined;
    initialScopes: WeakMap<Socket, string>;
    initialCurrentness: ((serverUrl: string, token: string) => unknown) | undefined;
};
// Vitest retains mocked SDK consumers across resetModules. Reconfiguration and
// those retained factories must read the same boundary, including Account facts.
const socketBoundary = vi.hoisted(() => {
    const key = Symbol.for('happier.testkit.serverSocketBoundary');
    const runtime = globalThis as typeof globalThis & {
        [key: symbol]: ServerSocketBoundaryState | undefined;
        __vitest_worker__?: { filepath?: string };
    };
    // Vitest starts each file with a fresh mock registry, but resetModules keeps
    // its mocked SDK consumers. Match that existing runner lifetime here.
    const ownerFile = runtime.__vitest_worker__?.filepath;
    const previous = runtime[key];
    if (previous && previous.ownerFile === ownerFile) return previous;
    return runtime[key] = {
        ownerFile,
        configure: undefined,
        responders: new Map<string, SocketResponder>(),
        realOrigins: new Set<string>(),
        installed: false,
        factory: undefined,
        initialScopes: new WeakMap<Socket, string>(),
        initialCurrentness: undefined,
    };
});
let currentRuntimeFetchBoundary: object | undefined;

/** Keep Account restoration real while a composed test owns an actual loopback Socket.IO server. */
export function allowRealServerSocketBoundary(serverUrl: string): Readonly<{ dispose(): void }> {
    const origin = new URL(serverUrl).origin;
    socketBoundary.realOrigins.add(origin);
    return { dispose() { socketBoundary.realOrigins.delete(origin); } };
}

function socketResponderKey(serverUrl: string, token: string): string {
    return JSON.stringify([new URL(serverUrl).href.replace(/\/+$/, ''), token]);
}

/** Also reusable by cross-package suites whose host imports Socket before the UI harness. */
export async function createSocketIoClientBoundary(importOriginal: <T>() => Promise<T>): Promise<typeof import('socket.io-client')> {
    return await createSocketIoClientModuleBoundary(importOriginal, () => true);
}

/**
 * The UI Vitest setup registers this for every suite before any test file import,
 * so a consumer that loads the SDK statically (for example through the
 * `@happier-dev/sync-client` barrel) still reaches the boundary a suite installs
 * later. Until `installDisconnectedServerSocketBoundary` runs, the SDK stays real.
 */
export async function createDormantSocketIoClientBoundary(importOriginal: <T>() => Promise<T>): Promise<typeof import('socket.io-client')> {
    return await createSocketIoClientModuleBoundary(importOriginal, () => socketBoundary.installed);
}

async function createSocketIoClientModuleBoundary(
    importOriginal: <T>() => Promise<T>,
    isInstalled: () => boolean,
): Promise<typeof import('socket.io-client')> {
    const actual = await importOriginal<typeof import('socket.io-client')>();
    recordBoundaryImportOriginal(actual);
    const createSocket = (...args: Parameters<typeof actual.io>) => {
        if (socketBoundary.factory) return socketBoundary.factory(actual.io, ...args);
        const socket = actual.io(...args);
        if (!isInstalled()) return socket;
        // The SDK dials the endpoint root with a trailing slash; fixtures see the Home as configured.
        const homeUrl = typeof args[0] === 'string' ? resolveSocketIoBoundaryHomeUrl(args[0]) : args[0];
        if (typeof homeUrl === 'string') socketBoundary.initialScopes.set(socket, homeUrl);
        if (socketBoundary.realOrigins.size > 0 && typeof args[0] === 'string'
            && socketBoundary.realOrigins.has(new URL(args[0]).origin)) return socket;
        // Capture the physical transport principal before a fixture configures
        // SDK methods. A later Home must never become this socket's authority.
        const auth = socket.auth;
        const token: unknown = typeof auth === 'object' && auth !== null ? auth.token : undefined;
        const responderKey = typeof homeUrl === 'string' && typeof token === 'string'
            ? socketResponderKey(homeUrl, token) : null;
        let responder = responderKey ? socketBoundary.responders.get(responderKey) : undefined;
        // These replacements belong to this cold external transport for its
        // entire lifetime, including teardown after a test restores its spies.
        socket.connect = vi.fn<typeof socket.connect>(() => socket);
        // Keep real Socket packet/ACK state; stop Engine.IO packets at its transport boundary.
        socket.io._packet = vi.fn<typeof socket.io._packet>(() => undefined);
        // This cold SDK fixture never opens an Engine.IO connection or creates
        // namespace/ACK teardown state. Deliver the external disconnect event
        // through the real listeners; Sync and Account lifetime teardown stay real.
        socket.disconnect = vi.fn<typeof socket.disconnect>(() => {
            if (!socket.connected) return socket;
            socket.connected = false;
            for (const listener of socket.listeners('disconnect')) listener('io client disconnect');
            return socket;
        });
        (responder?.configure ?? socketBoundary.configure)?.(socket, typeof homeUrl === 'string' ? homeUrl : undefined);
        if (responderKey && responder) {
            let respond = socket.emitWithAck;
            const emitWithAck: typeof socket.emitWithAck = async (...emission) => {
                const current = socketBoundary.responders.get(responderKey);
                if (!current) throw new Error('Socket test responder retired for captured Home/auth principal');
                if (current !== responder) {
                    // The actual RPC pool may retain an idle socket across
                    // fixture replacement for this SAME endpoint/principal.
                    current.configure(socket, typeof homeUrl === 'string' ? homeUrl : undefined);
                    respond = socket.emitWithAck;
                    socket.emitWithAck = emitWithAck;
                    responder = current;
                }
                return await respond.apply(socket, emission);
            };
            socket.emitWithAck = emitWithAck;
        }
        return socket;
    };
    // Socket.IO publishes one callable namespace through io/connect/default in
    // both ESM and CommonJS. Keep every alias on this same transport boundary.
    const factory = Object.assign(createSocket, actual.io, { io: createSocket, connect: createSocket });
    return { ...actual, io: factory, connect: factory, default: factory };
}

/**
 * Keep the real Socket and Sync owners; only the external transport is replaced.
 *
 * Install only when requested: importing this harness through a barrel must not
 * replace another suite's Socket.IO boundary. The UI Vitest setup already
 * registers the dormant boundary before every test file import, so transport
 * owners imported statically reach it once this call activates it. A suite's own
 * `vi.mock('socket.io-client', …)` still replaces that registration.
 * An optional Home/auth scope owns one external responder. Matching retained
 * physical sockets resolve its replacement at request time; other principals
 * retain their own responder. Disposal never removes a later replacement.
 */
export function installDisconnectedServerSocketBoundary(configure?: ConfigureSocketBoundary, scope?: Readonly<{
    serverUrl: string;
    token: string;
}>): Readonly<{ dispose(): void }> {
    assertBoundaryImportOrder('installDisconnectedServerSocketBoundary', ['socket.io-client']);
    socketBoundary.installed = true;
    const responder = configure && scope ? Object.freeze({ configure }) : null;
    const key = scope ? socketResponderKey(scope.serverUrl, scope.token) : null;
    if (responder && key) socketBoundary.responders.set(key, responder);
    else socketBoundary.configure = configure;
    vi.doMock('socket.io-client', createSocketIoClientBoundary);
    return { dispose() {
        if (key && socketBoundary.responders.get(key) === responder) socketBoundary.responders.delete(key);
    } };
}

/** Serve every Socket.IO dial from a fixture's own stub sockets until disposed. */
export function installSocketIoClientFactoryBoundary(factory: SocketIoClientFactory): Readonly<{ dispose(): void }> {
    assertBoundaryImportOrder('installSocketIoClientFactoryBoundary', ['socket.io-client']);
    socketBoundary.factory = factory;
    vi.doMock('socket.io-client', createDormantSocketIoClientBoundary);
    return { dispose() {
        if (socketBoundary.factory === factory) socketBoundary.factory = undefined;
    } };
}

/**
 * A restored Home still answers its first settings, Machine and Session reads in the background. A fixture that
 * publishes its own store state waits for them, or one of those answers lands on top of it.
 */
export async function settleInitialHomeReadsForTest(): Promise<void> {
    const { sync } = await import('@/sync/sync');
    const queues = sync as unknown as Record<'settingsSync' | 'machinesSync' | 'sessionsSync', Pick<InvalidateSync, 'awaitQueue'>>;
    await Promise.all([queues.settingsSync, queues.machinesSync, queues.sessionsSync].map(queue => queue.awaitQueue()));
}

/** Apply a real Account lifetime before a test installs its domain data or fake clock. */
export async function restoreServerAccountForTest(params: Readonly<{
    serverUrl: string;
    /** Configure a saved Home before activation, including descriptor and carrier fixtures. */
    prepareHome?: (home: Readonly<{ id: string; serverUrl: string }>) => Promise<void>;
    /** Advertised Home identity, established before its Account lifetime starts. */
    serverIdentityId?: string;
    accountId?: string;
    /** Genuine synthetic credentials for tests exercising encrypted Account/Session owners. */
    credentials?: AuthCredentials;
    /** `credentials` were read from device storage at boot: restore them as stored, without writing or rolling back. */
    credentialsFromStorage?: true;
    /** Other saved Homes remain signed out in a single-Home boundary fixture. */
    credentialScope?: 'restored-home';
    /** Use the serialized switch, or let the caller start via the App's boot or sign-in entry. */
    activation?: 'switch' | 'deferred';
    /** `request` answers readiness probes too, so a test can take the whole Home down. */
    requestOwnsReachabilityProbes?: true;
    /** As at boot, the transport phase runs in the background and its failure keeps this lifetime. */
    retainFailedColdRestore?: true;
    /** Explicit external Homes that may receive captured cleanup after replacement. */
    additionalRequestOrigins?: readonly string[];
    /** Cold Socket SDK responder owned by this exact restored Home/auth principal. */
    configureSocket?: ConfigureSocketBoundary;
    /** Unclaimed domain routes return null and remain HTTP 404, not network failures. */
    request?: (...args: Parameters<NonNullable<Parameters<typeof import('@/utils/system/runtimeFetch').setRuntimeFetch>[0]>>) => Promise<Response | null>;
}>) {
    const savedIdentity = params.serverIdentityId;
    const request = params.request;
    if (savedIdentity) {
        params = { ...params, request: async (url, init) => {
            const answer = await request?.(url, init) ?? null;
            return new URL(String(url)).pathname === '/v1/features' ? await answerWithSavedIdentity(answer, savedIdentity) : answer;
        } };
    }
    // Match the app entry: the real implementation publishes the public Sync
    // singleton before connection restoration can hydrate or switch its Home.
    await import('@/sync/syncEngine');
    // Home-profile mutation itself uses the browser storage lock, before any
    // credential write or Account restoration can run.
    const webLocks = typeof globalThis.navigator?.locks?.request === 'function' ? null : installWebLockManagerMock();
    const { upsertServerProfileOnly, setActiveServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { setServerProfileIdentityForUrl, getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const { loadSyncSingletonForTests } = await import('./syncSingletonLoader');
    await loadSyncSingletonForTests();
    const { restoreConnectionToActiveServer, switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    // Restore is the app's cold Account lifecycle, not a switch over a prior Sync Account.
    if (params.activation !== 'switch') await disconnectActiveServerConnection();
    // Home activation may start readiness immediately; install its HTTP
    // boundary before activation rather than racing a real network request.
    const requestOrigins = new Set([params.serverUrl, ...(params.additionalRequestOrigins ?? [])].map(url => new URL(url).origin));
    const requestBoundary = createCompactSessionListFetchBoundary(async (url, init) => {
        const requestUrl = new URL(String(url));
        if (!requestOrigins.has(requestUrl.origin)) {
            throw new Error(`Unexpected test Home request origin: ${requestUrl.origin}`);
        }
        const probe = params.requestOwnsReachabilityProbes ? null : createServerAccountConnectionProbeHttpResponse(requestUrl.pathname);
        if (probe) return probe;
        const answer = await params.request?.(url, init);
        return (!answer || answer.status === 404 ? createEmptyActionAutomationIndexHttpResponse(requestUrl.pathname) : null) ?? answer ?? undefined;
    }, { preferExactSnapshot: true });
    currentRuntimeFetchBoundary = requestBoundary;
    setRuntimeFetch(requestBoundary);
    let home = await upsertServerProfileOnly({ serverUrl: params.serverUrl, name: 'Test Home' });
    if (params.serverIdentityId) {
        const identifiedHome = await setServerProfileIdentityForUrl(home.serverUrl, params.serverIdentityId);
        if (!identifiedHome) throw new Error('Test Home identity could not be established');
        home = identifiedHome;
    }
    await params.prepareHome?.(home);
    const credentials = params.credentials ?? { token: `e30.${Buffer.from(JSON.stringify({ sub: params.accountId ?? 'account-a' })).toString('base64url')}.signature` };
    const { canonicalizeServerUrl } = await import('@/sync/domains/server/url/serverUrlCanonical');
    const restoredHomeUrl = canonicalizeServerUrl(home.serverUrl);
    // Device SDK storage is the boundary; the actual credential owner decides
    // Home qualification, legacy migration and mutation lifetime before activation.
    const credentialWrite = params.credentialsFromStorage ? { rollback: async () => {} }
        : await TokenStorage.setCredentialsForServerUrlWithRollback(home.serverUrl, { serverId: params.serverIdentityId ?? home.id }, credentials);
    if (!credentialWrite) {
        webLocks?.restore();
        throw new Error('Test Home credentials could not be stored');
    }
    let restoredCredentials = credentials;
    let socketResponder: ReturnType<typeof installDisconnectedServerSocketBoundary> | null = null;
    try {
        await setActiveServer({ serverId: home.id });
        if (params.activation === undefined) {
            // Cold restore consumes the selected Home's prepared vault credential, as at app boot.
            const { Platform } = await import('react-native');
            const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
            const prepared = await resolveBootCredentials(Platform.OS);
            if (!prepared) throw new Error('Test Home has no prepared boot credentials');
            restoredCredentials = prepared;
        }
        if (params.configureSocket) {
            socketResponder = installDisconnectedServerSocketBoundary(params.configureSocket, { serverUrl: home.serverUrl, token: restoredCredentials.token });
        }
        if (params.activation === 'switch') await switchConnectionToActiveServer();
        else if (params.activation !== 'deferred') {
            if (params.retainFailedColdRestore) void restoreConnectionToActiveServer(restoredCredentials).catch(() => undefined);
            else await restoreConnectionToActiveServer(restoredCredentials);
        }
    } catch (error) {
        socketResponder?.dispose();
        if (currentRuntimeFetchBoundary === requestBoundary) {
            currentRuntimeFetchBoundary = undefined;
            resetRuntimeFetch();
        }
        await credentialWrite.rollback();
        webLocks?.restore();
        throw error;
    }
    // Restoration may adopt the Home's advertised portable identity. Return
    // the profile that owns the restored lifetime, rather than its pre-adoption alias.
    const restoredHome = getServerProfileById(getActiveServerSnapshot().serverId);
    if (!restoredHome || canonicalizeServerUrl(restoredHome.serverUrl) !== restoredHomeUrl) {
        socketResponder?.dispose();
        await credentialWrite.rollback();
        webLocks?.restore();
        throw new Error('Test Account restoration did not retain its Home');
    }
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    // Some callers deliberately serve no Profile route. Before Profile hydration
    // there is no content lifetime to capture, so the real connection generation
    // still fences disposal from a later activation of this same Home.
    const restoredGeneration = getActiveServerSnapshot().generation;
    return {
        home: restoredHome,
        serverId: getActiveServerSnapshot().serverId,
        credentials: restoredCredentials,
        async dispose() {
            try {
                if (currentRuntimeFetchBoundary === requestBoundary
                    && getActiveServerSnapshot().generation === restoredGeneration
                    && (!accountLifetime || accountLifetime.isCurrent())) {
                    await disconnectActiveServerConnection();
                }
            } finally {
                socketResponder?.dispose();
                if (currentRuntimeFetchBoundary === requestBoundary) {
                    currentRuntimeFetchBoundary = undefined;
                    resetRuntimeFetch();
                }
                try { await credentialWrite.rollback(); }
                finally { webLocks?.restore(); }
            }
        },
    };
}
