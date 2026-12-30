import type { Message } from "./messageTypes.js";

export type TranscriptOrderFields = {
    id: string;
    seq?: number | null;
    createdAt: number;
    transcriptBlockIndex?: number | null;
};

export type IncomingTranscriptRowOrderFields = {
    id: string;
    seq?: number | null;
    createdAt?: number | null;
    inputIndex: number;
};

export function normalizeTranscriptSeq(seq: unknown): number | null {
    if (typeof seq !== 'number' || !Number.isFinite(seq)) return null;
    return Math.trunc(seq);
}

export function normalizeTranscriptBlockIndex(index: unknown): number | null {
    if (typeof index !== 'number' || !Number.isFinite(index)) return null;
    const normalized = Math.trunc(index);
    return normalized >= 0 ? normalized : null;
}

export function transcriptBlockIndexFromContentIndex(contentIndex: number): number {
    return normalizeTranscriptBlockIndex(contentIndex) ?? 0;
}

/**
 * Chronology-only ordering test for placing a row inside an already-materialized list.
 *
 * Returns true only when `candidate` is unambiguously older than `existing`. A stored row is older
 * than a live one, as in the comparison below: their times come from different clocks. Rows the
 * transcript cannot distinguish — same `seq`, or same `createdAt` when neither has one —
 * return false so callers keep arrival order instead of reshuffling a single row's blocks.
 * Unlike `compareTranscriptMessagesOldestFirst` there is no id tie-break: allocated ids are
 * not chronological, so using them to place a row would invent an ordering.
 */
export function isTranscriptRowStrictlyOlder(
    candidate: Readonly<{ seq?: number | null; createdAt: number }>,
    existing: Readonly<{ seq?: number | null; createdAt: number }>,
): boolean {
    const candidateSeq = normalizeTranscriptSeq(candidate.seq);
    const existingSeq = normalizeTranscriptSeq(existing.seq);
    if (candidateSeq !== null && existingSeq !== null) {
        return candidateSeq < existingSeq;
    }
    if (candidateSeq !== null || existingSeq !== null) return candidateSeq !== null;
    return candidate.createdAt < existing.createdAt;
}

export function compareTranscriptMessagesOldestFirst(
    a: TranscriptOrderFields | Message,
    b: TranscriptOrderFields | Message,
): number {
    const aSeq = normalizeTranscriptSeq(a.seq);
    const bSeq = normalizeTranscriptSeq(b.seq);
    // Comparing mixed sequenced/unsequenced pairs by time makes the comparator
    // non-transitive, which can leave incremental transcript merges out of order.
    if (aSeq !== null && bSeq !== null) {
        if (aSeq !== bSeq) return aSeq - bSeq;

        const aBlock = normalizeTranscriptBlockIndex(a.transcriptBlockIndex);
        const bBlock = normalizeTranscriptBlockIndex(b.transcriptBlockIndex);
        if (aBlock !== null && bBlock !== null && aBlock !== bBlock) {
            return aBlock - bBlock;
        }
    } else if (aSeq !== null) {
        return -1;
    } else if (bSeq !== null) {
        return 1;
    }

    if (a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
    }

    const aBlock = normalizeTranscriptBlockIndex(a.transcriptBlockIndex);
    const bBlock = normalizeTranscriptBlockIndex(b.transcriptBlockIndex);
    if (aBlock !== null && bBlock !== null && aBlock !== bBlock) {
        return aBlock - bBlock;
    }

    return String(a.id).localeCompare(String(b.id));
}


/** A request without a tool call is a projection even when its annotation is stored. */
export function isTranscriptPermissionProjection(message: (TranscriptOrderFields & {
    kind?: Message['kind'];
    realID?: string | null;
    tool?: { permission?: unknown };
}) | undefined): boolean {
    return message?.kind === 'tool-call'
        && (message.realID === null || normalizeTranscriptSeq(message.seq) === null)
        && Boolean(message.tool?.permission);
}

/**
 * Keep the committed sequence backbone intact and place request projections by
 * their original time. Mixing those two rules in a pairwise comparator creates
 * cycles when clocks disagree; placement therefore needs the materialized list.
 */
type PermissionPlacementFields = Readonly<{ seq?: number | null; createdAt?: number | null }>;

/** Overlay permission rows on the committed sequence backbone of a transcript or projection. */
export function placeTranscriptPermissionProjections<T>(
    ordinary: readonly T[],
    projections: readonly T[],
    read: (row: T) => PermissionPlacementFields | undefined,
    compareScope?: (projection: T, row: T) => number,
): T[] {
    // The sort puts stored annotations first. Place them by sequence against
    // stored rows before overlaying the remaining AgentState requests by time.
    const firstUnsequenced = projections.findIndex(row => normalizeTranscriptSeq(read(row)?.seq) === null);
    if (firstUnsequenced <= 0) return insertPermissionProjections(ordinary, projections, read, compareScope);
    const withStored = insertPermissionProjections(ordinary, projections.slice(0, firstUnsequenced), read, compareScope);
    return insertPermissionProjections(withStored, projections.slice(firstUnsequenced), read, compareScope);
}

