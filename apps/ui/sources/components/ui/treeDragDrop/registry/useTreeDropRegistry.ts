import * as React from 'react';

import { hitTestRowAtPointer } from '../geometry/hitTestRowAtPointer';
import type { TreeContentPointer } from '../geometry/treeContentGeometryTypes';
import type {
    TreeContentDropZone,
    TreeContentRow,
    TreeDropContentGeometry,
    TreeDropGeometryRegistry,
} from './treeDropRegistryTypes';

/**
 * Live content-coordinate geometry registry for generic tree drag/drop.
 *
 * Phase 1 of `.project/plans/session-list-drag-geometry-performance-unification.md`
 * (sections 3.1, 3.2). This is the canonical registry — there is no second one.
 *
 * Rows and drop zones are stored in scroll-content coordinates (`TreeContentRow`
 * / `TreeContentDropZone`). They are registered progressively as rows mount (at
 * drag start AND while autoscrolling previously-offscreen targets) and are only
 * ever mutated by mount/unmount. There is NO scroll rebasing: content
 * coordinates are stable for the frozen drag surface, so a scroll event never
 * changes a stored rectangle. The drag resolver queries this registry LIVE
 * every pointer frame; nothing here is frozen into a drag snapshot.
 *
 * `queryRowAtContentPointer` takes a pointer that is already in content space
 * (the caller converts a window pointer with the live `TreeViewportMetrics`
 * before calling), so hit-testing here is pure content-vs-content geometry and
 * needs no viewport metrics of its own.
 *
 * The registry contract type `TreeDropGeometryRegistry` is owned by
 * `treeDropRegistryTypes.ts`; import it from there or from the package barrel.
 */

function sameBounds(
    left: TreeContentRow['bounds'],
    right: TreeContentRow['bounds'],
): boolean {
    return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}

function sameRow(left: TreeContentRow, right: TreeContentRow): boolean {
    return left.id === right.id
        && left.parentId === right.parentId
        && left.containerId === right.containerId
        && left.depth === right.depth
        && left.kind === right.kind
        && sameBounds(left.bounds, right.bounds);
}

function sameDropZone(left: TreeContentDropZone, right: TreeContentDropZone): boolean {
    return left.containerId === right.containerId
        && left.rootId === right.rootId
        && left.parentId === right.parentId
        && left.depth === right.depth
        && left.role === right.role
        && left.targetId === right.targetId
        && sameBounds(left.bounds, right.bounds);
}

/**
 * Composite drop-zone key using NUL separators so prefix-like ids (`folder:a` vs
 * `folder:a:child`) never alias to the same drop-zone slot without JSON.stringify allocations.
 */
function dropZoneKey(dropZone: Pick<TreeContentDropZone, 'containerId' | 'role' | 'targetId'>): string {
    return `${dropZone.role}\u0000${dropZone.containerId}\u0000${dropZone.targetId ?? ''}`;
}

const EMPTY_GEOMETRY: TreeDropContentGeometry = Object.freeze({ rows: Object.freeze([]), dropZones: Object.freeze([]) });

export function useTreeDropRegistry(onGeometryChange?: () => void): TreeDropGeometryRegistry {
    const rowsRef = React.useRef(new Map<string, TreeContentRow>());
    const dropZonesRef = React.useRef(new Map<string, TreeContentDropZone>());
    const cachedGeometryRef = React.useRef<TreeDropContentGeometry | null>(EMPTY_GEOMETRY);
    const onGeometryChangeRef = React.useRef(onGeometryChange);
    onGeometryChangeRef.current = onGeometryChange;

    const getContentGeometry = React.useCallback((): TreeDropContentGeometry => {
        if (cachedGeometryRef.current === null) {
            cachedGeometryRef.current = rowsRef.current.size === 0 && dropZonesRef.current.size === 0
                ? EMPTY_GEOMETRY
                : {
                    rows: Array.from(rowsRef.current.values()),
                    dropZones: Array.from(dropZonesRef.current.values()),
                };
        }
        return cachedGeometryRef.current;
    }, []);

    const registerRow = React.useCallback((row: TreeContentRow) => {
        const previous = rowsRef.current.get(row.id);
        if (previous && sameRow(previous, row)) return;
        rowsRef.current.set(row.id, row);
        cachedGeometryRef.current = null;
        onGeometryChangeRef.current?.();
    }, []);

    const unregisterRow = React.useCallback((rowId: string) => {
        if (rowsRef.current.delete(rowId)) {
            cachedGeometryRef.current = null;
            onGeometryChangeRef.current?.();
        }
    }, []);

    const registerDropZone = React.useCallback((dropZone: TreeContentDropZone) => {
        const key = dropZoneKey(dropZone);
        const previous = dropZonesRef.current.get(key);
        if (previous && sameDropZone(previous, dropZone)) return;
        dropZonesRef.current.set(key, dropZone);
        cachedGeometryRef.current = null;
        onGeometryChangeRef.current?.();
    }, []);

    const unregisterDropZone = React.useCallback((
        containerId: string,
        role?: TreeContentDropZone['role'],
        targetId?: string,
    ) => {
        let changed = false;
        for (const [key, dropZone] of dropZonesRef.current) {
            if (
                dropZone.containerId === containerId
                && (!role || dropZone.role === role)
                && (targetId === undefined || dropZone.targetId === targetId)
            ) {
                dropZonesRef.current.delete(key);
                changed = true;
            }
        }
        if (changed) {
            cachedGeometryRef.current = null;
            onGeometryChangeRef.current?.();
        }
    }, []);

    const queryRowAtContentPointer = React.useCallback((pointer: TreeContentPointer): string | null => {
        const row = hitTestRowAtPointer(getContentGeometry().rows, pointer);
        return row ? row.id : null;
    }, [getContentGeometry]);

    return React.useMemo(() => ({
        registerRow,
        unregisterRow,
        registerDropZone,
        unregisterDropZone,
        queryRowAtContentPointer,
        getContentGeometry,
    }), [
        getContentGeometry,
        queryRowAtContentPointer,
        registerDropZone,
        registerRow,
        unregisterDropZone,
        unregisterRow,
    ]);
}
