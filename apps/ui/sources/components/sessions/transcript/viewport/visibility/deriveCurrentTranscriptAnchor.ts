import {
    EMPTY_TRANSCRIPT_NAVIGATION_VISIBILITY_SNAPSHOT,
    type NavigationVisibilitySnapshot,
} from './transcriptNavigationVisibilityStore';

export type TranscriptNavigationAnchorKind =
    | 'user-turn'
    | 'pinned-user'
    | 'pinned-assistant'
    | 'pinned-tool'
    | 'deep-link-target';

export type TranscriptNavigationAnchorCandidate = Readonly<{
    id: string;
    kind: TranscriptNavigationAnchorKind;
    sourceIndex: number;
}>;

export type TranscriptVisibleSourceRange = Readonly<{
    firstSourceIndex: number;
    lastSourceIndex: number;
}>;

export type DeriveCurrentTranscriptAnchorInput = Readonly<{
    anchors: readonly TranscriptNavigationAnchorCandidate[];
    /**
     * The anchor a jump landing PUT the reader on, while that landing still owns
     * the viewport. Intent outranks geometric containment: a landing routinely
     * settles the renderer window one or two rows above the target row (the
     * previous turn's tail still grazes the viewport top), and index space cannot
     * tell that apart from genuinely reading the previous turn.
     */
    landedAnchorId?: string | null;
    preferUserTurnAnchor?: boolean;
    visibleSourceRange: TranscriptVisibleSourceRange | null | undefined;
}>;

function isValidSourceIndex(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 0;
}

function isValidRange(range: TranscriptVisibleSourceRange | null | undefined): range is TranscriptVisibleSourceRange {
    return (
        !!range &&
        isValidSourceIndex(range.firstSourceIndex) &&
        isValidSourceIndex(range.lastSourceIndex) &&
        range.firstSourceIndex <= range.lastSourceIndex
    );
}

type NormalizedAnchorsIndex = Readonly<{
    sorted: readonly TranscriptNavigationAnchorCandidate[];
    userTurns: readonly TranscriptNavigationAnchorCandidate[];
    idSet: ReadonlySet<string>;
}>;

const normalizedAnchorsCache = new WeakMap<
    readonly TranscriptNavigationAnchorCandidate[],
    NormalizedAnchorsIndex
>();

function getNormalizedAnchorsIndex(
    anchors: readonly TranscriptNavigationAnchorCandidate[],
): NormalizedAnchorsIndex {
    const cached = normalizedAnchorsCache.get(anchors);
    if (cached) return cached;

    const valid: TranscriptNavigationAnchorCandidate[] = [];
    let alreadySorted = true;
    let prevSourceIndex = -1;
    let prevId = '';
    for (let i = 0; i < anchors.length; i += 1) {
        const anchor = anchors[i]!;
        if (
            typeof anchor.id !== 'string'
            || anchor.id.length === 0
            || !isValidSourceIndex(anchor.sourceIndex)
        ) {
            continue;
        }
        if (alreadySorted && valid.length > 0) {
            if (
                anchor.sourceIndex < prevSourceIndex
                || (anchor.sourceIndex === prevSourceIndex && prevId.localeCompare(anchor.id) > 0)
            ) {
                alreadySorted = false;
            }
        }
        prevSourceIndex = anchor.sourceIndex;
        prevId = anchor.id;
        valid.push(anchor);
    }

    if (!alreadySorted) {
        valid.sort((left, right) => {
            if (left.sourceIndex !== right.sourceIndex) return left.sourceIndex - right.sourceIndex;
            return left.id.localeCompare(right.id);
        });
    }

    const userTurns: TranscriptNavigationAnchorCandidate[] = [];
    const idSet = new Set<string>();
    for (let i = 0; i < valid.length; i += 1) {
        const anchor = valid[i]!;
        idSet.add(anchor.id);
        if (anchor.kind === 'user-turn') userTurns.push(anchor);
    }

    const index: NormalizedAnchorsIndex = { sorted: valid, userTurns, idSet };
    normalizedAnchorsCache.set(anchors, index);
    return index;
}

/**
 * Scrollspy containment in renderer index space: the current anchor is the
 * GREATEST anchor whose row starts at or above the leading visible row.
 *
 * Partial-visibility tie-break. An anchor sitting exactly at `firstSourceIndex`
 * is the leading row: it counts as landed whether its top has already scrolled a
 * little above the viewport edge or a freshly aligned jump placed it just below
 * it. An anchor BELOW the leading row is only peeking in from the bottom and
 * must not steal `current` from the turn whose body the reader is actually
 * inside — that turn's own prompt row is usually unmounted by virtualization,
 * which is precisely why this cannot be answered from mounted rows.
 */
function resolveContainingAnchorIdBinary(
    sortedAnchors: readonly TranscriptNavigationAnchorCandidate[],
    firstSourceIndex: number,
): string | null {
    let low = 0;
    let high = sortedAnchors.length - 1;
    let best = -1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (sortedAnchors[mid]!.sourceIndex <= firstSourceIndex) {
            best = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return best >= 0 ? sortedAnchors[best]!.id : null;
}

function findFirstAnchorAtOrAfter(
    sortedAnchors: readonly TranscriptNavigationAnchorCandidate[],
    minSourceIndex: number,
): number {
    let low = 0;
    let high = sortedAnchors.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (sortedAnchors[mid]!.sourceIndex < minSourceIndex) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
}

export function deriveCurrentTranscriptAnchor(
    input: DeriveCurrentTranscriptAnchorInput,
): NavigationVisibilitySnapshot {
    const range = input.visibleSourceRange;
    if (!isValidRange(range) || input.anchors.length === 0) {
        return EMPTY_TRANSCRIPT_NAVIGATION_VISIBILITY_SNAPSHOT;
    }

    const index = getNormalizedAnchorsIndex(input.anchors);
    const { sorted, userTurns, idSet } = index;
    if (sorted.length === 0) {
        return EMPTY_TRANSCRIPT_NAVIGATION_VISIBILITY_SNAPSHOT;
    }

    const visibleAnchorIds: string[] = [];
    for (let i = findFirstAnchorAtOrAfter(sorted, range.firstSourceIndex); i < sorted.length; i += 1) {
        const anchor = sorted[i]!;
        if (anchor.sourceIndex > range.lastSourceIndex) break;
        visibleAnchorIds.push(anchor.id);
    }

    const landedAnchorId = typeof input.landedAnchorId === 'string' && input.landedAnchorId.length > 0
        ? input.landedAnchorId
        : null;

    const currentAnchorId = (
        (landedAnchorId !== null && idSet.has(landedAnchorId)
            ? landedAnchorId
            : null)
        ?? (input.preferUserTurnAnchor === true
            ? resolveContainingAnchorIdBinary(userTurns, range.firstSourceIndex)
            : null)
        ?? resolveContainingAnchorIdBinary(sorted, range.firstSourceIndex)
        ?? visibleAnchorIds[0]
        ?? null
    );

    return { currentAnchorId, visibleAnchorIds };
}
