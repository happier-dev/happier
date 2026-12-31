import { TranscriptToolResultCard } from '@/components/sessions/transcript/references/TranscriptToolResultCard';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useOpenSubAgentRun } from '@/components/tools/renderers/workflow/useOpenSubAgentRun';
import { useTranscriptRowContentDemand } from '@/components/sessions/transcript/viewport/visibility/TranscriptRowContentDemand';
import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { resolveToolRowPaint } from './toolRowPaint';
import { View, TouchableOpacity, Platform } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { glassContentFill } from '@/components/ui/glass/glassSurfacePaint';
import { Message, ToolCall } from "@happier-dev/session-core/messages";
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import { Metadata } from '@happier-dev/session-core/state';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { PendingPromptPointer } from '../permissions/PendingPromptPointer';
import { useToolKeptAnswer } from '../permissions/useToolKeptAnswer';
import { NativePlanApprovalScope } from '@/components/sessions/plans/NativePlanApprovalScope';
import { renderToolPermissionFooter } from '../permissions/renderToolPermissionFooter';
import { usePendingPromptLanding } from '../permissions/usePendingPromptPrimaryFocus';
import { resolvePermissionRequestId } from '@/components/tools/renderers/core/resolvePermissionRequestId';
import { ApprovalPromptCard } from '../approvals/ApprovalPromptCard';
import { ScriptChildPrompt } from './ScriptChildPrompt';
import { parseToolUseError } from '@/utils/errors/toolErrorParser';
import { t } from '@/text';
import { resolveToolViewDetailLevel, type ToolViewDetailLevel } from '@/components/tools/normalization/policy/resolveToolViewDetailLevel';
import { Text } from '@/components/ui/text/Text';
import { useToolCardDisplaySettings, type ToolCardDisplaySettings } from './toolViewDisplaySettings';
import { ToolInlineBody } from './ToolInlineBody';
import { TranscriptCollapsible } from '@/components/sessions/transcript/motion/TranscriptCollapsible';
import { buildToolHeaderModel } from '@/components/tools/shell/presentation/buildToolHeaderModel';
import { useContributedActionCallTitle } from '@/components/tools/renderers/system/contributedActionCallTitle';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { useToolCallWaitsForMessage } from '@/components/tools/shell/presentation/useToolCallsInFlight';
import { resolveToolErrorSummary } from '@/components/tools/shell/presentation/resolveToolErrorSummary';
import { resolveToolActionFailure, toolActionOutcomeLabel } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { doesToolInlineBodyStateError, resolveToolInlineErrorDisplay } from '@/components/tools/shell/presentation/resolveToolInlineErrorDisplay';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import {
    resolveToolViewDetailLevelDefaultForChromeMode,
    resolveToolViewExpandedDetailLevelDefaultForChromeMode,
    type ToolViewDetailLevelSetting,
    type ToolViewExpandedDetailLevelSetting,
} from '@/components/tools/normalization/policy/resolveToolViewDetailDefaultsForChromeMode';
import { resolveAskUserQuestionHeaderSubtitle } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';
import { deriveToolTimelineDensity } from '@/components/tools/normalization/policy/deriveToolTimelineDensity';
import { resolvePermissionPromptSurface } from '@/utils/sessions/permissions/permissionPromptPolicy';
import { useEnsureSidechainsLoaded } from '@/hooks/session/useEnsureSidechainsLoaded';
import { resolveToolTranscriptSidechainId } from './resolveToolTranscriptSidechainId';
import {
    SidechainHydrationInlineStatus,
    shouldShowSidechainHydrationInlineStatus,
} from './SidechainHydrationInlineStatus';
import { buildToolCallMessageRouteId } from "@happier-dev/session-core/messages";
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Typography } from '@/constants/Typography';
import { isGenericSubAgentToolName, isSubAgentTranscriptToolName } from '@happier-dev/protocol/tools/v2';
import { isToolCallOnOfflineMachine, resolveInactiveSessionToolCallFailure } from '../permissions/resolveInactiveSessionToolCallFailure';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';
import { buildApprovalToolCallLocation, selectScriptChildApprovalRequest, selectMatchingToolApprovalRequests, selectToolResultApprovalRequests, readDeclinedApprovalAtCall, readToolOutputText } from './toolApprovalPromptMatching';
import { TranscriptJumpAttention } from '@/components/sessions/transcript/navigation/TranscriptJumpHighlightOverlay';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { RowActionRevealSlot } from '@/components/ui/lists/RowActionRevealSlot';
import { useCoarsePrimaryPointer, useRowActionHoverHost } from '@/components/sessions/transcript/messageActions/rowActionRevealHost';
import { shouldShowTranscriptRowPinAction } from '@/components/sessions/transcript/transcriptRowActionVisibility';
import type { ToolRowPinAction } from '@/components/sessions/transcript/toolCalls/ToolCallPinAction';
import { Icon } from '@/components/ui/icons/Icon';
import {
    TranscriptRowSeqProvider,
    useHistoricalTranscriptAgentId,
} from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { useTranscriptFindRow } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

