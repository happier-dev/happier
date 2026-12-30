import 'fake-indexeddb/auto';
import { readFile } from 'node:fs/promises';
import { createServer, type RequestListener, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type ServerOptions } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { buildAccountIdentitiesChangeV1, CHANGES_AFTER_CURSOR_HTTP_HEADER, ChangesResponseSchema } from '@happier-dev/protocol/changes';
import { Server } from 'socket.io';
import { expect, it, vi } from 'vitest';
import { createEphemeralTlsServerFixture } from '../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const accountId = 'carrier-reconnect-account';
const serverIdentityId = 'srv_carrier_reconnect';

function answerChanges(response: ServerResponse, after: number, cursor: number) {
    response.writeHead(200, { 'content-type': 'application/json', [CHANGES_AFTER_CURSOR_HTTP_HEADER]: String(after) });
    response.end(JSON.stringify(ChangesResponseSchema.parse({
        changes: after < cursor ? [{ cursor, ...buildAccountIdentitiesChangeV1(), changedAt: cursor }] : [],
        nextCursor: cursor,
    })));
}

async function listen(tls?: ServerOptions) {
    let cursor = 0;
    let firstName = 'Initial';
    let pending: ReturnType<typeof createDeferred<{ response: ServerResponse; after: number }>> | undefined;
    const reads: number[] = [];
    const reply: RequestListener = (request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/v2/changes') {
            const after = Number(request.headers[CHANGES_AFTER_CURSOR_HTTP_HEADER] ?? url.searchParams.get('after'));
            reads.push(after);
            if (pending) {
                pending.resolve({ response, after });
                pending = undefined;
            } else answerChanges(response, after, cursor);
            return;
        }
        const payload = url.pathname === '/v1/account/profile'
            ? AccountProfileSchema.parse({ id: accountId, firstName })
            : { ok: true };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
    };
    const http = tls ? createHttpsServer(tls, reply) : createServer(reply);
    const sockets = new Server(http, { path: '/v1/updates' });
    sockets.on('connection', socket => {
        socket.on('ping', acknowledge => acknowledge({ ok: true }));
        socket.on('session-consumption-replace', (declaration, acknowledge) => acknowledge({ ok: true, ...declaration }));
        socket.on('session-human-presence:visible-replace', (_declaration, acknowledge) => acknowledge({ ok: true, v: 1 }));
    });
    await new Promise<void>((resolve, reject) => http.once('error', reject).listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
    return {
        origin: `${tls ? 'https' : 'http'}://127.0.0.1:${address.port}`,
        peers: sockets.sockets.sockets,
        reads,
        holdChanges() {
            pending = createDeferred();
            return pending.promise;
        },
        update(nextName: string, nextCursor: number) { firstName = nextName; cursor = nextCursor; },
        async close() { http.closeAllConnections(); await sockets.close(); },
    };
}

it.each([false, true])('catches up from the admitted HTTPS replacement after native Iroh (pending read %s)', async (heldRead) => {
    const tls = await createEphemeralTlsServerFixture();
    const previousCertificates = getCACertificates();
    const cleanup: Array<() => Promise<void>> = [];
    try {
        const [key, cert, ca] = await Promise.all([
            readFile(tls.privateKeyPath), readFile(tls.leafCertificatePath), readFile(tls.caCertificatePath, 'utf8'),
        ]);
        setDefaultCACertificates([...previousCertificates, ca]);
        const standard = await listen({ key, cert });
        cleanup.push(standard.close);
        const native = await listen();
        cleanup.push(native.close);
        const home = await restoreServerAccountForTest({
            serverUrl: standard.origin, serverIdentityId, accountId,
            additionalRequestOrigins: [native.origin], requestOwnsReachabilityProbes: true,
            request: async (input, init) => {
                const { pathname } = new URL(String(input));
                if (['/v2/changes', '/v1/account/profile', '/v1/auth/ping', '/health'].includes(pathname)) return fetch(input, init);
                if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                    return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }));
                }
                if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                return createEmptyAccountBootstrapHttpResponse(pathname, init);
            },
        });
        cleanup.push(home.dispose);
        const { sync, syncSwitchServer } = await import('@/sync/syncEngine');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { storage } = await import('@/sync/domains/state/storage');
        const runtime = await import('@/sync/domains/server/serverRuntime');
        const target = runtime.captureActiveServerRuntimeTarget();
        const initialFocus = runtime.getActiveServerSnapshot();
        const publishCarrier = (carrier: 'iroh' | 'https', runtimeOrigin: string) => {
            expect(runtime.publishActiveServerRuntimeOrigin({ target, leaseId: carrier, carrier, runtimeOrigin })).toBe(true);
            expect(runtime.getActiveServerSnapshot()).toMatchObject({
                serverId: target.serverId, serverUrl: initialFocus.serverUrl, generation: initialFocus.generation, carrier, runtimeOrigin,
            });
            expect(runtime.getActiveServerHomeCarrier()).toBeNull();
        };
        publishCarrier('iroh', native.origin);
        // Enter the real Sync Account transport after native acquisition. The
        // native byte tunnel is represented by its real loopback HTTP listener.
        await syncSwitchServer(home.credentials, { ...runtime.getActiveServerSnapshot(), homeCarrier: null });
        const nativePeer = await vi.waitFor(() => {
            const socket = native.peers.get(apiSocket.getSocketId());
            expect(socket).toBeDefined();
            return socket!;
        }, { timeout: 10_000 });
        const publishChanges = (sequence: number) => nativePeer.emit('update', {
            id: `carrier-catchup-${sequence}`, seq: sequence, createdAt: sequence,
            body: { t: 'account-change' },
        });
        native.update('Native control', 1);
        publishChanges(1);
        await vi.waitFor(() => {
            expect(native.reads).toContain(0);
            expect(storage.getState().profile).toMatchObject({ id: accountId, firstName: 'Native control' });
            expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(1);
        });

        let oldPage: Awaited<ReturnType<typeof native.holdChanges>> | undefined;
        if (heldRead) {
            const awaiting = native.holdChanges();
            publishChanges(2);
            oldPage = await awaiting;
            expect(oldPage.after).toBe(1);
        }
        standard.update('HTTPS caught up', 2);
        standard.reads.length = 0;
        // The live publisher replaces the transport at the same Home and generation.
        publishCarrier('https', standard.origin);
        await vi.waitFor(() => {
            expect(standard.peers.has(apiSocket.getSocketId())).toBe(true);
            expect(storage.getState().socketStatus).toBe('connected');
        }, { timeout: 10_000 });
        if (oldPage) answerChanges(oldPage.response, oldPage.after, 99);
        // No update frame, focus switch or manual retry is sent to the HTTPS socket.
        await vi.waitFor(() => {
            expect(standard.reads).toContain(1);
            expect(storage.getState().profile).toMatchObject({ id: accountId, firstName: 'HTTPS caught up' });
            expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(2);
        }, { timeout: 4_000 });
        expect(standard.reads.every(cursor => cursor <= 2)).toBe(true);
    } finally {
        for (const close of cleanup.reverse()) await close();
        setDefaultCACertificates(previousCertificates);
        await tls.cleanup();
    }
});
