/** @moduleRealm daemon */

/**
 * A row's place in Browse's newest-activity-first order: its cheap activity
 * fact (a file mtime or the provider's own recency column) and its remote
 * session id as the code-unit tie-break. A continuation names the last row a
 * page consumed by these values, so a later page resumes strictly after it
 * however the rows above it moved in the meantime.
 */
export type ExternalSessionActivityPosition = Readonly<{
    updatedAtMs: number;
    remoteSessionId: string;
}>;

function compareCodeUnits(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

/** Newest activity first, then remote session id by UTF-16 code unit. */
export function compareExternalSessionActivityPositions(
    left: ExternalSessionActivityPosition,
    right: ExternalSessionActivityPosition,
): number {
    return right.updatedAtMs - left.updatedAtMs
        || compareCodeUnits(left.remoteSessionId, right.remoteSessionId);
}

export function parseExternalSessionActivityPosition(value: unknown): ExternalSessionActivityPosition | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const updatedAtMs = Reflect.get(value, 'updatedAtMs');
    const remoteSessionId = Reflect.get(value, 'remoteSessionId');
    if (!Number.isSafeInteger(updatedAtMs) || typeof remoteSessionId !== 'string' || remoteSessionId.length === 0) {
        return null;
    }
    return Object.freeze({ updatedAtMs: updatedAtMs as number, remoteSessionId });
}

export class ExternalSessionActivityPageBudgetError extends Error {
    readonly name = 'ExternalSessionActivityPageBudgetError';
}

/**
 * UTF-8 bytes inside a candidate array (including separators, excluding brackets).
 * Create one counter per invocation; each page must grow by appending accepted rows.
 */
export function createExternalSessionCandidateArrayByteCounter<TCandidate>(
    measureCandidate: (candidate: TCandidate) => number,
): (candidates: readonly TCandidate[], proposedCandidate?: TCandidate) => number {
    let measuredPage: readonly TCandidate[] | undefined;
    let measuredCount = 0;
    let candidateBytes = 0;
    return (candidates, proposedCandidate) => {
        if (measuredPage !== candidates) {
            measuredPage = candidates;
            measuredCount = 0;
            candidateBytes = 0;
        }
        while (measuredCount < candidates.length) {
            candidateBytes += measureCandidate(candidates[measuredCount]!);
            measuredCount += 1;
        }
        const proposedBytes = proposedCandidate === undefined ? 0 : measureCandidate(proposedCandidate);
        const itemCount = measuredCount + (proposedCandidate === undefined ? 0 : 1);
        return candidateBytes + proposedBytes + Math.max(0, itemCount - 1);
    };
}

/**
 * One Browse page in activity order from a source's cheap per-row facts.
 *
 * The caller lists every row's activity position (one stat pass, or the
 * provider's own ordering column) and supplies `readRows` for the expensive
 * part — titles, cwd, top-level/thread classification. Rows are read only
 * from the continuation onward and only as many as the page still needs, so
 * page 1 of a 50k-session corpus reads about one page of heads. `readRows`
 * returns `null` for a row this listing excludes (an internal thread in a
 * top-level listing); the page then reads just enough further rows to fill.
 *
 * `fits` is the caller's real serialized-result predicate. A row that does not
 * fit ends the page before it, and the continuation resumes at that row.
 */
function compareIndexedEntries<TEntry extends ExternalSessionActivityPosition>(
    entries: readonly TEntry[],
    leftIndex: number,
    rightIndex: number,
): number {
    return compareExternalSessionActivityPositions(entries[leftIndex]!, entries[rightIndex]!)
        || (leftIndex - rightIndex);
}

/** Max-heap ordered so the WORST (latest in traversal order) of the top-K sits at index 0. */
function maxHeapPush<TEntry extends ExternalSessionActivityPosition>(
    heap: number[],
    entries: readonly TEntry[],
    entryIndex: number,
): void {
    heap.push(entryIndex);
    let pos = heap.length - 1;
    while (pos > 0) {
        const parent = (pos - 1) >>> 1;
        if (compareIndexedEntries(entries, heap[pos]!, heap[parent]!) <= 0) break;
        const tmp = heap[parent]!;
        heap[parent] = heap[pos]!;
        heap[pos] = tmp;
        pos = parent;
    }
}

