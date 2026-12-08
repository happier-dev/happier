export type VirtualizedRowSegment<T> = Readonly<{
    items: readonly T[];
    first: boolean;
    last: boolean;
}>;

/**
 * Cuts a long sheet's rows into cheap data descriptors for `VirtualizedItemList`: each segment is one list row
 * drawn as an `ItemGroup virtualizedSegment`, which joins the segments into one continuous sheet, while the
 * canonical virtualized list decides which segments are mounted. Every row stays in the list; nothing folds.
 */
export function segmentVirtualizedRows<T>(
    rows: readonly T[],
    segmentSize: number,
): readonly VirtualizedRowSegment<T>[] {
    if (!Number.isInteger(segmentSize) || segmentSize <= 0) {
        throw new Error('Virtualized row segment size must be a positive integer');
    }
    const segments: VirtualizedRowSegment<T>[] = [];
    for (let offset = 0; offset < rows.length; offset += segmentSize) {
        segments.push({
            items: rows.slice(offset, offset + segmentSize),
            first: offset === 0,
            last: offset + segmentSize >= rows.length,
        });
    }
    return segments;
}