function insertPermissionProjections<T>(
    ordinary: readonly T[],
    projections: readonly T[],
    read: (row: T) => PermissionPlacementFields | undefined,
    compareScope: ((projection: T, row: T) => number) | undefined,
): T[] {
    if (projections.length === 0) return ordinary.slice();
    const result: T[] = [];
    let next = 0;
    for (const row of ordinary) {
        const message = read(row);
        const seq = normalizeTranscriptSeq(message?.seq);
        while (next < projections.length) {
            const candidate = projections[next]!;
            const scopeOrder = compareScope?.(candidate, row) ?? 0;
            if (scopeOrder > 0) break;
            if (scopeOrder === 0) {
                const projection = read(candidate);
                const projectionSeq = normalizeTranscriptSeq(projection?.seq);
                if (seq !== null && projectionSeq !== null
                    ? projectionSeq >= seq
                    : message?.createdAt != null && projection?.createdAt != null && projection.createdAt >= message.createdAt) break;
            }
            result.push(projections[next++]!);
        }
        result.push(row);
    }
    while (next < projections.length) result.push(projections[next++]!);
    return result;
}

export function sortTranscriptMessagesOldestFirst<T extends Message>(messages: readonly T[]): T[] {
    const sorted = [...messages].sort(compareTranscriptMessagesOldestFirst);
    const ordinary: T[] = [];
    const projections: T[] = [];
    for (const message of sorted) {
        (isTranscriptPermissionProjection(message) ? projections : ordinary).push(message);
    }
    return placeTranscriptPermissionProjections(ordinary, projections, message => message);
}

/** Incremental counterpart of the same list-level ordering; text edits never call it. */
export function mergeTranscriptMessageIdsOldestFirst(
    existingSortedIds: readonly string[],
    insertSortedIds: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
): { messageIdsOldestFirst: string[]; appendOnly: boolean } {
    const read = (id: string) => messagesById[id];
    const compare = (a: string, b: string) => {
        if (a === b) return 0;
        const left = read(a);
        const right = read(b);
        if (!left && !right) return a.localeCompare(b);
        if (!left) return -1;
        if (!right) return 1;
        return compareTranscriptMessagesOldestFirst(left, right);
    };
    const last = existingSortedIds[existingSortedIds.length - 1];
    const first = insertSortedIds[0];
    const lastMessage = last === undefined ? undefined : read(last);
    if (!insertSortedIds.some(id => isTranscriptPermissionProjection(read(id)))
        && (existingSortedIds.length === 0 || insertSortedIds.length === 0
            || (last !== undefined && first !== undefined && compare(last, first) <= 0
                && !(normalizeTranscriptSeq(lastMessage?.seq) !== null && isTranscriptPermissionProjection(lastMessage))))) {
        return { messageIdsOldestFirst: [...existingSortedIds, ...insertSortedIds], appendOnly: true };
    }

    const existing: string[] = [];
    const existingStoredProjections: string[] = [];
    const existingLiveProjections: string[] = [];
    const incoming: string[] = [];
    const incomingProjections: string[] = [];
    for (const id of existingSortedIds) {
        const message = read(id);
        if (!isTranscriptPermissionProjection(message)) {
            existing.push(id);
        } else if (normalizeTranscriptSeq(message?.seq) !== null) {
            existingStoredProjections.push(id);
        } else {
            existingLiveProjections.push(id);
        }
    }
    for (const id of insertSortedIds) {
        (isTranscriptPermissionProjection(read(id)) ? incomingProjections : incoming).push(id);
    }
    const merge = (left: readonly string[], right: readonly string[]) => {
        const result: string[] = [];
        const seen = new Set<string>();
        let i = 0;
        let j = 0;
        while (i < left.length || j < right.length) {
            const a = left[i];
            const b = right[j];
            const id = a === undefined ? b! : b === undefined ? a : compare(a, b) <= 0 ? a : b;
            if (!seen.has(id)) {
                result.push(id);
                seen.add(id);
            }
            if (id === a) i++;
            if (id === b) j++;
        }
        return result;
    };
    return { messageIdsOldestFirst: placeTranscriptPermissionProjections(
        merge(existing, incoming),
        merge([...existingStoredProjections, ...existingLiveProjections], incomingProjections),
        read,
    ), appendOnly: false };
}

function normalizeTranscriptCreatedAt(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function compareIncomingTranscriptRowsOldestFirst(
    a: IncomingTranscriptRowOrderFields,
    b: IncomingTranscriptRowOrderFields,
): number {
    const aSeq = normalizeTranscriptSeq(a.seq);
    const bSeq = normalizeTranscriptSeq(b.seq);
    if (aSeq !== null && bSeq !== null) {
        if (aSeq !== bSeq) return aSeq - bSeq;
    } else if (aSeq !== null && bSeq === null) {
        return -1;
    } else if (aSeq === null && bSeq !== null) {
        return 1;
    }

    const aCreatedAt = normalizeTranscriptCreatedAt(a.createdAt);
    const bCreatedAt = normalizeTranscriptCreatedAt(b.createdAt);
    if (aCreatedAt !== null && bCreatedAt !== null) {
        if (aCreatedAt !== bCreatedAt) return aCreatedAt - bCreatedAt;
    } else if (aCreatedAt !== null && bCreatedAt === null) {
        return -1;
    } else if (aCreatedAt === null && bCreatedAt !== null) {
        return 1;
    }

    return a.inputIndex - b.inputIndex;
}

export function hasTranscriptMessageOrderChanged(
    prev: TranscriptOrderFields,
    next: TranscriptOrderFields,
): boolean {
    const prevBlockIndex = normalizeTranscriptBlockIndex(prev.transcriptBlockIndex);
    const nextBlockIndex = normalizeTranscriptBlockIndex(next.transcriptBlockIndex);

    return prev.createdAt !== next.createdAt
        || normalizeTranscriptSeq(prev.seq) !== normalizeTranscriptSeq(next.seq)
        || prevBlockIndex !== nextBlockIndex
        || isTranscriptPermissionProjection(prev) !== isTranscriptPermissionProjection(next);
}
