const SEGMENT_STATIC = 0;
const SEGMENT_PARAM = 1;
const SEGMENT_REST = 2;
const SEGMENT_OPTIONAL_REST = 3;

type CompiledSegment = Readonly<{
    kind: typeof SEGMENT_STATIC | typeof SEGMENT_PARAM | typeof SEGMENT_REST | typeof SEGMENT_OPTIONAL_REST;
    value: string;
}>;

type CompiledCandidate = Readonly<{
    routeKey: string;
    segments: readonly CompiledSegment[];
    minParts: number;
    maxParts: number;
    isAllStatic: boolean;
}>;

type StaticTrieNode = {
    children: Map<string, StaticTrieNode> | null;
    routeKey: string | null;
};

function segmentRank(segment: string | undefined): number {
    if (!segment) return 0;
    if (segment.startsWith('[[...')) return 1;
    if (segment.startsWith('[...')) return 2;
    if (segment.startsWith('[')) return 3;
    return 4;
}

function compileSegment(segment: string): CompiledSegment {
    if (segment.startsWith('[[...')) {
        return { kind: SEGMENT_OPTIONAL_REST, value: segment.slice(5, -2) };
    }
    if (segment.startsWith('[...')) {
        return { kind: SEGMENT_REST, value: segment.slice(4, -1) };
    }
    if (segment.startsWith('[') && segment.endsWith(']')) {
        return { kind: SEGMENT_PARAM, value: segment.slice(1, -1) };
    }
    return { kind: SEGMENT_STATIC, value: segment };
}

function parsePathnameParts(pathname: string): string[] | null {
    const len = pathname.length;
    let end = len;
    for (let i = 0; i < len; i += 1) {
        const ch = pathname.charCodeAt(i);
        if (ch === 63 /* ? */ || ch === 35 /* # */) {
            end = i;
            break;
        }
    }
    const parts: string[] = [];
    let start = 0;
    while (start < end) {
        while (start < end && pathname.charCodeAt(start) === 47 /* / */) start += 1;
        if (start >= end) break;
        let segEnd = start;
        let hasPercent = false;
        while (segEnd < end) {
            const ch = pathname.charCodeAt(segEnd);
            if (ch === 47 /* / */) break;
            if (ch === 37 /* % */) hasPercent = true;
            segEnd += 1;
        }
        const raw = pathname.slice(start, segEnd);
        if (hasPercent) {
            try {
                parts.push(decodeURIComponent(raw));
            } catch {
                return null;
            }
        } else {
            parts.push(raw);
        }
        start = segEnd + 1;
    }
    return parts;
}

function matchCompiledCandidate(
    candidate: CompiledCandidate,
    parts: readonly string[],
): Readonly<{ routeKey: string; params: Readonly<Record<string, string>> }> | null {
    const partCount = parts.length;
    if (partCount < candidate.minParts || partCount > candidate.maxParts) return null;
    const segments = candidate.segments;
    const segCount = segments.length;
    // Fast pre-pass: verify static segments and cursor exhaustion before allocating `params`.
    let cursor = 0;
    for (let i = 0; i < segCount; i += 1) {
        const seg = segments[i]!;
        if (seg.kind === SEGMENT_STATIC) {
            if (parts[cursor++] !== seg.value) return null;
        } else if (seg.kind === SEGMENT_PARAM) {
            if (cursor === partCount) return null;
            cursor += 1;
        } else if (seg.kind === SEGMENT_REST) {
            if (cursor === partCount) return null;
            cursor = partCount;
        } else {
            cursor = partCount;
        }
    }
    if (cursor !== partCount) return null;

    const params: Record<string, string> = {};
    cursor = 0;
    for (let i = 0; i < segCount; i += 1) {
        const seg = segments[i]!;
        if (seg.kind === SEGMENT_STATIC) {
            cursor += 1;
        } else if (seg.kind === SEGMENT_PARAM) {
            params[seg.value] = parts[cursor++]!;
        } else {
            if (cursor < partCount) {
                params[seg.value] = cursor === partCount - 1 ? parts[cursor]! : parts.slice(cursor).join('/');
            }
            cursor = partCount;
        }
    }
    return { routeKey: candidate.routeKey, params };
}

