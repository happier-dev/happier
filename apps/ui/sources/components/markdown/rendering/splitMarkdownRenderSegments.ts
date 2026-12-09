import { parseMarkdownBlockSource } from '../streaming/parseMarkdownBlockSource';
import { readMarkdownOption } from '../parseMarkdownBlock';
import { preprocessStreamingMarkdown } from '../streaming/preprocessStreamingMarkdown';
import {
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
import { normalizeLooseListContinuations } from './normalizeLooseListContinuations';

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
        || source.blockType === 'Table' || source.source.trimStart().startsWith('<options>')
        || (source.source.includes('<option>') && source.source.split('\n').some((line) => readMarkdownOption(line) !== null));
}

function withReferenceDefinitions(markdown: string, definitions: string): string {
    return definitions ? `${definitions}\n\n${markdown}` : markdown;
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

function applyFirstLast(segments: readonly DraftMarkdownRenderSegment[]): MarkdownRenderSegment[] {
    return segments.map((segment, index) => ({
        ...segment,
        first: index === 0,
        last: index === segments.length - 1,
    } as MarkdownRenderSegment));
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
        renderMarkdown: withReferenceDefinitions(source.source, source.referenceDefinitions),
    };
}

type SegmentSplitMetadata = Readonly<{
    renderMarkdown: string;
    hasReferenceDefinitions: boolean;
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
            renderMarkdown: withReferenceDefinitions(group.markdown, group.sources[0]?.referenceDefinitions ?? ''),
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

    const lastPrev = previousSegments[previousSegments.length - 1]!;
    const beforeLastPrev = previousSegments[previousSegments.length - 2]!;
    if (beforeLastPrev.type === 'container-block') return null;

    const splitOffset = lastPrev.sourceStart;
    const beforeLastEnd = beforeLastPrev.sourceStart + beforeLastPrev.sourceLength;
    if (splitOffset <= 0 || splitOffset > prevMeta.renderMarkdown.length || beforeLastEnd >= splitOffset) {
        return null;
    }
    const separator = renderMarkdown.slice(beforeLastEnd, splitOffset);
    const hasCleanBoundary = beforeLastPrev.type === 'special-block'
        ? separator.includes('\n')
        : separator.includes('\n\n');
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

    const lineOffset = lastPrev.sourceRange.startLine - 1;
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
        ...segment,
        first: false,
        last: index === tailDrafts.length - 1,
    } as MarkdownRenderSegment));
    const result = [...previousSegments.slice(0, prefixCount), ...tailSegments];
    recordSegmentSplitMetadata(result, {
        renderMarkdown,
        hasReferenceDefinitions: false,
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
    const renderMarkdown = normalizeLooseListContinuations(repairedMarkdown);

    if (params.streamingMode === 'streaming' && params.previousSegments) {
        const incremental = tryIncrementalStreamingSplit({
            renderMarkdown,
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

    const result = applyFirstLast(segments);
    if (params.streamingMode === 'streaming') {
        recordSegmentSplitMetadata(result, {
            renderMarkdown,
            hasReferenceDefinitions,
            splitEnrichedSourceRanges,
            imagesEnabled,
        });
    }
    if (params.streamingMode === 'static' && !splitEnrichedSourceRanges && !imagesEnabled) {
        writeStaticSegmentCache(params.markdown, result);
    }
    return result;
}
