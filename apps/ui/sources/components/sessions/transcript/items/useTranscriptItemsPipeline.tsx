import { groupAdjacentAnswerLetters, groupAdjacentThinkingRows } from '@/components/sessions/transcript/thinking/thinkingGroupRows';
import * as React from 'react';

import type { Message, ToolCallMessage } from "@happier-dev/session-core/messages";
import { getStorage } from '@/sync/domains/state/storage';
import type { SessionViewportAnchorSnapshot } from '@/sync/sync';
import type { TranscriptListOrientation } from '@/components/sessions/transcript/listOrientation';
import type { ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';
import { buildTranscriptTurnUnits } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurnUnits';
import { useUnistyles } from 'react-native-unistyles';
import { buildTranscriptFoldBodyHeaders, buildTranscriptRunRowTrailingGaps } from '@/components/sessions/transcript/rowHost/transcriptRowRhythm';
import { resolveTranscriptRhythmLayout, resolveTranscriptRunPitchPx } from '@/components/sessions/transcript/messageActions/messageActionNeighbourGap';
import { useQuietWorkflowTurnIds } from './useQuietWorkflowTurnIds';
import { resolveTranscriptToolCallsCollapsedPreviewCount } from '@/sync/domains/settings/transcriptToolCallsCollapsedPreviewCount';
import { shouldAutoExpandToolCallsGroupForShortTranscript } from '@/components/sessions/transcript/toolCalls/resolveToolCallsGroupAutoExpandPolicy';
import {
    useTranscriptJumpTargetWindowActiveBridge,
    useTranscriptJumpWindowFacts,
} from '@/components/sessions/transcript/viewport/jump/host/useTranscriptJumpHost';
import {
    resolveTranscriptRenderWindowProjection,
    type TranscriptRendererDataTarget,
    type TranscriptRenderWindowProjection,
} from '@/components/sessions/transcript/viewport/window/resolveTranscriptRenderWindowProjection';
import type { TranscriptTargetWindowState } from '@/components/sessions/transcript/viewport/window/transcriptTargetWindowTypes';
import { createTranscriptWindowGapItem } from '@/components/sessions/transcript/viewport/window/transcriptWindowGapItem';
import {
    resolveTranscriptLiveTailAnchor,
    collectTranscriptNavigationMessageIdsForItem,
} from '@/components/sessions/transcript/viewport/lifecycle/transcriptRowClassification';
import type { SessionMessagesTailBoundary } from '@/sync/runtime/sessionMessagesTailDiscontinuity';
import {
    buildTranscriptRowShellSignature,
    withRunRowTrailingGap,
    resolveTranscriptItemActiveThinkingMessageId,
    resolveTranscriptRowItemType,
} from '@/components/sessions/transcript/measurement/transcriptRowShellSignature';
import {
    normalizeRestoreAnchorIdentity,
} from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreAnchorUtilities';
import {
    resolveTranscriptViewportAnchorDescriptor,
    resolveTranscriptViewportAnchorIndex,
} from '@/components/sessions/transcript/viewport/entryRestore/transcriptViewportAnchorResolution';
import type {
    EntryRestoreOwnerAnchor,
} from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreOwner';
import type {
    TranscriptViewportAnchorIdentity,
} from '@/components/sessions/transcript/viewport/transcriptViewportTypes';
import {
    recordStreamingVisibleUpdateForSessionUiTelemetry,
} from '@/sync/runtime/performance/sessionUiTelemetry';
import {
    useEnrichedMarkdownRuntimeStatus,
} from '@/components/markdown/enriched/preloadEnrichedMarkdownRuntime';
import type { SessionOpenLatch } from '@/components/sessions/transcript/viewport/sessionOpen/sessionOpenLatch';
import type { SessionOpenLatchEffect } from '@/components/sessions/transcript/viewport/sessionOpen/types';
import type { EntryRestoreOwner } from '@/components/sessions/transcript/viewport/entryRestore/entryRestoreOwner';
import type { TranscriptRendererEntryPlacementEvent } from '@/components/sessions/transcript/viewport/shell/renderer/types';
import {
    createEntryPresentationKey,
    createEntryPresentationState,
    reduceEntryPresentationState,
    type EntryPresentationPlatform,
} from '@/components/sessions/transcript/viewport/entryRestore/entryPresentation';
import { useCommittedTranscriptProjectionSnapshot } from '@/components/sessions/transcript/items/useCommittedTranscriptProjectionSnapshot';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { placeAnswerResults } from '@/components/sessions/transcript/markers/answerResults';
import { insertTranscriptMarkers, type TranscriptMarkerInputs } from '@/components/sessions/transcript/markers/transcriptMarkers';
import {
    isTranscriptPlanStepActive,
    toolMessageAwaitsApproval,
    type TranscriptPlanSteps,
} from '@/components/sessions/transcript/planSteps/transcriptPlanSteps';
import type {
    TranscriptPlanStepDisclosure,
    TranscriptPlanStepDisclosureFacts,
} from '@/components/sessions/transcript/rowHost/useTranscriptExpansionState';
import type {
    TranscriptPlanStepUnitBuild,
    TranscriptPlanStepUnitItem,
} from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurnUnits';
import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';

const NO_ACTIVE_PLAN_STEP_PIN = Object.freeze({ step: null, sourceIndex: null });

type Ref<T> = { current: T };

export type TranscriptItemsPipelineDeps = Readonly<{
    activeTargetWindowTargetRef: Ref<any>;
    activeThinkingMessageId: string | null;
    canonicalWindowedItemsRef: Ref<readonly ChatTranscriptListItem[]>;
    committedMessagesCount: number;
    ownerAccountId?: string;
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    toolCalls?: TranscriptToolCalls;
    shownToolStepsTurnIds?: ReadonlySet<string>;
    hasPendingToolApproval?: (message: Message) => boolean;
    forkMessageMetadataById: Readonly<Record<string, { originSessionId: string; isReadOnlyContext: boolean }>> | null;
    getMessageById?: (messageId: string) => Message | null;
    getMessageRevisionById?: (messageId: string) => number | null;
    groupingMode: string;
    isLoaded: boolean;
    items: ChatTranscriptListItem[];
    jumpToSeq?: number | null;
    itemsRef: Ref<readonly ChatTranscriptListItem[]>;
    latestCommittedActivityKey: string | null;
    listDataRef: Ref<readonly ChatTranscriptListItem[]>;
    listOrientation: TranscriptListOrientation;
    messagesById: Readonly<Record<string, Message>>;
    preDecompositionItemsRef: Ref<ChatTranscriptListItem[]>;
    renderWindowIndexMapRef: Ref<TranscriptRenderWindowProjection<ChatTranscriptListItem>['indexMap'] | null>;
    /**
     * Host-supplied from `useSuggestedRepliesAnsweredResolver`: answered suggested replies collapse
     * without a content write, so offscreen rows need it in their height signature.
     */
    resolveSuggestedRepliesAnswered: (message: Message) => boolean;
    resolveThinkingExpanded: (messageId: string) => boolean;
    groupThinking?: boolean;
    findActive?: boolean;
    rollbackActionsByMessageId?: Readonly<Record<string, unknown>>;
    /** An inline thought folded to its one line joins its run (`transcriptRowRhythm.ts`). */
    resolveThinkingFolded?: (messageId: string) => boolean;
    rowFontScaleKey: string;
    rowWidthBucket: string;
    sessionActive: boolean;
    sessionId: string;
    sessionThinking: boolean;
    sessionWorking: boolean;
    tailContiguousBoundary?: SessionMessagesTailBoundary | null;
    targetWindowActiveRef: Ref<boolean>;
    targetWindowState?: TranscriptTargetWindowState;
    transcriptToolCallsCollapsedPreviewCountSetting: unknown;
    showToolCalls?: boolean;
    /** Tool rows paint one-line timeline rows (the activity feed) rather than cards, so they join a run. */
    toolRowsAreRuns: boolean;
    /** The "New" divider's captured read cursor and the settled turns' ends, placed between rows. */
    transcriptMarkers: TranscriptMarkerInputs;
    /** The Session's started plan steps, drawn as fold rows in `by_plan_step` turns. */
    planSteps?: TranscriptPlanSteps | null;
    resolvePlanStepDisclosure?: (stepId: string, facts: TranscriptPlanStepDisclosureFacts) => TranscriptPlanStepDisclosure;
}>;

export function useTranscriptItemsPipeline(deps: TranscriptItemsPipelineDeps) {
    const {
        activeTargetWindowTargetRef,
        activeThinkingMessageId,
        canonicalWindowedItemsRef,
        committedMessagesCount,
        expandedToolCallsAnchorMessageIds,
        forkMessageMetadataById,
        getMessageById: getMessageByIdOverride,
        getMessageRevisionById: getMessageRevisionByIdOverride,
        groupingMode,
        isLoaded,
        items,
        itemsRef,
        jumpToSeq,
        latestCommittedActivityKey,
        listDataRef,
        listOrientation,
        messagesById,
        preDecompositionItemsRef,
        renderWindowIndexMapRef,
        resolveSuggestedRepliesAnswered,
        resolveThinkingExpanded,
        resolveThinkingFolded,
        rowFontScaleKey,
        rowWidthBucket,
        sessionActive,
        sessionId,
        sessionThinking,
        sessionWorking,
        tailContiguousBoundary,
        targetWindowActiveRef,
        targetWindowState,
        transcriptToolCallsCollapsedPreviewCountSetting,
        showToolCalls,
        toolRowsAreRuns,
        transcriptMarkers,
        planSteps,
        resolvePlanStepDisclosure,
    } = deps;
    const { newDividerAfterSeq, newDividerThroughSeq, viewerScope, turnEnds, latestNonRenderableSeq, creationReady } = transcriptMarkers;

    const getTurnMessageById = React.useCallback((messageId: string): Message | null => {
        if (getMessageByIdOverride) return getMessageByIdOverride(messageId);
        const forkAwareMessage = messagesById[messageId];
        if (forkAwareMessage) return forkAwareMessage;
        const state = getStorage().getState();
        const session = state?.sessionMessages?.[sessionId];
        return session?.messagesById?.[messageId] ?? session?.messagesMap?.[messageId] ?? null;
    }, [getMessageByIdOverride, messagesById, sessionId]);

    const getTurnMessageRevisionById = React.useCallback((messageId: string): number | null => {
        if (getMessageRevisionByIdOverride) return getMessageRevisionByIdOverride(messageId);
        const state = getStorage().getState();
        const originSessionId = forkMessageMetadataById?.[messageId]?.originSessionId ?? sessionId;
        const revision = state?.sessionMessages?.[originSessionId]?.messageRevisionsById?.[messageId];
        return typeof revision === 'number' && Number.isFinite(revision) ? Math.trunc(revision) : null;
    }, [forkMessageMetadataById, getMessageRevisionByIdOverride, sessionId]);

    const resolveToolCallMessagesForIds = React.useCallback((toolMessageIds: readonly string[]): ToolCallMessage[] => {
        const toolMessages: ToolCallMessage[] = [];
        for (const toolMessageId of toolMessageIds) {
            const message = getTurnMessageById(toolMessageId);
            if (message?.kind === 'tool-call') toolMessages.push(message);
        }
        return toolMessages;
    }, [getTurnMessageById]);

    const jumpWindowFacts = useTranscriptJumpWindowFacts({
        forkMessageMetadataById,
        getMessageById: getTurnMessageById,
        messagesById,
        sessionId,
    });
    const { isSeqRangeLoaded } = jumpWindowFacts;
    const findActive = deps.findActive === true;
    const quietWorkflowTurnIds = useQuietWorkflowTurnIds(items, getTurnMessageById, { findActive, jumpToSeq });
    const hasPendingToolApproval = React.useMemo(() => {
        const matches = deps.hasPendingToolApproval;
        if (!matches) return undefined;
        return (messageId: string, getMessageById: (messageId: string) => Message | null) => {
            const message = getMessageById(messageId);
            return message !== null && matches(message);
        };
    }, [deps.hasPendingToolApproval]);
    // Plan steps: the turn still running shows its steps' durations; each step's default disclosure reads its own
    // facts (still active, rows unread at the open, a call waiting for approval) through the expansion owner.
    const runningTurnId = React.useMemo(() => {
        if (!sessionWorking) return null;
        for (let index = items.length - 1; index >= 0; index -= 1) {
            const item = items[index]!;
            if (item.kind === 'turn') return item.id;
        }
        return null;
    }, [items, sessionWorking]);
    const planStepUnits = React.useMemo<TranscriptPlanStepUnitBuild | null>(() => {
        if (!planSteps || !resolvePlanStepDisclosure) return null;
        const isUnread = (messageId: string) => {
            if (newDividerAfterSeq === null) return false;
            const seq = getTurnMessageById(messageId)?.seq;
            return typeof seq === 'number' && seq > newDividerAfterSeq
                && (newDividerThroughSeq == null || seq <= newDividerThroughSeq);
        };
        return {
            steps: planSteps,
            runningTurnId,
            resolveDisclosure: ({ step, memberMessageIds, toolMessageIds }) => resolvePlanStepDisclosure(step.id, {
                active: isTranscriptPlanStepActive(step),
                holdsUnread: memberMessageIds.some(isUnread),
                awaitsApproval: (hasPendingToolApproval ? memberMessageIds : toolMessageIds).some((messageId) => {
                    const message = getTurnMessageById(messageId);
                    return message?.kind === 'tool-call'
                        && (toolMessageAwaitsApproval(message) || deps.hasPendingToolApproval?.(message) === true);
                }),
            }),
        };
    }, [deps.hasPendingToolApproval, getTurnMessageById, hasPendingToolApproval, newDividerAfterSeq, newDividerThroughSeq, planSteps, resolvePlanStepDisclosure, runningTurnId]);
    // History windows address individual sequences. Group the tail only after markers are placed.
    const groupRows = !findActive && !(targetWindowState ?? jumpWindowFacts.sessionTargetWindowState).isWindowMode;
    const groupThinking = deps.groupThinking === true && groupRows;
    // Turn units are rebuilt on each list change; an unchanged unit keeps its identity, so the list and its
    // cells see only the rows that actually changed.
    const previousDecomposedItemsRef = React.useRef<readonly ChatTranscriptListItem[] | null>(null);
    const decomposedItems = React.useMemo<ChatTranscriptListItem[]>(() => {
        const rebuilt = buildTranscriptTurnUnits({
            // Window gaps are projection output, never turn-decomposition input.
            items: items.filter((item) => item.kind !== 'transcript-window-gap'),
            getMessageById: getTurnMessageById,
            metadataByMessageId: forkMessageMetadataById ?? undefined,
            isGroupExpanded: (toolMessageIds) => toolMessageIds.some((id) => expandedToolCallsAnchorMessageIds.has(id)),
            collapsedPreviewCount: showToolCalls === false ? 0 : resolveTranscriptToolCallsCollapsedPreviewCount(transcriptToolCallsCollapsedPreviewCountSetting),
            quietWorkflowTurnIds,
            toolCalls: deps.toolCalls,
            shownToolStepsTurnIds: deps.shownToolStepsTurnIds,
            hasPendingToolApproval,
            planSteps: planStepUnits,
        });
        const marked = insertTranscriptMarkers({
            items: rebuilt,
            sessionId,
            getMessageById: getTurnMessageById,
            newDividerAfterSeq,
            newDividerThroughSeq,
            viewerScope,
            turnEnds,
            creationReady,
            latestNonRenderableSeq,
            isSeqRangeLoaded,
        });
        const withResults = placeAnswerResults({ items, rows: marked, getMessageById: getTurnMessageById, ownerAccountId: deps.ownerAccountId });
        const withLetters = groupRows ? groupAdjacentAnswerLetters(withResults) : withResults;
        const grouped = groupThinking ? groupAdjacentThinkingRows({
            items: withLetters,
            getMessageById: getTurnMessageById,
            rollbackActionsByMessageId: deps.rollbackActionsByMessageId,
        }) : withLetters;
        const retained = retainKeyedRows(previousDecomposedItemsRef.current, grouped, (item) => item.id, { freeze: false });
        previousDecomposedItemsRef.current = retained;
        return retained as ChatTranscriptListItem[];
    }, [
        groupRows,
        groupThinking,
        deps.ownerAccountId,
        deps.rollbackActionsByMessageId,
        deps.toolCalls,
        deps.shownToolStepsTurnIds,
        expandedToolCallsAnchorMessageIds,
        forkMessageMetadataById,
        getTurnMessageById,
        hasPendingToolApproval,
        isSeqRangeLoaded,
        items,
        latestNonRenderableSeq,
        quietWorkflowTurnIds,
        sessionId,
        transcriptToolCallsCollapsedPreviewCountSetting,
        showToolCalls,
        newDividerAfterSeq,
        newDividerThroughSeq,
        viewerScope,
        turnEnds,
        creationReady,
        planStepUnits,
    ]);

    const renderWindowProjection = React.useMemo(() => {
        return resolveTranscriptRenderWindowProjection({
            createWindowGapItem: createTranscriptWindowGapItem,
            isSeqLoaded: jumpWindowFacts.isSeqLoaded,
            isSeqRangeLoaded: jumpWindowFacts.isSeqRangeLoaded,
            items: decomposedItems,
            listOrientation,
            resolveSeq: (item) => item.kind === 'transcript-marker'
                ? item.windowAnchorSeq
                : jumpWindowFacts.resolveTargetWindowItemSeq(item),
            sessionId,
            tailContiguousBoundary: tailContiguousBoundary ?? null,
            resolveMessageIds: collectTranscriptNavigationMessageIdsForItem,
            targetWindowState: targetWindowState ?? jumpWindowFacts.sessionTargetWindowState,
        });
    }, [
        decomposedItems,
        jumpWindowFacts,
        listOrientation,
        sessionId,
        tailContiguousBoundary,
        targetWindowState,
    ]);

    const targetWindowHostFacts = renderWindowProjection.targetWindow;
    const targetWindowActive = targetWindowHostFacts.targetWindowActive;
    useTranscriptJumpTargetWindowActiveBridge({
        activeTargetWindowTargetRef,
        targetWindowActive,
        targetWindowActiveRef,
    });
    const canonicalWindowedItems = renderWindowProjection.canonicalWindowedItems;
    const displayItems = renderWindowProjection.displayItems;
    const liveTailAnchor = React.useMemo(() => resolveTranscriptLiveTailAnchor({
        items: canonicalWindowedItems,
        getMessageById: getTurnMessageById,
        thinkingFallbackMessageId: activeThinkingMessageId,
        turnActive: sessionThinking,
        sessionActive,
        latestCommittedActivityKey,
    }), [
        activeThinkingMessageId,
        canonicalWindowedItems,
        getTurnMessageById,
        latestCommittedActivityKey,
        sessionActive,
        sessionThinking,
    ]);
    const listData = renderWindowProjection.listData;
    // The running turn's active step whose header the pin stands in for while it is scrolled away (newest wins).
    const activePlanStepPin = React.useMemo(() => {
        if (!planStepUnits?.runningTurnId) return NO_ACTIVE_PLAN_STEP_PIN;
        let step: TranscriptPlanStepUnitItem | null = null;
        let sourceIndex = -1;
        for (let index = 0; index < listData.length; index += 1) {
            const item = listData[index]!;
            if (item.kind !== 'transcript-plan-step' || !item.turnRunning || item.status !== 'active') continue;
            if (step === null || (item.seq ?? -1) >= (step.seq ?? -1)) {
                step = item;
                sourceIndex = index;
            }
        }
        return step === null ? NO_ACTIVE_PLAN_STEP_PIN : { step, sourceIndex };
    }, [listData, planStepUnits?.runningTurnId]);
    // The space after each run row depends on the row after it (`transcriptRowRhythm.ts`), so it is decided over
    // the rendered list once, and the row's measured-height signature carries it.
    const { theme: rhythmTheme, rt: rhythmRuntime } = useUnistyles();
    const rhythmLayout = resolveTranscriptRhythmLayout(rhythmRuntime.breakpoint);
    const runPitchPx = resolveTranscriptRunPitchPx(rhythmLayout);
    const rhythmS4 = rhythmTheme.space.s4;
    const rhythmS12 = rhythmTheme.space.s12;
    const rhythmS16 = rhythmTheme.space.s16;
    const runRowTrailingGaps = React.useMemo(() => buildTranscriptRunRowTrailingGaps({
        items: listData,
        orientation: listOrientation,
        getMessageById: getTurnMessageById,
        toolRowsAreRuns,
        isThinkingFolded: resolveThinkingFolded,
        layout: rhythmLayout,
        space: { s4: rhythmS4, s12: rhythmS12, s16: rhythmS16 },
    }), [getTurnMessageById, listData, listOrientation, resolveThinkingFolded, rhythmLayout, rhythmS4, rhythmS12, rhythmS16, toolRowsAreRuns]);
    const resolveRunRowTrailingGapPx = React.useCallback(
        (itemId: string): number | null => runRowTrailingGaps.get(itemId) ?? null,
        [runRowTrailingGaps],
    );
    // The rows an open plan step holds draw indented under its title (`TranscriptFoldBody`), decided over the list once.
    const foldBodyHeaders = React.useMemo(() => buildTranscriptFoldBodyHeaders(listData), [listData]);
    const resolveRowInFoldBody = React.useCallback((itemId: string): boolean => foldBodyHeaders.has(itemId), [foldBodyHeaders]);

    useCommittedTranscriptProjectionSnapshot({
        canonicalWindowedItems,
        canonicalWindowedItemsRef,
        displayItems,
        itemsRef,
        listData,
        listDataRef,
        renderWindowIndexMap: renderWindowProjection.indexMap,
        renderWindowIndexMapRef,
    });
    preDecompositionItemsRef.current = items;
    React.useEffect(() => {
        recordStreamingVisibleUpdateForSessionUiTelemetry({
            sessionId,
            latestMessageId: latestCommittedActivityKey,
            committedMessages: committedMessagesCount,
            transcriptLoaded: isLoaded ? 1 : 0,
            visibleItems: listData.length,
        });
    }, [
        committedMessagesCount,
        isLoaded,
        latestCommittedActivityKey,
        listData.length,
        sessionId,
    ]);

    const resolveCreatedAtForMessageId = React.useCallback((messageId: string): number | null => {
        const state = getStorage().getState();
        const session = state?.sessionMessages?.[sessionId];
        const message = session?.messagesById?.[messageId] ?? session?.messagesMap?.[messageId] ?? null;
        const createdAt = message?.createdAt;
        return typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : null;
    }, [sessionId]);

    const resolveSeqForMessageId = React.useCallback((messageId: string): number | null => {
        const state = getStorage().getState();
        const session = state?.sessionMessages?.[sessionId];
        const message = session?.messagesById?.[messageId] ?? session?.messagesMap?.[messageId] ?? null;
        const seq = message?.seq;
        return typeof seq === 'number' && Number.isFinite(seq) ? Math.trunc(seq) : null;
    }, [sessionId]);

    const resolveRestoreAnchorIdentityFromSourceIndex = React.useCallback((index: number): TranscriptViewportAnchorIdentity | null => {
        if (!Number.isFinite(index)) return null;
        const item = itemsRef.current[Math.max(0, Math.trunc(index))] as ChatTranscriptListItem | undefined;
        return item ? resolveTranscriptViewportAnchorDescriptor(item) : null;
    }, [itemsRef]);

    const resolveRestoreAnchorRendererTargetFromLoadedItems = React.useCallback((
        anchor: TranscriptViewportAnchorIdentity,
    ): TranscriptRendererDataTarget | null => {
        const displayIndex = resolveTranscriptViewportAnchorIndex({
            anchor,
            items: itemsRef.current,
        });
        return displayIndex == null
            ? null
            : renderWindowIndexMapRef.current?.resolveRendererTargetForDisplayIndex(displayIndex) ?? null;
    }, [itemsRef, renderWindowIndexMapRef]);

    const resolveKindForMessageId = React.useCallback((messageId: string): string | null => {
        const state = getStorage().getState();
        const session = state?.sessionMessages?.[sessionId];
        const message = session?.messagesById?.[messageId] ?? session?.messagesMap?.[messageId] ?? null;
        const kind = message?.kind;
        return typeof kind === 'string' ? kind : null;
    }, [sessionId]);

    const keyExtractor = React.useCallback((item: ChatTranscriptListItem) => item.id, []);
    const getItemType = React.useCallback((item: ChatTranscriptListItem): string => (
        resolveTranscriptRowItemType({
            activeThinkingMessageId: resolveTranscriptItemActiveThinkingMessageId(item, activeThinkingMessageId),
            getMessageById: getTurnMessageById,
            item,
        })
    ), [activeThinkingMessageId, getTurnMessageById]);

    const buildRowShellSignature = React.useCallback((item: ChatTranscriptListItem) => withRunRowTrailingGap(
        buildTranscriptRowShellSignature({
            activeThinkingMessageId: resolveTranscriptItemActiveThinkingMessageId(item, activeThinkingMessageId),
            expandedToolCallsAnchorMessageIds,
            forkMessageMetadataById,
            getMessageById: getTurnMessageById,
            getMessageRevisionById: getTurnMessageRevisionById,
            groupingMode,
            item,
            latestCommittedActivityKey,
            resolveSuggestedRepliesAnswered,
            resolveThinkingExpanded,
            sessionActive,
            widthBucket: rowWidthBucket,
            fontScaleKey: rowFontScaleKey,
        }),
        runRowTrailingGaps.get(item.id),
        foldBodyHeaders.has(item.id),
    ), [
        activeThinkingMessageId,
        expandedToolCallsAnchorMessageIds,
        forkMessageMetadataById,
        getTurnMessageById,
        getTurnMessageRevisionById,
        groupingMode,
        latestCommittedActivityKey,
        resolveSuggestedRepliesAnswered,
        resolveThinkingExpanded,
        rowFontScaleKey,
        rowWidthBucket,
        runRowTrailingGaps,
        foldBodyHeaders,
        sessionActive,
    ]);

    const resolveSeqForViewportAnchor = React.useCallback((anchor: SessionViewportAnchorSnapshot): number | null => {
        const anchorMessageId = typeof anchor.messageId === 'string' && anchor.messageId.length > 0
            ? anchor.messageId
            : null;
        const messageSeq = anchorMessageId ? resolveSeqForMessageId(anchorMessageId) : null;
        const normalizeSeq = (value: unknown): number | null => {
            if (typeof value !== 'number' || !Number.isFinite(value)) return null;
            const seq = Math.trunc(value);
            return seq > 0 ? seq : null;
        };
        return normalizeSeq(messageSeq) ?? normalizeSeq(anchor.seq);
    }, [resolveSeqForMessageId]);

    const resolveViewportItemSeqs = React.useCallback((item: ChatTranscriptListItem): number[] => {
        const seqs: number[] = [];
        const addSeq = (seq: number | null | undefined) => {
            if (typeof seq === 'number' && Number.isFinite(seq)) seqs.push(Math.trunc(seq));
        };
        if (item.kind === 'message') {
            addSeq(item.seq ?? resolveSeqForMessageId(item.messageId));
            return seqs;
        }
        if (item.kind === 'tool-calls-group') {
            for (const toolMessageId of item.toolMessageIds) {
                addSeq(resolveSeqForMessageId(toolMessageId));
            }
            return seqs;
        }
        if (item.kind === 'tool-group-tool') {
            addSeq(item.seq ?? resolveSeqForMessageId(item.toolMessageId));
            return seqs;
        }
        if (item.kind === 'turn') {
            if (item.turn.userMessageId) {
                addSeq(resolveSeqForMessageId(item.turn.userMessageId));
            }
            for (const content of item.turn.content) {
                if (content.kind === 'message') {
                    addSeq(resolveSeqForMessageId(content.messageId));
                } else if (content.kind === 'tool_calls') {
                    for (const toolMessageId of content.toolMessageIds) {
                        addSeq(resolveSeqForMessageId(toolMessageId));
                    }
                }
            }
        }
        return seqs;
    }, [resolveSeqForMessageId]);

    const resolveNearestSurvivingViewportAnchorIndexFromItems = React.useCallback((
        anchor: SessionViewportAnchorSnapshot,
        sourceItems: readonly ChatTranscriptListItem[],
    ): number | null => {
        const anchorSeq = resolveSeqForViewportAnchor(anchor);
        if (anchorSeq == null) return null;
        type AnchorIndexCandidate = { index: number; seq: number };
        let earlier: AnchorIndexCandidate | null = null;
        let later: AnchorIndexCandidate | null = null;
        for (let index = 0; index < sourceItems.length; index += 1) {
            const item = sourceItems[index]!;
            for (const normalizedSeq of resolveViewportItemSeqs(item)) {
                if (normalizedSeq < anchorSeq) {
                    if (!earlier || normalizedSeq > earlier.seq) earlier = { index, seq: normalizedSeq };
                    continue;
                }
                if (normalizedSeq > anchorSeq) {
                    if (!later || normalizedSeq < later.seq) later = { index, seq: normalizedSeq };
                }
            }
        }
        return earlier?.index ?? later?.index ?? null;
    }, [resolveSeqForViewportAnchor, resolveViewportItemSeqs]);

    const resolveNearestSurvivingViewportAnchorIndex = React.useCallback((anchor: SessionViewportAnchorSnapshot): number | null => {
        return resolveNearestSurvivingViewportAnchorIndexFromItems(anchor, listDataRef.current);
    }, [listDataRef, resolveNearestSurvivingViewportAnchorIndexFromItems]);

    const isViewportAnchorSeqLoaded = React.useCallback((anchorSeq: number, sourceItems: readonly ChatTranscriptListItem[]): boolean => {
        const normalizedAnchorSeq = Math.trunc(anchorSeq);
        for (const item of sourceItems) {
            if (resolveViewportItemSeqs(item).some((seq) => seq === normalizedAnchorSeq)) return true;
        }
        return false;
    }, [resolveViewportItemSeqs]);

    const resolveEntryRestoreOwnerAnchor = React.useCallback((
        anchor: SessionViewportAnchorSnapshot,
        resolvedIndex: number | null,
        sourceItems: readonly ChatTranscriptListItem[],
    ): EntryRestoreOwnerAnchor | null => {
        const resolvedItem = resolvedIndex != null
            ? sourceItems[Math.max(0, Math.trunc(resolvedIndex))]
            : undefined;
        const currentIdentity = resolvedItem
            ? resolveTranscriptViewportAnchorDescriptor(resolvedItem)
            : null;
        const fallbackIdentity = normalizeRestoreAnchorIdentity(anchor);
        const identity = currentIdentity ?? fallbackIdentity;
        if (!identity) return null;
        return {
            ...identity,
            capturedAtMs: anchor.capturedAtMs,
            itemOffsetPx: anchor.itemOffsetPx,
            seq: resolveSeqForViewportAnchor(anchor),
        };
    }, [resolveSeqForViewportAnchor]);

    return React.useMemo(() => ({
        activePlanStepPin,
        foldBodyHeaders,
        buildRowShellSignature,
        resolveRunRowTrailingGapPx,
        resolveRowInFoldBody,
        runPitchPx,
        canonicalWindowedItems,
        decomposedItems,
        displayItems,
        getItemType,
        getTurnMessageById,
        getTurnMessageRevisionById,
        isViewportAnchorSeqLoaded,
        keyExtractor,
        listData,
        liveTailAnchor,
        renderWindowProjection,
        resolveCreatedAtForMessageId,
        resolveEntryRestoreOwnerAnchor,
        resolveKindForMessageId,
        resolveNearestSurvivingViewportAnchorIndex,
        resolveNearestSurvivingViewportAnchorIndexFromItems,
        resolveRestoreAnchorIdentityFromSourceIndex,
        resolveRestoreAnchorRendererTargetFromLoadedItems,
        resolveSeqForMessageId,
        resolveSeqForViewportAnchor,
        isJumpSeqLoaded: jumpWindowFacts.isSeqLoaded,
        resolveTargetWindowItemSeq: jumpWindowFacts.resolveTargetWindowItemSeq,
        resolveToolCallMessagesForIds,
        targetWindowActive,
        targetWindowHostFacts,
    }), [
        activePlanStepPin,
        foldBodyHeaders,
        buildRowShellSignature,
        canonicalWindowedItems,
        decomposedItems,
        displayItems,
        getItemType,
        getTurnMessageById,
        getTurnMessageRevisionById,
        isViewportAnchorSeqLoaded,
        keyExtractor,
        listData,
        liveTailAnchor,
        renderWindowProjection,
        resolveCreatedAtForMessageId,
        resolveEntryRestoreOwnerAnchor,
        resolveKindForMessageId,
        resolveNearestSurvivingViewportAnchorIndex,
        resolveNearestSurvivingViewportAnchorIndexFromItems,
        resolveRestoreAnchorIdentityFromSourceIndex,
        resolveRestoreAnchorRendererTargetFromLoadedItems,
        resolveSeqForMessageId,
        resolveRunRowTrailingGapPx,
        resolveRowInFoldBody,
        resolveSeqForViewportAnchor,
        resolveToolCallMessagesForIds,
        runPitchPx,
        targetWindowActive,
        targetWindowHostFacts,
        jumpWindowFacts.isSeqLoaded,
        jumpWindowFacts.resolveTargetWindowItemSeq,
    ]);
}

type ToolCallsGroupExpansionRequest = Readonly<{
    expanded: boolean;
    toolCallsGroupId: string;
    toolMessageIds: readonly string[];
}>;

export type TranscriptToolAutoExpandEffectDeps = Readonly<{
    showToolCalls?: boolean;
    applyToolCallsGroupExpanded: (request: ToolCallsGroupExpansionRequest) => void;
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    hasAutoExpandedToolCallsGroups: (sessionId: string) => boolean;
    isScrollable: () => boolean;
    jumpToSeq: number | null | undefined;
    markAutoExpandedToolCallsGroups: (sessionId: string) => void;
    maxTurnEntriesPerListItem: number;
    preDecompositionItemsRef: Ref<readonly ChatTranscriptListItem[]>;
    sessionId: string;
    transcriptToolCallsCollapsedPreviewCountSetting: unknown;
}>;

export function useTranscriptToolAutoExpandEffect(deps: TranscriptToolAutoExpandEffectDeps): void {
    const {
        applyToolCallsGroupExpanded,
        expandedToolCallsAnchorMessageIds,
        hasAutoExpandedToolCallsGroups,
        isScrollable,
        jumpToSeq,
        markAutoExpandedToolCallsGroups,
        maxTurnEntriesPerListItem,
        preDecompositionItemsRef,
        sessionId,
        transcriptToolCallsCollapsedPreviewCountSetting,
    } = deps;
    const resolveToolCallsCollapsedPreviewCount = React.useCallback((): number => {
        return resolveTranscriptToolCallsCollapsedPreviewCount(transcriptToolCallsCollapsedPreviewCountSetting);
    }, [transcriptToolCallsCollapsedPreviewCountSetting]);
    const tryAutoExpandNewestToolCallsGroup = React.useCallback((): boolean => {
        const previewCount = resolveToolCallsCollapsedPreviewCount();
        const items = preDecompositionItemsRef.current;
        const shouldAutoExpandGroup = (toolMessageIds: readonly string[]): boolean => (
            shouldAutoExpandToolCallsGroupForShortTranscript({
                showToolCalls: deps.showToolCalls,
                toolMessageCount: toolMessageIds.length,
                collapsedPreviewCount: previewCount,
                maxTurnEntriesPerListItem,
            })
        );
        const visitItem = (it: ChatTranscriptListItem | null | undefined): boolean => {
            if (!it) return false;
            if (it.kind === 'tool-calls-group') {
                const toolMessageIds = it.toolMessageIds;
                if (!shouldAutoExpandGroup(toolMessageIds)) return false;
                if (toolMessageIds.some((id) => expandedToolCallsAnchorMessageIds.has(id))) return false;
                applyToolCallsGroupExpanded({ toolCallsGroupId: it.id, toolMessageIds, expanded: true });
                return true;
            }
            if (it.kind === 'turn') {
                const content = it.turn?.content;
                if (!Array.isArray(content) || content.length === 0) return false;
                for (let j = content.length - 1; j >= 0; j -= 1) {
                    const c = content[j];
                    if (c.kind !== 'tool_calls') continue;
                    const toolMessageIds = c.toolMessageIds;
                    if (!shouldAutoExpandGroup(toolMessageIds)) continue;
                    if (toolMessageIds.some((id) => expandedToolCallsAnchorMessageIds.has(id))) continue;
                    applyToolCallsGroupExpanded({ toolCallsGroupId: c.id, toolMessageIds, expanded: true });
                    return true;
                }
            }
            return false;
        };
        for (let i = items.length - 1; i >= 0; i -= 1) {
            if (visitItem(items[i])) return true;
        }
        return false;
    }, [
        applyToolCallsGroupExpanded,
        expandedToolCallsAnchorMessageIds,
        maxTurnEntriesPerListItem,
        preDecompositionItemsRef,
        resolveToolCallsCollapsedPreviewCount,
        deps.showToolCalls,
    ]);

    React.useEffect(() => {
        if (jumpToSeq != null) return;
        if (!sessionId) return;
        if (hasAutoExpandedToolCallsGroups(sessionId)) return;
        if (isScrollable()) return;
        const expanded = tryAutoExpandNewestToolCallsGroup();
        if (!expanded) return;
        markAutoExpandedToolCallsGroups(sessionId);
    });
}

export type TranscriptFirstPaintStateDeps = Readonly<{
    applySessionOpenLatchEffectsRef: Ref<(effects: readonly SessionOpenLatchEffect[]) => void>;
    currentSessionIdRef: Ref<string>;
    entryAnchorForRender: SessionViewportAnchorSnapshot | null;
    entryRestoreOwner: EntryRestoreOwner;
    firstListPaintObserved: boolean;
    initialRichContentPresentationReady?: boolean;
    isLoaded: boolean;
    isWarmKeepAliveInstance: boolean;
    itemCount: number;
    jumpToSeqActive: boolean;
    lastPinOffsetForIntentRef: Ref<number | null>;
    nativeEntryRestorePaintReleased: boolean;
    nativeFirstPaintFallbackReleaseTimeoutRef: Ref<{ sessionId: string; timeoutId: ReturnType<typeof setTimeout> } | null>;
    nativeInitialViewportPendingObservation: boolean;
    nativeMountSettleDeadlineReached: boolean;
    nativeMountSettleStable: boolean;
    nativeViewportPaintObserved: boolean;
    nativeViewportPaintObservedRef: Ref<boolean>;
    onFirstPaintRevealed?: () => void;
    pinThresholdPx: number;
    platformOS: string;
    routeHydrationPending: boolean;
    rendererDataKey: string;
    sessionId: string;
    sessionOpenLatch: SessionOpenLatch;
    transcriptInitialFillBudgetMs: number;
    transcriptMountSettleQuiescentWindowMs: number;
}>;

export function useTranscriptFirstPaintState(deps: TranscriptFirstPaintStateDeps) {
    const {
        applySessionOpenLatchEffectsRef,
        currentSessionIdRef,
        entryAnchorForRender,
        entryRestoreOwner,
        firstListPaintObserved,
        initialRichContentPresentationReady = true,
        isLoaded,
        isWarmKeepAliveInstance,
        itemCount,
        jumpToSeqActive,
        lastPinOffsetForIntentRef,
        nativeEntryRestorePaintReleased,
        nativeFirstPaintFallbackReleaseTimeoutRef,
        nativeInitialViewportPendingObservation,
        nativeMountSettleDeadlineReached,
        nativeMountSettleStable,
        nativeViewportPaintObserved,
        nativeViewportPaintObservedRef,
        pinThresholdPx,
        platformOS,
        routeHydrationPending,
        rendererDataKey,
        sessionId,
        sessionOpenLatch,
        transcriptInitialFillBudgetMs,
        transcriptMountSettleQuiescentWindowMs,
    } = deps;
    const entryPresentationPlatform: EntryPresentationPlatform | null =
        platformOS === 'web'
            ? 'web'
            : platformOS === 'ios' || platformOS === 'android'
                ? 'native'
                : null;
    const entryPresentationKey =
        entryPresentationPlatform != null &&
        !jumpToSeqActive &&
        entryAnchorForRender != null
            ? createEntryPresentationKey({
                platform: entryPresentationPlatform,
                dataKey: rendererDataKey,
            })
            : null;
    const currentEntryPresentationKeyRef = React.useRef(entryPresentationKey);
    currentEntryPresentationKeyRef.current = entryPresentationKey;
    const [entryPresentationState, setEntryPresentationState] = React.useState(
        () => createEntryPresentationState(entryPresentationKey),
    );
    const transitionEntryPresentation = React.useCallback((
        event: Parameters<typeof reduceEntryPresentationState>[1],
    ) => {
        setEntryPresentationState((previous) => {
            const currentKey = currentEntryPresentationKeyRef.current;
            const current = previous.key === currentKey
                ? previous
                : createEntryPresentationState(currentKey);
            return reduceEntryPresentationState(current, event);
        });
    }, []);
    const onEntryPlacementEvent = React.useCallback((
        event: TranscriptRendererEntryPlacementEvent,
    ) => {
        const currentKey = currentEntryPresentationKeyRef.current;
        if (currentKey !== createEntryPresentationKey({
            platform: event.platform,
            dataKey: event.dataKey,
        })) return;
        if (event.type === 'started') {
            transitionEntryPresentation({ type: 'renderer-started' });
            return;
        }
        transitionEntryPresentation({
            type: event.outcome === 'settled'
                ? 'renderer-settled'
                : 'renderer-fallback',
        });
    }, [transitionEntryPresentation]);
    const recordEntryOwnerOutcome = React.useCallback((params: Readonly<{
        outcome: 'confirmed' | 'fallback';
        sessionId: string;
    }>) => {
        const currentKey = currentEntryPresentationKeyRef.current;
        if (
            currentKey == null
            || entryPresentationPlatform == null
            || params.sessionId !== sessionId
            || currentKey !== createEntryPresentationKey({
                platform: entryPresentationPlatform,
                dataKey: rendererDataKey,
            })
        ) return;
        transitionEntryPresentation({
            type: params.outcome === 'confirmed'
                ? 'entry-confirmed'
                : 'entry-fallback',
        });
    }, [entryPresentationPlatform, rendererDataKey, sessionId, transitionEntryPresentation]);
    const effectiveEntryPresentationState =
        entryPresentationState.key === entryPresentationKey
            ? entryPresentationState
            : createEntryPresentationState(entryPresentationKey);
    const showEntryPlacementPlaceholder =
        entryPresentationKey != null &&
        !effectiveEntryPresentationState.released;
    const webMarkdownRuntimeStatus = useEnrichedMarkdownRuntimeStatus();
    const showNativeFirstPaintPlaceholder =
        entryPresentationKey == null &&
        platformOS !== 'web' &&
        sessionOpenLatch.shouldShowNativeFirstPaintPlaceholder({
            firstListPaintObserved,
            hasOpenEntryRestoreTransaction: entryRestoreOwner.hasOpenTransaction(sessionId),
            isLoaded,
            isWarmKeepAliveInstance,
            itemCount,
            jumpToSeqActive,
            lastPinOffsetForIntent: lastPinOffsetForIntentRef.current,
            nativeEntryRestorePaintReleased,
            nativeInitialViewportPendingObservation,
            nativeMountSettleDeadlineReached,
            nativeMountSettleStable,
            nativeViewportPaintObserved,
            pinThresholdPx,
            sessionId,
        });
    const showWebMarkdownRuntimeFirstPaintPlaceholder =
        platformOS === 'web' &&
        isLoaded &&
        itemCount > 0 &&
        webMarkdownRuntimeStatus === 'pending';
    const showWebLegendFirstPaintPlaceholder =
        entryPresentationKey == null &&
        platformOS === 'web' &&
        (!isLoaded || itemCount > 0) &&
        !firstListPaintObserved;
    const showInitialRichContentPresentationPlaceholder =
        platformOS === 'web' &&
        isLoaded &&
        itemCount > 0 &&
        !initialRichContentPresentationReady;
    const routeHydrationCoverPending =
        routeHydrationPending &&
        isLoaded &&
        itemCount > 0;
    // Whether this entry has already had painted rows revealed on screen. Every remaining cover
    // fact above needs `isLoaded`, so on a warm/SWR open they all arm one or more renders AFTER
    // the cached rows painted and this hook uncovered them; without this record they would put
    // the placeholder back over content the reader is looking at. Covering a first paint is a
    // loading state; covering rows the reader is already looking at is a blink, which is the
    // defect the placeholder exists to prevent.
    //
    // The record is written only from a COMMITTED render, so a superseded intermediate render
    // cannot claim a reveal the reader never saw; that is what keeps a native cold open covered
    // while its rows paint at A and the entry placement moves them to B.
    //
    // It is scoped to the session ENTRY, exactly like every other entry fact here: the session id
    // changing drops it, and so does an entry re-arm on an unchanged session id — jump -> return,
    // bottom <-> anchored — through `resetFirstPaintRevealRecordForSessionEntry`, the member this
    // record contributes to the entry-reset family that also clears the native reveal facts. Each
    // drop bumps a generation, so a commit that observed the PREVIOUS entry's reveal cannot write
    // it back after the reset (the entry re-arm runs in a layout effect, ahead of this record's
    // own passive write for that same commit).
    const revealedPaintedContentRef = React.useRef<Readonly<{
        generation: number;
        revealed: boolean;
        sessionId: string;
    }>>({ generation: 0, revealed: false, sessionId });
    if (revealedPaintedContentRef.current.sessionId !== sessionId) {
        revealedPaintedContentRef.current = {
            generation: revealedPaintedContentRef.current.generation + 1,
            revealed: false,
            sessionId,
        };
    }
    const resetFirstPaintRevealRecordForSessionEntry = React.useCallback(() => {
        revealedPaintedContentRef.current = {
            generation: revealedPaintedContentRef.current.generation + 1,
            revealed: false,
            sessionId: revealedPaintedContentRef.current.sessionId,
        };
    }, []);
    const renderedRevealRecordGeneration = revealedPaintedContentRef.current.generation;
    const paintedContentRevealed = revealedPaintedContentRef.current.revealed;
    const showRouteHydrationFirstPaintPlaceholder =
        !paintedContentRevealed && routeHydrationCoverPending;
    const showFirstPaintPlaceholder =
        !paintedContentRevealed &&
        (showNativeFirstPaintPlaceholder ||
            showWebMarkdownRuntimeFirstPaintPlaceholder ||
            showWebLegendFirstPaintPlaceholder ||
            showInitialRichContentPresentationPlaceholder ||
            routeHydrationCoverPending ||
            showEntryPlacementPlaceholder);
    // A reveal only counts once the list has reported its paint and rows exist: that is the
    // evidence the reader can actually see transcript content rather than an empty viewport.
    const revealedPaintedContent =
        !showFirstPaintPlaceholder && firstListPaintObserved && itemCount > 0;
    // Deliberately unconditioned: an entry reset can drop the record while `revealedPaintedContent`
    // and the session id both stay unchanged, and a dependency-gated effect would then never write
    // the new entry's own reveal back. The generation check makes the write belong to the entry the
    // render observed, so a commit superseded by a reset cannot restore a stale reveal.
    React.useEffect(() => {
        if (!revealedPaintedContent) return;
        const record = revealedPaintedContentRef.current;
        if (record.revealed || record.generation !== renderedRevealRecordGeneration) return;
        revealedPaintedContentRef.current = { ...record, revealed: true };
        deps.onFirstPaintRevealed?.();
    });
    const canCloseInitialRichContentDiscovery =
        platformOS === 'web' &&
        isLoaded &&
        itemCount > 0 &&
        firstListPaintObserved &&
        webMarkdownRuntimeStatus !== 'pending' &&
        !routeHydrationPending &&
        !showEntryPlacementPlaceholder;
    const nativeFirstPaintReleasedWithoutListLoad =
        platformOS !== 'web' &&
        (nativeMountSettleStable || nativeMountSettleDeadlineReached);

    React.useEffect(() => {
        if (platformOS === 'web') return;
        if (!isLoaded) return;
        if (itemCount <= 0) return;
        if (nativeViewportPaintObservedRef.current) return;
        if (nativeFirstPaintFallbackReleaseTimeoutRef.current?.sessionId === sessionId) return;
        const timeoutMs =
            transcriptInitialFillBudgetMs +
            transcriptMountSettleQuiescentWindowMs * 2 +
            1;
        const handle = {
            sessionId,
            timeoutId: null as unknown as ReturnType<typeof setTimeout>,
        };
        handle.timeoutId = setTimeout(() => {
            if (nativeFirstPaintFallbackReleaseTimeoutRef.current !== handle) return;
            nativeFirstPaintFallbackReleaseTimeoutRef.current = null;
            if (currentSessionIdRef.current !== handle.sessionId) return;
            if (nativeViewportPaintObservedRef.current) return;
            const decision = sessionOpenLatch.onNativeFirstPaintFallbackDeadline({
                nativeViewportPaintObserved: nativeViewportPaintObservedRef.current,
                nowMs: Date.now(),
                sessionId: handle.sessionId,
            });
            applySessionOpenLatchEffectsRef.current(decision.effects);
        }, timeoutMs);
        nativeFirstPaintFallbackReleaseTimeoutRef.current = handle;
    }, [
        applySessionOpenLatchEffectsRef,
        currentSessionIdRef,
        isLoaded,
        itemCount,
        nativeFirstPaintFallbackReleaseTimeoutRef,
        nativeViewportPaintObservedRef,
        platformOS,
        sessionId,
        sessionOpenLatch,
        transcriptInitialFillBudgetMs,
        transcriptMountSettleQuiescentWindowMs,
    ]);

    return {
        canCloseInitialRichContentDiscovery,
        nativeFirstPaintReleasedWithoutListLoad,
        onEntryPlacementEvent,
        recordEntryOwnerOutcome,
        resetFirstPaintRevealRecordForSessionEntry,
        showFirstPaintPlaceholder,
        showRouteHydrationFirstPaintPlaceholder,
    };
}