const TOOL_VIEW_HIGHLIGHT_RADIUS = 12;
const EMPTY_MESSAGES: Message[] = [];
const EMPTY_SIDECHAIN_IDS: readonly string[] = Object.freeze([]);

interface ToolViewProps {
    /** Result content mounted only while this tool's existing disclosure is expanded. */
    children?: React.ReactNode;
    metadata: Metadata | null;
    tool: ToolCall;
    messages?: Message[];
    onPress?: () => void;
    sessionId?: string;
    serverId?: string;
    messageId?: string;
    /** Synthetic thinking cards consume their original message's text block. */
    findBodyBlockId?: string;
    /** Row seq, so a seq-targeted transcript jump can land its highlight here. */
    jumpHighlightSeq?: number | null;
    headerAction?: ToolRowPinAction | null;
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    forcePermissionPromptsInTranscript?: boolean;
    /**
     * True when the card is rendered inside a tool-calls group, where the group's
     * unit card already supplies a continuous `surface.inset` background and the
     * rows must stack flush. In that context the card drops its own outer vertical
     * margin so no page background shows between consecutive grouped tools.
     * Standalone tool cards (default) keep the intrinsic margin.
     */
    embedded?: boolean;
    interaction?: {
        canSendMessages: boolean;
        canApprovePermissions: boolean;
        permissionDisabledReason?: TranscriptPermissionDisabledReason;
        machineOffline?: boolean;
        processLost?: boolean;
        machinePowerWord?: string;
    };
}

/**
 * A tool call as a transcript card. It reads its display settings from the store unless
 * `displaySettings` is given (settings previews); the choice is fixed for a given caller, so the
 * row never switches between the two while mounted.
 */
export const ToolView = React.memo<ToolViewProps & { displaySettings?: ToolCardDisplaySettings }>((props) => (
    props.displaySettings
        ? <ToolViewContent {...props} displaySettings={props.displaySettings} />
        : <ToolViewWithStoreSettings {...props} />
));

const ToolViewWithStoreSettings = React.memo<ToolViewProps>((props) => {
    const displaySettings = useToolCardDisplaySettings();
    return <ToolViewContent {...props} displaySettings={displaySettings} />;
});

