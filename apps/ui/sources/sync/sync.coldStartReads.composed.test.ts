import { afterEach, expect, it, vi } from 'vitest';
import { readStoredSessionMessages } from '@happier-dev/session-core/messages';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => {
    await disposeHome?.(); disposeHome = undefined;
    setSocketInitialCurrentnessBoundary(() => null);
});

it('shares Account facts during cold restore while preserving a fresh authority admission', async () => {
    const accountId = 'cold-start-reads';
    const counts = new Map<string, number>();
    // The Home pushes the same Account currentness over the socket that it serves over HTTP.
    setSocketInitialCurrentnessBoundary(() => createPlainAccountEncryptionCurrentnessFixture());
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://cold-start-reads.test', accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            counts.set(path, (counts.get(path) ?? 0) + 1);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('./syncEngine');
    await sync.awaitBootstrapForegroundAcquisition();
    // Foreground Settings admission owns its read; Authoring Memory no longer imports Settings.
    const settingsReads = counts.get('/v2/account/settings') ?? 0;
    expect(settingsReads).toBe(1);
    await sync.applyAuthoringMemoryDelta({});
    expect((counts.get('/v2/account/settings') ?? 0) - settingsReads).toBe(0);
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { fetchAccountEncryptionIdentity, fetchAccountEncryptionMode } = await import('@/sync/api/account/apiAccountEncryptionMode');
    const context = await captureLazyActionAccountContext(restored.serverId);
    try {
        const beforeBorrowers = counts.get('/v1/account/encryption/currentness') ?? 0;
        const identities = await Promise.all(Array.from({ length: 20 }, () => fetchAccountEncryptionIdentity(
            context.credentials, { request: context.request, usage: 'identity' })));
        expect(identities.every(identity => identity.mode === 'plain')).toBe(true);
        // The lazy context has not admitted its transport yet. Concurrent identity borrowers of this exact
        // request share one read, or none when the bootstrap's fresh currentness snapshot is adopted
        // (098a9a982ae); never one read per borrower.
        expect((counts.get('/v1/account/encryption/currentness') ?? 0) - beforeBorrowers).toBeLessThanOrEqual(1);
        const beforeAuthority = counts.get('/v1/account/encryption/currentness') ?? 0;
        await fetchAccountEncryptionIdentity(context.credentials, { request: context.request, usage: 'fresh-authority' });
        expect(counts.get('/v1/account/encryption/currentness')).toBe(beforeAuthority + 1);
        await context.resolveAccountMode();
        // The Home socket admits its currentness observation asynchronously after bootstrap; bound identity
        // reads borrow it only once it is admitted, which is the state this block asserts.
        const { readAccountEncryptionObservationBinding } = await import('@/sync/http/accountEncryptionObservationBinding');
        await vi.waitFor(() => expect(readAccountEncryptionObservationBinding(context.request, context.credentials)).not.toBeNull());
        const beforeBoundReads = {
            mode: counts.get('/v1/account/encryption') ?? 0,
            currentness: counts.get('/v1/account/encryption/currentness') ?? 0,
        };
        await Promise.all(Array.from({ length: 20 }, () => fetchAccountEncryptionMode(context.credentials, {
            request: context.request, usage: 'identity',
        })));
        expect({ mode: counts.get('/v1/account/encryption') ?? 0,
            currentness: counts.get('/v1/account/encryption/currentness') ?? 0 }).toEqual(beforeBoundReads);
    } finally { context.dispose(); }
});

it('reads the last-used Profile preference through the admitted Account identity, not a fresh authority point', async () => {
    const accountId = 'authoring-memory-identity';
    const currentnessPurposes: string[] = [];
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://authoring-memory-identity.test', accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') currentnessPurposes.push(String(new Headers(init?.headers).get('x-happier-request-origin')?.split(';')[3]));
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path.startsWith('/v1/account/authoring-memory/')) return Response.json({ status: 'absent' });
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('./syncEngine');
    await sync.awaitBootstrapForegroundAcquisition();
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { readAuthoringMemoryLastUsedProfileInContext } = await import('@/sync/api/account/apiAuthoringMemory');
    const context = await captureLazyActionAccountContext(restored.serverId);
    try {
        await context.resolveAccountMode();
        const before = currentnessPurposes.length;
        // A preference read discloses nothing new and gates no write: it asks for the admitted identity,
        // never for a fresh authority point.
        await expect(readAuthoringMemoryLastUsedProfileInContext(context)).resolves.toBeNull();
        expect(currentnessPurposes.slice(before)).not.toContain('fresh-authority');
    } finally { context.dispose(); }
});

