/**
 * Canvas geometry for Boards: where a card lands when dropped or moved by keyboard, and how many
 * card columns the unplaced cards flow into. Positions are logical pixels from the canvas origin and
 * are the user's data (`positionsByItemRef`); they are kept on phones, which show By status only.
 */
export const BOARD_CANVAS_METRICS = Object.freeze({
    /** The snap grid, and the keyboard's move step. */
    gridStepPx: 24,
    /** A whole number of grid steps, so the horizontal gutter is exactly one step. */
    cardWidthPx: 408,
    gapPx: 24,
    /** The canvas's inner margin, so a card at the origin does not touch the page edge. */
    paddingPx: 24,
});

export type BoardCanvasPoint = Readonly<{ x: number; y: number }>;
export type BoardCanvasRect = BoardCanvasPoint & Readonly<{ width: number; height: number }>;
export type BoardCanvasDirection = 'up' | 'down' | 'left' | 'right';

function snapValue(value: number): number {
    const step = BOARD_CANVAS_METRICS.gridStepPx;
    return Math.round(value / step) * step;
}

function clampToCanvas(point: BoardCanvasPoint): BoardCanvasPoint {
    return { x: Math.max(0, Math.round(point.x)), y: Math.max(0, Math.round(point.y)) };
}

/**
 * Snapping on: the nearest grid point. Off: exactly where it was released, unless ⇧ was held for this
 * drop (`snapOnce`). Overlapping releases settle to the nearest free rectangle with the Canvas gutter.
 * Never off the canvas; the moving member does not obstruct itself.
 */
