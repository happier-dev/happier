import type { CodeLine } from './codeLineTypes';
import type { IntraLineDiffSegment } from './codeLineTypes';
import { diffWordsWithSpace } from 'diff';
import { parseUnifiedDiffHunks, type Hunk as UnifiedDiffHunk, type HunkLine } from '@happier-dev/protocol/diff/hunks';

function isDiffHeaderLine(line: string): boolean {
    const trimmed = line.trimStart();
    return (
        trimmed.startsWith('diff --git ')
        || trimmed.startsWith('index ')
        || trimmed.startsWith('--- ')
        || trimmed.startsWith('+++ ')
    );
}

export function buildCodeLinesFromUnifiedDiff(params: Readonly<{
    unifiedDiff: string;
    hideFilePrelude?: boolean;
    intraLineDiff?: Readonly<{
        enabled: boolean;
        maxLines: number;
        maxLineLength: number;
        maxPairs?: number;
    }>;
}>): CodeLine[] {
    const rawLines = params.unifiedDiff.replace(/\r\n/g, '\n').split('\n');
    // A diff that ends with a newline terminates its last line; it does not start an empty one.
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') rawLines.pop();

    const hunks = parseUnifiedDiffHunks(params.unifiedDiff);
    // Raw header locations preserve the existing display ids. The engine owns all ranges and body parsing.
    const headerIndexes = new Array<number>(hunks.length);
    let sourceIndex = 0;
    for (let h = 0; h < hunks.length; h += 1) {
        const hunk = hunks[h]!;
        while (sourceIndex < rawLines.length && !rawLines[sourceIndex]!.trimStart().startsWith('@@ ')) sourceIndex += 1;
        headerIndexes[h] = sourceIndex++;
        const hunkLines = hunk.lines;
        for (let l = 0; l < hunkLines.length; l += 1) {
            sourceIndex += hunkLines[l]!.noEol ? 2 : 1;
        }
    }

    const out: CodeLine[] = [];

    const shouldHidePrelude = params.hideFilePrelude !== false;
    const firstHunkIndex = shouldHidePrelude && hunks.length > 0
        ? headerIndexes[0]!
        : -1;
    const skipPrelude = shouldHidePrelude && firstHunkIndex >= 0;

    const intraLineMaxPairs = typeof params.intraLineDiff?.maxPairs === 'number'
        ? params.intraLineDiff.maxPairs
        : Number.POSITIVE_INFINITY;
    const intraLineEnabled = params.intraLineDiff?.enabled === true
        && rawLines.length <= (params.intraLineDiff?.maxLines ?? 0);
    const intraLineMaxLineLength = params.intraLineDiff?.maxLineLength ?? 0;
    let remainingIntraLinePairs = intraLineEnabled ? intraLineMaxPairs : 0;

    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;
    let hunkIndex: number | null = null;

    const pendingRemovals: Array<{ outIndex: number; text: string }> = [];
    let pendingRemovalHead = 0;
    const clearPendingRemovals = () => {
        pendingRemovals.length = 0;
        pendingRemovalHead = 0;
    };

    // Monotonic cursors over hunks and their lines avoid per-line Map construction and lookup overhead.
    let nextHunkPos = 0;
    let activeHunk: UnifiedDiffHunk | null = null;
    let activeLinePos = 0;
    let nextHunkLineSourceIndex = -1;
    let skipNoEolSourceIndex = -1;

    const startIndex = skipPrelude ? firstHunkIndex : 0;
    for (let i = startIndex; i < rawLines.length; i += 1) {
        const raw = rawLines[i] ?? '';
        const normalized = raw.startsWith('\ufeff') ? raw.slice(1) : raw;

        if (nextHunkPos < hunks.length && headerIndexes[nextHunkPos] === i) {
            const header = hunks[nextHunkPos]!;
            nextHunkPos += 1;
            activeHunk = header;
            activeLinePos = 0;
            nextHunkLineSourceIndex = header.lines.length > 0 ? i + 1 : -1;
            skipNoEolSourceIndex = -1;

            clearPendingRemovals();
            oldLine = header.oldStart;
            newLine = header.newStart;
            inHunk = true;
            hunkIndex = header.index;
            out.push({
                id: `h:${i}`,
                sourceIndex: i,
                hunkIndex,
                kind: 'header',
                oldLine: null,
                newLine: null,
                renderPrefixText: '',
                renderCodeText: normalized.trimStart(),
                renderIsHeaderLine: true,
                selectable: false,
            });
            continue;
        }

        if (!inHunk) {
            const trimmed = normalized.trimStart();
            clearPendingRemovals();
            if (isDiffHeaderLine(trimmed)) {
                out.push({
                    id: `hd:${i}`,
                    sourceIndex: i,
                    hunkIndex: null,
                    kind: 'header',
                    oldLine: null,
                    newLine: null,
                    renderPrefixText: '',
                    renderCodeText: trimmed,
                    renderIsHeaderLine: true,
                    selectable: false,
                });
                continue;
            }
            // Unknown prelude content; treat as header-style.
            out.push({
                id: `p:${i}`,
                sourceIndex: i,
                hunkIndex: null,
                kind: 'header',
                oldLine: null,
                newLine: null,
                renderPrefixText: '',
                renderCodeText: trimmed,
                renderIsHeaderLine: true,
                selectable: false,
            });
            continue;
        }

        // The engine already attached the following marker to this source line.
        // Do not project it again as numbered/selectable code or break a remove/add pair.
        if (i === skipNoEolSourceIndex) {
            skipNoEolSourceIndex = -1;
            continue;
        }

        let hunkLine: HunkLine | undefined;
        if (activeHunk !== null && i === nextHunkLineSourceIndex) {
            hunkLine = activeHunk.lines[activeLinePos];
            activeLinePos += 1;
            if (hunkLine?.noEol) {
                skipNoEolSourceIndex = i + 1;
                nextHunkLineSourceIndex = activeLinePos < activeHunk.lines.length ? i + 2 : -1;
            } else {
                nextHunkLineSourceIndex = activeLinePos < activeHunk.lines.length ? i + 1 : -1;
            }
        }

        const rawCodeText = hunkLine !== undefined ? hunkLine.text : normalized.slice(1);
        const codeText = rawCodeText.endsWith('\r') ? rawCodeText.slice(0, -1) : rawCodeText;

        if (hunkLine?.kind === 'add') {
            let renderIntraLineDiffSegments: readonly IntraLineDiffSegment[] | null = null;
            if (intraLineEnabled && remainingIntraLinePairs > 0 && pendingRemovalHead < pendingRemovals.length) {
                const pending = pendingRemovals[pendingRemovalHead++]!;
                if (pendingRemovalHead === pendingRemovals.length) {
                    clearPendingRemovals();
                }
                const removalLine = out[pending.outIndex];
                if (removalLine && !removalLine.renderIsHeaderLine) {
                    const oldText = pending.text;
                    const newText = codeText;
                    const lengthOk = intraLineMaxLineLength <= 0
                        || (oldText.length <= intraLineMaxLineLength && newText.length <= intraLineMaxLineLength);
                    if (lengthOk) {
                        remainingIntraLinePairs -= 1;
                        const parts = diffWordsWithSpace(oldText, newText);
                        const oldSegments: IntraLineDiffSegment[] = [];
                        const newSegments: IntraLineDiffSegment[] = [];

                        for (const part of parts) {
                            const value = part.value ?? '';
                            if (!value) continue;
                            if (part.added) {
                                newSegments.push({ text: value, kind: 'added' });
                            } else if (part.removed) {
                                oldSegments.push({ text: value, kind: 'removed' });
                            } else {
                                oldSegments.push({ text: value, kind: 'context' });
                                newSegments.push({ text: value, kind: 'context' });
                            }
                        }

                        out[pending.outIndex] = {
                            ...removalLine,
                            renderIntraLineDiffSegments: oldSegments,
                        };
                        renderIntraLineDiffSegments = newSegments;
                    }
                }
            } else if (intraLineEnabled && remainingIntraLinePairs <= 0) {
                clearPendingRemovals();
            }

            const line: CodeLine = {
                id: `a:${i}`,
                sourceIndex: i,
                hunkIndex,
                kind: 'add',
                oldLine: null,
                newLine,
                renderPrefixText: '+',
                renderCodeText: codeText,
                ...(hunkLine.noEol ? { noEol: true as const } : {}),
                renderIntraLineDiffSegments,
                renderIsHeaderLine: false,
                selectable: true,
            };
            out.push(line);
            newLine += 1;
            continue;
        }

        if (hunkLine?.kind === 'remove') {
            const line: CodeLine = {
                id: `r:${i}`,
                sourceIndex: i,
                hunkIndex,
                kind: 'remove',
                oldLine,
                newLine: null,
                renderPrefixText: '-',
                renderCodeText: codeText,
                ...(hunkLine.noEol ? { noEol: true as const } : {}),
                renderIntraLineDiffSegments: null,
                renderIsHeaderLine: false,
                selectable: true,
            };
            if (intraLineEnabled && remainingIntraLinePairs > 0 && (pendingRemovals.length - pendingRemovalHead) < intraLineMaxPairs) {
                pendingRemovals.push({ outIndex: out.length, text: codeText });
            }
            out.push(line);
            oldLine += 1;
            continue;
        }

        // Context line (" ") or blank line inside hunk.
        if (hunkLine?.kind === 'context') {
            clearPendingRemovals();
            out.push({
                id: `c:${i}`,
                sourceIndex: i,
                hunkIndex,
                kind: 'context',
                oldLine,
                newLine,
                renderPrefixText: ' ',
                renderCodeText: codeText,
                ...(hunkLine.noEol ? { noEol: true as const } : {}),
                renderIntraLineDiffSegments: null,
                renderIsHeaderLine: false,
                selectable: false,
            });
            oldLine += 1;
            newLine += 1;
            continue;
        }

        // A `\ No newline at end of file` marker annotates the line before it; it does not break a remove/add pair.
        if (!normalized.startsWith('\\')) clearPendingRemovals();
        out.push({
            id: `x:${i}`,
            sourceIndex: i,
            hunkIndex,
            kind: 'context',
            oldLine,
            newLine,
            renderPrefixText: '',
            renderCodeText: normalized,
            renderIntraLineDiffSegments: null,
            renderIsHeaderLine: false,
            selectable: false,
        });
    }

    return out;
}
