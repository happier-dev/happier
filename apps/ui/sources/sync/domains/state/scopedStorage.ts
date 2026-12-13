import * as React from 'react';
import type { StoreApi } from 'zustand';

import type { StorageState } from '@/sync/store/types';
import { publishStoragePaths, storageScopePaths, subscribeStoragePaths, type StorageSubscriptionScope } from './storageSubscriptions';

const TRACKING_INACTIVE = Symbol('trackingInactive');
const NO_TRACKED_KEY = Symbol('noTrackedKey');
const WHOLE_STATE_PATHS: readonly (readonly PropertyKey[])[] = Object.freeze([Object.freeze(['state'])]);
const singleRootPathByKey = new Map<PropertyKey, readonly (readonly PropertyKey[])[]>();

function getSingleRootPath(key: PropertyKey): readonly (readonly PropertyKey[])[] {
    let cached = singleRootPathByKey.get(key);
    if (!cached) {
        cached = Object.freeze([Object.freeze(['state', key])]);
        singleRootPathByKey.set(key, cached);
    }
    return cached;
}

let selectorReader: ((state: StorageState) => StorageState) | undefined;
let activeFirstKey: PropertyKey | typeof TRACKING_INACTIVE | typeof NO_TRACKED_KEY = TRACKING_INACTIVE;
const scratchExtraKeys: PropertyKey[] = [];
let activeExtraCount = 0;
let activeWholeState = false;

const proxyByState = new WeakMap<StorageState, StorageState>();
let lastProxyState: StorageState | null = null;
let lastProxyView: StorageState | null = null;

function recordTrackedKey(key: PropertyKey): void {
    const first = activeFirstKey;
    if (first === TRACKING_INACTIVE || first === key) return;
    if (first === NO_TRACKED_KEY) {
        activeFirstKey = key;
        return;
    }
    // Most selectors touch 1-3 root keys; linear dedup in a shared scratch buffer
    // avoids per-read Array and Set allocations on steady-state multi-key reads.
    for (let i = 0; i < activeExtraCount; i += 1) {
        if (scratchExtraKeys[i] === key) return;
    }
    scratchExtraKeys[activeExtraCount] = key;
    activeExtraCount += 1;
}

const rootProxyHandler: ProxyHandler<StorageState> = {
    get(target, key) {
        const first = activeFirstKey;
        if (first !== TRACKING_INACTIVE && first !== key) {
            if (first === NO_TRACKED_KEY) {
                activeFirstKey = key;
            } else {
                recordTrackedKey(key);
            }
        }
        return (target as unknown as Record<PropertyKey, unknown>)[key];
    },
    has(target, key) {
        recordTrackedKey(key);
        return key in target;
    },
    ownKeys(target) {
        if (activeFirstKey !== TRACKING_INACTIVE) activeWholeState = true;
        return Reflect.ownKeys(target);
    },
};

function getTrackedStateProxy(state: StorageState): StorageState {
    if (state === lastProxyState && lastProxyView !== null) {
        return lastProxyView;
    }
    let proxy = proxyByState.get(state);
    if (!proxy) {
        proxy = new Proxy(state, rootProxyHandler);
        proxyByState.set(state, proxy);
    }
    lastProxyState = state;
    lastProxyView = proxy;
    return proxy;
}

function sameTrackedKeyList(
    firstKey: PropertyKey,
    extraKeys: readonly PropertyKey[],
    extraCount: number,
    lastKeys: readonly PropertyKey[],
): boolean {
    if (lastKeys.length !== 1 + extraCount) return false;
    if (lastKeys[0] !== firstKey) return false;
    for (let i = 0; i < extraCount; i += 1) {
        if (lastKeys[i + 1] !== extraKeys[i]) return false;
    }
    return true;
}

function appendScopePaths(
    out: (readonly PropertyKey[])[],
    key: PropertyKey,
    entry: true | readonly PropertyKey[] | undefined,
): void {
    if (entry === undefined || entry === true) {
        out.push(['state', key]);
        return;
    }
    for (let i = 0; i < entry.length; i += 1) {
        out.push(['state', key, entry[i]!]);
    }
}

