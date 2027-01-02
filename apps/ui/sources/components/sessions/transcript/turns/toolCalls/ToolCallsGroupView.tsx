import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { glassContentFill } from '@/components/ui/glass/glassSurfacePaint';

import type { ToolCallMessage } from "@happier-dev/session-core/messages";
import type { PersistedSessionMessagePinV1 } from "@happier-dev/session-core/pins";
import type { Metadata } from '@happier-dev/session-core/state';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';

import { TranscriptEnterWrapper } from '@/components/sessions/transcript/motion/TranscriptEnterWrapper';
import { TranscriptCollapsible } from '@/components/sessions/transcript/motion/TranscriptCollapsible';
import { isReadOnlyTranscriptPermissionReason, type TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { useEnsureSidechainsLoaded } from '@/hooks/session/useEnsureSidechainsLoaded';
import { resolveTranscriptToolCallsCollapsedPreviewCount } from '@/sync/domains/settings/transcriptToolCallsCollapsedPreviewCount';
import { useToolMessagesInFlight } from '@/components/tools/shell/presentation/useToolCallsInFlight';
import { resolveToolCallsGroupRunLine } from '@/components/sessions/transcript/toolCalls/toolCallsGroupRunLine';
import { resolveToolCallsGroupPresentation } from '@/components/sessions/transcript/toolCalls/resolveToolCallsGroupPresentation';
import {
    resolveTranscriptToolRouteMessageId,
    useTranscriptSessionCommon,
    type TranscriptForkCommon,
    type TranscriptMessageDisplayCommon,
    type TranscriptToolChromeCommon,
    type TranscriptToolRouteCommon,
} from '@/components/sessions/transcript/transcriptSessionCommon';
import { TRANSCRIPT_WEB_TOOL_CALL_PREPEND_ANCHOR_TEST_ID_PREFIX } from '@/components/sessions/transcript/webTranscriptPrependAnchor';
import { renderGroupedToolCallRowContent } from '@/components/sessions/transcript/toolCalls/units/groupedToolCallRowContent';
import { resolveGroupedPreviewSidechainIds } from '@/components/sessions/transcript/toolCalls/units/groupedToolCallRowRenderDecision';
import { resolveToolRowPinAction } from '@/components/sessions/transcript/toolCalls/ToolCallPinAction';
import {
    ToolCallsGroupExpandMoreChrome,
    ToolCallsGroupHeaderChrome,
    groupTrailingColumnPx,
    type ToolCallsGroupStatus,
    type ToolCallsGroupSummary,
} from '@/components/sessions/transcript/toolCalls/units/toolCallsGroupChrome';

type ToolCallsGroupViewProps = Readonly<{
    id: string;
    status: ToolCallsGroupStatus;
    outcomes?: ToolCallsGroupSummary;
    toolMessages: ToolCallMessage[];
    toolMessagesInFlight?: readonly ToolCallMessage[];
    metadata: Metadata | null;
    sessionId: string;
    forcePermissionPromptsInTranscript?: boolean;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    expanded: boolean;
    setExpanded: (expanded: boolean) => void;
    messagePins?: readonly PersistedSessionMessagePinV1[];
    onToggleToolPin?: (pin: PersistedSessionMessagePinV1) => void;
    interaction: TranscriptInteraction;
}>;

type ToolCallsGroupViewWithSessionCommonProps = ToolCallsGroupViewProps & Readonly<{
    forkCommon: TranscriptForkCommon;
    messageDisplayCommon: TranscriptMessageDisplayCommon;
    toolChromeCommon: TranscriptToolChromeCommon;
    toolRouteCommon: TranscriptToolRouteCommon;
}>;

const EMPTY_PREVIEW_MESSAGES: readonly ToolCallMessage[] = [];

export const ToolCallsGroupView = React.memo((props: ToolCallsGroupViewProps) => {
    const transcriptSessionCommon = useTranscriptSessionCommon();
    const forkCommon = React.useMemo(() => transcriptSessionCommon.fork, [
        transcriptSessionCommon.fork.executionRunsEnabled,
        transcriptSessionCommon.fork.sessionForkSupportSource,
        transcriptSessionCommon.fork.sessionReplayEnabled,
        transcriptSessionCommon.fork.sessionReplayMaxSeedChars,
        transcriptSessionCommon.fork.sessionReplayStrategy,
        transcriptSessionCommon.fork.sessionReplaySummaryRunnerV1,
    ]);
    const messageDisplayCommon = React.useMemo(() => transcriptSessionCommon.messageDisplay, [
        transcriptSessionCommon.messageDisplay.sessionThinkingDisplayMode,
        transcriptSessionCommon.messageDisplay.sessionThinkingInlineChrome,
        transcriptSessionCommon.messageDisplay.sessionThinkingInlinePresentation,
        transcriptSessionCommon.messageDisplay.transcriptMessageTimestampDisplayMode,
        transcriptSessionCommon.messageDisplay.transcriptMessagePinActionEnabled,
        transcriptSessionCommon.messageDisplay.transcriptStreamingMarkdownRenderingEnabled,
        transcriptSessionCommon.messageDisplay.transcriptStreamingPartialOutputEnabled,
        transcriptSessionCommon.messageDisplay.transcriptStreamingSettleDelayMs,
        transcriptSessionCommon.messageDisplay.transcriptStreamingSmoothingEnabled,
        transcriptSessionCommon.messageDisplay.workspacePath,
        transcriptSessionCommon.messageDisplay.transcriptDensity,
    ]);
    const toolChromeCommon = React.useMemo(() => transcriptSessionCommon.toolChrome, [
        transcriptSessionCommon.toolChrome.toolViewTimelineChromeMode,
        transcriptSessionCommon.toolChrome.transcriptToolCallsCollapsedPreviewCount,
        transcriptSessionCommon.toolChrome.transcriptToolCallsGroupShowBackground,
        transcriptSessionCommon.toolChrome.showToolCalls,
    ]);
    const toolRouteCommon = React.useMemo(() => transcriptSessionCommon.toolRoute, [
        transcriptSessionCommon.toolRoute.reducerState,
    ]);

    return (
        <ToolCallsGroupViewWithSessionCommon
            {...props}
            forkCommon={forkCommon}
            messageDisplayCommon={messageDisplayCommon}
            toolChromeCommon={toolChromeCommon}
            toolRouteCommon={toolRouteCommon}
        />
    );
});

export const ToolCallsGroupViewWithSessionCommon = React.memo((props: ToolCallsGroupViewWithSessionCommonProps) => {
    const transcriptSource = useSessionTranscriptSource();
    const { theme } = useUnistyles();
    const {
        toolViewTimelineChromeMode,
        transcriptToolCallsCollapsedPreviewCount,
        transcriptToolCallsGroupShowBackground,
    } = props.toolChromeCommon;
    const normalizedChromeMode = toolViewTimelineChromeMode === 'activity_feed' ? 'activity_feed' : 'cards';
    const { reducerState } = props.toolRouteCommon;
    const expanded = props.expanded === true;
    const count = props.toolMessages.length;
    const createdAt = props.toolMessages[0]?.createdAt ?? Date.now();
    const collapsibleId = `toolCallsGroup:${props.id}`;
    const showFeedBackground = normalizedChromeMode === 'activity_feed' && transcriptToolCallsGroupShowBackground === true;
    const feedBackgroundStyle = showFeedBackground
        ? {
            borderRadius: theme.borderRadius.xl,
            backgroundColor: glassContentFill(theme.colors.feed?.card?.background ?? theme.colors.surface.elevated, theme.colors),
            overflow: 'hidden' as const,
            paddingHorizontal: theme.space.s10,
            paddingVertical: theme.space.s6,
        }
        : null;
    const previewCount = resolveTranscriptToolCallsCollapsedPreviewCount(transcriptToolCallsCollapsedPreviewCount);
    const presentation = React.useMemo(() => {
        return resolveToolCallsGroupPresentation({ toolCalls: props.toolMessages, expanded, collapsedPreviewCount: previewCount,
            showToolCalls: props.toolChromeCommon.showToolCalls });
    }, [expanded, previewCount, props.toolMessages, props.toolChromeCommon.showToolCalls]);
    const previewMessages = expanded ? EMPTY_PREVIEW_MESSAGES : presentation.visibleToolCalls;
    const density = props.messageDisplayCommon.transcriptDensity ?? 'full';
    const localToolMessagesInFlight = useToolMessagesInFlight(props.toolMessagesInFlight ? EMPTY_PREVIEW_MESSAGES : props.toolMessages);
    const toolMessagesInFlight = props.toolMessagesInFlight ?? localToolMessagesInFlight;
    const runLine = React.useMemo(() => resolveToolCallsGroupRunLine({
        toolMessages: toolMessagesInFlight,
        metadata: props.metadata,
        density,
        expanded,
        previewCount,
        showToolCalls: props.toolChromeCommon.showToolCalls,
    }), [density, expanded, previewCount, props.metadata, props.toolChromeCommon.showToolCalls, toolMessagesInFlight]);
    const { hiddenCount, showExpandMore: showExpandButton, showBody } = presentation;
    const showCollapsedPreview = previewMessages.length > 0;
    const { setExpanded } = props;
    const onToggleExpanded = React.useCallback(() => setExpanded(!expanded), [expanded, setExpanded]);
    const onExpand = React.useCallback(() => setExpanded(true), [setExpanded]);
    const previewSidechainIds = React.useMemo(() => {
        return resolveGroupedPreviewSidechainIds({
            chromeMode: normalizedChromeMode,
            previewMessages,
        });
    }, [normalizedChromeMode, previewMessages]);

    useEnsureSidechainsLoaded({
        enabled: !expanded && previewSidechainIds.length > 0 && transcriptSource.loadSidechain !== null,
        sessionId: props.sessionId,
        loadSidechain: transcriptSource.loadSidechain,
        sidechainIds: previewSidechainIds,
    });

    const resolveToolRouteMessageId = React.useCallback((message: ToolCallMessage) => {
        return resolveTranscriptToolRouteMessageId(message, { reducerState });
    }, [reducerState]);
    const pinActionEnabled = props.messageDisplayCommon.transcriptMessagePinActionEnabled;
    const renderToolPinAction = React.useCallback((message: ToolCallMessage, nestedMessageId: string | undefined) => (
        resolveToolRowPinAction({
            sessionId: props.sessionId,
            seq: message.seq ?? null,
            transcriptBlockIndex: message.transcriptBlockIndex ?? null,
            routeMessageId: nestedMessageId ?? null,
            pins: props.messagePins,
            pinActionEnabled,
            readOnlyContext: isReadOnlyTranscriptPermissionReason(props.interaction.permissionDisabledReason),
            onTogglePin: props.onToggleToolPin,
            testID: `transcript-tool-call-pin:${message.id}`,
        })
    ), [pinActionEnabled, props.interaction.permissionDisabledReason, props.messagePins, props.onToggleToolPin, props.sessionId]);

    return (
        <View
            testID="transcript-tool-calls-group"
            style={[
                styles.container,
                normalizedChromeMode === 'activity_feed'
                    ? (showFeedBackground ? feedBackgroundStyle : styles.containerFeed)
                    : styles.containerCards,
            ]}
        >
            <ToolCallsGroupHeaderChrome
                chromeMode={normalizedChromeMode}
                status={props.status}
                outcomes={props.outcomes}
                count={count}
                expanded={expanded}
                onToggleExpanded={onToggleExpanded}
                showToolCalls={props.toolChromeCommon.showToolCalls}
                hasVisibleTools={showBody}
                runLine={runLine}
            />

            {showBody ? <View style={[styles.contentRow, normalizedChromeMode === 'activity_feed' ? styles.contentRowFeed : styles.contentRowCards]}>
                <View style={styles.contentGutter}>
                    <View style={styles.gutterLine} />
                </View>
                <View style={styles.contentBody}>
                    {showExpandButton || showCollapsedPreview ? (
                        <View style={[styles.preview, normalizedChromeMode === 'activity_feed' && !showFeedBackground ? styles.previewFeed : styles.previewCards]}>
                            {showCollapsedPreview ? previewMessages.map((m) => {
                                const nestedMessageId = resolveToolRouteMessageId(m);
                                const toolPinAction = renderToolPinAction(m, nestedMessageId);
                                return (
                                <View
                                    key={`preview:${m.id}`}
                                    testID={`${TRANSCRIPT_WEB_TOOL_CALL_PREPEND_ANCHOR_TEST_ID_PREFIX}${m.id}`}
                                >
                                    <View
                                        testID="transcript-tool-calls-preview-row"
                                        style={[styles.previewRow, normalizedChromeMode === 'activity_feed' ? styles.previewRowFeed : styles.previewRowCards]}
                                    >
                                        {renderGroupedToolCallRowContent({
                                            message: m,
                                            chromeMode: normalizedChromeMode,
                                            groupExpanded: false,
                                            metadata: props.metadata,
                                            sessionId: props.sessionId,
                                            nestedMessageId,
                                            forcePermissionPromptsInTranscript: props.forcePermissionPromptsInTranscript,
                                            approvalRequests: props.approvalRequests,
                                            messagePins: props.messagePins,
                                            onToggleToolPin: props.onToggleToolPin,
                                            toolPinAction,
                                            interaction: props.interaction,
                                            forkCommon: props.forkCommon,
                                            messageDisplayCommon: props.messageDisplayCommon,
                                            toolChromeCommon: props.toolChromeCommon,
                                        })}
                                    </View>
                                </View>
                                );
                            }) : null}
                            {showExpandButton ? (
                                <ToolCallsGroupExpandMoreChrome hiddenCount={hiddenCount} onExpand={onExpand} />
                            ) : null}
                        </View>
                    ) : null}

                    {expanded ? (
                        <TranscriptCollapsible id={collapsibleId} createdAt={createdAt} expanded={expanded}>
                            <View style={[styles.body, normalizedChromeMode === 'activity_feed' && !showFeedBackground ? styles.bodyFeed : styles.bodyCards]}>
                                {props.toolMessages.map((m) => {
                                    const nestedMessageId = resolveToolRouteMessageId(m);
                                    const toolPinAction = renderToolPinAction(m, nestedMessageId);
                                    return (
                                    <TranscriptEnterWrapper key={m.id} id={m.id} createdAt={m.createdAt}>
                                        <View
                                            testID={`${TRANSCRIPT_WEB_TOOL_CALL_PREPEND_ANCHOR_TEST_ID_PREFIX}${m.id}`}
                                        >
                                            <View
                                                testID="transcript-tool-calls-tool-row"
                                                style={[styles.toolRow, normalizedChromeMode === 'activity_feed' ? styles.toolRowFeed : styles.toolRowCards]}
                                            >
                                                {renderGroupedToolCallRowContent({
                                                    message: m,
                                                    chromeMode: normalizedChromeMode,
                                                    groupExpanded: expanded,
                                                    metadata: props.metadata,
                                                    sessionId: props.sessionId,
                                                    nestedMessageId,
                                                    forcePermissionPromptsInTranscript: props.forcePermissionPromptsInTranscript,
                                                    approvalRequests: props.approvalRequests,
                                                    messagePins: props.messagePins,
                                                    onToggleToolPin: props.onToggleToolPin,
                                                    toolPinAction,
                                                    interaction: props.interaction,
                                                    forkCommon: props.forkCommon,
                                                    messageDisplayCommon: props.messageDisplayCommon,
                                                    toolChromeCommon: props.toolChromeCommon,
                                                })}
                                            </View>
                                        </View>
                                    </TranscriptEnterWrapper>
                                    );
                                })}
                            </View>
                        </TranscriptCollapsible>
                    ) : null}
                </View>
            </View> : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    // A group is a run: it leaves no space of its own below; its list decides the space after it from the
    // row that follows (`transcriptRowRhythm.ts`).
    container: {
        marginHorizontal: theme.space.s16,
    },
    containerCards: {
        borderRadius: theme.borderRadius.xl,
        backgroundColor: glassContentFill(theme.colors.surface.inset, theme.colors),
        overflow: 'hidden',
    },
    containerFeed: {
        borderRadius: 0,
        backgroundColor: 'transparent',
        overflow: 'visible',
    },
    contentRow: {
        flexDirection: 'row',
        alignItems: 'stretch',
    },
    contentRowFeed: {},
    contentRowCards: {
        paddingBottom: theme.space.s6,
    },
    contentGutter: {
        width: 18,
        alignItems: 'center',
    },
    gutterLine: {
        flex: 1,
        width: 2,
        borderRadius: 2,
        backgroundColor: theme.colors.message.event.foreground,
        opacity: 0.1,
        marginBottom: theme.space.s6
    },
    contentBody: {
        flex: 1,
        minWidth: 0,
        paddingLeft: theme.space.s6,
        paddingRight: groupTrailingColumnPx(theme.space),
    },
    preview: {
        paddingBottom: theme.space.s6,
    },
    previewCards: {
        paddingHorizontal: 0,
    },
    previewFeed: {
        paddingHorizontal: 0,
    },
    previewRow: {
    },
    previewRowCards: {
        marginHorizontal: 0,
    },
    previewRowFeed: {
        marginHorizontal: 0,
    },
    body: {
        paddingBottom: theme.space.s6,
    },
    bodyCards: {},
    bodyFeed: {},
    toolRow: {
    },
    toolRowCards: {
        marginHorizontal: 0,
        marginBottom: 0,
    },
    toolRowFeed: {
        marginHorizontal: 0,
        marginBottom: 0,
    },
}));
