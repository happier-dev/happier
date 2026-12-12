import { createContext, createElement, use, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';

import { createEntityDragDropRuntime } from './entityDragDropRuntime';
import type { EntityDragDropRuntime, EntityDragSource, EntityDropTarget } from './entityDragDropTypes';

// Every mounted consumer in this UI realm uses this owner, including hosted plugin adapters.
const realmRuntime = createEntityDragDropRuntime();

type EntityDragDropLayerScope = Readonly<{
    getLayer: () => number;
    runtime: EntityDragDropRuntime;
}>;

const EntityDragDropLayerContext = createContext<EntityDragDropLayerScope | null>(null);
const canonicalRuntimes = new WeakMap<EntityDragDropRuntime, EntityDragDropRuntime>();
const activeLayerTokens = new Set<symbol>();

/** Unwraps a layer-scoped runtime facade to its underlying realm runtime (for WeakMap/WeakSet keys). */
export function resolveCanonicalEntityDragDropRuntime(runtime: EntityDragDropRuntime): EntityDragDropRuntime {
    return canonicalRuntimes.get(runtime) ?? runtime;
}

function attachTargetLayer(target: EntityDropTarget, getLayer: () => number): EntityDropTarget {
    if ('getLayer' in target && target.getLayer !== undefined) return target;
    if (target.layer !== undefined) return target;
    const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(target);
    descriptors.getLayer = { value: getLayer, enumerable: true, configurable: true, writable: false };
    return Object.defineProperties(Object.create(Object.getPrototypeOf(target)), descriptors) as EntityDropTarget;
}

function createLayeredEntityDragDropRuntime(
    baseRuntime: EntityDragDropRuntime,
    getLayer: () => number,
): EntityDragDropRuntime {
    const facade: EntityDragDropRuntime = {
        ...baseRuntime,
        registerTarget: target => baseRuntime.registerTarget(attachTargetLayer(target, getLayer)),
    };
    canonicalRuntimes.set(facade, baseRuntime);
    return facade;
}

/**
 * Provides a stacking layer for all drop targets mounted inside a floating surface (e.g. Side Chat)
 * with a referentially stable context value so z-order focus updates emit 0 subtree re-renders.
 */
export function EntityDragDropLayerProvider(props: Readonly<{
    layer: number;
    runtime?: EntityDragDropRuntime;
    children: ReactNode;
}>): ReactNode {
    const parentScope = useContext(EntityDragDropLayerContext);
    const baseRuntime = resolveCanonicalEntityDragDropRuntime(
        props.runtime ?? parentScope?.runtime ?? realmRuntime,
    );
    const layerRef = useRef(props.layer);
    layerRef.current = props.layer;
    const tokenRef = useRef<symbol | null>(null);
    if (tokenRef.current === null) tokenRef.current = Symbol('entity-drag-drop-layer');
    const token = tokenRef.current;
    activeLayerTokens.add(token);
    useEffect(() => {
        activeLayerTokens.add(token);
        return () => { activeLayerTokens.delete(token); };
    }, [token]);
    const scope = useMemo<EntityDragDropLayerScope>(() => {
        const getLayer = () => layerRef.current;
        return {
            getLayer,
            runtime: createLayeredEntityDragDropRuntime(baseRuntime, getLayer),
        };
    }, [baseRuntime]);
    return createElement(EntityDragDropLayerContext.Provider, { value: scope }, props.children);
}

export function useEntityDragDropRuntime(): EntityDragDropRuntime {
    if (activeLayerTokens.size === 0) return realmRuntime;
    try {
        // React 19 `use(Context)` is explicitly legal behind a conditional guard, avoiding hook-order
        // warnings when floating surfaces mount/unmount while keeping non-render test calls warning-free.
        const scope = use(EntityDragDropLayerContext);
        return scope ? scope.runtime : realmRuntime;
    } catch {
        return realmRuntime;
    }
}

/** Subscribe in feedback leaves, never in a virtualized list/screen model. Pointer frames are separate. */
export function useEntityDragDropSnapshot(runtime: EntityDragDropRuntime = realmRuntime) {
    return useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);
}

