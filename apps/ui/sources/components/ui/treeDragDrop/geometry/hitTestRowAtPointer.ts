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
