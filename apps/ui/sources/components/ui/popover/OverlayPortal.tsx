import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { areReactNodesStructurallyEqual } from '@/utils/react/areReactNodesStructurallyEqual';
import { resolveOverlayPointerEvents } from '@/components/ui/overlays/resolveOverlayPointerEvents';

export type OverlayPortalSetOptions = Readonly<{
    /** Caller already verified structural change before bridging; skip a duplicate deep tree walk. */
    skipEqualityCheck?: boolean;
}>;

type OverlayPortalDispatch = Readonly<{
    setPortalNode: (id: string, node: React.ReactNode, options?: OverlayPortalSetOptions) => void;
    removePortalNode: (id: string) => void;
}>;

type OverlayPortalStore = Readonly<{
    dispatch: OverlayPortalDispatch;
    getSnapshot: () => ReadonlyMap<string, React.ReactNode>;
    subscribe: (listener: () => void) => () => void;
}>;

const EMPTY_PORTAL_NODES: ReadonlyMap<string, React.ReactNode> = new Map();
const NOOP_SUBSCRIBE = () => () => {};
const READ_EMPTY_NODES = () => EMPTY_PORTAL_NODES;

function createOverlayPortalStore(): OverlayPortalStore {
    let nodes: Map<string, React.ReactNode> = new Map();
    const listeners = new Set<() => void>();
    const emit = () => {
        if (listeners.size === 0) return;
        if (listeners.size === 1) {
            for (const listener of listeners) listener();
            return;
        }
        for (const listener of [...listeners]) listener();
    };
    const dispatch: OverlayPortalDispatch = {
        setPortalNode(id, node, options) {
            const previousNode = nodes.get(id) ?? null;
            if (previousNode === node) return;
            if (!options?.skipEqualityCheck && areReactNodesStructurallyEqual(previousNode, node)) {
                return;
            }
            const next = new Map(nodes);
            next.set(id, node);
            nodes = next;
            emit();
        },
        removePortalNode(id) {
            if (!nodes.has(id)) return;
            const next = new Map(nodes);
            next.delete(id);
            nodes = next;
            emit();
        },
    };
    return {
        dispatch,
        getSnapshot: () => nodes,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

const OverlayPortalDispatchContext = React.createContext<OverlayPortalDispatch | null>(null);
const OverlayPortalStoreContext = React.createContext<OverlayPortalStore | null>(null);
// The nearest screen or dialog layer's host. A page-local scope (`scope: 'local'`) leaves it untouched.
const OverlayLayerPortalDispatchContext = React.createContext<OverlayPortalDispatch | null>(null);

export function OverlayPortalProvider(props: {
    children: React.ReactNode;
    /**
     * `layer` (default): the host of a screen or dialog layer, above that layer's chrome. `local`: a page's popover
     * scope, which anchored popovers measure against; screen surfaces (sheets) skip it for the enclosing layer.
     */
    scope?: 'layer' | 'local';
}) {
    // External store keeps portal mutations off the provider so root/screen subtrees never re-render when overlays open or update.
    const [store] = React.useState(createOverlayPortalStore);

    const content = (
        <OverlayPortalDispatchContext.Provider value={store.dispatch}>
            <OverlayPortalStoreContext.Provider value={store}>
                {props.children}
            </OverlayPortalStoreContext.Provider>
        </OverlayPortalDispatchContext.Provider>
    );
    return props.scope === 'local'
        ? content
        : <OverlayLayerPortalDispatchContext.Provider value={store.dispatch}>{content}</OverlayLayerPortalDispatchContext.Provider>;
}

export function useOverlayPortal() {
    return React.useContext(OverlayPortalDispatchContext);
}

/** The host of the enclosing screen or dialog layer, past any page-local popover scope. */
export function useLayerOverlayPortal() {
    return React.useContext(OverlayLayerPortalDispatchContext);
}

function useOverlayPortalNodes() {
    const store = React.useContext(OverlayPortalStoreContext);
    return React.useSyncExternalStore(
        store?.subscribe ?? NOOP_SUBSCRIBE,
        store?.getSnapshot ?? READ_EMPTY_NODES,
        READ_EMPTY_NODES,
    );
}

export function OverlayPortalHost(props: {
    pointerEvents?: 'box-none' | 'none' | 'auto' | 'box-only';
    zIndex?: number;
} = {}) {
    const nodes = useOverlayPortalNodes();
    if (!nodes || nodes.size === 0) return null;

    const zIndex = props.zIndex ?? 999999;
    const pointerEvents = resolveOverlayPointerEvents(props.pointerEvents ?? 'box-none');

    return (
        <View
            // Required on native: Popover measures the portal root to derive anchor-relative coordinates.
            // Collapsable views can be optimized away, producing invalid measurements (e.g. y=0 in contained modals).
            collapsable={false}
            pointerEvents={pointerEvents.nativePointerEvents}
            style={[StyleSheet.absoluteFill, { zIndex, elevation: zIndex }, pointerEvents.webStyle]}
        >
            {Array.from(nodes.entries()).map(([id, node]) => (
                <React.Fragment key={id}>
                    {node}
                </React.Fragment>
            ))}
        </View>
    );
}
