import type { StorageState } from '@/sync/store/types';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';

export type StorageSubscriptionScope = Readonly<{
    [Key in keyof StorageState]?: true | readonly PropertyKey[];
}>;
export const EMPTY_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});

type Notification = Readonly<{ kind: 'state'; state: StorageState; previous: StorageState }>
    | Readonly<{ kind: 'settings'; scope: AccountSettingsScope }>;
type Subscription = { listener: (event: Notification) => void; active: boolean; order: number };
type Node = {
    parent: Node | null;
    key: PropertyKey | undefined;
    children: Map<PropertyKey, Node> | null;
    singleSub: Subscription | null;
    subscriptions: Set<Subscription> | null;
};
const createNode = (parent: Node | null, key: PropertyKey | undefined): Node => ({
    parent,
    key,
    children: null,
    singleSub: null,
    subscriptions: null,
});
const root: Node = createNode(null, undefined);
let nextOrder = 0;

const NOOP_UNSUBSCRIBE = () => {};

function getOrCreateChild(parent: Node, key: PropertyKey): Node {
    let children = parent.children;
    if (children === null) {
        children = new Map();
        parent.children = children;
    }
    let child = children.get(key);
    if (child === undefined) {
        child = createNode(parent, key);
        children.set(key, child);
    }
    return child;
}

function addLeafSubscription(leaf: Node, subscription: Subscription): void {
    const subs = leaf.subscriptions;
    if (subs !== null) {
        subs.add(subscription);
        return;
    }
    const existing = leaf.singleSub;
    if (existing === null) {
        leaf.singleSub = subscription;
        return;
    }
    if (existing === subscription) return;
    const promoted = new Set<Subscription>();
    promoted.add(existing);
    promoted.add(subscription);
    leaf.singleSub = null;
    leaf.subscriptions = promoted;
}

function detachLeafSubscription(leaf: Node, subscription: Subscription): void {
    if (leaf.singleSub === subscription) {
        leaf.singleSub = null;
    } else if (leaf.subscriptions !== null) {
        leaf.subscriptions.delete(subscription);
    }
    let current: Node | null = leaf;
    while (current !== null && current.parent !== null) {
        if (current.singleSub !== null
            || (current.subscriptions !== null && current.subscriptions.size > 0)
            || (current.children !== null && current.children.size > 0)) {
            break;
        }
        const parent: Node = current.parent;
        parent.children?.delete(current.key!);
        current = parent;
    }
}

/** One notification index for live state and addressed persisted Settings demand. No state is stored here. */
export function subscribeStoragePaths(paths: readonly (readonly PropertyKey[])[], listener: (event: Notification) => void): () => void {
    const pathCount = paths.length;
    if (pathCount === 0) return NOOP_UNSUBSCRIBE;
    const subscription: Subscription = { listener, active: true, order: nextOrder++ };

    // Fast path for single-path subscriptions (95%+ of useStorage hooks): zero array/tuple allocations.
    if (pathCount === 1) {
        const path = paths[0]!;
        let leaf = root;
        for (let j = 0; j < path.length; j += 1) {
            leaf = getOrCreateChild(leaf, path[j]!);
        }
        addLeafSubscription(leaf, subscription);
        return () => {
            if (!subscription.active) return;
            subscription.active = false;
            detachLeafSubscription(leaf, subscription);
        };
    }

    const leaves: Node[] = new Array(pathCount);
    for (let i = 0; i < pathCount; i += 1) {
        const path = paths[i]!;
        let current = root;
        for (let j = 0; j < path.length; j += 1) {
            current = getOrCreateChild(current, path[j]!);
        }
        addLeafSubscription(current, subscription);
        leaves[i] = current;
    }
    return () => {
        if (!subscription.active) return;
        subscription.active = false;
        for (let i = 0; i < leaves.length; i += 1) {
            detachLeafSubscription(leaves[i]!, subscription);
        }
    };
}

// Both ends are weak: a live record must not keep the one it replaced, or every earlier version stays in memory.
const changedKeysByObject = new WeakMap<object, WeakMap<object, ReadonlySet<PropertyKey>>>();

/** Attach the writer's exact changed keys for one `(previous -> next)` record transition. */
export function markChangedStorageKeys<T extends object>(
    next: T,
    previous: unknown,
    keys: Iterable<PropertyKey>,
): T {
    if (next === previous || previous === null || typeof previous !== 'object') return next;
    const merged = new Set<PropertyKey>(changedKeysByObject.get(next)?.get(previous));
    for (const key of keys) merged.add(key);
    changedKeysByObject.set(next, new WeakMap([[previous, merged]]));
    return next;
}

const EMPTY_PATH: readonly PropertyKey[] = Object.freeze([]);

function readProperty(value: unknown, key: PropertyKey): unknown {
    return value !== null && typeof value === 'object'
        ? (value as Record<PropertyKey, unknown>)[key]
        : undefined;
}

