import * as React from 'react';
import { createStore } from 'zustand/vanilla';
import { describe, expect, it, vi } from 'vitest';
import type { StorageState } from '@/sync/store/types';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { scopeStorageSubscriptions } from './scopedStorage';
import { markChangedStorageKeys, publishStoragePaths, subscribeStoragePaths } from './storageSubscriptions';

describe('W53-D scopedStorage & storageSubscriptions cost contracts', () => {
    it('2A: reuses one cached Proxy per StorageState snapshot across 40 hooks x 15 updates', async () => {
        const initialSessions: Record<string, { id: string; seq: number }> = {};
        for (let i = 0; i < 40; i += 1) {
            initialSessions[`s-${i}`] = { id: `s-${i}`, seq: 0 };
        }
        const base = createStore<StorageState>(() => ({
            sessions: initialSessions,
            machines: { m1: { id: 'm1', active: true } },
            settings: { theme: 'dark' },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(base);

        const observedSeqs = new Array<number>(40).fill(-1);
        function HookLeaf({ index }: { index: number }) {
            const id = `s-${index}`;
            const seq = scoped(
                (state) => (state.sessions[id] as unknown as { seq: number } | undefined)?.seq ?? -1,
                { sessions: [id] },
            );
            observedSeqs[index] = seq;
            return null;
        }
        function Fleet() {
            return React.createElement(
                React.Fragment,
                null,
                Array.from({ length: 40 }, (_, index) => React.createElement(HookLeaf, { key: index, index })),
            );
        }

        const screen = await renderScreen(React.createElement(Fleet));
        expect(observedSeqs.every((v) => v === 0)).toBe(true);

        const OriginalProxy = globalThis.Proxy;
        let proxyConstructions = 0;
        globalThis.Proxy = new OriginalProxy(OriginalProxy, {
            construct(target, args, newTarget) {
                proxyConstructions += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });

        try {
            // Update all 40 sessions together 15 times so all 40 hooks re-evaluate selectors per state snapshot.
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    const prev = base.getState().sessions;
                    const next: Record<string, { id: string; seq: number }> = {};
                    const changedKeys: string[] = [];
                    for (let i = 0; i < 40; i += 1) {
                        const id = `s-${i}`;
                        next[id] = { id, seq: step };
                        changedKeys.push(id);
                    }
                    markChangedStorageKeys(next, prev, changedKeys);
                    base.setState({ sessions: next } as unknown as Partial<StorageState>);
                });
            }
        } finally {
            globalThis.Proxy = OriginalProxy;
            await screen.unmount();
            standardCleanup();
        }

        console.info(`W53D_2A_METRICS proxyConstructions=${proxyConstructions}`);
        expect(observedSeqs.every((v) => v === 15)).toBe(true);
        // Before fix: allocates a fresh new Proxy(state, proxyHandler) on every single selector read (~1,200+ Proxies).
        // After fix: <= 1 Proxy per distinct StorageState snapshot (15 updates -> <= 20 Proxies).
        expect(proxyConstructions).toBeLessThanOrEqual(20);
    });

    it('2B: dispatches 200 single-path subscribers across 50 publishes with 0 Array.prototype.sort calls while keeping order', () => {
        const orderLog: number[] = [];
        const unsubs: Array<() => void> = [];
        for (let i = 0; i < 200; i += 1) {
            const idx = i;
            unsubs.push(subscribeStoragePaths([['state', 'sessions', 'hot-s1']], () => {
                if (orderLog.length < 200) orderLog.push(idx);
            }));
        }

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        try {
            let prevSessions: Record<string, { seq: number }> = { 'hot-s1': { seq: 0 } };
            for (let step = 1; step <= 50; step += 1) {
                const nextSessions: Record<string, { seq: number }> = { 'hot-s1': { seq: step } };
                markChangedStorageKeys(nextSessions, prevSessions, ['hot-s1']);
                publishStoragePaths(
                    ['state'],
                    { sessions: nextSessions },
                    { sessions: prevSessions },
                    { kind: 'state', state: {} as any, previous: {} as any },
                );
                prevSessions = nextSessions;
            }
        } finally {
            for (const unsub of unsubs) unsub();
        }
        const sortCalls = sortSpy.mock.calls.length;
        sortSpy.mockRestore();

        console.info(`W53D_2B_METRICS sortCalls=${sortCalls}`);
        // Before fix: [...ready].sort(...) runs on every single publish (50 calls).
        expect(sortCalls).toBe(0);
        // Registration order strictly preserved.
        expect(orderLog).toEqual(Array.from({ length: 200 }, (_, i) => i));

        // Multi-node parity: subscribers registered across two different paths still fire in global registration order.
        const multiOrder: string[] = [];
        const u1 = subscribeStoragePaths([['state', 'sessions', 'a']], () => multiOrder.push('first-a'));
        const u2 = subscribeStoragePaths([['state', 'sessions', 'b']], () => multiOrder.push('second-b'));
        const u3 = subscribeStoragePaths([['state', 'sessions', 'a']], () => multiOrder.push('third-a'));
        try {
            publishStoragePaths(
                ['state'],
                { sessions: { a: 2, b: 2 } },
                { sessions: { a: 1, b: 1 } },
                { kind: 'state', state: {} as any, previous: {} as any },
            );
        } finally {
            u1();
            u2();
            u3();
        }
        expect(multiOrder).toEqual(['first-a', 'second-b', 'third-a']);
    });
});
