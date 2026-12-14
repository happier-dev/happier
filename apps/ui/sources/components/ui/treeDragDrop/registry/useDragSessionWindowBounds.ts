import * as React from 'react';
import { Platform } from 'react-native';

import { resolveCanonicalEntityDragDropRuntime } from '../entityDragDropHooks';
import type { EntityDragDropRuntime } from '../entityDragDropTypes';
import type { WindowBounds } from '../treeDragDropTypes';
import { measureWindowBounds, readWindowBounds, toTreeDropMeasurableRef } from './measureWindowBounds';

type DragSessionBoundsClock = {
    epoch: number;
    subscribers: number;
    active: boolean;
    unsubscribeRuntime: (() => void) | null;
    detachWindow: (() => void) | null;
};

const clocks = new WeakMap<EntityDragDropRuntime, DragSessionBoundsClock>();

function isActivePhase(phase: ReturnType<EntityDragDropRuntime['getSnapshot']>['phase']): boolean {
    return phase === 'carrying' || phase === 'pending';
}

function getOrCreateClock(runtime: EntityDragDropRuntime): DragSessionBoundsClock {
    const canonicalRuntime = resolveCanonicalEntityDragDropRuntime(runtime);
    let clock = clocks.get(canonicalRuntime);
    if (!clock) {
        clock = { epoch: 0, subscribers: 0, active: false, unsubscribeRuntime: null, detachWindow: null };
        clocks.set(canonicalRuntime, clock);
    }
    return clock;
}

function syncClockWindowListeners(clock: DragSessionBoundsClock): void {
    const shouldListen = clock.subscribers > 0 && clock.active && Platform.OS === 'web' && typeof window !== 'undefined';
    if (shouldListen && !clock.detachWindow) {
        const bump = () => { clock.epoch += 1; };
        window.addEventListener('scroll', bump, { capture: true, passive: true });
        window.addEventListener('resize', bump, { passive: true });
        clock.detachWindow = () => {
            window.removeEventListener('scroll', bump, true);
            window.removeEventListener('resize', bump);
        };
    } else if (!shouldListen && clock.detachWindow) {
        clock.detachWindow();
        clock.detachWindow = null;
    }
}

function retainClock(runtime: EntityDragDropRuntime): () => void {
    const canonicalRuntime = resolveCanonicalEntityDragDropRuntime(runtime);
    const clock = getOrCreateClock(canonicalRuntime);
    clock.subscribers += 1;
    if (!clock.unsubscribeRuntime) {
        clock.active = isActivePhase(canonicalRuntime.getSnapshot().phase);
        clock.epoch += 1;
        syncClockWindowListeners(clock);
        const subscribe = canonicalRuntime.subscribePhase ?? canonicalRuntime.subscribe;
        clock.unsubscribeRuntime = subscribe(() => {
            const nextActive = isActivePhase(canonicalRuntime.getSnapshot().phase);
            if (nextActive === clock.active) return;
            clock.active = nextActive;
            clock.epoch += 1;
            syncClockWindowListeners(clock);
        });
    } else {
        const nextActive = isActivePhase(canonicalRuntime.getSnapshot().phase);
        if (nextActive !== clock.active) {
            clock.active = nextActive;
            clock.epoch += 1;
            syncClockWindowListeners(clock);
        }
    }
    let released = false;
    return () => {
        if (released) return;
        released = true;
        clock.subscribers = Math.max(0, clock.subscribers - 1);
        if (clock.subscribers === 0) {
            clock.unsubscribeRuntime?.();
            clock.unsubscribeRuntime = null;
            clock.active = false;
            syncClockWindowListeners(clock);
        }
    };
}

function hasSyncWindowBounds(node: unknown): boolean {
    return typeof toTreeDropMeasurableRef(node)?.getBoundingClientRectFn === 'function';
}

export type DragSessionWindowBounds = Readonly<{
    getBounds: () => WindowBounds | null;
    measure: () => Promise<void>;
    invalidate: () => void;
    onLayout: () => void;
}>;

/**
 * Shared drag-session window-bounds cache for entity drop targets.
 *
 * Reads sync DOM geometry once per drag session epoch (invalidating on drag phase change,
 * shared window scroll/resize during an active carry, host layout, and release-time invalidation),
 * and skips idle web `onLayout` async measures / `runtime.refresh()` calls.
 */
