/**
 * Coordinate-space-agnostic rectangle hit-testing for tree drag/drop.
 *
 * The same deepest-smallest-match logic is used for window-coordinate hit tests
 * (inside `resolveTreeInstruction`) and content-coordinate hit tests (inside the
 * live geometry registry `useTreeDropRegistry`). Both spaces use identical
 * `{x,y,width,height}` rectangles and `{x,y}` pointers, so these helpers are
 * generic over the rectangle/pointer shapes rather than tied to window space.
 */

type Rect = Readonly<{ x: number; y: number; width: number; height: number }>;
type Point = Readonly<{ x: number; y: number }>;
type BoundedRow = Readonly<{ id: string; depth: number; bounds: Rect }>;

type IndexedEntry = Readonly<{
    row: BoundedRow;
    x: number;
    right: number;
    y: number;
    bottom: number;
    area: number;
    originalIndex: number;
}>;

type YIntervalIndex = Readonly<{
    entries: readonly IndexedEntry[];
    prefixMaxBottom: Float64Array;
}>;

const MIN_INDEXED_ROWS = 16;
const rowIndexCache = new WeakMap<ReadonlyArray<BoundedRow>, YIntervalIndex>();

function getOrBuildRowIndex(rows: ReadonlyArray<BoundedRow>): YIntervalIndex {
    let cached = rowIndexCache.get(rows);
    if (cached) return cached;
    const entries: IndexedEntry[] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i]!;
        const bounds = row.bounds;
        entries[i] = {
            row,
            x: bounds.x,
            right: bounds.x + bounds.width,
            y: bounds.y,
            bottom: bounds.y + bounds.height,
            area: bounds.width * bounds.height,
            originalIndex: i,
        };
    }
    entries.sort((left, right) => left.y - right.y || left.originalIndex - right.originalIndex);
    const prefixMaxBottom = new Float64Array(entries.length);
    let maxBottom = -Infinity;
    for (let i = 0; i < entries.length; i++) {
        const bottom = entries[i]!.bottom;
        if (bottom > maxBottom) maxBottom = bottom;
        prefixMaxBottom[i] = maxBottom;
    }
    cached = { entries, prefixMaxBottom };
    rowIndexCache.set(rows, cached);
    return cached;
}

/**
 * True when `pointer` lies inside `bounds`. The bottom and right edges are
 * exclusive so a pointer exactly on the boundary between two stacked rows
 * resolves to the next row, not the previous one.
 */
export function containsPointer(bounds: Rect, pointer: Point): boolean {
    return pointer.x >= bounds.x
        && pointer.x < bounds.x + bounds.width
        && pointer.y >= bounds.y
        && pointer.y < bounds.y + bounds.height;
}

/**
 * Pick the row whose rectangle contains `pointer`, preferring the deepest row
 * and, among equal depths, the smallest area. This makes a nested folder row
 * win over the workspace row it sits inside.
 */
export function hitTestRowAtPointer<Row extends BoundedRow>(
    rows: ReadonlyArray<Row>,
    pointer: Point,
    deprioritizedRowId?: string,
): Row | null {
    if (rows.length >= MIN_INDEXED_ROWS && Object.isFrozen(rows)) {
        const { entries, prefixMaxBottom } = getOrBuildRowIndex(rows);
        // Binary search for the last entry with entry.y <= pointer.y.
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
        let best: Row | null = null;
        let bestDepth = -Infinity;
        let bestDeprioritized = 1;
        let bestArea = Infinity;
        let bestOriginalIndex = Infinity;
        for (let i = upper; i >= 0; i--) {
            if (prefixMaxBottom[i]! <= pointer.y) break;
            const entry = entries[i]!;
            if (pointer.y >= entry.bottom || pointer.x < entry.x || pointer.x >= entry.right) continue;
            const row = entry.row as Row;
            const depth = row.depth;
            const deprioritized = deprioritizedRowId ? (row.id === deprioritizedRowId ? 1 : 0) : 0;
            const area = entry.area;
            if (
                best === null
                || depth > bestDepth
                || (depth === bestDepth && (
                    deprioritized < bestDeprioritized
                    || (deprioritized === bestDeprioritized && (
                        area < bestArea
                        || (area === bestArea && entry.originalIndex < bestOriginalIndex)
                    ))
                ))
            ) {
                best = row;
                bestDepth = depth;
                bestDeprioritized = deprioritized;
                bestArea = area;
                bestOriginalIndex = entry.originalIndex;
            }
        }
        return best;
    }

    let best: Row | null = null;
    let bestDepth = -Infinity;
    let bestDeprioritized = 1;
    let bestArea = Infinity;
    for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        if (!containsPointer(row.bounds, pointer)) continue;
        const depth = row.depth;
        const deprioritized = deprioritizedRowId ? (row.id === deprioritizedRowId ? 1 : 0) : 0;
        const area = row.bounds.width * row.bounds.height;
        // A lifted source's retained slot must not mask a stationary sibling
        // that moved into it after layout. Keep ancestor/depth precedence.
        if (
            best === null
            || depth > bestDepth
            || (depth === bestDepth && (
                deprioritized < bestDeprioritized
                || (deprioritized === bestDeprioritized && area < bestArea)
            ))
        ) {
            best = row;
            bestDepth = depth;
            bestDeprioritized = deprioritized;
            bestArea = area;
        }
    }
    return best;
}
