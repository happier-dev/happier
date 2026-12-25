import { AppState } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

import {
    acquireEndpointSupervisor,
    acquireEndpointSupervisorForServer,
    getEndpointSupervisorForServer,
    resetEndpointSupervisorPoolForTests,
} from './endpointSupervisorPool';
import {
    acquireServerReachabilitySupervisor,
    invalidateServerReachabilitySupervisor,
    peekServerReachabilityScope,
    peekServerReachabilityState,
    reportServerAuthFailed,
    resetServerReachabilitySupervisors,
    startServerReachabilitySupervisor,
} from './serverReachabilitySupervisorPool';

const runtimeFetchMock = vi.hoisted(() => vi.fn());
const getCredentialsForServerUrlMock = vi.hoisted(() => vi.fn());
const appState = vi.hoisted(() => ({ currentState: 'active' as string }));

vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
        runtimeFetch: (...args: unknown[]) => runtimeFetchMock(...args),
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});

vi.mock('@/auth/storage/tokenStorage', () => ({
    TokenStorage: {
        getCredentialsForServerUrl: (...args: unknown[]) => getCredentialsForServerUrlMock(...args),
    },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                        Platform: { OS: 'web' },
                        AppState: {
                            get currentState() {
                                return appState.currentState;
                            },
                        },
                    }
    );
});

function okResponse(): Response {
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: new Headers() });
}

