import * as React from 'react';
import type { StoreApi } from 'zustand';
import { useStoreWithEqualityFn } from 'zustand/traditional';

import type { StorageState } from '@/sync/store/types';
import { publishStoragePaths, storageScopePaths, subscribeStoragePaths, type StorageSubscriptionScope } from './storageSubscriptions';

let selectorReader: ((state: StorageState) => StorageState) | undefined;

/** Domain queries use their captured get(); collect those reads at the same selector boundary. */
export function readStorageState(state: StorageState): StorageState {
    return selectorReader ? selectorReader(state) : state;
}

export type ScopedStorage = Omit<StoreApi<StorageState>, 'subscribe'> & {
    (): StorageState;
    <T>(selector: (state: StorageState) => T, scope?: StorageSubscriptionScope, equal?: (a: T, b: T) => boolean): T;
    subscribe(listener: (state: StorageState, previous: StorageState) => void, scope?: StorageSubscriptionScope): () => void;
};

function areScopeEntriesEqual(
    left: true | readonly PropertyKey[] | undefined,
    right: true | readonly PropertyKey[] | undefined,
): boolean {
    if (left === right) return true;
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (left[i] !== right[i]) return false;
    }
    return true;
}

function areStorageScopesEqual(
    left: StorageSubscriptionScope | undefined,
    right: StorageSubscriptionScope | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    let leftCount = 0;
    for (const key in left) {
        if (!Object.hasOwn(left, key)) continue;
        const leftEntry = left[key as keyof StorageState];
        if (leftEntry === undefined) continue;
        leftCount += 1;
        if (!areScopeEntriesEqual(leftEntry, right[key as keyof StorageState])) return false;
    }
    let rightCount = 0;
    for (const key in right) {
        if (!Object.hasOwn(right, key)) continue;
        if (right[key as keyof StorageState] !== undefined) rightCount += 1;
    }
    return leftCount === rightCount;
}

