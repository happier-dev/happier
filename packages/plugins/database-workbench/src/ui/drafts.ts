/** Row proposals stay in this workbench instance until an explicit successful settlement. */
export function createStagedEdits<T>(groupOf: (change: T) => string = () => '') {
    const rows = new Map<string, { group: string; change: T }>();
    const groupSnapshots = new Map<string, readonly T[]>();
    const empty: readonly T[] = [];
    const groupListeners = new Map<string, Set<() => void>>();
    const rowListeners = new Map<string, Set<() => void>>();
    const dirtyListeners = new Set<(dirty: boolean) => void>();
    let wasDirty = false;
    function subscribe(listeners: Map<string, Set<() => void>>, key: string, listener: () => void) {
        let subscriptions = listeners.get(key);
        if (!subscriptions) { subscriptions = new Set(); listeners.set(key, subscriptions); }
        subscriptions.add(listener);
        return () => { subscriptions.delete(listener); if (!subscriptions.size) listeners.delete(key); };
    }
    function publish(keys: readonly string[], groups: Set<string>) {
        const snapshots = new Map([...groups].map(group => [group, [] as T[]] as const));
        for (const { group, change } of rows.values()) snapshots.get(group)?.push(change);
        for (const [group, changes] of snapshots) {
            if (changes.length) groupSnapshots.set(group, changes);
            else groupSnapshots.delete(group);
        }
        const dirty = rows.size > 0;
        if (dirty !== wasDirty) {
            wasDirty = dirty;
            for (const listener of dirtyListeners) listener(dirty);
        }
        for (const key of keys) for (const listener of rowListeners.get(key) ?? []) listener();
        for (const group of groups) for (const listener of groupListeners.get(group) ?? []) listener();
    }
    function takeBackMany(keys: readonly string[]) {
        const removed: string[] = [];
        const groups = new Set<string>();
        for (const key of keys) {
            const held = rows.get(key);
            if (!held) continue;
            rows.delete(key);
            removed.push(key);
            groups.add(held.group);
        }
        if (removed.length) publish(removed, groups);
    }
    return {
        subscribeRow: (key: string, listener: () => void) => subscribe(rowListeners, key, listener),
        subscribeGroup: (key: string, listener: () => void) => subscribe(groupListeners, key, listener),
        get: (key: string) => rows.get(key)?.change,
        stage(key: string, change: T) {
            const held = rows.get(key);
            if (held && Object.is(held.change, change)) return;
            const group = groupOf(change);
            rows.set(key, { group, change });
            publish([key], new Set(held ? [group, held.group] : [group]));
        },
        takeBack: (key: string) => takeBackMany([key]),
        takeBackMany,
        discard: () => takeBackMany([...rows.keys()]),
        changes: () => [...rows.values()].map(({ change }) => change),
        changesIn: (key: string) => groupSnapshots.get(key) ?? empty,
        subscribeDirty(listener: (dirty: boolean) => void) { dirtyListeners.add(listener); return () => { dirtyListeners.delete(listener); }; },
    };
}
