import { classifyVerticalThird } from './geometry/classifyVerticalThird';
import { computeNestInstructionDepth, computeReorderInstructionDepth } from './geometry/computeInstructionDepth';
import { containsPointer, hitTestRowAtPointer } from './geometry/hitTestRowAtPointer';
import { canTreeRowHaveChildren } from './rules/leafContainer';
import type {
    ResolveTreeInstructionParams,
    TreeContainerDropZone,
    TreeDropResult,
    TreeInstruction,
    TreeInstructionVisual,
    TreeRow,
    BlockedReason,
} from './treeDragDropTypes';

/**
 * Container rows get a wider, more forgiving middle "nest" band so dropping
 * *into* a folder is easy even on short folder headers — the top/bottom quarters
 * stay reorder edges. Leaf rows keep strict thirds (the default): their middle
 * band is a no-op (leaves can't be parents), so widening it would only grow a
 * "blocked" dead zone — unless a domain rule adopts the leaf (`canAdoptLeaf`),
 * which makes its middle a real nest target again.
 */
const CONTAINER_NEST_BAND_RATIO = 0.5;

/** The middle share of a container row, its edges held to the domain's widest reorder edge when it names one. */
function resolveContainerNestRatio(height: number, edgeBandMaxPx: number | undefined): number {
    if (edgeBandMaxPx === undefined || height <= 0) return CONTAINER_NEST_BAND_RATIO;
    return Math.max(CONTAINER_NEST_BAND_RATIO, 1 - (2 * edgeBandMaxPx) / height);
}

const noneVisual: TreeInstructionVisual = Object.freeze({ kind: 'none' as const });
const idleResult: TreeDropResult = Object.freeze({
    instruction: Object.freeze({ kind: 'idle' as const }),
    visual: noneVisual,
});

function blocked(reason: BlockedReason, hintTargetId?: string): TreeDropResult {
    return {
        instruction: hintTargetId ? { kind: 'blocked', reason, hintTargetId } : { kind: 'blocked', reason },
        visual: noneVisual,
    };
}

function result(instruction: TreeInstruction, visual: TreeInstructionVisual): TreeDropResult {
    return { instruction, visual };
}

function hitTestDropZoneAtPointer(
    dropZones: ReadonlyArray<TreeContainerDropZone>,
    pointer: NonNullable<ResolveTreeInstructionParams['pointer']>,
): TreeContainerDropZone | null {
    let best: TreeContainerDropZone | null = null;
    let bestPriority = -1;
    let bestDepth = -Infinity;
    let bestArea = Infinity;
    for (let i = 0; i < dropZones.length; i++) {
        const zone = dropZones[i]!;
        if (!containsPointer(zone.bounds, pointer)) continue;
        const priority = zone.role === 'sibling-before' || zone.role === 'sibling-after' ? 1 : 0;
        const depth = zone.depth;
        const area = zone.bounds.width * zone.bounds.height;
        if (
            best === null
            || priority > bestPriority
            || (priority === bestPriority && (
                depth > bestDepth
                || (depth === bestDepth && area < bestArea)
            ))
        ) {
            best = zone;
            bestPriority = priority;
            bestDepth = depth;
            bestArea = area;
        }
    }
    return best;
}

function exceedsMaxDepth(params: ResolveTreeInstructionParams, depth: number): boolean {
    const maxDepth = params.rules.maxDepth;
    return maxDepth !== undefined && depth + (params.source.branchHeight ?? 0) > maxDepth;
}

function resolveRowInstruction(params: ResolveTreeInstructionParams, target: TreeRow): TreeDropResult {
    if (target.id === params.source.id) return blocked('same-position', target.id);
    if (params.source.excludedDescendantIds.has(target.id)) return blocked('descendant-cycle', target.id);

    const isContainer = canTreeRowHaveChildren(target);
    const adoptsLeaf = !isContainer && params.rules.canAdoptLeaf?.(params.source, target) === true;
    const canHaveChildren = isContainer || adoptsLeaf;
    // A container the source cannot order around is one target, edge to edge: nesting decides it, with its own refusal.
    // One the source can only order around has no inside to keep free, so each half is an edge.
    const canReorder = params.rules.canReorderAround(params.source, target, target.parentId);
    const onlyReorders = isContainer && canReorder && !params.rules.canNestInto(params.source, target.id);
    const verticalThird = classifyVerticalThird(
        target.bounds,
        params.pointer!,
        onlyReorders ? 0
            : isContainer ? resolveContainerNestRatio(target.bounds.height, params.rules.containerEdgeBandMaxPx)
            : adoptsLeaf ? CONTAINER_NEST_BAND_RATIO : undefined,
    );
    if ((verticalThird === 'top' || verticalThird === 'bottom') && (canReorder || !isContainer)) {
        const depth = computeReorderInstructionDepth(target);
        if (exceedsMaxDepth(params, depth)) {
            return blocked('max-depth-exceeded', target.id);
        }
        if (!canReorder) return blocked('workspace-scope-mismatch', target.id);
        const kind = verticalThird === 'top' ? 'reorder-before' : 'reorder-after';
        const edge = verticalThird === 'top' ? 'top' : 'bottom';
        return result({
            kind,
            targetId: target.id,
            containerId: target.containerId,
            parentId: target.parentId,
            depth,
        }, {
            kind: 'line',
            targetId: target.id,
            edge,
            depth,
        });
    }

    if (!canHaveChildren) return blocked('leaf-cannot-be-parent', target.id);
    return resolveNestIntoRow(params, target, adoptsLeaf);
}

