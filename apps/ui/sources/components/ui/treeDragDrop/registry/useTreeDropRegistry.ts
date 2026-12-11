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

function dropZoneKey(dropZone: Pick<TreeContentDropZone, 'containerId' | 'role' | 'targetId'>): string {
    return `${dropZone.role}\u0000${dropZone.containerId}\u0000${dropZone.targetId ?? ''}`;
}

const EMPTY_ROWS: readonly TreeContentRow[] = Object.freeze([]);
const EMPTY_DROP_ZONES: readonly TreeContentDropZone[] = Object.freeze([]);
const EMPTY_GEOMETRY: TreeDropContentGeometry = Object.freeze({ rows: EMPTY_ROWS, dropZones: EMPTY_DROP_ZONES });

export function useTreeDropRegistry(onGeometryChange?: () => void): TreeDropGeometryRegistry {
    const [rowsRef] = React.useState(() => ({ current: new Map<string, TreeContentRow>() }));
    const [dropZonesRef] = React.useState(() => ({ current: new Map<string, TreeContentDropZone>() }));
    const cachedRowsRef = React.useRef<readonly TreeContentRow[] | null>(EMPTY_ROWS);
    const cachedDropZonesRef = React.useRef<readonly TreeContentDropZone[] | null>(EMPTY_DROP_ZONES);
    const cachedGeometryRef = React.useRef<TreeDropContentGeometry | null>(EMPTY_GEOMETRY);
    const onGeometryChangeRef = React.useRef(onGeometryChange);
    onGeometryChangeRef.current = onGeometryChange;

    const getContentGeometry = React.useCallback((): TreeDropContentGeometry => {
        if (cachedGeometryRef.current === null) {
            if (rowsRef.current.size === 0 && dropZonesRef.current.size === 0) {
                cachedRowsRef.current = EMPTY_ROWS;
                cachedDropZonesRef.current = EMPTY_DROP_ZONES;
                cachedGeometryRef.current = EMPTY_GEOMETRY;
            } else {
                if (cachedRowsRef.current === null) {
                    cachedRowsRef.current = rowsRef.current.size === 0
                        ? EMPTY_ROWS
                        : Object.freeze(Array.from(rowsRef.current.values()));
                }
                if (cachedDropZonesRef.current === null) {
                    cachedDropZonesRef.current = dropZonesRef.current.size === 0
                        ? EMPTY_DROP_ZONES
                        : Object.freeze(Array.from(dropZonesRef.current.values()));
                }
                cachedGeometryRef.current = Object.freeze({
                    rows: cachedRowsRef.current,
                    dropZones: cachedDropZonesRef.current,
                });
            }
        }
        return cachedGeometryRef.current;
    }, []);

    const registerRow = React.useCallback((row: TreeContentRow) => {
        const previous = rowsRef.current.get(row.id);
        if (previous && sameRow(previous, row)) return;
        rowsRef.current.set(row.id, row);
        cachedRowsRef.current = null;
        cachedGeometryRef.current = null;
        onGeometryChangeRef.current?.();
    }, []);

    const unregisterRow = React.useCallback((rowId: string) => {
        if (rowsRef.current.delete(rowId)) {
            cachedRowsRef.current = null;
            cachedGeometryRef.current = null;
            onGeometryChangeRef.current?.();
        }
    }, []);

    const registerDropZone = React.useCallback((dropZone: TreeContentDropZone) => {
        const key = dropZoneKey(dropZone);
        const previous = dropZonesRef.current.get(key);
        if (previous && sameDropZone(previous, dropZone)) return;
        dropZonesRef.current.set(key, dropZone);
        cachedDropZonesRef.current = null;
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
            cachedDropZonesRef.current = null;
            cachedGeometryRef.current = null;
            onGeometryChangeRef.current?.();
        }
    }, []);

    const getRow = React.useCallback((rowId: string): TreeContentRow | undefined => rowsRef.current.get(rowId), []);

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
        getRow,
        getContentGeometry,
    }), [
        getContentGeometry,
        getRow,
        queryRowAtContentPointer,
        registerDropZone,
        registerRow,
        unregisterDropZone,
        unregisterRow,
    ]);
}