export function resolveBoardCardDrop(input: Readonly<{
    origin: BoardCanvasPoint;
    translation: BoardCanvasPoint;
    snap: boolean;
    snapOnce?: boolean;
    footprint?: BoardCanvasFootprint;
    occupied?: readonly (BoardCanvasFootprint & BoardCanvasPoint)[];
}>): BoardCanvasPoint {
    const x = input.origin.x + input.translation.x;
    const y = input.origin.y + input.translation.y;
    const snapping = input.snap || input.snapOnce === true;
    const point = clampToCanvas(snapping ? { x: snapValue(x), y: snapValue(y) } : { x, y });
    const member = input.footprint;
    if (!member) return point;
    const { cardWidthPx, gapPx, gridStepPx: step } = BOARD_CANVAS_METRICS;
    type DropObstacle = Readonly<{
        index: number;
        x: number;
        y: number;
        rightEdge: number;
        bottomEdge: number;
        topCandidate: number;
        bottomCandidate: number;
    }>;
    const obstacles: DropObstacle[] = [];
    for (const other of input.occupied ?? []) {
        if (other.key === member.key) continue;
        const bottomEdge = other.y + other.height + gapPx;
        const top = other.y - member.height - gapPx;
        obstacles.push({
            index: obstacles.length,
            x: other.x,
            y: other.y,
            rightEdge: other.x + other.width + gapPx,
            bottomEdge,
            topCandidate: snapping ? Math.floor(top / step) * step : Math.floor(top),
            bottomCandidate: snapping ? ceilToBoardCanvasGrid(bottomEdge) : Math.ceil(bottomEdge),
        });
    }
    const pointRight = point.x + member.width + gapPx;
    const pointBottom = point.y + member.height + gapPx;
    if (!obstacles.some(other => point.x < other.rightEdge && other.x < pointRight
        && point.y < other.bottomEdge && other.y < pointBottom)) return point;
    // Bucket obstacles by x-stride so each candidate x inspects only horizontally overlapping
    // obstacles. Pre-sorting by y / bottomEdge turns each candidate x's vertical search from
    // O(H^2) (all global y-edges x all xOverlaps) into two O(k) linear sweeps away from point.y.
    const bucketSize = cardWidthPx + gapPx;
    const xBucketsByY = new Map<number, DropObstacle[]>();
    const xBucketsByBottomDesc = new Map<number, DropObstacle[]>();
    const xs = new Set([point.x, 0]);
    for (const other of obstacles) {
        const left = other.x - member.width - gapPx;
        xs.add(Math.max(0, snapping ? Math.floor(left / step) * step : Math.floor(left)));
        xs.add(snapping ? ceilToBoardCanvasGrid(other.rightEdge) : Math.ceil(other.rightEdge));
        const firstBucket = Math.floor(other.x / bucketSize);
        const lastBucket = Math.floor(Math.max(other.x, other.rightEdge - 1) / bucketSize);
        for (let b = firstBucket; b <= lastBucket; b += 1) {
            let byY = xBucketsByY.get(b);
            if (!byY) {
                byY = [];
                xBucketsByY.set(b, byY);
            }
            byY.push(other);
        }
    }
    for (const [b, list] of xBucketsByY) {
        list.sort((a, c) => a.y - c.y);
        const byBottom = list.slice().sort((a, c) => c.bottomEdge - a.bottomEdge);
        xBucketsByBottomDesc.set(b, byBottom);
    }
    const sortedXs = [...xs].sort((a, b) => Math.abs(a - point.x) - Math.abs(b - point.x));
    const seenEpoch = new Uint32Array(obstacles.length);
    let epoch = 0;
    let best = point, distance = Infinity;
    const memberSpanY = member.height + gapPx;
    const sweepDownFromSortedList = (list: readonly DropObstacle[] | undefined, x: number, memberRight: number, maxYDown: number): number => {
        let yDown = point.y;
        if (!list) return yDown;
        for (let i = 0; i < list.length; i += 1) {
            const other = list[i]!;
            if (other.y >= yDown + memberSpanY) break;
            if (other.bottomEdge > yDown && x < other.rightEdge && other.x < memberRight) {
                yDown = other.bottomCandidate;
                if (yDown >= maxYDown) break;
            }
        }
        return yDown;
    };
    const sweepUpFromSortedList = (list: readonly DropObstacle[] | undefined, x: number, memberRight: number, minYUp: number): number => {
        let yUp = point.y;
        if (!list) return yUp;
        for (let i = 0; i < list.length; i += 1) {
            const other = list[i]!;
            if (other.bottomEdge <= yUp) break;
            if (other.y < yUp + memberSpanY && x < other.rightEdge && other.x < memberRight) {
                yUp = other.topCandidate;
                if (yUp < minYUp) break;
            }
        }
        return yUp;
    };
    const sweepDownTwoLists = (
        a: readonly DropObstacle[] | undefined,
        b: readonly DropObstacle[] | undefined,
        x: number,
        memberRight: number,
        maxYDown: number,
    ): number => {
        if (!a) return sweepDownFromSortedList(b, x, memberRight, maxYDown);
        if (!b) return sweepDownFromSortedList(a, x, memberRight, maxYDown);
        let yDown = point.y;
        let ia = 0, ib = 0;
        const na = a.length, nb = b.length;
        while (ia < na || ib < nb) {
            const other = ib >= nb || (ia < na && a[ia]!.y <= b[ib]!.y) ? a[ia++]! : b[ib++]!;
            if (other.y >= yDown + memberSpanY) break;
            if (other.bottomEdge > yDown && x < other.rightEdge && other.x < memberRight) {
                yDown = other.bottomCandidate;
                if (yDown >= maxYDown) break;
            }
        }
        return yDown;
    };
    const sweepUpTwoLists = (
        a: readonly DropObstacle[] | undefined,
        b: readonly DropObstacle[] | undefined,
        x: number,
        memberRight: number,
        minYUp: number,
    ): number => {
        if (!a) return sweepUpFromSortedList(b, x, memberRight, minYUp);
        if (!b) return sweepUpFromSortedList(a, x, memberRight, minYUp);
        let yUp = point.y;
        let ia = 0, ib = 0;
        const na = a.length, nb = b.length;
        while (ia < na || ib < nb) {
            const other = ib >= nb || (ia < na && a[ia]!.bottomEdge >= b[ib]!.bottomEdge) ? a[ia++]! : b[ib++]!;
            if (other.bottomEdge <= yUp) break;
            if (other.y < yUp + memberSpanY && x < other.rightEdge && other.x < memberRight) {
                yUp = other.topCandidate;
                if (yUp < minYUp) break;
            }
        }
        return yUp;
    };
    for (const x of sortedXs) {
        const dx2 = (x - point.x) ** 2;
        if (dx2 >= distance) break;
        const memberRight = x + member.width + gapPx;
        const firstBucket = Math.floor(x / bucketSize);
        const lastBucket = Math.floor(Math.max(x, memberRight - 1) / bucketSize);
        const bucketSpan = lastBucket - firstBucket;
        const maxDy = Math.sqrt(distance - dx2);
        const maxYDown = point.y + maxDy;

        let yDown: number;
        let multiOverlaps: DropObstacle[] | null = null;
        if (bucketSpan === 0) {
            yDown = sweepDownFromSortedList(xBucketsByY.get(firstBucket), x, memberRight, maxYDown);
        } else if (bucketSpan === 1) {
            yDown = sweepDownTwoLists(xBucketsByY.get(firstBucket), xBucketsByY.get(lastBucket), x, memberRight, maxYDown);
        } else {
            epoch += 1;
            multiOverlaps = [];
            for (let b = firstBucket; b <= lastBucket; b += 1) {
                const list = xBucketsByY.get(b);
                if (!list) continue;
                for (let i = 0; i < list.length; i += 1) {
                    const other = list[i]!;
                    if (seenEpoch[other.index] === epoch) continue;
                    seenEpoch[other.index] = epoch;
                    if (x < other.rightEdge && other.x < memberRight) multiOverlaps.push(other);
                }
            }
            multiOverlaps.sort((a, c) => a.y - c.y);
            yDown = sweepDownFromSortedList(multiOverlaps, x, memberRight, maxYDown);
        }
        if (yDown === point.y) {
            // point.y itself is unobstructed at this x — strictly optimal for this x.
            best = { x, y: point.y };
            distance = dx2;
            continue;
        }
        const minYUp = Math.max(0, point.y - maxDy);
        let yUp: number;
        if (bucketSpan === 0) {
            yUp = sweepUpFromSortedList(xBucketsByBottomDesc.get(firstBucket), x, memberRight, minYUp);
        } else if (bucketSpan === 1) {
            yUp = sweepUpTwoLists(xBucketsByBottomDesc.get(firstBucket), xBucketsByBottomDesc.get(lastBucket), x, memberRight, minYUp);
        } else {
            multiOverlaps!.sort((a, c) => c.bottomEdge - a.bottomEdge);
            yUp = sweepUpFromSortedList(multiOverlaps!, x, memberRight, minYUp);
        }
        const downDist = dx2 + (yDown - point.y) ** 2;
        const upValid = yUp >= 0;
        const upDist = upValid ? dx2 + (yUp - point.y) ** 2 : Infinity;
        if (upDist <= downDist && upDist < distance) {
            best = { x, y: yUp };
            distance = upDist;
        } else if (downDist < distance) {
            best = { x, y: yDown };
            distance = downDist;
        }
    }
    return best;
}