export function useDragSessionWindowBounds(
    runtime: EntityDragDropRuntime,
    hostRef: React.RefObject<unknown>,
): DragSessionWindowBounds {
    const nativeBounds = React.useRef<WindowBounds | null>(null);
    const cached = React.useRef<{ epoch: number; node: unknown; bounds: WindowBounds | null } | null>(null);
    const clockRef = React.useRef<DragSessionBoundsClock | null>(null);
    clockRef.current = getOrCreateClock(runtime);

    React.useEffect(() => retainClock(runtime), [runtime]);

    const invalidate = React.useCallback(() => {
        cached.current = null;
    }, []);

    const getBounds = React.useCallback((): WindowBounds | null => {
        const node = hostRef.current;
        if (!node) return null;
        if (isActivePhase(runtime.getSnapshot().phase)) {
            const clock = clockRef.current ?? (clockRef.current = getOrCreateClock(runtime));
            const current = cached.current;
            if (current && current.epoch === clock.epoch && current.node === node) {
                return current.bounds ?? nativeBounds.current;
            }
            const syncBounds = readWindowBounds(node);
            cached.current = { epoch: clock.epoch, node, bounds: syncBounds };
            return syncBounds ?? nativeBounds.current;
        }
        cached.current = null;
        return readWindowBounds(node) ?? nativeBounds.current;
    }, [hostRef, runtime]);

    const measure = React.useCallback(async () => {
        const node = hostRef.current;
        const next = await measureWindowBounds(node);
        if (hostRef.current === node) nativeBounds.current = next;
    }, [hostRef]);

    const onLayout = React.useCallback(() => {
        cached.current = null;
        const node = hostRef.current;
        const active = runtime.getSnapshot().phase !== 'idle';
        if (hasSyncWindowBounds(node)) {
            if (active) runtime.refresh();
            return;
        }
        void measure().then(() => {
            if (runtime.getSnapshot().phase !== 'idle') runtime.refresh();
        });
    }, [hostRef, measure, runtime]);

    return React.useMemo(
        () => ({ getBounds, measure, invalidate, onLayout }),
        [getBounds, invalidate, measure, onLayout],
    );
}

/**
 * Shared drag-session epoch cache for callback-supplied bounds readers (e.g. ComposerEntityDropTarget).
 * Reuses the exact same per-runtime scroll/resize/phase clock without attaching extra window listeners.
 */
/**
 * Shared drag-session epoch reader for list-level caches (e.g. EntityFlatReorderList).
 * Returns the active drag-session epoch while carrying/pending, or null while idle.
 */
export function useDragSessionBoundsEpoch(runtime: EntityDragDropRuntime): () => number | null {
    const clockRef = React.useRef<DragSessionBoundsClock | null>(null);
    clockRef.current = getOrCreateClock(runtime);
    React.useEffect(() => retainClock(runtime), [runtime]);
    return React.useCallback((): number | null => (
        isActivePhase(runtime.getSnapshot().phase) ? (clockRef.current ?? getOrCreateClock(runtime)).epoch : null
    ), [runtime]);
}

export function useDragSessionCachedRead<T>(
    runtime: EntityDragDropRuntime,
    read: () => T,
): Readonly<{ read: () => T; invalidate: () => void }> {
    const readRef = React.useRef(read);
    readRef.current = read;
    const cached = React.useRef<{ epoch: number; value: T } | null>(null);
    const clockRef = React.useRef<DragSessionBoundsClock | null>(null);
    clockRef.current = getOrCreateClock(runtime);

    React.useEffect(() => retainClock(runtime), [runtime]);

    const invalidate = React.useCallback(() => {
        cached.current = null;
    }, []);

    const readCached = React.useCallback((): T => {
        if (isActivePhase(runtime.getSnapshot().phase)) {
            const clock = clockRef.current ?? (clockRef.current = getOrCreateClock(runtime));
            const current = cached.current;
            if (current && current.epoch === clock.epoch) return current.value;
            const value = readRef.current();
            cached.current = { epoch: clock.epoch, value };
            return value;
        }
        cached.current = null;
        return readRef.current();
    }, [runtime]);

    return React.useMemo(() => ({ read: readCached, invalidate }), [invalidate, readCached]);
}
