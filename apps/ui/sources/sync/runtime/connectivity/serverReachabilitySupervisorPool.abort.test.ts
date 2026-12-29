import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import {
    resetServerReachabilitySupervisors,
    startServerReachabilitySupervisor,
    waitForServerReachable,
    peekServerReachabilityState,
    reportServerUnreachable,
    subscribeServerReachabilityState,
    acquireServerReachabilitySupervisor,
} from './serverReachabilitySupervisorPool';

describe('serverReachabilitySupervisorPool (abort semantics)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        vi.spyOn(Math, 'random').mockReturnValue(0);
    });

    afterEach(async () => {
        vi.useRealTimers();
        resetRuntimeFetch();
        await resetServerReachabilitySupervisors();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('rejects waitForServerReachable with an AbortError when aborted', async () => {
        setRuntimeFetch(async (input) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                throw new TypeError('Network request failed');
            }
            return new Response(null, { status: 200, headers: new Headers() });
        });

        await startServerReachabilitySupervisor({ serverUrl: 'https://example.test', token: null });

        const abortController = new AbortController();
        const waitPromise = waitForServerReachable({
            serverUrl: 'https://example.test',
            token: null,
            signal: abortController.signal,
            timeoutMs: 50_000,
        });

        abortController.abort();

        await expect(waitPromise).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('stops retrying an offline Home when its last pending request closes', async () => {
        const fetchHome = vi.fn(async () => { throw new TypeError('Network request failed'); });
        setRuntimeFetch(fetchHome);
        const params = { serverUrl: 'https://example.test', token: null };
        const chooser = new AbortController();
        const other = new AbortController();
        const first = waitForServerReachable({ ...params, signal: chooser.signal }).catch(error => error);
        const second = waitForServerReachable({ ...params, signal: other.signal }).catch(error => error);
        await vi.advanceTimersByTimeAsync(0);
        expect(peekServerReachabilityState(params.serverUrl, params.token)?.phase).toBe('offline');

        chooser.abort();
        await expect(first).resolves.toMatchObject({ name: 'AbortError' });
        expect(peekServerReachabilityState(params.serverUrl, params.token)?.phase).toBe('offline');

        other.abort();
        await expect(second).resolves.toMatchObject({ name: 'AbortError' });
        expect(peekServerReachabilityState(params.serverUrl, params.token)).toBeNull();
        fetchHome.mockClear();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(fetchHome).not.toHaveBeenCalled();
    });

    it('does not turn caller cancellation into a Home outage', async () => {
        setRuntimeFetch(async () => new Response(null, { status: 200 }));
        await startServerReachabilitySupervisor({ serverUrl: 'https://example.test', token: null });

        reportServerUnreachable('https://example.test', new DOMException('Cancelled', 'AbortError'), null);

        expect(peekServerReachabilityState('https://example.test', null)?.phase).toBe('online');
    });

    it('retires an abandoned lease startup and ignores its late refusal after recovery', async () => {
        let answer!: (response: Response) => void;
        let probeSignal: AbortSignal | null | undefined;
        setRuntimeFetch((_input, init) => new Promise<Response>(resolve => {
            answer = resolve;
            probeSignal = init?.signal;
        }));
        const cancellation = new AbortController();
        const first = acquireServerReachabilitySupervisor({
            serverUrl: 'https://example.test', token: 'account-token', signal: cancellation.signal,
        }).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(0);
        try {
            expect(probeSignal?.aborted).toBe(false);
            cancellation.abort();
            await expect(first).resolves.toMatchObject({ name: 'AbortError' });
            expect(peekServerReachabilityState('https://example.test', 'account-token')).toBeNull();
            expect(probeSignal?.aborted).toBe(true);

            setRuntimeFetch(async () => new Response(null, { status: 200 }));
            const recovered = await acquireServerReachabilitySupervisor({ serverUrl: 'https://example.test', token: 'account-token' });
            answer(new Response(null, { status: 401 }));
            await vi.advanceTimersByTimeAsync(0);
            expect(peekServerReachabilityState('https://example.test', 'account-token')?.phase).toBe('online');
            await recovered.release();
        } finally {
            cancellation.abort();
            answer?.(new Response(null, { status: 401 }));
        }
    });

    it('releases startup when the existing wait budget expires without a caller signal', async () => {
        setRuntimeFetch(() => new Promise<Response>(() => {}));
        const first = waitForServerReachable({
            serverUrl: 'https://example.test', token: 'account-token', timeoutMs: 30_000,
        }).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(30_000);
        await expect(first).resolves.toMatchObject({ name: 'ServerReachabilityWaitTimeoutError' });
        expect(peekServerReachabilityState('https://example.test', 'account-token')).toBeNull();
        setRuntimeFetch(async () => new Response(null, { status: 200 }));
        await waitForServerReachable({ serverUrl: 'https://example.test', token: 'account-token', timeoutMs: 30_000 });
        expect(peekServerReachabilityState('https://example.test', 'account-token')?.phase).toBe('online');
    });

    it('releases a canceled lease startup without retiring another live lease observer', async () => {
        let answer!: (response: Response) => void;
        setRuntimeFetch(() => new Promise<Response>(resolve => { answer = resolve; }));
        const cancellation = new AbortController();
        const first = acquireServerReachabilitySupervisor({
            serverUrl: 'https://example.test', token: 'account-token', signal: cancellation.signal,
        }).catch((error: unknown) => error);
        const second = acquireServerReachabilitySupervisor({ serverUrl: 'https://example.test', token: 'account-token' });
        await vi.advanceTimersByTimeAsync(0);
        cancellation.abort();
        await expect(first).resolves.toMatchObject({ name: 'AbortError' });
        expect(peekServerReachabilityState('https://example.test', 'account-token')).not.toBeNull();
        answer(new Response(null, { status: 200 }));
        const lease = await second;
        expect(peekServerReachabilityState('https://example.test', 'account-token')?.phase).toBe('online');
        await lease.release();
    });

    it('cancels one waiter while a slow shared probe continues for another waiter', async () => {
        let answer: (response: Response) => void = () => {};
        setRuntimeFetch(() => new Promise<Response>(resolve => { answer = resolve; }));
        const cancellation = new AbortController();
        let cancelled = false;
        const first = waitForServerReachable({
            serverUrl: 'https://example.test', token: null, signal: cancellation.signal,
        }).catch(error => { cancelled = error instanceof Error && error.name === 'AbortError'; });
        const second = waitForServerReachable({ serverUrl: 'https://example.test', token: null });
        void second.catch(() => {});
        await vi.advanceTimersByTimeAsync(0);
        cancellation.abort();
        await vi.advanceTimersByTimeAsync(0);
        const cancelledBeforeAnswer = cancelled;
        answer(new Response(null, { status: 200 }));
        await vi.advanceTimersByTimeAsync(0);
        await first;
        await second;
        expect(cancelledBeforeAnswer).toBe(true);
        expect(peekServerReachabilityState('https://example.test', null)?.phase).toBe('online');
    });

    it('cancels a cold supervised fetch before shared readiness answers without issuing its request', async () => {
        const { runtimeFetchWithServerReachability } = await import('./serverReachabilityRuntimeFetch');
        let answer: (response: Response) => void = () => {};
        const requested: string[] = [];
        setRuntimeFetch(input => {
            requested.push(String(input));
            return new Promise<Response>(resolve => { answer = resolve; });
        });
        const cancellation = new AbortController();
        let cancelled = false;
        const fetch = runtimeFetchWithServerReachability({
            serverUrl: 'https://example.test', token: null, url: 'https://example.test/v1/features',
            init: { signal: cancellation.signal },
        }).catch(error => { cancelled = error instanceof Error && error.name === 'AbortError'; });
        const continuing = waitForServerReachable({ serverUrl: 'https://example.test', token: null });
        await vi.advanceTimersByTimeAsync(0);
        cancellation.abort();
        await vi.advanceTimersByTimeAsync(0);
        const cancelledBeforeAnswer = cancelled;
        answer(new Response(null, { status: 200 }));
        await vi.advanceTimersByTimeAsync(0);
        await fetch;
        await continuing;
        expect(cancelledBeforeAnswer).toBe(true);
        expect(requested).not.toContain('https://example.test/v1/features');
    });

    it('does not turn a pre-dispatch callback error into network-failure evidence', async () => {
        const { runtimeFetchWithServerReachability } = await import('./serverReachabilityRuntimeFetch');
        setRuntimeFetch(async () => new Response(null, { status: 200 }));
        const unsubscribe = subscribeServerReachabilityState('https://example.test', () => {}, null);
        const callbackError = new Error('Local dispatch callback failed');
        try {
            await expect(runtimeFetchWithServerReachability({
                serverUrl: 'https://example.test', token: null, url: 'https://example.test/v1/features',
                init: {}, onIssued: () => { throw callbackError; },
            })).rejects.toBe(callbackError);
            expect(peekServerReachabilityState('https://example.test', null)?.phase).toBe('online');
        } finally {
            unsubscribe();
        }
    });
});
