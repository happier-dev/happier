import {
    orientTranscriptListItems,
    type TranscriptListOrientation,
} from '@/components/sessions/transcript/listOrientation';
import type { SessionMessagesTailBoundary } from '@/sync/runtime/sessionMessagesTailDiscontinuity';
import type { TranscriptLiveTailAnchorReason } from '@/components/sessions/transcript/viewport/lifecycle/transcriptRowClassification';
import { resolveTranscriptTargetWindowHostFacts } from './useTranscriptTargetWindowHostAdapter';
import type {
    TranscriptTargetWindowDisplayItem,
    TranscriptTargetWindowState,
    TranscriptWindowGapDescriptor,
} from './transcriptTargetWindowTypes';

type RenderWindowSegmentableItem = TranscriptTargetWindowDisplayItem & {
    kind: string;
    childSessionId?: string;
    messageId?: string;
    toolMessageIds?: readonly string[];
    turn?: {
        userMessageId?: string | null;
        content: readonly (
            | { kind: 'message'; messageId: string }
            | { kind: 'tool_calls'; toolMessageIds: readonly string[] }
            | { kind: string }
        )[];
    };
};

export type TranscriptRendererDataTarget =
    | Readonly<{
        kind: 'data';
        index: number;
        itemId: string;
    }>
    | Readonly<{
        kind: 'outside-data';
        fallbackIndex: number | null;
        itemId: string;
        reason: 'projection-window' | 'renderer-edge';
        targetSeq: number | null;
    }>;

export type TranscriptRenderWindowProjection<TItem extends RenderWindowSegmentableItem> = Readonly<{
    canonicalWindowedItems: readonly TItem[];
    displayItems: readonly TItem[];
    indexMap: Readonly<{
        displayIndexToSourceIndex: (displayIndex: number) => number | null;
        renderedToDisplayIndex: (renderedIndex: number) => number | null;
        renderedToSourceIndex: (renderedIndex: number) => number | null;
        renderedToWindowContentIndex: (renderedIndex: number) => number | null;
        resolveRendererTargetForDisplayIndex: (displayIndex: number) => TranscriptRendererDataTarget | null;
        resolveRendererTargetForItemId: (itemId: string) => TranscriptRendererDataTarget | null;
        sourceIndexToDisplayIndex: (sourceIndex: number) => number | null;
        sourceIndexToRenderedIndex: (sourceIndex: number) => number | null;
        windowContentItemCount: number;
    }>;
    listData: readonly TItem[];
    liveTailAnchor: Readonly<{ messageId: string; reason?: TranscriptLiveTailAnchorReason | null }> | null;
    targetWindow: ReturnType<typeof resolveTranscriptTargetWindowHostFacts<TItem>>;
}>;

