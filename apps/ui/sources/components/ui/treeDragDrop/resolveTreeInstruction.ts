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

const MIN_INDEXED_ENTRIES = 16;

type IndexedDropZoneEntry = Readonly<{
    zone: TreeContainerDropZone;
    x: number;
    right: number;
    y: number;
    bottom: number;
    priority: number;
    depth: number;
    area: number;
    originalIndex: number;
}>;

type DropZoneYIntervalIndex = Readonly<{
    entries: readonly IndexedDropZoneEntry[];
    prefixMaxBottom: Float64Array;
}>;

const dropZoneIndexCache = new WeakMap<ReadonlyArray<TreeContainerDropZone>, DropZoneYIntervalIndex>();
const instructionRowsByIdCache = new WeakMap<ReadonlyArray<TreeRow>, ReadonlyMap<string, TreeRow>>();

function getOrBuildDropZoneIndex(dropZones: ReadonlyArray<TreeContainerDropZone>): DropZoneYIntervalIndex {
    let cached = dropZoneIndexCache.get(dropZones);
    if (cached) return cached;
    const entries: IndexedDropZoneEntry[] = new Array(dropZones.length);
    for (let i = 0; i < dropZones.length; i += 1) {
        const zone = dropZones[i]!;
        const bounds = zone.bounds;
        entries[i] = {
            zone,
            x: bounds.x,
            right: bounds.x + bounds.width,
            y: bounds.y,
            bottom: bounds.y + bounds.height,
            priority: zone.role === 'sibling-before' || zone.role === 'sibling-after' ? 1 : 0,
            depth: zone.depth,
            area: bounds.width * bounds.height,
            originalIndex: i,
        };
    }
    entries.sort((left, right) => left.y - right.y || left.originalIndex - right.originalIndex);
    const prefixMaxBottom = new Float64Array(entries.length);
    let maxBottom = -Infinity;
    for (let i = 0; i < entries.length; i += 1) {
        const bottom = entries[i]!.bottom;
        if (bottom > maxBottom) maxBottom = bottom;
        prefixMaxBottom[i] = maxBottom;
    }
    cached = { entries, prefixMaxBottom };
    dropZoneIndexCache.set(dropZones, cached);
    return cached;
}

function findInstructionRowById(rows: ReadonlyArray<TreeRow>, rowId: string): TreeRow | undefined {
    if (rows.length >= MIN_INDEXED_ENTRIES && Object.isFrozen(rows)) {
        let index = instructionRowsByIdCache.get(rows);
        if (!index) {
            const map = new Map<string, TreeRow>();
            for (let i = 0; i < rows.length; i += 1) {
                const candidate = rows[i]!;
                if (!map.has(candidate.id)) map.set(candidate.id, candidate);
            }
            index = map;
            instructionRowsByIdCache.set(rows, index);
        }
        return index.get(rowId);
    }
    return rows.find((row) => row.id === rowId);
}

function hitTestDropZoneAtPointer(
    dropZones: ReadonlyArray<TreeContainerDropZone>,
    pointer: NonNullable<ResolveTreeInstructionParams['pointer']>,
): TreeContainerDropZone | null {
    if (dropZones.length >= MIN_INDEXED_ENTRIES && Object.isFrozen(dropZones)) {
        const { entries, prefixMaxBottom } = getOrBuildDropZoneIndex(dropZones);
        let low = 0;
        let high = entries.length - 1;
        let upper = -1;
        while (low <= high) {
            const mid = (low + high) >>> 1;
            if (entries[mid]!.y <= pointer.y) {
                upper = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }
        let best: TreeContainerDropZone | null = null;
        let bestPriority = -1;
        let bestDepth = -Infinity;
        let bestArea = Infinity;
        let bestOriginalIndex = Infinity;
        for (let i = upper; i >= 0; i -= 1) {
            if (prefixMaxBottom[i]! <= pointer.y) break;
            const entry = entries[i]!;
            if (pointer.y >= entry.bottom || pointer.x < entry.x || pointer.x >= entry.right) continue;
            if (
                best === null
                || entry.priority > bestPriority
                || (entry.priority === bestPriority && (
                    entry.depth > bestDepth
                    || (entry.depth === bestDepth && (
                        entry.area < bestArea
                        || (entry.area === bestArea && entry.originalIndex < bestOriginalIndex)
                    ))
                ))
            ) {
                best = entry.zone;
                bestPriority = entry.priority;
                bestDepth = entry.depth;
                bestArea = entry.area;
                bestOriginalIndex = entry.originalIndex;
            }
        }
        return best;
    }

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

function resolveRowInstruction(params: ResolveTreeInstructionParams, target: TreeRow): TreeDropResult {
    if (target.id === params.source.id) return blocked('same-position', target.id);
    if (params.source.excludedDescendantIds.has(target.id)) return blocked('descendant-cycle', target.id);

    const isContainer = canTreeRowHaveChildren(target);
    const adoptsLeaf = !isContainer && params.rules.canAdoptLeaf?.(params.source, target) === true;
    const canHaveChildren = isContainer || adoptsLeaf;
    const verticalThird = classifyVerticalThird(
        target.bounds,
        params.pointer!,
        canHaveChildren ? CONTAINER_NEST_BAND_RATIO : undefined,
    );
    if (verticalThird === 'top' || verticalThird === 'bottom') {
        const depth = computeReorderInstructionDepth(target);
        if (typeof params.rules.maxDepth === 'number' && depth > params.rules.maxDepth) {
            return blocked('max-depth-exceeded', target.id);
        }
        if (!params.rules.canReorderAround(params.source, target, target.parentId)) {
            return blocked('workspace-scope-mismatch', target.id);
        }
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
    const depth = Math.max(0, target.depth + 1);
    if (!adoptsLeaf) {
        if (typeof params.rules.maxDepth === 'number' && depth > params.rules.maxDepth) {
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
        const target = findInstructionRowById(params.rows, zone.targetId);
        if (!target) return blocked('no-target');
        if (params.source.excludedDescendantIds.has(target.id)) {
            return blocked('descendant-cycle', target.id);
        }
        if (typeof params.rules.maxDepth === 'number' && zone.depth > params.rules.maxDepth) {
            return blocked('max-depth-exceeded', target.id);
        }
        if (!params.rules.canReorderAround(params.source, target, zone.parentId)) {
            return blocked('workspace-scope-mismatch', target.id);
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
        if (typeof params.rules.maxDepth === 'number' && depth > params.rules.maxDepth) {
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

    if (typeof params.rules.maxDepth === 'number' && zone.depth > params.rules.maxDepth) {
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
