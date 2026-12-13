import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { buildTranscriptRunRowTrailingGaps, createThinkingFoldedPredicate, runRowTrailingGapStyle } from '@/components/sessions/transcript/rowHost/transcriptRowRhythm';
import { resolveTranscriptRhythmLayout } from '@/components/sessions/transcript/messageActions/messageActionNeighbourGap';
import { ShowTurnStepsContext } from '@/components/sessions/transcript/messageActions/useCommittedMessageActions';

import type { Message } from "@happier-dev/session-core/messages";
import type { SessionForkVisualContextV1 } from '@happier-dev/protocol/sessions/board/forkVisualCopies';
import type { Metadata } from '@happier-dev/session-core/state';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { TranscriptOriginSourceProvider, useTranscriptMessage } from '@/components/sessions/transcript/source/appSessionTranscriptSource';

import { MessageView, MessageViewWithSessionCommon } from '@/components/sessions/transcript/MessageView';
import type { TranscriptTurn } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurns';
import { TranscriptEnterWrapper } from '@/components/sessions/transcript/motion/TranscriptEnterWrapper';
import { ToolCallsGroupRow, ToolCallsGroupRowWithSessionCommon } from '@/components/sessions/transcript/toolCalls/ToolCallsGroupRow';
import { TRANSCRIPT_WEB_MESSAGE_PREPEND_ANCHOR_TEST_ID_PREFIX } from '@/components/sessions/transcript/webTranscriptPrependAnchor';
import { isMessageRolledBack, type SessionRollbackRangeV1, type TranscriptRollbackAction } from '@/sync/domains/sessionRollback/rollbackUiSupport';
import type { PersistedSessionMessagePinV1 } from "@happier-dev/session-core/pins";
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { deriveReadOnlyTranscriptInteraction } from '@/components/sessions/transcript/forkContext/deriveReadOnlyTranscriptInteraction';
import {
    hasTranscriptSessionCommonProps,
    type TranscriptSessionCommonProps,
    useTranscriptSessionCommon,
} from '@/components/sessions/transcript/transcriptSessionCommon';

const EMPTY_ROLLBACK_RANGES: readonly SessionRollbackRangeV1[] = Object.freeze([]);
const RETURN_NULL_MESSAGE = (): Message | null => null;

type TranscriptItemOriginLookup = (messageId: string) => {
    sessionId: string;
    isReadOnlyContext: boolean;
    visualContext?: SessionForkVisualContextV1;
} | null;