export function resolveTranscriptRenderWindowProjection<TItem extends RenderWindowSegmentableItem>(params: Readonly<{
    createWindowGapItem: (gap: TranscriptWindowGapDescriptor) => TItem;
    isSeqLoaded?: (seq: number) => boolean;
    isSeqRangeLoaded?: (fromInclusive: number, toInclusive: number) => boolean;
    items: readonly TItem[];
    listOrientation: TranscriptListOrientation;
    resolveSeq?: (item: TItem) => number | null | undefined;
    resolveLiveTailAnchor?: (items: readonly TItem[]) => Readonly<{ messageId: string; reason?: TranscriptLiveTailAnchorReason | null }> | null;
    sessionId: string;
    tailContiguousBoundary?: SessionMessagesTailBoundary | null;
    resolveMessageIds?: (item: TItem) => readonly string[];
    targetWindowState: TranscriptTargetWindowState;
}>): TranscriptRenderWindowProjection<TItem> {
    const targetWindow = resolveTranscriptTargetWindowHostFacts({
        items: params.items,
        isInheritedBoundary: item => item.kind === 'fork-divider' && item.childSessionId === params.sessionId,
        isSeqLoaded: params.isSeqLoaded,
        isSeqRangeLoaded: params.isSeqRangeLoaded,
        resolveSeq: params.resolveSeq,
        tailContiguousBoundary: params.tailContiguousBoundary ?? null,
        resolveMessageIds: params.resolveMessageIds,
        windowState: params.targetWindowState,
    });
    const hasGaps = targetWindow.gaps.older !== null || targetWindow.gaps.newer !== null;
    const isUnmodifiedFullList = !hasGaps && targetWindow.items === params.items;
    const canonicalWindowedItems = isUnmodifiedFullList
        ? params.items
        : [
            ...(targetWindow.gaps.older ? [params.createWindowGapItem(targetWindow.gaps.older)] : []),
            ...targetWindow.items,
            ...(targetWindow.gaps.newer ? [params.createWindowGapItem(targetWindow.gaps.newer)] : []),
        ];
    const displayItems = orientTranscriptListItems(canonicalWindowedItems, params.listOrientation);
    const liveTailAnchor = params.resolveLiveTailAnchor?.(canonicalWindowedItems) ?? null;

    // Legend owns one chronological recycler data projection: the rendered list IS the
    // display projection (the FlashList-era hot/cold carve is gone).
    const listData = displayItems;
    const outsideDataFallbackIndex = listData.length <= 0
        ? null
        : params.listOrientation === 'inverted'
            ? 0
            : listData.length - 1;

    if (isUnmodifiedFullList) {
        const count = params.items.length;
        const isInverted = params.listOrientation === 'inverted' && count > 1;
        let lazySourceIndexById: Map<string, number> | null = null;
        let lazyRenderedIndexById: Map<string, number> | null = null;
        const ensureIdIndices = () => {
            if (!lazySourceIndexById) {
                lazySourceIndexById = buildSourceIndexById(params.items);
                lazyRenderedIndexById = isInverted
                    ? buildSourceIndexById(listData)
                    : lazySourceIndexById;
            }
        };
        const mapFullIndex = (index: number): number | null => {
            if (!Number.isInteger(index) || index < 0 || index >= count) return null;
            return isInverted ? count - 1 - index : index;
        };
        const resolveRendererTargetForItemId = (itemId: string): TranscriptRendererDataTarget | null => {
            ensureIdIndices();
            if (!lazySourceIndexById!.has(itemId)) return null;
            const renderedIndex = lazyRenderedIndexById!.get(itemId);
            if (renderedIndex !== undefined) {
                return { kind: 'data', index: renderedIndex, itemId };
            }
            const sourceItem = params.items[lazySourceIndexById!.get(itemId)!]!;
            const rawTargetSeq = params.resolveSeq ? params.resolveSeq(sourceItem) : sourceItem.seq;
            const targetSeq = typeof rawTargetSeq === 'number' && Number.isFinite(rawTargetSeq) && rawTargetSeq >= 0
                ? Math.trunc(rawTargetSeq)
                : null;
            return {
                kind: 'outside-data',
                fallbackIndex: outsideDataFallbackIndex,
                itemId,
                reason: 'projection-window',
                targetSeq,
            };
        };

        return {
            canonicalWindowedItems,
            displayItems,
            indexMap: {
                displayIndexToSourceIndex: mapFullIndex,
                renderedToDisplayIndex: (renderedIndex) => (
                    Number.isInteger(renderedIndex) && renderedIndex >= 0 && renderedIndex < count ? renderedIndex : null
                ),
                renderedToSourceIndex: mapFullIndex,
                renderedToWindowContentIndex: mapFullIndex,
                resolveRendererTargetForDisplayIndex: (displayIndex) => {
                    const normalized = Number.isInteger(displayIndex) ? displayIndex : -1;
                    const item = normalized >= 0 ? displayItems[normalized] : undefined;
                    if (!item) return null;
                    if (!lazySourceIndexById) {
                        return { kind: 'data', index: normalized, itemId: item.id };
                    }
                    return resolveRendererTargetForItemId(item.id);
                },
                resolveRendererTargetForItemId,
                sourceIndexToDisplayIndex: mapFullIndex,
                sourceIndexToRenderedIndex: mapFullIndex,
                windowContentItemCount: count,
            },
            listData,
            liveTailAnchor,
            targetWindow,
        };
    }

    const sourceIndexById = buildSourceIndexById(params.items);
    const displaySourceIndices = displayItems.map((item) => sourceIndexById.get(item.id) ?? null);
    const windowContentIndexById = new Map<string, number>();
    targetWindow.items.forEach((item, index) => {
        if (!windowContentIndexById.has(item.id)) windowContentIndexById.set(item.id, index);
    });
    const renderedWindowContentIndices = listData.map((item) => windowContentIndexById.get(item.id) ?? null);
    const sourceToDisplayIndex = new Map<number, number>();
    displaySourceIndices.forEach((sourceIndex, displayIndex) => {
        if (sourceIndex !== null && !sourceToDisplayIndex.has(sourceIndex)) {
            sourceToDisplayIndex.set(sourceIndex, displayIndex);
        }
    });
    const renderedIndexById = new Map<string, number>();
    listData.forEach((item, renderedIndex) => {
        if (!renderedIndexById.has(item.id)) renderedIndexById.set(item.id, renderedIndex);
    });
    const resolveRendererTargetForItemId = (itemId: string): TranscriptRendererDataTarget | null => {
        const sourceIndex = sourceIndexById.get(itemId);
        // Synthetic projection rows own geometry only. They are never eligible
        // as restore, anchor, or navigation targets.
        if (sourceIndex === undefined) return null;
        const sourceItem = params.items[sourceIndex]!;
        const renderedIndex = renderedIndexById.get(itemId);
        if (renderedIndex !== undefined) {
            return { kind: 'data', index: renderedIndex, itemId };
        }
        const rawTargetSeq = params.resolveSeq ? params.resolveSeq(sourceItem) : sourceItem.seq;
        const targetSeq = typeof rawTargetSeq === 'number' && Number.isFinite(rawTargetSeq) && rawTargetSeq >= 0
            ? Math.trunc(rawTargetSeq)
            : null;
        return {
            kind: 'outside-data',
            fallbackIndex: outsideDataFallbackIndex,
            itemId,
            reason: 'projection-window',
            targetSeq,
        };
    };

    return {
        canonicalWindowedItems,
        displayItems,
        indexMap: {
            displayIndexToSourceIndex: (displayIndex) => readIndex(displaySourceIndices, displayIndex),
            renderedToDisplayIndex: (renderedIndex) => {
                const sourceIndex = readIndex(displaySourceIndices, renderedIndex);
                return sourceIndex === null ? null : sourceToDisplayIndex.get(sourceIndex) ?? null;
            },
            renderedToSourceIndex: (renderedIndex) => readIndex(displaySourceIndices, renderedIndex),
            renderedToWindowContentIndex: (renderedIndex) => readIndex(renderedWindowContentIndices, renderedIndex),
            resolveRendererTargetForDisplayIndex: (displayIndex) => {
                const normalized = Number.isInteger(displayIndex) ? displayIndex : -1;
                const item = normalized >= 0 ? displayItems[normalized] : undefined;
                return item ? resolveRendererTargetForItemId(item.id) : null;
            },
            resolveRendererTargetForItemId,
            sourceIndexToDisplayIndex: (sourceIndex) => sourceToDisplayIndex.get(sourceIndex) ?? null,
            sourceIndexToRenderedIndex: (sourceIndex) => sourceToDisplayIndex.get(sourceIndex) ?? null,
            windowContentItemCount: targetWindow.items.length,
        },
        listData,
        liveTailAnchor,
        targetWindow,
    };
}

function buildSourceIndexById<TItem extends { id: string }>(items: readonly TItem[]): Map<string, number> {
    const byId = new Map<string, number>();
    for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        if (item && !byId.has(item.id)) byId.set(item.id, index);
    }
    return byId;
}

function readIndex(indices: readonly (number | null)[], index: number): number | null {
    const normalized = Number.isInteger(index) ? index : -1;
    if (normalized < 0 || normalized >= indices.length) return null;
    return indices[normalized] ?? null;
}
