import * as React from 'react';
import { ShowTurnStepsContext } from '../messageActions/useCommittedMessageActions';
import { Platform } from 'react-native';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { readDocumentFocusReturnTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import { TranscriptOriginSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import type { ExternalSessionOperationSharedPresentationV1 } from '@happier-dev/protocol/sessions/external/operationV1';

import type { Message, ToolCallMessage } from "@happier-dev/session-core/messages";
import { resolveTranscriptToolRouteMessageId } from '@/components/sessions/transcript/transcriptSessionCommon';
import { selectToolApprovalRequestsForMessages, useToolApprovalRequestsIndex } from '@/components/tools/shell/views/toolApprovalPromptMatching';
import type { ChatListInternalProps, ChatTranscriptListItem } from '@/components/sessions/transcript/chatListTypes';
import { AnswerLettersRow } from '@/components/sessions/channelAnswers/AnswerLettersRow';
import { ChatListMessageRow, TranscriptRowShell } from '@/components/sessions/transcript/ChatListRows';
import { runRowTrailingGapStyle } from './transcriptRowRhythm';
import { resolveNewerNeighborRenderedIndex, resolveTranscriptListPresentation } from '@/components/sessions/transcript/listOrientation';
import {
    ChatListFooterWithKeyboardInset,
    ListHeader,
} from '@/components/sessions/transcript/ChatListFrameSlots';
import { deriveReadOnlyTranscriptInteraction } from '@/components/sessions/transcript/forkContext/deriveReadOnlyTranscriptInteraction';
import { ForkDividerRow } from '@/components/sessions/transcript/forkContext/ForkDividerRow';
import { TranscriptMarkerRow } from '@/components/sessions/transcript/markers/TranscriptMarkerRow';
import { TranscriptPlanStepRow } from '@/components/sessions/transcript/planSteps/TranscriptPlanStepRow';
import {
    resolveToolCallsGroupChromeVariant,
    ToolCallsGroupUnitRowFrame,
} from '@/components/sessions/transcript/toolCalls/units/toolCallsGroupChrome';
import { PendingMessagesTranscriptBlock } from '@/components/sessions/pending/PendingMessagesTranscriptBlock';
import { PendingUserActionColumn } from './PendingUserActionColumn';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import { ToolCallsGroupRowWithSessionCommon } from '@/components/sessions/transcript/toolCalls/ToolCallsGroupRow';
import { ToolCallsGroupUnitHeaderRowWithSessionCommon } from '@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitHeaderRow';
import { ToolCallsGroupUnitExpandRowWithSessionCommon } from '@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitExpandRow';
import { ToolCallsGroupUnitToolRowWithSessionCommon } from '@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitToolRow';
import { ToolCallsGroupUnitFooterRowWithSessionCommon } from '@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitFooterRow';
import { TranscriptLiveMessagesRowShell } from '@/components/sessions/transcript/rowHost/TranscriptLiveMessagesRowShell';
import { TranscriptEnterWrapper } from '@/components/sessions/transcript/motion/TranscriptEnterWrapper';
import { resolveTranscriptRowPaintedIdentities } from '@/components/sessions/transcript/motion/transcriptRowPaintedIdentities';
import { resolveTranscriptUtteranceIdentity } from '@/components/sessions/transcript/motion/transcriptFreshnessGate';
import { OlderLoadProgressOverlay } from '@/components/sessions/transcript/OlderLoadProgressOverlay';
import { OlderLoadRetryOverlay } from '@/components/sessions/transcript/OlderLoadRetryOverlay';
import { OlderLoadContinuationOverlay } from '@/components/sessions/transcript/OlderLoadContinuationOverlay';
import { CatchUpProgressOverlay } from '@/components/sessions/transcript/CatchUpProgressOverlay';
import { resolveTranscriptListShellEdgeSlots } from '@/components/sessions/transcript/viewport/shell/transcriptListShellEdgeSlots';
import {
    resolveTranscriptItemActiveThinkingMessageId,
} from '@/components/sessions/transcript/measurement/transcriptRowShellSignature';
import type { TranscriptMeasurementReconciler } from '@/components/sessions/transcript/measurement/transcriptMeasurementReconciler';
import type { TranscriptItemHeightValiditySignature } from '@/components/sessions/transcript/measurement/transcriptItemHeightCache';
import type { TranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { TranscriptWindowGapRow } from '@/components/sessions/transcript/viewport/window/TranscriptWindowGapRow';
import {
    ExternalImportProgressCard,
    type ExternalSessionOperationActionRef,
} from '@/components/sessions/external/progress/ExternalImportProgressCard';
import {
    ExternalSessionOperationSharedCard,
} from '@/components/sessions/external/progress/ExternalSessionOperationSharedCard';
import { resolveExternalSessionOperationRowCapabilities } from '@/components/sessions/external/progress/externalSessionOperationRowCapabilities';
import { Modal } from '@/modal';
import {
    executeUiExternalSessionOperationControl,
    type ExternalSessionOperationControlActionId,
} from '@/sync/ops/actions/externalSessionOperationUiAction';
import { t } from '@/text';
import { presentExternalSessionOperationActionError, tryAlertExternalSessionOperationActionFailure } from '@/components/sessions/external/progress/externalSessionOperationActionErrorPresentation';
import { PluginTranscriptActivityCard } from '@/components/sessions/transcript/PluginTranscriptActivityCard';
import { createExternalSessionOperationPresentationIdentity } from '@/sync/runtime/external/externalSessionOperationPresentationIdentity';
import { TurnViewWithSessionCommon } from '../turns/TurnView';
import { QuietWorkflowTurn } from '../turns/QuietWorkflowTurn';
import { WorkflowRunFold } from '../turns/WorkflowRunFold';
import { collectMessageIdsFromTurn } from '../measurement/transcriptRowShellSignature';
import { useCommittedTranscriptRef } from '../viewport/lifecycle/host/useCommittedTranscriptRef';
import { areReactNodesStructurallyEqual } from '@/utils/react/areReactNodesStructurallyEqual';


type ToolCallsGroupExpansionRequest = Readonly<{
    expanded: boolean;
    toolCallsGroupId: string;
    toolMessageIds: readonly string[];
}>;

type ExternalSessionOperationFocusTransitionKind =
    | 'dismiss'
    | 'check_again'
    | 'resume'
    | 'retry'
    | 'cancel'
    | 'discard';


export type TranscriptItemRendererDeps = Readonly<{
    buildRowShellSignature: (item: ChatTranscriptListItem) => TranscriptItemHeightValiditySignature;
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    getMessageById: (messageId: string) => Message | null;
    getMessageRevisionById: (messageId: string) => number | null;
    handleRowLayoutMutation: (params: Readonly<{ itemId: string; mutation: TranscriptRowLayoutMutation; rowKind: string }>) => void;
    handleRowShellMeasured: (params: Readonly<{ itemId: string; rowKind: string; heightPx: number }>) => void;
    listData: readonly ChatTranscriptListItem[];
    measurementReconciler: TranscriptMeasurementReconciler;
    props: ChatListInternalProps;
    /** The space after a run row, decided from its neighbour; `null` for a row that draws its own band. */
    resolveRunRowTrailingGapPx: (itemId: string) => number | null;
    /** The row sits in an open plan step's body (`buildTranscriptFoldBodyHeaders`). */
    resolveRowInFoldBody?: (itemId: string) => boolean;
    resolveThinkingExpanded: (messageId: string) => boolean;
    /** Stable, mounted transcript viewport target for operation cards that retire themselves. */
    returnFocusToTranscriptViewport: () => void;
    resolveToolCallMessagesForIds: (toolMessageIds: readonly string[]) => ToolCallMessage[];
    setThinkingExpanded: (messageId: string, expanded: boolean) => void;
    setToolCallsGroupExpanded: (request: ToolCallsGroupExpansionRequest) => void;
    showToolSteps?: (turnId: string) => void;
    /** A person's open or close of a plan step (`useTranscriptExpansionState`). */
    setPlanStepExpanded?: (stepId: string, expanded: boolean) => void;
    toolRouteCommon: ChatListInternalProps['toolRouteCommon'];
    /** The conversation's first row, once nothing older can come. */
    beginningItemId?: string | null;
}>;

type SelectionLeads = Readonly<{ byRowId: ReadonlyMap<string, string>; messageIds: ReadonlySet<string> }>;
const NO_SELECTION_LEADS: SelectionLeads = { byRowId: new Map(), messageIds: new Set() };

/**
 * Each row whose newer neighbour (the row drawn below it) is a message: that row draws the top of the message's
 * selection tint (`MessageSelectionTintLead`), since the list's cells clip what a row paints above itself.
 */
function buildSelectionLeads(items: readonly ChatTranscriptListItem[]): SelectionLeads {
    const orientation = resolveTranscriptListPresentation({ platformIsWeb: Platform.OS === 'web' }).orientation;
    const leads = new Map<string, string>();
    items.forEach((item, index) => {
        const nextIndex = resolveNewerNeighborRenderedIndex(index, items.length, orientation);
        const next = nextIndex == null ? undefined : items[nextIndex];
        if (next?.kind === 'message') leads.set(item.id, next.messageId);
    });
    return { byRowId: leads, messageIds: new Set(leads.values()) };
}

const NO_PLAN_STEP_DISCLOSURE = (): void => {};
const NO_FOLD_BODY = (): boolean => false;

export function useTranscriptItemRenderer(deps: TranscriptItemRendererDeps) {
    const {
        buildRowShellSignature,
        expandedToolCallsAnchorMessageIds,
        getMessageById,
        getMessageRevisionById,
        handleRowLayoutMutation,
        handleRowShellMeasured,
        listData,
        measurementReconciler,
        resolveRunRowTrailingGapPx,
        resolveRowInFoldBody = NO_FOLD_BODY,
        resolveThinkingExpanded,
        returnFocusToTranscriptViewport,
        resolveToolCallMessagesForIds,
        setThinkingExpanded,
        setToolCallsGroupExpanded,
        showToolSteps,
        setPlanStepExpanded = NO_PLAN_STEP_DISCLOSURE,
        toolRouteCommon,
        beginningItemId = null,
    } = deps;
    const selectionEnabled = deps.props.messageDisplayCommon?.transcriptMessageSelectionEnabled === true;
    const selectionLeads = React.useMemo(
        () => selectionEnabled ? buildSelectionLeads(listData) : NO_SELECTION_LEADS,
        [listData, selectionEnabled],
    );
    // ChatList re-renders pass a fresh props object literal with stable fields. Keep row
    // renderer identity derived only from the fields it consumes so unchanged rows retain
    // their mounted render path.
    const {
        activeThinkingMessageId,
        approvalRequests,
        forkCommon,
        forkMessageMetadataById,
        forkedTranscriptEnabled,
        interaction: transcriptInteraction,
        eventEmphasisByMessageId,
        hostWakeCountByMessageId,
        externalSessionOperationOwnerTarget,
        messageDisplayCommon,
        messagePins,
        messagesById,
        metadata,
        onCheckAgainExternalSessionOperation,
        onDismissExternalSessionOperation,
        onDismissPluginTranscriptActivity,
        onOpenPluginTranscriptActivityAction,
        onExternalSessionOperationActionResult,
        onEditPendingMessage: editPendingMessageInput,
        onToggleMessagePin,
        rollbackActionsByMessageId,
        sessionId,
        sessionServerId,
        toolChromeCommon,
    } = deps.props;
    // Own stable, keyed approval selections where live messages become memoized row inputs.
    useToolApprovalRequestsIndex(approvalRequests);
    // Editing is an event, not row data. A retained/recycled pending row must
    // invoke the current committed composer without invalidating every row
    // whenever SessionView publishes a new closure. Presence still changes the
    // rendered affordance and therefore remains a renderer dependency.
    const editPendingMessageRef = React.useRef(editPendingMessageInput);
    useCommittedTranscriptRef(editPendingMessageRef, editPendingMessageInput);
    const editPendingMessage = React.useCallback<NonNullable<ChatListInternalProps['onEditPendingMessage']>>(
        (request) => editPendingMessageRef.current?.(request),
        [],
    );
    const onEditPendingMessage = editPendingMessageInput ? editPendingMessage : undefined;
    const pendingExternalSessionOperationFocusTransitionRef = React.useRef<Readonly<{
        itemId: string;
        kind: ExternalSessionOperationFocusTransitionKind;
        origin: FocusReturnTarget;
        sessionId: string;
    }> | null>(null);
    const armExternalSessionOperationFocusTransition = React.useCallback((
        itemId: string,
        kind: ExternalSessionOperationFocusTransitionKind,
        origin?: FocusReturnTarget,
    ) => {
        pendingExternalSessionOperationFocusTransitionRef.current = {
            itemId,
            kind,
            origin,
            sessionId,
        };
    }, [sessionId]);
    const clearExternalSessionOperationFocusTransition = React.useCallback((
        itemId: string,
        kind: ExternalSessionOperationFocusTransitionKind,
    ) => {
        const pending = pendingExternalSessionOperationFocusTransitionRef.current;
        if (pending?.sessionId === sessionId && pending.itemId === itemId && pending.kind === kind) {
            pendingExternalSessionOperationFocusTransitionRef.current = null;
        }
    }, [sessionId]);
    React.useLayoutEffect(() => {
        const transition = pendingExternalSessionOperationFocusTransitionRef.current;
        if (transition === null) return;
        if (transition.sessionId !== sessionId) {
            pendingExternalSessionOperationFocusTransitionRef.current = null;
            return;
        }
        const currentItem = listData.find((item) => item.id === transition.itemId) ?? null;
        const cardRetired = currentItem === null || currentItem.kind !== 'external-session-operation';
        const cardTransitioned = transition.kind !== 'dismiss'
            && currentItem?.kind === 'external-session-operation'
            && (
                transition.kind === 'check_again'
                    ? currentItem.progress !== null || onCheckAgainExternalSessionOperation === null
                    : currentItem.progress === null
            );
        if (!cardRetired && !cardTransitioned) return;
        pendingExternalSessionOperationFocusTransitionRef.current = null;
        const activeTarget = typeof document === 'undefined' ? null : readDocumentFocusReturnTarget(document);
        // A virtualized cell can still hold its retiring control when the row model commits.
        if (activeTarget !== null && activeTarget !== transition.origin) return;
        returnFocusToTranscriptViewport();
    }, [listData, onCheckAgainExternalSessionOperation, returnFocusToTranscriptViewport, sessionId]);
    const operationMachineId =
        externalSessionOperationOwnerTarget?.machineId ?? null;
    const operationServerId =
        externalSessionOperationOwnerTarget?.serverId ?? null;
    // Presentation only retires this caller: followed by subscription, so a hide or show does not render the list.
    const presentation = useLayoutPresentationSignal();
    const operationControllerRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => followSignal(presentation, (presentationActive) => {
        const controller = new AbortController();
        operationControllerRef.current = controller;
        const retirement = captureActiveServerAccountScopeCurrentness().onRetire(() => controller.abort());
        if (!presentationActive) controller.abort();
        return () => {
            pendingExternalSessionOperationFocusTransitionRef.current = null;
            controller.abort();
            retirement.dispose();
        };
    }), [operationMachineId, operationServerId, presentation, sessionId]);
    const operationRowCapabilities = React.useMemo(
        () => resolveExternalSessionOperationRowCapabilities({
            canSendMessages: transcriptInteraction.canSendMessages,
            hasOperationMachineTarget: operationMachineId !== null,
            machineStatusKnown:
                externalSessionOperationOwnerTarget?.machineStatusKnown === true,
            machineOnline:
                externalSessionOperationOwnerTarget?.machineOnline === true,
        }),
        [
            externalSessionOperationOwnerTarget?.machineOnline,
            externalSessionOperationOwnerTarget?.machineStatusKnown,
            operationMachineId,
            transcriptInteraction.canSendMessages,
        ],
    );
    const invokeExternalSessionOperationCheckAgain = React.useCallback(async (
        itemId: string,
        checkAgain: () => Promise<boolean>,
    ) => {
        // The row host owns the armed focus transition for this activation: the
        // card only reports the press. A settled attempt that leaves its
        // control in place must disarm, or a later unrelated revision would
        // move focus the reader's action never caused. A successful read keeps
        // the arm for the layout effect above to consume when the card hydrates
        // or its Check Again control disappears.
        let checkAgainSucceeded = false;
        try {
            checkAgainSucceeded = await checkAgain();
        } finally {
            if (!checkAgainSucceeded) clearExternalSessionOperationFocusTransition(itemId, 'check_again');
        }
    }, [clearExternalSessionOperationFocusTransition]);
    const invokeExternalSessionOperationAction = React.useCallback(async (
        actionId: ExternalSessionOperationControlActionId,
        actionRef: ExternalSessionOperationActionRef,
        focusTransition: Readonly<{
            itemId: string;
            kind: Exclude<ExternalSessionOperationFocusTransitionKind, 'dismiss' | 'check_again'>;
            presentation: ExternalSessionOperationSharedPresentationV1;
        }>,
    ) => {
        const signal = operationControllerRef.current?.signal;
        if (!signal || signal.aborted) return;
        armExternalSessionOperationFocusTransition(
            focusTransition.itemId,
            focusTransition.kind,
        );
        try {
            const result = await executeUiExternalSessionOperationControl(actionId, {
                sessionId,
                ...actionRef,
            }, {
                serverId: operationServerId,
                signal,
                confirmed: focusTransition.kind === 'discard' ? true : undefined,
            });
            if (signal.aborted) return;
            if (!result.ok) {
                clearExternalSessionOperationFocusTransition(
                    focusTransition.itemId,
                    focusTransition.kind,
                );
                Modal.alert(
                    t('common.error'),
                    t(presentExternalSessionOperationActionError(result.error.code)),
                );
                return;
            }
            if (result.operation.operationId !== actionRef.operationId) {
                clearExternalSessionOperationFocusTransition(
                    focusTransition.itemId,
                    focusTransition.kind,
                );
                Modal.alert(
                    t('common.error'),
                    t('externalSessions.operationActionErrorUnavailable'),
                );
                return;
            }
            if (createExternalSessionOperationPresentationIdentity(result.presentation) ===
                createExternalSessionOperationPresentationIdentity(focusTransition.presentation)) {
                clearExternalSessionOperationFocusTransition(
                    focusTransition.itemId,
                    focusTransition.kind,
                );
            }
            onExternalSessionOperationActionResult(result.presentation);
        } catch (error) {
            clearExternalSessionOperationFocusTransition(
                focusTransition.itemId,
                focusTransition.kind,
            );
            if (signal.aborted || tryAlertExternalSessionOperationActionFailure(error)) return;
            Modal.alert(
                t('common.error'),
                t('externalSessions.operationActionErrorUnavailable'),
            );
        }
    }, [
        armExternalSessionOperationFocusTransition,
        clearExternalSessionOperationFocusTransition,
        onExternalSessionOperationActionResult,
        operationServerId,
        sessionId,
    ]);
    /**
     * Carry the pending block's painted bubble height to the committed row that will replace it.
     *
     * The geometry scope comes from the PENDING row's own signature, so a measurement taken at one
     * width or font scale can never be served to a row rendered at another — the same scoping the
     * reconciler's floors use.
     */
    // The geometry the pending row was last rendered at. Held in a ref rather than closed over, so
    // the callback below keeps ONE identity across renders: it lands in the block's `renderMessage`
    // dependency array, and a fresh arrow per render would rebuild that callback — and with it the
    // whole pending list — on every parent commit, on the send frame this change exists to protect.
    const pendingRowGeometryRef = React.useRef<{ widthBucket: string; fontScaleKey: string } | null>(null);
    const recordPaintedUtteranceBubbleHeight = React.useCallback((measurement: Readonly<{
        localId: string;
        bubbleHeightPx: number;
    }>) => {
        const identity = resolveTranscriptUtteranceIdentity(measurement.localId);
        const geometry = pendingRowGeometryRef.current;
        if (identity === null || geometry === null) return;
        measurementReconciler.recordPaintedUtteranceBubbleHeight({
            identity,
            bubbleHeightPx: measurement.bubbleHeightPx,
            widthBucket: geometry.widthBucket,
            fontScaleKey: geometry.fontScaleKey,
        });
    }, [measurementReconciler]);

    const wrapTranscriptItemForAnchor = React.useCallback((item: ChatTranscriptListItem, node: React.ReactNode) => {
        const signature = buildRowShellSignature(item);
        return (
            <TranscriptRowShell
                reconciler={measurementReconciler}
                itemId={item.id}
                contentStyle={runRowTrailingGapStyle(resolveRunRowTrailingGapPx(item.id))}
                foldBody={resolveRowInFoldBody(item.id)}
                selectionLeadMessageId={selectionLeads.byRowId.get(item.id)}
                selectionLeadAbove={item.kind === 'message' && selectionLeads.messageIds.has(item.messageId)}
                beginsSessionId={item.id === beginningItemId ? sessionId : undefined}
                onRowLayoutMutation={handleRowLayoutMutation}
                onRowMeasured={handleRowShellMeasured}
                signature={signature}
            >
                {node}
            </TranscriptRowShell>
        );
    }, [beginningItemId, buildRowShellSignature, handleRowLayoutMutation, handleRowShellMeasured, measurementReconciler, resolveRowInFoldBody, resolveRunRowTrailingGapPx, selectionLeads, sessionId]);

    const renderItemContent = React.useCallback(({ item, index }: { item: ChatTranscriptListItem; index: number }) => {
        if (item.kind === 'transcript-window-gap') {
            // Projection-only pagination geometry must not publish an anchor
            // identity that disappears as soon as the window closes the gap.
            return <TranscriptWindowGapRow gap={item} />;
        }
        if (item.kind === 'fork-divider') {
            return wrapTranscriptItemForAnchor(item, (
                <TranscriptEnterWrapper id={item.id} createdAt={0}>
                    <ForkDividerRow
                        parentSessionId={item.parentSessionId}
                        childSessionId={item.childSessionId}
                        parentCutoffSeqInclusive={item.parentCutoffSeqInclusive}
                        serverId={sessionServerId ?? null}
                    />
                </TranscriptEnterWrapper>
            ));
        }
        if (item.kind === 'transcript-marker') {
            return wrapTranscriptItemForAnchor(item, <TranscriptMarkerRow marker={item.marker} />);
        }
        if (item.kind === 'transcript-plan-step') {
            const stepToolMessageRefs = item.toolMessageIds.map((messageId) => ({
                sessionId: forkMessageMetadataById?.[messageId]?.originSessionId ?? sessionId,
                messageId,
            }));
            return (
                <TranscriptLiveMessagesRowShell
                    item={item}
                    messageRefs={stepToolMessageRefs}
                    initialMessages={resolveToolCallMessagesForIds(item.toolMessageIds)}
                    buildRowShellSignature={buildRowShellSignature}
                    contentStyle={runRowTrailingGapStyle(resolveRunRowTrailingGapPx(item.id))}
                    foldBody={resolveRowInFoldBody(item.id)}
                    selectionLeadMessageId={selectionLeads.byRowId.get(item.id)}
                    measurementReconciler={measurementReconciler}
                    onRowLayoutMutation={handleRowLayoutMutation}
                    onRowMeasured={handleRowShellMeasured}
                >
                    {(messages) => (
                        <ToolCallsGroupUnitRowFrame
                            variant={resolveToolCallsGroupChromeVariant(toolChromeCommon)}
                            position="header"
                            unitTestID="transcript-plan-step-row"
                        >
                            <TranscriptPlanStepRow
                                step={item}
                                toolMessages={messages.filter((message): message is ToolCallMessage => message.kind === 'tool-call')}
                                sessionId={sessionId}
                                permissionDisabledReason={transcriptInteraction.permissionDisabledReason}
                                machineOffline={transcriptInteraction.machineOffline}
                                processLost={transcriptInteraction.processLost}
                                ownWorkEnd={transcriptInteraction.ownWorkEnd}
                                approvalRequests={approvalRequests}
                                onSetExpanded={setPlanStepExpanded}
                            />
                        </ToolCallsGroupUnitRowFrame>
                    )}
                </TranscriptLiveMessagesRowShell>
            );
        }
        if (item.kind === 'pending-queue') {
            const createdAt = item.pendingMessages[0]?.createdAt ?? item.discardedMessages[0]?.createdAt ?? 0;
            const pendingRowSignature = buildRowShellSignature(item);
            pendingRowGeometryRef.current = {
                widthBucket: pendingRowSignature.widthBucket,
                fontScaleKey: pendingRowSignature.fontScaleKey,
            };
            return wrapTranscriptItemForAnchor(item, (
                <TranscriptEnterWrapper
                    id={item.id}
                    createdAt={createdAt}
                    paintedIds={resolveTranscriptRowPaintedIdentities(item, getMessageById)}
                >
                    <PendingMessagesTranscriptBlock
                        sessionId={sessionId}
                        serverId={sessionServerId ?? null}
                        pendingMessages={item.pendingMessages}
                        pendingQueueContexts={item.pendingQueueContexts}
                        discardedMessages={item.discardedMessages}
                        onEditPendingMessage={onEditPendingMessage}
                        onPaintedUtteranceBubbleMeasured={recordPaintedUtteranceBubbleHeight}
                        canOpenFiles={transcriptInteraction.canOpenFiles === true}
                        canPreviewMedia={transcriptInteraction.canPreviewMedia === true}
                        workspacePath={messageDisplayCommon.workspacePath}
                    />
                </TranscriptEnterWrapper>
            ));
        }
        if (item.kind === 'pending-user-action') {
            return wrapTranscriptItemForAnchor(item, (
                <TranscriptEnterWrapper id={item.id} createdAt={item.createdAt}>
                    <PendingUserActionColumn>
                        <UserActionPromptCard
                            chrome="card"
                            questionPresentation="transcript"
                            request={item.request}
                            location={null}
                            sessionId={sessionId}
                            serverId={sessionServerId ?? undefined}
                            metadata={metadata}
                            canApprovePermissions={transcriptInteraction.permissionDisabledReason === 'inactive'
                                ? true
                                : transcriptInteraction.canApprovePermissions}
                            disabledReason={transcriptInteraction.permissionDisabledReason === 'inactive'
                                ? undefined
                                : transcriptInteraction.permissionDisabledReason}
                        />
                    </PendingUserActionColumn>
                </TranscriptEnterWrapper>
            ));
        }
        if (item.kind === 'external-session-operation') {
            return wrapTranscriptItemForAnchor(item, (
                <TranscriptEnterWrapper id={item.id} createdAt={item.createdAt}>
                    {item.progress ? (
                        <ExternalImportProgressCard
                            sessionId={sessionId}
                            progress={item.progress}
                            observationContext="hydrated"
                            originAvailability={operationRowCapabilities.originAvailability}
                            onDismiss={onDismissExternalSessionOperation}
                            onTranscriptOperationActionTransition={(kind) =>
                                armExternalSessionOperationFocusTransition(item.id, kind)}
                            onResume={operationRowCapabilities.canInvokeOwnerActions
                                ? async (actionRef) =>
                                await invokeExternalSessionOperationAction(
                                    'sessions.external.operation.resume',
                                    actionRef,
                                    { itemId: item.id, kind: 'resume', presentation: item.presentation },
                                )
                                : undefined}
                            onRetry={operationRowCapabilities.canInvokeOwnerActions
                                ? async (actionRef) =>
                                await invokeExternalSessionOperationAction(
                                    'sessions.external.operation.retry',
                                    actionRef,
                                    { itemId: item.id, kind: 'retry', presentation: item.presentation },
                                )
                                : undefined}
                            onCancel={operationRowCapabilities.canInvokeOwnerActions
                                ? async (actionRef) =>
                                await invokeExternalSessionOperationAction(
                                    'sessions.external.operation.cancel',
                                    actionRef,
                                    { itemId: item.id, kind: 'cancel', presentation: item.presentation },
                                )
                                : undefined}
                            onDiscard={operationRowCapabilities.canInvokeOwnerActions
                                ? async (actionRef) =>
                                await invokeExternalSessionOperationAction(
                                    'sessions.external.operation.discard',
                                    actionRef,
                                    { itemId: item.id, kind: 'discard', presentation: item.presentation },
                                )
                                : undefined}
                        />
                    ) : (
                        <ExternalSessionOperationSharedCard
                            sessionId={sessionId}
                            presentation={item.presentation}
                            onDismiss={onDismissExternalSessionOperation}
                            onTranscriptOperationActionTransition={(kind, origin) =>
                                armExternalSessionOperationFocusTransition(item.id, kind, origin)}
                            {...(onCheckAgainExternalSessionOperation
                                ? {
                                    onCheckAgain: () =>
                                        invokeExternalSessionOperationCheckAgain(
                                            item.id,
                                            onCheckAgainExternalSessionOperation,
                                        ),
                                }
                                : {})}
                        />
                    )}
                </TranscriptEnterWrapper>
            ));
        }
        if (item.kind === 'plugin-transcript-activity') {
            return wrapTranscriptItemForAnchor(item, (
                <TranscriptEnterWrapper id={item.id} createdAt={item.createdAt}>
                    <PluginTranscriptActivityCard
                        activity={item}
                        onDismiss={onDismissPluginTranscriptActivity}
                        onOpenAction={onOpenPluginTranscriptActivityAction}
                    />
                </TranscriptEnterWrapper>
            ));
        }
        if (item.kind === 'turn') {
            const messageIds = collectMessageIdsFromTurn(item.turn);
            const messageRefs = messageIds.map((messageId) => ({
                sessionId: forkMessageMetadataById?.[messageId]?.originSessionId ?? sessionId, messageId,
            }));
            return <TranscriptLiveMessagesRowShell item={item} messageRefs={messageRefs}
                initialMessages={messageIds.flatMap((id) => { const message = getMessageById(id); return message ? [message] : []; })}
                buildRowShellSignature={buildRowShellSignature} measurementReconciler={measurementReconciler}
                selectionLeadMessageId={selectionLeads.byRowId.get(item.id)}
                onRowLayoutMutation={handleRowLayoutMutation} onRowMeasured={handleRowShellMeasured}>
                {(messages) => {
                    const liveMessagesById = new Map(messages.map((message) => [message.id, message]));
                    const getLiveMessageById = (id: string) => liveMessagesById.get(id) ?? getMessageById(id);
                    const turnView = <TurnViewWithSessionCommon turn={item.turn} sessionId={sessionId} metadata={metadata}
                        toolStepsDisclosure={item.toolStepsMessageId && showToolSteps
                            ? { messageId: item.toolStepsMessageId, show: () => showToolSteps(item.id) }
                            : undefined}
                        hideUserProvenanceAttribution
                        serverId={sessionServerId} activeThinkingMessageId={activeThinkingMessageId}
                        getMessageById={getLiveMessageById} getMessageRevisionById={getMessageRevisionById}
                        getMessageOrigin={(id) => { const origin = forkMessageMetadataById?.[id]; return origin ? {
                            sessionId: origin.originSessionId, isReadOnlyContext: origin.isReadOnlyContext,
                        } : null; }}
                        approvalRequests={approvalRequests} expandedToolCallsAnchorMessageIds={expandedToolCallsAnchorMessageIds}
                        setToolCallsGroupExpanded={setToolCallsGroupExpanded}
                        resolveThinkingExpanded={resolveThinkingExpanded} setThinkingExpanded={setThinkingExpanded}
                        interaction={transcriptInteraction}
                        resolveRollbackAction={(id) => rollbackActionsByMessageId[id] ?? null}
                        messagePins={messagePins} onToggleMessagePin={onToggleMessagePin}
                        forkCommon={forkCommon} messageDisplayCommon={messageDisplayCommon}
                        toolChromeCommon={toolChromeCommon} toolRouteCommon={toolRouteCommon} />;
                    if (item.workflowRun) {
                        return <WorkflowRunFold turnId={item.id} run={item.workflowRun} serverId={sessionServerId}>{turnView}</WorkflowRunFold>;
                    }
                    const userMessage = messages.find((message) => message.id === item.turn.userMessageId);
                    if (!userMessage) return null;
                    return <QuietWorkflowTurn turnId={item.id} userMessage={userMessage} messages={messages} serverId={sessionServerId}>
                        {turnView}
                    </QuietWorkflowTurn>;
                }}
            </TranscriptLiveMessagesRowShell>;
        }
        if (item.kind === 'tool-calls-group') {
            const interaction = deriveReadOnlyTranscriptInteraction(transcriptInteraction, item.isReadOnlyContext === true);
            return wrapTranscriptItemForAnchor(item, (
                <ToolCallsGroupRowWithSessionCommon
                    sessionId={sessionId}
                    toolCallsGroupId={item.id}
                    toolMessageIds={item.toolMessageIds}
                    metadata={metadata}
                    expanded={item.toolMessageIds.some((id) => expandedToolCallsAnchorMessageIds.has(id))}
                    onSetExpanded={setToolCallsGroupExpanded}
                    interaction={interaction}
                    approvalRequests={approvalRequests}
                    getMessageById={forkedTranscriptEnabled ? getMessageById : undefined}
                    messagePins={messagePins}
                    onToggleToolPin={onToggleMessagePin}
                    forkCommon={forkCommon}
                    messageDisplayCommon={messageDisplayCommon}
                    toolChromeCommon={toolChromeCommon}
                    toolRouteCommon={toolRouteCommon}
                />
            ));
        }
        if (item.kind === 'tool-group-header') {
            const interaction = deriveReadOnlyTranscriptInteraction(transcriptInteraction, item.isReadOnlyContext === true);
            const headerToolMessageIds = item.toolMessageIds;
            const headerGroupId = item.groupId;
            const initialToolMessages = resolveToolCallMessagesForIds(item.toolMessageIds);
            const messageRefs = item.toolMessageIds.map((messageId) => ({
                sessionId: forkMessageMetadataById?.[messageId]?.originSessionId ?? sessionId,
                messageId,
            }));
            return (
                <TranscriptLiveMessagesRowShell
                    item={item}
                    messageRefs={messageRefs}
                    initialMessages={initialToolMessages}
                    buildRowShellSignature={buildRowShellSignature}
                    contentStyle={runRowTrailingGapStyle(resolveRunRowTrailingGapPx(item.id))}
                    foldBody={resolveRowInFoldBody(item.id)}
                    selectionLeadMessageId={selectionLeads.byRowId.get(item.id)}
                    measurementReconciler={measurementReconciler}
                    onRowLayoutMutation={handleRowLayoutMutation}
                    onRowMeasured={handleRowShellMeasured}
                >
                    {(messages) => (
                        <ToolCallsGroupUnitHeaderRowWithSessionCommon
                            sessionId={sessionId}
                            groupId={item.groupId}
                            metadata={metadata}
                            interaction={interaction}
                            toolMessages={messages.filter((message): message is ToolCallMessage => message.kind === 'tool-call')}
                            approvalRequests={approvalRequests}
                            expanded={item.expanded}
                            setExpanded={(expanded: boolean) => setToolCallsGroupExpanded({
                                toolCallsGroupId: headerGroupId,
                                toolMessageIds: headerToolMessageIds,
                                expanded,
                            })}
                            forkCommon={forkCommon}
                            messageDisplayCommon={messageDisplayCommon}
                            toolChromeCommon={toolChromeCommon}
                            toolRouteCommon={toolRouteCommon}
                        />
                    )}
                </TranscriptLiveMessagesRowShell>
            );
        }
        if (item.kind === 'tool-group-expand') {
            const interaction = deriveReadOnlyTranscriptInteraction(transcriptInteraction, item.isReadOnlyContext === true);
            const expandToolMessageIds = item.toolMessageIds;
            const expandGroupId = item.groupId;
            return wrapTranscriptItemForAnchor(item, (
                <ToolCallsGroupUnitExpandRowWithSessionCommon
                    sessionId={sessionId}
                    groupId={item.groupId}
                    metadata={metadata}
                    interaction={interaction}
                    hiddenCount={item.hiddenCount}
                    setExpanded={(expanded: boolean) => setToolCallsGroupExpanded({
                        toolCallsGroupId: expandGroupId,
                        toolMessageIds: expandToolMessageIds,
                        expanded,
                    })}
                    forkCommon={forkCommon}
                    messageDisplayCommon={messageDisplayCommon}
                    toolChromeCommon={toolChromeCommon}
                    toolRouteCommon={toolRouteCommon}
                />
            ));
        }
        if (item.kind === 'tool-group-tool') {
            const interaction = deriveReadOnlyTranscriptInteraction(transcriptInteraction, item.isReadOnlyContext === true);
            const toolMessage = getMessageById(item.toolMessageId);
            const messageRefs = [{
                sessionId: forkMessageMetadataById?.[item.toolMessageId]?.originSessionId ?? item.originSessionId ?? sessionId,
                messageId: item.toolMessageId,
            }];
            return (
                <TranscriptLiveMessagesRowShell
                    item={item}
                    messageRefs={messageRefs}
                    initialMessages={toolMessage ? [toolMessage] : []}
                    buildRowShellSignature={buildRowShellSignature}
                    contentStyle={runRowTrailingGapStyle(resolveRunRowTrailingGapPx(item.id))}
                    foldBody={resolveRowInFoldBody(item.id)}
                    selectionLeadMessageId={selectionLeads.byRowId.get(item.id)}
                    measurementReconciler={measurementReconciler}
                    onRowLayoutMutation={handleRowLayoutMutation}
                    onRowMeasured={handleRowShellMeasured}
                >
                    {(messages) => {
                        const message = messages[0];
                        if (message?.kind !== 'tool-call') return null;
                        const messageId = resolveTranscriptToolRouteMessageId(message, toolRouteCommon);
                        return (
                            <ToolCallsGroupUnitToolRowWithSessionCommon
                                sessionId={sessionId}
                                groupId={item.groupId}
                                metadata={metadata}
                                interaction={interaction}
                                message={message}
                                expanded={item.expanded}
                                approvalRequests={selectToolApprovalRequestsForMessages({ requests: approvalRequests,
                                    sessionId, rowId: item.id, messages: [message], messageId })}
                                messagePins={messagePins}
                                onToggleToolPin={onToggleMessagePin}
                                forkCommon={forkCommon}
                                messageDisplayCommon={messageDisplayCommon}
                                toolChromeCommon={toolChromeCommon}
                                messageRouteId={messageId}
                            />
                        );
                    }}
                </TranscriptLiveMessagesRowShell>
            );
        }
        if (item.kind === 'tool-group-footer') {
            const interaction = deriveReadOnlyTranscriptInteraction(transcriptInteraction, item.isReadOnlyContext === true);
            return wrapTranscriptItemForAnchor(item, (
                <ToolCallsGroupUnitFooterRowWithSessionCommon
                    hasVisibleTools={item.hasVisibleTools}
                    sessionId={sessionId}
                    groupId={item.groupId}
                    metadata={metadata}
                    interaction={interaction}
                    forkCommon={forkCommon}
                    messageDisplayCommon={messageDisplayCommon}
                    toolChromeCommon={toolChromeCommon}
                    toolRouteCommon={toolRouteCommon}
                />
            ));
        }
        if (item.kind === 'message') {
            const rowActiveThinkingMessageId = resolveTranscriptItemActiveThinkingMessageId(item, activeThinkingMessageId);
            const toolStepsTurnId = item.toolStepsTurnId;
            const renderMessage = (messageId: string) => (
                <ChatListMessageRow
                    sessionId={sessionId}
                    messageId={messageId}
                    messageOverride={item.originSessionId && (item.originSessionId !== sessionId || item.isReadOnlyContext === true)
                        ? (messagesById[messageId] ?? null) : undefined}
                    originSessionId={item.originSessionId}
                    isReadOnlyContext={item.isReadOnlyContext}
                    getMessageRevisionById={getMessageRevisionById}
                    metadata={metadata}
                    activeThinkingMessageId={rowActiveThinkingMessageId}
                    thinkingGroupMessageIds={item.answerLetter ? undefined : item.thinkingGroupMessageIds}
                    resolveThinkingExpanded={resolveThinkingExpanded}
                    setThinkingExpanded={setThinkingExpanded}
                    interaction={transcriptInteraction}
                    eventEmphasisByMessageId={eventEmphasisByMessageId}
                    hostWakeCount={hostWakeCountByMessageId?.[messageId]}
                    rollbackAction={rollbackActionsByMessageId[messageId] ?? null}
                    approvalRequests={approvalRequests}
                    messagePins={messagePins}
                    onToggleMessagePin={onToggleMessagePin}
                    forkCommon={forkCommon}
                    messageDisplayCommon={messageDisplayCommon}
                    toolChromeCommon={toolChromeCommon}
                    toolRouteCommon={toolRouteCommon}
                />
            );
            return wrapTranscriptItemForAnchor(item, (
                <TranscriptEnterWrapper
                    id={item.id}
                    createdAt={item.createdAt}
                    paintedIds={resolveTranscriptRowPaintedIdentities(item, getMessageById)}
                >
                    <ShowTurnStepsContext.Provider value={toolStepsTurnId && showToolSteps ? () => showToolSteps(toolStepsTurnId) : null}>
                    {item.answerLetter && item.thinkingGroupMessageIds
                        ? <AnswerLettersRow messageIds={item.thinkingGroupMessageIds} renderLetter={renderMessage} />
                        : renderMessage(item.messageId)}
                    </ShowTurnStepsContext.Provider>
                </TranscriptEnterWrapper>
            ));
        }
        return null;
    }, [
        expandedToolCallsAnchorMessageIds,
        getMessageById,
        getMessageRevisionById,
        invokeExternalSessionOperationAction,
        listData,
        activeThinkingMessageId,
        approvalRequests,
        forkCommon,
        forkMessageMetadataById,
        forkedTranscriptEnabled,
        transcriptInteraction,
        eventEmphasisByMessageId,
        hostWakeCountByMessageId,
        externalSessionOperationOwnerTarget,
        messageDisplayCommon,
        messagePins,
        messagesById,
        metadata,
        operationRowCapabilities,
        onCheckAgainExternalSessionOperation,
        onDismissExternalSessionOperation,
        onDismissPluginTranscriptActivity,
        onOpenPluginTranscriptActivityAction,
        onExternalSessionOperationActionResult,
        onEditPendingMessage,
        onToggleMessagePin,
        rollbackActionsByMessageId,
        sessionId,
        sessionServerId,
        toolChromeCommon,
        resolveRunRowTrailingGapPx,
        resolveRowInFoldBody,
        selectionLeads,
        resolveThinkingExpanded,
        resolveToolCallMessagesForIds,
        setThinkingExpanded,
        setToolCallsGroupExpanded,
        showToolSteps,
        setPlanStepExpanded,
        toolRouteCommon,
        wrapTranscriptItemForAnchor,
    ]);
    const renderItemElement = React.useCallback((info: { item: ChatTranscriptListItem; index: number }) => {
        const item = info.item;
        if (!('isReadOnlyContext' in item) || item.isReadOnlyContext !== true) {
            return renderItemContent(info);
        }
        const firstMessageId = 'toolMessageId' in item
            ? item.toolMessageId
            : 'toolMessageIds' in item ? item.toolMessageIds[0] : 'messageId' in item ? item.messageId : null;
        const originSessionId = ('originSessionId' in item ? item.originSessionId : undefined)
            ?? (firstMessageId ? forkMessageMetadataById?.[firstMessageId]?.originSessionId : undefined);
        return (
            <TranscriptOriginSourceProvider
                originSessionId={originSessionId}
                readOnly={'isReadOnlyContext' in item && item.isReadOnlyContext === true}
                visualContext={firstMessageId ? forkMessageMetadataById?.[firstMessageId]?.visualContext : undefined}
            >
                {renderItemContent(info)}
            </TranscriptOriginSourceProvider>
        );
    }, [forkMessageMetadataById, renderItemContent]);
    // A new row, a tool call or a turn end gives the renderer a new identity, and the list then asks
    // every mounted cell for its element again. A cell whose element is equivalent to the one it holds
    // keeps that element, so React redraws only the cells whose own inputs moved.
    const cellElementsRef = React.useRef(new Map<string, ReturnType<typeof renderItemElement>>());
    React.useEffect(() => {
        const liveIds = new Set(listData.map((item) => item.id));
        for (const id of cellElementsRef.current.keys()) if (!liveIds.has(id)) cellElementsRef.current.delete(id);
    }, [listData]);
    const renderItem = React.useCallback((info: { item: ChatTranscriptListItem; index: number }) => {
        const next = renderItemElement(info);
        const previous = cellElementsRef.current.get(info.item.id);
        if (previous !== undefined && areReactNodesStructurallyEqual(previous, next)) return previous;
        cellElementsRef.current.set(info.item.id, next);
        return next;
    }, [renderItemElement]);
    const renderTranscriptItemAtIndex = React.useCallback((item: ChatTranscriptListItem, index: number) => {
        return renderItem({ item, index });
    }, [renderItem]);

    return React.useMemo(() => ({
        renderItem,
        renderTranscriptItemAtIndex,
    }), [renderItem, renderTranscriptItemAtIndex]);
}

export type TranscriptItemsEdgeSlotsDeps = Readonly<{
    serverId?: string | null;
    showToolCalls?: boolean;
    composerInsetHeight: number;
    handleComposerInsetHeightChange: (height: number) => void;
    isLoadingOlder: boolean;
    mainTranscriptListShellFrame: Parameters<typeof resolveTranscriptListShellEdgeSlots>[0]['frame'];
    olderPaginationIsLoadingOlder: boolean;
    olderPaginationLoadFailed: boolean;
    olderPaginationCanContinue: boolean;
    /** Nothing older exists: the first row is the conversation's first message. */
    historyStartReached: boolean;
    onContinuationHeightChange?: (height: number) => void;
    onRetryOlderPagination: () => void;
    onContinueOlderPagination: () => void;
    renderTranscriptItemAtIndex: (item: ChatTranscriptListItem, index: number) => React.ReactNode;
    sessionId: string;
    showCatchUpOverlay: boolean;
    showFirstPaintPlaceholder: boolean;
    transcriptOlderLoadSpinnerDelayMs: number;
}>;

export function useTranscriptItemsEdgeSlots(deps: TranscriptItemsEdgeSlotsDeps) {
    const {
        serverId,
        showToolCalls,
        composerInsetHeight,
        handleComposerInsetHeightChange,
        isLoadingOlder,
        mainTranscriptListShellFrame,
        olderPaginationIsLoadingOlder,
        olderPaginationLoadFailed,
        olderPaginationCanContinue,
        historyStartReached,
        onContinuationHeightChange,
        onRetryOlderPagination,
        onContinueOlderPagination,
        renderTranscriptItemAtIndex,
        sessionId,
        showCatchUpOverlay,
        showFirstPaintPlaceholder,
        transcriptOlderLoadSpinnerDelayMs,
    } = deps;
    const loading = olderPaginationIsLoadingOlder || isLoadingOlder;
    const showHistory = !showFirstPaintPlaceholder && !loading;
    // Not held back for the first paint: a beginning that arrives while the list goes to its end would push the end away.
    const startOf = React.useMemo(() => !loading && historyStartReached ? { sessionId, serverId: serverId ?? null } : null,
        [historyStartReached, loading, serverId, sessionId]);
    const listHeaderNode = React.useMemo(() => (
        <>
            <ListHeader startOf={startOf} />
            {showHistory && (olderPaginationLoadFailed
                ? <OlderLoadRetryOverlay onRetry={onRetryOlderPagination} />
                : olderPaginationCanContinue
                    ? <OlderLoadContinuationOverlay onContinue={onContinueOlderPagination} onHeightChange={onContinuationHeightChange} />
                    : null)}
        </>
    ), [showHistory, startOf, olderPaginationLoadFailed, olderPaginationCanContinue, onRetryOlderPagination, onContinueOlderPagination, onContinuationHeightChange]);
    const listFooterNode = React.useMemo(() => (
        <ChatListFooterWithKeyboardInset
            serverId={serverId}
            showToolCalls={showToolCalls}
            sessionId={sessionId}
            onComposerInsetHeightChange={handleComposerInsetHeightChange}
        />
    ), [
        serverId,
        showToolCalls,
        handleComposerInsetHeightChange,
        sessionId,
    ]);
    const edgeSlots = React.useMemo(() => resolveTranscriptListShellEdgeSlots({
        frame: mainTranscriptListShellFrame,
        visualTopNode: listHeaderNode,
        visualBottomNode: listFooterNode,
    }), [listFooterNode, listHeaderNode, mainTranscriptListShellFrame]);
    const olderLoadOverlay = !showFirstPaintPlaceholder && loading ? <OlderLoadProgressOverlay /> : null;
    const catchUpOverlay = React.useMemo(() => (
        <CatchUpProgressOverlay
            isCatchingUp={showCatchUpOverlay}
            bottomInset={composerInsetHeight}
            spinnerDelayMs={transcriptOlderLoadSpinnerDelayMs}
        />
    ), [composerInsetHeight, showCatchUpOverlay, transcriptOlderLoadSpinnerDelayMs]);

    return React.useMemo(() => ({
        catchUpOverlay,
        edgeSlots,
        olderLoadOverlay,
    }), [catchUpOverlay, edgeSlots, olderLoadOverlay]);
}
