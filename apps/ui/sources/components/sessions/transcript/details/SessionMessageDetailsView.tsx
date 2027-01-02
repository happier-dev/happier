import { isSubAgentTranscriptToolName } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import type { ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import * as React from 'react';
import { prepareTranscriptMessageBody } from '../messageDisplayText';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { View } from 'react-native';
import type { TextStyle, ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useSessionAgentInputRoutingControls } from '@/components/sessions/agentInput/routing/useSessionAgentInputRoutingControls';
import { SessionParticipantComposer } from '@/components/sessions/participants/composer/SessionParticipantComposer';
import {
    resolveRunPendingPromptProjection,
    withoutPresentedRunQuestionCalls,
    type RunPendingPromptProjection,
} from '@/components/sessions/participants/composer/resolveRunPendingPromptProjection';
import { Deferred } from '@/components/ui/forms/Deferred';
import { Text } from '@/components/ui/text/Text';
import { useSessionExternalSessionRuntime } from '@/components/sessions/model/useSessionExternalSessionRuntime';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useSessionFinishedExecutionRuns, useSessionRunningExecutionRuns } from '@/hooks/session/useSessionRunningExecutionRuns';
import type { Message } from "@happier-dev/session-core/messages";
import {
    deriveAutoRecipientFromFocusedToolTranscript,
    deriveSessionParticipantTargets,
} from '@/sync/domains/session/participants/deriveSessionParticipantTargets';
import { resolveSessionSubagentVisibleMessages } from '@/sync/domains/session/subagents/visibleMessages/resolveSessionSubagentVisibleMessages';
import { deriveExecutionRunPollingRefreshKey } from '@/sync/domains/session/participants/deriveExecutionRunPollingRefreshKey';
import { deriveEndedSessionSubagentRecipients } from '@/sync/domains/session/subagents/deriveSessionSubagentRecipients';
import { deriveSessionSubagents } from '@/sync/domains/session/subagents/deriveSessionSubagents';
import type { SessionParticipantTarget } from '@/sync/domains/session/participants/participantTargets';
import { shouldEnableExecutionRunPolling } from '@/sync/domains/session/participants/shouldEnableExecutionRunPolling';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useSessionMessages, useSessionPendingMessages } from '@/sync/store/hooks';
import { buildSessionTranscriptAgentAttributionIndex } from "@happier-dev/session-core/messages";
import {
    SessionTranscriptAgentAttributionProvider,
    TranscriptRowSeqProvider,
} from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import { t } from '@/text';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { Typography } from '@/constants/Typography';
import { ToolFullView } from '@/components/tools/shell/views/ToolFullView';
import type { DeclinedApprovalDisposition } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { useSessionRecipientState } from '@/components/sessions/agentInput/routing/useSessionRecipientState';
import { participantRecipientsMatch } from '@/sync/domains/input/participants/resolveParticipantRoutedSend';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { ConversationDetailsFrame } from '@/components/sessions/transcript/details/ConversationDetailsFrame';
import { readSessionRestart } from '@/components/sessions/work/readSessionWorkflowStepRunId';

type SessionMessageDetailsTheme = Readonly<{
    space: Readonly<{ s16: number }>;
    colors: Readonly<{
        text: Readonly<{
            primary: string;
        }>;
    }>;
}>;

type SessionMessageDetailsStyles = Readonly<{
    routeContent: ViewStyle;
    fullViewContainer: ViewStyle;
    messageText: TextStyle;
}>;

export function createSessionMessageDetailsStyles(theme: SessionMessageDetailsTheme): SessionMessageDetailsStyles {
    return {
        routeContent: {
            flex: 1,
            minHeight: 0,
        },
        fullViewContainer: {
            flex: 1,
            padding: theme.space.s16,
        },
        messageText: {
            color: theme.colors.text.primary,
            fontSize: 16,
            lineHeight: 24,
            ...Typography.default(),
        },
    };
}