/** An arrow key moves a focused card one grid step, first settling a free position onto the grid. */
export function moveBoardCardByKeyboard(position: BoardCanvasPoint, direction: BoardCanvasDirection): BoardCanvasPoint {
    const step = BOARD_CANVAS_METRICS.gridStepPx;
    const x = snapValue(position.x);
    const y = snapValue(position.y);
    switch (direction) {
        case 'up': return clampToCanvas({ x, y: y - step });
        case 'down': return clampToCanvas({ x, y: y + step });
        case 'left': return clampToCanvas({ x: x - step, y });
        case 'right': return clampToCanvas({ x: x + step, y });
    }
}

/** How many card columns fit in the canvas width; unplaced cards flow into them. */
export function resolveBoardCanvasColumnCount(widthPx: number): number {
    const { cardWidthPx, gapPx } = BOARD_CANVAS_METRICS;
    const stride = cardWidthPx + gapPx;
    return Math.max(1, Math.floor((widthPx - cardWidthPx) / stride) + 1);
}

export function ceilToBoardCanvasGrid(value: number): number {
    return Math.ceil(value / BOARD_CANVAS_METRICS.gridStepPx) * BOARD_CANVAS_METRICS.gridStepPx;
}

export type BoardCanvasFootprint = Readonly<{ key: string; width: number; height: number }>;

function intersects(member: BoardCanvasFootprint, point: BoardCanvasPoint, other: BoardCanvasFootprint & BoardCanvasPoint): boolean {
    const { gapPx } = BOARD_CANVAS_METRICS;
    return point.x < other.x + other.width + gapPx && other.x < point.x + member.width + gapPx
        && point.y < other.y + other.height + gapPx && other.y < point.y + member.height + gapPx;
}