describe('endpointSupervisorPool', () => {
    const idleTtlEnvKey = 'EXPO_PUBLIC_HAPPIER_ENDPOINT_SUPERVISOR_IDLE_TTL_MS';
    let originalIdleTtlEnvValue: string | undefined;
    let hadWindow: boolean;
    let originalWindow: unknown;
    const globalWithWindow = globalThis as unknown as { window?: unknown };

    beforeEach(() => {
        originalIdleTtlEnvValue = process.env[idleTtlEnvKey];
        hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
        originalWindow = globalWithWindow.window;
    });

    afterEach(async () => {
        runtimeFetchMock.mockReset();
        getCredentialsForServerUrlMock.mockReset();
        appState.currentState = 'active';
        if (originalIdleTtlEnvValue === undefined) {
            delete process.env[idleTtlEnvKey];
        } else {
            process.env[idleTtlEnvKey] = originalIdleTtlEnvValue;
        }
        if (hadWindow) {
            globalWithWindow.window = originalWindow;
        } else {
            Reflect.deleteProperty(globalThis, 'window');
        }
        await resetEndpointSupervisorPoolForTests();
        await resetServerReachabilitySupervisors();
        vi.useRealTimers();
    });

    it('retains an equal blocked endpoint observation without notifying while publishing a real shutdown', async () => {
        const lease = await acquireEndpointSupervisor({ serverId: 'invalid-endpoint-owner', endpoint: 'not-an-absolute-url' });
        const listener = vi.fn();
        const stop = lease.supervisor.subscribe(listener);
        try {
            const blocked = lease.supervisor.getState();
            expect(blocked.phase).toBe('offline');
            expect(listener).toHaveBeenCalledTimes(1); // Public subscriptions deliver their current snapshot once.
            lease.supervisor.invalidate();
            expect(lease.supervisor.getState()).toBe(blocked);
            expect(listener).toHaveBeenCalledTimes(1);
            await lease.supervisor.stop();
            expect(lease.supervisor.getState().phase).toBe('shutting_down');
            expect(listener).toHaveBeenCalledTimes(2);
            const stopped = lease.supervisor.getState();
            await lease.supervisor.stop();
            expect(lease.supervisor.getState()).toBe(stopped);
            expect(listener).toHaveBeenCalledTimes(2);
            expect(runtimeFetchMock).not.toHaveBeenCalled();
        } finally { stop(); await lease.release({ immediate: true }); }
    });

    it('retains canonical Home demand and projects out-of-band authentication failure', async () => {
        vi.useFakeTimers();
        getCredentialsForServerUrlMock.mockResolvedValue({ token: 'token-1', secret: 'secret' });
        runtimeFetchMock.mockResolvedValue(okResponse());
        const lease = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        const canonicalWasRetained = peekServerReachabilityState('https://a.example.test', 'token-1')?.phase === 'online';
        const scope = peekServerReachabilityScope('https://a.example.test', 'token-1');
        if (scope) reportServerAuthFailed('https://a.example.test', 401, scope, 'token-1');
        await vi.advanceTimersByTimeAsync(0);
        const projectedPhase = lease.supervisor.getState().phase;
        await lease.release({ immediate: true });
        expect(canonicalWasRetained).toBe(true);
        expect(projectedPhase).toBe('auth_failed');
    });

    it('settles an unanswered readiness probe on the renewed bearer and clears a replaced provider', async () => {
        const serverUrl = 'https://renewed.example.test';
        const token = 'initial-bearer';
        const started = createDeferred<void>();
        const refusal = createDeferred<Response>();
        let current = token;
        const observed: Array<'initial' | 'renewed' | 'unexpected'> = [];
        runtimeFetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
            const header = new Headers(init?.headers).get('authorization');
            observed.push(header === 'Bearer initial-bearer' ? 'initial'
                : header === 'Bearer renewed-bearer' ? 'renewed' : 'unexpected');
            if (observed.length === 1) {
                started.resolve();
                return await refusal.promise;
            }
            return okResponse();
        });
        const binding = { serverUrl, token };
        const applying = startServerReachabilitySupervisor({ ...binding, readToken: () => current });
        await started.promise;
        try {
            current = 'renewed-bearer';
            refusal.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }));
            await applying;
            expect(peekServerReachabilityState(serverUrl, token)?.phase).toBe('online');

            const borrower = await acquireServerReachabilitySupervisor(binding);
            try {
                await invalidateServerReachabilitySupervisor({ ...binding, supersede: true });
                expect(observed).toEqual(['initial', 'renewed', 'renewed']);
                await startServerReachabilitySupervisor({ ...binding, readToken: undefined });
                await invalidateServerReachabilitySupervisor({ ...binding, supersede: true });
                expect(observed).toEqual(['initial', 'renewed', 'renewed', 'initial']);
            } finally { await borrower.release(); }
        } finally {
            refusal.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }));
            await applying;
        }
    });

    it('does not re-start (re-probe) the supervisor on every acquire when it is already started but offline', async () => {
        vi.useFakeTimers();
        getCredentialsForServerUrlMock.mockResolvedValue({ token: 'token-1', secret: 'secret' });
        runtimeFetchMock.mockRejectedValue(new TypeError('Network request failed'));

        const first = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        expect(first.supervisor.getState().phase).toBe('offline');
        const callsBefore = runtimeFetchMock.mock.calls.length;

        const second = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        expect(second.supervisor).toBe(first.supervisor);
        expect(runtimeFetchMock.mock.calls.length).toBe(callsBefore);

        await first.release({ immediate: true });
        await second.release({ immediate: true });
    });

    it('keeps a late response bound to its captured credentials after token replacement', async () => {
        vi.useFakeTimers();
        getCredentialsForServerUrlMock
            .mockResolvedValueOnce({ token: 'token-1', secret: 'secret' })
            .mockResolvedValue({ token: 'token-2', secret: 'secret' });
        runtimeFetchMock.mockResolvedValue(okResponse());
        const oldHome = await acquireServerReachabilitySupervisor({ serverUrl: 'https://a.example.test', token: 'token-1' });
        const endpoint = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        const oldScope = endpoint.supervisor.captureProbeReportScope?.();
        if (!oldScope || !endpoint.supervisor.reportProbeResult) throw new Error('Missing scoped endpoint report API');
        endpoint.supervisor.invalidate();
        await vi.advanceTimersByTimeAsync(0);
        const replacementScope = peekServerReachabilityScope('https://a.example.test', 'token-2');
        expect(replacementScope?.generation).toBe(oldScope.generation);

        endpoint.supervisor.reportProbeResult({ status: 'auth_failed', statusCode: 401 }, oldScope);
        await vi.advanceTimersByTimeAsync(0);
        const currentPhase = peekServerReachabilityState('https://a.example.test', 'token-2')?.phase;
        const endpointPhase = endpoint.supervisor.getState().phase;
        await endpoint.release({ immediate: true });
        await oldHome.release();
        expect(currentPhase).toBe('online');
        expect(endpointPhase).toBe('online');
    });

    it('uses the latest token when invalidating the endpoint supervisor', async () => {
        getCredentialsForServerUrlMock
            .mockResolvedValueOnce({ token: 'token-1', secret: 'secret' })
            .mockResolvedValueOnce({ token: 'token-2', secret: 'secret' });

        let sawBearerToken2Resolve: (() => void) | null = null;
        const sawBearerToken2 = new Promise<void>((resolve) => {
            sawBearerToken2Resolve = resolve;
        });

        runtimeFetchMock.mockImplementation(async (_url: unknown, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            if (headers.get('Authorization') === 'Bearer token-2') {
                sawBearerToken2Resolve?.();
                sawBearerToken2Resolve = null;
            }
            return okResponse();
        });

        const lease = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        const supervisor = lease.supervisor;

        supervisor.invalidate();
        await sawBearerToken2;

        const lastCall = runtimeFetchMock.mock.calls.at(-1);
        const init = lastCall?.[1] as RequestInit | undefined;
        const headers = new Headers(init?.headers);
        expect(headers.get('Authorization')).toBe('Bearer token-2');

        await lease.release({ immediate: true });
    });

    it('refreshes replacement credentials while the initial credential probe is still pending', async () => {
        vi.useFakeTimers();
        getCredentialsForServerUrlMock
            .mockResolvedValueOnce({ token: 'token-1', secret: 'secret' })
            .mockResolvedValue({ token: 'token-2', secret: 'secret' });
        const oldProbe = createDeferred<Response>();
        runtimeFetchMock.mockImplementation((_url: unknown, init?: RequestInit) => {
            return new Headers(init?.headers).get('Authorization') === 'Bearer token-1'
                ? oldProbe.promise
                : Promise.resolve(okResponse());
        });
        const acquisition = acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        await vi.advanceTimersByTimeAsync(0);
        const supervisor = getEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        if (!supervisor) throw new Error('Missing acquiring endpoint supervisor');
        supervisor.invalidate();
        await vi.advanceTimersByTimeAsync(0);
        const replacementPhaseBeforeOldCompletion = peekServerReachabilityState('https://a.example.test', 'token-2')?.phase;
        oldProbe.resolve(okResponse());
        const endpoint = await acquisition;
        await endpoint.release({ immediate: true });
        expect(replacementPhaseBeforeOldCompletion).toBe('online');
    });

    it('prefers explicit tokenOverride over TokenStorage token when probing auth', async () => {
        getCredentialsForServerUrlMock.mockResolvedValue({ token: 'token-storage', secret: 'secret' });
        runtimeFetchMock.mockImplementation(async () => okResponse());

        const lease = await acquireEndpointSupervisorForServer({
            serverId: 'server-a',
            serverUrl: 'https://a.example.test',
            tokenOverride: 'token-override',
        });

        // Acquisition resolves once the initial probe has completed, so the auth ping has already been issued.
        const authorizations = runtimeFetchMock.mock.calls
            .filter(([url]) => String(url).endsWith('/v1/auth/ping'))
            .map(([, init]) => new Headers((init as RequestInit | undefined)?.headers).get('Authorization'));
        expect(authorizations).toEqual(['Bearer token-override']);

        await lease.release({ immediate: true });
    });

    it('acquires replacement credentials while a forced canonical reprobe remains pending', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1000);
        getCredentialsForServerUrlMock.mockResolvedValue({ token: 'token-1', secret: 'secret' });
        const oldReprobe = createDeferred<Response>();
        const reprobeStarted = createDeferred<void>();
        let initialProbeCompleted = false;
        runtimeFetchMock.mockImplementation((_url: unknown, init?: RequestInit) => {
            if (new Headers(init?.headers).get('Authorization') === 'Bearer token-1') {
                if (initialProbeCompleted) {
                    reprobeStarted.resolve();
                    return oldReprobe.promise;
                }
                initialProbeCompleted = true;
            }
            return Promise.resolve(okResponse());
        });
        const key = { serverId: 'server-a', serverUrl: 'https://a.example.test' };
        const first = await acquireEndpointSupervisorForServer({ ...key, tokenOverride: 'token-1' });
        first.supervisor.invalidate();
        await vi.advanceTimersByTimeAsync(0);
        await reprobeStarted.promise;
        const replacement = acquireEndpointSupervisorForServer({ ...key, tokenOverride: 'token-2' });
        await vi.advanceTimersByTimeAsync(0);
        const replacementBeforeOldCompletion = peekServerReachabilityState('https://a.example.test', 'token-2')?.phase;
        oldReprobe.resolve(okResponse());
        const second = await replacement;
        await first.release({ immediate: true });
        await second.release({ immediate: true });
        expect(replacementBeforeOldCompletion).toBe('online');
    });

    it('invalidates supervisors when the document becomes visible again (web)', async () => {
        getCredentialsForServerUrlMock.mockResolvedValue({ token: 'token-1', secret: 'secret' });
        runtimeFetchMock.mockResolvedValue(okResponse());

        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const handlers = new Map<string, Set<() => void>>();
        const documentStub = {
            visibilityState: 'hidden',
            addEventListener: (event: string, listener: () => void) => {
                const set = handlers.get(event) ?? new Set<() => void>();
                set.add(listener);
                handlers.set(event, set);
            },
            removeEventListener: (event: string, listener: () => void) => {
                handlers.get(event)?.delete(listener);
            },
        };
        globalWithDocument.document = documentStub;
        const nativeSubscription = vi.spyOn(AppState, 'addEventListener');

        try {
            let sawCallAfterVisibleResolve: (() => void) | null = null;
            const sawCallAfterVisible = new Promise<void>((resolve) => {
                sawCallAfterVisibleResolve = resolve;
            });
            let shouldResolveOnNextCall = false;
            runtimeFetchMock.mockImplementation(async () => {
                if (shouldResolveOnNextCall && sawCallAfterVisibleResolve) {
                    shouldResolveOnNextCall = false;
                    sawCallAfterVisibleResolve();
                    sawCallAfterVisibleResolve = null;
                }
                return okResponse();
            });

            const lease = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });

            expect(nativeSubscription).not.toHaveBeenCalled();
            const callsBefore = runtimeFetchMock.mock.calls.length;
            documentStub.visibilityState = 'visible';
            shouldResolveOnNextCall = true;
            for (const handler of handlers.get('visibilitychange') ?? []) {
                handler();
            }

            await sawCallAfterVisible;
            expect(runtimeFetchMock.mock.calls.length).toBeGreaterThan(callsBefore);

            await lease.release({ immediate: true });
        } finally {
            nativeSubscription.mockRestore();
            globalWithDocument.document = originalDocument;
        }
    });

    it('invalidates supervisors when the document becomes hidden (web)', async () => {
        getCredentialsForServerUrlMock.mockResolvedValue({ token: 'token-1', secret: 'secret' });
        runtimeFetchMock.mockResolvedValue(okResponse());

        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const handlers = new Map<string, Set<() => void>>();
        const documentStub = {
            visibilityState: 'visible',
            addEventListener: (event: string, listener: () => void) => {
                const set = handlers.get(event) ?? new Set<() => void>();
                set.add(listener);
                handlers.set(event, set);
            },
            removeEventListener: (event: string, listener: () => void) => {
                handlers.get(event)?.delete(listener);
            },
        };
        globalWithDocument.document = documentStub;

        try {
            const lease = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
            expect(lease.supervisor.getState().phase).toBe('online');

            documentStub.visibilityState = 'hidden';
            for (const handler of handlers.get('visibilitychange') ?? []) {
                handler();
            }
            await new Promise<void>((resolve) => queueMicrotask(resolve));

            expect(lease.supervisor.getState().phase).toBe('offline');

            await lease.release({ immediate: true });
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it('stops supervisors after the last release once the idle TTL elapses', async () => {
        vi.useFakeTimers();
        process.env[idleTtlEnvKey] = '10';

        getCredentialsForServerUrlMock.mockResolvedValue({ token: 'token-1', secret: 'secret' });
        runtimeFetchMock.mockResolvedValue(okResponse());

        const lease = await acquireEndpointSupervisorForServer({ serverId: 'server-a', serverUrl: 'https://a.example.test' });
        const supervisor = lease.supervisor;

        await lease.release();

        expect(supervisor.getState().phase).not.toBe('shutting_down');

        await vi.advanceTimersByTimeAsync(20);
        await new Promise<void>((resolve) => queueMicrotask(resolve));
        expect(supervisor.getState().phase).toBe('shutting_down');

    });
});