function TextFullView(props: Readonly<{ text: string }>) {
    const { theme } = useUnistyles();
    const styles = React.useMemo(() => createSessionMessageDetailsStyles(theme), [theme]);

    return (
        <View style={styles.fullViewContainer}>
            <Text style={styles.messageText}>{props.text}</Text>
        </View>
    );
}

function ensureAutoRecipientTarget(
    targets: readonly SessionParticipantTarget[],
    autoRecipient: ParticipantRecipientV1 | null,
): readonly SessionParticipantTarget[] {
    if (!autoRecipient) return targets;

    const alreadyPresent = targets.some((target) => participantRecipientsMatch(target.recipient, autoRecipient));
    if (alreadyPresent) return targets;

    if (autoRecipient.kind === 'execution_run') {
        // A host that knows the Run's name supplies it on the recipient; the id is only the last resort.
        const displayLabel = autoRecipient.label?.trim() || t('session.participants.executionRun', { runId: autoRecipient.runId });
        const injectedTarget = {
            key: `execution_run:${autoRecipient.runId}`,
            displayLabel,
            recipient: { kind: 'execution_run', runId: autoRecipient.runId, label: displayLabel } satisfies ParticipantRecipientV1,
        } satisfies SessionParticipantTarget;
        return [injectedTarget, ...targets];
    }

    if (autoRecipient.kind === 'agent_team_broadcast') {
        const displayLabel = t('session.participants.broadcast', { teamId: autoRecipient.teamId });
        const injectedTarget = {
            key: `agent_team_broadcast:${autoRecipient.teamId}`,
            displayLabel,
            recipient: { kind: 'agent_team_broadcast', teamId: autoRecipient.teamId } satisfies ParticipantRecipientV1,
        } satisfies SessionParticipantTarget;
        return [injectedTarget, ...targets];
    }

    const displayLabel = autoRecipient.memberLabel ? autoRecipient.memberLabel : autoRecipient.memberId;
    const injectedTarget = {
        key: `agent_team_member:${autoRecipient.teamId}:${autoRecipient.memberId}`,
        displayLabel,
        recipient: {
            kind: 'agent_team_member',
            teamId: autoRecipient.teamId,
            memberId: autoRecipient.memberId,
            ...(autoRecipient.memberLabel ? { memberLabel: autoRecipient.memberLabel } : {}),
        } satisfies ParticipantRecipientV1,
    } satisfies SessionParticipantTarget;

    return [injectedTarget, ...targets];
}