const TurnMessageRow = React.memo(function TurnMessageRow(props: {
    sessionId: string;
    messageId: string;
    showToolSteps?: () => void;
    metadata: Metadata | null;
    hideProvenanceAttribution?: boolean;
    forcePermissionPromptsInTranscript?: boolean;
    activeThinkingMessageId: string | null;
    getMessageById?: (messageId: string) => Message | null;
    getMessageRevisionById?: (messageId: string) => number | null;
    getMessageOrigin?: TranscriptItemOriginLookup;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    resolveThinkingExpanded?: (messageId: string) => boolean;
    setThinkingExpanded?: (messageId: string, expanded: boolean) => void;
    interaction: TranscriptInteraction;
    rollbackRanges?: readonly SessionRollbackRangeV1[];
    resolveRollbackAction?: (messageId: string) => TranscriptRollbackAction | null;
    messagePins?: readonly PersistedSessionMessagePinV1[];
    onToggleMessagePin?: (pin: PersistedSessionMessagePinV1) => void;
} & Partial<TranscriptSessionCommonProps>) {
    const origin = props.getMessageOrigin?.(props.messageId) ?? null;
    const effectiveSessionId = origin?.sessionId ?? props.sessionId;
    const effectiveInteraction = deriveReadOnlyTranscriptInteraction(props.interaction, origin?.isReadOnlyContext === true);
    const sessionMessage = useTranscriptMessage(props.messageId, effectiveSessionId);
    const providedMessage = typeof props.getMessageById === 'function' ? props.getMessageById(props.messageId) : null;
    const message = providedMessage ?? sessionMessage;
    const resolveThinkingExpanded =
        typeof props.resolveThinkingExpanded === 'function' ? props.resolveThinkingExpanded : null;
    const setThinkingExpanded =
        typeof props.setThinkingExpanded === 'function' ? props.setThinkingExpanded : null;
    const resolvedMessageId = message?.id ?? props.messageId;
    const handleThinkingExpandedChange = React.useCallback(
        (next: boolean) => {
            setThinkingExpanded?.(resolvedMessageId, next);
        },
        [resolvedMessageId, setThinkingExpanded],
    );
    if (!message) return null;

    const controlledThinking =
        message.kind === 'agent-text' &&
        message.isThinking === true &&
        resolveThinkingExpanded != null &&
        setThinkingExpanded != null;
    const rollbackRanges = props.rollbackRanges ?? EMPTY_ROLLBACK_RANGES;
    const historical = isMessageRolledBack({ message, rollbackRanges });
    const canUseParentCommon = effectiveSessionId === props.sessionId && hasTranscriptSessionCommonProps(props);
    const messageView = canUseParentCommon ? (
        <MessageViewWithSessionCommon
            message={message}
            hideProvenanceAttribution={props.hideProvenanceAttribution}
            messageRevision={props.getMessageRevisionById?.(message.id) ?? null}
            metadata={props.metadata}
            sessionId={effectiveSessionId}
            serverId={props.toolChromeCommon?.serverId}
            forcePermissionPromptsInTranscript={props.forcePermissionPromptsInTranscript}
            approvalRequests={props.approvalRequests}
            activeThinkingMessageId={props.activeThinkingMessageId}
            thinkingExpanded={controlledThinking ? resolveThinkingExpanded(message.id) : undefined}
            onThinkingExpandedChange={controlledThinking ? handleThinkingExpandedChange : undefined}
            interaction={effectiveInteraction}
            historical={historical}
            rollbackAction={props.resolveRollbackAction?.(message.id) ?? null}
            messagePins={props.messagePins}
            onToggleMessagePin={props.onToggleMessagePin}
            onToggleToolPin={props.onToggleMessagePin}
            forkCommon={props.forkCommon}
            messageDisplayCommon={props.messageDisplayCommon}
            toolChromeCommon={props.toolChromeCommon}
            toolRouteCommon={props.toolRouteCommon}
        />
    ) : (
        <MessageView
            message={message}
            hideProvenanceAttribution={props.hideProvenanceAttribution}
            messageRevision={props.getMessageRevisionById?.(message.id) ?? null}
            metadata={props.metadata}
            sessionId={effectiveSessionId}
            serverId={props.toolChromeCommon?.serverId}
            forcePermissionPromptsInTranscript={props.forcePermissionPromptsInTranscript}
            approvalRequests={props.approvalRequests}
            activeThinkingMessageId={props.activeThinkingMessageId}
            thinkingExpanded={controlledThinking ? resolveThinkingExpanded(message.id) : undefined}
            onThinkingExpandedChange={controlledThinking ? handleThinkingExpandedChange : undefined}
            interaction={effectiveInteraction}
            historical={historical}
            rollbackAction={props.resolveRollbackAction?.(message.id) ?? null}
            messagePins={props.messagePins}
            onToggleMessagePin={props.onToggleMessagePin}
            onToggleToolPin={props.onToggleMessagePin}
        />
    );

    return (
        <View testID={`${TRANSCRIPT_WEB_MESSAGE_PREPEND_ANCHOR_TEST_ID_PREFIX}${message.id}`}>
            <View testID={`transcript-message-${message.id}`}>
                <TranscriptEnterWrapper id={message.id} createdAt={message.createdAt}>
                    <TranscriptOriginSourceProvider originSessionId={effectiveSessionId} readOnly={origin?.isReadOnlyContext === true} visualContext={origin?.visualContext}>
                        {props.showToolSteps
                            ? <ShowTurnStepsContext.Provider value={props.showToolSteps}>{messageView}</ShowTurnStepsContext.Provider>
                            : messageView}
                    </TranscriptOriginSourceProvider>
                </TranscriptEnterWrapper>
            </View>
        </View>
    );
});