const ToolViewContent = React.memo<ToolViewProps & { displaySettings: ToolCardDisplaySettings }>((props) => {
    const { tool, onPress, sessionId, messageId } = props;
    const contentDemand = useTranscriptRowContentDemand();
    // The canonical transcript row sequence. It already reaches this component
    // for jump targeting; historical Agent attribution is its second reader, and
    // it is published to the whole tool subtree so the body, the permission
    // footer and the full view resolve the same Agent without six layers of
    // prop drilling.
    const transcriptSeq = props.jumpHighlightSeq ?? null;
    const historicalAgentId = useHistoricalTranscriptAgentId(transcriptSeq);

    const headerActionHost = useRowActionHoverHost();
    const transcriptSource = useSessionTranscriptSource();
    const sourceInteraction = transcriptSource.useInteraction();
    const interaction = props.interaction ?? sourceInteraction;
    // Whether this viewer can answer a prompt on this card: its footers' controls and its needs-you edge read it.
    const viewerCanAnswer = interaction.canApprovePermissions && sourceInteraction.canApprovePermissions && transcriptSource.actions !== null;
    const { theme } = useUnistyles();
    const [isExpanded, setIsExpanded] = React.useState(false);
    const [expandedByUser, setExpandedByUser] = React.useState(false);
    const find = useTranscriptFindRow(messageId);
    const findBodyReveal = find?.reveal && find.reveal.blockId !== 'tool-title';
    const findRevealId = findBodyReveal ? find?.reveal?.requestId : undefined;
    React.useEffect(() => {
        if (findRevealId !== undefined) setIsExpanded(true);
    }, [findRevealId]);
    const findRanges = (blockId: string) => find?.ranges(blockId);
    const {
        toolViewDetailLevelDefault,
        toolViewDetailLevelDefaultLocalControl,
        toolViewDetailLevelByToolName,
        toolViewTapAction,
        toolViewExpandedDetailLevelDefault,
        toolViewExpandedDetailLevelByToolName,
        permissionPromptSurface,
    } = props.displaySettings;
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

    const toolForSession = React.useMemo(() => {
        return resolveInactiveSessionToolCallFailure({
            tool,
            permissionDisabledReason: interaction.permissionDisabledReason,
            machineOffline: interaction.machineOffline,
            processLost: interaction.processLost,
        });
    }, [interaction.machineOffline, interaction.processLost, interaction.permissionDisabledReason, tool]);
    const isMachineOffline = isToolCallOnOfflineMachine({ ...interaction, tool });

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
    // A command whose computer is away still asks, unless its Session was stopped.
    const isWaitingForPermission = headerModel.isWaitingForPermission && !(isMachineOffline && interaction.permissionDisabledReason === 'inactive');
    const keptAnswer = useToolKeptAnswer(transcriptSource, toolForRendering);
    const answerWaits = keptAnswer.waits;
    const pendingLanding = usePendingPromptLanding(resolvePermissionRequestId(toolForRendering), messageId, {
        turnId: toolForRendering.permission?.turnId,
        requestCreatedAt: toolForRendering.permission?.requestCreatedAt,
    }, true);
    const pendingLandingToken = messageId ? pendingLanding?.token : undefined;
    React.useEffect(() => {
        if (pendingLandingToken !== undefined) setIsExpanded(true);
    }, [pendingLandingToken]);

    const handleToggleExpanded = React.useCallback(() => {
        setIsExpanded(!isExpanded);
        setExpandedByUser(!isExpanded);
    }, [isExpanded]);

    const normalizedToolName = headerModel.normalizedToolName;
    const matchingApprovalRequests = React.useMemo(() => {
        return selectMatchingToolApprovalRequests({
            requests: props.approvalRequests,
            sessionId,
            messageId,
            tool: toolForRendering,
            normalizedToolName,
        });
    }, [messageId, normalizedToolName, props.approvalRequests, sessionId, toolForRendering]);
    const resultApprovalRequests = selectToolResultApprovalRequests({
        matching: matchingApprovalRequests, requests: props.approvalRequests, tool: toolForRendering });
    const declinedApproval = readDeclinedApprovalAtCall(matchingApprovalRequests);
    const declinedApprovalShown = declinedApproval !== null;
    let knownTool = headerModel.knownTool;
    const routeMessageId = React.useMemo(() => {
        return buildToolCallMessageRouteId({
            toolId: typeof toolForRendering.id === 'string' ? toolForRendering.id : null,
            fallbackMessageId: messageId,
        });
    }, [messageId, toolForRendering.id]);

    const openRun = useOpenSubAgentRun({ tool: toolForRendering, sessionId, serverId: props.serverId, navigate: transcriptSource.navigate });
    const handleOpen = React.useCallback(() => {
        if (transcriptSource.navigate === null) return;
        if (openRun) {
            openRun();
        } else if (onPress) {
            onPress();
        } else if (sessionId && routeMessageId) {
            navigateWithBlurOnWeb(() => {
                transcriptSource.navigate?.(buildScopedSessionRouteHref({
                    sessionId,
                    serverId: props.serverId,
                    suffix: `/message/${encodeURIComponent(routeMessageId)}`,
                }));
            });
        }
    }, [onPress, openRun, props.serverId, routeMessageId, transcriptSource, sessionId]);

    const canOpen = transcriptSource.navigate !== null && !!(openRun || onPress || (sessionId && routeMessageId));

    const description: string | null = headerModel.subtitle;
    const status: string | null = headerModel.statusText;
    const noStatus = knownTool?.noStatus === true;

    // Handle optional title and function type
    const toolTitle = headerModel.title;

    const collapsedDetailLevel = toolForRendering.name.startsWith('mcp__') || headerModel.shouldCollapseUnknownToolByDefault
        ? 'title'
        : resolveToolViewDetailLevel({
              toolName: normalizedToolName,
              toolInput: toolForRendering.input,
              detailLevelDefault: resolveToolViewDetailLevelDefaultForChromeMode({
                  chromeMode: 'cards',
                  setting: normalizedToolViewDetailLevelDefaultSetting,
                  toolName: normalizedToolName,
              }),
              detailLevelDefaultLocalControl: toolViewDetailLevelDefaultLocalControl,
              detailLevelByToolName: toolViewDetailLevelByToolName as Record<string, ToolViewDetailLevel> | null | undefined,
          });

    const expandedDetailLevel: 'summary' | 'full' =
        (toolViewExpandedDetailLevelByToolName as Record<string, 'summary' | 'full'> | null | undefined)?.[normalizedToolName]
        ?? resolveToolViewExpandedDetailLevelDefaultForChromeMode({
            chromeMode: 'cards',
            setting: normalizedToolViewExpandedDetailLevelDefaultSetting,
            toolName: normalizedToolName,
        });

    const effectiveDetailLevel = isExpanded || keptAnswer.notSentInBody ? (findBodyReveal ? 'full' : expandedDetailLevel) : collapsedDetailLevel;

    const transcriptSidechainId = React.useMemo(() => {
        return resolveToolTranscriptSidechainId({ tool: toolForRendering, normalizedToolName });
    }, [normalizedToolName, toolForRendering]);
    const sidechainIds = React.useMemo(
        () => (transcriptSidechainId ? [transcriptSidechainId] : EMPTY_SIDECHAIN_IDS),
        [transcriptSidechainId],
    );

    const sidechainHydration = useEnsureSidechainsLoaded({
        enabled:
            isExpanded &&
            transcriptSource.loadSidechain !== null &&
            isSubAgentTranscriptToolName(normalizedToolName),
        sessionId,
        loadSidechain: transcriptSource.loadSidechain,
        sidechainIds,
    });

    const inlineDetailLevel =
        isGenericSubAgentToolName(normalizedToolName) && effectiveDetailLevel === 'full'
            ? 'summary'
            : effectiveDetailLevel;
    const sidechainHydrationStatus = transcriptSidechainId
        ? sidechainHydration.bySidechainId[transcriptSidechainId]?.status ?? sidechainHydration.status
        : sidechainHydration.status;
    const showSidechainHydrationStatus = isExpanded
        && isSubAgentTranscriptToolName(normalizedToolName)
        && shouldShowSidechainHydrationInlineStatus({
            messageCount: props.messages?.length ?? 0,
            sidechainId: transcriptSidechainId,
            status: sidechainHydrationStatus,
            toolFinished: toolForRendering.state !== 'running',
        });

    const { density: timelineDensity, iconSize } = deriveToolTimelineDensity(effectiveDetailLevel);
    const icon = React.useMemo(() => {
        if (iconSize === 18) return headerModel.icon;
        return React.isValidElement<{ size?: number }>(headerModel.icon)
            ? React.cloneElement(headerModel.icon, { size: iconSize })
            : headerModel.icon;
    }, [headerModel.icon, iconSize]);

    let statusIcon = null;
    const waitsForMessage = useToolCallWaitsForMessage(toolForRendering);

    let isToolUseError = false;
    if (toolForRendering.state === 'error' && toolForRendering.result && parseToolUseError(toolForRendering.result).isToolUseError) {
        isToolUseError = true;
    }

    const statusKind = resolveToolStatusIndicatorKind(toolForRendering, declinedApproval);
    const actionFailure = statusKind === 'error' ? resolveToolActionFailure(toolForRendering) : null;
    // A typed refusal is the product working as designed: quiet ink, not the failure rose.
    const isRefusal = actionFailure?.outcome === 'refused';
    if (statusKind === 'permission_blocked' || statusKind === 'stopped') {
        statusIcon = <Icon name="minus-circle" size={20} color={theme.colors.text.secondary} />;
    } else if (statusKind === 'permission_pending') {
        statusIcon = <Icon name="lock" size={20} color={theme.colors.state.neutral.foreground} />;
    } else if (isToolUseError) {
        statusIcon = <Icon name="minus-circle" size={20} color={theme.colors.text.secondary} />;
    } else {
        switch (statusKind) {
            case 'running':
                if (!noStatus && !waitsForMessage && !isMachineOffline) {
                    statusIcon = <ActivitySpinner size="small" color={theme.colors.text.secondary} style={{ transform: [{ scaleX: 0.8 }, { scaleY: 0.8 }] }} />;
                }
                break;
            case 'error':
                statusIcon = isRefusal
                    ? <Icon name="minus-circle" size={20} color={theme.colors.text.secondary} />
                    : <Icon name="warning-circle" size={20} color={theme.colors.state.danger.foreground} />;
                break;
            case 'completed':
            case 'none':
            default:
                break;
        }
    }

    const primaryTapAction: 'expand' | 'open' =
        toolViewTapAction === 'open' && canOpen ? 'open' : 'expand';
    const primaryOnPress = primaryTapAction === 'open' ? handleOpen : handleToggleExpanded;

    const secondaryTapAction: 'expand' | 'open' | null =
        primaryTapAction === 'open'
            ? 'expand'
            : canOpen
                ? 'open'
                : null;
    const secondaryOnPress =
        secondaryTapAction === 'open'
            ? handleOpen
            : secondaryTapAction === 'expand'
                ? handleToggleExpanded
                : null;

    const [headerActions, setHeaderActions] = React.useState<React.ReactNode | null>(null);
    const isBodyVisible = !headerModel.shouldHideBodyPermanently
        && effectiveDetailLevel !== 'title' && effectiveDetailLevel !== 'compact';
    const scriptChildApproval = normalizedToolName === 'Script' ? selectScriptChildApprovalRequest({
        requests: props.approvalRequests, sessionId, messageId, parentToolCallId: toolForRendering.id,
    }) : undefined;
    const bodyDetailLevel: 'summary' | 'full' = inlineDetailLevel === 'full' ? 'full' : 'summary';
    const lastVisibleBodyDetailLevelRef = React.useRef<'summary' | 'full'>(bodyDetailLevel);
    if (isBodyVisible) {
        lastVisibleBodyDetailLevelRef.current = bodyDetailLevel;
    }
    const renderBodyDetailLevel = isBodyVisible ? bodyDetailLevel : lastVisibleBodyDetailLevelRef.current;

    const collapsibleId =
        messageId ??
        toolForRendering.id ??
        `${sessionId ?? 'no-session'}:${normalizedToolName}:${toolForRendering.createdAt}`;

    // One owner decides where a waiting prompt is answered; a Next landing reveals the call but leaves its answer in the tray.
    const channelAnswerApproval = matchingApprovalRequests.some(({ approval }) => approval.actionId === SEND_CHANNEL_ANSWER_ACTION_REF)
        ? SEND_CHANNEL_ANSWER_ACTION_REF : undefined;
    const resolvedPermissionPromptSurface = props.forcePermissionPromptsInTranscript
        ? 'transcript'
        : resolvePermissionPromptSurface(permissionPromptSurface, toolForRendering.name, channelAnswerApproval);
    const showPermissionPromptsInTranscript = resolvedPermissionPromptSurface === 'transcript';
    const approvalLocation = React.useMemo(
        () => buildApprovalToolCallLocation({ messageId }),
        [messageId],
    );

    const headerDescription = normalizedToolName === 'AskUserQuestion' && (isBodyVisible || toolForRendering.state === 'running')
        ? resolveAskUserQuestionHeaderSubtitle(toolForRendering, description, effectiveDetailLevel, isBodyVisible)
        : effectiveDetailLevel === 'title' ? null : description;
    const headerStatusText = effectiveDetailLevel === 'title' ? null : status;
    const showSubtitleInline = timelineDensity === 'compact' || effectiveDetailLevel === 'compact';
    // One place states a failure: the open body's error block when it draws one, otherwise the
    // header summary (a closed or compact card).
    const errorDisplay = React.useMemo(() => statusKind === 'error' && isBodyVisible
        ? resolveToolInlineErrorDisplay({
            tool: toolForRendering,
            normalizedToolName,
            metadata: props.metadata ?? null,
            permissionDisabledReason: interaction.permissionDisabledReason,
            historicalAgentId,
            answerSaysHowItEnded: keptAnswer.saysHowItEnded,
        })
        : undefined,
        [keptAnswer.saysHowItEnded, historicalAgentId, interaction.permissionDisabledReason, isBodyVisible, normalizedToolName, props.metadata, statusKind, toolForRendering],
    );
    const bodyStatesError = errorDisplay && doesToolInlineBodyStateError(errorDisplay);
    let errorSummary: string | null = null;
    if (statusKind === 'error' && !bodyStatesError) {
        if (actionFailure) {
            const outcome = toolActionOutcomeLabel(actionFailure.outcome, actionFailure.code);
            const cause = actionFailure.summary;
            errorSummary = cause && cause !== outcome ? `${outcome} · ${cause}` : outcome;
        } else {
            errorSummary = resolveToolErrorSummary(toolForRendering) ?? t('common.error');
        }
    }
    const coarsePrimaryPointer = useCoarsePrimaryPointer();

    return (
        <NativePlanApprovalScope toolName={normalizedToolName} request={toolForRendering.permission} input={toolForRendering.input}
            answersWithCard={((showPermissionPromptsInTranscript && isWaitingForPermission) || answerWaits || keptAnswer.notSent) && isBodyVisible && !headerModel.shouldHideBodyPermanently}>
        <TranscriptRowSeqProvider value={transcriptSeq}>
        <TranscriptJumpAttention
            sessionAddress={transcriptSource.sessionId === sessionId ? normalizeSessionAddress(transcriptSource.serverId, sessionId) : null}
            routeMessageId={messageId ?? null}
            seq={transcriptSeq}
            radius={TOOL_VIEW_HIGHLIGHT_RADIUS}
            viewProps={{ testID: 'tool-view-container', ...headerActionHost.hoverProps, ...{ dataSet: themeSurfaceDataSet('tool-row', 'root', 'default') } }}
            style={[styles.container, props.embedded ? styles.containerEmbedded : null, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'root', state: 'default' })]}
        >
            <View style={[styles.header, timelineDensity === 'compact' ? styles.headerCompact : null]}>
                <TouchableOpacity
                    testID="tool-view-header-primary"
                    style={styles.headerMain}
                    onPress={primaryOnPress}
                    activeOpacity={0.8}
                >
                    <View {...{ dataSet: themeSurfaceDataSet('tool-row', 'icon', 'default') }} style={[styles.iconContainer, timelineDensity === 'compact' ? styles.iconContainerCompact : null, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'icon', state: 'default' })]}>
                        {icon}
                    </View>
                    <View style={styles.titleContainer}>
                        <Text {...{ dataSet: themeSurfaceDataSet('tool-row', 'title', 'default') }} style={[styles.toolName, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'title', state: 'default' })]} numberOfLines={find?.reveal?.blockId && ['tool-title', 'tool-subtitle', 'tool-status'].includes(find.reveal.blockId) ? undefined : 1}>
                            {findRanges('tool-title')?.length ? <FindHighlightedText text={toolTitle} ranges={findRanges('tool-title')} /> : toolTitle}
                            {headerStatusText ? <Text {...{ dataSet: themeSurfaceDataSet('tool-row', 'detail', 'default') }} style={[styles.status, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'detail', state: 'default' })]}> {findRanges('tool-status')?.length ? <FindHighlightedText text={headerStatusText} ranges={findRanges('tool-status')} /> : headerStatusText}</Text> : null}
                            {showSubtitleInline && headerDescription ? (
                                <Text {...{ dataSet: themeSurfaceDataSet('tool-row', 'detail', 'default') }} style={[styles.compactSubtitle, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'detail', state: 'default' })]} numberOfLines={find?.reveal?.blockId === 'tool-subtitle' ? undefined : 1}>
                                    {' · '}{findRanges('tool-subtitle')?.length ? <FindHighlightedText text={headerDescription} ranges={findRanges('tool-subtitle')} /> : headerDescription}
                                </Text>
                            ) : null}
                        </Text>
                        {!showSubtitleInline && headerDescription ? (
                            <Text testID="tool-card-subtitle" {...{ dataSet: themeSurfaceDataSet('tool-row', 'detail', 'default') }} style={[styles.toolDescription, themeSurfaceStyles.surface({ surface: 'tool-row', part: 'detail', state: 'default' })]} numberOfLines={find?.reveal?.blockId === 'tool-subtitle' ? undefined : 1}>
                                {findRanges('tool-subtitle')?.length ? <FindHighlightedText text={headerDescription} ranges={findRanges('tool-subtitle')} /> : headerDescription}
                            </Text>
                        ) : null}
                    </View>
                    {statusKind === 'running' && !waitsForMessage && !isMachineOffline && (
                        <View style={styles.elapsedContainer}>
                            <ElapsedView from={toolForRendering.startedAt ?? toolForRendering.createdAt} />
                        </View>
                    )}
                    {statusIcon}
                </TouchableOpacity>

                <View style={styles.headerRight}>
                    {isMachineOffline && !answerWaits ? (
                        <ToolOutcomeStatus testID="tool-view-machine-offline" label={interaction.machinePowerWord ?? t('sessionWork.workerFollow.offline')} glyph="minus-circle" tone="quiet" />
                    ) : null}
                    {errorSummary ? (
                        <View style={styles.headerError}>
                            {/* The status glyph beside the title already marks the failure; the summary adds its words only. */}
                            <Text style={[styles.headerErrorText, isRefusal ? styles.headerErrorTextQuiet : null]} numberOfLines={1}>
                                {errorSummary}
                            </Text>
                        </View>
                    ) : null}
                    {props.headerAction ? (
                        <RowActionRevealSlot
                            revealed={shouldShowTranscriptRowPinAction({
                                platformOS: Platform.OS,
                                isRowHovered: headerActionHost.isHovered,
                                coarsePrimaryPointer,
                                pinned: props.headerAction.pinned,
                            })}
                            style={styles.headerActionsContainer}
                            testID="tool-view-header-reveal-slot"
                        >
                            {props.headerAction.node}
                        </RowActionRevealSlot>
                    ) : null}
                    {headerActions ? (
                        <View style={styles.headerActionsContainer}>
                            {headerActions}
                        </View>
                    ) : null}

                    {secondaryOnPress ? (
                        <HappierPressable
                            testID="tool-view-header-secondary"
                            onPress={secondaryOnPress}
                            style={({ pressed }) => [styles.secondaryAction, pressed ? { opacity: 0.8 } : null]}
                            accessibilityRole="button"
                            accessibilityLabel={secondaryTapAction === 'open' ? t('toolView.open') : t('toolView.expand')}
                        >
                            {secondaryTapAction === 'open' ? (
                                <Icon name="arrow-square-out" size={16} color={theme.colors.text.secondary} />
                            ) : (
                                <Icon
                                    name={isExpanded ? 'caret-up' : 'caret-down'}
                                    size={16}
                                    color={theme.colors.text.secondary}
                                />
                            )}
                        </HappierPressable>
                    ) : null}
                </View>
            </View>

            {/* Content area - either custom children or tool-specific view */}
            {headerModel.shouldHideBodyPermanently ? null : (
                <TranscriptCollapsible id={collapsibleId} createdAt={toolForRendering.createdAt} expanded={isBodyVisible}>
                    <View style={styles.content}>
                        {showSidechainHydrationStatus ? (
                            <SidechainHydrationInlineStatus
                                testID="tool-view-sidechain-hydration-status"
                                status={sidechainHydrationStatus}
                            />
                        ) : null}
                        <ToolInlineBody
                            mode="card"
                            readDetachedOutput={isBodyVisible && (expandedByUser || collapsedDetailLevel === 'summary' || collapsedDetailLevel === 'full')}
                            errorDisplay={errorDisplay}
                            tool={toolForRendering}
                            normalizedToolName={normalizedToolName}
                            metadata={props.metadata}
                            messages={normalizedToolName !== 'Script' || isBodyVisible ? props.messages ?? EMPTY_MESSAGES : EMPTY_MESSAGES}
                            sessionId={sessionId}
                            serverId={props.serverId}
                            messageId={messageId}
                            findBodyBlockId={props.findBodyBlockId ?? (findBodyReveal ? find?.reveal?.blockId : undefined)}
                            interaction={interaction}
                            detailLevel={renderBodyDetailLevel}
                            setHeaderActions={setHeaderActions}
                            declinedApprovalShown={declinedApprovalShown}
                            answerSaysHowItEnded={keptAnswer.saysHowItEnded}
                            answerNotSent={keptAnswer.notSentInBody}
                        />
                        {isExpanded ? props.children : null}
                    </View>
                </TranscriptCollapsible>
            )}

            {renderToolPermissionFooter({
                tool: toolForRendering, toolName: normalizedToolName, sessionId, serverId: props.serverId, messageId,
                metadata: props.metadata, canApprovePermissions: viewerCanAnswer, disabledReason: interaction.permissionDisabledReason,
                showPrompt: (showPermissionPromptsInTranscript && isWaitingForPermission) || answerWaits || keptAnswer.notSent,
                composerPointer: !showPermissionPromptsInTranscript && isWaitingForPermission ? 'card' : undefined,
            })}
            {normalizedToolName === 'Script' && sessionId ? (
                <ScriptChildPrompt sessionId={sessionId} serverId={props.serverId} metadata={props.metadata}
                    sidechainId={toolForRendering.id} approval={scriptChildApproval}
                    composerPointer={showPermissionPromptsInTranscript ? undefined : 'card'}
                    canApprovePermissions={viewerCanAnswer} disabledReason={interaction.permissionDisabledReason} />
            ) : null}
            {matchingApprovalRequests.map((request) => request.approval.status === 'open' && !showPermissionPromptsInTranscript ? (
                // While it waits, the one full card lives in the composer; the call's card only points to it.
                <PendingPromptPointer key={request.artifact.id} testID="approval-pending-pointer" inset="card" />
            ) : (
                <ApprovalPromptCard
                    key={request.artifact.id}
                    chrome="inline"
                    artifact={request.artifact}
                    approval={request.approval}
                    location={approvalLocation}
                    contentDemand={contentDemand}
                    toolOutput={declinedApprovalShown ? readToolOutputText(toolForRendering) : null}
                    sessionId={sessionId ?? request.approval.origin?.sessionId ?? ''}
                    metadata={props.metadata}
                    canApprovePermissions={viewerCanAnswer}
                    disabledReason={interaction.permissionDisabledReason}
                />
            ))}
            {statusKind === 'permission_pending' && viewerCanAnswer ? (
                // Waiting for the person: the one attention edge every tool card shares (lab P6), drawn over
                // the card so it never shifts layout when the wait starts or ends. A viewer who cannot answer
                // sees a quiet card, as on the approval card (`PermissionPromptCard` tone).
                <View testID="tool-view-waiting-edge" pointerEvents="none" style={styles.waitingEdge} />
            ) : null}
        </TranscriptJumpAttention>
        <TranscriptToolResultCard tool={toolForRendering} sessionId={sessionId} serverId={props.serverId} messageId={props.messageId}
            approvalRequests={resultApprovalRequests}
            mediaPreviewEnabled={'canPreviewMedia' in interaction && interaction.canPreviewMedia === true} />
        </TranscriptRowSeqProvider>
        </NativePlanApprovalScope>
    );
});