function maxHeapSiftDown<TEntry extends ExternalSessionActivityPosition>(
    heap: number[],
    entries: readonly TEntry[],
    start: number,
): void {
    const length = heap.length;
    let pos = start;
    while (true) {
        const left = (pos << 1) + 1;
        if (left >= length) break;
        const right = left + 1;
        let worst = left;
        if (right < length && compareIndexedEntries(entries, heap[right]!, heap[left]!) > 0) {
            worst = right;
        }
        if (compareIndexedEntries(entries, heap[pos]!, heap[worst]!) >= 0) break;
        const tmp = heap[pos]!;
        heap[pos] = heap[worst]!;
        heap[worst] = tmp;
        pos = worst;
    }
}

/** Min-heap ordered so the BEST (earliest in traversal order) sits at index 0. */
function minHeapSiftDown<TEntry extends ExternalSessionActivityPosition>(
    heap: number[],
    entries: readonly TEntry[],
    start: number,
): void {
    const length = heap.length;
    let pos = start;
    while (true) {
        const left = (pos << 1) + 1;
        if (left >= length) break;
        const right = left + 1;
        let best = left;
        if (right < length && compareIndexedEntries(entries, heap[right]!, heap[left]!) < 0) {
            best = right;
        }
        if (compareIndexedEntries(entries, heap[pos]!, heap[best]!) <= 0) break;
        const tmp = heap[pos]!;
        heap[pos] = heap[best]!;
        heap[best] = tmp;
        pos = best;
    }
}

function minHeapPop<TEntry extends ExternalSessionActivityPosition>(
    heap: number[],
    entries: readonly TEntry[],
): number {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
        heap[0] = last;
        minHeapSiftDown(heap, entries, 0);
    }
    return top;
}

export async function pageExternalSessionCandidatesByActivity<
    TEntry extends ExternalSessionActivityPosition,
    TCandidate,
