/**
 * Resolves a drag pointer against the FROZEN topology + the LIVE content-
 * coordinate geometry registry + live viewport metrics.
 *
 * Phase 2/3 of the session-list drag geometry & performance unification
 * (`.project/plans/session-list-drag-geometry-performance-unification.md`,
 * sections 1.4, 3.2, 3.4). This is the wrong-blue-line fix: it converts the
 * window pointer into stable content coordinates with the live viewport, then
 * hit-tests against the live registry geometry. There is NO per-pointer-frame
 * `buildSessionListTreeRows` and NO stale-bounds rebasing — the registry holds
 * content bounds that never move with scroll, so the resolved target always sits
 * under the pointer.
 *
 * Output:
 * - `result`: the `TreeDropResult` (instruction + visual), resolved with the
 *   session-list rules (eligibility) against the frozen topology metadata
 *   combined with live content geometry;
 * - `geometry`: numeric VIEWPORT-coordinate overlay geometry derived from the
 *   live content bounds plus the live scroll offset, ready for the overlay's
 *   shared values.
 *
 */

import {
    resolveTreeDropVisualGeometry,
    windowPointerToContentPointer,
    containsPointer,
    type TreeContentRow,
    type TreeContentDropZone,
    type TreeDropContentGeometry,
    type TreeDropGeometryRegistry,
    type TreeDropResult,
    type TreeDropVisualGeometry,
    type TreeRow,
    type TreeContainerDropZone,
    type TreeViewportMetrics,
    type WindowPointer,
} from '@/components/ui/treeDragDrop';

import type { SessionListDragSnapshot } from './_types';
import { resolveImplicitDropZoneBounds } from './resolveImplicitDropZoneBounds';
import { resolveSessionListInstruction } from '../drop-resolution/resolveSessionListInstruction';
import type { SessionListTreeDropResult, SessionListTreeModel } from '../drop-resolution/sessionListTreeTypes';
import { SESSION_LIST_SUPPORTING_SECTIONS_NODE } from '../sessionListVirtualizedNodes';

const IDLE_RESULT: TreeDropResult = Object.freeze({
    instruction: Object.freeze({ kind: 'idle' }),
    visual: Object.freeze({ kind: 'none' }),
});

const NONE_GEOMETRY: TreeDropVisualGeometry = Object.freeze({ kind: 'none' });

export type ResolveSessionListDragPointerParams = Readonly<{
    /** The frozen drag snapshot (tree topology + source), built at drag start. */
    snapshot: SessionListDragSnapshot;
    /** The live content-coordinate geometry registry (queried, never frozen). */
    registry: Pick<TreeDropGeometryRegistry, 'getContentGeometry'>;
    /** The current window-space pointer, or `null` when there is no pointer. */
    pointer: WindowPointer | null;
    /** Live viewport + scroll metrics, read once per resolve. */
    viewport: TreeViewportMetrics;
    /** Effective policy for the dragged Session's current visible group. */
    canReorderSessionSiblings?: boolean;
    /** Whether the dragged Session may be put under a target Session (`manager`, R-03). */
    canPutSessionUnder?: (sessionId: string, managerSessionId: string) => boolean;
}>;

export type ResolveSessionListDragPointerResult = Readonly<{
    /** Resolved instruction + visual (visual targets agree with the instruction). */
    result: SessionListTreeDropResult;
    /** Numeric viewport-coordinate overlay geometry, or `{ kind: 'none' }`. */
    geometry: TreeDropVisualGeometry;
}>;

/**
 * `TreeContentRow`/`TreeContentDropZone` are structurally identical to
 * `TreeRow`/`TreeContainerDropZone` (content bounds share the `WindowBounds`
 * shape). The instruction resolver only needs rows in ONE coordinate space that
 * matches the pointer; we keep everything in content space here.
 */
type CachedDerivedGeometry = Readonly<{
    supportingRow: TreeContentRow | null;
    dropZones: ReadonlyArray<TreeContentDropZone>;
    tree: SessionListTreeModel;
}>;

