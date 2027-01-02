import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let fetchPort: typeof import('@/utils/system/runtimeFetch');

describe('serverReachabilitySupervisorPool (web online events)', () => {
    const previousRetryMs = process.env.EXPO_PUBLIC_HAPPIER_SERVER_REACHABILITY_WAIT_TIMEOUT_MS;

    beforeEach(async () => {
        fetchPort = await import('@/utils/system/runtimeFetch');
        vi.useFakeTimers();
        vi.setSystemTime(0);
        vi.spyOn(Math, 'random').mockReturnValue(0);
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_REACHABILITY_WAIT_TIMEOUT_MS = '50';
    });

    afterEach(async () => {
        if (previousRetryMs === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_REACHABILITY_WAIT_TIMEOUT_MS;
        else process.env.EXPO_PUBLIC_HAPPIER_SERVER_REACHABILITY_WAIT_TIMEOUT_MS = previousRetryMs;
        fetchPort.resetRuntimeFetch();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    it('invalidates reachability supervisors when the browser goes online', async () => {
        const handlers: Record<string, Array<() => void>> = {};
        const windowStub = {
            addEventListener: (event: string, handler: () => void) => {
                handlers[event] = handlers[event] ?? [];
                handlers[event].push(handler);
            },
        };
        vi.stubGlobal('window', windowStub as any);

        const runtimeFetchSpy = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                throw new TypeError('Network request failed');
            }
            return new Response(null, { status: 200, headers: new Headers() });
        });
        fetchPort.setRuntimeFetch(runtimeFetchSpy);

        const {
            resetServerReachabilitySupervisors,
            startServerReachabilitySupervisor,
            subscribeServerReachabilityState,
        } = await import('./serverReachabilitySupervisorPool');

        let lastPhase: string | null = null;
        const unsubscribe = subscribeServerReachabilityState('https://example.test', (state) => {
            lastPhase = state.phase;
        });

        await startServerReachabilitySupervisor({ serverUrl: 'https://example.test', token: null });
        expect(lastPhase).toBe('offline');

        runtimeFetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                return new Response(null, { status: 200, headers: new Headers() });
            }
            return new Response(null, { status: 200, headers: new Headers() });
        });

        // Recovery must come from the browser 'online' handler alone; no direct invalidation call.
        expect(typeof handlers.online?.[0]).toBe('function');
        handlers.online?.forEach((handler) => handler());

        // Stay well inside the offline supervisor's own retry backoff (800 ms with
        // Math.random pinned to 0), so only the handler's invalidation can recover it.
        await vi.advanceTimersByTimeAsync(200);
        expect(lastPhase).toBe('online');

        unsubscribe();
        await resetServerReachabilitySupervisors();
    });

    it.each(['standard', 'certificate'] as const)('handles a pending %s probe when a visible window regains focus', async (transport) => {
        const target = new EventTarget();
        vi.stubGlobal('window', target);
        vi.stubGlobal('document', { visibilityState: 'visible' });
        let requests = 0;
        let firstSignal: AbortSignal | undefined;
        let answerFirst: (() => void) | undefined;
        fetchPort.setRuntimeFetch(async (_input, init) => {
            if (++requests > 1) return new Response(null, { status: 200 });
            firstSignal = init?.signal ?? undefined;
            return await new Promise<Response>((resolve, reject) => {
                answerFirst = () => resolve(new Response(null, { status: 200 }));
                firstSignal?.addEventListener('abort', () => reject(firstSignal?.reason), { once: true });
            });
        });
        const { startServerReachabilitySupervisor, resetServerReachabilitySupervisors,
            subscribeServerReachabilityState } = await import('./serverReachabilitySupervisorPool');
        const serverUrl = 'https://focus-during-probe.example.test';
        const certificateEndpoint = transport === 'certificate' ? {
            origin: serverUrl, bindingId: 'binding', endpoint: {
                leaseId: 'lease', requestUrl: (url: string) => url, requestHeaders: (headers: Headers) => headers,
                socketDial: (endpoint: string) => ({ endpoint, extraHeaders: {} }),
                isListening: async () => true, release: async () => {},
            },
        } : undefined;
        let phase: string | undefined;
        const unsubscribe = subscribeServerReachabilityState(serverUrl, state => { phase = state.phase; }, null, certificateEndpoint);
        const pending = startServerReachabilitySupervisor({ serverUrl, token: null, certificateEndpoint });
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(requests).toBe(1);
            expect(phase).toBe('connecting');
            target.dispatchEvent(new Event('focus'));
            await vi.advanceTimersByTimeAsync(0);
            if (transport === 'certificate') {
                expect(firstSignal?.aborted).toBe(false);
                expect(requests).toBe(1);
                expect(phase).toBe('connecting');
                answerFirst?.();
                await vi.advanceTimersByTimeAsync(0);
            } else {
                expect(firstSignal?.aborted).toBe(true);
                expect(requests).toBe(2);
            }
            expect(phase).toBe('online');
            const completedRequests = requests;
            target.dispatchEvent(new Event('focus'));
            await vi.advanceTimersByTimeAsync(0);
            expect(requests).toBe(completedRequests);
        } finally {
            answerFirst?.();
            unsubscribe();
            await resetServerReachabilitySupervisors();
            await pending;
        }
    });

    it.each(['connecting', 'offline'] as const)('handles a %s carrier admission when the window regains focus', async (initialPhase) => {
        const target = new EventTarget();
        vi.stubGlobal('window', target);
        vi.stubGlobal('document', { visibilityState: 'visible' });
        const { recoverServerReachabilityCarrier, resetServerReachabilitySupervisors,
            subscribeServerReachabilityState } = await import('./serverReachabilitySupervisorPool');
        const serverUrl = 'https://focus-during-admission.example.test';
        const token = 'admission-token';
        const controller = new AbortController();
        const signals: AbortSignal[] = [];
        let phase: string | undefined;
        let answerFirst: (() => void) | undefined;
        const unsubscribe = subscribeServerReachabilityState(serverUrl, state => { phase = state.phase; }, token);
        const pending = recoverServerReachabilityCarrier({
            serverUrl, token, signal: controller.signal,
            async admit(signal) {
                signals.push(signal);
                if (signals.length > 1) return 'selected';
                if (initialPhase === 'offline') throw new TypeError('Network request failed');
                return await new Promise<string>((resolve, reject) => {
                    answerFirst = () => resolve('selected');
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                });
            },
            isTransient: () => true,
            release: async () => {},
        });
        void pending.catch(() => {});
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(signals).toHaveLength(1);
            expect(phase).toBe(initialPhase);
            target.dispatchEvent(new Event('focus'));
            await vi.advanceTimersByTimeAsync(0);
            if (initialPhase === 'connecting') {
                expect(signals[0]?.aborted).toBe(false);
                expect(signals).toHaveLength(1);
                answerFirst?.();
            } else {
                expect(signals).toHaveLength(2);
            }
            await expect(pending).resolves.toBe('selected');
        } finally {
            controller.abort();
            await pending.catch(() => {});
            unsubscribe();
            await resetServerReachabilitySupervisors();
        }
    });

    it('does not start/invalidate supervisors when network is disallowed (background)', async () => {
        const handlers: Record<string, Array<() => void>> = {};
        const windowStub = {
            addEventListener: (event: string, handler: () => void) => {
                handlers[event] = handlers[event] ?? [];
                handlers[event].push(handler);
            },
        };
        vi.stubGlobal('window', windowStub as any);

        const runtimeFetchSpy = vi.fn(async () => new Response(null, { status: 200, headers: new Headers() }));
        fetchPort.setRuntimeFetch(runtimeFetchSpy);

        const {
            invalidateAllServerReachabilitySupervisors,
            resetServerReachabilitySupervisors,
            setServerReachabilityNetworkAllowed,
            subscribeServerReachabilityState,
        } = await import('./serverReachabilitySupervisorPool');

        let lastPhase: string | null = null;
        const unsubscribe = subscribeServerReachabilityState('https://example.test', (state) => {
            lastPhase = state.phase;
        });

        setServerReachabilityNetworkAllowed(false);

        expect(typeof handlers.online?.[0]).toBe('function');
        handlers.online?.forEach((handler) => handler());
        await new Promise<void>((resolve) => queueMicrotask(resolve));
        await invalidateAllServerReachabilitySupervisors();

        expect(runtimeFetchSpy).toHaveBeenCalledTimes(0);
        expect(lastPhase).toBe('idle');

        setServerReachabilityNetworkAllowed(true);
        unsubscribe();
        await resetServerReachabilitySupervisors();
    });

    it.each([200, 401])('revalidates an online Home without retiring healthy transports before the HTTP %i verdict', async (status) => {
        let respond!: (response: Response) => void;
        fetchPort.setRuntimeFetch(async () => new Response(null, { status: 200 }));
        const { startServerReachabilitySupervisor, invalidateServerReachabilitySupervisor,
            resetServerReachabilitySupervisors, subscribeServerReachabilityState } = await import('./serverReachabilitySupervisorPool');
        const phases: string[] = [];
        const unsubscribe = subscribeServerReachabilityState('https://example.test', state => { phases.push(state.phase); }, 'token');
        try {
            await startServerReachabilitySupervisor({ serverUrl: 'https://example.test', token: 'token' });
            phases.length = 0;
            fetchPort.setRuntimeFetch(() => new Promise<Response>(resolve => { respond = resolve; }));
            const pending = invalidateServerReachabilitySupervisor({ serverUrl: 'https://example.test', token: 'token' });
            await vi.waitFor(() => expect(respond).toBeTypeOf('function'));
            const whilePending = [...phases];
            respond(Response.json(status === 401 ? { error: 'invalid_token' } : {}, { status }));
            await pending;
            await Promise.resolve();
            expect(whilePending).toEqual([]);
            // A successful reprobe must still notify disconnected socket owners
            // to reconnect, without manufacturing an outage for healthy ones.
            await vi.waitFor(() => expect(phases).toEqual([status === 200 ? 'online' : 'auth_failed']));
        } finally {
            unsubscribe();
            await resetServerReachabilitySupervisors();
        }
    });
});
