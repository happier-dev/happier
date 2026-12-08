import type { ReactElement } from 'react';
import { act } from 'react-test-renderer';
import { expect, vi } from 'vitest';

import { renderScreen } from '../render/renderScreen';
import { waitForHomeGovernance } from './homeGovernanceHarness';

type Screen = Awaited<ReturnType<typeof renderScreen>>;
type RequestCounts = Readonly<Record<string, number>>;
type PageTransition = ReactElement | ((screen: Screen) => Promise<void>);

/** Counts transport work for a page while the real request and demand owners are mounted. */
export async function expectHomePageReadCosts(params: Readonly<{
    home: Readonly<{ requests: readonly Readonly<{ path: string }>[] }>;
    mount: () => Promise<Screen>;
    leave: PageTransition;
    returnTo: PageTransition;
    settled: (screen: Screen) => void;
    cold: RequestCounts;
    returning: RequestCounts;
    countAllRequests?: boolean;
    checkIdleTimers?: boolean;
}>): Promise<Screen> {
    const { home, cold, returning } = params;
    const transition = (screen: Screen, next: PageTransition) =>
        typeof next === 'function' ? next(screen) : screen.update(next);
    const paths = new Set([...Object.keys(cold), ...Object.keys(returning)]);
    const count = (start: number) => {
        const result = Object.fromEntries([...paths].map(path => [path, 0]));
        for (const { path } of home.requests.slice(start)) {
            if (params.countAllRequests || paths.has(path)) result[path] = (result[path] ?? 0) + 1;
        }
        return result;
    };
    const assertIdle = async () => {
        const start = home.requests.length;
        if (params.checkIdleTimers !== false) expect(vi.getTimerCount()).toBe(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(home.requests.slice(start)).toEqual([]);
        if (params.checkIdleTimers !== false) expect(vi.getTimerCount()).toBe(0);
    };

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
        const start = home.requests.length;
        const screen = await params.mount();
        await waitForHomeGovernance(() => params.settled(screen));
        await act(async () => {});
        expect(count(start), 'cold open').toEqual(cold);
        await assertIdle();

        await transition(screen, params.leave);
        const returnStart = home.requests.length;
        await transition(screen, params.returnTo);
        await waitForHomeGovernance(() => {
            params.settled(screen);
            expect(count(returnStart), 'return open').toEqual(returning);
        });
        await act(async () => {});
        expect(count(returnStart), 'settled return').toEqual(returning);
        await assertIdle();
        return screen;
    } finally {
        vi.useRealTimers();
    }
}