function ToolCallDetailsView(props: Readonly<{
    message: Extract<Message, { kind: 'tool-call' }>;
    sessionId: string;
    session: Session;
    jumpChildId: string | null;
    showComposer: boolean | 'host';
    presentedRunQuestionCallIds?: ReadonlySet<string>;
    bottomCleared: boolean;
    recipientOverride?: ParticipantRecipientV1;
    pendingRunTurnInFlight?: boolean;
    header?: React.ComponentProps<typeof ToolFullView>['header'];
    openingRow?: React.ComponentProps<typeof ToolFullView>['openingRow'];
    transcriptActivity?: React.ComponentProps<typeof ToolFullView>['transcriptActivity'];
    declinedApproval?: DeclinedApprovalDisposition | null;
}>) {
    const ownerMetadata = readSessionOwnerMetadataView(props.session);
    const accountScopeResolution = useServerCredentialAccountScopeResolution(props.session.serverId);
    const accountScope = props.session.serverId === undefined ? undefined
        : accountScopeResolution.kind === 'bound' ? accountScopeResolution.scope : null;
    // Attribution dividers and Run polling read structure, not streamed text; the shown row arrives via props.
    const { messages: committedMessages } = useSessionMessages(props.sessionId, { textUpdates: false });
    // This screen shows one row from the transcript in isolation. Without the
    // transcript's divider index it would fall back to the Session's current
    // Agent, which is exactly the row a switched Session gets wrong.
    const agentAttributionIndex = React.useMemo(
        () => buildSessionTranscriptAgentAttributionIndex(committedMessages),
        [committedMessages],
    );
    const executionRunsEnabled = useFeatureEnabled('execution.runs', props.session.serverId
        ? { scopeKind: 'spawn', serverId: props.session.serverId }
        : undefined);
    const executionRunPollingEnabled = React.useMemo(() => {
        return shouldEnableExecutionRunPolling({
            executionRunsFeatureEnabled: executionRunsEnabled,
            messages: committedMessages,
        });
    }, [committedMessages, executionRunsEnabled]);
    const executionRunPollingRefreshKey = React.useMemo(() => {
        return deriveExecutionRunPollingRefreshKey(committedMessages);
    }, [committedMessages]);
    const executionRunRoster = {
        sessionId: props.sessionId,
        serverId: props.session.serverId,
        enabled: executionRunPollingEnabled,
    };
    const runningExecutionRuns = useSessionRunningExecutionRuns({ ...executionRunRoster, refreshKey: executionRunPollingRefreshKey });
    const finishedExecutionRuns = useSessionFinishedExecutionRuns(executionRunRoster);
    const listedExecutionRuns = React.useMemo(
        () => finishedExecutionRuns.length ? [...runningExecutionRuns, ...finishedExecutionRuns] : runningExecutionRuns,
        [runningExecutionRuns, finishedExecutionRuns],
    );
    const externalSessionRuntime = useSessionExternalSessionRuntime({
        sessionId: props.sessionId,
        metadata: ownerMetadata,
        serverId: props.session.serverId,
    });
    const canControlExecutionRuns = !externalSessionRuntime.takeoverRequired;

    const interaction = useSessionTranscriptSource().useInteraction();

    const focusedTool = props.message.tool;
    const toolName = focusedTool?.name;
    const canShowComposer = typeof toolName === 'string' && isSubAgentTranscriptToolName(toolName);

    const baseParticipantTargets = React.useMemo(() => {
        return deriveSessionParticipantTargets({
            accountScope,
            session: props.session,
            messages: committedMessages,
            activeExecutionRuns: listedExecutionRuns,
            canControlExecutionRuns,
        });
    }, [accountScope, canControlExecutionRuns, committedMessages, props.session, listedExecutionRuns]);

    const inferredRecipient = React.useMemo(() => {
        if (!canShowComposer) return null;
        return deriveAutoRecipientFromFocusedToolTranscript({
            accountScope,
            session: props.session,
            tool: focusedTool,
            messages: committedMessages,
            activeExecutionRuns: listedExecutionRuns,
            focusedMessages: props.message.children,
            canControlExecutionRuns,
        });
    }, [accountScope, canControlExecutionRuns, canShowComposer, committedMessages, focusedTool, props.message.children, props.session, listedExecutionRuns]);

    // A mounted Run Details surface already has an exact, server-loaded Run
    // identity. It must not re-infer (and potentially retarget) that destination
    // from a neighboring transcript/tool projection.
    const autoRecipient = props.recipientOverride ?? inferredRecipient;

    const visibleFocusedMessages = React.useMemo(() => {
        return resolveSessionSubagentVisibleMessages({
            accountScope,
            session: props.session,
            tool: focusedTool,
            messages: committedMessages,
            focusedMessages: props.message.children,
            activeExecutionRuns: listedExecutionRuns,
        });
    }, [accountScope, committedMessages, focusedTool, props.message.children, props.session, listedExecutionRuns]);

    const helpers = React.useMemo(() => props.recipientOverride ? [] : deriveSessionSubagents({
        accountScope, session: props.session, messages: committedMessages, activeExecutionRuns: listedExecutionRuns,
    }), [accountScope, committedMessages, listedExecutionRuns, props.recipientOverride, props.session]);
    const endedRecipients = React.useMemo(() => deriveEndedSessionSubagentRecipients(helpers), [helpers]);

    const participantTargets = React.useMemo(() => {
        if (props.recipientOverride) return ensureAutoRecipientTarget([], props.recipientOverride);
        // The roster decides about a helper it knows: one that isn't at work must not count as reachable here.
        const known = autoRecipient?.kind === 'agent_team_member'
            && helpers.some(({ recipient }) => recipient && participantRecipientsMatch(recipient, autoRecipient));
        return known ? baseParticipantTargets : ensureAutoRecipientTarget(baseParticipantTargets, autoRecipient);
    }, [autoRecipient, baseParticipantTargets, helpers, props.recipientOverride]);

    const recipientState = useSessionRecipientState({ targets: participantTargets, autoRecipient, endedRecipients });
    const routingControls = useSessionAgentInputRoutingControls({
        isReadOnly: !canShowComposer,
        participantTargets,
        recipientState,
    });

    const extraActionChips = routingControls.extraActionChips;

    const shouldShowComposer = props.showComposer === true && canShowComposer && autoRecipient !== null;
    const forcePermissionFooterInTranscript = !shouldShowComposer && props.showComposer !== 'host';

    // Exact-target pending rows for this Run only. Main, Run A and Run B queues stay
    // isolated because the canonical pending owner filters by this recipient.
    const executionRunRecipient = React.useMemo(
        () => (autoRecipient?.kind === 'execution_run'
            ? ({ kind: 'execution_run', runId: autoRecipient.runId } as const)
            : undefined),
        [autoRecipient],
    );
    const targetPending = useSessionPendingMessages(props.sessionId, executionRunRecipient, accountScope);

    const renderConversation = (runPrompts?: RunPendingPromptProjection) => {
        const presentedQuestionCallIds = runPrompts?.composerQuestionCallIds ?? props.presentedRunQuestionCallIds;
        const composer = shouldShowComposer ? (
            <SessionParticipantComposer
                sessionId={props.sessionId}
                serverId={props.session.serverId}
                canSendMessages={interaction.canSendMessages}
                recipient={recipientState.recipient}
                recipientUnreachable={recipientState.recipientUnreachable}
                recipientEnded={recipientState.recipientEnded}
                runPrompts={runPrompts}
                executionRunRequestedAction={recipientState.executionRunRequestedAction}
                onExecutionRunRequestedActionSent={recipientState.clearSentExecutionRunRequestedAction}
                extraActionChips={extraActionChips}
            />
        ) : null;

        return (
            <SessionTranscriptAgentAttributionProvider value={agentAttributionIndex}>
            <TranscriptRowSeqProvider value={props.message.seq ?? null}>
            <ConversationDetailsFrame composer={composer} cleared={props.bottomCleared}>
                <ToolFullView
                    tool={props.message.tool}
                    owningMessageId={props.message.id}
                    messages={withoutPresentedRunQuestionCalls([...visibleFocusedMessages], presentedQuestionCallIds)}
                    sessionId={props.sessionId}
                    serverId={props.session.serverId}
                    metadata={ownerMetadata}
                    interaction={interaction}
                    jumpChildId={props.jumpChildId}
                    forcePermissionFooterInTranscript={forcePermissionFooterInTranscript}
                    pendingMessages={executionRunRecipient ? targetPending.messages : null}
                    discardedMessages={executionRunRecipient ? targetPending.discarded : null}
                    pendingRecipient={executionRunRecipient}
                    pendingRunTurnInFlight={props.recipientOverride ? props.pendingRunTurnInFlight
                        : runningExecutionRuns.find(run => run.runId === executionRunRecipient?.runId)?.turnInFlight ?? undefined}
                    transcriptActivity={props.transcriptActivity}
                    header={props.header}
                    openingRow={props.openingRow}
                    declinedApproval={props.declinedApproval}
                />
            </ConversationDetailsFrame>
            </TranscriptRowSeqProvider>
            </SessionTranscriptAgentAttributionProvider>
        );
    };
    return shouldShowComposer && executionRunRecipient ? (
        <RunPromptProjection runId={executionRunRecipient.runId}>{renderConversation}</RunPromptProjection>
    ) : renderConversation();
}