>(params: Readonly<{
    entries: readonly TEntry[];
    after?: ExternalSessionActivityPosition | null;
    limit: number;
    readRows(entries: readonly TEntry[]): Promise<readonly (TCandidate | null)[]>;
    /**
     * `next` is the continuation the page would carry if it ended after the
     * last candidate (`null` when that row is the last one), so the caller can
     * measure its real cursor rather than a worst case.
     */
    fits?(candidates: readonly TCandidate[], next: ExternalSessionActivityPosition | null): boolean;
    /** Checks a proposed row against the existing append-only page. Takes precedence over fits. */
    fitsAppend?(candidates: readonly TCandidate[], proposed: TCandidate, next: ExternalSessionActivityPosition | null): boolean;
    signal?: AbortSignal;
    /** Ends the page after the batch that reaches it, so a search with few matches continues in the next request. */
    scanDeadlineAtMs?: number;
}>): Promise<Readonly<{
    candidates: TCandidate[];
    next: ExternalSessionActivityPosition | null;
    /** Rows handed to `readRows`, for callers and tests that count head reads. */
    rowsRead: number;
}>> {
    const limit = Math.max(1, Math.trunc(params.limit));
    const entries = params.entries;
    const after = params.after ?? null;
    if (entries.length === 0) {
        return { candidates: [], next: null, rowsRead: 0 };
    }

    const candidates: TCandidate[] = [];
    let consumed = 0;
    let rowsRead = 0;
    let stopped = false;
    let lastConsumed: TEntry | undefined;

    const processBatch = async (batch: readonly TEntry[], totalEligible: number): Promise<void> => {
        params.signal?.throwIfAborted();
        const rows = await params.readRows(batch);
        params.signal?.throwIfAborted();
        if (rows.length !== batch.length) {
            throw new Error('External-session activity page reader must return one result per row');
        }
        rowsRead += batch.length;
        for (let index = 0; index < rows.length; index += 1) {
            const row = rows[index]!;
            const rowEntry = batch[index]!;
            if (row !== null) {
                const nextIfLast = consumed + 1 < totalEligible
                    ? Object.freeze({ updatedAtMs: rowEntry.updatedAtMs, remoteSessionId: rowEntry.remoteSessionId })
                    : null;
                const fits = params.fitsAppend
                    ? params.fitsAppend(candidates, row, nextIfLast)
                    : params.fits?.([...candidates, row], nextIfLast);
                if (fits === false) {
                    if (candidates.length === 0) {
                        throw new ExternalSessionActivityPageBudgetError(
                            'External-session candidate result byte budget cannot fit one candidate.',
                        );
                    }
                    stopped = true;
                    break;
                }
                candidates.push(row);
            }
            lastConsumed = rowEntry;
            consumed += 1;
        }
        if (params.scanDeadlineAtMs !== undefined && Date.now() >= params.scanDeadlineAtMs) stopped = true;
    };

    // Bounded top-K selection avoids an O(N log N) full sort and full array copy when
    // reading a small page from a large unsorted corpus (e.g. limit=20 on 50k sessions).
    if (limit * 8 < entries.length) {
        const topK: number[] = [];
        let eligibleCount = 0;
        for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i]!;
            if (after !== null && compareExternalSessionActivityPositions(entry, after) <= 0) continue;
            eligibleCount += 1;
            if (topK.length < limit) {
                maxHeapPush(topK, entries, i);
            } else if (compareIndexedEntries(entries, i, topK[0]!) < 0) {
                topK[0] = i;
                maxHeapSiftDown(topK, entries, 0);
            }
        }
        if (eligibleCount === 0) {
            return { candidates: [], next: null, rowsRead: 0 };
        }
        topK.sort((a, b) => compareIndexedEntries(entries, a, b));
        await processBatch(topK.map((idx) => entries[idx]!), eligibleCount);

        if (!stopped && candidates.length < limit && consumed < eligibleCount) {
            // Some rows in the top-K batch were excluded by `readRows` (returned null).
            // Heapify only the remaining eligible entries in O(M) and pop exact batches.
            const consumedIndices = new Set<number>(topK);
            const remaining: number[] = [];
            for (let i = 0; i < entries.length; i += 1) {
                if (consumedIndices.has(i)) continue;
                if (after !== null && compareExternalSessionActivityPositions(entries[i]!, after) <= 0) continue;
                remaining.push(i);
            }
            for (let i = (remaining.length >>> 1) - 1; i >= 0; i -= 1) {
                minHeapSiftDown(remaining, entries, i);
            }
            while (!stopped && candidates.length < limit && remaining.length > 0) {
                const need = Math.min(limit - candidates.length, remaining.length);
                const batch: TEntry[] = [];
                for (let k = 0; k < need; k += 1) {
                    batch.push(entries[minHeapPop(remaining, entries)]!);
                }
                await processBatch(batch, eligibleCount);
            }
        }

        return {
            candidates,
            next: consumed < eligibleCount && lastConsumed
                ? Object.freeze({ updatedAtMs: lastConsumed.updatedAtMs, remoteSessionId: lastConsumed.remoteSessionId })
                : null,
            rowsRead,
        };
    }

    // Small corpus or large limit: filter by `after` first so already-paged rows are never sorted.
    const eligible = after !== null
        ? entries.filter((entry) => compareExternalSessionActivityPositions(entry, after) > 0)
        : [...entries];
    eligible.sort(compareExternalSessionActivityPositions);
    while (!stopped && candidates.length < limit && consumed < eligible.length) {
        const batch = eligible.slice(consumed, consumed + (limit - candidates.length));
        await processBatch(batch, eligible.length);
    }
    return {
        candidates,
        next: consumed < eligible.length && lastConsumed
            ? Object.freeze({ updatedAtMs: lastConsumed.updatedAtMs, remoteSessionId: lastConsumed.remoteSessionId })
            : null,
        rowsRead,
    };
}