function matchBucket(
    bucket: readonly CompiledCandidate[],
    parts: readonly string[],
): Readonly<{ routeKey: string; params: Readonly<Record<string, string>> }> | null {
    for (let i = 0; i < bucket.length; i += 1) {
        const result = matchCompiledCandidate(bucket[i]!, parts);
        if (result !== null) return result;
    }
    return null;
}

/** Expo file-route matching, shared by destination identity and body loading. */
export function matchWorkspaceRoutePatterns(
    routeKeys: readonly string[],
    pathname: string,
): Readonly<{ routeKey: string; params: Readonly<Record<string, string>> }> | null {
    return createWorkspaceRouteMatcher(routeKeys)(pathname);
}

/** Prepare a fixed registry once; pathname reads retain the same matching policy. */
export function createWorkspaceRouteMatcher(
    routeKeys: readonly string[],
): (pathname: string) => Readonly<{ routeKey: string; params: Readonly<Record<string, string>> }> | null {
    const rawCandidates = routeKeys.map((routeKey) => ({
        routeKey,
        rawSegments: routeKey.split('/').filter(Boolean),
    }));
    if (rawCandidates.length > 1) {
        rawCandidates.sort((a, b) => {
            const maxLen = Math.max(a.rawSegments.length, b.rawSegments.length);
            for (let i = 0; i < maxLen; i += 1) {
                const difference = segmentRank(b.rawSegments[i]) - segmentRank(a.rawSegments[i]);
                if (difference) return difference;
            }
            return 0;
        });
    }

    const staticTrieRoot: StaticTrieNode = { children: null, routeKey: null };
    const byFirstStatic = new Map<string, CompiledCandidate[]>();
    const dynamicFirst: CompiledCandidate[] = [];

    for (let i = 0; i < rawCandidates.length; i += 1) {
        const { routeKey, rawSegments } = rawCandidates[i]!;
        const segments = rawSegments.map(compileSegment);
        let minParts = 0;
        let maxParts = 0;
        let isAllStatic = true;
        for (let s = 0; s < segments.length; s += 1) {
            const seg = segments[s]!;
            if (seg.kind === SEGMENT_STATIC) {
                minParts += 1;
                if (maxParts !== Number.POSITIVE_INFINITY) maxParts += 1;
            } else if (seg.kind === SEGMENT_PARAM) {
                isAllStatic = false;
                minParts += 1;
                if (maxParts !== Number.POSITIVE_INFINITY) maxParts += 1;
            } else if (seg.kind === SEGMENT_REST) {
                isAllStatic = false;
                minParts += 1;
                maxParts = Number.POSITIVE_INFINITY;
            } else {
                isAllStatic = false;
                maxParts = Number.POSITIVE_INFINITY;
            }
        }
        const compiled: CompiledCandidate = { routeKey, segments, minParts, maxParts, isAllStatic };
        if (isAllStatic) {
            let node = staticTrieRoot;
            for (let s = 0; s < segments.length; s += 1) {
                const text = segments[s]!.value;
                if (node.children === null) node.children = new Map();
                let next = node.children.get(text);
                if (!next) {
                    next = { children: null, routeKey: null };
                    node.children.set(text, next);
                }
                node = next;
            }
            if (node.routeKey === null) node.routeKey = routeKey;
            continue;
        }
        const first = segments[0];
        if (first && first.kind === SEGMENT_STATIC) {
            let bucket = byFirstStatic.get(first.value);
            if (!bucket) {
                bucket = [];
                byFirstStatic.set(first.value, bucket);
            }
            bucket.push(compiled);
        } else {
            dynamicFirst.push(compiled);
        }
    }

    return (pathname) => {
        const parts = parsePathnameParts(pathname);
        if (parts === null) return null;

        // An exact all-static match always outranks any dynamic/rest candidate at every segment index.
        let staticNode: StaticTrieNode | undefined = staticTrieRoot;
        for (let i = 0; i < parts.length; i += 1) {
            staticNode = staticNode.children?.get(parts[i]!);
            if (!staticNode) break;
        }
        if (staticNode && staticNode.routeKey !== null) {
            return { routeKey: staticNode.routeKey, params: {} };
        }

        if (parts.length > 0) {
            const bucket = byFirstStatic.get(parts[0]!);
            if (bucket) {
                const matched = matchBucket(bucket, parts);
                if (matched !== null) return matched;
            }
        }
        if (dynamicFirst.length > 0) {
            return matchBucket(dynamicFirst, parts);
        }
        return null;
    };
}
