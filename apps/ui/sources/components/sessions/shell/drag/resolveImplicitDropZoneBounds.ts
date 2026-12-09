/**
 * Derives content-coordinate bounds for the session list's implicit drop zones.
 *
 * B1 fix for the session-list drag geometry & performance unification
 * (`.project/plans/session-list-drag-geometry-performance-unification.md`,
 * sections 3.1, 3.2, 3.6).
 *
 * Pure geometry: no React, no platform imports.
 */

import type { TreeContentDropZone, TreeContentRow } from '@/components/ui/treeDragDrop';

import type { SessionListDragTopologyDropZone } from './_types';
import type { SessionListTreeRowMetadata } from '../drop-resolution/sessionListTreeTypes';

export const IMPLICIT_ROOT_DROP_ZONE_MIN_HEIGHT = 16;
export const IMPLICIT_ROOT_DROP_ZONE_MAX_HEIGHT = 40;

function clampBandHeight(anchorHeight: number): number {
    return Math.max(
        IMPLICIT_ROOT_DROP_ZONE_MIN_HEIGHT,
        Math.min(anchorHeight, IMPLICIT_ROOT_DROP_ZONE_MAX_HEIGHT),
    );
}

const childrenByParentCache = new WeakMap<
    ReadonlyMap<string, SessionListTreeRowMetadata>,
    ReadonlyMap<string, readonly string[]>
>();

function getChildrenByParent(
    rowMetadataById: ReadonlyMap<string, SessionListTreeRowMetadata>,
): ReadonlyMap<string, readonly string[]> {
    let cached = childrenByParentCache.get(rowMetadataById);
    if (cached) return cached;
    const map = new Map<string, string[]>();
    for (const metadata of rowMetadataById.values()) {
        if (!metadata.parentRowId) continue;
        let list = map.get(metadata.parentRowId);
        if (!list) {
            list = [];
            map.set(metadata.parentRowId, list);
        }
        list.push(metadata.rowId);
    }
    cached = map;
    childrenByParentCache.set(rowMetadataById, cached);
    return cached;
}

/**
 * The bottom content-Y of a row's visible subtree, using LIVE registry geometry.
 * Returns `null` when no row of the subtree is currently measured.
 * Uses the cached O(N) parent->children adjacency map + per-pass memoization
 * instead of rescanning `rowMetadataById` per zone.
 */
function resolveSubtreeBottom(
    anchorRowId: string,
    rowsById: ReadonlyMap<string, TreeContentRow>,
    childrenByParent: ReadonlyMap<string, readonly string[]>,
    memo: Map<string, number | null>,
    visiting: Set<string>,
): number | null {
    if (memo.has(anchorRowId)) return memo.get(anchorRowId)!;
    if (visiting.has(anchorRowId)) return null;
    visiting.add(anchorRowId);
    const self = rowsById.get(anchorRowId);
    let bottom: number | null = self ? self.bounds.y + self.bounds.height : null;
    const children = childrenByParent.get(anchorRowId);
    if (children) {
        for (let i = 0; i < children.length; i++) {
            const childBottom = resolveSubtreeBottom(children[i]!, rowsById, childrenByParent, memo, visiting);
            if (childBottom !== null) {
                bottom = bottom === null ? childBottom : Math.max(bottom, childBottom);
            }
        }
    }
    visiting.delete(anchorRowId);
    memo.set(anchorRowId, bottom);
    return bottom;
}

function buildRootEdgeZone(
    zone: SessionListDragTopologyDropZone,
    anchor: TreeContentRow,
): TreeContentDropZone {
    const height = clampBandHeight(anchor.bounds.height);
    const y = zone.role === 'root-before-first'
        ? anchor.bounds.y - height
        : anchor.bounds.y + anchor.bounds.height;
    return {
        containerId: zone.containerId,
        rootId: zone.rootId,
        parentId: zone.parentRowId,
        depth: zone.depth,
        role: zone.role,
        bounds: {
            x: anchor.bounds.x,
            y,
            width: anchor.bounds.width,
            height,
        },
    };
}

function buildSiblingBeforeZone(
    zone: SessionListDragTopologyDropZone,
    target: TreeContentRow,
    subtreeBottom: number,
): TreeContentDropZone | null {
    const gapHeight = target.bounds.y - subtreeBottom;
    if (gapHeight <= 0) return null;
    return {
        containerId: zone.containerId,
        rootId: zone.rootId,
        parentId: zone.parentRowId,
        depth: zone.depth,
        role: 'sibling-before',
        targetId: zone.targetRowId,
        bounds: {
            x: target.bounds.x,
            y: subtreeBottom,
            width: target.bounds.width,
            height: gapHeight,
        },
    };
}

export type ResolveImplicitDropZoneBoundsParams = Readonly<{
    /** Structural drop zones from the frozen snapshot topology. */
    topologyDropZones: ReadonlyArray<SessionListDragTopologyDropZone>;
    /** Live content-coordinate rows from the geometry registry. */
    rows: ReadonlyArray<TreeContentRow>;
    /** Frozen per-row metadata (parent links) for subtree collection. */
    rowMetadataById: ReadonlyMap<string, SessionListTreeRowMetadata>;
}>;

/**
 * Resolves content-coordinate `TreeContentDropZone`s for every structural zone
 * whose anchor/target rows are currently measured in the live registry.
 */
export function resolveImplicitDropZoneBounds(
    params: ResolveImplicitDropZoneBoundsParams,
): TreeContentDropZone[] {
    if (params.topologyDropZones.length === 0 || params.rows.length === 0) return [];
    const rowsById = new Map<string, TreeContentRow>();
    for (let i = 0; i < params.rows.length; i++) {
        const row = params.rows[i]!;
        rowsById.set(row.id, row);
    }
    const resolved: TreeContentDropZone[] = [];
    let childrenByParent: ReadonlyMap<string, readonly string[]> | null = null;
    let subtreeBottomMemo: Map<string, number | null> | null = null;
    let visiting: Set<string> | null = null;

    for (let i = 0; i < params.topologyDropZones.length; i++) {
        const zone = params.topologyDropZones[i]!;
        if (zone.role === 'root-before-first' || zone.role === 'root-after-last') {
            const anchor = zone.anchorRowId ? rowsById.get(zone.anchorRowId) ?? null : null;
            if (!anchor) continue;
            resolved.push(buildRootEdgeZone(zone, anchor));
            continue;
        }

        if (zone.role === 'sibling-before') {
            const target = zone.targetRowId ? rowsById.get(zone.targetRowId) ?? null : null;
            if (!target || !zone.anchorRowId) continue;
            if (!childrenByParent) {
                childrenByParent = getChildrenByParent(params.rowMetadataById);
                subtreeBottomMemo = new Map();
                visiting = new Set();
            }
            const subtreeBottom = resolveSubtreeBottom(
                zone.anchorRowId,
                rowsById,
                childrenByParent,
                subtreeBottomMemo!,
                visiting!,
            );
            if (subtreeBottom === null) continue;
            const siblingZone = buildSiblingBeforeZone(zone, target, subtreeBottom);
            if (siblingZone) resolved.push(siblingZone);
        }
    }

    return resolved;
}
