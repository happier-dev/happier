import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';

import { answerDesktopHttpFetch, createDesktopHostInternals, desktopHttpFrame } from '@/dev/testkit/harness/desktopHttpHost';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import type { AuthCredentials } from '@/auth/storage/authCredentials';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';

const TAURI_INTERNALS_KEY = '__TAURI_INTERNALS__';

function setTauriInternals(value: unknown): void {
    if (value === undefined) {
        delete (globalThis as Record<string, unknown>)[TAURI_INTERNALS_KEY];
        return;
    }
    (globalThis as Record<string, unknown>)[TAURI_INTERNALS_KEY] = value;
}

afterEach(() => {
    setTauriInternals(undefined);
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.clearAllMocks();
    vi.doUnmock('expo/fetch');
    vi.doUnmock('react-native');
});

describe('runtimeFetch', () => {
    it('admits reads after native pool retirement without reissuing an outstanding write', async () => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const retirement = createDeferred<void>();
        const outstandingWrite = createDeferred<Response>();
        const operations: string[] = [];
        const nativeFetch = vi.fn((_url: string, init?: RequestInit) => {
            operations.push(init?.method ?? 'GET');
            return init?.method === 'POST' ? outstandingWrite.promise : Promise.resolve(new Response('fresh'));
        });
        vi.doMock('expo/fetch', () => ({ fetch: nativeFetch }));
        const uninstall = installOptionalNativeModuleForTests('ExpoFetchModule', {
            retireConnections: () => { operations.push('retire'); return retirement.promise; },
        });
        try {
            const { runtimeFetch, retireNativeRuntimeFetchConnections } = await import('./runtimeFetch');
            const write = runtimeFetch('https://home.example.test/write', { method: 'POST' });
            await vi.waitFor(() => expect(operations).toEqual(['POST']));
            retireNativeRuntimeFetchConnections();
            retireNativeRuntimeFetchConnections();
            const read = runtimeFetch('https://home.example.test/read');
            const controller = new AbortController();
            const cancelled = runtimeFetch('https://home.example.test/cancelled', { signal: controller.signal });
            const settled = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
            await vi.waitFor(() => expect(operations).toEqual(['POST', 'retire']));
            controller.abort();
            await settled;
            outstandingWrite.resolve(new Response(null, { status: 201 }));
            expect((await write).status).toBe(201);
            retirement.resolve();
            expect(await (await read).text()).toBe('fresh');
            expect(operations).toEqual(['POST', 'retire', 'GET']);
        } finally {
            retirement.resolve();
            outstandingWrite.resolve(new Response(null, { status: 201 }));
            uninstall();
        }
    });

    describe('override cleanup', () => {
        let retainedFetch: typeof import('./runtimeFetch').runtimeFetch;

        afterAll(async () => {
            vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
            try {
                expect((await retainedFetch('https://example.test')).status).toBe(204);
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it('clears the override from retained imports after invalidating the module cache', async () => {
            const { runtimeFetch, setRuntimeFetch } = await import('./runtimeFetch');
            retainedFetch = runtimeFetch;
            setRuntimeFetch(async () => new Response(null, { status: 201 }));
            expect((await runtimeFetch('https://example.test')).status).toBe(201);
            vi.resetModules();
        });
    });

    it.each(['ready', 'cancelled'] as const)('acknowledges server issuance only when the selected runtime fetch is invoked (%s)', async (outcome) => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const retirement = createDeferred<void>();
        const response = createDeferred<Response>();
        const events: string[] = [];
        const nativeFetch = vi.fn(() => { events.push('fetch'); return response.promise; });
        const loadNativeFetch = vi.fn(() => ({ fetch: nativeFetch }));
        vi.doMock('expo/fetch', loadNativeFetch);
        const retireConnections = vi.fn(() => retirement.promise);
        const uninstall = installOptionalNativeModuleForTests('ExpoFetchModule', { retireConnections });
        let settlement;
        try {
            const { retireNativeRuntimeFetchConnections } = await import('./runtimeFetch');
            const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
            retireNativeRuntimeFetchConnections();
            await vi.waitFor(() => expect(retireConnections).toHaveBeenCalledTimes(1));
            const request = createServerFetchAtEndpoint({ endpointUrl: `https://${outcome}.issue.example.test`, credentials: null });
            const controller = new AbortController();
            const issued = vi.fn(() => { events.push('issued'); });
            const operation = request('/v2/usage/query-batch', { method: 'POST', signal: controller.signal }, {
                includeAuth: false, retry: 'none', onIssued: issued,
            });
            settlement = operation.then(value => ({ value }), error => ({ error }));
            await vi.waitFor(() => expect(loadNativeFetch).toHaveBeenCalledTimes(1));
            expect(events).toEqual([]);
            if (outcome === 'cancelled') controller.abort();
            retirement.resolve();
            if (outcome === 'cancelled') {
                expect(await settlement).toMatchObject({ error: { name: 'AbortError' } });
                expect(events).toEqual([]);
            } else {
                await vi.waitFor(() => expect(events).toEqual(['issued', 'fetch']));
                response.resolve(new Response(null, { status: 200 }));
                expect(await settlement).toMatchObject({ value: { status: 200 } });
                expect(events).toEqual(['issued', 'fetch']);
            }
        } finally {
            retirement.resolve();
            response.resolve(new Response(null, { status: 200 }));
            await settlement;
            uninstall();
        }
    });

    it.each(['renewed', 'replaced'] as const)('uses the admitted iOS credential when native fetch finishes loading (%s)', async (outcome) => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const loading = createDeferred<void>();
        const releaseAdapter = createDeferred<void>();
        const launch = { token: createAccountTokenForTests('native-account', { currentAccount: true, signInId: 'native-sign-in' }) };
        const successor = { token: createAccountTokenForTests('native-account', { currentAccount: true, signInId: 'native-sign-in',
            expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60 }) };
        let current: AuthCredentials | null = launch;
        const endpoint = 'https://native-credential-home.example.test';
        const other = 'https://native-redirect.example.test';
        const requests: Array<{ path: string; bearer: 'launch' | 'successor' | 'absent' | 'other' }> = [];
        vi.doMock('expo/fetch', async () => {
            loading.resolve();
            await releaseAdapter.promise;
            return { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = new URL(input instanceof Request ? input.url : String(input));
                const authorization = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('authorization');
                const bearer = authorization === `Bearer ${launch.token}` ? 'launch'
                    : authorization === `Bearer ${successor.token}` ? 'successor'
                    : authorization === null ? 'absent' : 'other';
                requests.push({ path: url.pathname, bearer });
                if (url.pathname === '/v2/changes') return new Response(null, { status: 307, headers: { location: `${other}/redirect` } });
                if (url.pathname === '/redirect') return new Response(null, { status: 307, headers: { location: `${endpoint}/finish` } });
                return new Response(null, { status: 204 });
            } };
        });
        const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
        const lifetime = new AbortController();
        const request = createServerFetchAtEndpoint({ endpointUrl: endpoint, credentials: launch,
            readCurrentCredentials: () => current, isCurrent: () => current !== null, signal: lifetime.signal });
        let issued = 0;
        const operation = request('/v2/changes', { headers: { Authorization: `Bearer ${launch.token}` } }, {
            includeAuth: false, retry: 'none', onIssued: () => { issued += 1; },
        });
        const settlement = operation.then(value => ({ value }), error => ({ error }));
        try {
            await loading.promise;
            expect(issued).toBe(0);
            expect(requests).toEqual([]);
            // The prepared transport publishes a retained sign-in, or retires the captured Account.
            current = outcome === 'renewed' ? successor : null;
            if (outcome === 'replaced') lifetime.abort('credentials-changed');
            releaseAdapter.resolve();
            if (outcome === 'replaced') {
                expect(await settlement).toMatchObject({ error: { name: 'StaleServerGenerationError' } });
                expect(issued).toBe(0);
                expect(requests).toEqual([]);
                return;
            }
            expect(await settlement).toMatchObject({ value: { status: 204 } });
            expect(issued).toBe(1);
            expect(requests).toEqual([
                { path: '/v2/changes', bearer: 'successor' },
                { path: '/redirect', bearer: 'absent' },
                { path: '/finish', bearer: 'absent' },
            ]);
        } finally {
            releaseAdapter.resolve();
            await settlement;
        }
    });

    it('sends the published iOS credential after retiring the pool that finished the refresh', async () => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const refreshIssued = createDeferred<void>();
        const refreshResponse = createDeferred<Response>();
        const retirementStarted = createDeferred<void>();
        const retirement = createDeferred<void>();
        const serverUrl = 'https://native-retirement-home.example.test';
        const serverId = 'srv_native_retirement_home';
        const scope = { currentAccount: true, signInId: 'native-retirement-sign-in' } as const;
        const launch = { token: createAccountTokenForTests('native-retirement-account', scope),
            refreshCredential: 'hpr1.native-retirement-sign-in.' + 'A'.repeat(43) };
        const successor = { token: createAccountTokenForTests('native-retirement-account',
            { ...scope, expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60 }),
            refreshCredential: 'hpr1.native-retirement-sign-in.' + 'B'.repeat(43) };
        let published: AuthCredentials | null = launch;
        const requests: string[] = [];
        vi.doMock('expo/fetch', () => ({ fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                requests.push('refresh');
                refreshIssued.resolve();
                return refreshResponse.promise;
            }
            const authorization = new Headers(init?.headers).get('authorization');
            requests.push(authorization === `Bearer ${successor.token}` ? 'successor' : 'wrong bearer');
            return new Response(null, { status: 204 });
        } }));
        const uninstall = installOptionalNativeModuleForTests('ExpoFetchModule', {
            retireConnections: () => { retirementStarted.resolve(); return retirement.promise; },
        });
        const { TokenStorage, subscribeHomeCredentialMutations } = await import('@/auth/storage/tokenStorage');
        const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
        const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
        const { retireNativeRuntimeFetchConnections } = await import('./runtimeFetch');
        const unsubscribe = subscribeHomeCredentialMutations(event => {
            if (event.kind === 'credentials_set' && event.serverId === serverId && event.previousCredentials?.token === launch.token) {
                published = event.credentials ?? null;
            }
        });
        const endpointRequest = createServerFetchAtEndpoint({ endpointUrl: serverUrl, credentials: launch,
            readCurrentCredentials: () => published });
        let refresh: ReturnType<typeof refreshStoredCredentialsForServer> | undefined;
        let pending: Promise<Response> | undefined;
        try {
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, launch)).toBe(true);
            refresh = refreshStoredCredentialsForServer({ serverUrl, serverId, credentials: launch, force: true });
            void refresh.catch(() => undefined);
            await Promise.race([refreshIssued.promise, refresh]);
            expect(requests).toEqual(['refresh']);
            retireNativeRuntimeFetchConnections();
            await retirementStarted.promise;
            pending = endpointRequest('/v2/changes', undefined, { retry: 'none' });
            void pending.catch(() => undefined);
            refreshResponse.resolve(Response.json(successor));
            expect((await refresh)?.token === successor.token).toBe(true);
            expect(published?.token === successor.token).toBe(true);
            expect(requests).toEqual(['refresh']);
            retirement.resolve();
            await expect(pending).resolves.toMatchObject({ status: 204 });
            expect(requests).toEqual(['refresh', 'successor']);
        } finally {
            refreshResponse.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }));
            retirement.resolve();
            await Promise.allSettled([refresh, pending]);
            unsubscribe();
            uninstall();
            await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
        }
    });

    it('sends one readiness ping with the applied iOS bearer after retiring the pool', async () => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const loading = createDeferred<void>();
        const releaseAdapter = createDeferred<void>();
        const retirementStarted = createDeferred<void>();
        const retirement = createDeferred<void>();
        const serverUrl = 'https://native-readiness-home.example.test';
        const launch = 'the admitted synthetic bearer';
        const successor = 'the renewed synthetic bearer';
        let current = launch;
        const observed: Array<'launch' | 'successor' | 'unexpected'> = [];
        vi.doMock('expo/fetch', async () => {
            loading.resolve();
            await releaseAdapter.promise;
            return { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
                const authorization = new Headers(init?.headers).get('authorization');
                const bearer = authorization === `Bearer ${launch}` ? 'launch'
                    : authorization === `Bearer ${successor}` ? 'successor' : 'unexpected';
                observed.push(bearer);
                return new URL(String(input)).pathname === '/v1/auth/ping' && bearer === 'successor'
                    ? Response.json({ ok: true }) : Response.json({ error: 'invalid_token' }, { status: 401 });
            } };
        });
        const uninstall = installOptionalNativeModuleForTests('ExpoFetchModule', {
            retireConnections: () => { retirementStarted.resolve(); return retirement.promise; },
        });
        const { retireNativeRuntimeFetchConnections } = await import('./runtimeFetch');
        const { peekServerReachabilityState, resetServerReachabilitySupervisors, startServerReachabilitySupervisor } =
            await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { probeAuthenticatedServerAuthPingEndpoint } = await import('@/sync/api/capabilities/probeAuthenticatedServerAuthPingEndpoint');
        let applying: Promise<void> | undefined;
        try {
            retireNativeRuntimeFetchConnections();
            await retirementStarted.promise;
            applying = startServerReachabilitySupervisor({ serverUrl, token: launch, readToken: () => current });
            const prepared = applying.then(() => { throw new Error('The supervisor settled before its native ping'); });
            await Promise.race([loading.promise, prepared]);
            releaseAdapter.resolve();
            expect(observed).toEqual([]);

            current = successor;
            retirement.resolve();
            await applying;
            expect(peekServerReachabilityState(serverUrl, launch)?.phase).toBe('online');
            expect(observed).toEqual(['successor']);

            const fixed = await probeAuthenticatedServerAuthPingEndpoint({ endpoint: serverUrl, token: launch });
            expect(fixed).toMatchObject({ status: 'auth_failed', statusCode: 401 });
            expect(observed).toEqual(['successor', 'launch']);
        } finally {
            retirement.resolve();
            releaseAdapter.resolve();
            await applying?.catch(() => undefined);
            await resetServerReachabilitySupervisors();
            uninstall();
        }
    });

    it.each(['prepared', 'issued'] as const)('rejects a write for a retired iOS origin (%s)', async (phase) => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const loading = createDeferred<void>();
        const releaseAdapter = createDeferred<void>();
        const handedOff = createDeferred<void>();
        const reply = createDeferred<Response>();
        const oldOrigin = 'http://127.0.0.1:31001';
        const newOrigin = 'http://127.0.0.1:31002';
        let selectedOrigin = oldOrigin;
        let current = { token: 'synthetic-incumbent' };
        const destinations: string[] = [];
        vi.doMock('expo/fetch', async () => {
            loading.resolve();
            await releaseAdapter.promise;
            return { fetch: async (input: RequestInfo | URL) => {
                const url = new URL(String(input));
                destinations.push(url.origin === oldOrigin ? 'old' : url.origin === newOrigin ? 'new' : 'unexpected');
                handedOff.resolve();
                return reply.promise;
            } };
        });
        const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
        const request = createServerFetchAtEndpoint({
            endpointUrl: 'https://native-replaced-origin.example.test',
            runtimeOrigin: oldOrigin,
            credentials: current,
            readCurrentCredentials: () => current,
            isCurrent: () => selectedOrigin === oldOrigin,
        });
        let issued = 0;
        const operation = request('/v2/usage/query-batch', { method: 'POST' }, {
            retry: 'none', onIssued: () => { issued += 1; },
        });
        const settlement = operation.then(value => ({ value }), error => ({ error }));
        try {
            await Promise.race([loading.promise, settlement]);
            if (phase === 'issued') {
                releaseAdapter.resolve();
                await Promise.race([handedOff.promise, settlement]);
                expect(destinations).toEqual(['old']);
            }
            selectedOrigin = newOrigin;
            current = { token: 'synthetic-successor' };
            releaseAdapter.resolve();
            reply.resolve(new Response(null, { status: 204 }));
            expect(await settlement).toMatchObject({ error: { name: 'StaleServerGenerationError' } });
            expect(issued).toBe(phase === 'issued' ? 1 : 0);
            expect(destinations).toEqual(phase === 'issued' ? ['old'] : []);
        } finally {
            reply.resolve(new Response(null, { status: 204 }));
            releaseAdapter.resolve();
            await settlement;
        }
    });

    it('sends readiness only to the iOS origin selected while the retired pool was held', async () => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const loading = createDeferred<void>();
        const releaseAdapter = createDeferred<void>();
        const retirementStarted = createDeferred<void>();
        const retirement = createDeferred<void>();
        const replacementReadiness = createDeferred<void>();
        const serverUrl = 'https://native-replaced-ping.example.test';
        const oldOrigin = 'http://127.0.0.1:31003';
        const newOrigin = 'http://127.0.0.1:31004';
        const token = 'synthetic-incumbent';
        const successor = 'synthetic-successor';
        let current = token;
        const requests: string[] = [];
        vi.doMock('expo/fetch', async () => {
            loading.resolve();
            await releaseAdapter.promise;
            return { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = new URL(String(input));
                const bearer = new Headers(init?.headers).get('authorization');
                requests.push(url.pathname !== '/v1/auth/ping' ? 'unexpected'
                    : url.origin === newOrigin && bearer === `Bearer ${successor}` ? 'new'
                    : url.origin === oldOrigin ? 'old' : 'unexpected');
                return Response.json({ ok: true });
            } };
        });
        const uninstall = installOptionalNativeModuleForTests('ExpoFetchModule', {
            retireConnections: () => { retirementStarted.resolve(); return retirement.promise; },
        });
        const { retireNativeRuntimeFetchConnections } = await import('./runtimeFetch');
        const { peekServerReachabilityState, resetServerReachabilitySupervisors, startServerReachabilitySupervisor } =
            await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        let initial: Promise<void> | undefined;
        let replacement: Promise<void> | undefined;
        let observedInitialBearer = false;
        const readToken = () => {
            if (observedInitialBearer) replacementReadiness.resolve();
            observedInitialBearer = true;
            return current;
        };
        try {
            retireNativeRuntimeFetchConnections();
            await retirementStarted.promise;
            initial = startServerReachabilitySupervisor({ serverUrl, token, readToken, runtimeOrigin: oldOrigin });
            await Promise.race([loading.promise, initial]);
            expect(requests).toEqual([]);
            replacement = startServerReachabilitySupervisor({ serverUrl, token, readToken, runtimeOrigin: newOrigin });
            await Promise.race([replacementReadiness.promise, replacement]);
            current = successor;
            releaseAdapter.resolve();
            retirement.resolve();
            await Promise.all([initial, replacement]);
            expect(peekServerReachabilityState(serverUrl, token)?.phase).toBe('online');
            expect(requests).toEqual(['new']);
        } finally {
            releaseAdapter.resolve();
            retirement.resolve();
            await Promise.allSettled([initial, replacement]);
            await resetServerReachabilitySupervisors();
            uninstall();
        }
    });

    it('retires the iOS readiness destination in the turn that publishes its replacement', async () => {
        vi.doMock('react-native', async () => (
            await import('@/dev/testkit/mocks/reactNative')
        ).createReactNativeNativeMock({ platformOS: 'ios' }));
        const serverUrl = 'https://native-publish-order.example.test';
        const oldOrigin = 'http://127.0.0.1:31005';
        const newOrigin = 'http://127.0.0.1:31006';
        const token = 'publish-order-incumbent';
        const successor = 'publish-order-successor';
        let current = token;
        const readToken = () => current;
        const requests: string[] = [];
        const replacementSelected = createDeferred<void>();
        const { peekServerReachabilityState, resetServerReachabilitySupervisors, startServerReachabilitySupervisor } =
            await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        let replacement: Promise<void> | undefined;
        let selectionQueued = false;
        const nativeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            const authorization = new Headers(init?.headers).get('authorization');
            requests.push(url.pathname !== '/v1/auth/ping' ? 'unexpected'
                : url.origin === oldOrigin ? 'retired'
                : url.origin === newOrigin && authorization === `Bearer ${successor}` ? 'replacement' : 'unexpected');
            return Response.json({ ok: true });
        };
        vi.doMock('expo/fetch', () => ({
            get fetch() {
                if (!selectionQueued) {
                    selectionQueued = true;
                    // Adapter resolution is about to queue the old request's issue continuation.
                    // Publish in the next turn before that continuation, without awaiting a re-probe.
                    queueMicrotask(() => {
                        current = successor;
                        replacement = startServerReachabilitySupervisor({ serverUrl, token, readToken, runtimeOrigin: newOrigin });
                        replacementSelected.resolve();
                    });
                }
                return nativeFetch;
            },
        }));
        const initial = startServerReachabilitySupervisor({ serverUrl, token, readToken, runtimeOrigin: oldOrigin });
        try {
            await Promise.race([replacementSelected.promise, initial]);
            expect(selectionQueued).toBe(true);
            await Promise.all([initial, replacement]);
            expect(peekServerReachabilityState(serverUrl, token)?.phase).toBe('online');
            expect(requests).toEqual(['replacement']);
        } finally {
            await Promise.allSettled([initial, replacement]);
            await resetServerReachabilitySupervisors();
        }
    });

    it('does not acknowledge issuance when runtime adapter preparation fails', async () => {
        vi.resetModules();
        vi.doMock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
        vi.stubGlobal('fetch', undefined);
        const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
        const request = createServerFetchAtEndpoint({ endpointUrl: 'https://api.example.test', credentials: null });
        const issued = vi.fn();
        await expect(request('/v2/usage/query-batch', { method: 'POST' }, {
            includeAuth: false, retry: 'none', onIssued: issued,
        })).rejects.toThrow('globalThis.fetch is not available');
        expect(issued).not.toHaveBeenCalled();
    });

    it('leaves manual hops to one credential-aware redirect follower', async () => {
        const hops: Array<{ path: string; credential: string | string[] | undefined }> = [];
        const server = createServer((request, response) => {
            hops.push({ path: request.url ?? '', credential: request.headers['x-private-key'] });
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing listener port');
            if (request.url === '/start') {
                response.writeHead(302, { Location: `http://localhost:${address.port}/target` });
            } else {
                response.writeHead(200);
            }
            response.end();
        });
        server.listen(0);
        await once(server, 'listening');
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing listener port');
            const { runtimeFetch } = await import('./runtimeFetch');
            const { fetchWithCredentialRedirectRefusal } = await import('@happier-dev/cli-common/homeTarget');
            const url = `http://127.0.0.1:${address.port}/start`;
            const init = { redirect: 'manual', headers: { 'x-private-key': 'synthetic-key' } } satisfies RequestInit;
            const raw = await runtimeFetch(url, init);
            await raw.body?.cancel();
            expect(raw.status).toBe(302);
            expect(hops).toEqual([{ path: '/start', credential: 'synthetic-key' }]);
            hops.length = 0;
            const followed = await fetchWithCredentialRedirectRefusal(url, init, runtimeFetch, new Set(['x-private-key']));
            await followed.body?.cancel();
            expect(followed.status).toBe(200);
            expect(hops).toEqual([
                { path: '/start', credential: 'synthetic-key' },
                { path: '/target', credential: undefined },
            ]);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });

    it.each(['ios', 'android', 'tauri'] as const)('keeps native redirect credentials with the shared HTTP owner on %s', async (platformOS) => {
        vi.resetModules();
        vi.doMock('react-native', async () => {
            const mocks = await import('@/dev/testkit/mocks/reactNative');
            return platformOS === 'tauri'
                ? mocks.createReactNativeWebMock()
                : await mocks.createReactNativeNativeMock({ platformOS });
        });
        const received: Array<{ path: string; authorization: boolean }> = [];
        const server = createServer((request, response) => {
            received.push({ path: request.url ?? '', authorization: request.headers.authorization !== undefined });
            if (request.url === '/start') {
                response.writeHead(302, { location: '/same-origin' });
            } else if (request.url === '/same-origin') {
                const address = target.address();
                if (!address || typeof address === 'string') throw new Error('Missing fixture address');
                // A different port is a different origin, even on the same host.
                response.writeHead(302, { location: `http://127.0.0.1:${address.port}/diff` });
            }
            response.end('diff --git a/a.ts b/a.ts');
        });
        const target = createServer((request, response) => {
            received.push({ path: request.url ?? '', authorization: request.headers.authorization !== undefined });
            response.end('diff --git a/a.ts b/a.ts');
        });
        server.listen(0, '127.0.0.1');
        target.listen(0, '127.0.0.1');
        await Promise.all([once(server, 'listening'), once(target, 'listening')]);
        const fetch = globalThis.fetch;
        // Native transport boundary deliberately models an implementation that
        // forwards headers on automatic redirects; manual mode exposes each hop.
        const nativeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const response = await fetch(input, { ...init, redirect: 'manual' });
            const location = response.headers.get('location');
            if (init?.redirect !== 'follow' || !location) return response;
            await response.body?.cancel();
            return nativeFetch(new URL(location, String(input)), init);
        };
        vi.doMock('expo/fetch', () => ({ fetch: nativeFetch }));
        if (platformOS === 'tauri') {
            setTauriInternals(createDesktopHostInternals(call => answerDesktopHttpFetch(call, nativeFetch)).internals);
        }
        try {
            const address = server.address();
            if (!address || typeof address === 'string') {
                throw new Error('Missing fixture address');
            }
            const { runtimeFetchManualResponse } = await import('./runtimeFetch');
            const { createPluginHttpService, createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
            const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(runtimeFetchManualResponse) });
            const result = await http.request({ url: `http://127.0.0.1:${address.port}/start`,
                headers: { Authorization: 'Bearer synthetic-request-credential' }, redirect: 'follow' });
            expect(result.status).toBe(200);
            expect(new TextDecoder().decode(result.body)).toContain('diff --git');
            expect(received).toEqual([
                { path: '/start', authorization: true },
                { path: '/same-origin', authorization: true },
                { path: '/diff', authorization: false },
            ]);
        } finally {
            await Promise.all([server, target].map(async (fixture) => {
                fixture.closeAllConnections();
                await new Promise<void>((resolve, reject) => fixture.close(error => error ? reject(error) : resolve()));
            }));
        }
    });

    it('lets the plugin HTTP owner follow a browser redirect to the final resource', async () => {
        const fetch = globalThis.fetch;
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const response = await fetch(input, init);
            // The substituted platform boundary matches Chromium's opaque manual response.
            if (init?.redirect !== 'manual' || response.status !== 302) return response;
            await response.body?.cancel();
            return Object.defineProperties(new Response(null), {
                status: { value: 0 }, type: { value: 'opaqueredirect' }, url: { value: '' },
            });
        });
        const server = createServer((request, response) => {
            if (request.url === '/redirect') {
                response.writeHead(302, { location: '/diff' });
                response.end();
            } else response.end('diff --git a/a.ts b/a.ts');
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing fixture address');
            const { runtimeFetchManualResponse } = await import('./runtimeFetch');
            const { createPluginHttpService, createFetchPluginHttpRuntime } = await import('@happier-dev/cli-common/plugins/http');
            const http = createPluginHttpService({ adapter: createFetchPluginHttpRuntime(runtimeFetchManualResponse) });
            const result = await http.request({ url: `http://127.0.0.1:${address.port}/redirect`, redirect: 'follow' });
            expect(result.status).toBe(200);
            expect(new TextDecoder().decode(result.body)).toContain('diff --git');
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });

    it.each([302, 307, 308])('scopes credentials and secret-body replay on a cross-origin %i redirect', async (status) => {
        let initialHopRequests = 0;
        let secondHopRequests = 0;
        let secondHopCredentials = false;
        let secondHopBody = false;
        const server = createServer(async (request, response) => {
            let body = '';
            for await (const chunk of request) body += String(chunk);
            if (request.url === '/redirect') {
                initialHopRequests += 1;
                const address = server.address();
                if (!address || typeof address === 'string') throw new Error('Missing listener port');
                response.writeHead(status, { Location: `http://localhost:${address.port}/second-hop?secret=not-for-diagnostics` });
                response.end();
                return;
            }
            if (request.url?.startsWith('/second-hop')) {
                secondHopRequests += 1;
                secondHopCredentials ||= Boolean(request.headers.authorization);
                secondHopBody ||= body.length > 0;
            }
            const ownerAdmitted = request.headers.authorization === 'Bearer synthetic-request-credential'
                && body === 'synthetic-approval-body';
            response.writeHead(request.url === '/ordinary' && !ownerAdmitted ? 401 : 200);
            response.end('ok');
        });
        server.listen(0);
        await once(server, 'listening');
        try {
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing listener port');
            const { runtimeFetch } = await import('./runtimeFetch');
            const { createBackoff } = await import('@/utils/timing/time');
            const { fetchWithCredentialRedirectRefusal } = await import('@happier-dev/cli-common/homeTarget');
            const base = `http://127.0.0.1:${address.port}`;
            const operation = createBackoff()(() => fetchWithCredentialRedirectRefusal(`${base}/redirect`, {
                method: 'POST',
                headers: { Authorization: 'Bearer synthetic-request-credential' },
                body: 'synthetic-approval-body',
                redirect: 'manual',
            }, runtimeFetch));
            if (status === 302) expect((await operation).status).toBe(200);
            else await expect(operation).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false, status });
            expect(initialHopRequests).toBe(1);
            expect(secondHopRequests).toBe(status === 302 ? 1 : 0);
            expect(secondHopCredentials).toBe(false);
            expect(secondHopBody).toBe(false);
            const ordinary = await runtimeFetch(`${base}/ordinary`, {
                method: 'POST', headers: { Authorization: 'Bearer synthetic-request-credential' },
                body: 'synthetic-approval-body', redirect: 'manual',
            });
            expect(ordinary.status).toBe(200);
            expect(await ordinary.text()).toBe('ok');
        } finally {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });

    it.each(['renewed', 'retired', 'fixed'] as const)('uses the admitted bearer when a desktop request body is ready (%s)', async (outcome) => {
        vi.doMock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
        const preparing = createDeferred<void>();
        const releaseBody = createDeferred<void>();
        const payload = 'test request payload';
        class HeldBody extends Blob {
            override stream(): ReturnType<Blob['stream']> {
                preparing.resolve();
                return new ReadableStream({
                    async start(controller) {
                        await releaseBody.promise;
                        controller.enqueue(new TextEncoder().encode(payload));
                        controller.close();
                    },
                });
            }
        }
        const launch = { token: 'desktop-test-incumbent' };
        const successor = { token: 'desktop-test-successor' };
        let current = launch;
        let active = true;
        const captures: Array<{ bearer: string; bodyMatches: boolean }> = [];
        const host = createDesktopHostInternals(call => answerDesktopHttpFetch(call, async (_input, init) => {
            const authorization = new Headers(init?.headers).get('authorization');
            captures.push({
                bearer: authorization === `Bearer ${launch.token}` ? 'incumbent'
                    : authorization === `Bearer ${successor.token}` ? 'successor' : 'unexpected',
                bodyMatches: init?.body instanceof Uint8Array && new TextDecoder().decode(init.body) === payload,
            });
            return new Response(null, { status: 204 });
        }));
        setTauriInternals(host.internals);
        const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
        const request = createServerFetchAtEndpoint({
            endpointUrl: 'https://desktop-issue-home.example.test',
            credentials: launch,
            ...(outcome === 'fixed' ? {} : { readCurrentCredentials: () => current, isCurrent: () => active }),
        });
        let issued = 0;
        const operation = request('/v2/usage/query-batch', { method: 'POST', body: new HeldBody([payload]) },
            { retry: 'none', onIssued: () => { issued += 1; } });
        const settlement = operation.then(value => ({ value }), error => ({ error }));
        try {
            await Promise.race([preparing.promise, settlement]);
            expect(captures).toEqual([]);
            current = successor;
            if (outcome === 'retired') active = false;
            releaseBody.resolve();
            if (outcome === 'retired') {
                expect(await settlement).toMatchObject({ error: { name: 'StaleServerGenerationError' } });
                expect(issued).toBe(0);
                expect(captures).toEqual([]);
            } else {
                expect(await settlement).toMatchObject({ value: { status: 204 } });
                expect(issued).toBe(1);
                expect(captures).toEqual([{ bearer: outcome === 'fixed' ? 'incumbent' : 'successor', bodyMatches: true }]);
            }
        } finally {
            releaseBody.resolve();
            await settlement;
        }
    });

    it('returns a manual desktop response with native redirect control', async () => {
        const host = createDesktopHostInternals(() => desktopHttpFrame({
            status: 307, statusText: 'Temporary Redirect', url: 'https://api.example.test/v1/auth',
            headers: [['location', 'https://other.example.test/auth']], streamed: false,
        }));
        setTauriInternals(host.internals);
        const { runtimeFetch, readRuntimeFetchHost } = await import('./runtimeFetch');
        expect(await readRuntimeFetchHost('https://api.example.test/v1/auth')).toBe('native');
        expect((await runtimeFetch('https://api.example.test/v1/auth', {
            method: 'POST', body: 'synthetic-approval-body', redirect: 'manual',
        })).status).toBe(307);
        expect(host.calls[0]?.args.clientConfig).toMatchObject({ maxRedirections: 0 });
    });

    it.each(['ios', 'android'] as const)('returns manual native responses on %s', async (platformOS) => {
        vi.resetModules();
        vi.doMock('react-native', async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return await createReactNativeNativeMock({ platformOS });
        });
        const nativeFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null,
            { status: 307, headers: { location: 'https://other.example.test/auth' } }));
        vi.doMock('expo/fetch', () => ({ fetch: nativeFetch }));
        const globalFetch = vi.fn(async () => new Response('unexpected-follow', { status: 200 }));
        vi.stubGlobal('fetch', globalFetch);
        const { runtimeFetch, readRuntimeFetchHost } = await import('./runtimeFetch');
        expect(await readRuntimeFetchHost('https://api.example.test/v1/auth')).toBe('native');
        expect((await runtimeFetch('https://api.example.test/v1/auth', {
            method: 'POST', body: 'synthetic-approval-body', redirect: 'manual',
        })).status).toBe(307);
        expect(nativeFetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
        expect(globalFetch).not.toHaveBeenCalled();
    });

    it.each(['ios', 'android'] as const)('adapts credential modes to the Expo native contract on %s', async (platformOS) => {
        vi.resetModules();
        vi.doMock('react-native', async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return await createReactNativeNativeMock({ platformOS });
        });
        // Expo's native SDK accepts only include/omit; its JS fetch forwards the value unchanged.
        const nativeFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            if (init?.credentials !== 'include' && init?.credentials !== 'omit') {
                throw new TypeError('Unsupported NativeRequestCredentials');
            }
            return Response.json({
                credentials: init.credentials,
                authorization: new Headers(init.headers).get('Authorization'),
                redirect: init.redirect,
            });
        });
        vi.doMock('expo/fetch', () => ({ fetch: nativeFetch }));
        const { runtimeFetch, runtimeFetchManualResponse } = await import('./runtimeFetch');
        const url = 'https://api.example.test/v1/features';
        const headers = { Authorization: 'Bearer synthetic-request-credential' };
        for (const credentials of [undefined, 'same-origin', 'include', 'omit'] as const) {
            const response = await runtimeFetch(url, { credentials, headers, redirect: 'manual' });
            expect(await response.json()).toEqual({
                credentials: credentials === 'include' ? 'include' : 'omit',
                authorization: headers.Authorization,
                redirect: 'manual',
            });
        }
        const response = await runtimeFetchManualResponse(url, { credentials: 'same-origin', headers });
        expect(await response.json()).toMatchObject({ credentials: 'omit', redirect: 'manual' });
    });

    it.each(['ios', 'android'] as const)('streams ordinary native discovery through the bounded feature decoder on %s', async (platformOS) => {
        vi.resetModules();
        vi.doMock('react-native', async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return await createReactNativeNativeMock({ platformOS });
        });
        const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
        const { decodeServerFeaturesResponse, SERVER_FEATURES_RESPONSE_MAX_UTF8_BYTES } = await import('@/sync/api/capabilities/serverFeaturesParse');
        const payload = FeaturesResponseSchema.parse({ features: {}, capabilities: {} });
        const json = JSON.stringify(payload);
        // React Native's XHR-backed Response has no readable body stream.
        vi.stubGlobal('fetch', vi.fn(async () => Object.defineProperty(new Response(json), 'body', { value: undefined })));
        const nativeFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(json));
        vi.doMock('expo/fetch', () => ({ fetch: nativeFetch }));
        const { runtimeFetch } = await import('./runtimeFetch');
        const url = 'https://api.example.test/v1/features';
        await expect(decodeServerFeaturesResponse(await runtimeFetch(url))).resolves.toEqual(payload);
        expect(nativeFetch.mock.calls[0]?.[1]?.redirect).toBeUndefined();
        nativeFetch.mockResolvedValueOnce(new Response(' '.repeat(SERVER_FEATURES_RESPONSE_MAX_UTF8_BYTES) + json));
        await expect(decodeServerFeaturesResponse(await runtimeFetch(url, { redirect: 'follow' }))).resolves.toBeNull();
        expect(nativeFetch.mock.calls[1]?.[1]?.redirect).toBe('follow');
    });

    it('preserves the global fetch receiver', async () => {
        vi.doMock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
        const fetchMock = vi.fn(async function (this: unknown, _input: RequestInfo | URL, _init?: RequestInit) {
            // Browser fetch rejects a detached or object-method receiver.
            if (this !== globalThis) throw new TypeError('Illegal invocation');
            return new Response('ok', { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);

        const { runtimeFetch } = await import('./runtimeFetch');
        expect(await (await runtimeFetch('https://api.example.test/v1/features')).text()).toBe('ok');
    });

    describe('a native request that gets no answer', () => {
        // Expo's own fetch runs; only its native module, which rejects with these texts, is a stand-in.
        async function failNatively(platformOS: 'android' | 'ios', nativeMessage: string, controller?: AbortController): Promise<unknown> {
            vi.doMock('react-native', async () => (
                await import('@/dev/testkit/mocks/reactNative')
            ).createReactNativeNativeMock({ platformOS }));
            vi.doMock('expo/fetch', () => import('expo/src/winter/fetch/index'));
            const { installOptionalNativeModuleForTests: install } = await import('@/dev/expoModulesCoreStub');
            const uninstall = install('ExpoFetchModule', {
                NativeResponse: EventEmitter,
                NativeRequest: class {
                    async start() {
                        controller?.abort();
                        throw Object.assign(new Error(nativeMessage), { code: 'ERR_UNEXPECTED' });
                    }
                    cancel() {}
                },
            });
            try {
                const { runtimeFetch } = await import('./runtimeFetch');
                return await runtimeFetch('https://home.example.test/v1/read', { signal: controller?.signal }).catch((error: unknown) => error);
            } finally { uninstall(); }
        }

        it.each([
            ['android', 'java.net.UnknownHostException: Unable to resolve host "home.example.test": No address associated with hostname'],
            ['android', 'java.net.ConnectException: Failed to connect to home.example.test/192.0.2.1:443'],
            ['android', 'java.net.SocketException: Software caused connection abort'],
            ['android', 'java.net.SocketTimeoutException: timeout'],
            ['android', 'java.io.IOException: unexpected end of stream on https://home.example.test/...'],
            ['android', 'okhttp3.internal.http2.ConnectionShutdownException'],
            ['android', 'javax.net.ssl.SSLException: Read error: ssl=0x7b: I/O error during system call, Software caused connection abort'],
            ['ios', 'The Internet connection appears to be offline.'],
            ['ios', 'The network connection was lost.'],
            ['ios', 'Could not connect to the server.'],
            ['ios', 'A server with the specified hostname could not be found.'],
            ['ios', 'The request timed out.'],
        ] as const)('reads %s "%s" as an unreachable Home', async (platformOS, nativeMessage) => {
            const error = await failNatively(platformOS, nativeMessage);
            expect(error).toBeInstanceOf(TypeError);
            expect(error).toMatchObject({ cause: { message: `fetch failed: ${nativeMessage}` } });
            const { readServerUnreachableFetchCode } = await import('@/sync/runtime/connectivity/transientConnectivityErrors');
            expect(readServerUnreachableFetchCode(error)).toBe('server_unreachable');
        });

        it.each([
            ['android', 'javax.net.ssl.SSLHandshakeException: java.security.cert.CertPathValidatorException: Trust anchor for certification path not found.'],
            ['android', 'javax.net.ssl.SSLPeerUnverifiedException: Hostname home.example.test not verified'],
            ['android', 'java.net.UnknownServiceException: CLEARTEXT communication to home.example.test not permitted by network security policy'],
            ['android', "Redirect is not allowed when redirect mode is 'error'"],
            ['android', 'Fetch request has been canceled'],
            ['android', 'The project said: java.net.SocketException'],
            ['ios', 'The certificate for this server is invalid. You might be connecting to a server that is pretending to be “home.example.test”.'],
            ['ios', 'An SSL error has occurred and a secure connection to the server cannot be made.'],
        ] as const)('leaves %s "%s" as it is', async (platformOS, nativeMessage) => {
            const error = await failNatively(platformOS, nativeMessage);
            expect(error).toMatchObject({ message: `fetch failed: ${nativeMessage}` });
            const { readServerUnreachableFetchCode } = await import('@/sync/runtime/connectivity/transientConnectivityErrors');
            expect(readServerUnreachableFetchCode(error)).toBeNull();
        });

        it('keeps a cancel a cancel, also when the connection goes at the same moment', async () => {
            expect(await failNatively('android', 'java.net.SocketException: Socket closed', new AbortController()))
                .toMatchObject({ name: 'AbortError' });
        });
    });

    it('defaults credentials to same-origin when omitted', async () => {
        vi.doMock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
        const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('ok', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { runtimeFetch, readRuntimeFetchHost } = await import('./runtimeFetch');
        expect(await readRuntimeFetchHost('https://api.example.test/v1/features')).toBe('browser');
        await runtimeFetch('https://api.example.test/v1/features');

        const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
        expect(init?.credentials).toBe('same-origin');
    });

    it('preserves explicit credentials', async () => {
        const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('ok', { status: 200 }));
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { runtimeFetch } = await import('./runtimeFetch');
        await runtimeFetch('https://api.example.test/v1/features', { credentials: 'omit' });

        const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
        expect(init?.credentials).toBe('omit');
    });

    it('sends absolute http requests through the desktop host transport in Tauri desktop', async () => {
        const globalFetchMock = vi.fn(async () => new Response('global-ok', { status: 200 }));
        vi.stubGlobal('fetch', globalFetchMock as unknown as typeof fetch);
        const host = createDesktopHostInternals(() => desktopHttpFrame({
            status: 200, statusText: 'OK', url: 'https://api.example.test/v1/features', headers: [], streamed: false,
        }, 'tauri-ok'));
        setTauriInternals(host.internals);

        const { runtimeFetch } = await import('./runtimeFetch');
        const response = await runtimeFetch('https://api.example.test/v1/features', { headers: { 'x-test': '1' } });

        expect(await response.text()).toBe('tauri-ok');
        expect(host.calls.map(call => call.command)).toEqual(['desktop_http_fetch']);
        expect(host.calls[0]?.args.clientConfig).toHaveProperty('headers', expect.arrayContaining([['x-test', '1']]));
        expect(globalFetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ['relative URLs', '/v1/features'],
        ['non-http schemes', new URL('file:///tmp/happier-transfer.bin')],
    ] as const)('falls back to global fetch for %s in Tauri desktop', async (_label, target) => {
        const globalFetchMock = vi.fn(async () => new Response('global-ok', { status: 200 }));
        vi.stubGlobal('fetch', globalFetchMock as unknown as typeof fetch);
        const host = createDesktopHostInternals(() => { throw new Error('unexpected desktop IPC'); });
        setTauriInternals(host.internals);

        const { runtimeFetch } = await import('./runtimeFetch');
        await runtimeFetch(target);

        expect(globalFetchMock).toHaveBeenCalledTimes(1);
        expect(host.calls).toEqual([]);
    });
});