it('hydrates Sessions over the connected Account socket through its admitted mode, and re-reads after transport loss or mode retirement', async () => {
    const accountId = 'socket-bound-hydration';
    const counts = new Map<string, number>();
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    let socket: import('socket.io-client').Socket | undefined;
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://socket-bound-hydration.test', accountId,
        configureSocket: current => { socket = current; configureConnectedServerSocketBoundary(current); },
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            counts.set(path, (counts.get(path) ?? 0) + 1);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            const session = /^\/v2\/sessions\/(socket-bound-[^/]+)$/.exec(path);
            if (session) return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({ id: session[1]! }) });
            const turns = /^\/v1\/sessions\/(socket-bound-[^/]+)\/turns$/.exec(path);
            if (turns) return Response.json({ v: 1, sessionId: turns[1]!, updatedAt: 1, turns: [] });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('./syncEngine');
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { invalidateAccountEncryptionModeCacheForChanges } = await import('@/sync/api/account/apiAccountEncryptionMode');
    await sync.awaitBootstrapForegroundAcquisition();
    const currentnessReads = () => counts.get('/v1/account/encryption/currentness') ?? 0;
    const hydrate = async (sessionId: string) => expect(await sync.ensureSessionVisibleForMessageRoute(sessionId, {
        serverId: restored.serverId, forceRefresh: true, hydrateMessages: false,
    })).toMatchObject({ kind: 'available' });
    // The connected Account socket holds the admitted, settled mode.
    await apiSocket.getAccountEncryptionObservationBinding(restored.credentials)!.read();
    const settled = currentnessReads();
    for (let index = 0; index < 10; index++) await hydrate(`socket-bound-${index}`);
    expect(currentnessReads() - settled).toBe(0);

    // A new socket configuration replaces the transport: its predecessor's mode is
    // never borrowed, and hydrations borrow the replacement once it settles.
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
    const replacedBinding = apiSocket.getAccountEncryptionObservationBinding(restored.credentials)!;
    const serverUrl = 'https://socket-bound-hydration.test';
    const beforeReplacementRead = currentnessReads();
    apiSocket.initialize({ endpoint: serverUrl, token: restored.credentials.token, credentials: restored.credentials,
        serverId: restored.serverId, generation: getActiveServerSnapshot().generation,
        request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId: restored.serverId, credentials: restored.credentials }),
        isCurrent: () => true }, null);
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    await waitForHomeGovernance(() => expect(apiSocket.getAccountEncryptionObservationBinding(restored.credentials)).not.toBeNull());
    const replacement = apiSocket.getAccountEncryptionObservationBinding(restored.credentials)!;
    expect(replacement).not.toBe(replacedBinding);
    expect(replacedBinding.isCurrent()).toBe(false);
    // Connecting admits the fresh observation before any hydration borrows it.
    await expect(replacement.read()).resolves.toMatchObject({ mode: 'plain' });
    expect(currentnessReads() - beforeReplacementRead).toBeGreaterThanOrEqual(1);
    const replacementSettled = currentnessReads();
    await hydrate('socket-bound-after-replacement');
    for (let index = 0; index < 3; index++) await hydrate(`socket-bound-replacement-${index}`);
    expect(currentnessReads() - replacementSettled).toBe(0);

    // A committed mode change retires the admitted mode: the next hydration re-reads.
    invalidateAccountEncryptionModeCacheForChanges([{ kind: 'account', entityId: 'self', hint: { encryptionMode: 'plain' } }],
        { serverId: restored.serverId });
    const retired = currentnessReads();
    await hydrate('socket-bound-after-retirement');
    expect(currentnessReads() - retired).toBe(1);

    // Transport loss withdraws the socket binding: no hydration borrows its mode,
    // and the next one admits a fresh read.
    const withdrawn = apiSocket.getAccountEncryptionObservationBinding(restored.credentials)!;
    socket!.connected = false;
    for (const listener of socket!.listeners('disconnect')) listener('transport close');
    expect(apiSocket.getAccountEncryptionObservationBinding(restored.credentials)).toBeNull();
    expect(withdrawn.peek()).toBeNull();
    const lost = currentnessReads();
    await hydrate('socket-bound-after-loss');
    expect(currentnessReads() - lost).toBeGreaterThanOrEqual(1);
});