/** Whether two rectangles actually share area: a hand-placed card closer than the gutter is the user's choice, not a collision. */
function overlaps(member: BoardCanvasFootprint, point: BoardCanvasPoint, other: BoardCanvasFootprint & BoardCanvasPoint): boolean {
    return point.x < other.x + other.width && other.x < point.x + member.width
        && point.y < other.y + other.height && other.y < point.y + member.height;
}

/** One placement owner for saved XY and measured auto cards. Auto positions are visit-local only. */
export function resolveBoardCanvasPositions(input: Readonly<{
    members: readonly BoardCanvasFootprint[];
    positionsByItemRef: Readonly<Record<string, BoardCanvasPoint>>;
    columnCount: number;
    snap: boolean;
    previous: ReadonlyMap<string, BoardCanvasPoint>;
}>): ReadonlyMap<string, BoardCanvasPoint> {
    const { cardWidthPx, gapPx } = BOARD_CANVAS_METRICS;
    const stride = cardWidthPx + gapPx;
    const right = (input.columnCount - 1) * stride + cardWidthPx;
    type PlacedRect = Readonly<{ key: string; x: number; y: number; width: number; height: number; rightEdge: number; bottomEdge: number }>;
    const occupied: (BoardCanvasFootprint & BoardCanvasPoint)[] = [];
    // Per-column y-sorted obstacle buckets + dense-prefix skyline eliminate O(N^3) auto-flow scans.
    const columnObstacles: PlacedRect[][] = Array.from({ length: input.columnCount }, () => []);
    const columnDenseIdx = new Array<number>(input.columnCount).fill(0);
    const columnDenseY = new Array<number>(input.columnCount).fill(0);
    const next = new Map<string, BoardCanvasPoint>();

    const advanceColumnDense = (col: number) => {
        const list = columnObstacles[col]!;
        const colX = col * stride;
        let denseY = columnDenseY[col]!;
        let idx = columnDenseIdx[col]!;
        for (let i = idx; i < list.length; i += 1) {
            const obs = list[i]!;
            if (obs.y > denseY) break;
            if (obs.x <= colX && obs.rightEdge > colX && obs.bottomEdge > denseY) {
                denseY = ceilToBoardCanvasGrid(obs.bottomEdge);
            }
        }
        while (idx < list.length && list[idx]!.bottomEdge <= denseY) idx += 1;
        columnDenseY[col] = denseY;
        columnDenseIdx[col] = idx;
    };

    const insertIntoColumn = (col: number, rect: PlacedRect) => {
        const list = columnObstacles[col]!;
        let pos = list.length;
        while (pos > 0 && list[pos - 1]!.y > rect.y) pos -= 1;
        list.splice(pos, 0, rect);
        if (pos < columnDenseIdx[col]!) columnDenseIdx[col] = pos;
        advanceColumnDense(col);
    };

    const place = (member: BoardCanvasFootprint, point: BoardCanvasPoint) => {
        const width = member.width;
        const height = member.height;
        const previous = input.previous.get(member.key);
        next.set(member.key, previous?.x === point.x && previous.y === point.y ? previous : point);
        const placed = { key: member.key, width, height, x: point.x, y: point.y };
        occupied.push(placed);
        const rect: PlacedRect = {
            key: member.key,
            x: point.x,
            y: point.y,
            width,
            height,
            rightEdge: point.x + width + gapPx,
            bottomEdge: point.y + height + gapPx,
        };
        const firstCol = Math.max(0, Math.floor((rect.x - cardWidthPx - gapPx) / stride));
        const lastCol = Math.min(input.columnCount - 1, Math.floor(rect.rightEdge / stride));
        for (let col = firstCol; col <= lastCol; col += 1) {
            const colX = col * stride;
            if (colX < rect.rightEdge && rect.x < colX + cardWidthPx + gapPx) {
                insertIntoColumn(col, rect);
            }
        }
    };
    // Reserve every hand-placed rectangle before considering any auto card, regardless of Board order.
    // Stored positions can collide (a card that was not visible when its neighbour was set down); the
    // first in Board order keeps its place and the others settle at the nearest free slot, for display
    // only: the stored position is the user's data and is not rewritten here.
    // Spatial x-buckets eliminate O(H^2) pairwise overlap scans across hand-placed cards.
    const handBuckets = new Map<number, (BoardCanvasFootprint & BoardCanvasPoint)[]>();
    const hasHandOverlap = (member: BoardCanvasFootprint, point: BoardCanvasPoint): boolean => {
        const firstBucket = Math.floor(point.x / stride);
        const lastBucket = Math.floor(Math.max(point.x, point.x + member.width - 1) / stride);
        for (let b = firstBucket; b <= lastBucket; b += 1) {
            const bucket = handBuckets.get(b);
            if (!bucket) continue;
            for (let i = 0; i < bucket.length; i += 1) {
                if (overlaps(member, point, bucket[i]!)) return true;
            }
        }
        return false;
    };
    const indexHandPlaced = (placed: BoardCanvasFootprint & BoardCanvasPoint): void => {
        const firstBucket = Math.floor(placed.x / stride);
        const lastBucket = Math.floor(Math.max(placed.x, placed.x + placed.width - 1) / stride);
        for (let b = firstBucket; b <= lastBucket; b += 1) {
            let bucket = handBuckets.get(b);
            if (!bucket) {
                bucket = [];
                handBuckets.set(b, bucket);
            }
            bucket.push(placed);
        }
    };
    const displaced: BoardCanvasFootprint[] = [];
    for (const member of input.members) {
        const saved = input.positionsByItemRef[member.key];
        if (!saved) continue;
        if (hasHandOverlap(member, saved)) displaced.push(member);
        else {
            place(member, saved);
            indexHandPlaced(occupied[occupied.length - 1]!);
        }
    }
    for (const member of displaced) {
        place(member, resolveBoardCardDrop({ origin: input.positionsByItemRef[member.key]!, translation: { x: 0, y: 0 },
            snap: input.snap, footprint: member, occupied }));
    }
    const resolveColumnFreeY = (col: number, x: number, width: number, height: number): number => {
        const memberRight = x + width + gapPx;
        if (width <= cardWidthPx) {
            let y = columnDenseY[col]!;
            const list = columnObstacles[col]!;
            for (let i = columnDenseIdx[col]!; i < list.length; i += 1) {
                const other = list[i]!;
                if (other.y >= y + height + gapPx) break;
                if (x < other.rightEdge && other.x < memberRight && other.bottomEdge > y) {
                    y = ceilToBoardCanvasGrid(other.bottomEdge);
                }
            }
            return y;
        }
        // Multi-column span (e.g. 2-column widget): scan every covered column's y-sorted bucket.
        const endCol = Math.min(input.columnCount - 1, Math.ceil((x + width + gapPx) / stride) - 1);
        let y = 0;
        for (let c = col; c <= endCol; c += 1) {
            if (columnDenseY[c]! > y) y = columnDenseY[c]!;
        }
        const cursors = new Array<number>(endCol - col + 1);
        for (let c = col; c <= endCol; c += 1) cursors[c - col] = columnDenseIdx[c]!;
        for (;;) {
            let bestY = Infinity;
            let bestIdx = -1;
            for (let offset = 0; offset < cursors.length; offset += 1) {
                const list = columnObstacles[col + offset]!;
                const cur = cursors[offset]!;
                if (cur < list.length && list[cur]!.y < bestY) {
                    bestY = list[cur]!.y;
                    bestIdx = offset;
                }
            }
            if (bestIdx === -1 || bestY >= y + height + gapPx) break;
            const other = columnObstacles[col + bestIdx]![cursors[bestIdx]!]!;
            cursors[bestIdx]! += 1;
            if (x < other.rightEdge && other.x < memberRight && other.bottomEdge > y) {
                y = ceilToBoardCanvasGrid(other.bottomEdge);
            }
        }
        return y;
    };
    // Auto flow is a projection of the current members, not saved layout. Recompute in Board
    // order so filtering closes vacated slots; identical inputs still reuse each point and map.
    for (const member of input.members) {
        if (input.positionsByItemRef[member.key]) continue;
        const width = member.width;
        const height = member.height;
        let best: BoardCanvasPoint | null = null;
        for (let column = 0; column < input.columnCount; column += 1) {
            const x = column * stride;
            if (column > 0 && x + width > right) break;
            const y = resolveColumnFreeY(column, x, width, height);
            if (!best || y < best.y) best = { x, y };
        }
        place(member, best!);
    }
    return next.size === input.previous.size && [...next].every(([key, point]) => input.previous.get(key) === point)
        ? input.previous : next;
}
