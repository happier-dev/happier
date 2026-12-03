import { describe, expect, it, vi } from 'vitest';
import {
    markChangedStorageKeys,
    publishStoragePaths,
    subscribeStoragePaths,
} from './storageSubscriptions';

describe('storageSubscriptions changed-key dispatch', () => {
    it('scales keyed property reads with changed ∩ interested keys instead of scanning all subscribed keys', () => {
        const subscribedCount = 1_000;
        const listeners: Array<ReturnType<typeof vi.fn>> = [];
        const unsubscribers: Array<() => void> = [];

        for (let i = 0; i < subscribedCount; i++) {
            const listener = vi.fn();
            listeners.push(listener);
            unsubscribers.push(subscribeStoragePaths([['state', 'workflowRunsById', `run-${i}`]], listener));
        }

        try {
            const base: Record<string, { rev: number }> = {};
            for (let i = 0; i < subscribedCount; i++) {
                base[`run-${i}`] = { rev: 1 };
            }

            // Out-of-window write: only `out-of-window-run` changed; none of the 1,000 subscribed keys changed.
            let propertyReads = 0;
            const prevProxy = new Proxy(base, {
                get(target, prop, receiver) {
                    propertyReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
            const nextOutOfWindow = { ...base, 'out-of-window-run': { rev: 1 } };
            const nextOutProxy = new Proxy(nextOutOfWindow, {
                get(target, prop, receiver) {
                    propertyReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
            markChangedStorageKeys(nextOutProxy, prevProxy, ['out-of-window-run']);

            publishStoragePaths(
                ['state'],
                { workflowRunsById: nextOutProxy },
                { workflowRunsById: prevProxy },
                { kind: 'state', state: {} as any, previous: {} as any },
            );

            expect(propertyReads).toBe(0);
            expect(listeners.every(fn => fn.mock.calls.length === 0)).toBe(true);

            // In-window write: only `run-42` changed.
            propertyReads = 0;
            const nextInWindow = { ...base, 'run-42': { rev: 2 } };
            const nextInProxy = new Proxy(nextInWindow, {
                get(target, prop, receiver) {
                    propertyReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
            markChangedStorageKeys(nextInProxy, prevProxy, ['run-42']);

            publishStoragePaths(
                ['state'],
                { workflowRunsById: nextInProxy },
                { workflowRunsById: prevProxy },
                { kind: 'state', state: {} as any, previous: {} as any },
            );

            // Only `after['run-42']` and `before['run-42']` should be read (2 reads, not 2,000).
            expect(propertyReads).toBe(2);
            expect(listeners[42]).toHaveBeenCalledTimes(1);
            expect(listeners.filter((_, idx) => idx !== 42).every(fn => fn.mock.calls.length === 0)).toBe(true);
        } finally {
            for (const unsub of unsubscribers) unsub();
        }
    });
});
