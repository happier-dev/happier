import * as React from 'react';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export function TranscriptScreenContentDemand(props: Readonly<{ children: React.ReactNode }>) {
    return <TranscriptContentDemandProvider enabled={useLayoutPresentationActive()}>{props.children}</TranscriptContentDemandProvider>;
}

type TranscriptContentDemandNode = Readonly<{
    getSnapshot: () => boolean;
    subscribe: (listener: () => void) => () => void;
}>;

type SubscriptionEntry = {
    listener: () => void;
    detach: () => void;
};

const NO_SUBSCRIPTION = () => () => undefined;

const ALWAYS_DEMANDED_NODE: TranscriptContentDemandNode = Object.freeze({
    getSnapshot: () => true,
    subscribe: NO_SUBSCRIPTION,
});

const TranscriptRowContentDemandContext = React.createContext<TranscriptContentDemandNode>(ALWAYS_DEMANDED_NODE);

export type TranscriptRendererContentDemand = Readonly<{
    isViewable: (key: string) => boolean;
    subscribe: (key: string, listener: () => void) => () => void;
    publish: (keys: readonly string[]) => void;
}>;

function notifyKeyListeners(listenersByKey: Map<string, Set<() => void>>, key: string): void {
    const listeners = listenersByKey.get(key);
    if (!listeners || listeners.size === 0) return;
    for (const listener of [...listeners]) listener();
}

/** A renderer-local projection of its existing viewability publication, never a geometry reader. */
export function createTranscriptRendererContentDemand(): TranscriptRendererContentDemand {
    let viewableKeys: ReadonlySet<string> = new Set();
    const listenersByKey = new Map<string, Set<() => void>>();
    return {
        isViewable: (key: string) => viewableKeys.has(key),
        subscribe: (key: string, listener: () => void) => {
            const listeners = listenersByKey.get(key) ?? new Set();
            listeners.add(listener);
            listenersByKey.set(key, listeners);
            return () => {
                listeners.delete(listener);
                if (listeners.size === 0) listenersByKey.delete(key);
            };
        },
        publish: (keys: readonly string[]) => {
            const next = new Set(keys);
            const previous = viewableKeys;
            viewableKeys = next;
            for (const key of previous) {
                if (!next.has(key)) notifyKeyListeners(listenersByKey, key);
            }
            for (const key of next) {
                if (!previous.has(key)) notifyKeyListeners(listenersByKey, key);
            }
        },
    };
}

const TranscriptRendererContentDemandContext = React.createContext<TranscriptRendererContentDemand | null>(null);

export function TranscriptRendererContentDemandProvider(props: Readonly<{
    demand: TranscriptRendererContentDemand;
    children: React.ReactNode;
}>): React.ReactElement {
    return (
        <TranscriptRendererContentDemandContext.Provider value={props.demand}>
            {props.children}
        </TranscriptRendererContentDemandContext.Provider>
    );
}