function resolveActiveThinkingMessageIdForTurnMessage(messageId: string, activeThinkingMessageId: string | null): string | null {
    return messageId === activeThinkingMessageId ? activeThinkingMessageId : null;
}

type TurnViewProps = Readonly<{
    turn: TranscriptTurn;
    toolStepsDisclosure?: { messageId: string; show: () => void };
    metadata: Metadata | null;
    sessionId: string;
    serverId?: string | null;
    /** The quiet-turn header owns its user provenance chip in this composition. */
    hideUserProvenanceAttribution?: boolean;
    forcePermissionPromptsInTranscript?: boolean;
    activeThinkingMessageId: string | null;
    getMessageById?: (messageId: string) => Message | null;
    getMessageRevisionById?: (messageId: string) => number | null;
    getMessageOrigin?: TranscriptItemOriginLookup;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    expandedToolCallsAnchorMessageIds: ReadonlySet<string>;
    setToolCallsGroupExpanded: (params: { toolCallsGroupId: string; toolMessageIds: readonly string[]; expanded: boolean }) => void;
    resolveThinkingExpanded?: (messageId: string) => boolean;
    setThinkingExpanded?: (messageId: string, expanded: boolean) => void;
    interaction: TranscriptInteraction;
    rollbackRanges?: readonly SessionRollbackRangeV1[];
    resolveRollbackAction?: (messageId: string) => TranscriptRollbackAction | null;
    messagePins?: readonly PersistedSessionMessagePinV1[];
    onToggleMessagePin?: (pin: PersistedSessionMessagePinV1) => void;
}>;

export const TurnView = React.memo((props: TurnViewProps) => {
    const transcriptSessionCommon = useTranscriptSessionCommon();

    return (
        <TurnViewWithSessionCommon
            {...props}
            forkCommon={transcriptSessionCommon.fork}
            messageDisplayCommon={transcriptSessionCommon.messageDisplay}
            toolChromeCommon={transcriptSessionCommon.toolChrome}
            toolRouteCommon={transcriptSessionCommon.toolRoute}
        />
    );
});

