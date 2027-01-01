import { parseMarkdownBlockSource } from '../streaming/parseMarkdownBlockSource';
import { MARKDOWN_OPTION_OPEN, MARKDOWN_OPTIONS_OPEN, readMarkdownOption } from '../markdownOptions';
import { preprocessStreamingMarkdown } from '../streaming/preprocessStreamingMarkdown';
import {
    markdownReferenceDefinitionPrefix,
    splitMarkdownIntoBlockSources,
    type MarkdownBlockSource,
} from '../streaming/splitMarkdownIntoBlockSources';
import type { MarkdownSourceRange } from '../parseMarkdown';
import type { MarkdownRenderSegment } from './markdownRenderSegmentTypes';
import {
    buildMarkdownContentCacheSlot,
    readMarkdownRenderSegmentsCache,
    writeMarkdownRenderSegmentsCache,
} from './markdownRenderSegmentsCache';
import { mapMarkdownContainerSource } from '../streaming/readMarkdownContainerBlock';
import { normalizeLooseListContinuations, type NormalizedMarkdownSource } from './normalizeLooseListContinuations';

type LocatedMarkdownBlockSource = MarkdownBlockSource & Readonly<{
    sourceStart: number;
    sourceLength: number;
    sourceHash: string;
    sourceRange: MarkdownSourceRange;
}>;

type PendingEnrichedGroup = Readonly<{
    sources: readonly LocatedMarkdownBlockSource[];
    markdown: string;
    sourceStart: number;
    sourceLength: number;
    sourceHash: string;
    sourceRange: MarkdownSourceRange;
}>;

type DraftMarkdownRenderSegment =
    | Omit<Extract<MarkdownRenderSegment, { type: 'enriched-markdown' }>, 'first' | 'last'>
    | Omit<Extract<MarkdownRenderSegment, { type: 'special-block' }>, 'first' | 'last'>
    | Omit<Extract<MarkdownRenderSegment, { type: 'container-block' }>, 'first' | 'last'>;

function hashMarkdownSource(source: string): string {
    let hash = 2166136261;
    for (let index = 0; index < source.length; index++) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
}

function locateSources(markdown: string, sources: readonly MarkdownBlockSource[]): LocatedMarkdownBlockSource[] {
    let cursor = 0;
    let line = 1;
    return sources.map((source) => {
        while (cursor < source.sourceStart) if (markdown.charCodeAt(cursor++) === 10) line++;
        const startLine = line;
        const end = source.sourceStart + source.source.length;
        while (cursor < end) if (markdown.charCodeAt(cursor++) === 10) line++;
        return {
            ...source,
            sourceLength: source.source.length,
            sourceHash: hashMarkdownSource(source.source),
            sourceRange: { startLine, endLine: line },
        };
    });
}

function isSpecialSource(source: LocatedMarkdownBlockSource, imagesEnabled = false): boolean {
    if (imagesEnabled && source.imageBlock) return true;
    if (source.container || source.codeBlock) return true;
    if (source.incompleteKind) return true;
    return source.blockType === 'FencedCode'
        || source.blockType === 'Table' || source.source.trimStart().startsWith(MARKDOWN_OPTIONS_OPEN)
        || (source.source.includes(MARKDOWN_OPTION_OPEN) && source.source.split('\n').some((line) => readMarkdownOption(line) !== null));
}

function buildGroupMarkdown(markdown: string, sources: readonly LocatedMarkdownBlockSource[]): string {
    const firstSource = sources[0];
    const lastSource = sources[sources.length - 1];
    if (!firstSource || !lastSource) return '';

    const end = lastSource.sourceStart + lastSource.sourceLength;
    return markdown.slice(firstSource.sourceStart, end);
}

function buildGroup(markdown: string, sources: readonly LocatedMarkdownBlockSource[]): PendingEnrichedGroup | null {
    const firstSource = sources[0];
    const lastSource = sources[sources.length - 1];
    if (!firstSource || !lastSource) return null;

    const sourceStart = firstSource.sourceStart;
    const sourceLength = lastSource.sourceStart + lastSource.sourceLength - sourceStart;
    const groupMarkdown = buildGroupMarkdown(markdown, sources);
    if (!groupMarkdown) return null;

    return {
        sources,
        markdown: groupMarkdown,
        sourceStart,
        sourceLength,
        sourceHash: hashMarkdownSource(groupMarkdown),
        sourceRange: { startLine: firstSource.sourceRange.startLine, endLine: lastSource.sourceRange.endLine },
    };
}