export function useEntityDragPointer(runtime: EntityDragDropRuntime = realmRuntime) {
    return useSyncExternalStore(runtime.subscribePointer, runtime.getPointer, runtime.getPointer);
}

/** Only an open chooser observes destination semantics; pointer frames do not rerender its host. */
export function useEntityDragDestinations(runtime: EntityDragDropRuntime, sourceId: string, enabled: boolean) {
    const key = useSyncExternalStore(runtime.subscribe, () => enabled ? JSON.stringify(runtime.getDestinations(sourceId)) : '', () => '');
    return useMemo(() => enabled ? runtime.getDestinations(sourceId) : [], [runtime, sourceId, enabled, key]);
}

export function useEntityDragSourceState(runtime: EntityDragDropRuntime, sourceId: string) {
    const phase = useSyncExternalStore(runtime.subscribe, () => {
        const snapshot = runtime.getSnapshot();
        return snapshot.sourceId === sourceId ? snapshot.phase : 'idle';
    }, () => 'idle' as const);
    return useMemo(() => ({ phase, active: phase === 'carrying' || phase === 'pending' }), [phase]);
}

export function useEntityDropTargetState(runtime: EntityDragDropRuntime, targetId: string) {
    return useSyncExternalStore(runtime.subscribe, () => {
        const snapshot = runtime.getSnapshot();
        return snapshot.targetId === targetId ? snapshot : null;
    }, () => null);
}

/** Callback refs keep registration stable across row renders while reading current owner data. */
export function useEntityDragSource(runtime: EntityDragDropRuntime, source: EntityDragSource, enabled = true): void {
    const current = useRef(source);
    current.current = source;
    useEffect(() => {
        if (!enabled) return;
        return runtime.registerSource({
            id: source.id, scope: source.scope,
            getItem: () => current.current.getItem(),
            describe: () => current.current.describe?.() ?? null,
            getBounds: () => current.current.getBounds?.() ?? null,
            isCurrent: () => current.current.id === source.id
                && current.current.scope.serverId === source.scope.serverId
                && current.current.scope.accountId === source.scope.accountId
                && current.current.isCurrent(),
        });
    }, [runtime, source.id, source.scope.serverId, source.scope.accountId, enabled]);
}

export function useEntityDropTarget(runtime: EntityDragDropRuntime, target: EntityDropTarget): void {
    const layerScope = useContext(EntityDragDropLayerContext);
    const current = useRef(target);
    current.current = target;
    const layerReaderRef = useRef(layerScope?.getLayer ?? null);
    layerReaderRef.current = layerScope?.getLayer ?? null;
    useEffect(() => runtime.registerTarget({
        id: target.id,
        ...(target.scopeMode === 'source' ? { scopeMode: 'source' as const } : { scope: target.scope, scopeMode: target.scopeMode }),
        get acceptedKinds() { return current.current.acceptedKinds; },
        get captureKinds() { return current.current.captureKinds; },
        get parentId() { return current.current.parentId; },
        get layer() { return current.current.layer; },
        getLayer: () => {
            const explicit = current.current.getLayer ? current.current.getLayer() : current.current.layer;
            if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
            return layerReaderRef.current ? layerReaderRef.current() : 0;
        },
        get listDestinations() { return current.current.listDestinations; },
        getBounds: () => current.current.getBounds(),
        getClearBounds: () => current.current.getClearBounds?.() ?? null,
        get measureBounds() { return current.current.measureBounds; },
        containsPointer: (pointer, bounds) => current.current.containsPointer?.(pointer, bounds) !== false,
        isCurrent: () => current.current.id === target.id
            && current.current.scopeMode === target.scopeMode
            && current.current.scope?.serverId === target.scope?.serverId
            && current.current.scope?.accountId === target.scope?.accountId
            && current.current.isCurrent?.() !== false,
        resolve: context => current.current.resolve(context),
        get getDestinationKey() { return current.current.getDestinationKey; },
        execute: (effect, context) => current.current.execute(effect, context),
        autoscroll: pointer => current.current.autoscroll?.(pointer),
    }), [runtime, target.id, target.scopeMode, target.scope?.serverId, target.scope?.accountId]);
}