function buildNextPathsForScopedRead(
    firstKey: PropertyKey | typeof NO_TRACKED_KEY,
    extraKeys: readonly PropertyKey[] | null,
    scope: StorageSubscriptionScope,
): readonly (readonly PropertyKey[])[] {
    const out: (readonly PropertyKey[])[] = [];
    if (firstKey !== NO_TRACKED_KEY) {
        appendScopePaths(out, firstKey, scope[firstKey as keyof StorageState]);
        if (extraKeys !== null) {
            for (let i = 0; i < extraKeys.length; i += 1) {
                const key = extraKeys[i]!;
                appendScopePaths(out, key, scope[key as keyof StorageState]);
            }
        }
    }
    for (const key in scope) {
        if (!Object.hasOwn(scope, key)) continue;
        if (key === firstKey) continue;
        if (extraKeys !== null && extraKeys.includes(key)) continue;
        const entry = scope[key as keyof StorageState];
        if (entry !== undefined) {
            appendScopePaths(out, key, entry);
        }
    }
    return out;
}

function arePathsEqual(
    prev: readonly (readonly PropertyKey[])[],
    next: readonly (readonly PropertyKey[])[],
): boolean {
    if (prev === next) return true;
    const len = prev.length;
    if (len !== next.length) return false;
    for (let i = 0; i < len; i += 1) {
        const left = prev[i]!;
        const right = next[i]!;
        if (left === right) continue;
        const partLen = left.length;
        if (partLen !== right.length) return false;
        for (let j = 0; j < partLen; j += 1) {
            if (left[j] !== right[j]) return false;
        }
    }
    return true;
}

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

const EMPTY_PATHS: readonly (readonly PropertyKey[])[] = Object.freeze([]);

function isTrackedRootKeyUnchanged(
    nextRecord: Record<PropertyKey, unknown>,
    prevRecord: Record<PropertyKey, unknown>,
    key: PropertyKey,
    scope: StorageSubscriptionScope | undefined,
): boolean {
    const nextRoot = nextRecord[key];
    const prevRoot = prevRecord[key];
    if (nextRoot === prevRoot) return true;
    if (scope === undefined) return false;
    const entry = scope[key as keyof StorageState];
    if (!Array.isArray(entry)) return false;
    if (nextRoot === null || prevRoot === null || typeof nextRoot !== 'object' || typeof prevRoot !== 'object') {
        return false;
    }
    const nextMap = nextRoot as Record<PropertyKey, unknown>;
    const prevMap = prevRoot as Record<PropertyKey, unknown>;
    for (let i = 0; i < entry.length; i += 1) {
        const subKey = entry[i]!;
        if (!Object.is(nextMap[subKey], prevMap[subKey])) return false;
    }
    return true;
}