function restoreSegmentSource(
    segment: DraftMarkdownRenderSegment,
    original: string,
    position: NormalizedMarkdownSource['sourcePosition'],
    containerBase: number,
): DraftMarkdownRenderSegment {
    const start = position?.(segment.sourceStart);
    const end = position?.(segment.sourceStart + segment.sourceLength);
    if (!start && (containerBase === 0 || segment.type !== 'container-block')) return segment;
    const sourceStart = start?.offset ?? segment.sourceStart;
    const sourceEnd = end?.offset ?? (segment.sourceStart + segment.sourceLength);
    const sourceLength = sourceEnd - sourceStart;
    const edited = start?.joinedLines !== end?.joinedLines || start?.outlineEdits !== end?.outlineEdits;
    const sourceOffset = !edited || !position
        ? undefined
        : (renderOffset: number) => position(segment.sourceStart + renderOffset).offset;
    const restored = {
        ...segment,
        sourceStart,
        sourceLength,
        sourceRange: {
            startLine: segment.sourceRange.startLine + (start?.joinedLines ?? 0),
            endLine: segment.sourceRange.endLine + (end?.joinedLines ?? 0),
        },
        sourceMarkdown: edited ? original.slice(sourceStart, sourceEnd) : undefined,
        sourceOffset,
    };
    if (segment.type === 'container-block' && (sourceOffset || sourceStart !== segment.sourceStart || containerBase !== 0)) {
        const offset = (containerOffset: number) => sourceOffset
            ? sourceOffset(containerBase + containerOffset - segment.sourceStart)
            : containerBase + containerOffset + sourceStart - segment.sourceStart;
        return { ...restored, type: segment.type, referenceDefinitions: segment.referenceDefinitions,
            container: mapMarkdownContainerSource(segment.container, offset) };
    }
    return restored;
}

function readStaticSegmentCache(markdown: string): MarkdownRenderSegment[] | null {
    return readMarkdownRenderSegmentsCache(buildMarkdownContentCacheSlot(markdown), markdown);
}

function writeStaticSegmentCache(markdown: string, segments: MarkdownRenderSegment[]): void {
    writeMarkdownRenderSegmentsCache(buildMarkdownContentCacheSlot(markdown), markdown, segments);
}

function buildEnrichedSegment(source: LocatedMarkdownBlockSource, nextSegmentKey: () => string): DraftMarkdownRenderSegment {
    return {
        type: 'enriched-markdown',
        key: nextSegmentKey(),
        sourceStart: source.sourceStart,
        sourceLength: source.sourceLength,
        sourceHash: source.sourceHash,
        sourceRange: source.sourceRange,
        markdown: source.source,
        renderMarkdown: markdownReferenceDefinitionPrefix(source.referenceDefinitions) + source.source,
    };
}

type SegmentSplitMetadata = Readonly<{
    renderMarkdown: string;
    hasReferenceDefinitions: boolean;
    tailStart: number;
    tailLine: number;
    previousEnd: number;
    splitEnrichedSourceRanges: boolean;
    imagesEnabled: boolean;
}>;

// Track metadata on both the segment array and its tail segment object so incremental reuse
// survives `reuseUnchangedMarkdownRenderSegments` wrapping the segments in a new array.
const segmentSplitMetadata = new WeakMap<object, SegmentSplitMetadata>();

const LINK_REFERENCE_DEFINITION_PATTERN = /(?:^|\n)[ \t]{0,3}\[[^\]\n]+\]:/;
const TAIL_CONTINUATION_START_PATTERN = /^[ \t]|^(?:={1,}|-{1,})[ \t]*(?:\n|$)/;

function recordSegmentSplitMetadata(
    segments: readonly MarkdownRenderSegment[],
    meta: SegmentSplitMetadata,
): void {
    segmentSplitMetadata.set(segments, meta);
    const tail = segments[segments.length - 1];
    if (tail) segmentSplitMetadata.set(tail, meta);
}

function readSegmentSplitMetadata(
    segments: readonly MarkdownRenderSegment[] | undefined,
): SegmentSplitMetadata | undefined {
    if (!segments || segments.length === 0) return undefined;
    return segmentSplitMetadata.get(segments)
        ?? segmentSplitMetadata.get(segments[segments.length - 1]!);
}