export const TurnViewWithSessionCommon = React.memo((props: TurnViewProps & TranscriptSessionCommonProps) => {
    // A turn stacks its rows like the list does: the space after a run row is decided from the row after it.
    const { theme, rt } = useUnistyles();
    const rhythmLayout = resolveTranscriptRhythmLayout(rt.breakpoint);
    const toolRowsAreRuns = props.toolChromeCommon.toolViewTimelineChromeMode === 'activity_feed';
    const getMessageById = props.getMessageById ?? RETURN_NULL_MESSAGE;
    const sessionThinkingDisplayMode = props.messageDisplayCommon.sessionThinkingDisplayMode;
    const runRowTrailingGaps = React.useMemo(
        () => buildTranscriptRunRowTrailingGaps({
            items: props.turn.content.map((content) => content.kind === 'message'
                ? { id: content.messageId, kind: 'message' as const, messageId: content.messageId }
                : { id: content.id, kind: content.kind }),
            orientation: 'standard',
            getMessageById,
            toolRowsAreRuns,
            isThinkingFolded: createThinkingFoldedPredicate(sessionThinkingDisplayMode, props.resolveThinkingExpanded),
            layout: rhythmLayout,
            space: theme.space,
        }),
        [getMessageById, props.resolveThinkingExpanded, props.turn.content, rhythmLayout, sessionThinkingDisplayMode, theme.space, toolRowsAreRuns],
    );
    return (
        <View testID="transcript-turn" style={styles.container}>
            {props.turn.userMessageId ? (
                <TurnMessageRow
                    sessionId={props.sessionId}
                    messageId={props.turn.userMessageId}
                    showToolSteps={props.toolStepsDisclosure?.messageId === props.turn.userMessageId ? props.toolStepsDisclosure?.show : undefined}
                    hideProvenanceAttribution={props.hideUserProvenanceAttribution}
                    metadata={props.metadata}
                    forcePermissionPromptsInTranscript={props.forcePermissionPromptsInTranscript}
                    activeThinkingMessageId={resolveActiveThinkingMessageIdForTurnMessage(props.turn.userMessageId, props.activeThinkingMessageId)}
                    getMessageById={props.getMessageById}
                    getMessageRevisionById={props.getMessageRevisionById}
                    getMessageOrigin={props.getMessageOrigin}
                    approvalRequests={props.approvalRequests}
                    resolveThinkingExpanded={props.resolveThinkingExpanded}
                    setThinkingExpanded={props.setThinkingExpanded}
                    interaction={props.interaction}
                    rollbackRanges={props.rollbackRanges}
                    resolveRollbackAction={props.resolveRollbackAction}
                    messagePins={props.messagePins}
                    onToggleMessagePin={props.onToggleMessagePin}
                    forkCommon={props.forkCommon}
                    messageDisplayCommon={props.messageDisplayCommon}
                    toolChromeCommon={props.toolChromeCommon}
                    toolRouteCommon={props.toolRouteCommon}
                />
            ) : null}
            {props.turn.content.map((c) => {
                if (c.kind === 'message') {
                    const gapStyle = runRowTrailingGapStyle(runRowTrailingGaps.get(c.messageId));
                    const row = (
                        <TurnMessageRow
                            key={c.messageId}
                            sessionId={props.sessionId}
                            messageId={c.messageId}
                            showToolSteps={props.toolStepsDisclosure?.messageId === c.messageId ? props.toolStepsDisclosure?.show : undefined}
                            metadata={props.metadata}
                            forcePermissionPromptsInTranscript={props.forcePermissionPromptsInTranscript}
                            activeThinkingMessageId={resolveActiveThinkingMessageIdForTurnMessage(c.messageId, props.activeThinkingMessageId)}
                            getMessageById={props.getMessageById}
                            getMessageRevisionById={props.getMessageRevisionById}
                            getMessageOrigin={props.getMessageOrigin}
                            approvalRequests={props.approvalRequests}
                            resolveThinkingExpanded={props.resolveThinkingExpanded}
                            setThinkingExpanded={props.setThinkingExpanded}
                            interaction={props.interaction}
                            rollbackRanges={props.rollbackRanges}
                            resolveRollbackAction={props.resolveRollbackAction}
                            messagePins={props.messagePins}
                            onToggleMessagePin={props.onToggleMessagePin}
                            forkCommon={props.forkCommon}
                            messageDisplayCommon={props.messageDisplayCommon}
                            toolChromeCommon={props.toolChromeCommon}
                            toolRouteCommon={props.toolRouteCommon}
                        />
                    );
                    return gapStyle ? <View key={c.messageId} style={gapStyle}>{row}</View> : row;
                }
                const origin = props.getMessageOrigin?.(c.toolMessageIds[0] ?? '') ?? null;
                const interaction = deriveReadOnlyTranscriptInteraction(props.interaction, origin?.isReadOnlyContext === true);
                return (
                    <View key={c.id} style={runRowTrailingGapStyle(runRowTrailingGaps.get(c.id))}>
                    <TranscriptOriginSourceProvider originSessionId={origin?.sessionId} readOnly={origin?.isReadOnlyContext === true} visualContext={origin?.visualContext}>
                    <ToolCallsGroupRowWithSessionCommon
                        sessionId={props.sessionId}
                        toolCallsGroupId={c.id}
                        toolMessageIds={c.toolMessageIds}
                        metadata={props.metadata}
                        forcePermissionPromptsInTranscript={props.forcePermissionPromptsInTranscript}
                        getMessageById={props.getMessageById}
                        approvalRequests={props.approvalRequests}
                        expanded={c.toolMessageIds.some((id) => props.expandedToolCallsAnchorMessageIds.has(id))}
                        onSetExpanded={props.setToolCallsGroupExpanded}
                        interaction={interaction}
                        messagePins={props.messagePins}
                        onToggleToolPin={props.onToggleMessagePin}
                        forkCommon={props.forkCommon}
                        messageDisplayCommon={props.messageDisplayCommon}
                        toolChromeCommon={props.toolChromeCommon}
                        toolRouteCommon={props.toolRouteCommon}
                    />
                    </TranscriptOriginSourceProvider>
                    </View>
                );
            })}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
    },
}));
