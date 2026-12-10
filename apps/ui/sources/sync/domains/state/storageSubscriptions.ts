import type { StorageState } from '@/sync/store/types';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';

export type StorageSubscriptionScope = Readonly<{
    [Key in keyof StorageState]?: true | readonly PropertyKey[];
}>;
type Notification = Readonly<{ kind: 'state'; state: StorageState; previous: StorageState }>
    | Readonly<{ kind: 'settings'; scope: AccountSettingsScope }>;
type Subscription = { listener: (event: Notification) => void; active: boolean; order: number };
type Node = { children: Map<PropertyKey, Node>; subscriptions: Set<Subscription> };
const node = (): Node => ({ children: new Map(), subscriptions: new Set() });
const root = node();
let nextOrder = 0;

const NOOP_UNSUBSCRIBE = () => {};

/** One notification index for live state and addressed persisted Settings demand. No state is stored here. */
export function subscribeStoragePaths(paths: readonly (readonly PropertyKey[])[], listener: (event: Notification) => void): () => void {
    const pathCount = paths.length;
    if (pathCount === 0) return NOOP_UNSUBSCRIBE;
    const subscription: Subscription = { listener, active: true, order: nextOrder++ };

    // Fast path for single-path subscriptions (95%+ of useStorage hooks): zero array/tuple allocations.
    if (pathCount === 1) {
        const path = paths[0]!;
        const len = path.length;
        if (len === 1) {
            const k0 = path[0]!;
            let n1 = root.children.get(k0);
            if (!n1) { n1 = node(); root.children.set(k0, n1); }
            n1.subscriptions.add(subscription);
            const leaf = n1;
            return () => {
                if (!subscription.active) return;
                subscription.active = false;
                leaf.subscriptions.delete(subscription);
                if (leaf.subscriptions.size === 0 && leaf.children.size === 0) {
                    root.children.delete(k0);
                }
            };
        }
        if (len === 2) {
            const k0 = path[0]!;
            const k1 = path[1]!;
            let n1 = root.children.get(k0);
            if (!n1) { n1 = node(); root.children.set(k0, n1); }
            let n2 = n1.children.get(k1);
            if (!n2) { n2 = node(); n1.children.set(k1, n2); }
            n2.subscriptions.add(subscription);
            const p1 = n1;
            const leaf = n2;
            return () => {
                if (!subscription.active) return;
                subscription.active = false;
                leaf.subscriptions.delete(subscription);
                if (leaf.subscriptions.size === 0 && leaf.children.size === 0) {
                    p1.children.delete(k1);
                    if (p1.subscriptions.size === 0 && p1.children.size === 0) {
                        root.children.delete(k0);
                    }
                }
            };
        }
        if (len === 3) {
            const k0 = path[0]!;
            const k1 = path[1]!;
            const k2 = path[2]!;
            let n1 = root.children.get(k0);
            if (!n1) { n1 = node(); root.children.set(k0, n1); }
            let n2 = n1.children.get(k1);
            if (!n2) { n2 = node(); n1.children.set(k1, n2); }
            let n3 = n2.children.get(k2);
            if (!n3) { n3 = node(); n2.children.set(k2, n3); }
            n3.subscriptions.add(subscription);
            const p1 = n1;
            const p2 = n2;
            const leaf = n3;
            return () => {
                if (!subscription.active) return;
                subscription.active = false;
                leaf.subscriptions.delete(subscription);
                if (leaf.subscriptions.size === 0 && leaf.children.size === 0) {
                    p2.children.delete(k2);
                    if (p2.subscriptions.size === 0 && p2.children.size === 0) {
                        p1.children.delete(k1);
                        if (p1.subscriptions.size === 0 && p1.children.size === 0) {
                            root.children.delete(k0);
                        }
                    }
                }
            };
        }
    }

    const branches: { current: Node; parents: [Node, PropertyKey, Node][] }[] = new Array(pathCount);
    for (let i = 0; i < pathCount; i += 1) {
        const path = paths[i]!;
        let current = root;
        const parents: [Node, PropertyKey, Node][] = new Array(path.length);
        for (let j = 0; j < path.length; j += 1) {
            const key = path[j]!;
            let child = current.children.get(key);
            if (!child) { child = node(); current.children.set(key, child); }
            parents[j] = [current, key, child];
            current = child;
        }
        current.subscriptions.add(subscription);
        branches[i] = { current, parents };
    }
    return () => {
        if (!subscription.active) return;
        subscription.active = false;
        for (let i = 0; i < branches.length; i += 1) {
            const { current, parents } = branches[i]!;
            current.subscriptions.delete(subscription);
            for (let j = parents.length - 1; j >= 0; j -= 1) {
                const [parent, key, child] = parents[j]!;
                if (child.subscriptions.size || child.children.size) break;
                parent.children.delete(key);
            }
        }
    };
}

