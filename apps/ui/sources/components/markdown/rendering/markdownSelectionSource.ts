import { decodeMarkdownTextQuoteAnchor, locateQuoteRangeInTextProjections, type MarkdownReviewPinV1 } from '@happier-dev/protocol/artifacts/markdownTextQuoteAnchorV1';

import { projectMarkdownFindText } from './markdownFindProjection';

type MarkdownFindProjection = ReturnType<typeof projectMarkdownFindText>;

const NON_ASCII_SPACE = /\s/;
function isWhitespaceCode(code: number): boolean {
    if (code <= 0x20) {
        return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c || code === 0x0b;
    }
    if (code < 0x80) return false;
    return code === 0xa0 || code === 0xfeff || NON_ASCII_SPACE.test(String.fromCharCode(code));
}

type RenderedAlignment = Readonly<{
    display: MarkdownFindProjection;
    /** For each rendered character, the display character it draws, or -1 (whitespace, renderer glyphs). */
    displayIndex: Int32Array;
    /** Rendered indices where `displayIndex[i] >= 0`, in ascending order. */
    matchedRendered: Int32Array;
    /** Corresponding `display.sourceOffsets[displayIndex[i]]` for each matched character. */
    matchedSourceOffsets: Int32Array;
    /** Corresponding `display.sourceEnds[displayIndex[i]]` for each matched character. */
    matchedSourceEnds: Int32Array;
    /** Whether `matchedSourceOffsets` is monotonically non-decreasing (enables O(log N) range lookup). */
    monotonic: boolean;
}>;

const MAX_CACHE_ENTRIES = 4;
const projectionCache = new Map<string, MarkdownFindProjection>();
const alignmentCache: Array<Readonly<{ markdown: string; rendered: string; alignment: RenderedAlignment }>> = [];

function readMarkdownFindProjection(markdown: string): MarkdownFindProjection {
    const cached = projectionCache.get(markdown);
    if (cached) {
        projectionCache.delete(markdown);
        projectionCache.set(markdown, cached);
        return cached;
    }
    const projected = projectMarkdownFindText(markdown, { includeListItemJoins: true });
    projectionCache.set(markdown, projected);
    if (projectionCache.size > MAX_CACHE_ENTRIES) {
        const oldestKey = projectionCache.keys().next().value;
        if (typeof oldestKey === 'string') projectionCache.delete(oldestKey);
    }
    return projected;
}

function buildAlignment(display: MarkdownFindProjection, rendered: string, through: number): RenderedAlignment {
    const displayText = display.text;
    const displayLen = displayText.length;
    const displayIndex = new Int32Array(through);
    const matchedRenderedList: number[] = [];
    const matchedOffsetsList: number[] = [];
    const matchedEndsList: number[] = [];
    let monotonic = true;
    let prevSourceOffset = -1;
    let cursor = 0;

    for (let index = 0; index < through; index += 1) {
        const code = rendered.charCodeAt(index);
        if (isWhitespaceCode(code)) {
            displayIndex[index] = -1;
            continue;
        }
        while (cursor < displayLen && isWhitespaceCode(displayText.charCodeAt(cursor))) cursor += 1;
        if (cursor < displayLen && displayText.charCodeAt(cursor) === code) {
            displayIndex[index] = cursor;
            const sourceOffset = display.sourceOffsets[cursor]!;
            const sourceEnd = display.sourceEnds[cursor]!;
            if (sourceOffset < prevSourceOffset) monotonic = false;
            prevSourceOffset = sourceOffset;
            matchedRenderedList.push(index);
            matchedOffsetsList.push(sourceOffset);
            matchedEndsList.push(sourceEnd);
            cursor += 1;
        } else {
            displayIndex[index] = -1;
        }
    }

    return {
        display,
        displayIndex,
        matchedRendered: Int32Array.from(matchedRenderedList),
        matchedSourceOffsets: Int32Array.from(matchedOffsetsList),
        matchedSourceEnds: Int32Array.from(matchedEndsList),
        monotonic,
    };
}

