import type { StoreApi, UseBoundStore } from 'zustand';
import type { SyncPerformanceTelemetry } from '../runtime/syncPerformanceTelemetry';
import type { StorageSubscriptionScope } from '../domains/state/storageSubscriptions';

type ObservedStore<T> = UseBoundStore<StoreApi<T>> & {
    <U>(selector: (state: T) => U, scope?: StorageSubscriptionScope, equal?: (a: U, b: U) => boolean): U;
    subscribe(listener: (state: T, previous: T) => void, scope?: StorageSubscriptionScope): () => void;
};

export function observeStoragePerformance<T>(store: ObservedStore<T>, telemetry: SyncPerformanceTelemetry): ObservedStore<T> {
    const selectors = new WeakMap<(state: T) => unknown, (state: T) => unknown>();
    const identity = (state: T) => state;

    // Observe actual Zustand notifications on demand (only while telemetry is
    // enabled or a diagnostic listener is attached) so idle production writes
    // never pay for an unconditional root subscription. Never retain values.
    telemetry.registerStorageNotificationSource();
    let stopStoreSubscription: (() => void) | null = null;
    telemetry.subscribeStorageObservationDemand((active) => {
        if (active) {
            if (!stopStoreSubscription) {
                stopStoreSubscription = store.subscribe((state, previous) => {
                    telemetry.count('sync.store.storage.notify');
                    telemetry.recordStoreNotification(state, previous);
                });
            }
        } else if (stopStoreSubscription) {
            stopStoreSubscription();
            stopStoreSubscription = null;
        }
    });

    function useObservedStore(): T;
    function useObservedStore<U>(selector: (state: T) => U, scope?: StorageSubscriptionScope, equal?: (a: U, b: U) => boolean): U;
    function useObservedStore<U>(selector?: (state: T) => U, scope?: StorageSubscriptionScope, equal?: (a: T | U, b: T | U) => boolean): T | U {
        if (!telemetry.isEnabled()) {
            return selector === undefined ? store() : store(selector, scope, equal);
        }
        const select: (state: T) => T | U = selector ?? identity;
        let observed = selectors.get(select);
        if (!observed) {
            // Weak keys preserve wrapper identity without retaining abandoned closures.
            const name = select.name.replace(/[^a-zA-Z0-9_]/g, '') || 'anonymous';
            // Inline closures are recreated on every render. Aggregate by name,
            // not function identity; anonymous selectors deliberately share a bucket.
            const event = `sync.store.storage.selector.${name}`;
            let initialized = false;
            let previous: T | U;
            observed = (state) => {
                if (!telemetry.isEnabled()) return select(state);
                const selected = select(state);
                telemetry.count(event, { initial: initialized ? 0 : 1, changed: initialized && !Object.is(previous, selected) ? 1 : 0 });
                initialized = true;
                previous = selected;
                return selected;
            };
            selectors.set(select, observed);
        }
        // Each cached wrapper is paired with exactly this typed selector key.
        return store(observed as (state: T) => T | U, scope, equal);
    }

    return Object.assign(useObservedStore, store);
}