function buildSegmentsFromSources(params: Readonly<{
    renderMarkdown: string;
    locatedSources: readonly LocatedMarkdownBlockSource[];
    splitEnrichedSourceRanges: boolean;
    imagesEnabled: boolean;
    previousSegments?: readonly MarkdownRenderSegment[];
    baseOrdinal: number;
    previousOffset: number;
}>): DraftMarkdownRenderSegment[] {
    const segments: DraftMarkdownRenderSegment[] = [];
    let pendingEnrichedSources: LocatedMarkdownBlockSource[] = [];
    let segmentOrdinal = params.baseOrdinal;
    const nextSegmentKey = () => {
        const key = `segment:${segmentOrdinal}`;
        segmentOrdinal++;
        return key;
    };

    const flushPendingEnrichedSources = () => {
        const group = buildGroup(params.renderMarkdown, pendingEnrichedSources);
        pendingEnrichedSources = [];
        if (!group) return;

        segments.push({
            type: 'enriched-markdown',
            key: nextSegmentKey(),
            sourceStart: group.sourceStart,
            sourceLength: group.sourceLength,
            sourceHash: group.sourceHash,
            sourceRange: group.sourceRange,
            markdown: group.markdown,
            renderMarkdown: markdownReferenceDefinitionPrefix(group.sources[0]?.referenceDefinitions ?? '') + group.markdown,
        });
    };

    for (const source of params.locatedSources) {
        if (!isSpecialSource(source, params.imagesEnabled)) {
            if (params.splitEnrichedSourceRanges) {
                flushPendingEnrichedSources();
                segments.push(buildEnrichedSegment(source, nextSegmentKey));
                continue;
            }
            pendingEnrichedSources.push(source);
            continue;
        }

        flushPendingEnrichedSources();
        if (source.container) {
            segments.push({
                type: 'container-block',
                key: nextSegmentKey(),
                sourceStart: source.sourceStart,
                sourceLength: source.sourceLength,
                sourceHash: source.sourceHash,
                sourceRange: source.sourceRange,
                markdown: source.source,
                container: source.container,
                referenceDefinitions: source.referenceDefinitions,
            });
            continue;
        }
        // Closed fences and parsed tables depend only on their own source.
        const previous = params.previousSegments?.[params.previousOffset + segments.length];
        const settledBlock = !source.incompleteKind
            && previous?.type === 'special-block' && previous.markdown === source.source
            && (source.blockType === 'FencedCode'
                || (source.blockType === 'Table' && previous.blocks[0]?.type === 'table'))
            ? previous : undefined;
        segments.push({
            type: 'special-block',
            key: nextSegmentKey(),
            sourceStart: source.sourceStart,
            sourceLength: source.sourceLength,
            sourceHash: source.sourceHash,
            sourceRange: source.sourceRange,
            markdown: source.source,
            blocks: settledBlock?.blocks ?? (params.imagesEnabled && source.imageBlock
                ? [source.imageBlock]
                : parseMarkdownBlockSource(source)),
        });
    }

    flushPendingEnrichedSources();
    return segments;
}

function tryIncrementalStreamingSplit(params: Readonly<{
    renderMarkdown: string;
    original: string;
    position: NormalizedMarkdownSource['sourcePosition'];
    previousSegments: readonly MarkdownRenderSegment[];
    splitEnrichedSourceRanges: boolean;
    imagesEnabled: boolean;
}>): MarkdownRenderSegment[] | null {
    const { renderMarkdown, previousSegments, splitEnrichedSourceRanges, imagesEnabled } = params;
    if (previousSegments.length < 2) return null;
    const prevMeta = readSegmentSplitMetadata(previousSegments);
    if (!prevMeta
        || prevMeta.hasReferenceDefinitions
        || prevMeta.splitEnrichedSourceRanges !== splitEnrichedSourceRanges
        || prevMeta.imagesEnabled !== imagesEnabled) {
        return null;
    }
    if (renderMarkdown.length < prevMeta.renderMarkdown.length
        || !renderMarkdown.startsWith(prevMeta.renderMarkdown)) {
        return null;
    }

    const beforeLastPrev = previousSegments[previousSegments.length - 2]!;
    if (beforeLastPrev.type === 'container-block') return null;

    const { tailStart: splitOffset, previousEnd: beforeLastEnd } = prevMeta;
    if (splitOffset <= 0 || splitOffset > prevMeta.renderMarkdown.length || beforeLastEnd >= splitOffset) {
        return null;
    }
    const separator = renderMarkdown.slice(beforeLastEnd, splitOffset);
    const hasCleanBoundary = beforeLastPrev.type === 'special-block'
        ? separator.includes('\n')
        : /\n\r?\n/.test(separator);
    if (!hasCleanBoundary) return null;

    const tailMarkdown = renderMarkdown.slice(splitOffset);
    if (TAIL_CONTINUATION_START_PATTERN.test(tailMarkdown)
        || LINK_REFERENCE_DEFINITION_PATTERN.test(tailMarkdown)) {
        return null;
    }

    const tailBlockSources = splitMarkdownIntoBlockSources(tailMarkdown);
    if (tailBlockSources.some((source) => source.referenceDefinitions.length > 0)) {
        return null;
    }

    const lineOffset = prevMeta.tailLine - 1;
    const tailLocated = locateSources(tailMarkdown, tailBlockSources).map((source) => ({
        ...source,
        sourceStart: source.sourceStart + splitOffset,
        sourceRange: {
            startLine: source.sourceRange.startLine + lineOffset,
            endLine: source.sourceRange.endLine + lineOffset,
        },
    }));

    const prefixCount = previousSegments.length - 1;
    const tailDrafts = buildSegmentsFromSources({
        renderMarkdown,
        locatedSources: tailLocated,
        splitEnrichedSourceRanges,
        imagesEnabled,
        previousSegments,
        baseOrdinal: prefixCount,
        previousOffset: prefixCount,
    });
    if (tailDrafts.length === 0) return null;

    // Adjacent enriched segments merge when splitEnrichedSourceRanges is off: fall back to a full parse if
    // the new tail begins as enriched prose right after an enriched prefix segment.
    if (!splitEnrichedSourceRanges
        && beforeLastPrev.type === 'enriched-markdown'
        && tailDrafts[0]!.type === 'enriched-markdown') {
        return null;
    }

    const tailSegments = tailDrafts.map((segment, index) => ({
        ...restoreSegmentSource(segment, params.original, params.position, splitOffset),
        first: false,
        last: index === tailDrafts.length - 1,
    } as MarkdownRenderSegment));
    const result = [...previousSegments.slice(0, prefixCount), ...tailSegments];
    const tail = tailDrafts.at(-1)!;
    const previous = tailDrafts.at(-2);
    recordSegmentSplitMetadata(result, {
        renderMarkdown,
        hasReferenceDefinitions: false,
        tailStart: tail.sourceStart,
        tailLine: tail.sourceRange.startLine,
        previousEnd: previous ? previous.sourceStart + previous.sourceLength : beforeLastEnd,
        splitEnrichedSourceRanges,
        imagesEnabled,
    });
    return result;
}

