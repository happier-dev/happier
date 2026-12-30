import type {
    SplitCanvasAxis,
    SplitCanvasDirection,
    SplitCanvasLeafNode,
    SplitCanvasLeafRect,
    SplitCanvasNode,
    SplitCanvasPlacement,
    SplitCanvasSplitNode,
} from './splitCanvasTypes';

function clampRatio(ratio: number, minRatio: number, maxRatio: number): number {
    return Math.min(maxRatio, Math.max(minRatio, ratio));
}

export function createSplitCanvasSplitNode<TLeafPayload>(
    params: Readonly<{
        id: string;
        axis: SplitCanvasAxis;
        placement: SplitCanvasPlacement;
        targetLeaf: SplitCanvasLeafNode<TLeafPayload>;
        newLeaf: SplitCanvasLeafNode<TLeafPayload>;
        ratio: number;
    }>,
): SplitCanvasSplitNode<TLeafPayload> {
    const splitId = params.id;
    if (params.placement === 'before') {
        return {
            id: splitId,
            kind: 'split',
            axis: params.axis,
            ratio: params.ratio,
            first: params.newLeaf,
            second: params.targetLeaf,
        };
    }
    return {
        id: splitId,
        kind: 'split',
        axis: params.axis,
        ratio: params.ratio,
        first: params.targetLeaf,
        second: params.newLeaf,
    };
}

export function collectSplitCanvasLeaves<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
): SplitCanvasLeafNode<TLeafPayload>[] {
    if (!node) return [];
    if (node.kind === 'leaf') return [node];
    return [
        ...collectSplitCanvasLeaves(node.first),
        ...collectSplitCanvasLeaves(node.second),
    ];
}

export function countSplitCanvasLeaves<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
): number {
    if (!node) return 0;
    if (node.kind === 'leaf') return 1;
    return countSplitCanvasLeaves(node.first) + countSplitCanvasLeaves(node.second);
}

export function findSplitCanvasLeaf<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    leafId: string,
): SplitCanvasLeafNode<TLeafPayload> | null {
    if (!node) return null;
    if (node.kind === 'leaf') {
        return node.id === leafId ? node : null;
    }
    return findSplitCanvasLeaf(node.first, leafId) ?? findSplitCanvasLeaf(node.second, leafId);
}

export function findSplitCanvasSplit<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    splitId: string,
): SplitCanvasSplitNode<TLeafPayload> | null {
    if (!node || node.kind === 'leaf') return null;
    if (node.id === splitId) return node;
    return findSplitCanvasSplit(node.first, splitId) ?? findSplitCanvasSplit(node.second, splitId);
}

export function splitSplitCanvasLeaf<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    params: Readonly<{
        targetLeafId: string;
        axis: SplitCanvasAxis;
        placement: SplitCanvasPlacement;
        newLeaf: SplitCanvasLeafNode<TLeafPayload>;
        ratio: number;
    }>,
): SplitCanvasNode<TLeafPayload> | null {
    if (!node) return null;
    // Restored trees retain their identities. Allocate against the entire live
    // tree, including sibling branches, rather than a process-local counter.
    const ids = new Set([params.newLeaf.id]);
    const collectIds = (current: SplitCanvasNode<TLeafPayload>): void => {
        ids.add(current.id);
        if (current.kind === 'split') {
            collectIds(current.first);
            collectIds(current.second);
        }
    };
    collectIds(node);
    let nextId = 1;
    while (ids.has(`split:${nextId}`)) nextId++;
    const id = `split:${nextId}`;
    const splitLeaf = (current: SplitCanvasNode<TLeafPayload>): SplitCanvasNode<TLeafPayload> => {
        if (current.kind === 'leaf') {
            if (current.id !== params.targetLeafId) return current;
            return createSplitCanvasSplitNode({ id, axis: params.axis, placement: params.placement,
                targetLeaf: current, newLeaf: params.newLeaf, ratio: params.ratio });
        }
        const first = splitLeaf(current.first);
        if (first !== current.first) return { ...current, first };
        const second = splitLeaf(current.second);
        return second !== current.second ? { ...current, second } : current;
    };
    return splitLeaf(node);
}

export function replaceSplitCanvasLeaf<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    leafId: string,
    nextLeaf: SplitCanvasLeafNode<TLeafPayload>,
): SplitCanvasNode<TLeafPayload> | null {
    if (!node) return null;
    if (node.kind === 'leaf') {
        return node.id === leafId ? nextLeaf : node;
    }

    const nextFirst = replaceSplitCanvasLeaf(node.first, leafId, nextLeaf);
    if (nextFirst !== node.first) return { ...node, first: nextFirst ?? node.first };
    const nextSecond = replaceSplitCanvasLeaf(node.second, leafId, nextLeaf);
    if (nextSecond !== node.second) return { ...node, second: nextSecond ?? node.second };
    return node;
}

