import type { WorkspaceAnchorResolutionStatusV1 } from '@happier-dev/protocol/workspace/anchors/v1';

import type { CodeLine } from '@/components/ui/code/model/codeLineTypes';
import type { ReviewCommentAnchor, ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { computeLineContentHash } from '@/utils/text/lineContentHash';
import { isWorkspaceFileReferenceAnchorForFile } from '@/utils/workspaceFileReferences/resolveWorkspaceFileReference';

import { formatReviewCommentCodeLineContent, reviewCommentCodeLineMatchesHash } from './buildReviewCommentDraftFromCodeLine';

type CodeLineAnchorResolution = Readonly<{
    status: WorkspaceAnchorResolutionStatusV1;
    lines: readonly CodeLine[];
}>;

type CodeLineAnchorSideIndex = {
    readonly candidates: readonly CodeLine[];
    readonly lineByNumber: ReadonlyMap<number | null, CodeLine>;
    linesByHash?: Map<string, CodeLine[]>;
};

type CodeLineAnchorCacheEntry = {
    file?: CodeLineAnchorSideIndex;
    before?: CodeLineAnchorSideIndex;
    after?: CodeLineAnchorSideIndex;
};

const codeLineAnchorIndexCache = new WeakMap<readonly CodeLine[], CodeLineAnchorCacheEntry>();

function getCodeLineAnchorSideIndex(
    lines: readonly CodeLine[],
    source: ReviewCommentSource,
    side: 'before' | 'after' | undefined,
): CodeLineAnchorSideIndex {
    const key: keyof CodeLineAnchorCacheEntry = source === 'file' ? 'file' : side === 'before' ? 'before' : 'after';
    let entry = codeLineAnchorIndexCache.get(lines);
    const cached = entry?.[key];
    if (cached) return cached;

    const candidates: CodeLine[] = [];
    const lineByNumber = new Map<number | null, CodeLine>();
    for (const line of lines) {
        if (line.renderIsHeaderLine) continue;
        if (source === 'file') {
            candidates.push(line);
            lineByNumber.set(line.newLine ?? line.sourceIndex + 1, line);
        } else if (side === 'before') {
            const oldLine = line.oldLine;
            if (oldLine !== null) {
                candidates.push(line);
                lineByNumber.set(oldLine, line);
            }
        } else {
            const newLine = line.newLine;
            if (newLine !== null) {
                candidates.push(line);
                lineByNumber.set(newLine, line);
            }
        }
    }
    const index: CodeLineAnchorSideIndex = { candidates, lineByNumber };
    if (!entry) {
        entry = {};
        codeLineAnchorIndexCache.set(lines, entry);
    }
    entry[key] = index;
    return index;
}

function addHashBucket(map: Map<string, CodeLine[]>, hash: string, line: CodeLine): void {
    const bucket = map.get(hash);
    if (!bucket) {
        map.set(hash, [line]);
    } else if (bucket[bucket.length - 1] !== line) {
        bucket.push(line);
    }
}

/** Built lazily on first relocated-anchor hash lookup so exact-coordinate hits pay zero hashing cost. */
function getLinesByHash(index: CodeLineAnchorSideIndex, source: ReviewCommentSource): ReadonlyMap<string, readonly CodeLine[]> {
    if (index.linesByHash) return index.linesByHash;
    const map = new Map<string, CodeLine[]>();
    for (const line of index.candidates) {
        const content = formatReviewCommentCodeLineContent({ source, line });
        addHashBucket(map, computeLineContentHash(content), line);
        if (source === 'diff') {
            const legacyContent = `${line.renderPrefixText}${content}`;
            addHashBucket(map, computeLineContentHash(legacyContent), line);
            const trimmedLegacy = legacyContent.trimEnd();
            if (trimmedLegacy !== legacyContent) {
                addHashBucket(map, computeLineContentHash(trimmedLegacy), line);
            }
        }
    }
    index.linesByHash = map;
    return map;
}

/** Resolves navigation against the displayed source. Never establishes change authority. */
export function resolveCodeLineAnchor(params: Readonly<{
    filePath: string;
    source: ReviewCommentSource;
    lines: readonly CodeLine[];
    anchor: ReviewCommentAnchor;
}>): CodeLineAnchorResolution {
    const { anchor } = params;
    const unresolved = (status: WorkspaceAnchorResolutionStatusV1): CodeLineAnchorResolution => ({ status, lines: [] });
    if ((anchor.kind === 'line' || anchor.kind === 'range') && anchor.filePath
        && !isWorkspaceFileReferenceAnchorForFile({ anchor, filePath: params.filePath })) return unresolved('unsupported');
    const side = 'side' in anchor ? anchor.side : undefined;
    if (params.source === 'file' && (side || anchor.kind === 'diffLine')) return unresolved('unsupported');
    if (params.source === 'diff' && (!side || anchor.kind === 'fileLine')) return unresolved('unsupported');

    const sideIndex = getCodeLineAnchorSideIndex(params.lines, params.source, side);
    const { candidates, lineByNumber } = sideIndex;
    const lineNumber = (line: CodeLine) => params.source === 'diff' && side === 'before'
        ? line.oldLine : line.newLine ?? line.sourceIndex + 1;
    const matchesHash = (line: CodeLine, hash?: string) => !hash || reviewCommentCodeLineMatchesHash({ source: params.source, line, lineHash: hash });
    const target = anchor.kind === 'fileLine' ? anchor.startLine
        : anchor.kind === 'diffLine' ? (side === 'before' ? anchor.oldLine : anchor.newLine)
            : anchor.kind === 'range' ? anchor.endLine : anchor.line;
    const hash = anchor.kind === 'range' ? anchor.selectedTextHash ?? anchor.endLineHash : anchor.lineHash;

    const matchSelection = (endLine: CodeLine, endLineHashVerified = false): readonly CodeLine[] | null => {
        if (anchor.kind !== 'range') return endLineHashVerified || matchesHash(endLine, anchor.lineHash) ? [endLine] : null;
        if (!endLineHashVerified && !matchesHash(endLine, anchor.endLineHash)) return null;
        const end = lineNumber(endLine);
        if (end === null) return null;
        const start = end - (anchor.endLine - anchor.startLine);
        const first = lineByNumber.get(start);
        if (!first || !matchesHash(first, anchor.startLineHash)) return null;
        const selected: CodeLine[] = [];
        for (let number = start; number <= end; number += 1) {
            const line = lineByNumber.get(number);
            if (!line) return null;
            selected.push(line);
        }
        if (!anchor.selectedTextHash) return selected;
        const raw = selected.map((line) => formatReviewCommentCodeLineContent({ source: params.source, line }));
        if (computeLineContentHash(raw.join('\n')) === anchor.selectedTextHash) return selected;
        // Retained predecessor ranges used diff prefixes; earlier development
        // ranges used trimmed display text. Neither spelling is a new writer.
        if (params.source !== 'diff') return null;
        const legacy = selected.map((line) => `${line.renderPrefixText}${line.renderCodeText}`);
        return computeLineContentHash(legacy.join('\n')) === anchor.selectedTextHash
            || computeLineContentHash(legacy.map((line) => line.trimEnd()).join('\n')) === anchor.selectedTextHash
            ? selected : null;
    };

    const exact = lineByNumber.get(target);
    if (exact) {
        const selected = matchSelection(exact);
        if (selected) {
            const rawMatches = anchor.kind === 'range'
                ? !!anchor.selectedTextHash && computeLineContentHash(selected.map((line) => line.renderCodeText).join('\n')) === anchor.selectedTextHash
                : !!anchor.lineHash && computeLineContentHash(exact.renderCodeText) === anchor.lineHash;
            return { status: rawMatches ? 'exact' : 'context', lines: selected };
        }
    }
    if (hash) {
        const endLineHash = anchor.kind === 'range' ? anchor.endLineHash : anchor.lineHash;
        const searchList = endLineHash
            ? (getLinesByHash(sideIndex, params.source).get(endLineHash) ?? [])
            : candidates;
        const endLineVerified = Boolean(endLineHash);
        let found: readonly CodeLine[] | null = null;
        for (const candidate of searchList) {
            const selection = matchSelection(candidate, endLineVerified);
            if (selection === null) continue;
            if (found !== null) return unresolved('ambiguous');
            found = selection;
        }
        if (found !== null) return { status: 'hash', lines: found };
    }
    return unresolved(exact ? 'stale' : 'missing');
}