/**
 * Walk the rendered text in order against the grammar-owned display projection that Find uses.
 * Block breaks and whitespace may differ, and glyphs the renderer adds (list bullets, list numbers)
 * are stepped over; nothing is ever searched for, so repeated phrases keep their own positions.
 */
function readFullRenderedAlignment(markdown: string, rendered: string): RenderedAlignment {
    for (let i = alignmentCache.length - 1; i >= 0; i -= 1) {
        const entry = alignmentCache[i]!;
        if (entry.markdown === markdown && entry.rendered === rendered) {
            if (i !== alignmentCache.length - 1) {
                alignmentCache.splice(i, 1);
                alignmentCache.push(entry);
            }
            return entry.alignment;
        }
    }
    const projected = readMarkdownFindProjection(markdown);
    const alignment = buildAlignment(projected, rendered, rendered.length);
    alignmentCache.push({ markdown, rendered, alignment });
    if (alignmentCache.length > MAX_CACHE_ENTRIES) {
        alignmentCache.shift();
    }
    return alignment;
}

function alignWindowedRenderedToMarkdown(
    markdown: string,
    rendered: string,
    through: number,
    sourceRange: Readonly<{ start: number; end: number }>,
): RenderedAlignment {
    const projected = readMarkdownFindProjection(markdown);
    // Native text belongs to one source block, but reference definitions still
    // belong to the full Doc grammar. Window its existing projection, not its parser.
    const textParts: string[] = [];
    const sourceOffsets: number[] = [];
    const sourceEnds: number[] = [];
    for (let index = 0; index < projected.sourceOffsets.length; index += 1) {
        const start = projected.sourceOffsets[index]!;
        const end = projected.sourceEnds[index]!;
        if (start >= sourceRange.start && end <= sourceRange.end) {
            textParts.push(projected.text[index]!);
            sourceOffsets.push(start);
            sourceEnds.push(end);
        }
    }
    const display: MarkdownFindProjection = {
        ...projected,
        text: textParts.join(''),
        sourceOffsets,
        sourceEnds,
    };
    return buildAlignment(display, rendered, through);
}

/**
 * Where a selection the reader made in rendered Markdown sits in the Markdown source.
 *
 * `rendered` is the text the renderer drew (for example a web container's `textContent`) and
 * `start`/`end` index the selection in it. A repeated phrase resolves to the occurrence the reader
 * selected. Returns `null` unless every selected visible character lands on a source character.
 */
export function mapRenderedSelectionToMarkdownSource(input: Readonly<{
    markdown: string;
    rendered: string;
    start: number;
    end: number;
    /** A native block's admitted window in the full Markdown source. Offsets returned stay absolute. */
    sourceRange?: Readonly<{ start: number; end: number }>;
}>): Readonly<{ start: number; end: number }> | null {
    const { rendered } = input;
    if (input.start < 0 || input.end > rendered.length || input.start >= input.end) return null;
    if (input.sourceRange && (!Number.isInteger(input.sourceRange.start) || !Number.isInteger(input.sourceRange.end)
        || input.sourceRange.start < 0 || input.sourceRange.start >= input.sourceRange.end || input.sourceRange.end > input.markdown.length)) return null;
    const { display, displayIndex } = input.sourceRange
        ? alignWindowedRenderedToMarkdown(input.markdown, rendered, input.end, input.sourceRange)
        : readFullRenderedAlignment(input.markdown, rendered);
    let first: number | null = null;
    let last: number | null = null;
    for (let index = input.start; index < input.end; index += 1) {
        if (isWhitespaceCode(rendered.charCodeAt(index))) continue;
        const at = displayIndex[index]!;
        if (at < 0) return null;
        first ??= at;
        last = at;
    }
    if (first === null || last === null) return null;
    return { start: display.sourceOffsets[first]!, end: display.sourceEnds[last]! };
}

/**
 * The inverse: where a stored source passage (a Doc passage's canonical Markdown offsets) is drawn
 * in the rendered text, so the reader sees the exact passage that was commented on. Returns `null`
 * when no drawn character belongs to the range.
 */
