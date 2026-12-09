import { describe, expect, it, vi, afterEach } from 'vitest';

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
    vi.clearAllMocks();
});

function mockPlatform(os: 'ios' | 'android' | 'web'): void {
    vi.doMock('react-native', () => ({ Platform: { OS: os } }));
}

async function drainMicrotasks(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

async function runMacrotask(): Promise<void> {
    await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
}

describe('runAfterInteractionsWithFallback on native', () => {
    it('runs inside the current JS task at the microtask checkpoint, ahead of any macrotask', async () => {
        mockPlatform('ios');
        const { runAfterInteractionsWithFallback } = await import('./runAfterInteractionsWithFallback');

        const order: string[] = [];
        setTimeout(() => order.push('macrotask'), 0);
        runAfterInteractionsWithFallback(() => order.push('deferred'));

        expect(order).toEqual([]);

        await drainMicrotasks();
        expect(order).toEqual(['deferred']);

        await runMacrotask();
        expect(order).toEqual(['deferred', 'macrotask']);
    });

    it('schedules no timer: there is no timeout fallback to race the interaction task', async () => {
        mockPlatform('ios');
        const { runAfterInteractionsWithFallback } = await import('./runAfterInteractionsWithFallback');

        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        const fn = vi.fn();
        runAfterInteractionsWithFallback(fn);

        expect(setTimeoutSpy).not.toHaveBeenCalled();
        await drainMicrotasks();
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('cancels the pending native microtask', async () => {
        mockPlatform('android');
        const { runAfterInteractionsWithFallback } = await import('./runAfterInteractionsWithFallback');

        const fn = vi.fn();
        const cancel = runAfterInteractionsWithFallback(fn);
        cancel();

        await drainMicrotasks();
        await runMacrotask();
        expect(fn).not.toHaveBeenCalled();
    });


});

describe('runAfterInteractionsWithFallback on web', () => {
    it('yields a macrotask rather than running synchronously or at the microtask checkpoint', async () => {
        mockPlatform('web');
        const { runAfterInteractionsWithFallback } = await import('./runAfterInteractionsWithFallback');

        const order: string[] = [];
        runAfterInteractionsWithFallback(() => order.push('deferred'));

        expect(order).toEqual([]);
        await drainMicrotasks();
        expect(order).toEqual([]);

        await runMacrotask();
        expect(order).toEqual(['deferred']);
    });

    it('cancels the pending macrotask', async () => {
        mockPlatform('web');
        const { runAfterInteractionsWithFallback } = await import('./runAfterInteractionsWithFallback');

        const fn = vi.fn();
        const cancel = runAfterInteractionsWithFallback(fn);
        cancel();

        await runMacrotask();
        await runMacrotask();
        expect(fn).not.toHaveBeenCalled();
    });
});