// Registry snapshots are frozen per geometry change; caching per (geometry, snapshot)
// avoids recomputing implicit drop zones and copying rows/zones on every 60-120fps move.
const derivedGeometryCache = new WeakMap<
    TreeDropContentGeometry,
    WeakMap<SessionListDragSnapshot, CachedDerivedGeometry>
>();

function readDerivedGeometry(
    snapshot: SessionListDragSnapshot,
    geometry: TreeDropContentGeometry,
): CachedDerivedGeometry {
    let bySnapshot = derivedGeometryCache.get(geometry);
    const cached = bySnapshot?.get(snapshot);
    if (cached) return cached;

    let supportingRow: TreeContentRow | null = null;
    for (let i = 0; i < geometry.rows.length; i++) {
        const row = geometry.rows[i]!;
        if (row.id === SESSION_LIST_SUPPORTING_SECTIONS_NODE.id) {
            supportingRow = row;
            break;
        }
    }

    const implicitDropZones = resolveImplicitDropZoneBounds({
        topologyDropZones: snapshot.topology.dropZones,
        rows: geometry.rows,
        rowMetadataById: snapshot.topology.rowMetadataById,
    });
    const dropZones: ReadonlyArray<TreeContentDropZone> = geometry.dropZones.length > 0
        ? [...geometry.dropZones, ...implicitDropZones]
        : implicitDropZones;

    // `TreeContentRow`/`TreeContentDropZone` are structurally identical to `TreeRow`/`TreeContainerDropZone`,
    // so passing the frozen arrays directly avoids allocating 2 new arrays per frame and preserves WeakMap hit-test indices.
    const tree: SessionListTreeModel = {
        items: snapshot.frozenItems,
        rows: geometry.rows as ReadonlyArray<TreeRow>,
        dropZones: dropZones as ReadonlyArray<TreeContainerDropZone>,
        rowMetadataById: snapshot.topology.rowMetadataById,
        containerMetadataById: snapshot.topology.containerMetadataById,
        childrenByParentRowId: snapshot.topology.childrenByParentRowId,
        unrootedSessionsByRowId: snapshot.topology.unrootedSessionsByRowId,
    };

    const derived: CachedDerivedGeometry = { supportingRow, dropZones, tree };
    if (Object.isFrozen(geometry)) {
        if (!bySnapshot) {
            bySnapshot = new WeakMap();
            derivedGeometryCache.set(geometry, bySnapshot);
        }
        bySnapshot.set(snapshot, derived);
    }
    return derived;
}

export function resolveSessionListDragPointer(
    params: ResolveSessionListDragPointerParams,
): ResolveSessionListDragPointerResult {
    const { snapshot, registry, pointer, viewport } = params;

    if (!pointer) {
        return { result: IDLE_RESULT, geometry: NONE_GEOMETRY };
    }

    const contentPointer = windowPointerToContentPointer(pointer, viewport);
    if (!contentPointer) {
        return { result: IDLE_RESULT, geometry: NONE_GEOMETRY };
    }

    const geometry = registry.getContentGeometry();
    const { supportingRow, dropZones, tree } = readDerivedGeometry(snapshot, geometry);
    // Drafts occupies real content space, not a root/sibling gap.
    // Exclude it before implicit zones can turn that space into a drop target.
    if (supportingRow && containsPointer(supportingRow.bounds, contentPointer)) {
        return { result: IDLE_RESULT, geometry: NONE_GEOMETRY };
    }

    const result = resolveSessionListInstruction({
        tree,
        source: snapshot.source.treeSource,
        pointer: contentPointer,
        foldersFeatureEnabled: snapshot.foldersFeatureEnabled,
        canReorderSessionSiblings: params.canReorderSessionSiblings,
        ...(params.canPutSessionUnder ? { canPutSessionUnder: params.canPutSessionUnder } : {}),
    });

    const overlayGeometry = resolveTreeDropVisualGeometry({
        visual: result.visual,
        rows: geometry.rows,
        dropZones,
        viewport,
    });

    return { result, geometry: overlayGeometry };
}
