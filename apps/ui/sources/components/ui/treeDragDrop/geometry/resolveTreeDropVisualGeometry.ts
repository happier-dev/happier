/**
 * Headless resolver: a `TreeInstructionVisual` plus content-coordinate row /
 * drop-zone geometry plus live viewport metrics -> numeric overlay geometry.
 *
 * Phase 1 of `.project/plans/session-list-drag-geometry-performance-unification.md`
 * (section 3.1). This is the pure bridge between the instruction layer
 * (`resolveTreeInstruction`) and the list-level drop overlay (`TreeDropOverlay`):
 * it turns "draw a line at the top edge of row X" into actual viewport-overlay
 * numbers the overlay can render without any React row reconciliation.
 *
 * No React, no theme, no session-list imports — only geometry math.
 */

import type { TreeInstructionVisual } from '../treeDragDropTypes';
import type { TreeContentBounds, TreeDropVisualGeometry, TreeViewportMetrics } from './treeContentGeometryTypes';
import type { TreeContentDropZone, TreeContentRow } from '../registry/treeDropRegistryTypes';
import { contentBoundsToOverlayGeometry } from './treeDropCoordinateSpace';

/**
 * Thickness, in px, of the reorder indicator line rectangle. The line is
 * centred on the target edge so it reads as sitting exactly between two rows.
 */
export const TREE_DROP_VISUAL_LINE_THICKNESS = 2;

export type ResolveTreeDropVisualGeometryParams = Readonly<{
    visual: TreeInstructionVisual;
    rows: ReadonlyArray<TreeContentRow>;
    dropZones: ReadonlyArray<TreeContentDropZone>;
    viewport: TreeViewportMetrics;
}>;

const noneGeometry: TreeDropVisualGeometry = Object.freeze({ kind: 'none' as const });

const rowsByIdCache = new WeakMap<ReadonlyArray<TreeContentRow>, ReadonlyMap<string, TreeContentRow>>();

function findRowById(
    rows: ReadonlyArray<TreeContentRow>,
    targetId: string,
): TreeContentRow | undefined {
    if (rows.length >= 16 && Object.isFrozen(rows)) {
        let index = rowsByIdCache.get(rows);
        if (!index) {
            const map = new Map<string, TreeContentRow>();
            for (let i = 0; i < rows.length; i++) {
                const candidate = rows[i]!;
                if (!map.has(candidate.id)) map.set(candidate.id, candidate);
            }
            index = map;
            rowsByIdCache.set(rows, index);
        }
        return index.get(targetId);
    }
    return rows.find((candidate) => candidate.id === targetId);
}

/**
 * Resolve the content bounds the visual `targetId` refers to. Row-hit visuals
 * intentionally prefer rows, while root drop-zone line visuals carry their
 * originating `dropZoneRole` so a container-id visual can target the implicit
 * zone band instead of a registered container/header row with the same id.
 */
type DropZonesLookupIndex = Readonly<{
    byRoleAndId: ReadonlyMap<string, TreeContentDropZone>;
    byId: ReadonlyMap<string, TreeContentDropZone>;
}>;

const dropZonesLookupCache = new WeakMap<ReadonlyArray<TreeContentDropZone>, DropZonesLookupIndex>();

function getOrBuildDropZonesLookup(dropZones: ReadonlyArray<TreeContentDropZone>): DropZonesLookupIndex {
    let cached = dropZonesLookupCache.get(dropZones);
    if (cached) return cached;
    const byRoleAndId = new Map<string, TreeContentDropZone>();
    const byId = new Map<string, TreeContentDropZone>();
    for (let i = 0; i < dropZones.length; i += 1) {
        const candidate = dropZones[i]!;
        const containerRoleKey = `${candidate.role}\u0000${candidate.containerId}`;
        if (!byRoleAndId.has(containerRoleKey)) byRoleAndId.set(containerRoleKey, candidate);
        if (!byId.has(candidate.containerId)) byId.set(candidate.containerId, candidate);
        if (candidate.targetId !== undefined) {
            const targetRoleKey = `${candidate.role}\u0000${candidate.targetId}`;
            if (!byRoleAndId.has(targetRoleKey)) byRoleAndId.set(targetRoleKey, candidate);
            if (!byId.has(candidate.targetId)) byId.set(candidate.targetId, candidate);
        }
    }
    cached = { byRoleAndId, byId };
    dropZonesLookupCache.set(dropZones, cached);
    return cached;
}

function findDropZoneById(
    dropZones: ReadonlyArray<TreeContentDropZone>,
    targetId: string,
    role?: TreeContentDropZone['role'],
): TreeContentDropZone | undefined {
    if (dropZones.length >= 16 && Object.isFrozen(dropZones)) {
        const lookup = getOrBuildDropZonesLookup(dropZones);
        return role !== undefined
            ? lookup.byRoleAndId.get(`${role}\u0000${targetId}`)
            : lookup.byId.get(targetId);
    }
    if (role !== undefined) {
        return dropZones.find((candidate) => (
            candidate.role === role
            && (candidate.containerId === targetId || candidate.targetId === targetId)
        ));
    }
    return dropZones.find((candidate) => (
        candidate.containerId === targetId || candidate.targetId === targetId
    ));
}

function findTargetContentBounds(
    visual: Exclude<TreeInstructionVisual, { kind: 'none' }>,
    rows: ReadonlyArray<TreeContentRow>,
    dropZones: ReadonlyArray<TreeContentDropZone>,
): TreeContentBounds | null {
    const targetId = visual.targetId;
    if (visual.kind === 'line' && visual.dropZoneRole) {
        const dropZone = findDropZoneById(dropZones, targetId, visual.dropZoneRole);
        if (dropZone) return dropZone.bounds;
    }

    const row = findRowById(rows, targetId);
    if (row) return row.bounds;
    const dropZone = findDropZoneById(dropZones, targetId);
    return dropZone ? dropZone.bounds : null;
}

/**
 * Resolve numeric viewport-overlay geometry for the current drag visual.
 */
export function resolveTreeDropVisualGeometry(
    params: ResolveTreeDropVisualGeometryParams,
): TreeDropVisualGeometry {
    const { visual, rows, dropZones, viewport } = params;
    if (visual.kind === 'none') return noneGeometry;

    const targetBounds = findTargetContentBounds(visual, rows, dropZones);
    if (!targetBounds) return noneGeometry;

    const frame = contentBoundsToOverlayGeometry(targetBounds, viewport);

    if (visual.kind === 'outline') {
        return { kind: 'outline', targetId: visual.targetId, geometry: frame };
    }

    const edgeCenterTop = visual.edge === 'top' ? frame.top : frame.top + frame.height;
    return {
        kind: 'line',
        depth: visual.depth,
        edge: visual.edge,
        targetId: visual.targetId,
        geometry: {
            top: edgeCenterTop - TREE_DROP_VISUAL_LINE_THICKNESS / 2,
            left: frame.left,
            width: frame.width,
            height: TREE_DROP_VISUAL_LINE_THICKNESS,
        },
    };
}
