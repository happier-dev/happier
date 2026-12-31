import { TranscriptToolResultCard } from '@/components/sessions/transcript/references/TranscriptToolResultCard';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useTranscriptRowContentDemand } from '@/components/sessions/transcript/viewport/visibility/TranscriptRowContentDemand';
import * as React from 'react';
import { useOpenSubAgentRun } from '@/components/tools/renderers/workflow/useOpenSubAgentRun';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { Message, ToolCall } from "@happier-dev/session-core/messages";
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import type { Metadata } from '@happier-dev/session-core/state';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';

import { resolveToolViewDetailLevel } from '@/components/tools/normalization/policy/resolveToolViewDetailLevel';
import { useToolFeedRowDisplaySettings, type ToolViewDisplaySettings } from './toolViewDisplaySettings';
import { ToolInlineBody } from '@/components/tools/shell/views/ToolInlineBody';
import { TranscriptCollapsible } from '@/components/sessions/transcript/motion/TranscriptCollapsible';
import { buildToolHeaderModel } from '@/components/tools/shell/presentation/buildToolHeaderModel';
import { useContributedActionCallTitle } from '@/components/tools/renderers/system/contributedActionCallTitle';
import { deriveToolTimelineDensity } from '@/components/tools/normalization/policy/deriveToolTimelineDensity';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { useToolCallWaitsForMessage } from '@/components/tools/shell/presentation/useToolCallsInFlight';
import {
    isPendingUserActionRequest,
    resolvePermissionPromptSurface,
    shouldShowGenericPermissionPromptForRequest,
} from '@/utils/sessions/permissions/permissionPromptPolicy';
import { t } from '@/text';
import {
    resolveToolViewDetailLevelDefaultForChromeMode,
    resolveToolViewExpandedDetailLevelDefaultForChromeMode,
    type ToolViewDetailLevelSetting,
    type ToolViewExpandedDetailLevelSetting,
} from '@/components/tools/normalization/policy/resolveToolViewDetailDefaultsForChromeMode';
import { resolveToolTimelineHeaderText, ToolTimelineRowHeader } from '@/components/tools/shell/views/timeline/ToolTimelineRowHeader';
import { TranscriptJumpAttention } from '@/components/sessions/transcript/navigation/TranscriptJumpHighlightOverlay';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ToolRowPinAction } from '@/components/sessions/transcript/toolCalls/ToolCallPinAction';
import { useEnsureSidechainsLoaded } from '@/hooks/session/useEnsureSidechainsLoaded';
import { resolveToolTranscriptSidechainId } from './resolveToolTranscriptSidechainId';
import {
    SidechainHydrationInlineStatus,
    shouldShowSidechainHydrationInlineStatus,
} from './SidechainHydrationInlineStatus';
import { isGenericSubAgentToolName, isSubAgentTranscriptToolName } from '@happier-dev/protocol/tools/v2';
import { buildToolCallMessageRouteId } from "@happier-dev/session-core/messages";
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { PendingPromptDot, PendingPromptPointer } from '../permissions/PendingPromptPointer';
import { useToolKeptAnswer } from '../permissions/useToolKeptAnswer';
import { readOfferedPlanAnswer } from '@/components/sessions/plans/offeredPlanAnswer';
import { NativePlanApprovalScope } from '@/components/sessions/plans/NativePlanApprovalScope';
import { renderToolPermissionFooter } from '../permissions/renderToolPermissionFooter';
import { McpAlwaysAllowSettledLineReporter } from '../permissions/McpAlwaysAllowDecision';
import { usePendingPromptLanding } from '../permissions/usePendingPromptPrimaryFocus';
import { resolvePermissionRequestId } from '@/components/tools/renderers/core/resolvePermissionRequestId';
import { ApprovalPromptCard } from '../approvals/ApprovalPromptCard';
import { ScriptChildPrompt } from './ScriptChildPrompt';
import { isToolCallOnOfflineMachine, resolveInactiveSessionToolCallFailure } from '../permissions/resolveInactiveSessionToolCallFailure';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';
import { resolveToolErrorSummary } from '@/components/tools/shell/presentation/resolveToolErrorSummary';
import { resolveToolInlineErrorDisplay } from '@/components/tools/shell/presentation/resolveToolInlineErrorDisplay';
import { PermissionAnswerOutcomeStatus, resolveStoppedToolCallLabel, ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { readHappierActionCallId } from '@/components/sessions/transcript/references/happierActionToolResult';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { formatApprovalStatusLabel, formatToolPermissionDecisionLabel, resolveNativePermissionAnswer } from '@/components/approvals/approvalStatusLabel';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { buildApprovalToolCallLocation, selectScriptChildApprovalRequest, selectMatchingToolApprovalRequests, selectToolResultApprovalRequests, readDeclinedApprovalAtCall, readToolOutputText } from './toolApprovalPromptMatching';
import { isRaisedQuestion, questionBodySaysItEnded } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { QuestionStandsAlone } from '@/components/tools/renderers/workflow/QuestionCard';
import { isAskUserQuestionToolName } from '@happier-dev/protocol/activity/agentRequestSummary';
import { resolveToolPermissionTerminalErrorMessage } from '@/components/tools/shell/permissions/resolveToolPermissionTerminalErrorMessage';
import {
    TranscriptRowSeqProvider,
    useHistoricalTranscriptAgentId,
} from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import { readTranscriptProjectCommandCall } from '@/components/sessions/transcript/references/transcriptProjectCommandReference';
import { ProjectCommandToolTimelineRowHeader } from './timeline/ProjectCommandToolTimelineRowHeader';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { useTranscriptFindRow } from '@/components/sessions/transcript/find/TranscriptFindContext';

const TOOL_TIMELINE_ROW_HIGHLIGHT_RADIUS = 10;
const EMPTY_MESSAGES: Message[] = [];
const EMPTY_SIDECHAIN_IDS: readonly string[] = Object.freeze([]);

type ToolTimelineRowProps = {
    /** Result content mounted only while this tool's existing disclosure is expanded. */
    children?: React.ReactNode;
    tool: ToolCall;
    metadata: Metadata | null;
    messages?: Message[];
    sessionId?: string;
    serverId?: string;
    messageId?: string;
    /** Row seq, so a seq-targeted transcript jump can land its highlight here. */
    jumpHighlightSeq?: number | null;
    headerAction?: ToolRowPinAction | null;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    forcePermissionPromptsInTranscript?: boolean;
    interaction?: {
        canSendMessages: boolean;
        canApprovePermissions: boolean;
        permissionDisabledReason?: TranscriptPermissionDisabledReason;
        machineOffline?: boolean;
        processLost?: boolean;
        machinePowerWord?: string;
    };
};

/**
 * A tool call as an activity-feed row. It reads its display settings from the store unless
 * `displaySettings` is given (settings previews); the choice is fixed for a given caller, so the
 * row never switches between the two while mounted.
 */
export const ToolTimelineRow = React.memo((props: ToolTimelineRowProps & { displaySettings?: ToolViewDisplaySettings }) => (
    props.displaySettings
        ? <ToolTimelineRowContent {...props} displaySettings={props.displaySettings} />
        : <ToolTimelineRowWithStoreSettings {...props} />
));

const ToolTimelineRowWithStoreSettings = React.memo((props: ToolTimelineRowProps) => {
    const displaySettings = useToolFeedRowDisplaySettings();
    return <ToolTimelineRowContent {...props} displaySettings={displaySettings} />;
});

const ToolTimelineRowContent = React.memo((props: ToolTimelineRowProps & { displaySettings: ToolViewDisplaySettings }) => {
    const contentDemand = useTranscriptRowContentDemand();
    const { theme } = useUnistyles();
    const transcriptSource = useSessionTranscriptSource();
    const sourceInteraction = transcriptSource.useInteraction();
    const interaction = props.interaction ?? sourceInteraction;
    // The canonical transcript row sequence. It already reaches this component
    // for jump targeting; historical Agent attribution is its second reader, and
    // it is published to the whole tool subtree so the body, the permission
    // footer and the full view resolve the same Agent without six layers of
    // prop drilling.
    const transcriptSeq = props.jumpHighlightSeq ?? null;
    const historicalAgentId = useHistoricalTranscriptAgentId(transcriptSeq);

    const toolForSession = React.useMemo(() => {
        return resolveInactiveSessionToolCallFailure({
            tool: props.tool,
            permissionDisabledReason: interaction.permissionDisabledReason,
            machineOffline: interaction.machineOffline,
            processLost: interaction.processLost,
        });
    }, [interaction.machineOffline, interaction.processLost, interaction.permissionDisabledReason, props.tool]);
    const isMachineOffline = isToolCallOnOfflineMachine({ ...interaction, tool: props.tool });

    const contributedActionTitle = useContributedActionCallTitle(toolForSession.name, toolForSession.input);
    const headerModel = React.useMemo(() => {
        return buildToolHeaderModel({
            tool: toolForSession,
            metadata: props.metadata,
            iconSize: 18,
            iconColorPrimary: theme.colors.text.primary,
            iconColorSecondary: theme.colors.text.secondary,
            historicalAgentId,
            contributedActionTitle,
            messages: props.messages,
        });
    }, [contributedActionTitle, historicalAgentId, props.messages, props.metadata, theme.colors.text.primary, theme.colors.text.secondary, toolForSession]);
    const toolForRendering = headerModel.toolForRendering;
    const pendingLanding = usePendingPromptLanding(resolvePermissionRequestId(toolForRendering), props.messageId, {
        turnId: toolForRendering.permission?.turnId,
        requestCreatedAt: toolForRendering.permission?.requestCreatedAt,
    }, true);
    const pendingLandingToken = props.messageId ? pendingLanding?.token : undefined;

    const {
        toolViewDetailLevelDefault,
        toolViewDetailLevelDefaultLocalControl,
        toolViewDetailLevelByToolName,
        toolViewTapAction,
        toolViewExpandedDetailLevelDefault,
        toolViewExpandedDetailLevelByToolName,
        toolViewTimelineFeedDefaultExpanded,
        permissionPromptSurface,
    } = props.displaySettings;

    // A command whose computer is away still asks, unless its Session was stopped.
    const isWaitingForPermission = headerModel.isWaitingForPermission && !(isMachineOffline && interaction.permissionDisabledReason === 'inactive');
    const isPendingUserAction = isPendingUserActionRequest({
        toolName: toolForRendering.name,
        requestKind: toolForRendering.permission?.kind,
        permissionStatus: toolForRendering.permission?.status,
    });
    // An answer the Home keeps for the computer asks nothing more; the row shows it, wherever the question was answered.
    const keptAnswer = useToolKeptAnswer(transcriptSource, toolForRendering);
    const answerWaits = keptAnswer.waits;
    const forceExpandedForPendingUserAction = isPendingUserAction || keptAnswer.notSentInBody;

    const initialIsExpandedRef = React.useRef<boolean>(toolViewTimelineFeedDefaultExpanded === true || forceExpandedForPendingUserAction || pendingLandingToken !== undefined);
    const [isExpanded, setIsExpanded] = React.useState<boolean>(initialIsExpandedRef.current);
    const [expandedByUser, setExpandedByUser] = React.useState<boolean>(false);
    const find = useTranscriptFindRow(props.messageId);
    const findBodyReveal = find?.reveal && find.reveal.blockId !== 'tool-title';
    const findRevealId = findBodyReveal ? find?.reveal?.requestId : undefined;
    React.useEffect(() => {
        if (findRevealId !== undefined) setIsExpanded(true);
    }, [findRevealId]);
    React.useEffect(() => {
        if (pendingLandingToken !== undefined) setIsExpanded(true);
    }, [pendingLandingToken]);

    React.useEffect(() => {
        if (!forceExpandedForPendingUserAction) return;
        setIsExpanded(true);
    }, [forceExpandedForPendingUserAction]);

    const routeMessageId = React.useMemo(() => {
        return buildToolCallMessageRouteId({
            toolId: typeof toolForRendering.id === 'string' ? toolForRendering.id : null,
            fallbackMessageId: props.messageId,
        });
    }, [props.messageId, toolForRendering.id]);

    const openRun = useOpenSubAgentRun({ tool: toolForRendering, sessionId: props.sessionId, serverId: props.serverId, navigate: transcriptSource.navigate });
    const handleOpen = React.useCallback(() => {
        if (openRun) { openRun(); return; }
        const sessionId = props.sessionId;
        if (!sessionId || !routeMessageId) return;
        navigateWithBlurOnWeb(() => {
            transcriptSource.navigate?.(buildScopedSessionRouteHref({
                sessionId,
                serverId: props.serverId,
                suffix: `/message/${encodeURIComponent(routeMessageId)}`,
            }));
        });
    }, [openRun, props.serverId, props.sessionId, routeMessageId, transcriptSource]);

    const canOpen = transcriptSource.navigate !== null && !!(openRun || (props.sessionId && routeMessageId));
    const primaryTapAction: 'expand' | 'open' =
        toolViewTapAction === 'open' && canOpen ? 'open' : 'expand';

    const handleToggleExpand = React.useCallback(() => {
        if (forceExpandedForPendingUserAction) return;
        const next = !isExpanded;
        setIsExpanded(next);
        setExpandedByUser(next);
    }, [forceExpandedForPendingUserAction, isExpanded]);

    const onPress = primaryTapAction === 'open' ? handleOpen : handleToggleExpand;

    const normalizedToolName = headerModel.normalizedToolName;
    const matchingApprovalRequests = React.useMemo(
        () => selectMatchingToolApprovalRequests({
                requests: props.approvalRequests,
                sessionId: props.sessionId,
                messageId: props.messageId,
                tool: toolForRendering,
                normalizedToolName,
            }),
        [normalizedToolName, props.approvalRequests, props.messageId, props.sessionId, toolForRendering],
    );
    const resultApprovalRequests = selectToolResultApprovalRequests({
        matching: matchingApprovalRequests, requests: props.approvalRequests, tool: toolForRendering });
    const declinedApproval = readDeclinedApprovalAtCall(matchingApprovalRequests);
    const declinedApprovalShown = declinedApproval !== null;
    const statusText = headerModel.statusText;
    const shouldHideBodyPermanently = headerModel.shouldHideBodyPermanently;
    const shouldCollapseUnknownToolByDefault = headerModel.shouldCollapseUnknownToolByDefault;

    const normalizedToolViewDetailLevelDefaultSetting: ToolViewDetailLevelSetting =
        toolViewDetailLevelDefault === 'default' ||
        toolViewDetailLevelDefault === 'title' ||
        toolViewDetailLevelDefault === 'compact' ||
        toolViewDetailLevelDefault === 'summary' ||
        toolViewDetailLevelDefault === 'full'
            ? toolViewDetailLevelDefault
            : 'default';

    const normalizedToolViewExpandedDetailLevelDefaultSetting: ToolViewExpandedDetailLevelSetting =
        toolViewExpandedDetailLevelDefault === 'default' ||
        toolViewExpandedDetailLevelDefault === 'summary' ||
        toolViewExpandedDetailLevelDefault === 'full'
            ? toolViewExpandedDetailLevelDefault
            : 'default';

    const resolvedDetailLevelDefault = resolveToolViewDetailLevelDefaultForChromeMode({
        chromeMode: 'activity_feed',
        setting: normalizedToolViewDetailLevelDefaultSetting,
        toolName: normalizedToolName,
    });
    const resolvedExpandedDetailLevelDefault = resolveToolViewExpandedDetailLevelDefaultForChromeMode({
        chromeMode: 'activity_feed',
        setting: normalizedToolViewExpandedDetailLevelDefaultSetting,
        toolName: normalizedToolName,
    });

    const collapsedDetailLevel =
        toolForRendering.name.startsWith('mcp__') || shouldCollapseUnknownToolByDefault
            ? 'title'
            : resolveToolViewDetailLevel({
                  toolName: normalizedToolName,
                  toolInput: toolForRendering.input,
                  detailLevelDefault: resolvedDetailLevelDefault,
                  detailLevelDefaultLocalControl: toolViewDetailLevelDefaultLocalControl,
                  detailLevelByToolName: toolViewDetailLevelByToolName as any,
              });

    const expandedDetailLevel: 'summary' | 'full' =
        (toolViewExpandedDetailLevelByToolName as any)?.[normalizedToolName] ?? resolvedExpandedDetailLevelDefault;

    // One owner decides where a waiting prompt is answered; a Next landing reveals the call but leaves its answer in the tray.
    const channelAnswerApproval = matchingApprovalRequests.some(({ approval }) => approval.actionId === SEND_CHANNEL_ANSWER_ACTION_REF)
        ? SEND_CHANNEL_ANSWER_ACTION_REF : undefined;
    const resolvedPermissionPromptSurface = props.forcePermissionPromptsInTranscript
        ? 'transcript'
        : resolvePermissionPromptSurface(permissionPromptSurface, toolForRendering.name, channelAnswerApproval);
    const showPermissionPromptsInTranscript = resolvedPermissionPromptSurface === 'transcript';
    // Whoever answers a plan reads all of it, whatever the row shows of other calls.
    const planWaits = normalizedToolName === 'ExitPlanMode' && toolForRendering.permission?.status === 'pending'
        && toolForRendering.state !== 'completed' && !isPendingUserAction;
    // A question the agent raised is part of the conversation, not a call of a tool: it is always there to read, without a tool's name.
    const questionStandsAlone = isRaisedQuestion(toolForRendering);
    const effectiveIsExpanded = forceExpandedForPendingUserAction || planWaits || questionStandsAlone || pendingLandingToken !== undefined ? true : isExpanded;

    const transcriptSidechainId = React.useMemo(() => {
        return resolveToolTranscriptSidechainId({ tool: toolForRendering, normalizedToolName });
    }, [normalizedToolName, toolForRendering]);
    const sidechainIds = React.useMemo(
        () => (transcriptSidechainId ? [transcriptSidechainId] : EMPTY_SIDECHAIN_IDS),
        [transcriptSidechainId],
    );
    const isSubAgentTranscriptTool = isSubAgentTranscriptToolName(normalizedToolName);

    const sidechainHydration = useEnsureSidechainsLoaded({
        enabled:
            effectiveIsExpanded &&
            transcriptSource.loadSidechain !== null &&
            isSubAgentTranscriptTool,
        sessionId: props.sessionId,
        loadSidechain: transcriptSource.loadSidechain,
        sidechainIds,
    });
    const toolMessages = props.messages ?? EMPTY_MESSAGES;
    const sidechainHydrationStatus = transcriptSidechainId
        ? sidechainHydration.bySidechainId[transcriptSidechainId]?.status ?? sidechainHydration.status
        : sidechainHydration.status;
    const showSidechainHydrationStatus =
        effectiveIsExpanded &&
        isSubAgentTranscriptTool &&
        shouldShowSidechainHydrationInlineStatus({
            messageCount: toolMessages.length,
            sidechainId: transcriptSidechainId,
            status: sidechainHydrationStatus,
            toolFinished: props.tool.state !== 'running',
        });

    const effectiveDetailLevel = effectiveIsExpanded ? (findBodyReveal ? 'full' : expandedDetailLevel) : collapsedDetailLevel;
    const inlineDetailLevel =
        isGenericSubAgentToolName(normalizedToolName) && effectiveDetailLevel === 'full'
            ? 'summary'
            : effectiveDetailLevel;

    // Keep the header density stable across expand/collapse toggles so tool titles don't "jump" in size.
    const headerDensityDetailLevel = initialIsExpandedRef.current ? expandedDetailLevel : collapsedDetailLevel;
    const { density, iconSize } = deriveToolTimelineDensity(headerDensityDetailLevel);
    const icon = React.useMemo(() => {
        if (iconSize === 18) return headerModel.icon;
        return React.isValidElement<{ size?: number }>(headerModel.icon)
            ? React.cloneElement(headerModel.icon, { size: iconSize })
            : headerModel.icon;
    }, [headerModel.icon, iconSize]);

    const [headerActions, setHeaderActions] = React.useState<React.ReactNode | null>(null);
    const waitsForMessage = useToolCallWaitsForMessage(toolForRendering);
    const showTaskRunningIndicator = isSubAgentTranscriptTool && !waitsForMessage;
    const statusKind = resolveToolStatusIndicatorKind(toolForRendering, declinedApproval);
    const actionFailure = statusKind === 'error' ? resolveToolActionFailure(toolForRendering) : null;
    // A refusal is the product working as designed: its mark stays in the quiet ink, never the failure rose.
    const planAnswer = readOfferedPlanAnswer(toolForRendering);
    const isRefusal = actionFailure?.outcome === 'refused' || (planAnswer !== null && statusKind === 'permission_blocked')
        || formatToolPermissionDecisionLabel(toolForRendering.permission) !== null;
    const isBodyVisible = inlineDetailLevel !== 'title' && inlineDetailLevel !== 'compact';
    // A permission shows it below the row, every other request in its body.
    const answerSaysHowItEnded = keptAnswer.saysHowItEnded && ((isBodyVisible && !shouldHideBodyPermanently)
        || shouldShowGenericPermissionPromptForRequest({ toolName: toolForRendering.name, requestKind: toolForRendering.permission?.kind }));
    const errorDisplay = React.useMemo(() => statusKind === 'error' && !shouldHideBodyPermanently && isBodyVisible
        ? resolveToolInlineErrorDisplay({
            tool: toolForRendering,
            normalizedToolName,
            metadata: props.metadata,
            permissionDisabledReason: interaction.permissionDisabledReason,
            historicalAgentId,
            answerSaysHowItEnded,
        })
        : undefined,
        [answerSaysHowItEnded, historicalAgentId, interaction.permissionDisabledReason, isBodyVisible, normalizedToolName, props.metadata, shouldHideBodyPermanently, statusKind, toolForRendering],
    );
    // A plan is one card, whether it waits or was answered, so no row stands above it.
    const planCardSaysIt = planWaits || (planAnswer !== null && isBodyVisible && !shouldHideBodyPermanently && inlineDetailLevel !== 'full');
    const bodySaysItAll = planCardSaysIt || questionStandsAlone;
    const bodyShowsReason = errorDisplay?.reasonInRenderer || (errorDisplay?.reasonOnly && errorDisplay.append !== null);
    const terminalStatusSummary = answerSaysHowItEnded ? null
        : isBodyVisible && !shouldHideBodyPermanently && questionBodySaysItEnded(toolForRendering, normalizedToolName) ? null
        : statusKind === 'error'
            ? (bodyShowsReason ? null : resolveToolErrorSummary(toolForRendering) ?? t('common.error'))
            : statusKind === 'permission_blocked'
                ? (
                    // Linked decisions use the request's vocabulary, like its card and detail page.
                    (!toolForRendering.permission && declinedApproval ? formatApprovalStatusLabel(declinedApproval) : null)
                    ?? resolveToolPermissionTerminalErrorMessage({
                        compact: true,
                        tool: toolForRendering,
                        metadata: props.metadata,
                        permissionDisabledReason: interaction.permissionDisabledReason,
                        historicalAgentId,
                    }) ?? t('errors.permissionDenied')
                )
                : statusKind === 'stopped' ? resolveStoppedToolCallLabel(toolForRendering) : null;
    // A native decision collapses to the exact label that was applied, who answered and when (lab mb B), unless the
    // settled catalog line below is saying it with its save state (one message per decision).
    const [catalogSettledLineShown, setCatalogSettledLineShown] = React.useState(false);
    const nativeAnswerPermission = statusKind !== 'error' && statusKind !== 'stopped' && !catalogSettledLineShown
        && resolveNativePermissionAnswer(toolForRendering.permission)
        ? toolForRendering.permission : undefined;
    const machineOfflineWord = isMachineOffline && !answerWaits ? interaction.machinePowerWord ?? t('sessionWork.workerFollow.offline') : null;
    const headerTerminalStatus = machineOfflineWord !== null ? (
        <ToolOutcomeStatus testID="tool-timeline-row-machine-offline" label={machineOfflineWord} glyph="minus-circle" tone="quiet" />
    ) : nativeAnswerPermission ? (
        <PermissionAnswerOutcomeStatus permission={nativeAnswerPermission} serverId={props.serverId}
            planAnswer={planAnswer} />
    ) : terminalStatusSummary ? (
        <ToolOutcomeStatus
            testID={statusKind === 'stopped' ? 'tool-timeline-row-stopped'
                : statusKind === 'permission_blocked' ? 'tool-timeline-row-permission-blocked' : 'tool-timeline-row-error'}
            label={terminalStatusSummary}
            reason={statusKind === 'error'}
            glyph={statusKind === 'stopped' || statusKind === 'permission_blocked' || isRefusal ? 'minus-circle' : 'warning-circle'}
            tone={statusKind === 'stopped' || isRefusal || (statusKind === 'permission_blocked' && declinedApproval !== null) ? 'quiet' : 'danger'}
        />
    ) : null;
    const headerRunningIndicator = !headerTerminalStatus && showTaskRunningIndicator && toolForRendering.state === 'running'
        ? <ActivitySpinner size={iconMatchedSpinnerSize(18)} color={theme.colors.text.secondary} />
        : null;
    const headerRightElements = [headerRunningIndicator, headerActions ?? null].filter(Boolean);
    const headerRightElement =
        headerRightElements.length > 1 ? (
            <View style={styles.headerRightContent}>
                {headerRightElements.map((element, index) => (
                    <React.Fragment key={index}>{element}</React.Fragment>
                ))}
            </View>
        ) : (headerRightElements[0] ?? null);

    const scriptChildApproval = normalizedToolName === 'Script' ? selectScriptChildApprovalRequest({
        requests: props.approvalRequests, sessionId: props.sessionId, messageId: props.messageId,
        parentToolCallId: toolForRendering.id,
    }) : undefined;
    const bodyDetailLevel: 'summary' | 'full' = inlineDetailLevel === 'full' ? 'full' : 'summary';
    const lastVisibleBodyDetailLevelRef = React.useRef<'summary' | 'full'>(bodyDetailLevel);
    if (isBodyVisible) {
        lastVisibleBodyDetailLevelRef.current = bodyDetailLevel;
    }
    const renderBodyDetailLevel = isBodyVisible ? bodyDetailLevel : lastVisibleBodyDetailLevelRef.current;

    const collapsibleId =
        props.messageId ??
        toolForRendering.id ??
        `${props.sessionId ?? 'no-session'}:${normalizedToolName}:${toolForRendering.createdAt}`;

    const disclosure =
        primaryTapAction === 'expand' && !forceExpandedForPendingUserAction
            ? !initialIsExpandedRef.current && expandedByUser && isExpanded
                ? ({ behavior: 'persistent', state: 'expanded' } as const)
                : !isExpanded
                    ? ({ behavior: 'hover', state: 'collapsed' } as const)
                    : null
            : null;

    const asksQuestion = isPendingUserAction && isAskUserQuestionToolName(toolForRendering.name);
    const canApprovePermissions = interaction.canApprovePermissions && sourceInteraction.canApprovePermissions && transcriptSource.actions !== null;
    // Answering a question is sending to the agent; every other request takes the approval right.
    const canAnswer = asksQuestion ? interaction.canSendMessages && sourceInteraction.canSendMessages && transcriptSource.actions !== null
        : canApprovePermissions;
    // A question says itself below its header where it waits, or shows its form there.
    const pendingUserActionStatusText = !isPendingUserAction || answerWaits || (asksQuestion && canAnswer)
        ? null
        : !canAnswer ? t(asksQuestion ? 'session.sharing.questionWaitsForAnswer' : 'session.sharing.permissionApprovalsDisabledTitle') : t('status.actionRequired');
    const headerStatusText = effectiveDetailLevel === 'title' ? null : (pendingUserActionStatusText ?? statusText);
    // Whoever answers here reads all of what is asked, however little the row shows otherwise.
    const asksPermissionHere = showPermissionPromptsInTranscript && isWaitingForPermission;
    const permissionFooter = renderToolPermissionFooter({
        tool: toolForRendering, toolName: normalizedToolName, sessionId: props.sessionId,
        serverId: props.serverId, messageId: props.messageId, metadata: props.metadata,
        canApprovePermissions,
        disabledReason: interaction.permissionDisabledReason,
        showPrompt: asksPermissionHere || answerWaits || keptAnswer.notSent,
    });
    // While it waits, the one full card lives in the composer; the call's own line only says that it waits.
    const permissionWaitsElsewhere = !showPermissionPromptsInTranscript && isWaitingForPermission && !answerWaits
        && shouldShowGenericPermissionPromptForRequest({ toolName: toolForRendering.name, requestKind: toolForRendering.permission?.kind });
    const approvalWaitsElsewhere = !showPermissionPromptsInTranscript && matchingApprovalRequests.some(request => request.approval.status === 'open');
    const waitingPointer = !permissionWaitsElsewhere && !approvalWaitsElsewhere ? null
        : <PendingPromptPointer testID={permissionWaitsElsewhere ? 'permission-pending-pointer' : 'approval-pending-pointer'} inset="line"
            canAnswer={permissionWaitsElsewhere ? canApprovePermissions : undefined} />;
    const waitsForPerson = waitingPointer !== null && !(permissionWaitsElsewhere && !canApprovePermissions);

    const approvalCards = React.useMemo(() => {
        if (matchingApprovalRequests.length === 0) return null;
        const location = buildApprovalToolCallLocation({ messageId: props.messageId });
        const toolOutput = declinedApprovalShown ? readToolOutputText(toolForRendering) : null;
        return matchingApprovalRequests.map((request) => request.approval.status === 'open' && !showPermissionPromptsInTranscript ? null : (
            <ApprovalPromptCard
                key={request.artifact.id}
                chrome="inline"
                artifact={request.artifact}
                approval={request.approval}
                location={location}
                toolOutput={toolOutput}
                contentDemand={contentDemand}
                sessionId={props.sessionId!}
                metadata={props.metadata}
                canApprovePermissions={canApprovePermissions}
                disabledReason={interaction.permissionDisabledReason}
            />
        ));
    }, [
        contentDemand,
        declinedApprovalShown,
        matchingApprovalRequests,
        canApprovePermissions,
        interaction.permissionDisabledReason,
        props.messageId,
        props.metadata,
        props.sessionId,
        showPermissionPromptsInTranscript,
        toolForRendering,
    ]);

    // An agent's finite Project command or its wait reads its live operation (plan 21 §8); other rows subscribe to nothing.
    const projectCommandCall = React.useMemo(
        () => readTranscriptProjectCommandCall(toolForRendering),
        [toolForRendering],
    );
    const showsTitleQuestionPrompt = asksPermissionHere && normalizedToolName === 'AskUserQuestion' && collapsedDetailLevel === 'title';
    const headerDetailLevel = showsTitleQuestionPrompt ? 'title' : asksPermissionHere ? 'full' : effectiveDetailLevel;
    const headerProps: React.ComponentProps<typeof ToolTimelineRowHeader> = {
        testID: "tool-timeline-row",
        openActionTestID: "tool-timeline-row-open",
        density: density,
        icon: waitsForPerson ? <PendingPromptDot /> : icon,
        ...resolveToolTimelineHeaderText(headerModel, headerDetailLevel, isBodyVisible && !shouldHideBodyPermanently),
        findRanges: find?.ranges,
        findRevealBlockId: find?.reveal?.blockId,
        subtitleWraps: asksPermissionHere ? 'whole' : readHappierActionCallId(toolForRendering.name, toolForRendering.input) !== null,
        // The end of the line says it waits for the person; an away computer is then said beside the title.
        statusText: waitingPointer && machineOfflineWord !== null ? machineOfflineWord : headerStatusText,
        causeText: actionFailure?.summary ?? null,
        onPress: onPress,
        // A call that waits for the person ends in its own words; the card that answers it opens the details.
        canOpen: canOpen && !waitsForPerson,
        onOpen: handleOpen,
        rightElement: headerRightElement,
        terminalStatus: waitingPointer ?? headerTerminalStatus,
        terminalStatusOnLine: waitingPointer !== null,
        terminalStatusFails: statusKind === 'error',
        revealAction: props.headerAction?.node ?? null,
        revealActionSticky: props.headerAction?.pinned === true,
        disclosure: disclosure,
    };

    return (
        <NativePlanApprovalScope toolName={normalizedToolName} request={toolForRendering.permission} input={toolForRendering.input}
            answersWithCard={(asksPermissionHere || answerWaits || keptAnswer.notSent) && isBodyVisible && !shouldHideBodyPermanently}>
        <TranscriptRowSeqProvider value={transcriptSeq}>
        <TranscriptJumpAttention
            sessionAddress={transcriptSource.sessionId === props.sessionId ? normalizeSessionAddress(transcriptSource.serverId, props.sessionId) : null}
            routeMessageId={routeMessageId}
            seq={transcriptSeq}
            radius={TOOL_TIMELINE_ROW_HIGHLIGHT_RADIUS}
            style={styles.container}
        >
            {bodySaysItAll ? null : projectCommandCall ? (
                <ProjectCommandToolTimelineRowHeader
                    header={headerProps}
                    call={projectCommandCall}
                    tool={toolForRendering}
                    serverId={props.serverId}
                />
            ) : <ToolTimelineRowHeader {...headerProps} />}

            {shouldHideBodyPermanently ? null : (
                <TranscriptCollapsible id={collapsibleId} createdAt={toolForRendering.createdAt} expanded={isBodyVisible}>
                    <View testID="tool-timeline-body" style={[styles.body, bodySaysItAll ? styles.bodyAlone : null]}>
                        {showSidechainHydrationStatus ? (
                            <SidechainHydrationInlineStatus
                                testID="tool-sidechain-loading"
                                status={sidechainHydrationStatus}
                            />
                        ) : null}
                        <QuestionStandsAlone.Provider value={questionStandsAlone}>
                        <ToolInlineBody
                            mode="timeline"
                            readDetachedOutput={isBodyVisible && (expandedByUser || (isExpanded && toolViewTimelineFeedDefaultExpanded === true)
                                || collapsedDetailLevel === 'summary' || collapsedDetailLevel === 'full')}
                            findBodyBlockId={findBodyReveal ? find?.reveal?.blockId : undefined}
                            errorDisplay={errorDisplay}
                            tool={toolForRendering}
                            normalizedToolName={normalizedToolName}
                            metadata={props.metadata}
                            messages={normalizedToolName === 'Script' && !isBodyVisible ? EMPTY_SCRIPT_MESSAGES : toolMessages}
                            sessionId={props.sessionId}
                            serverId={props.serverId}
                            messageId={props.messageId}
                            interaction={interaction}
                            detailLevel={renderBodyDetailLevel}
                            setHeaderActions={questionStandsAlone ? undefined : setHeaderActions}
                            declinedApprovalShown={declinedApprovalShown}
                            answerSaysHowItEnded={answerSaysHowItEnded}
                            answerNotSent={keptAnswer.notSentInBody}
                        />
                        </QuestionStandsAlone.Provider>
                        {effectiveIsExpanded ? props.children : null}
                    </View>
                </TranscriptCollapsible>
            )}

            <TranscriptToolResultCard tool={toolForRendering} sessionId={props.sessionId} serverId={props.serverId} messageId={props.messageId}
                approvalRequests={resultApprovalRequests}
                mediaPreviewEnabled={'canPreviewMedia' in interaction && interaction.canPreviewMedia === true} />

            <McpAlwaysAllowSettledLineReporter.Provider value={setCatalogSettledLineShown}>
                {permissionFooter}
            </McpAlwaysAllowSettledLineReporter.Provider>
            {normalizedToolName === 'Script' && props.sessionId ? (
                <ScriptChildPrompt sessionId={props.sessionId} serverId={props.serverId} metadata={props.metadata}
                    sidechainId={toolForRendering.id} approval={scriptChildApproval}
                    composerPointer={showPermissionPromptsInTranscript ? undefined : 'timeline'}
                    canApprovePermissions={canApprovePermissions}
                    disabledReason={interaction.permissionDisabledReason} />
            ) : null}
            {approvalCards}
        </TranscriptJumpAttention>
        </TranscriptRowSeqProvider>
        </NativePlanApprovalScope>
    );
});

const EMPTY_SCRIPT_MESSAGES: Message[] = [];

const styles = StyleSheet.create((theme) => ({
    container: {
        marginVertical: 0,
    },
    body: {
        paddingLeft: theme.space.s24,
        paddingRight: theme.space.s10,
        paddingBottom: theme.space.s12,
        paddingTop: theme.space.s2,
    },
    bodyAlone: {
        paddingLeft: 0,
        paddingRight: 0,
    },
    headerRightContent: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
}));
