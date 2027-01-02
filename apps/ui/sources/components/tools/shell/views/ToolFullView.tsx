import * as React from 'react';
import { useTeamToolForPresentation } from '@/components/tools/shell/presentation/teamToolPresentation';
import { View } from 'react-native';
import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';
import { ToolCall, Message } from "@happier-dev/session-core/messages";
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { CodeView } from '@/components/ui/media/CodeView';
import { Metadata } from '@happier-dev/session-core/state';
import type { DiscardedPendingMessage, PendingMessage } from '@/sync/domains/state/storageTypes';
import { getToolViewComponent, usesStructuredToolDetailsPage } from '@/components/tools/renderers/core/_registry';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { ToolCallDetailsSections } from './ToolCallDetailsSections';
import { CopyToolApprovalScope } from '../approvals/CopyToolApproval';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { StyleSheet } from 'react-native-unistyles';
import { t } from '@/text';
import { normalizeToolCallForRendering } from "@happier-dev/session-core/tools";
import { useToolKeptAnswer } from '../permissions/useToolKeptAnswer';
import { NativePlanApprovalScope } from '@/components/sessions/plans/NativePlanApprovalScope';
import { renderToolPermissionFooter } from '../permissions/renderToolPermissionFooter';
import { useSetting } from '@/sync/domains/state/storage';
import { TextSelectabilityScope } from '@/components/ui/text/Text';
import { resolveToolHeaderTextPresentation } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';
import { resolvePermissionPromptSurface } from '@/utils/sessions/permissions/permissionPromptPolicy';
import { isChannelAnswerCall } from '@/components/sessions/channelAnswers/channelAnswerModel';
import {
    isSidechainHydrationPendingStatus,
    useEnsureSidechainsLoaded,
} from '@/hooks/session/useEnsureSidechainsLoaded';
import { conversationStatesFailure } from '@/components/sessions/transcript/details/conversationStatesFailure';
import { presentRunFailure } from '@/components/tools/renderers/workflow/subAgentRunFailure';
import { ChainTranscriptList } from '@/components/sessions/transcript/ChainTranscriptList';
import { SessionTranscriptSourceProvider, useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { toolDetailsTranscriptSource } from '@/components/sessions/transcript/source/toolDetailsTranscriptSource';
import { applyLoadedToolOutput, detachedToolOutputStatusText, useDetachedToolOutput } from './useDetachedToolOutput';
import { TranscriptNicknameSidechainScope } from '@/components/sessions/transcript/references/TranscriptNicknameReferences';
import { createAppSidechainHistoryLoader } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { hasLoadableToolTranscriptSidechain, resolveToolTranscriptSidechainId } from './resolveToolTranscriptSidechainId';
import {
    SidechainHydrationInlineStatus,
    shouldShowSidechainHydrationInlineStatus,
} from './SidechainHydrationInlineStatus';
import { isSubAgentTranscriptToolName } from '@happier-dev/protocol/tools/v2';
import { resolveInactiveSessionToolCallFailure } from '../permissions/resolveInactiveSessionToolCallFailure';
import { ToolError } from '@/components/tools/shell/presentation/ToolError';
import { resolveToolPermissionTerminalErrorMessage } from '../permissions/resolveToolPermissionTerminalErrorMessage';
import { formatToolPermissionDecisionLabel } from '@/components/approvals/approvalStatusLabel';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { ToolSectionSpacingProvider } from '@/components/tools/shell/presentation/ToolSectionView';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { useHistoricalTranscriptAgentId } from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import { normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { readContributedActionToolReceipt } from '../presentation/resolveToolCallOutcome';
import type { DeclinedApprovalDisposition } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';


interface ToolFullViewProps {
    tool: ToolCall;
    owningMessageId: string;
    sessionId?: string;
    /** Exact Home for the sidechain transcript and its pending-message authorship. */
    serverId?: string | null;
    metadata?: Metadata | null;
    messages?: Message[];
    jumpChildId?: string | null;
    forcePermissionFooterInTranscript?: boolean;
    interaction?: TranscriptInteraction;
    /**
     * Exact-target pending/discarded rows for this sidechain, resolved by the
     * canonical pending owner. They render inside the transcript projection with
     * the ordinary pending-to-committed crossover, never as a footer.
     */
    pendingMessages?: readonly PendingMessage[] | null;
    discardedMessages?: readonly DiscardedPendingMessage[] | null;
    /** The exact destination those rows belong to; omitted means the main Session. */
    pendingRecipient?: PendingMessage['recipient'];
    pendingRunTurnInFlight?: boolean;
    /** A hosting Run surface already presents its own activity. */
    transcriptActivity?: React.ComponentProps<typeof ChainTranscriptList>['activity'];
    /** A tool-details header can use the same projected call as the body. */
    header?: React.ReactNode | ((tool: ToolCall) => React.ReactNode);
    /** The message a conversation opens with when it has no committed row: it scrolls as the first one, with the rows' own spacing. */
    openingRow?: React.ReactNode;
    /** The same matched Action approval decision that the page header displays. */
    declinedApproval?: DeclinedApprovalDisposition | null;
}

export function ToolFullView(props: ToolFullViewProps) {
    const source = useSessionTranscriptSource();
    // A Run hosts a conversation, including tools that open their own detail page.
    const isRun = props.transcriptActivity === 'run';
    const detailSource = React.useMemo(() => isRun ? source : toolDetailsTranscriptSource(source), [isRun, source]);
    return <SessionTranscriptSourceProvider source={detailSource}><ToolFullViewContent {...props} /></SessionTranscriptSourceProvider>;
}

function useContributedActionToolSettlement(tool: ToolCall, serverId: string | null, sessionId: string): ToolCall {
    const receipt = React.useMemo(() => readContributedActionToolReceipt(tool), [tool]);
    const lifetime = useActiveServerAccountScopeLifetime(receipt !== null);
    const scope = selectActiveServerAccountScopeForServer(lifetime?.scope ?? null, serverId);
    const operation = useActionOperation(receipt && scope && serverId ? { serverId, operationId: receipt.operationId } : null,
        receipt && scope ? { actionId: receipt.actionId, machineId: receipt.machineId, lifetime } : undefined);
    const snapshot = operation?.snapshotComplete ? operation.snapshot : null;
    return React.useMemo(() => {
        if (!snapshot || !receipt || !scope || snapshot.actionId !== receipt.actionId
            || snapshot.scope.machineId !== receipt.machineId || snapshot.scope.accountId !== scope.accountId
            || snapshot.scope.sessionId !== sessionId) return tool;
        const terminal = readActionOperationTerminalResultV1(snapshot);
        if (!terminal) return tool;
        return terminal.ok
            ? { ...tool, state: 'completed', result: terminal.result }
            : { ...tool, state: 'error', result: terminal };
    }, [receipt, scope, sessionId, snapshot, tool]);
}

function ToolFullViewContent({ tool, owningMessageId, sessionId, serverId, metadata, messages = [], jumpChildId, forcePermissionFooterInTranscript = false, pendingMessages, discardedMessages, pendingRecipient, pendingRunTurnInFlight, transcriptActivity, header, openingRow, declinedApproval }: ToolFullViewProps) {
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const teamTool = useTeamToolForPresentation(tool, interaction.machineOffline);
    const detachedOutput = useDetachedToolOutput(source, teamTool);
    // This view opens one historical row on its own screen, so the row's own
    // Agent — published by the opener — outranks the Session's current one.
    const historicalAgentId = useHistoricalTranscriptAgentId();
    // Composed at render time: the module-scope stylesheet evaluates once, so a
    // baked-in `layout.maxWidth` would freeze the user's content-width preference.
    const contentMaxWidthStyle = useLayoutMaxWidthStyle();
    const { currentTool, normalizedTool } = React.useMemo(() => {
        const currentTool = applyLoadedToolOutput(teamTool, detachedOutput);
        return {
            currentTool,
            normalizedTool: resolveInactiveSessionToolCallFailure({
                tool: normalizeToolCallForRendering(currentTool),
                permissionDisabledReason: interaction?.permissionDisabledReason,
                machineOffline: interaction?.machineOffline,
                processLost: interaction?.processLost,
                ownWorkEnd: interaction?.ownWorkEnd,
            }),
        };
    }, [detachedOutput, interaction?.machineOffline, interaction?.ownWorkEnd, interaction?.processLost, interaction?.permissionDisabledReason, teamTool]);

    const toolForRendering = useContributedActionToolSettlement(normalizedTool, serverId ?? source.serverId, sessionId ?? source.sessionId);
    const renderedHeader = typeof header === 'function' ? header(toolForRendering) : header;
    const outputExpired = toolForRendering.toolOutputAvailability?.status === 'expired';
    const detachedStatus = detachedToolOutputStatusText(detachedOutput);

    const keptAnswer = useToolKeptAnswer(source, toolForRendering);
    const answerWaits = keptAnswer.waits;
    const permissionTerminalErrorMessage = React.useMemo(() => {
        return resolveToolPermissionTerminalErrorMessage({
            tool: toolForRendering,
            metadata: metadata ?? null,
            permissionDisabledReason: interaction?.permissionDisabledReason,
            historicalAgentId,
        });
    }, [historicalAgentId, interaction?.permissionDisabledReason, metadata, toolForRendering]);

    const permissionTerminalError = permissionTerminalErrorMessage && !keptAnswer.saysHowItEnded ? (
        <TextSelectabilityScope selectable>
            {(resolveToolActionFailure(toolForRendering, 'permission_blocked') || formatToolPermissionDecisionLabel(toolForRendering.permission))
                ? <ToolOutcomeStatus testID="tool-details-permission-decision" label={permissionTerminalErrorMessage} glyph="minus-circle" tone="quiet" />
                : <ToolError message={permissionTerminalErrorMessage} />}
        </TextSelectabilityScope>
    ) : null;

    const normalizedJumpChildId = typeof jumpChildId === 'string' && jumpChildId.length > 0 ? jumpChildId : null;

    const normalizedToolName = React.useMemo(() => {
        return resolveToolHeaderTextPresentation({ tool: toolForRendering, metadata: metadata ?? null }).normalizedToolName;
    }, [metadata, toolForRendering]);

    const transcriptSidechainId = React.useMemo(() => {
        return resolveToolTranscriptSidechainId({ tool: toolForRendering, normalizedToolName });
    }, [normalizedToolName, toolForRendering]);
    const isSubAgentTranscriptTool = isSubAgentTranscriptToolName(normalizedToolName);

    const hasLoadableSidechain = hasLoadableToolTranscriptSidechain(normalizedToolName, toolForRendering);
    const sidechainHydration = useEnsureSidechainsLoaded({
        enabled:
            typeof sessionId === 'string' &&
            sessionId.length > 0 &&
            hasLoadableSidechain && source.loadSidechain !== null,
        sessionId,
        sidechainIds: [transcriptSidechainId],
        loadSidechain: source.loadSidechain,
    });
    const sidechainHydrationStatus = transcriptSidechainId
        ? sidechainHydration.bySidechainId[transcriptSidechainId]?.status ?? sidechainHydration.status
        : sidechainHydration.status;
    const showSidechainLoading =
        isSubAgentTranscriptTool &&
        messages.length === 0 &&
        isSidechainHydrationPendingStatus(
            transcriptSidechainId ? sidechainHydration.bySidechainId[transcriptSidechainId]?.status : undefined,
        );
    const showSidechainHydrationStatus =
        hasLoadableSidechain &&
        shouldShowSidechainHydrationInlineStatus({
            messageCount: messages.length,
            sidechainId: transcriptSidechainId,
            status: sidechainHydrationStatus,
            toolFinished: toolForRendering.state !== 'running',
            normalizedToolName,
        });

    // Check if there's a specialized content view for this tool.
    // ToolFullView always renders the same tool renderer in `detailLevel="full"` mode.
    const SpecializedFullView = getToolViewComponent(normalizedToolName);
    const widePadding = useWindowWidthAtLeast(701);
    const toolViewShowDebugByDefault = useSetting('toolViewShowDebugByDefault');
    const permissionPromptSurface = useSetting('permissionPromptSurface');
    const [showDebug, setShowDebug] = React.useState<boolean>(toolViewShowDebugByDefault);
    const isWaitingForPermission =
        toolForRendering.permission?.status === 'pending' && toolForRendering.state !== 'completed';

    const normalizedSessionId = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : null;
    const sidechainId = transcriptSidechainId;
    const normalizedOwningMessageId = owningMessageId.trim();
    if (normalizedOwningMessageId.length === 0) {
        throw new Error('ToolFullView requires a non-empty owningMessageId');
    }
    const transcriptDatasetIdentity = sidechainId ?? normalizedOwningMessageId;
    const transcriptSessionAddress = normalizeSessionAddress(serverId, normalizedSessionId);
    const transcriptDatasetScope = transcriptSessionAddress
        ? sessionAddressKey(transcriptSessionAddress)
        : normalizedSessionId;
    const sidechainDatasetKey = React.useMemo(
        () => JSON.stringify([transcriptDatasetScope, transcriptDatasetIdentity]),
        [transcriptDatasetIdentity, transcriptDatasetScope],
    );
    const canRenderTaskTranscript =
        normalizedSessionId !== null &&
        isSubAgentTranscriptTool &&
        (sidechainId !== null || messages.length > 0);
    const channelAnswerActionId = isChannelAnswerCall(toolForRendering) ? SEND_CHANNEL_ANSWER_ACTION_REF : undefined;
    const resolvedPermissionPromptSurface =
        forcePermissionFooterInTranscript
            ? 'transcript'
            : resolvePermissionPromptSurface(permissionPromptSurface, toolForRendering.name, channelAnswerActionId);

    const transcriptInteraction = interaction;
    const loadOlderSidechain = React.useMemo(
        () => createAppSidechainHistoryLoader(source.sessionId, sidechainId),
        [source.sessionId, sidechainId],
    );

    const showPermissionPromptsInTranscript = resolvedPermissionPromptSurface === 'transcript';

    const structuredPage = usesStructuredToolDetailsPage(normalizedToolName)
        || (normalizedToolName === 'Read' && toolForRendering.state === 'error');
    const permissionFooter = renderToolPermissionFooter({
        tool: toolForRendering, toolName: normalizedToolName, sessionId: normalizedSessionId,
        serverId: serverId ?? undefined, metadata: metadata || null,
        canApprovePermissions: interaction.canApprovePermissions, disabledReason: interaction.permissionDisabledReason,
        showPrompt: (showPermissionPromptsInTranscript && isWaitingForPermission) || answerWaits || keptAnswer.notSent,
    });

    const handleToggleDebug = React.useCallback(() => {
        setShowDebug((v) => !v);
    }, []);
    const debugCode = React.useMemo(() => {
        if (!showDebug) return null;
        return JSON.stringify({
            name: tool.name,
            normalizedName: normalizedToolName,
            state: toolForRendering.state,
            description: toolForRendering.description,
            input: toolForRendering.input,
            result: outputExpired ? undefined : currentTool.result,
            createdAt: toolForRendering.createdAt,
            startedAt: toolForRendering.startedAt,
            completedAt: toolForRendering.completedAt,
            permission: toolForRendering.permission,
            messages,
            jumpChildId: normalizedJumpChildId,
        }, null, 2);
    }, [
        currentTool.result,
        messages,
        normalizedJumpChildId,
        normalizedToolName,
        outputExpired,
        showDebug,
        tool.name,
        toolForRendering.completedAt,
        toolForRendering.createdAt,
        toolForRendering.description,
        toolForRendering.input,
        toolForRendering.permission,
        toolForRendering.startedAt,
        toolForRendering.state,
    ]);

    // The raw record (with its transport envelope) stays one deliberate press away, as its own quiet section.
    const debugSection = (
        <ItemGroup testID="tool-details-debug">
            <Item
                testID="tool-details-debug-toggle"
                title={t('tools.fullView.debug')}
                detail={showDebug ? t('tools.fullView.hide') : t('tools.fullView.show')}
                accessibilityState={{ expanded: showDebug }}
                onPress={handleToggleDebug}
                showChevron={false}
            />
            {debugCode !== null ? (
                <SectionContentRow testID="tool-details-debug-body">
                    <CodeView wrap code={debugCode} />
                </SectionContentRow>
            ) : null}
        </ItemGroup>
    );

    if (canRenderTaskTranscript && normalizedSessionId) {
        // The transcript below already ends in the Run's failure sentence: it is not said above it too.
        const showsOwnResult = SpecializedFullView && !conversationStatesFailure(messages, presentRunFailure(toolForRendering));
        const toolTranscriptHeader =
            (messages.length === 0 || normalizedToolName === 'SubAgentRun' && toolForRendering.state !== 'running')
                && (showsOwnResult || showSidechainHydrationStatus) ? (
                <TextSelectabilityScope selectable>
                    <>
                        {SpecializedFullView && showsOwnResult ? (
                            <SpecializedFullView
                                tool={toolForRendering}
                                metadata={metadata || null}
                                messages={messages}
                                sessionId={sessionId}
                                serverId={serverId ?? undefined}
                                detailLevel="full"
                                interaction={interaction}
                            />
                        ) : null}
                        {showSidechainHydrationStatus ? (
                            <SidechainHydrationInlineStatus
                                testID="tool-sidechain-loading"
                                status={sidechainHydrationStatus}
                            />
                        ) : null}
                    </>
                </TextSelectabilityScope>
            ) : null;
        // The page header stands a section apart from the conversation it names.
        const pageHeader = renderedHeader ? <View style={styles.transcriptPageHeader}>{renderedHeader}</View> : null;
        const transcriptHeader = pageHeader || openingRow || toolTranscriptHeader
            ? <>{pageHeader}{openingRow}{toolTranscriptHeader}</> : null;

        return (
            <View style={[styles.container, { paddingHorizontal: widePadding ? 16 : 0 }]}>
                <View style={[styles.contentWrapper, contentMaxWidthStyle, { flex: 1, minHeight: 0 }]}>
                    <View style={styles.transcriptSection}>
                        <TranscriptNicknameSidechainScope sidechainId={transcriptDatasetIdentity}>
                        <ChainTranscriptList
                            key={sidechainDatasetKey}
                            sessionId={normalizedSessionId}
                            serverId={serverId ?? null}
                            datasetKey={sidechainDatasetKey}
                            messages={messages}
                            metadata={metadata || null}
                            interaction={transcriptInteraction}
                            forcePermissionPromptsInTranscript={forcePermissionFooterInTranscript}
                            pendingMessages={pendingMessages}
                            discardedMessages={discardedMessages}
                            pendingRecipient={pendingRecipient}
                            pendingRunTurnInFlight={pendingRunTurnInFlight}
                            activity={transcriptActivity}
                            isInitialLoadInFlight={showSidechainLoading}
                            loadOlder={sidechainId ? loadOlderSidechain : undefined}
                            jumpToMessageId={normalizedJumpChildId}
                            header={transcriptHeader}
                            footer={
                                <>
                                    {permissionTerminalError}
                                    {permissionFooter}
                                    {/* A conversation page (a Run's or a task's transcript) is the conversation; its raw
                                        record shows only for people who asked for debug details in Settings. */}
                                    {toolViewShowDebugByDefault ? debugSection : null}
                                </>
                            }
                            messageWrapperTestIdPrefix="tool-fullview-transcript-message"
                        />
                        </TranscriptNicknameSidechainScope>
                    </View>
                </View>
            </View>
        );
    }

    const page = (
        <ItemList testID="tool-details-page">
            {renderedHeader}
            {outputExpired || structuredPage || !SpecializedFullView ? (
                <TextSelectabilityScope selectable>
                    <ToolCallDetailsSections tool={toolForRendering} serverId={serverId} sessionId={sessionId} declinedApproval={declinedApproval} />
                </TextSelectabilityScope>
            ) : (
                <PageContentColumn style={[styles.pageBody, normalizedToolName === 'Script' ? styles.scriptBody : null]}>
                    <TextSelectabilityScope selectable>
                        {normalizedToolName === 'Script' && showSidechainHydrationStatus ? (
                            <SidechainHydrationInlineStatus
                                testID="tool-sidechain-loading"
                                status={sidechainHydrationStatus}
                            />
                        ) : null}
                        <ToolSectionSpacingProvider spacing="page">
                            <SpecializedFullView
                                tool={toolForRendering}
                                metadata={metadata || null}
                                messages={messages}
                                sessionId={sessionId}
                                serverId={serverId ?? undefined}
                                detailLevel="full"
                                onDetailsPage
                                jumpChildId={normalizedJumpChildId}
                                interaction={interaction}
                            />
                        </ToolSectionSpacingProvider>
                    </TextSelectabilityScope>
                </PageContentColumn>
            )}
            {!outputExpired && detachedStatus ? (
                <ItemGroup title={t('tools.fullView.output')} testID="tool-details-detached-output-status">
                    <Item title={detachedStatus} mode="info" showChevron={false} />
                </ItemGroup>
            ) : null}
            {permissionTerminalError || permissionFooter ? (
                <PageContentColumn style={styles.pageBody}>
                    {permissionTerminalError}
                    {permissionFooter}
                </PageContentColumn>
            ) : null}
            {debugSection}
        </ItemList>
    );
    return (
        <NativePlanApprovalScope toolName={normalizedToolName} request={toolForRendering.permission} input={toolForRendering.input}
            answersWithCard={((showPermissionPromptsInTranscript && isWaitingForPermission) || answerWaits || keptAnswer.notSent)
                && !outputExpired && !structuredPage && Boolean(SpecializedFullView)}>
            <CopyToolApprovalScope tool={toolForRendering} serverId={serverId ?? null}>{page}</CopyToolApprovalScope>
        </NativePlanApprovalScope>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        paddingTop: theme.space.s12,
    },
    contentWrapper: {
        alignSelf: 'center',
        width: '100%',
    },
    // The call's own body stands on the page header's text edge, so its prose lines up with the title above it.
    pageBody: {
        paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
    },
    scriptBody: {
        // The first section stands clear of the call's outcome, about as far as the sections stand from each other.
        paddingTop: theme.space.s20,
    },
    transcriptPageHeader: {
        paddingBottom: HAPPIER_PAGE_METRICS.sectionGapPx,
    },
    transcriptSection: {
        flex: 1,
        minHeight: 0,
        paddingHorizontal: 0,
    },
}));

// Export styles for use in specialized views
export const toolFullViewStyles = styles;