export function splitMarkdownRenderSegments(params: Readonly<{
    markdown: string;
    streamingMode: 'static' | 'streaming';
    streamingRepair?: 'sync' | 'prepared';
    splitEnrichedSourceRanges?: boolean;
    imagesEnabled?: boolean;
    previousSegments?: readonly MarkdownRenderSegment[];
}>): MarkdownRenderSegment[] {
    const splitEnrichedSourceRanges = params.splitEnrichedSourceRanges === true;
    const imagesEnabled = Boolean(params.imagesEnabled);
    if (params.streamingMode === 'static' && !splitEnrichedSourceRanges && !imagesEnabled) {
        const cached = readStaticSegmentCache(params.markdown);
        if (cached) return cached;
    }

    const repairedMarkdown = params.streamingMode === 'streaming' && params.streamingRepair !== 'prepared'
        ? preprocessStreamingMarkdown(params.markdown)
        : params.markdown;
    const { markdown: renderMarkdown, sourcePosition } = normalizeLooseListContinuations(repairedMarkdown, true);

    if (params.streamingMode === 'streaming' && params.previousSegments) {
        const incremental = tryIncrementalStreamingSplit({
            renderMarkdown,
            original: repairedMarkdown,
            position: sourcePosition,
            previousSegments: params.previousSegments,
            splitEnrichedSourceRanges,
            imagesEnabled,
        });
        if (incremental) return incremental;
    }

    const blockSources = splitMarkdownIntoBlockSources(renderMarkdown);
    const hasReferenceDefinitions = blockSources.some((source) => source.referenceDefinitions.length > 0);
    const locatedSources = locateSources(renderMarkdown, blockSources);
    const segments = buildSegmentsFromSources({
        renderMarkdown,
        locatedSources,
        splitEnrichedSourceRanges,
        imagesEnabled,
        previousSegments: params.previousSegments,
        baseOrdinal: 0,
        previousOffset: 0,
    });

    const result = segments.map((segment, index) => ({
        ...restoreSegmentSource(segment, repairedMarkdown, sourcePosition, 0),
        first: index === 0,
        last: index === segments.length - 1,
    } as MarkdownRenderSegment));
    const tail = segments.at(-1);
    if (params.streamingMode === 'streaming' && tail) {
        const previous = segments.at(-2);
        recordSegmentSplitMetadata(result, {
            renderMarkdown,
            hasReferenceDefinitions,
            tailStart: tail.sourceStart,
            tailLine: tail.sourceRange.startLine,
            previousEnd: previous ? previous.sourceStart + previous.sourceLength : 0,
            splitEnrichedSourceRanges,
            imagesEnabled,
        });
    }
    if (params.streamingMode === 'static' && !splitEnrichedSourceRanges && !imagesEnabled) {
        writeStaticSegmentCache(params.markdown, result);
    }
    return result;
}