/** A declared scope names inputs the selector may read opaquely, so a change there re-runs it. */
function isDeclaredScopeUnchanged(
    nextRecord: Record<PropertyKey, unknown>,
    prevRecord: Record<PropertyKey, unknown>,
    scope: StorageSubscriptionScope | undefined,
): boolean {
    if (scope === undefined) return true;
    for (const key in scope) {
        if (!Object.hasOwn(scope, key) || scope[key as keyof StorageState] === undefined) continue;
        if (!isTrackedRootKeyUnchanged(nextRecord, prevRecord, key, scope)) return false;
    }
    return true;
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
        const ownerRef = React.useRef<{
            select: (state: StorageState) => T | StorageState;
            scope: StorageSubscriptionScope | undefined;
            equal: ((a: T | StorageState, b: T | StorageState) => boolean) | undefined;
            subscribe: (onStoreChange: () => void) => () => void;
            getSelection: () => T | StorageState;
            getServerSelection: () => T | StorageState;
        } | null>(null);
        let owner = ownerRef.current;
        if (owner === null) {
            let paths: readonly (readonly PropertyKey[])[] = EMPTY_PATHS;
            let stop: (() => void) | undefined;
            let notify: (() => void) | undefined;
            let lastScope: StorageSubscriptionScope | undefined;
            // 0 = uninitialized, 1 = whole state, 2 = 0 keys, 3 = single key, 4 = multi keys
            let lastTrackedMode = 0;
            let lastSingleKey: PropertyKey | typeof NO_TRACKED_KEY = NO_TRACKED_KEY;
            let lastMultiKeys: PropertyKey[] | null = null;
            let hasSnapshot = false;
            let lastState: StorageState | undefined;
            let lastSelect: ((state: StorageState) => T | StorageState) | undefined;
            let lastReadScope: StorageSubscriptionScope | undefined;
            let lastValue: T | StorageState = undefined as unknown as T | StorageState;
            const bind = () => paths.length > 0
                ? subscribeStoragePaths(paths, event => { if (event.kind === 'state') notify?.(); })
                : undefined;
            const read = (state: StorageState, currentSelect: (state: StorageState) => T | StorageState, currentScope?: StorageSubscriptionScope): T | StorageState => {
                if (currentSelect === identity) {
                    if (lastTrackedMode !== 1 || currentScope !== lastScope) {
                        lastTrackedMode = 1;
                        lastSingleKey = NO_TRACKED_KEY;
                        lastMultiKeys = null;
                        lastScope = currentScope;
                        if (!arePathsEqual(paths, WHOLE_STATE_PATHS)) {
                            paths = WHOLE_STATE_PATHS;
                            if (notify) { stop?.(); stop = bind(); }
                        }
                    }
                    return state;
                }
                const previousFirstKey = activeFirstKey;
                const previousExtraCount = activeExtraCount;
                const savedPreviousExtras = previousFirstKey !== TRACKING_INACTIVE && previousExtraCount > 0
                    ? scratchExtraKeys.slice(0, previousExtraCount)
                    : null;
                const previousWholeState = activeWholeState;
                activeFirstKey = NO_TRACKED_KEY;
                activeExtraCount = 0;
                activeWholeState = false;
                // Reuse one root Proxy per StorageState snapshot across all mounted selectors.
                const view = getTrackedStateProxy(state);
                const previousReader = selectorReader;
                selectorReader = getTrackedStateProxy;
                const restoreTracking = () => {
                    selectorReader = previousReader;
                    activeFirstKey = previousFirstKey;
                    activeWholeState = previousWholeState;
                    if (savedPreviousExtras !== null) {
                        for (let i = 0; i < savedPreviousExtras.length; i += 1) {
                            scratchExtraKeys[i] = savedPreviousExtras[i]!;
                        }
                        activeExtraCount = savedPreviousExtras.length;
                    } else {
                        activeExtraCount = previousExtraCount;
                    }
                };
                let value: T | StorageState;
                try {
                    value = currentSelect(view);
                } catch (error) {
                    restoreTracking();
                    throw error;
                }
                const firstKey = activeFirstKey as PropertyKey | typeof NO_TRACKED_KEY;
                const extraCount = activeExtraCount;
                const wholeState = activeWholeState;
                const whole = value === view || wholeState;
                // Steady-state fast path: single- and multi-key selectors verify tracked keys with zero allocations.
                if (currentScope === lastScope) {
                    if (whole) {
                        if (lastTrackedMode === 1) {
                            restoreTracking();
                            return value === view ? state : value;
                        }
                    } else if (extraCount === 0) {
                        if (firstKey === NO_TRACKED_KEY) {
                            if (lastTrackedMode === 2) {
                                restoreTracking();
                                return value;
                            }
                        } else if (lastTrackedMode === 3 && firstKey === lastSingleKey) {
                            restoreTracking();
                            return value;
                        }
                    } else if (
                        lastTrackedMode === 4
                        && lastMultiKeys !== null
                        && firstKey !== NO_TRACKED_KEY
                        && sameTrackedKeyList(firstKey, scratchExtraKeys, extraCount, lastMultiKeys)
                    ) {
                        restoreTracking();
                        return value;
                    }
                }
                const trackedExtraKeys = extraCount > 0 ? scratchExtraKeys.slice(0, extraCount) : null;
                restoreTracking();
                let nextPaths: readonly (readonly PropertyKey[])[];
                if (whole) {
                    nextPaths = WHOLE_STATE_PATHS;
                    lastTrackedMode = 1;
                    lastSingleKey = NO_TRACKED_KEY;
                    lastMultiKeys = null;
                } else if (currentScope === undefined) {
                    if (firstKey === NO_TRACKED_KEY) {
                        nextPaths = EMPTY_PATHS;
                        lastTrackedMode = 2;
                        lastSingleKey = NO_TRACKED_KEY;
                        lastMultiKeys = null;
                    } else if (trackedExtraKeys === null) {
                        nextPaths = getSingleRootPath(firstKey);
                        lastTrackedMode = 3;
                        lastSingleKey = firstKey;
                        lastMultiKeys = null;
                    } else {
                        const multiPaths: (readonly PropertyKey[])[] = new Array(1 + trackedExtraKeys.length);
                        const multiKeys: PropertyKey[] = new Array(1 + trackedExtraKeys.length);
                        multiPaths[0] = ['state', firstKey];
                        multiKeys[0] = firstKey;
                        for (let i = 0; i < trackedExtraKeys.length; i += 1) {
                            const key = trackedExtraKeys[i]!;
                            multiPaths[i + 1] = ['state', key];
                            multiKeys[i + 1] = key;
                        }
                        nextPaths = multiPaths;
                        lastTrackedMode = 4;
                        lastSingleKey = NO_TRACKED_KEY;
                        lastMultiKeys = multiKeys;
                    }
                } else {
                    nextPaths = buildNextPathsForScopedRead(firstKey, trackedExtraKeys, currentScope);
                    if (firstKey === NO_TRACKED_KEY) {
                        lastTrackedMode = 2;
                        lastSingleKey = NO_TRACKED_KEY;
                        lastMultiKeys = null;
                    } else if (trackedExtraKeys === null) {
                        lastTrackedMode = 3;
                        lastSingleKey = firstKey;
                        lastMultiKeys = null;
                    } else {
                        const multiKeys: PropertyKey[] = new Array(1 + trackedExtraKeys.length);
                        multiKeys[0] = firstKey;
                        for (let i = 0; i < trackedExtraKeys.length; i += 1) {
                            multiKeys[i + 1] = trackedExtraKeys[i]!;
                        }
                        lastTrackedMode = 4;
                        lastSingleKey = NO_TRACKED_KEY;
                        lastMultiKeys = multiKeys;
                    }
                }
                lastScope = currentScope;
                if (!arePathsEqual(paths, nextPaths)) {
                    paths = nextPaths;
                    if (notify) { stop?.(); stop = bind(); }
                }
                return value === view ? state : value;
            };
            const evaluate = (state: StorageState): T | StorageState => {
                const currentSelect = owner!.select;
                const currentScope = owner!.scope;
                if (hasSnapshot && currentSelect === lastSelect && currentScope === lastReadScope) {
                    if (state === lastState) {
                        return lastValue;
                    }
                    const nextRecord = state as unknown as Record<PropertyKey, unknown>;
                    const prevRecord = lastState as unknown as Record<PropertyKey, unknown> | undefined;
                    if (prevRecord !== undefined && isDeclaredScopeUnchanged(nextRecord, prevRecord, currentScope)) {
                        if (lastTrackedMode === 2) {
                            lastState = state;
                            return lastValue;
                        }
                        if (
                            lastTrackedMode === 3
                            && lastSingleKey !== NO_TRACKED_KEY
                            && isTrackedRootKeyUnchanged(nextRecord, prevRecord, lastSingleKey, currentScope)
                        ) {
                            lastState = state;
                            return lastValue;
                        }
                        if (lastTrackedMode === 4 && lastMultiKeys !== null) {
                            let allTrackedUnchanged = true;
                            for (let i = 0; i < lastMultiKeys.length; i += 1) {
                                const trackedKey = lastMultiKeys[i]!;
                                if (!isTrackedRootKeyUnchanged(nextRecord, prevRecord, trackedKey, currentScope)) {
                                    allTrackedUnchanged = false;
                                    break;
                                }
                            }
                            if (allTrackedUnchanged) {
                                lastState = state;
                                return lastValue;
                            }
                        }
                    }
                }
                const nextValue = read(state, currentSelect, currentScope);
                const currentEqual = owner!.equal;
                if (hasSnapshot && (Object.is(lastValue, nextValue) || (currentEqual !== undefined && currentEqual(lastValue, nextValue)))) {
                    lastState = state;
                    lastSelect = currentSelect;
                    lastReadScope = currentScope;
                    return lastValue;
                }
                hasSnapshot = true;
                lastState = state;
                lastSelect = currentSelect;
                lastReadScope = currentScope;
                lastValue = nextValue;
                return nextValue;
            };
            owner = {
                select,
                scope,
                equal,
                subscribe(onStoreChange: () => void) {
                    notify = onStoreChange;
                    stop = bind();
                    return () => { stop?.(); stop = undefined; notify = undefined; };
                },
                getSelection: () => evaluate(store.getState()),
                getServerSelection: () => evaluate(store.getInitialState()),
            };
            ownerRef.current = owner;
        } else {
            owner.select = select;
            owner.equal = equal;
            if (!areStorageScopesEqual(owner.scope, scope)) {
                owner.scope = scope;
            }
        }
        return React.useSyncExternalStore(owner.subscribe, owner.getSelection, owner.getServerSelection);
    }
    return Object.assign(useStorage, store, { subscribe, getState: () => readStorageState(store.getState()) });
}