function ElapsedView(props: { from: number }) {
    const { from } = props;
    const elapsed = useElapsedTime(from);
    return <Text style={styles.elapsedText}>{formatElapsedDuration(elapsed * 1000)}</Text>;
}

const styles = StyleSheet.create((theme) => ({
    container: {
        backgroundColor: glassContentFill(theme.colors.surface.inset, theme.colors),
        borderRadius: theme.parts.toolCard.radius,
        marginVertical: theme.space.s4,
        overflow: 'hidden'
    },
    waitingEdge: {
        ...StyleSheet.absoluteFill,
        borderRadius: theme.parts.toolCard.radius,
        borderWidth: 1,
        borderColor: theme.colors.state.attention.foreground,
    },
    containerEmbedded: {
        // Inside a tool-calls group card the unit card already paints a continuous
        // inset background; dropping the outer margin keeps grouped tools flush so no
        // page background shows between them. The group card owns the fill, so over glass this one clears.
        marginVertical: 0,
        backgroundColor: glassContentFill(theme.colors.surface.inset, theme.colors, { nested: true }),
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: theme.space.s12,
        backgroundColor: glassContentFill(theme.colors.surface.elevated, theme.colors, { nested: true }),
    },
    headerCompact: {
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s10,
    },
    headerMain: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        flex: 1,
    },
    headerRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    headerError: {
        flexDirection: 'row',
        alignItems: 'center',
        // The status glyph sits just before this summary; the space between them is the icon-to-label gap.
        marginLeft: theme.space.s6,
        maxWidth: 240,
    },
    headerErrorText: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.state.danger.textForeground,
    },
    headerErrorTextQuiet: {
        color: theme.colors.text.secondary,
    },
    headerActionsContainer: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    secondaryAction: {
        width: 34,
        height: 34,
        alignItems: 'center',
        justifyContent: 'center',
        marginLeft: 0,
    },
    iconContainer: {
        width: 24,
        height: 24,
        alignItems: 'center',
        justifyContent: 'center',
    },
    iconContainerCompact: {
        width: 18,
        height: 18,
    },
    titleContainer: {
        flex: 1,
    },
    elapsedContainer: {
        marginLeft: theme.space.s8,
    },
    elapsedText: {
        fontSize: 13,
        color: theme.colors.text.secondary,
        fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
    },
    toolName: {
        ...Typography.variant('body', 'semiBold'),
        color: resolveToolRowPaint(theme, 'title').foreground.color,
    },
    status: {
        ...Typography.variant('body'),
        color: resolveToolRowPaint(theme, 'detail').foreground.color,
    },
    toolDescription: {
        ...Typography.variant('body'),
        // Counts and durations change while a call runs; equal-width digits keep the line still.
        fontVariant: ['tabular-nums'],
        color: resolveToolRowPaint(theme, 'detail').foreground.color,
        marginTop: theme.space.s2,
    },
    compactSubtitle: {
        ...Typography.variant('body'),
        // Counts and durations change while a call runs; equal-width digits keep the line still.
        fontVariant: ['tabular-nums'],
        color: resolveToolRowPaint(theme, 'detail').foreground.color,
    },
    content: {
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s8,
        overflow: 'visible'
    },
}));