it('starts a cold Session deep link\'s route read before core readiness and applies its first page once', async () => {
    const accountId = 'cold-session-deep-link';
    const sessionId = 'cold-deep-link-session';
    const sessionReads: string[] = [];
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { clearRouteAnchorSessionId, setRouteAnchorSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { storage } = await import('@/sync/domains/state/storage');
    const profile = createDeferred<void>();
    const page = { messages: [3, 2, 1].map(seq => ({
        id: `message-${seq}`, seq, localId: null, sidechainId: null,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Turn ${seq}` } } },
        createdAt: seq, updatedAt: seq,
    })), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null };
    const restoring = restoreServerAccountForTest({ serverUrl: 'https://cold-session-deep-link.test', accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') {
                await profile.promise;
                return Response.json({ ...profileDefaults, id: accountId });
            }
            if (path === '/v2/cursor') {
                // The workspace publishes the deep link's Session before core readiness admits its body.
                setRouteAnchorSessionId(sessionId, getActiveServerSnapshot().serverId);
                return Response.json({ cursor: 0, changesFloor: 0 });
            }
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/sessions/read-batch') {
                const batch = JSON.parse(String(init?.body));
                if (batch.includeSnapshot && batch.sessionIds.length === 1 && batch.sessionIds[0] === sessionId) {
                    const transcript = url.searchParams.get('initialTranscript') === 'main';
                    sessionReads.push(`${batch.includeTurns ? 'snapshot with turns' : 'snapshot without turns'} and ${transcript ? 'main' : 'no transcript'}`);
                    return Response.json({ results: [{
                        sessionId,
                        detail: { status: 200, body: { session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 3 }) } },
                        ...(batch.includeTurns ? { turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } } } : {}),
                        ...(transcript ? { messages: { status: 200, body: page } } : {}),
                    }] });
                }
            }
            if (path === `/v1/sessions/${sessionId}/messages`) {
                sessionReads.push('standalone first page');
                return Response.json(page);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    try {
        await waitForHomeGovernance(() => expect(sessionReads.length).toBeGreaterThan(0));
        expect(sessionReads).toEqual(['snapshot with turns and main']);
        await waitForHomeGovernance(() => expect(storage.getState().sessionMessages[sessionId]?.isLoaded).toBe(true));
        // Core readiness still waits on the held Profile: the route read ran beside it.
        expect(storage.getState().isDataReady).toBe(false);
        profile.resolve();
        const restored = await restoring;
        disposeHome = restored.dispose;
        const { sync } = await import('./syncEngine');
        await sync.awaitBootstrapForegroundAcquisition();
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        // The destination body's read and the view's visibility find the Session and its transcript in place.
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: restored.serverId, includeTurnsProjection: true,
        })).resolves.toMatchObject({ kind: 'available' });
        sync.onSessionVisible(sessionId);
        await sync.awaitBootstrapForegroundAcquisition();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(sessionReads).toEqual(['snapshot with turns and main']);
        expect(storage.getState().sessionMessages[sessionId]?.messageIdsOldestFirst).toHaveLength(3);
    } finally {
        profile.resolve();
        clearRouteAnchorSessionId(sessionId);
        disposeHome ??= (await restoring).dispose;
    }
});

it('catches up when the staged route batch carries a transcript from before reconnect', async () => {
    const accountId = 'staged-transcript-reconnect';
    const sessionId = 'staged-transcript-session';
    const serverUrl = 'https://staged-transcript-reconnect.test';
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { markSessionSurfaceHidden, markSessionSurfaceVisible } = await import('@/sync/domains/session/sessionSurfaceVisibility');
    const { storage } = await import('@/sync/domains/state/storage');
    const { invalidateServerReachabilitySupervisor } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    const { sync } = await import('./syncEngine');
    const batchStarted = createDeferred<{ transcript: string | null; includeTurns: boolean }>();
    const batchRelease = createDeferred<void>();
    const transcriptReads: Array<string | null> = [];
    const sockets: import('socket.io-client').Socket[] = [];
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 20 });
    const message = (seq: number) => ({
        id: `m${seq}`, seq, localId: null, sidechainId: null, createdAt: seq, updatedAt: seq,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `reply ${seq}` } } },
    });
    const page = (seqs: number[]) => ({
        messages: seqs.map(message), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
    });
    let serverSeq = 20;
    setSocketInitialCurrentnessBoundary(() => createPlainAccountEncryptionCurrentnessFixture());
    const restored = await restoreServerAccountForTest({ serverUrl, accountId,
        configureSocket: socket => { sockets.push(socket); configureConnectedServerSocketBoundary(socket); },
        request: async (input, init) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/sessions/read-batch') {
                const batch = JSON.parse(String(init?.body));
                if (batch.includeSnapshot && batch.sessionIds.length === 1 && batch.sessionIds[0] === sessionId) {
                    const snapshot = page([serverSeq]);
                    batchStarted.resolve({
                        transcript: url.searchParams.get('initialTranscript'), includeTurns: batch.includeTurns === true,
                    });
                    await batchRelease.promise;
                    return Response.json({ results: [{
                        sessionId,
                        detail: { status: 200, body: { session } },
                        turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } },
                        messages: { status: 200, body: snapshot },
                    }] });
                }
            }
            if (path === `/v1/sessions/${sessionId}/messages`) {
                const after = url.searchParams.get('afterSeq');
                transcriptReads.push(after);
                return Response.json(page(Number(after) < serverSeq ? [serverSeq] : []));
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    await sync.awaitBootstrapForegroundAcquisition();
    await waitForHomeGovernance(() => expect(storage.getState().socketStatus).toBe('connected'));

    try {
        const opening = sync.ensureSessionVisibleForMessageRoute(sessionId, {
            serverId: restored.serverId, includeTurnsProjection: true, awaitMessageHydration: true,
        });
        await expect(batchStarted.promise).resolves.toEqual({ transcript: 'main', includeTurns: true });
        const socket = sockets.findLast(candidate => candidate.connected
            && candidate.auth && 'clientPurpose' in candidate.auth && candidate.auth.clientPurpose === 'sync');
        if (!socket) throw new Error('Expected a connected Home socket');
        const disconnectedAt = Date.now() - 1000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(disconnectedAt);
        try {
            socket.connected = false;
            socket.emitReserved('disconnect', 'transport close');
        } finally {
            clock.mockRestore();
        }
        await invalidateServerReachabilitySupervisor({ serverUrl, token: restored.credentials.token });
        await waitForHomeGovernance(() => expect(storage.getState().socketStatus).toBe('connected'));
        serverSeq = 21;
        batchRelease.resolve();
        await expect(opening).resolves.toMatchObject({ kind: 'available' });
        expect(transcriptReads).toEqual([]);
        expect(storage.getState().sessions[sessionId].seq).toBe(20);
        expect(readStoredSessionMessages(storage.getState(), sessionId))
            .toEqual([expect.objectContaining({ realID: 'm20', seq: 20 })]);

        markSessionSurfaceVisible(sessionId, restored.serverId);
        sync.onSessionVisible(sessionId);
        await sync.refreshSessionMessages(sessionId);
        expect(transcriptReads).toEqual(['20']);
        expect(readStoredSessionMessages(storage.getState(), sessionId)).toEqual([
            expect.objectContaining({ realID: 'm20', seq: 20 }),
            expect.objectContaining({ realID: 'm21', seq: 21, text: 'reply 21' }),
        ]);
        await sync.refreshSessionMessages(sessionId);
        expect(transcriptReads).toEqual(['20']);
    } finally {
        batchRelease.resolve();
        markSessionSurfaceHidden(sessionId, restored.serverId);
    }
}, 60_000);
