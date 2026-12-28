import { readMarkdownLineContent } from '../markdownLineContent';

type OrderedListMarker = Readonly<{
    indent: string;
    number: number;
    marker: string;
    content: string;
}>;

const orderedListMarkerPattern = /^( {0,3})(\d+\.)(\s+)(.*)$/;
const orderedListCandidatePattern = /(?:^|\n) {0,3}\d+\.[^\S\n]/;
const openingCodeFencePattern = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const closingCodeFencePattern = /^( {0,3})(`{3,}|~{3,})[ \t]*$/;
const thematicBreakPattern = /^( {0,3})(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})\s*$/;
const headingBoundaryPattern = /^( {0,3})#{1,6}(?:[ \t]|\r?$)/;
const fenceBoundaryPattern = /^( {0,3})(`{3,}|~{3,})/;
const boldLineBoundaryPattern = /^(?:\*\*[^*\n].*\*\*|__[^_\n].*__)$/;
const outlineBoldPattern = /^(?:\*\*[^*\n]+\*\*|__[^_\n]+__)$/;
const MAX_OUTLINE_MARKER_CONTENT_LENGTH = 96;

type CodeFenceMarker = Readonly<{
    marker: '`' | '~';
    length: number;
}>;

type TopLevelLineEvent = Readonly<{
    index: number;
    marker: OrderedListMarker | null;
    isHardBoundary: boolean;
}>;

type StreamingNormalizationCheckpoint = Readonly<{
    rawPrefix: string;
    normalizedPrefix: string;
}>;

let lastStreamingCheckpoint: StreamingNormalizationCheckpoint | null = null;
/** The joiner's own settled prefix: it reads the outline's result, so its raw text is not the source text. */
let lastJoinCheckpoint: StreamingNormalizationCheckpoint | null = null;

function readLeadingSpaceCount(line: string): number {
    let count = 0;
    const len = line.length;
    while (count < len && line.charCodeAt(count) === 32) {
        count += 1;
    }
    return count;
}

function isBlankLine(line: string): boolean {
    const len = line.length;
    if (len === 0) return true;
    for (let i = 0; i < len; i += 1) {
        const code = line.charCodeAt(i);
        if (code !== 32 && code !== 9 && code !== 13 && code !== 12 && code !== 11 && code !== 160) {
            if (code > 127) return line.trim().length === 0;
            return false;
        }
    }
    return true;
}

function parseOpeningCodeFence(line: string, leadingSpaces: number): CodeFenceMarker | null {
    if (leadingSpaces > 3) return null;
    const first = line.charCodeAt(leadingSpaces);
    if (first !== 96 && first !== 126) return null; // '`' or '~'
    const match = readMarkdownLineContent(line).match(openingCodeFencePattern);
    if (!match) return null;

    const fence = match[2] ?? '';
    if (fence[0] === '`' && (match[3] ?? '').trim().includes('`')) return null;

    return {
        marker: fence[0] as '`' | '~',
        length: fence.length,
    };
}

function isClosingCodeFence(line: string, openingFence: CodeFenceMarker): boolean {
    const leadingSpaces = readLeadingSpaceCount(line);
    if (leadingSpaces > 3) return false;
    const expected = openingFence.marker === '`' ? 96 : 126;
    if (line.charCodeAt(leadingSpaces) !== expected) return false;
    const match = readMarkdownLineContent(line).match(closingCodeFencePattern);
    if (!match) return false;

    const fence = match[2] ?? '';
    return fence[0] === openingFence.marker && fence.length >= openingFence.length;
}

function parseOrderedListMarker(line: string, leadingSpaces: number): OrderedListMarker | null {
    if (leadingSpaces > 3) return null;
    const first = line.charCodeAt(leadingSpaces);
    if (first < 48 || first > 57) return null; // '0'..'9'
    const match = line.match(orderedListMarkerPattern);
    if (!match) return null;

    return {
        indent: match[1] ?? '',
        number: Number.parseInt(match[2] ?? '', 10),
        marker: match[2] ?? '',
        content: match[4] ?? '',
    };
}

function isHardBlockBoundary(line: string, leadingSpaces: number): boolean {
    if (leadingSpaces <= 3) {
        const first = line.charCodeAt(leadingSpaces);
        if (first === 35 && headingBoundaryPattern.test(line)) return true; // '#'
        if ((first === 45 || first === 42 || first === 95) && thematicBreakPattern.test(line)) return true; // '-', '*', '_'
    }
    const trimmed = line.trim();
    if (!trimmed) return false;
    return trimmed.startsWith('<options>');
}