function RunPromptProjection(props: Readonly<{
    runId: string;
    children: (projection: RunPendingPromptProjection) => React.ReactNode;
}>) {
    const source = useSessionTranscriptSource();
    const pending = source.usePendingRequests();
    const { permissionDisabledReason, processLost } = source.useInteraction();
    const projection = React.useMemo(
        () => resolveRunPendingPromptProjection(pending, props.runId, { permissionDisabledReason, processLost }),
        [pending, permissionDisabledReason, processLost, props.runId],
    );
    return props.children(projection);
}

export const SessionMessageDetailsView = React.memo((props: Readonly<{
    sessionId: string;
    session: Session;
    message: Message;
    jumpChildId?: string | null;
    /** `host`: the page around this one holds the conversation's composer, which carries its requests too. */
    showComposer?: boolean | 'host';
    /** Native question calls whose scoped Session cards are already presented by the Run page. */
    presentedRunQuestionCallIds?: ReadonlySet<string>;
    /** The page around this one already keeps the bottom clear. */
    bottomCleared?: boolean;
    recipientOverride?: ParticipantRecipientV1;
    pendingRunTurnInFlight?: boolean;
    /** What scrolls above the conversation: the tool-details page's own header, or a phone Run page's choices. */
    header?: React.ComponentProps<typeof ToolFullView>['header'];
    openingRow?: React.ComponentProps<typeof ToolFullView>['openingRow'];
    transcriptActivity?: React.ComponentProps<typeof ToolFullView>['transcriptActivity'];
    declinedApproval?: DeclinedApprovalDisposition | null;
}>) => {
    const { theme } = useUnistyles();
    const styles = React.useMemo(() => createSessionMessageDetailsStyles(theme), [theme]);
    const { machineReachability, machinePower } = useSessionMachineReachability(props.sessionId, props.session.serverId);
    const interaction = React.useMemo(() => deriveTranscriptInteractionFromSession(
        props.session, machineReachability, machinePower?.word),
    [props.session.access, props.session.active, props.session.presence, props.session.archivedAt, props.session.metadata, props.session.metadataLayoutVersion,
        props.session.ownerMetadataView, props.session.historicalContentReadOnly, props.session.latestTurnStatus, props.session.lastRuntimeIssue, machineReachability, machinePower?.word]);

    return (
        <AppSessionTranscriptSourceProvider sessionId={props.sessionId} serverId={props.session.serverId} interaction={interaction}>
        <View style={styles.routeContent}>
            <Deferred>
                {props.message.kind === 'tool-call' ? (
                    <ToolCallDetailsView
                        message={props.message}
                        sessionId={props.sessionId}
                        session={props.session}
                        jumpChildId={props.jumpChildId ?? null}
                        showComposer={props.showComposer ?? true}
                        presentedRunQuestionCallIds={props.presentedRunQuestionCallIds}
                        bottomCleared={props.bottomCleared === true}
                        recipientOverride={props.recipientOverride}
                        pendingRunTurnInFlight={props.pendingRunTurnInFlight}
                        transcriptActivity={props.transcriptActivity}
                        header={props.header}
                        openingRow={props.openingRow}
                        declinedApproval={props.declinedApproval}
                    />
                ) : props.message.kind === 'agent-text' || props.message.kind === 'user-text' ? (
                    <ConversationDetailsFrame cleared={props.bottomCleared === true}>
                        <TextFullView text={prepareTranscriptMessageBody(props.message, {
                            sessionRestart: readSessionRestart(props.session),
                            ownerAccountId: props.session.ownerAccountId,
                        }).text ?? ''} />
                    </ConversationDetailsFrame>
                ) : null}
            </Deferred>
        </View>
        </AppSessionTranscriptSourceProvider>
    );
});