function resolveNestIntoRow(params: ResolveTreeInstructionParams, target: TreeRow, adoptsLeaf = false): TreeDropResult {
    const depth = Math.max(0, target.depth + 1);
    if (!adoptsLeaf) {
        if (exceedsMaxDepth(params, depth)) {
            return blocked('max-depth-exceeded', target.id);
        }
        if (!params.rules.canNestInto(params.source, target.id)) {
            return blocked('workspace-scope-mismatch', target.id);
        }
    }
    return result({
        kind: 'nest-into',
        targetId: target.id,
        containerId: target.id,
        parentId: target.id,
        depth,
    }, {
        kind: 'outline',
        targetId: target.id,
    });
}

function resolveDropZoneInstruction(params: ResolveTreeInstructionParams, zone: TreeContainerDropZone): TreeDropResult {
    if (params.source.excludedDescendantIds.has(zone.containerId)) {
        return blocked('descendant-cycle', zone.containerId);
    }

    if ((zone.role === 'sibling-before' || zone.role === 'sibling-after') && zone.targetId) {
        const target = params.rows.find((row) => row.id === zone.targetId);
        if (!target) return blocked('no-target');
        if (params.source.excludedDescendantIds.has(target.id)) {
            return blocked('descendant-cycle', target.id);
        }
        if (!params.rules.canReorderAround(params.source, target, zone.parentId)) {
            // The gap belongs to the heading below it, so it takes what that heading takes.
            return canTreeRowHaveChildren(target) ? resolveNestIntoRow(params, target)
                : blocked('workspace-scope-mismatch', target.id);
        }
        if (exceedsMaxDepth(params, zone.depth)) {
            return blocked('max-depth-exceeded', target.id);
        }
        const kind = zone.role === 'sibling-before' ? 'reorder-before' : 'reorder-after';
        const edge = zone.role === 'sibling-before' ? 'top' : 'bottom';
        return result({
            kind,
            targetId: target.id,
            containerId: zone.containerId,
            parentId: zone.parentId,
            depth: zone.depth,
        }, {
            kind: 'line',
            targetId: target.id,
            edge,
            depth: zone.depth,
        });
    }

    if (zone.role === 'container-body') {
        const depth = computeNestInstructionDepth(zone);
        if (exceedsMaxDepth(params, depth)) {
            return blocked('max-depth-exceeded', zone.containerId);
        }
        if (!params.rules.canNestInto(params.source, zone.containerId)) {
            return blocked('workspace-scope-mismatch', zone.containerId);
        }
        return result({
            kind: 'nest-into',
            targetId: zone.containerId,
            containerId: zone.containerId,
            parentId: zone.containerId,
            depth,
        }, {
            kind: 'outline',
            targetId: zone.containerId,
        });
    }

    if (exceedsMaxDepth(params, zone.depth)) {
        return blocked('max-depth-exceeded', zone.containerId);
    }
    if (params.rules.canMoveToRoot && !params.rules.canMoveToRoot(params.source, zone)) {
        return blocked('workspace-scope-mismatch', zone.containerId);
    }

    const edge = zone.role === 'root-before-first' ? 'top' : 'bottom';
    return result({
        kind: 'move-to-root',
        containerId: zone.containerId,
        rootId: zone.rootId,
        depth: zone.depth,
    }, zone.role === 'root-empty' ? {
        kind: 'outline',
        targetId: zone.containerId,
    } : {
        kind: 'line',
        targetId: zone.containerId,
        edge,
        depth: zone.depth,
        dropZoneRole: zone.role,
    });
}

export function resolveTreeInstruction(params: ResolveTreeInstructionParams): TreeDropResult {
    if (!params.pointer) return idleResult;

    const rowTarget = hitTestRowAtPointer(params.rows, params.pointer, params.source.id);
    if (rowTarget) return resolveRowInstruction(params, rowTarget);

    const dropZoneTarget = hitTestDropZoneAtPointer(params.dropZones, params.pointer);
    if (dropZoneTarget) return resolveDropZoneInstruction(params, dropZoneTarget);

    return blocked('no-target');
}