export function mapMarkdownSourceToRenderedRange(input: Readonly<{
    markdown: string;
    rendered: string;
    start: number;
    end: number;
}>): Readonly<{ start: number; end: number }> | null {
    if (input.start >= input.end) return null;
    const { matchedRendered, matchedSourceOffsets, matchedSourceEnds, monotonic } = readFullRenderedAlignment(input.markdown, input.rendered);
    const count = matchedRendered.length;
    if (count === 0) return null;

    let first: number | null = null;
    let last: number | null = null;

    if (monotonic) {
        // Binary search for the first matched character whose source offset is >= input.start.
        let low = 0;
        let high = count;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (matchedSourceOffsets[mid]! < input.start) low = mid + 1;
            else high = mid;
        }
        for (let i = low; i < count; i += 1) {
            if (matchedSourceOffsets[i]! >= input.end) break;
            if (matchedSourceEnds[i]! <= input.end) {
                const renderedIndex = matchedRendered[i]!;
                first ??= renderedIndex;
                last = renderedIndex;
            }
        }
    } else {
        for (let i = 0; i < count; i += 1) {
            if (matchedSourceOffsets[i]! >= input.start && matchedSourceEnds[i]! <= input.end) {
                const renderedIndex = matchedRendered[i]!;
                first ??= renderedIndex;
                last = renderedIndex;
            }
        }
    }

    return first === null || last === null ? null : { start: first, end: last + 1 };
}

function projectQuoteWhitespace(text: string, omitLineBreak?: (index: number) => boolean): Readonly<{ text: string; indices: readonly number[] }> {
    const chars: string[] = [];
    const indices: number[] = [];
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (isWhitespaceCode(code)) {
            if ((code === 0x0a || code === 0x0d) && omitLineBreak?.(index)) continue;
            if (chars[chars.length - 1] === ' ') continue;
            chars.push(' ');
        } else {
            chars.push(text[index]!);
        }
        indices.push(index);
    }
    return { text: chars.join(''), indices };
}

/**
 * Where the words a public-link guest marked on the public page sit in the Markdown source. `null` when the
 * pin is not a text quote, or its words no longer stand in the text.
 */
export function locatePublicReviewPinInMarkdown(markdown: string, pin: MarkdownReviewPinV1): Readonly<{ start: number; end: number }> | null {
    const quote = decodeMarkdownTextQuoteAnchor(pin);
    if (!quote) return null;
    const display = readMarkdownFindProjection(markdown);
    const exact = quote.exact.trim().replace(/\s+/gu, ' ');
    // Spaces selected at either end belong to the words around the quote.
    const [leading] = quote.exact.match(/^\s*/u)!;
    const [trailing] = quote.exact.match(/\s*$/u)!;
    const prefix = (quote.prefix ?? '') + leading;
    const suffix = trailing + (quote.suffix ?? '');
    const project = (omitLineBreak?: (index: number) => boolean, omitContextLineBreaks = false) => {
        const normalizeContext = (context: string) => {
            const text = omitContextLineBreaks ? context.replace(/[\r\n]/gu, '') : context;
            return text.replace(/\s+/gu, ' ');
        };
        return {
            ...projectQuoteWhitespace(display.text, omitLineBreak),
            quote: { kind: quote.kind, exact, prefix: normalizeContext(prefix), suffix: normalizeContext(suffix) },
        };
    };
    const projections = [project()];
    // The guest page joins adjacent list items and puts text whitespace between top-level blocks.
    const { listItemJoins } = display;
    if (listItemJoins) projections.push(project(index => listItemJoins.has(index)));
    if (display.text.includes('\n')) projections.push(project(() => true, true));
    const range = locateQuoteRangeInTextProjections(projections, pin.x);
    if (!range) return null;
    const { indices } = projections[range.projection]!;
    return { start: display.sourceOffsets[indices[range.start]!]!, end: display.sourceEnds[indices[range.end - 1]!]! };
}