type ChangedKeyHint = Readonly<{ previous: unknown; keys: ReadonlySet<PropertyKey> }>;
const changedKeysByObject = new WeakMap<object, ChangedKeyHint>();

/** Attach the writer's exact changed keys for one `(previous -> next)` record transition. */
export function markChangedStorageKeys<T extends object>(
    next: T,
    previous: unknown,
    keys: Iterable<PropertyKey>,
): T {
    if (next === previous) return next;
    const existing = changedKeysByObject.get(next);
    const merged = new Set<PropertyKey>(existing && existing.previous === previous ? existing.keys : undefined);
    for (const key of keys) merged.add(key);
    changedKeysByObject.set(next, { previous, keys: merged });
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
    for (const key of prefix) branch = branch?.children.get(key);
    if (!branch) return;
    let firstNodeSubscriptions: Set<Subscription> | null = null;
    let ready: Set<Subscription> | null = null;
    const visit = (current: Node, path: readonly PropertyKey[], after: unknown, before: unknown) => {
        if (equal ? equal(path, after, before) : Object.is(after, before)) return;
        if (current.subscriptions.size > 0) {
            if (ready !== null) {
                for (const subscription of current.subscriptions) ready.add(subscription);
            } else if (firstNodeSubscriptions === null) {
                firstNodeSubscriptions = current.subscriptions;
            } else if (firstNodeSubscriptions !== current.subscriptions) {
                ready = new Set(firstNodeSubscriptions);
                for (const subscription of current.subscriptions) ready.add(subscription);
            }
        }
        if (current.children.size === 0) return;
        const hint = after !== null && typeof after === 'object' ? changedKeysByObject.get(after) : undefined;
        if (hint && hint.previous === before) {
            if (hint.keys.size <= current.children.size) {
                for (const key of hint.keys) {
                    const child = current.children.get(key);
                    if (child) visit(child, equal ? [...path, key] : EMPTY_PATH, readProperty(after, key), readProperty(before, key));
                }
            } else {
                for (const [key, child] of current.children) {
                    if (hint.keys.has(key)) visit(child, equal ? [...path, key] : EMPTY_PATH, readProperty(after, key), readProperty(before, key));
                }
            }
            return;
        }
        for (const [key, child] of current.children) visit(child, equal ? [...path, key] : EMPTY_PATH, readProperty(after, key), readProperty(before, key));
    };
    visit(branch, equal ? prefix : EMPTY_PATH, next, previous);
    const resolvedReady = ready as Set<Subscription> | null;
    const resolvedFirst = firstNodeSubscriptions as Set<Subscription> | null;
    if (resolvedReady === null) {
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

export function storageScopePaths(scope?: StorageSubscriptionScope): readonly (readonly PropertyKey[])[] {
    if (!scope) return [['state']];
    return Object.entries(scope).flatMap(([key, entries]) => entries === true
        ? [['state', key]] : entries?.map(entry => ['state', key, entry]) ?? []);
}