export function setSplitCanvasRatio<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    params: Readonly<{
        splitId: string;
        ratio: number;
        minRatio: number;
        maxRatio: number;
    }>,
): SplitCanvasNode<TLeafPayload> | null {
    if (!node) return null;
    if (node.kind === 'leaf') return node;
    if (node.id === params.splitId) {
        const nextRatio = clampRatio(params.ratio, params.minRatio, params.maxRatio);
        if (nextRatio === node.ratio) return node;
        return {
            ...node,
            ratio: nextRatio,
        };
    }
    const nextFirst = setSplitCanvasRatio(node.first, params);
    if (nextFirst !== node.first) return { ...node, first: nextFirst ?? node.first };
    const nextSecond = setSplitCanvasRatio(node.second, params);
    if (nextSecond !== node.second) return { ...node, second: nextSecond ?? node.second };
    return node;
}

export function rebalanceSplitCanvasTree<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    params: Readonly<{
        minRatio: number;
        maxRatio: number;
    }>,
): SplitCanvasNode<TLeafPayload> | null {
    if (!node || node.kind === 'leaf') return node;
    const nextRatio = clampRatio(node.ratio, params.minRatio, params.maxRatio);
    const nextFirst = rebalanceSplitCanvasTree(node.first, params) ?? node.first;
    const nextSecond = rebalanceSplitCanvasTree(node.second, params) ?? node.second;
    if (nextRatio === node.ratio && nextFirst === node.first && nextSecond === node.second) {
        return node;
    }
    return {
        ...node,
        ratio: nextRatio,
        first: nextFirst,
        second: nextSecond,
    };
}

export type RemoveSplitCanvasLeafResult<TLeafPayload> = Readonly<{
    nextRoot: SplitCanvasNode<TLeafPayload> | null;
    removedLeaf: SplitCanvasLeafNode<TLeafPayload> | null;
    fallbackFocusLeafId: string | null;
}>;

export function removeSplitCanvasLeaf<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    leafId: string,
): RemoveSplitCanvasLeafResult<TLeafPayload> {
    if (!node) {
        return {
            nextRoot: null,
            removedLeaf: null,
            fallbackFocusLeafId: null,
        };
    }

    if (node.kind === 'leaf') {
        if (node.id !== leafId) {
            return {
                nextRoot: node,
                removedLeaf: null,
                fallbackFocusLeafId: null,
            };
        }
        return {
            nextRoot: null,
            removedLeaf: node,
            fallbackFocusLeafId: null,
        };
    }

    const left = removeSplitCanvasLeaf(node.first, leafId);
    if (left.removedLeaf) {
        if (!left.nextRoot) {
            return {
                nextRoot: node.second,
                removedLeaf: left.removedLeaf,
                fallbackFocusLeafId: getFirstSplitCanvasLeafId(node.second),
            };
        }
        return {
            nextRoot: { ...node, first: left.nextRoot },
            removedLeaf: left.removedLeaf,
            fallbackFocusLeafId: left.fallbackFocusLeafId,
        };
    }

    const right = removeSplitCanvasLeaf(node.second, leafId);
    if (right.removedLeaf) {
        if (!right.nextRoot) {
            return {
                nextRoot: node.first,
                removedLeaf: right.removedLeaf,
                fallbackFocusLeafId: getLastSplitCanvasLeafId(node.first),
            };
        }
        return {
            nextRoot: { ...node, second: right.nextRoot },
            removedLeaf: right.removedLeaf,
            fallbackFocusLeafId: right.fallbackFocusLeafId,
        };
    }

    return {
        nextRoot: node,
        removedLeaf: null,
        fallbackFocusLeafId: null,
    };
}

export function getFirstSplitCanvasLeafId<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
): string | null {
    if (!node) return null;
    if (node.kind === 'leaf') return node.id;
    return getFirstSplitCanvasLeafId(node.first) ?? getFirstSplitCanvasLeafId(node.second);
}

export function getLastSplitCanvasLeafId<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
): string | null {
    if (!node) return null;
    if (node.kind === 'leaf') return node.id;
    return getLastSplitCanvasLeafId(node.second) ?? getLastSplitCanvasLeafId(node.first);
}

export function splitCanvasSubtreeContainsLeaf<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    leafId: string | null,
): boolean {
    if (!node || !leafId) return false;
    if (node.kind === 'leaf') return node.id === leafId;
    return splitCanvasSubtreeContainsLeaf(node.first, leafId) || splitCanvasSubtreeContainsLeaf(node.second, leafId);
}