/** Diff only demanded keys; replacement snapshots and ordinary domain writes use exactly this path. */
export function publishStoragePaths(prefix: readonly PropertyKey[], next: unknown, previous: unknown, event: Notification,
    equal?: (path: readonly PropertyKey[], next: unknown, previous: unknown) => boolean): void {
    let branch: Node | undefined = root;
    for (let i = 0; i < prefix.length; i += 1) {
        branch = branch?.children?.get(prefix[i]!);
    }
    if (!branch) return;
    let firstSingleSub: Subscription | null = null;
    let firstNodeSubscriptions: Set<Subscription> | null = null;
    let ready: Set<Subscription> | null = null;
    const visit = (current: Node, path: readonly PropertyKey[], after: unknown, before: unknown) => {
        if (equal ? equal(path, after, before) : Object.is(after, before)) return;
        const single = current.singleSub;
        if (single !== null) {
            if (ready !== null) {
                ready.add(single);
            } else if (firstNodeSubscriptions !== null) {
                ready = new Set(firstNodeSubscriptions);
                ready.add(single);
            } else if (firstSingleSub === null) {
                firstSingleSub = single;
            } else if (firstSingleSub !== single) {
                ready = new Set([firstSingleSub, single]);
            }
        } else {
            const subs = current.subscriptions;
            if (subs !== null && subs.size > 0) {
                if (ready !== null) {
                    for (const subscription of subs) ready.add(subscription);
                } else if (firstSingleSub !== null) {
                    ready = new Set(subs);
                    ready.add(firstSingleSub);
                } else if (firstNodeSubscriptions === null) {
                    firstNodeSubscriptions = subs;
                } else if (firstNodeSubscriptions !== subs) {
                    ready = new Set(firstNodeSubscriptions);
                    for (const subscription of subs) ready.add(subscription);
                }
            }
        }
        const children = current.children;
        if (children === null || children.size === 0) return;
        const changedKeys = after !== null && typeof after === 'object' && before !== null && typeof before === 'object'
            ? changedKeysByObject.get(after)?.get(before) : undefined;
        if (changedKeys) {
            if (changedKeys.size <= children.size) {
                for (const key of changedKeys) {
                    const child = children.get(key);
                    if (child) visit(child, equal ? [...path, key] : EMPTY_PATH, readProperty(after, key), readProperty(before, key));
                }
            } else {
                for (const [key, child] of children) {
                    if (changedKeys.has(key)) visit(child, equal ? [...path, key] : EMPTY_PATH, readProperty(after, key), readProperty(before, key));
                }
            }
            return;
        }
        for (const [key, child] of children) visit(child, equal ? [...path, key] : EMPTY_PATH, readProperty(after, key), readProperty(before, key));
    };
    visit(branch, equal ? prefix : EMPTY_PATH, next, previous);
    const resolvedReady = ready as Set<Subscription> | null;
    const resolvedSingle = firstSingleSub as Subscription | null;
    const resolvedFirst = firstNodeSubscriptions as Set<Subscription> | null;
    if (resolvedReady === null) {
        if (resolvedSingle !== null) {
            if (!resolvedSingle.active) return;
            try {
                resolvedSingle.listener(event);
            } catch (error) {
                console.error('[storage] Subscriber failed', error);
            }
            return;
        }
        if (!resolvedFirst || resolvedFirst.size === 0) return;
        // A single node's Set is already in strictly ascending registration order;
        // snapshot the order watermark so listeners added mid-dispatch wait for the next write.
        const dispatchWatermark = nextOrder;
        for (const subscription of resolvedFirst) {
            if (!subscription.active || subscription.order >= dispatchWatermark) continue;
            try {
                subscription.listener(event);
            } catch (error) {
                console.error('[storage] Subscriber failed', error);
            }
        }
        return;
    }
    if (resolvedReady.size === 0) return;
    if (resolvedReady.size === 1) {
        const subscription = resolvedReady.values().next().value!;
        if (!subscription.active) return;
        try {
            subscription.listener(event);
        } catch (error) {
            console.error('[storage] Subscriber failed', error);
        }
        return;
    }
    // Keep the existing subscribe contract's registration order across changed keys.
    for (const subscription of [...resolvedReady].sort((left, right) => left.order - right.order)) {
        if (!subscription.active) continue;
        try {
            subscription.listener(event);
        } catch (error) {
            // The state is committed. A consumer failure belongs to that
            // consumer, not to the producer or the remaining subscribers.
            console.error('[storage] Subscriber failed', error);
        }
    }
}

const ROOT_STATE_PATHS: readonly (readonly PropertyKey[])[] = Object.freeze([Object.freeze(['state'])]);

export function storageScopePaths(scope?: StorageSubscriptionScope): readonly (readonly PropertyKey[])[] {
    if (!scope) return ROOT_STATE_PATHS;
    const out: (readonly PropertyKey[])[] = [];
    for (const key in scope) {
        if (!Object.hasOwn(scope, key)) continue;
        const entries = scope[key as keyof StorageState];
        if (entries === true) {
            out.push(['state', key]);
        } else if (entries !== undefined) {
            for (let i = 0; i < entries.length; i += 1) {
                out.push(['state', key, entries[i]!]);
            }
        }
    }
    return out;
}