/** Direct detail views demand content; virtualized rows subscribe only at the leaf that reads demand. */
export function useTranscriptRowContentDemand(itemKey?: string): boolean {
    const node = React.useContext(TranscriptRowContentDemandContext);
    const demand = React.useContext(TranscriptRendererContentDemandContext);
    const subscribeForKey = React.useCallback((listener: () => void) => {
        if (itemKey === undefined) return node.subscribe(listener);
        if (!demand) return NO_SUBSCRIPTION();
        const unsubNode = node.subscribe(() => {
            if (demand.isViewable(itemKey)) listener();
        });
        const unsubDemand = demand.subscribe(itemKey, () => {
            if (node.getSnapshot()) listener();
        });
        return () => {
            unsubNode();
            unsubDemand();
        };
    }, [demand, itemKey, node]);
    const getSnapshotForKey = React.useCallback(() => (
        itemKey === undefined
            ? node.getSnapshot()
            : node.getSnapshot() && demand?.isViewable(itemKey) === true
    ), [demand, itemKey, node]);
    const subscribe = itemKey === undefined ? node.subscribe : subscribeForKey;
    const getSnapshot = itemKey === undefined ? node.getSnapshot : getSnapshotForKey;
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type EnabledDemandState = {
    enabled: boolean;
    parent: TranscriptContentDemandNode;
    subscriptions: Set<SubscriptionEntry>;
};

function attachEnabledDemandListener(state: EnabledDemandState, listener: () => void): () => void {
    return state.parent.subscribe(() => {
        if (state.enabled) listener();
    });
}

export function TranscriptContentDemandProvider(props: Readonly<{
    enabled: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    const parentNode = React.useContext(TranscriptRowContentDemandContext);
    const stateRef = React.useRef<EnabledDemandState | null>(null);
    if (stateRef.current === null) {
        stateRef.current = {
            enabled: props.enabled,
            parent: parentNode,
            subscriptions: new Set(),
        };
    }
    const state = stateRef.current;
    state.enabled = props.enabled;
    state.parent = parentNode;

    const committedRef = React.useRef<{ enabled: boolean; parent: TranscriptContentDemandNode }>({
        enabled: props.enabled,
        parent: parentNode,
    });

    const nodeRef = React.useRef<TranscriptContentDemandNode | null>(null);
    if (nodeRef.current === null) {
        nodeRef.current = {
            getSnapshot: () => state.enabled && state.parent.getSnapshot(),
            subscribe: (listener: () => void) => {
                const entry: SubscriptionEntry = {
                    listener,
                    detach: attachEnabledDemandListener(state, listener),
                };
                state.subscriptions.add(entry);
                return () => {
                    if (!state.subscriptions.delete(entry)) return;
                    entry.detach();
                };
            },
        };
    }

    React.useLayoutEffect(() => {
        const prev = committedRef.current;
        if (prev.enabled === props.enabled && prev.parent === parentNode) return;
        const parentChanged = prev.parent !== parentNode;
        committedRef.current = { enabled: props.enabled, parent: parentNode };
        for (const entry of [...state.subscriptions]) {
            if (parentChanged) {
                entry.detach();
                entry.detach = attachEnabledDemandListener(state, entry.listener);
            }
            entry.listener();
        }
    }, [parentNode, props.enabled, state]);

    return (
        <TranscriptRowContentDemandContext.Provider value={nodeRef.current}>
            {props.children}
        </TranscriptRowContentDemandContext.Provider>
    );
}

type RowDemandState = {
    itemKey: string;
    demand: TranscriptRendererContentDemand | null;
    parent: TranscriptContentDemandNode;
    subscriptions: Set<SubscriptionEntry>;
};

function attachRowDemandListener(state: RowDemandState, listener: () => void): () => void {
    const { demand, itemKey, parent } = state;
    if (!demand) return NO_SUBSCRIPTION();
    const unsubParent = parent.subscribe(() => {
        if (state.demand?.isViewable(state.itemKey) === true) listener();
    });
    const unsubDemand = demand.subscribe(itemKey, () => {
        if (state.parent.getSnapshot()) listener();
    });
    return () => {
        unsubParent();
        unsubDemand();
    };
}

export function TranscriptRendererRowContentDemandProvider(props: Readonly<{
    itemKey: string;
    children: React.ReactNode;
}>): React.ReactElement {
    const demand = React.useContext(TranscriptRendererContentDemandContext);
    const parentNode = React.useContext(TranscriptRowContentDemandContext);
    const stateRef = React.useRef<RowDemandState | null>(null);
    if (stateRef.current === null) {
        stateRef.current = {
            itemKey: props.itemKey,
            demand,
            parent: parentNode,
            subscriptions: new Set(),
        };
    }
    const state = stateRef.current;
    state.itemKey = props.itemKey;
    state.demand = demand;
    state.parent = parentNode;

    const committedRef = React.useRef<{
        itemKey: string;
        demand: TranscriptRendererContentDemand | null;
        parent: TranscriptContentDemandNode;
    }>({
        itemKey: props.itemKey,
        demand,
        parent: parentNode,
    });

    const nodeRef = React.useRef<TranscriptContentDemandNode | null>(null);
    if (nodeRef.current === null) {
        nodeRef.current = {
            getSnapshot: () => state.parent.getSnapshot() && state.demand?.isViewable(state.itemKey) === true,
            subscribe: (listener: () => void) => {
                const entry: SubscriptionEntry = {
                    listener,
                    detach: attachRowDemandListener(state, listener),
                };
                state.subscriptions.add(entry);
                return () => {
                    if (!state.subscriptions.delete(entry)) return;
                    entry.detach();
                };
            },
        };
    }

    React.useLayoutEffect(() => {
        const prev = committedRef.current;
        if (prev.itemKey === props.itemKey && prev.demand === demand && prev.parent === parentNode) return;
        committedRef.current = { itemKey: props.itemKey, demand, parent: parentNode };
        for (const entry of [...state.subscriptions]) {
            entry.detach();
            entry.detach = attachRowDemandListener(state, entry.listener);
            entry.listener();
        }
    }, [demand, parentNode, props.itemKey, state]);

    return (
        <TranscriptRowContentDemandContext.Provider value={nodeRef.current}>
            {props.children}
        </TranscriptRowContentDemandContext.Provider>
    );
}