/** Keep Zustand's state/setter and make its existing subscribe path route by consumed keys. */
export function scopeStorageSubscriptions(store: StoreApi<StorageState>): ScopedStorage {
    store.subscribe((state, previous) => {
        publishStoragePaths(['state'], state, previous, { kind: 'state', state, previous });
    });
    const subscribe: ScopedStorage['subscribe'] = (listener, scope) => subscribeStoragePaths(storageScopePaths(scope), event => {
        if (event.kind === 'state') listener(event.state, event.previous);
    });
    const identity = (state: StorageState) => state;

    function useStorage(): StorageState;
    function useStorage<T>(selector: (state: StorageState) => T, scope?: StorageSubscriptionScope, equal?: (a: T, b: T) => boolean): T;
    function useStorage<T>(selector?: (state: StorageState) => T, scope?: StorageSubscriptionScope, equal?: (a: T | StorageState, b: T | StorageState) => boolean): T | StorageState {
        const select = selector ?? identity;
        const source = React.useMemo(() => {
            let paths: readonly (readonly PropertyKey[])[] = [];
            let stop: (() => void) | undefined;
            let notify: Parameters<StoreApi<StorageState>['subscribe']>[0] | undefined;
            let lastScope: StorageSubscriptionScope | undefined;
            let lastTrackedKeys: PropertyKey[] | null = null;
            let lastWholeState = false;
            let activeKeys: PropertyKey[] | null = null;
            let activeWholeState = false;
            const recordKey = (key: PropertyKey) => {
                const keys = activeKeys;
                if (!keys) return;
                // Most selectors touch 1-3 root keys; linear dedup avoids Set allocation per read.
                for (let i = 0; i < keys.length; i += 1) {
                    if (keys[i] === key) return;
                }
                keys.push(key);
            };
            const proxyHandler: ProxyHandler<StorageState> = {
                get(target, key, receiver) { recordKey(key); return Reflect.get(target, key, receiver); },
                has(target, key) { recordKey(key); return Reflect.has(target, key); },
                ownKeys(target) { activeWholeState = true; return Reflect.ownKeys(target); },
            };
            const bind = () => paths.length > 0
                ? subscribeStoragePaths(paths, event => { if (event.kind === 'state') notify?.(event.state, event.previous); })
                : undefined;
            const sameKeys = (a: readonly PropertyKey[], b: readonly PropertyKey[]): boolean => {
                if (a.length !== b.length) return false;
                for (let i = 0; i < a.length; i += 1) {
                    if (a[i] !== b[i]) return false;
                }
                return true;
            };
            const read = (state: StorageState, select: (state: StorageState) => T | StorageState, scope?: StorageSubscriptionScope) => {
                const keys: PropertyKey[] = [];
                const previousKeys = activeKeys;
                const previousWholeState = activeWholeState;
                activeKeys = keys;
                activeWholeState = false;
                // Only the root is proxied: records, arrays, classes and selector results retain their real identity.
                const view = new Proxy(state, proxyHandler);
                const previousReader = selectorReader;
                selectorReader = input => input === state ? view : new Proxy(input, proxyHandler);
                let value: T | StorageState;
                let wholeState = false;
                try {
                    value = select(view);
                    wholeState = activeWholeState;
                } finally {
                    selectorReader = previousReader;
                    activeKeys = previousKeys;
                    activeWholeState = previousWholeState;
                }
                const whole = value === view || wholeState;
                // Steady-state fast path: skip demandedKeys/Object.fromEntries/storageScopePaths
                // whenever the selector accessed the exact same root keys under the same scope.
                if (
                    lastTrackedKeys !== null
                    && whole === lastWholeState
                    && scope === lastScope
                    && (whole || sameKeys(keys, lastTrackedKeys))
                ) {
                    return value === view ? state : value;
                }
                let nextPaths: readonly (readonly PropertyKey[])[];
                if (whole) {
                    nextPaths = [['state']];
                } else if (scope === undefined) {
                    nextPaths = keys.map(key => ['state', key]);
                } else {
                    const scopeObj: Record<PropertyKey, true | readonly PropertyKey[]> = {};
                    for (let i = 0; i < keys.length; i += 1) {
                        const key = keys[i] as keyof StorageState;
                        scopeObj[key] = scope[key] ?? true;
                    }
                    for (const key in scope) {
                        if (!Object.hasOwn(scope, key)) continue;
                        if (!(key in scopeObj)) {
                            const entry = scope[key as keyof StorageState];
                            if (entry !== undefined) scopeObj[key] = entry;
                        }
                    }
                    nextPaths = storageScopePaths(scopeObj as StorageSubscriptionScope);
                }
                lastScope = scope;
                lastWholeState = whole;
                lastTrackedKeys = keys;
                const changed = paths.length !== nextPaths.length || paths.some((path, index) =>
                    path.length !== nextPaths[index].length || path.some((key, part) => key !== nextPaths[index][part]));
                if (changed) {
                    paths = nextPaths;
                    if (notify) { stop?.(); stop = bind(); }
                }
                return value === view ? state : value;
            };
            return {
                getState: store.getState,
                getInitialState: store.getInitialState,
                select: read,
                subscribe(listener: Parameters<StoreApi<StorageState>['subscribe']>[0]) {
                    notify = listener;
                    stop = bind();
                    return () => { stop?.(); stop = undefined; notify = undefined; };
                },
            };
        }, []);
        // Stabilize structurally equal scope literals so inline scopes keep both the steady-state
        // path-tracking fast path and `read` callback identity across parent re-renders.
        const stableScopeRef = React.useRef<StorageSubscriptionScope | undefined>(scope);
        if (!areStorageScopesEqual(stableScopeRef.current, scope)) {
            stableScopeRef.current = scope;
        }
        const stableScope = stableScopeRef.current;
        // The source owns the subscription lifetime; each render supplies its current closure and scope.
        const read = React.useCallback((state: StorageState) => source.select(state, select, stableScope), [source, select, stableScope]);
        return useStoreWithEqualityFn(source, read, equal);
    }
    return Object.assign(useStorage, store, { subscribe, getState: () => readStorageState(store.getState()) });
}