function isBlockBoundary(line: string, leadingSpaces: number): boolean {
    if (leadingSpaces <= 3) {
        const first = line.charCodeAt(leadingSpaces);
        if (first === 35 && headingBoundaryPattern.test(line)) return true; // '#'
        if ((first === 96 || first === 126) && fenceBoundaryPattern.test(line)) return true; // '`', '~'
        if ((first === 45 || first === 42 || first === 95) && thematicBreakPattern.test(line)) return true; // '-', '*', '_'
    }
    const trimmed = line.trim();
    if (!trimmed) return false;
    const firstTrimmed = trimmed.charCodeAt(0);
    if (firstTrimmed === 60 && trimmed.startsWith('<options>')) return true; // '<'
    if (firstTrimmed !== 42 && firstTrimmed !== 95) return false; // '*', '_'
    return boldLineBoundaryPattern.test(trimmed);
}

function isExpectedNextOrderedMarker(current: OrderedListMarker, next: OrderedListMarker): boolean {
    return next.number === current.number + 1 || next.number === 1;
}

function isOutlineStyleMarker(marker: OrderedListMarker): boolean {
    const content = marker.content.trim();
    if (!content) return true;
    if (content.endsWith(':')) return true;
    if (outlineBoldPattern.test(content)) return true;

    return content.length <= MAX_OUTLINE_MARKER_CONTENT_LENGTH;
}

function indentLooseContinuationLine(line: string, continuationIndent: string): string {
    if (isBlankLine(line)) return line;
    if (readLeadingSpaceCount(line) >= continuationIndent.length) return line;
    return `${continuationIndent}${line}`;
}

function normalizeSegment(segment: string): Readonly<{
    normalized: string;
    settledRawCut: number;
    settledNormalizedCut: number;
}> {
    if (segment.length < 3 || !orderedListCandidatePattern.test(segment)) {
        return { normalized: segment, settledRawCut: 0, settledNormalizedCut: 0 };
    }
    const lines = segment.split('\n');
    const lineCount = lines.length;

    // Single linear O(L) pass outside code fences collecting ordered markers and block boundaries.
    // Valid code fences are skipped as atomic units so findLooseContinuationBoundary semantics match
    // exactly without ever rescanning lines in O(L^2).
    const events: TopLevelLineEvent[] = [];
    for (let i = 0; i < lineCount; i += 1) {
        const line = lines[i]!;
        if (isBlankLine(line)) continue;
        const leadingSpaces = readLeadingSpaceCount(line);
        const openingFence = parseOpeningCodeFence(line, leadingSpaces);
        if (openingFence) {
            i += 1;
            while (i < lineCount && !isClosingCodeFence(lines[i]!, openingFence)) {
                i += 1;
            }
            continue;
        }
        const marker = parseOrderedListMarker(line, leadingSpaces);
        if (marker) {
            events.push({ index: i, marker, isHardBoundary: false });
            continue;
        }
        if (isBlockBoundary(line, leadingSpaces)) {
            events.push({ index: i, marker: null, isHardBoundary: isHardBlockBoundary(line, leadingSpaces) });
        }
    }

    let changed = false;
    let lastSettledBoundaryLine = -1;

    for (let evIndex = 0; evIndex < events.length; evIndex += 1) {
        const event = events[evIndex]!;
        if (event.marker === null) {
            // A complete hard block boundary (not the last unterminated line) isolates prefix from any appended suffix.
            if (event.isHardBoundary && event.index > 0 && event.index + 1 < lineCount) {
                lastSettledBoundaryLine = event.index;
            }
            continue;
        }

        // A complete marker line closes the item above it for good, as a hard boundary does.
        if (event.index > 0 && event.index + 1 < lineCount) lastSettledBoundaryLine = event.index;
        const marker = event.marker;
        if (!isOutlineStyleMarker(marker)) continue;

        let continuationStartIndex = event.index + 1;
        while (continuationStartIndex < lineCount && isBlankLine(lines[continuationStartIndex]!)) {
            continuationStartIndex += 1;
        }
        if (continuationStartIndex >= lineCount) continue;

        const firstContinuationLine = lines[continuationStartIndex]!;
        const firstLeadingSpaces = readLeadingSpaceCount(firstContinuationLine);
        if (firstLeadingSpaces > marker.indent.length) continue;
        if (parseOrderedListMarker(firstContinuationLine, firstLeadingSpaces)) continue;
        if (isBlockBoundary(firstContinuationLine, firstLeadingSpaces)) continue;

        // Find the first outside-fence marker/boundary strictly after continuationStartIndex (O(1) amortized).
        let nextEvIndex = evIndex + 1;
        while (nextEvIndex < events.length && events[nextEvIndex]!.index <= continuationStartIndex) {
            nextEvIndex += 1;
        }
        if (nextEvIndex >= events.length) continue;

        const nextEvent = events[nextEvIndex]!;
        let nextMarkerIndex: number | null;
        if (nextEvent.marker !== null) {
            nextMarkerIndex = nextEvent.marker.indent.length === marker.indent.length
                && isExpectedNextOrderedMarker(marker, nextEvent.marker)
                ? nextEvent.index
                : null;
        } else {
            nextMarkerIndex = nextEvent.index;
        }

        if (nextMarkerIndex === null) continue;

        const continuationIndent = `${marker.indent}${' '.repeat(marker.marker.length + 1)}`;
        for (let lineIndex = continuationStartIndex; lineIndex < nextMarkerIndex; lineIndex += 1) {
            const line = lines[lineIndex]!;
            const indentedLine = indentLooseContinuationLine(line, continuationIndent);
            if (indentedLine !== line) {
                lines[lineIndex] = indentedLine;
                changed = true;
            }
        }

        // Advance directly to the boundary event (equivalent to `index = nextMarkerIndex - 1` before `index++`).
        evIndex = nextEvIndex - 1;
    }

    const normalized = changed ? lines.join('\n') : segment;

    let settledRawCut = 0;
    let settledNormalizedCut = 0;
    if (lastSettledBoundaryLine > 0) {
        // Compute UTF-16 byte offsets right before `lastSettledBoundaryLine`.
        if (!changed) {
            let rawPos = 0;
            for (let i = 0; i < lastSettledBoundaryLine; i += 1) {
                rawPos += lines[i]!.length + 1;
            }
            settledRawCut = rawPos;
            settledNormalizedCut = rawPos;
        } else {
            let rawPos = 0;
            let nlCount = 0;
            while (nlCount < lastSettledBoundaryLine) {
                const nl = segment.indexOf('\n', rawPos);
                if (nl === -1) break;
                rawPos = nl + 1;
                nlCount += 1;
            }
            let normPos = 0;
            for (let i = 0; i < lastSettledBoundaryLine; i += 1) {
                normPos += lines[i]!.length + 1;
            }
            if (nlCount === lastSettledBoundaryLine) {
                settledRawCut = rawPos;
                settledNormalizedCut = normPos;
            }
        }
    }

    return { normalized, settledRawCut, settledNormalizedCut };
}