export function collectSplitCanvasLeafRects<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    rect: Readonly<{ x: number; y: number; width: number; height: number }> = {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
    },
    layout?: Readonly<{
        dividerSizePx: Readonly<Record<SplitCanvasAxis, number>>;
        resolveRatio: (split: SplitCanvasSplitNode<TLeafPayload>, size: Readonly<{ width: number; height: number }>) => number;
    }>,
): SplitCanvasLeafRect[] {
    if (!node) return [];
    if (node.kind === 'leaf') {
        return [{
            leafId: node.id,
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        }];
    }

    const dividerSize = layout?.dividerSizePx[node.axis] ?? 0;
    const ratio = layout?.resolveRatio(node, rect) ?? node.ratio;
    if (node.axis === 'row') {
        const availableWidth = Math.max(0, rect.width - dividerSize);
        const firstWidth = availableWidth * ratio;
        const secondWidth = availableWidth - firstWidth;
        return [
            ...collectSplitCanvasLeafRects(node.first, {
                x: rect.x,
                y: rect.y,
                width: firstWidth,
                height: rect.height,
            }, layout),
            ...collectSplitCanvasLeafRects(node.second, {
                x: rect.x + firstWidth + dividerSize,
                y: rect.y,
                width: secondWidth,
                height: rect.height,
            }, layout),
        ];
    }

    const availableHeight = Math.max(0, rect.height - dividerSize);
    const firstHeight = availableHeight * ratio;
    const secondHeight = availableHeight - firstHeight;
    return [
        ...collectSplitCanvasLeafRects(node.first, {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: firstHeight,
        }, layout),
        ...collectSplitCanvasLeafRects(node.second, {
            x: rect.x,
            y: rect.y + firstHeight + dividerSize,
            width: rect.width,
            height: secondHeight,
        }, layout),
    ];
}

function rangesOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
    return Math.min(endA, endB) - Math.max(startA, startB) > 0.0001;
}

export type SplitCanvasAdjacencyGeometry = Readonly<{
    rects: readonly SplitCanvasLeafRect[];
    dividerSizePx: Readonly<Record<SplitCanvasAxis, number>>;
}>;

function resolveDirectionCandidateDistance(
    current: SplitCanvasLeafRect,
    candidate: SplitCanvasLeafRect,
    direction: SplitCanvasDirection,
    dividerSizePx: SplitCanvasAdjacencyGeometry['dividerSizePx'] | undefined,
): number | null {
    const gap = dividerSizePx?.[direction === 'left' || direction === 'right' ? 'row' : 'column'] ?? 0;
    const epsilon = 0.0001;
    if (direction === 'left') {
        if (Math.abs((candidate.x + candidate.width + gap) - current.x) > epsilon) return null;
        if (!rangesOverlap(current.y, current.y + current.height, candidate.y, candidate.y + candidate.height)) return null;
        return Math.abs((candidate.y + (candidate.height / 2)) - (current.y + (current.height / 2)));
    }
    if (direction === 'right') {
        if (Math.abs((current.x + current.width + gap) - candidate.x) > epsilon) return null;
        if (!rangesOverlap(current.y, current.y + current.height, candidate.y, candidate.y + candidate.height)) return null;
        return Math.abs((candidate.y + (candidate.height / 2)) - (current.y + (current.height / 2)));
    }
    if (direction === 'up') {
        if (Math.abs((candidate.y + candidate.height + gap) - current.y) > epsilon) return null;
        if (!rangesOverlap(current.x, current.x + current.width, candidate.x, candidate.x + candidate.width)) return null;
        return Math.abs((candidate.x + (candidate.width / 2)) - (current.x + (current.width / 2)));
    }
    if (Math.abs((current.y + current.height + gap) - candidate.y) > epsilon) return null;
    if (!rangesOverlap(current.x, current.x + current.width, candidate.x, candidate.x + candidate.width)) return null;
    return Math.abs((candidate.x + (candidate.width / 2)) - (current.x + (current.width / 2)));
}

export function findAdjacentSplitCanvasLeafIdInTree<TLeafPayload>(
    node: SplitCanvasNode<TLeafPayload> | null,
    leafId: string,
    direction: SplitCanvasDirection,
    geometry?: SplitCanvasAdjacencyGeometry,
): string | null {
    const rects = geometry?.rects ?? collectSplitCanvasLeafRects(node);
    const current = rects.find((entry) => entry.leafId === leafId);
    if (!current) return null;

    let bestLeafId: string | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const candidate of rects) {
        if (candidate.leafId === leafId) continue;
        const distance = resolveDirectionCandidateDistance(current, candidate, direction, geometry?.dividerSizePx);
        if (distance == null) continue;
        if (distance < bestDistance) {
            bestDistance = distance;
            bestLeafId = candidate.leafId;
        }
    }

    return bestLeafId;
}
