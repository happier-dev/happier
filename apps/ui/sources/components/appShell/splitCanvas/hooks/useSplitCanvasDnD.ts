import * as React from 'react';
import type { EntityDragItemV1, EntityDragKindV1, EntityDragScopeV1, EntityDropAdmissionV1, EntityDropEffectV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import type { EntityDragDropRuntime, EntityDragInput, WindowBounds, WindowPointer } from '@/components/ui/treeDragDrop';
import { resolveSplitCanvasDropTarget } from '../model/splitCanvasDropTarget';
import type { SplitCanvasDirection, SplitCanvasDropTarget, SplitCanvasLeafHostRef } from '../model/splitCanvasTypes';

export const SPLIT_CANVAS_DROP_PLACEMENTS = ['center', 'left', 'right', 'up', 'down'] as const;
export type SplitCanvasEntityDrop = Readonly<{
    runtime: EntityDragDropRuntime;
    id: string;
    scope: EntityDragScopeV1;
    acceptedKinds: readonly EntityDragKindV1[];
    isCurrent?: () => boolean;
    resolve: (input: Readonly<{
        item: EntityDragItemV1;
        target: SplitCanvasDropTarget;
        input: EntityDragInput;
        availableSizePx?: number;
        minimumExistingSizePx?: number;
        /** Centre only: the pointer is in this edge's band, but the pane is too narrow to split there. */
        declinedSplit?: SplitCanvasDirection;
    }>) => EntityDropAdmissionV1;
    execute: (effect: EntityDropEffectV1) => Promise<EntityDropOutcomeV1>;
    label?: (target: SplitCanvasDropTarget) => string;
}>;

type LayoutEvent = Readonly<{ nativeEvent?: Readonly<{ layout?: Readonly<{ width?: number; height?: number }> }> }>;
type LeafHost = SplitCanvasLeafHostRef & Readonly<{
    measureInWindow?: (callback: (x: number, y: number, width: number, height: number) => void) => void;
}>;
type WindowRect = Readonly<{ left: number; top: number; width: number; height: number }>;

export function splitCanvasEntityTargetId(id: string, leafId: string, placement: SplitCanvasDropTarget['placement']): string {
    return JSON.stringify(['split-canvas', id, leafId, placement]);
}

/** Five-zone shape adapter. Carrying, admission, cancellation and release stay in E01. */
export function useSplitCanvasDnD(input: Readonly<{
    entityDrop?: SplitCanvasEntityDrop;
    isLeafCurrent: (leafId: string) => boolean;
    readSplitMeasurement: (leafId: string, direction: SplitCanvasDirection) => Readonly<{ availableSizePx: number; minimumExistingSizePx: number }> | null;
    /** Whether an edge can split now; an edge that cannot is part of the centre. */
    isSplitOffered: (leafId: string, direction: SplitCanvasDirection) => boolean;
}>) {
    const latest = React.useRef(input);
    latest.current = input;
    const [hosts] = React.useState(() => ({ current: new Map<string, LeafHost>() }));
    const [nativeBounds] = React.useState(() => ({ current: new Map<string, WindowRect>() }));
    const [retirements] = React.useState(() => ({ current: new Map<string, () => void>() }));
    type LeafPassCache = {
        bounds: WindowBounds | null;
        pointer: WindowPointer | null;
        placementResult: Readonly<{ placement: SplitCanvasDropTarget['placement']; declined: SplitCanvasDirection | undefined }> | null;
    };
    const [passCache] = React.useState(() => ({ current: new Map<string, LeafPassCache>() }));
    const clearScheduled = React.useRef(false);
    const scheduleClearPassCache = React.useCallback(() => {
        if (clearScheduled.current) return;
        clearScheduled.current = true;
        queueMicrotask(() => {
            clearScheduled.current = false;
            passCache.current.clear();
        });
    }, []);
    const binding = input.entityDrop;

    const readBounds = React.useCallback((leafId: string): WindowBounds | null => {
        const current = latest.current;
        if (!current.entityDrop || current.entityDrop.isCurrent?.() === false || !current.isLeafCurrent(leafId)) return null;
        const rect = hosts.current.get(leafId)?.getBoundingClientRect?.() ?? nativeBounds.current.get(leafId);
        if (!rect || typeof rect.left !== 'number' || typeof rect.top !== 'number'
            || typeof rect.width !== 'number' || typeof rect.height !== 'number'
            || !Number.isFinite(rect.left) || !Number.isFinite(rect.top)
            || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)
            || rect.width <= 0 || rect.height <= 0) return null;
        return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    }, []);

    // Pointer geometry picks the zone; an edge the pane cannot split now folds into the centre.
    const readPlacement = React.useCallback((leafId: string, pointer: WindowPointer, bounds: WindowBounds) => {
        const rect = { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height };
        const geometric = resolveSplitCanvasDropTarget({ leafId, rect, clientX: pointer.x, clientY: pointer.y }).placement;
        if (geometric === 'center' || latest.current.isSplitOffered(leafId, geometric)) return { placement: geometric, declined: undefined };
        return { placement: 'center' as const, declined: geometric };
    }, []);

    const readPassBounds = React.useCallback((leafId: string, placement: SplitCanvasDropTarget['placement']): WindowBounds | null => {
        // 'center' is always registered first in SPLIT_CANVAS_DROP_PLACEMENTS, so each synchronous
        // hit-test pass refreshes geometry once on 'center' and shares it with the 4 edge targets.
        let entry = passCache.current.get(leafId);
        if (placement === 'center' || !entry) {
            entry = { bounds: readBounds(leafId), pointer: null, placementResult: null };
            passCache.current.set(leafId, entry);
            scheduleClearPassCache();
        }
        return entry.bounds;
    }, [readBounds, scheduleClearPassCache]);

    const readPassPlacement = React.useCallback((leafId: string, pointer: WindowPointer, bounds: WindowBounds) => {
        const entry = passCache.current.get(leafId);
        if (entry && entry.pointer === pointer && entry.placementResult !== null) {
            return entry.placementResult;
        }
        const result = readPlacement(leafId, pointer, bounds);
        if (entry) {
            entry.pointer = pointer;
            entry.placementResult = result;
        }
        return result;
    }, [readPlacement]);

    const register = React.useCallback((leafId: string) => {
        retirements.current.get(leafId)?.();
        retirements.current.delete(leafId);
        passCache.current.delete(leafId);
        const owner = latest.current.entityDrop;
        if (!owner || !hosts.current.has(leafId)) return;
        const { runtime, id, scope } = owner;
        const isCurrent = () => {
            const current = latest.current.entityDrop;
            return current?.runtime === runtime && current.id === id
                && current.scope.serverId === scope.serverId && current.scope.accountId === scope.accountId
                && current.isCurrent?.() !== false && hosts.current.has(leafId) && latest.current.isLeafCurrent(leafId);
        };
        const retire = SPLIT_CANVAS_DROP_PLACEMENTS.map(placement => {
            const target = { leafId, placement };
            return runtime.registerTarget({
                id: splitCanvasEntityTargetId(id, leafId, placement), scope,
                get acceptedKinds() { return latest.current.entityDrop?.acceptedKinds ?? []; },
                isCurrent,
                getBounds: () => readPassBounds(leafId, placement),
                containsPointer: (pointer, bounds) => readPassPlacement(leafId, pointer, bounds).placement === placement,
                listDestinations: () => {
                    const label = latest.current.entityDrop?.label?.(target);
                    return label ? [{ destination: target, label }] : [];
                },
                resolve: context => {
                    const measurement = placement === 'center' ? null : latest.current.readSplitMeasurement(leafId, placement);
                    const declinedSplit = placement === 'center' && context.pointer && context.hitBounds
                        ? readPassPlacement(leafId, context.pointer, context.hitBounds).declined : undefined;
                    return latest.current.entityDrop!.resolve({
                        item: context.item, target, input: context.input, ...(measurement ?? {}),
                        ...(declinedSplit ? { declinedSplit } : {}),
                    });
                },
                execute: effect => latest.current.entityDrop!.execute(effect),
            });
        });
        retirements.current.set(leafId, () => { for (const dispose of retire) dispose(); });
        if (runtime.getSnapshot().phase !== 'idle') runtime.refresh();
    }, [readPassBounds, readPassPlacement]);

    React.useEffect(() => {
        for (const leafId of hosts.current.keys()) register(leafId);
        return () => {
            for (const dispose of retirements.current.values()) dispose();
            retirements.current.clear();
            passCache.current.clear();
        };
    }, [binding?.runtime, binding?.id, binding?.scope.serverId, binding?.scope.accountId, register]);

    const measureNative = React.useCallback((leafId: string) => {
        const host = hosts.current.get(leafId);
        if (!host?.measureInWindow || typeof host.getBoundingClientRect === 'function') return;
        host.measureInWindow((left, top, width, height) => {
            if (hosts.current.get(leafId) !== host) return;
            nativeBounds.current.set(leafId, { left, top, width, height });
            const runtime = latest.current.entityDrop?.runtime;
            if (runtime && runtime.getSnapshot().phase !== 'idle') runtime.refresh();
        });
    }, []);
    React.useEffect(() => {
        const runtime = binding?.runtime;
        if (!runtime) return;
        let phase = runtime.getSnapshot().phase;
        return (runtime.subscribePhase ?? runtime.subscribe)(() => {
            const next = runtime.getSnapshot().phase;
            const began = next === 'carrying' && phase !== next;
            phase = next;
            if (began) {
                for (const leafId of hosts.current.keys()) measureNative(leafId);
            }
        });
    }, [binding?.runtime, measureNative]);
    const registerLeafHost = React.useCallback((leafId: string, host: LeafHost | null) => {
        if (hosts.current.get(leafId) === host) return;
        retirements.current.get(leafId)?.();
        retirements.current.delete(leafId);
        nativeBounds.current.delete(leafId);
        if (host) {
            hosts.current.set(leafId, host);
            measureNative(leafId);
            register(leafId);
        } else {
            hosts.current.delete(leafId);
            const runtime = latest.current.entityDrop?.runtime;
            if (runtime && runtime.getSnapshot().phase !== 'idle') runtime.refresh();
        }
    }, [measureNative, register]);
    const onLeafLayout = React.useCallback((leafId: string, _event: LayoutEvent) => {
        passCache.current.delete(leafId);
        const runtime = latest.current.entityDrop?.runtime;
        if (!runtime || runtime.getSnapshot().phase === 'idle') return;
        measureNative(leafId);
        runtime.refresh();
    }, [measureNative]);
    const onHostLayout = React.useCallback((_event: LayoutEvent) => {
        passCache.current.clear();
        const runtime = latest.current.entityDrop?.runtime;
        if (!runtime || runtime.getSnapshot().phase === 'idle') return;
        for (const leafId of hosts.current.keys()) measureNative(leafId);
        runtime.refresh();
    }, [measureNative]);
    const targetId = React.useCallback((leafId: string, placement: SplitCanvasDropTarget['placement']) =>
        splitCanvasEntityTargetId(latest.current.entityDrop?.id ?? '', leafId, placement), []);
    return { registerLeafHost, onLeafLayout, onHostLayout, targetId };
}