const wrappedContinuationCandidatePattern = /\n {2,}\S/;
const listItemLinePattern = /^\s*(?:[-*+]|\d+[.)])\s/;
const listItemPrefixPattern = /^\s*(?:(?:[-*+]|\d+[.)])\s+)+/;
/** Inside an item a fence sits at the item's own indentation, or directly after its marker. */
const listItemFencePattern = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*(?:`{3,}|~{3,})/;

/**
 * The one rule for "does this line carry on the list item above it": `previous` is that item's last
 * line, `line` is indented, and neither a hard break the author wrote (two trailing spaces or a
 * backslash) nor the start of another block (list line, quote, heading, code fence, HTML, or a table
 * row, which the renderer draws as a table) stands between them. The enriched renderer draws every
 * other source newline in an item as a break, so the joiner below and the line parser that serves
 * portable HTML both use this rule.
 */
export function continuesListItem(previous: string, line: string): boolean {
    if (isBlankLine(previous) || isBlankLine(line) || readLeadingSpaceCount(line) < 2) return false;
    const previousLine = readMarkdownLineContent(previous).trimStart();
    const previousContent = previousLine.replace(listItemPrefixPattern, '');
    const nextContent = line.trimStart();
    if (previousContent.endsWith('  ') || previousContent.endsWith('\\')) return false;
    if (isHardBlockBoundary(previousContent, 0) || isHardBlockBoundary(nextContent, 0)) return false;
    // A spaced rule can also look like a nested list prefix.
    if (previousLine !== previousContent && isHardBlockBoundary(previousLine, 0)) return false;
    if (listItemFencePattern.test(previous) || listItemFencePattern.test(line)) return false;
    if (listItemLinePattern.test(line) || line.includes('|')) return false;
    const first = line.trimStart().charAt(0);
    return first !== '>' && first !== '<';
}

/**
 * The enriched renderer draws every source newline as a line break. A list item wrapped over several
 * indented source lines is one paragraph, so its continuation lines join onto the line above.
 * A trailing backslash or two trailing spaces is the author's own hard break and stays.
 */
function joinListItemSoftWraps(markdown: string): string {
    if (!wrappedContinuationCandidatePattern.test(markdown)) return markdown;
    const checkpoint = lastJoinCheckpoint !== null && markdown.startsWith(lastJoinCheckpoint.rawPrefix) ? lastJoinCheckpoint : null;
    const settledLength = checkpoint?.rawPrefix.length ?? 0;
    const lines = (settledLength > 0 ? markdown.slice(settledLength) : markdown).split('\n');
    const out: string[] = [];
    // An unindented line outside a fence reads nothing from the lines above it, so a streamed message
    // can go on from there. Text below an open outline item can still be indented by the outline pass.
    let outlineOpen = false;
    let lineStart = 0;
    let cutStart = 0;
    let cutLines = 0;
    let cutChanged = false;
    let inItem = false;
    let itemContentIndent = 0;
    let inIndentedCode = false;
    let fence: (CodeFenceMarker & Readonly<{ indent: number }>) | null = null;
    let changed = false;
    for (const line of lines) {
        const leadingSpaces = readLeadingSpaceCount(line);
        if (!fence && leadingSpaces < 2 && !isBlankLine(line)) {
            const ordered = parseOrderedListMarker(line, leadingSpaces) !== null;
            if (isHardBlockBoundary(line, leadingSpaces)) outlineOpen = false;
            if (ordered || !outlineOpen) {
                cutStart = lineStart;
                cutLines = out.length;
                cutChanged = changed;
            }
            if (ordered) outlineOpen = true;
        }
        lineStart += line.length + 1;
        if (fence) {
            // The closing fence is measured from the opening one, which an item can indent by any amount.
            if (isClosingCodeFence(line.slice(Math.min(leadingSpaces, fence.indent)), fence)) fence = null;
            out.push(line);
            continue;
        }
        const itemPrefix = listItemPrefixPattern.exec(line)?.[0].length ?? 0;
        if (itemPrefix > 0) {
            inItem = true;
            itemContentIndent = itemPrefix;
        } else if (!isBlankLine(line) && leadingSpaces < 2) inItem = false;
        const fenceIndent = itemPrefix > 0 ? itemPrefix : inItem ? leadingSpaces : 0;
        const opening = parseOpeningCodeFence(line.slice(fenceIndent), readLeadingSpaceCount(line.slice(fenceIndent)));
        if (opening) {
            fence = { ...opening, indent: fenceIndent };
            out.push(line);
            continue;
        }
        const previous = out.length > 0 ? out[out.length - 1]! : '';
        if (!isBlankLine(line)) {
            // Four columns past the item's text, after a blank line, is an indented code block.
            inIndentedCode = inItem && itemPrefix === 0 && leadingSpaces >= itemContentIndent + 4
                && (inIndentedCode || isBlankLine(previous));
        }
        if (!inIndentedCode && inItem && continuesListItem(previous, line)) {
            out[out.length - 1] = `${previous} ${line.trim()}`;
            changed = true;
            continue;
        }
        out.push(line);
    }
    const settledText = checkpoint?.normalizedPrefix ?? '';
    if (cutStart > 0) {
        const rawPrefix = markdown.slice(0, settledLength + cutStart);
        const normalizedTail = cutChanged ? `${out.slice(0, cutLines).join('\n')}\n` : rawPrefix.slice(settledLength);
        lastJoinCheckpoint = { rawPrefix, normalizedPrefix: settledText + normalizedTail };
    }
    if (!changed && (checkpoint === null || checkpoint.normalizedPrefix === checkpoint.rawPrefix)) return markdown;
    return settledText + (changed ? out.join('\n') : markdown.slice(settledLength));
}

/**
 * LLMs often emit "outline" markdown as:
 *
 * 1. **Short title**
 *
 * Description paragraph.
 *
 * CommonMark treats that description as a paragraph outside the list item unless
 * it is indented. Normalize only clear ordered-list outline continuations so the
 * transcript renders the intended structure without changing unrelated prose.
 */
function normalizeLooseListOutline(markdown: string): string {
    if (markdown.length < 3) {
        return markdown;
    }

    const checkpoint = lastStreamingCheckpoint;
    if (
        checkpoint !== null
        && markdown.length >= checkpoint.rawPrefix.length
        && markdown.startsWith(checkpoint.rawPrefix)
    ) {
        const tail = markdown.slice(checkpoint.rawPrefix.length);
        const { normalized: normalizedTail, settledRawCut, settledNormalizedCut } = normalizeSegment(tail);
        if (settledRawCut > 0) {
            lastStreamingCheckpoint = {
                rawPrefix: markdown.slice(0, checkpoint.rawPrefix.length + settledRawCut),
                normalizedPrefix: checkpoint.normalizedPrefix + normalizedTail.slice(0, settledNormalizedCut),
            };
        }
        if (checkpoint.normalizedPrefix === checkpoint.rawPrefix && normalizedTail === tail) {
            return markdown;
        }
        return checkpoint.normalizedPrefix + normalizedTail;
    }

    const { normalized, settledRawCut, settledNormalizedCut } = normalizeSegment(markdown);
    if (settledRawCut > 0) {
        lastStreamingCheckpoint = {
            rawPrefix: markdown.slice(0, settledRawCut),
            normalizedPrefix: normalized.slice(0, settledNormalizedCut),
        };
    }
    return normalized;
}

export function normalizeLooseListContinuations(markdown: string): string {
    return joinListItemSoftWraps(normalizeLooseListOutline(markdown));
}
