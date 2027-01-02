import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { resolveConnectedAccountAccessMode } from '@/components/settings/connectedServices/model/resolveConnectedAccountAccessMode';
import { useQualifiedConnectedAccountProfileSource } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountProfileSource';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { EXECUTION_RUN_KIND_BY_INTENT } from '@happier-dev/protocol/execution/runs/startRequest';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { ExecutionRunGetRequest, ExecutionRunGetResponse, ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunStopResponseSchema, isExecutionRunActive } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ExecutionRunCancelTurnResponseSchema } from '@happier-dev/protocol/execution/runs/cancelTurn';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { hasRawSessionAttachmentSelectionV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/sessions/userMessageRpc';
import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useUnistyles } from 'react-native-unistyles';

import {
    isExecutionRunNotRunningMutationError,
    isExecutionRunMutationCancelled,
    isExecutionRunMutationForbidden,
    isSessionRunHostAbsentFailure,
    sessionExecutionRunGet,
} from '@/sync/ops/sessionExecutionRuns';
import { readRetainedRunSidechainId } from '@/sync/api/session/readRetainedRunSidechainId';
import {
    useMessage,
    useResolvedSessionMessageRouteId,
    useSessionMessages,
    useSessionPendingMessages,
    useSessionSidechainMessages,
} from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { ExecutionRunSetupAnswerNotice } from '@/components/sessions/runs/ExecutionRunSetupAnswerNotice';
import { useExecutionRunEmptyPoolName } from '@/components/sessions/runs/useExecutionRunEmptyPoolName';
import { useRunSetupWait } from '@/components/sessions/runs/useRunSetupWait';
import { readExecutionRunRecoveryWaitTitle, resolveExecutionRunStatusPresentation, resolveSessionAgentActivityAttention } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { RunWorkNotifications, type RunWorkNotificationSource } from '@/components/sessions/work/RunWorkNotifications';
import { executionRunStopInput } from '@/components/sessions/runs/executionRunStopInput';
import { renderExecutionRunStructuredMeta } from '@/components/sessions/runs/renderExecutionRunStructuredMeta';
import { useExecutionRunFolder } from '@/components/sessions/runs/details/useExecutionRunFolder';
import { SessionExecutionRunInfoCard } from '@/components/sessions/runs/details/SessionExecutionRunInfoCard';
import { VoiceRunWatchControl } from '@/components/sessions/runs/details/VoiceRunWatchControl';
import {
    readDaemonExecutionRunProcessLine,
    resolveDaemonExecutionRunFallback,
    type ExecutionRunTranscriptFallback,
} from '@/components/sessions/runs/details/resolveDaemonExecutionRunFallback';
import { resolveExecutionRunGetFailureLoadedState } from '@/components/sessions/runs/details/resolveExecutionRunGetFailureLoadedState';
import { MessageView } from '@/components/sessions/transcript/MessageView';
import { SessionMessageDetailsView } from '@/components/sessions/transcript/details/SessionMessageDetailsView';
import { deriveReadOnlyTranscriptInteraction } from '@/components/sessions/transcript/forkContext/deriveReadOnlyTranscriptInteraction';
import { TranscriptFailureNotice } from '@/components/sessions/transcript/events/TranscriptEventRow';
import { StructuredResultView } from '@/components/tools/renderers/system/StructuredResultView';
import { WorkflowReviewValue } from '@/components/workflows/run/WorkflowReviewCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { ConstrainedScreenContent } from '@/components/ui/layout/ConstrainedScreenContent';
import {
    NO_EXECUTION_RUN_INTERACTION,
    resolveExecutionRunInteractionAffordances,
} from '@/sync/domains/executionRuns/executionRunInteractionAffordances';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { Text } from '@/components/ui/text/Text';
import { buildToolCallMessageRouteId } from "@happier-dev/session-core/messages";
import type { Message, ToolCall } from "@happier-dev/session-core/messages";
import { useDeviceType } from '@/utils/platform/responsive';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { navigateWithBlurOnWeb } from '@/utils/platform/navigateWithBlurOnWeb';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { findTranscriptExecutionRunState, readSessionAgentRunLaunchTask } from '@/sync/domains/session/subagents/executionRuns/deriveTranscriptExecutionRunStateIndex';
import { buildExecutionRunPublicStateFromTranscriptState } from '@/sync/domains/session/subagents/executionRuns/executionRunPublicStateFromTranscript';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeRunStartContentOmissions } from '@/components/capabilities/status/capabilityNoticeReason';
import {
    isSidechainHydrationPendingStatus,
    useEnsureSidechainsLoaded,
} from '@/hooks/session/useEnsureSidechainsLoaded';
import { ConversationDetailsFrame } from '@/components/sessions/transcript/details/ConversationDetailsFrame';
import { conversationStatesFailure } from '@/components/sessions/transcript/details/conversationStatesFailure';
import { ChainTranscriptList } from '@/components/sessions/transcript/ChainTranscriptList';
import { SuggestedReplySubmitContext } from '@/components/sessions/transcript/suggestedReplies';
import { requestRegisteredComposerSubmit } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import { resolveTranscriptMessageDisplayText } from '@/components/sessions/transcript/messageDisplayText';
import { normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { applyExecutionRunActivityState } from '@/sync/runtime/executionRuns/executionRunActivityState';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { subscribeExecutionRunActivity, type ExecutionRunActivityNotification } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { getSessionDraftSnapshot, subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { PendingMessagesTranscriptBlock } from '@/components/sessions/pending/PendingMessagesTranscriptBlock';
import { SessionExchangeCheckInBanner, useSessionExchangeCheckInRoot } from '@/components/sessions/pending/ExchangeCheckInBanner';
import { SessionParticipantComposer, type ParticipantComposerPreparedSubmission } from '@/components/sessions/participants/composer/SessionParticipantComposer';
import { resolveAgentInputColumn } from '@/components/sessions/agentInput/layout/agentInputColumn';
import { useSessionRecipientState } from '@/components/sessions/agentInput/routing/useSessionRecipientState';
import { resolveExecutionRunRequestedActionLabel } from '@/components/sessions/agentInput/routing/executionRunRequestedActionOptions';
import { useSessionAgentInputRoutingControls } from '@/components/sessions/agentInput/routing/useSessionAgentInputRoutingControls';
import type { SessionParticipantTarget } from '@/sync/domains/session/participants/participantTargets';
import { useSessionMachineNotShared } from '@/components/sessions/model/useSessionMachineTarget';
import { useSessionBrowserContextRuntimeContext } from '@/components/sessions/browser/sessionBrowserContextRuntime';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import {
    captureServerCredentialAccountScopeLifetime,
    readCurrentServerCredentialAccountScopeLifetime,
    resolveServerCredentialAccountScope,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { SessionPendingPromptCards } from '@/components/tools/shell/permissions/SessionPendingPromptCards';
import { ExecutionRunPromptSource } from '@/components/tools/shell/permissions/ExecutionRunPromptSource';
import { ExecutionRunPromptCard, toExecutionRunQuestionPrompt } from '@/components/tools/shell/permissions/ExecutionRunPromptCard';
import type { ExecutionRunPromptResponse, ExecutionRunPromptResponseTarget } from '@/components/tools/shell/permissions/executionRunPromptResponseTarget';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import {
    resolveRunPendingPromptProjection,
    withoutPresentedRunQuestionCalls,
} from '@/components/sessions/participants/composer/resolveRunPendingPromptProjection';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { useDiscussionTitles } from '@/components/discussions/useDiscussionTitles';
import { readRunDiscussionOrigin } from '@/components/sessions/agents/presentation/useSessionAgentRowOriginLabels';
import { ExecutionRunContextChip } from '@/components/sessions/runs/ExecutionRunContextChip';
import { useSessionAgentActivityRoster } from '@/hooks/session/useSessionAgentActivity';
import { resolveSessionAgentActivityPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { ExecutionRunStopFailedState } from '@/components/sessions/runs/details/ExecutionRunStopFailedState';
import { useExecutionRunMachineName } from '@/components/sessions/runs/details/useExecutionRunMachineName';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import {
    awaitTranscriptNavigationJumpHandler,
    readTranscriptNavigationJumpHandler,
} from '@/components/sessions/transcript/navigation/transcriptNavigationPaneStore';
import type { TranscriptNavigationEntry } from '@/components/sessions/transcript/navigation/transcriptNavigationTypes';
import { ExecutionRunStepsRow } from '@/components/sessions/runs/details/ExecutionRunStepsRow';
import { AppSessionTranscriptSourceProvider, createAppSidechainHistoryLoader } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { SessionTranscriptSourceProvider, useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { deriveTranscriptInteraction, isSessionWriteKnownDenied } from '@/utils/sessions/deriveTranscriptInteraction';
import { requestRegisteredSessionComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readWorkspaceExecutionRun } from '@/components/sessions/runs/readWorkspaceExecutionRun';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useSetting } from '@/sync/domains/state/storage';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { sendExecutionRunResultToSession } from './sendExecutionRunResultToSession';
import { resolveExecutionRunVisibleMessages } from '@/sync/domains/session/subagents/visibleMessages/resolveSessionSubagentVisibleMessages';
import { readExecutionRunModelId } from '@/components/sessions/runs/resolveExecutionRunSelectionLabel';
import { useRunAnsweringEngine } from '@/components/sessions/runs/useRunAnsweringEngine';
import { ScmDiffSummaryGenerateOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { createScmDiffSummaryResultOperations } from '@/sync/ops/scmDiffSummary/results';
import { hasBrowserContextComposerAttachments } from '@/sync/domains/session/input/browserContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useSessionRealtimeTranscriptConsumer } from '@/hooks/session/useSessionRealtimeTranscriptConsumer';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { readSessionModelRefProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { ProviderKeyRecovery, RunProviderKeyRecoveryContext } from '@/components/sessions/presentation/ProviderKeyRecovery';
import { readRuntimeIssueMessageMeta } from '@/components/sessions/transcript/events/runtimeIssueMessage';
import { VisibleSessionStartFailureContext } from '@/components/sessions/startFailure/sessionStartFailureNotice';
import { providerConnectionRouteTargetForAddress } from '@/components/settings/providers/collection/providerCollectionModel';
import { hasSessionAgentInputAccess, isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { formatSessionFailureLine, presentExecutionRunCompletionNotice, presentExecutionRunFailure, readExecutionRunCompletionError, readExecutionRunIdleInputTurn, readExecutionRunResultFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { SessionUsageLimitRecoveryCard } from '@/components/sessions/usageLimitRecovery/SessionUsageLimitRecoveryBanner';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { confirmSessionDelete } from '@/components/sessions/actions/confirmSessionDelete';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { findLast } from '@/utils/findLast';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { sortTranscriptMessagesOldestFirst, type TranscriptOlderPageLoadResult } from '@happier-dev/session-core/messages';
import { createReadOnlySessionTranscriptSource } from '@/components/sessions/transcript/source/readOnlySessionTranscriptSource';
import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';

type RunTranscriptPage = NonNullable<ExecutionRunGetResponse['transcript']>;

function mergeRunTranscript(
    previous: RunTranscriptPage | undefined,
    page: RunTranscriptPage | undefined,
    direction: 'latest' | 'older',
): RunTranscriptPage | undefined {
    if (!previous || !page) return page;
    const newest = previous.messages.at(-1)?.seq;
    const incomingOldest = page.messages[0]?.seq;
    if (direction === 'latest' && newest != null && incomingOldest != null && incomingOldest > newest + 1) return page;
    const [older, newer] = direction === 'older' ? [page, previous] : [previous, page];
    const byId = new Map(older.messages.map(row => [row.id, row]));
    for (const row of newer.messages) byId.set(row.id, row);
    return retainDeep(previous, { ...older, messages: [...byId.values()].sort((a, b) => a.seq - b.seq) });
}

/** The native calls whose questions the Run asks in its cards; the transcript's rows only point to them. */
const OpenRunQuestionCalls = React.createContext<ReadonlySet<string>>(new Set());

function useRunQuestionAskedBelow(toolCallId: string | null): boolean {
    const calls = React.useContext(OpenRunQuestionCalls);
    return toolCallId !== null && calls.has(toolCallId);
}

function DetachedRunTranscriptSource(props: Readonly<{
    runId: string;
    questionOffers: ExecutionRunGetResponse['questionOffers'];
    serverId: string | null;
    loadOlder: NonNullable<SessionTranscriptSource['history']['loadOlder']>;
    children: React.ReactNode;
}>) {
    const loadOlder = useEventCallback(props.loadOlder);
    const [source] = React.useState((): SessionTranscriptSource => ({
        ...createReadOnlySessionTranscriptSource({
            sessionId: props.runId,
            serverId: props.serverId,
            messages: NO_TRANSCRIPT_MESSAGES,
            metadata: null,
            agentState: null,
            reducerState: null,
            loadOlder,
            sessionRestart: 'unavailable',
        }),
        useQuestionAskedBelow: useRunQuestionAskedBelow,
    }));
    const openCalls = React.useMemo(() => new Set((props.questionOffers ?? []).flatMap(offer =>
        readRunScopedExecutionPermissionRequestIdentity(offer.requestId)?.providerRequestId ?? [])), [props.questionOffers]);
    return (
        <OpenRunQuestionCalls.Provider value={openCalls}>
            <SessionTranscriptSourceProvider source={source}>{props.children}</SessionTranscriptSourceProvider>
        </OpenRunQuestionCalls.Provider>
    );
}


type LoadState =
    | { status: 'loading' }
    | { status: 'error'; error: string; reason?: string; retainedTranscript?: { sidechainId: string; hostAbsent: boolean; addressKey: string; lifetime: ServerAccountScopeLifetime } }
    /** Neither the Run's host nor the loaded transcript has it (agents lab ST "gone", audit B16). */
    | { status: 'gone' }
    | {
        status: 'loaded';
        run: ExecutionRunPublicState;
        latestToolResult?: unknown;
        structuredMeta?: unknown;
        source: 'session_rpc' | 'transcript_fallback' | 'daemon_fallback';
    } & Pick<ExecutionRunGetResponse, 'permissionOffers' | 'questionOffers' | 'usageLimitRecoveryTarget' | 'transcript'>;

/** Why the Run can't be read, when the refusal says so. */
const readRunLoadFailureReason = (failure: unknown) => resolveActionExecutionFailureMessage(failure, '', { closedCodesOnly: true }) || undefined;

const NO_PENDING_RUN_RESPONSES: ReadonlySet<string> = new Set();
const NO_DISCUSSION_IDS: readonly string[] = Object.freeze([]);

/** The Run result projection is read standalone; it carries no transcript around it. */
const NO_TRANSCRIPT_MESSAGES: Message[] = [];

function isSessionEncryptionNotFoundError(input: unknown): boolean {
    if (!input || typeof input !== 'object') return false;
    const code = typeof (input as { errorCode?: unknown }).errorCode === 'string' ? String((input as { errorCode?: string }).errorCode) : '';
    if (code === 'session_encryption_not_found') return true;
    const message = typeof (input as { error?: unknown }).error === 'string' ? String((input as { error?: string }).error) : '';
    return /session encryption not found/i.test(message);
}

function readNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** A stopped Run's own record of its end. No tool ran for it, and the page already says that it was stopped. */
function isExecutionRunStopReceipt(result: unknown, run: ExecutionRunPublicState): boolean {
    if (!result || typeof result !== 'object') return false;
    const receipt = result as Readonly<Record<string, unknown>>;
    return receipt.status === 'cancelled' && receipt.summary === 'Cancelled'
        && receipt.runId === run.runId && receipt.callId === run.callId;
}

function resolveExecutionRunTranscriptToolId(params: Readonly<{
    run?: ExecutionRunPublicState | null;
    latestToolResult?: unknown;
}>): string | null {
    return (
        readNonEmptyString((params.run as { sidechainId?: unknown } | null)?.sidechainId)
        ?? readNonEmptyString((params.run as { callId?: unknown } | null)?.callId)
        ?? readNonEmptyString((params.latestToolResult as { sidechainId?: unknown } | null)?.sidechainId)
        ?? readNonEmptyString((params.latestToolResult as { callId?: unknown } | null)?.callId)
    );
}

export type SessionExecutionRunDetailsViewHandle = Readonly<{
    reload: () => Promise<void>;
}>;

type SessionExecutionRunDetailsViewProps = Readonly<{
    sessionId: string | null;
    /** Existing Runs need their Machine address; daemon inventory does not carry a working directory. */
    workspace?: Readonly<{ machineId: string; cwd?: string }>;
    runId: string;
    serverId?: string | null;
    presentation?: 'screen' | 'panel';
    showInfoCard?: boolean;
    showSendComposer?: boolean;
    retryInputLocalId?: string;
    inputFailure?: React.ComponentProps<typeof SessionParticipantComposer>['initialSendFailure'];
    initialText?: string;
    /** The name the opener already knows (the tab's title), so the wait says what is opening. */
    openingTitle?: string | null;
    reviewersNotStarted?: readonly string[];
    narrationError?: string | null;
    /** Closes the hosting dialog or Details tab when leaving this Run for recovery. */
    onRequestClose?: () => void;
    /** The opener found the Run's Session removed: a missing Run went with it, rather than being pruned. */
    sessionRemoved?: boolean;
    /**
     * Hands the host a better name for this Run once it is known: the title the Run was given, or
     * its intent where the opener only had its id (a tab restored from before titles existed).
     */
    onTitleResolved?: (title: string) => void;
}>;

export const SessionExecutionRunDetailsView = React.memo(React.forwardRef<SessionExecutionRunDetailsViewHandle, SessionExecutionRunDetailsViewProps>((props, ref) => {
    // Explicit absence also masks a surrounding Session pane's transcript authority.
    return props.sessionId === null ? <SessionTranscriptSourceProvider source={null}>
        <SessionExecutionRunDetailsContent {...props} ref={ref} />
    </SessionTranscriptSourceProvider> : <AppSessionTranscriptSourceProvider sessionId={props.sessionId} serverId={props.serverId} sessionRestart="unavailable">
        <SessionExecutionRunDetailsContent {...props} ref={ref} />
    </AppSessionTranscriptSourceProvider>;
}));

const DetachedRunPendingPrompts = React.memo(function DetachedRunPendingPrompts(props: Readonly<{
    executionRun: ExecutionRunPromptResponseTarget;
    serverId?: string;
    permissionOffers?: ExecutionRunGetResponse['permissionOffers'];
    questionOffers?: ExecutionRunGetResponse['questionOffers'];
    attention?: ExecutionRunPublicState['attention'];
    machineAway: boolean;
}>) {
    const { executionRun, serverId, permissionOffers, questionOffers, attention } = props;
    const requests = React.useMemo((): PendingPermissionRequest[] => {
        const choicesByRequest = new Map(attention?.requests?.map(request => [request.requestId, request.nativeChoices]));
        return [
            ...(permissionOffers ?? []).map((offer): PendingPermissionRequest => ({
                id: offer.requestId,
                kind: 'permission',
                tool: offer.tool,
                arguments: offer.arguments,
                createdAt: offer.createdAt,
                mcpTool: offer.mcpTool,
                nativeChoices: choicesByRequest.get(offer.requestId) ?? undefined,
            })),
            ...(questionOffers ?? []).map(toExecutionRunQuestionPrompt),
        ];
    }, [permissionOffers, questionOffers, attention?.requests]);
    if (requests.length === 0) return null;
    return (
        <ExecutionRunPromptSource runId={executionRun.executionRunId} serverId={serverId}>
            {requests.map(request => <ExecutionRunPromptCard key={request.id} request={request} executionRun={executionRun}
                serverId={serverId} canApprovePermissions={executionRun.respond !== undefined}
                disabledReason={props.machineAway ? 'machineAway' : undefined} />)}
        </ExecutionRunPromptSource>
    );
});

/** A line above the composer that shares its card's edges. */
function ComposerColumn(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    return <View style={{ paddingHorizontal: resolveAgentInputColumn({ screenWidth: useWindowWidth() }).paddingHorizontal }}>{props.children}</View>;
}

const SessionExecutionRunDetailsContent = React.forwardRef<SessionExecutionRunDetailsViewHandle, SessionExecutionRunDetailsViewProps>((props, ref) => {
    const source = useOptionalSessionTranscriptSource();
    const pending = source?.usePendingRequests();
    const { theme } = useUnistyles();
    const deviceType = useDeviceType();
    const router = useRouter();
    const explicitServerId = props.serverId?.trim() || null;
    const storedSession = useSessionViewShellSession(props.sessionId ?? '', explicitServerId);
    const session = props.sessionId === null ? null : storedSession;
    const hasQualifiedSession = props.sessionId === null ? props.workspace !== undefined : explicitServerId === null || session !== null;
    const pendingScopeServerId = explicitServerId ?? session?.serverId;
    const machine = useExecutionRunMachineName(session, pendingScopeServerId, props.workspace?.machineId);
    const presence = useMachinePresenceSummary(pendingScopeServerId, machine.machineId);
    const machineReachable = presence.reachability === 'unknown' ? undefined : presence.reachability === 'reachable';
    const detachedMachineOffline = props.sessionId === null && presence.presenceOnline === false;
    const presented = useLayoutPresentationActive();
    useSessionRealtimeTranscriptConsumer(presented && hasQualifiedSession ? props.sessionId : null, pendingScopeServerId);
    // An attached Run's native decisions are queued in its Session, independently of Run replies.
    source?.useWaitingAnswersRead?.(presented && hasQualifiedSession);
    const pendingScopeResolution = useServerCredentialAccountScopeResolution(pendingScopeServerId);
    const pendingOutboxScope = pendingScopeResolution.kind === 'bound' ? pendingScopeResolution.scope : null;
    const { execute: executeAction, executeValue, isCurrent: actionScopeIsCurrent, approval, ready: actionReady } = useMountedActionExecution(pendingOutboxScope);
    const runOperation = React.useMemo(() => props.sessionId === null && props.workspace ? {
        executionRunTargetMachineId: props.workspace.machineId,
        externalActionTarget: { kind: 'machine' as const, machineId: props.workspace.machineId },
    } : {}, [props.sessionId, props.workspace?.machineId]);
    const respondToRunPrompt = React.useCallback(async (response: ExecutionRunPromptResponse) => {
        await executeValue(EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, { runId: props.runId, ...response }, runOperation);
    }, [executeValue, props.runId, runOperation]);
    const [state, setRenderedState] = React.useState<LoadState>({ status: 'loading' });
    const latestState = React.useRef(state);
    const setState = React.useCallback((next: LoadState) => {
        latestState.current = next;
        setRenderedState(next);
    }, []);
    const [daemonProcessLine, setDaemonProcessLine] = React.useState<string | null>(null);
    const [stopFailure, setStopFailure] = React.useState<Readonly<{ message: string; diagnostic: string | null }> | null>(null);
    /** The Run's machine did not confirm a stop: the whole-session fallback is on offer. */
    const [stopUnconfirmed, setStopUnconfirmed] = React.useState(false);
    const [isStopping, setIsStopping] = React.useState(false);
    const [isDeleting, setIsDeleting] = React.useState(false);
    const [interactionError, setInteractionError] = React.useState<string | null>(null);
    const [pendingInteraction, setPendingInteraction] = React.useState<'cancel_turn' | 'resume' | null>(null);
    /** The person's messages that go on after this Stop, until the turn after the stopped one has ended. */
    const [goingOnAfterStop, setGoingOnAfterStop] = React.useState<Readonly<{ count: number; turnId: string | null; address: string }> | null>(null);
    const [resumeInputAddress, setResumeInputAddress] = React.useState<string | null>(null);
    const [rawToolResultExpanded, setRawToolResultExpanded] = React.useState(false);
    const { messages: sessionMessages, isLoaded: sessionMessagesLoaded } = useSessionMessages(
        props.sessionId ?? '',
        { enabled: props.sessionId !== null && hasQualifiedSession, textUpdates: false },
    );
    const previousTranscriptFallback = React.useRef<ExecutionRunTranscriptFallback | null>(null);
    const transcriptFallback = React.useMemo<ExecutionRunTranscriptFallback | null>(() => {
        const transcriptState = findTranscriptExecutionRunState(sessionMessages, props.runId);
        const run = transcriptState ? buildExecutionRunPublicStateFromTranscriptState(transcriptState) : null;
        if (!run || !transcriptState) {
            previousTranscriptFallback.current = null;
            return null;
        }
        const message = sessionMessages.find((row) => row.id === transcriptState.toolMessageRouteId) ?? null;
        const previous = previousTranscriptFallback.current;
        const stableRun = retainDeep(previous?.run, run);
        if (previous?.run === stableRun && previous.message === message) return previous;
        const next = {
            run: stableRun,
            latestToolResult: message?.kind === 'tool-call' ? message.tool?.result : undefined,
            message,
        };
        previousTranscriptFallback.current = next;
        return next;
    }, [props.runId, sessionMessages]);
    const readTranscript = useEventCallback(() => ({ source, sessionMessagesLoaded, transcriptFallback }));
    const readRunHome = useEventCallback(() => pendingScopeServerId);

    // One Run address owns the loaded tree. A load for the address already on
    // screen is a background refresh: it must not replace the loaded surface
    // (and the mounted composer with its text and selection) with a spinner.
    // Only an address that is not loaded yet, or an error, enters `loading`.
    // Only a workspace-owned Run reads through the Account-scoped Action executor; a Session Run's
    // address does not change when that Account scope finishes resolving.
    const workspaceRunExecuteAction = props.sessionId === null ? executeAction : null;
    const runAddressKey = JSON.stringify([explicitServerId, props.sessionId === null ? pendingOutboxScope?.accountId : null, props.sessionId,
        props.workspace?.machineId, props.workspace?.cwd, props.runId]);
    const loadedRunAddressRef = React.useRef<string | null>(null);
    // Keep the composer mounted through a detached Send and any refresh after it fails.
    const retainedDraftAddressRef = React.useRef<string | null>(null);
    const onDetachedDraftRetentionChange = React.useCallback((retain: boolean) => {
        retainedDraftAddressRef.current = retain ? runAddressKey : null;
    }, [runAddressKey]);
    // Request currentness: concurrent loads (route effect, bus notification,
    // interaction, header Refresh) settle in arbitrary order, so only the newest
    // request may write state. Without this an older response overwrites a newer
    // one and the surface silently shows a superseded Run.
    const loadGenerationRef = React.useRef(0);
    const loadRequestRef = React.useRef<{ controller: AbortController; transcriptPending: boolean } | null>(null);

    const readProcessLine = React.useCallback((signal: AbortSignal) => {
        if (!hasQualifiedSession || !explicitServerId || props.sessionId === null) return Promise.resolve(null);
        return readDaemonExecutionRunProcessLine({
            sessionId: props.sessionId,
            serverId: explicitServerId,
            runId: props.runId,
            signal,
        });
    }, [explicitServerId, hasQualifiedSession, props.runId, props.sessionId]);

    const readWorkspaceRun = React.useCallback((request: ExecutionRunGetRequest, signal?: AbortSignal) =>
        readWorkspaceExecutionRun(workspaceRunExecuteAction, request, { ...runOperation, signal }), [workspaceRunExecuteAction, runOperation]);

    const readRun = React.useCallback(async (controller: AbortController, generation: number, reason?: 'prompt' | 'settled_turn' | 'refresh') => {
        const isCurrentRequest = () => !controller.signal.aborted && loadGenerationRef.current === generation;
        if ((props.sessionId === null ? !props.workspace : !props.sessionId) || !props.runId) {
            setState({ status: 'error', error: t('runs.runDetails.failedToLoad') });
            return;
        }
        // A qualified Run route may only use the Session materialized for that
        // exact Home. A same-id Session from the active Home cannot authorize an
        // RPC or seed transcript/daemon fallback state for this address.
        if (!hasQualifiedSession) {
            setState({ status: 'error', error: t('common.unavailable') });
            return;
        }
        const rpcOptions = { ...(explicitServerId ? { serverId: explicitServerId } : {}), signal: controller.signal };
        const getRun = () => props.sessionId !== null
            ? sessionExecutionRunGet(props.sessionId, { runId: props.runId, includeStructured: true }, rpcOptions)
            : readWorkspaceRun({ runId: props.runId, includeStructured: true, transcript: {} }, controller.signal);
        if (loadedRunAddressRef.current !== runAddressKey) {
            retainedDraftAddressRef.current = null;
            loadedRunAddressRef.current = null;
            setState({ status: 'loading' });
            setDaemonProcessLine(null);
        }
        const openingTranscript = readTranscript().transcriptFallback;
        // Work and Details read the same retained transcript index. A terminal Run
        // remains readable after its parent stops, without contacting that runner.
        if (props.sessionId !== null && session?.active === false && openingTranscript
            && openingTranscript.run.status !== 'running') {
            loadedRunAddressRef.current = runAddressKey;
            setState({ status: 'loaded', ...openingTranscript, source: 'transcript_fallback' });
            return;
        }
        const runHome = props.sessionId !== null ? readRunHome() : null;
        // Start from the opening's credential so a late refusal cannot read as a replacement Account.
        const transcriptScope = runHome ? readCurrentServerCredentialAccountScopeLifetime(runHome) ?? resolveServerCredentialAccountScope(runHome).then(
            resolution => resolution.kind === 'bound' ? captureServerCredentialAccountScopeLifetime(resolution) : null,
        ).catch(() => null) : null;
        const first = await getRun();
        if (!isCurrentRequest()) return;
        const result =
            first.ok === false && isSessionEncryptionNotFoundError(first)
                ? await getRun()
                : first;
        if (!isCurrentRequest()) return;
        if (result.ok === false) {
            // A failed enrichment read leaves the current activity witness visible.
            if (reason === 'settled_turn' && loadedRunAddressRef.current === runAddressKey) return;
            if (props.sessionId === null) {
                if (reason === 'prompt') return;
                // An unavailable refresh leaves the open Run and its controls in place.
                if (retainedDraftAddressRef.current === runAddressKey || (
                    loadedRunAddressRef.current === runAddressKey && result.errorCode === 'execution_run_target_unavailable'
                )) return;
                loadedRunAddressRef.current = null;
                setState(result.errorCode === 'execution_run_not_found' ? { status: 'gone' }
                    : { status: 'error', error: String(result.error ?? t('runs.runDetails.failedToLoad')), reason: readRunLoadFailureReason(result) });
                return;
            }
            const transcript = readTranscript();
            if (result.errorCode === 'execution_run_not_found' && !transcript.sessionMessagesLoaded) {
                await transcript.source?.history.loadOlder?.().catch(() => null);
                if (!isCurrentRequest()) return;
            }
            const sessionId = props.sessionId;
            const fallbackState = await resolveExecutionRunGetFailureLoadedState({
                result,
                readTranscriptFallback: () => readTranscript().transcriptFallback,
                loadDaemonFallback: (transcriptFallback) => resolveDaemonExecutionRunFallback({
                    sessionId,
                    serverId: explicitServerId,
                    runId: props.runId,
                    transcriptFallback,
                    signal: controller.signal,
                }),
            });
            if (!isCurrentRequest()) return;
            if (fallbackState) {
                const { daemonProcessLine: processLine, ...loadedState } = fallbackState;
                loadedRunAddressRef.current = runAddressKey;
                setState(loadedState);
                if (loadedState.source === 'daemon_fallback') {
                    setDaemonProcessLine(processLine ?? null);
                }
                return;
            }
            loadedRunAddressRef.current = null;
            const error = String(result.error ?? t('runs.runDetails.failedToLoad'));
            const failureReason = readRunLoadFailureReason(result);
            const hostAbsent = isSessionRunHostAbsentFailure(result.errorCode);
            if (hostAbsent || result.errorCode === 'execution_run_not_found') {
                const lifetime = await transcriptScope;
                if (lifetime?.isCurrent() && isCurrentRequest()) {
                    const sidechainId = await readRetainedRunSidechainId({
                        scope: lifetime.scope, sessionId, runId: props.runId, signal: controller.signal,
                        isCurrent: () => lifetime.isCurrent() && isCurrentRequest(),
                    });
                    if (sidechainId && lifetime.isCurrent() && isCurrentRequest()) {
                        setState({ status: 'error', error, reason: failureReason, retainedTranscript: { sidechainId, hostAbsent, addressKey: runAddressKey, lifetime } });
                        return;
                    }
                }
                if (!isCurrentRequest()) return;
            }
            // The host no longer has the Run and the loaded transcript does not hold it either: say
            // so, instead of a generic failure (or the endless spinner of audit B16). Only a loaded
            // transcript can vouch for that; an unloaded one is still a failure to read.
            if (result.errorCode === 'execution_run_not_found' && readTranscript().sessionMessagesLoaded) {
                setState({ status: 'gone' });
                return;
            }
            setState({ status: 'error', error, reason: failureReason });
            return;
        }
        if (!('run' in result)) {
            loadedRunAddressRef.current = null;
            setState({ status: 'error', error: t('runs.runDetails.failedToLoad') });
            return;
        }
        const run = result.run;
        if (!run || typeof run.runId !== 'string') {
            loadedRunAddressRef.current = null;
            setState({ status: 'error', error: t('runs.runDetails.failedToLoad') });
            return;
        }
        const previous = latestState.current;
        const transcript = props.sessionId === null ? mergeRunTranscript(
            loadedRunAddressRef.current === runAddressKey && previous.status === 'loaded' ? previous.transcript : undefined,
            result.transcript,
            'latest',
        ) : undefined;
        loadedRunAddressRef.current = runAddressKey;
        setDaemonProcessLine(null);
        setState({
            status: 'loaded',
            run,
            latestToolResult: result.latestToolResult,
            structuredMeta: result.structuredMeta,
            usageLimitRecoveryTarget: result.usageLimitRecoveryTarget,
            transcript,
            ...(props.sessionId === null ? { permissionOffers: result.permissionOffers, questionOffers: result.questionOffers } : {}),
            source: 'session_rpc',
        });
        if (reason === 'refresh' && props.sessionId !== null) {
            const sidechainId = resolveExecutionRunTranscriptToolId(result);
            if (sidechainId) {
                await sync.ensureSidechainMessagesLoaded(props.sessionId, sidechainId, { refresh: true });
            }
        }
        return result;
    }, [readWorkspaceRun, explicitServerId, hasQualifiedSession, props.runId, props.sessionId, props.workspace?.machineId, props.workspace?.cwd, runAddressKey, session?.active, readRunHome, readTranscript, setState]);

    const load = React.useCallback(async function load(reason?: 'prompt' | 'settled_turn' | 'refresh' | 'transcript') {
        const active = loadRequestRef.current;
        if (reason === 'transcript' && active && !active.controller.signal.aborted) {
            // Let the visible read finish. One trailing read catches rows committed during it.
            active.transcriptPending = true;
            return;
        }
        active?.controller.abort();
        // Presence changes re-enter this same loader when the computer returns.
        if (detachedMachineOffline) return;
        const controller = new AbortController();
        const request = { controller, transcriptPending: false };
        loadRequestRef.current = request;
        const generation = ++loadGenerationRef.current;
        try {
            return await readRun(controller, generation, reason === 'transcript' ? undefined : reason);
        } finally {
            if (loadRequestRef.current === request) {
                loadRequestRef.current = null;
                if (request.transcriptPending && !controller.signal.aborted) void load('transcript');
            }
        }
    }, [detachedMachineOffline, readRun]);

    const readOlderDetachedRun = useEventCallback(async (): Promise<TranscriptOlderPageLoadResult> => {
        const current = latestState.current;
        if (loadedRunAddressRef.current !== runAddressKey || current.status !== 'loaded') {
            return { loaded: 0, hasMore: false, status: 'not_ready' };
        }
        const beforeSeq = current.transcript?.nextBeforeSeq;
        if (beforeSeq == null) return { loaded: 0, hasMore: false, status: 'no_more' };
        const result = await readWorkspaceRun({ runId: props.runId, includeLatestToolResult: false, transcript: { beforeSeq } });
        const latest = latestState.current;
        if (loadedRunAddressRef.current !== runAddressKey || latest.status !== 'loaded'
            || latest.transcript?.nextBeforeSeq !== beforeSeq) {
            return { loaded: 0, hasMore: true, status: 'not_ready' };
        }
        if (!result.ok || !result.transcript) return { loaded: 0, hasMore: true, status: 'retryable_error' };
        setState({ ...latest, transcript: mergeRunTranscript(latest.transcript, result.transcript, 'older') });
        return { loaded: result.transcript.messages.length, hasMore: result.transcript.hasMore === true,
            status: result.transcript.messages.length > 0 ? 'loaded' : 'no_more' };
    });

    const readRunPromptOutcome = React.useCallback(async (requestId: string) => {
        const result = await load('prompt');
        if (!result) throw new Error(t('runs.runDetails.failedToLoad'));
        return result.permissionOffers?.some(offer => offer.requestId === requestId)
            || result.questionOffers?.some(offer => offer.requestId === requestId) ? 'pending' : 'settled';
    }, [load]);
    const detachedPromptTarget = React.useMemo((): ExecutionRunPromptResponseTarget => ({
        executionRunId: props.runId,
        pendingRequestIds: NO_PENDING_RUN_RESPONSES,
        respond: actionReady && !detachedMachineOffline ? respondToRunPrompt : undefined,
        readRequestOutcome: readRunPromptOutcome,
    }), [props.runId, actionReady, detachedMachineOffline, respondToRunPrompt, readRunPromptOutcome]);

    const attachedMachineReachable = props.sessionId !== null && hasQualifiedSession ? machineReachable : undefined;
    const lastAutomaticLoad = React.useRef<{
        load: typeof load;
        attachedMachineReachable: typeof attachedMachineReachable;
        source: typeof source;
        sessionMessagesLoaded: boolean;
        transcriptFallback: typeof transcriptFallback;
    } | null>(null);
    const observeRun = props.sessionId !== null || presented;
    const reloadTranscriptFallback = useEventCallback(() => {
        // A live reply owns Run state. Transcript rows can fill the tool view
        // without waking the RPC. A pending read checks the latest transcript on failure.
        if (state.status === 'loading' || (state.status === 'loaded' && state.source === 'session_rpc')) return;
        void load();
    });
    React.useEffect(() => {
        if (!presented) {
            if (!observeRun) {
                lastAutomaticLoad.current = null;
                loadRequestRef.current?.controller.abort();
            }
            return;
        }
        const previous = lastAutomaticLoad.current;
        lastAutomaticLoad.current = { load, attachedMachineReachable, source, sessionMessagesLoaded, transcriptFallback };
        if (previous?.load !== load) {
            void load();
            return;
        }
        // Loading the machine inventory is not evidence that the computer returned.
        if (previous.attachedMachineReachable === false && attachedMachineReachable === true) {
            const current = latestState.current;
            // A read begun while the computer was away may still come back with saved history.
            if (current.status !== 'loaded' || current.source !== 'session_rpc') {
                void load();
                return;
            }
        }
        if (previous.source !== source || previous.sessionMessagesLoaded !== sessionMessagesLoaded
            || previous.transcriptFallback !== transcriptFallback) reloadTranscriptFallback();
    }, [attachedMachineReachable, load, observeRun, presented, reloadTranscriptFallback, sessionMessagesLoaded, source, transcriptFallback]);
    const retryHistoryReadOnReconnect = presented && props.sessionId !== null && hasQualifiedSession
        && state.status === 'loaded' && state.source === 'transcript_fallback';
    React.useEffect(() => {
        if (!pendingScopeServerId || !retryHistoryReadOnReconnect) return;
        return subscribeHomeAccountChange(event => {
            if (event.source === 'connected') void load();
        }, { serverIds: [pendingScopeServerId], reconnect: { readNotCurrent: () => true } });
    }, [load, pendingScopeServerId, retryHistoryReadOnReconnect]);
    React.useEffect(() => () => {
        lastAutomaticLoad.current = null;
        loadRequestRef.current?.controller.abort();
    }, []);

    React.useImperativeHandle(ref, () => ({
        reload: async () => { await load('refresh'); },
    }), [load]);

    // Activity carries state for attached Runs and an exact read hint for detached Runs.
    const runActivityServerId = props.sessionId === null ? pendingOutboxScope?.serverId : pendingScopeServerId;
    const runActivityMachineId = props.workspace?.machineId;
    const onRunActivity = useEventCallback((notification: ExecutionRunActivityNotification) => {
        if (notification.runId !== null && notification.runId !== props.runId) return;
        // Compare with the last applied witness even if several pushes precede a render.
        const current = latestState.current;
        const attachedRun = props.sessionId !== null && current.status === 'loaded' && loadedRunAddressRef.current === runAddressKey
            ? current : null;
        const next = attachedRun && applyExecutionRunActivityState(attachedRun, notification);
        if (attachedRun && next) {
            const waitChanged = Boolean(next.run.usageLimitRecovery) !== Boolean(attachedRun.run.usageLimitRecovery);
            const previousTurns = attachedRun.run.inputTurns;
            const turns = next.run.inputTurns;
            const previousTurn = previousTurns?.last;
            const turn = turns?.last;
            const sameTurn = turn && previousTurn && turns?.occurrenceId === previousTurns?.occurrenceId
                && turn.turnId === previousTurn.turnId && turn.state === previousTurn.state;
            // An unchanged socket witness does not carry the already-fetched result or cause.
            const run = sameTurn && turns ? { ...next.run, inputTurns: { ...turns, last: previousTurn } } : next.run;
            setState({ ...next, run, ...(waitChanged ? { usageLimitRecoveryTarget: undefined } : {}) });
            const settledTurnChanged = !sameTurn && !turns?.current && (turn?.state === 'failed' || turn?.state === 'completed');
            // A push can update the status, but the live read owns interaction for this Run.
            const refreshFallback = attachedRun.source !== 'session_rpc';
            if (refreshFallback || waitChanged || settledTurnChanged) {
                if (presented) void load(refreshFallback || waitChanged ? undefined : 'settled_turn');
                else lastAutomaticLoad.current = null;
            }
            return;
        }
        if (!presented) {
            lastAutomaticLoad.current = null;
            return;
        }
        void load(notification.transcriptChanged ? 'transcript' : undefined);
    });
    React.useEffect(() => {
        if (!observeRun || !hasQualifiedSession || !runActivityServerId) return;
        if (props.sessionId !== null) {
            return subscribeExecutionRunActivity({ serverId: runActivityServerId, sessionId: props.sessionId }, onRunActivity);
        }
        if (runActivityMachineId) {
            return subscribeExecutionRunActivity({ serverId: runActivityServerId, machineId: runActivityMachineId },
                onRunActivity, presented ? props.runId : undefined);
        }
    }, [hasQualifiedSession, observeRun, onRunActivity, presented, props.runId, props.sessionId, runActivityMachineId, runActivityServerId]);

    const retainedTranscript = state.status === 'error' ? state.retainedTranscript : undefined;
    const retainedSidechainId = retainedTranscript?.addressKey === runAddressKey && retainedTranscript.lifetime.isCurrent()
        && areServerAccountScopesEqual(retainedTranscript.lifetime.scope, pendingOutboxScope) ? retainedTranscript.sidechainId : null;
    const transcriptToolId = state.status === 'loaded' ? resolveExecutionRunTranscriptToolId(state) : retainedSidechainId;
    const transcriptToolRouteId = React.useMemo(() => buildToolCallMessageRouteId({ toolId: transcriptToolId }), [transcriptToolId]);
    const { snapshot: acpCatalog } = useAcpCatalog(pendingOutboxScope);
    const acpCatalogSnapshot = acpCatalog?.catalog.status === 'ready' && !acpCatalog.stale ? acpCatalog.catalog : undefined;
    const interaction = source ? source.useInteraction() : deriveTranscriptInteraction({ kind: 'public' });
    const { permissionDisabledReason, processLost } = interaction;
    const runPrompts = React.useMemo(
        () => pending && resolveRunPendingPromptProjection(pending, props.runId, { permissionDisabledReason, processLost }),
        [pending, permissionDisabledReason, processLost, props.runId],
    );
    const resolvedTranscriptMessageId = useResolvedSessionMessageRouteId(props.sessionId ?? '', transcriptToolRouteId ?? '');
    const transcriptMessageFromStore = useMessage(props.sessionId ?? '', resolvedTranscriptMessageId ?? transcriptToolRouteId ?? '');
    const transcriptMessage = transcriptMessageFromStore ?? transcriptFallback?.message ?? null;
    const markerTool = props.sessionId !== null && transcriptMessage?.kind === 'tool-call' ? transcriptMessage.tool : null;
    // The task a Session's Agent started this Run with has no committed row of its own. It reads as the message that
    // Session sent here; without a sequence or server id, and read only, its row offers no fork, pin or reaction.
    const launchTaskMessage = React.useMemo<Extract<Message, { kind: 'user-text' }> | null>(() => {
        const task = markerTool ? readSessionAgentRunLaunchTask(markerTool) : null;
        return markerTool && task ? {
            kind: 'user-text', id: `run-task:${props.runId}`, localId: null, createdAt: markerTool.createdAt, text: task.instructions,
            meta: { executionRunInputActor: { actorKind: 'agent', sessionId: task.sourceSessionId } },
        } : null;
    }, [markerTool, props.runId]);
    const launchTaskInteraction = React.useMemo(() => deriveReadOnlyTranscriptInteraction(interaction, true), [interaction]);
    const executionRunRecipient = React.useMemo(() => ({
        kind: 'execution_run' as const,
        runId: props.runId,
    }), [props.runId]);
    const targetPending = useSessionPendingMessages(props.sessionId ?? '', executionRunRecipient, pendingOutboxScope);
    const exchangeCheckInRoot = useSessionExchangeCheckInRoot(props.sessionId ?? '', pendingOutboxScope, executionRunRecipient);
    const hasTargetPending = targetPending.messages.length > 0 || targetPending.discarded.length > 0;
    // The direct Run composer mounts before any transcript tool marker exists, so it composes the
    // same recipient/routing controls the tool-marker branch reaches through
    // `SessionMessageDetailsView`: one canonical send-mode control, no silent default.
    // "To:" names the Run by what it is for (the canonical Run title owner), never by its id.
    const recipientTitle = state.status === 'loaded' ? resolveExecutionRunTitle(state.run, 'recipient') : null;
    const recipientRunIntent = state.status === 'loaded' ? state.run.intent : undefined;
    const targetRunTurnInFlight = state.status === 'loaded' ? state.run.turnInFlight ?? undefined : undefined;
    const promotedSideQuestion = state.status === 'loaded'
        && state.run.intent === 'side_question' && state.run.promoted === true;
    const executionRunParticipantTargets = React.useMemo<readonly SessionParticipantTarget[]>(() => {
        const displayLabel = recipientTitle ?? t('session.participants.executionRun', { runId: executionRunRecipient.runId });
        return [{
            key: `execution_run:${executionRunRecipient.runId}`,
            displayLabel,
            recipient: { ...executionRunRecipient, label: displayLabel },
            ...(recipientRunIntent ? { runIntent: recipientRunIntent } : {}),
        }];
    }, [executionRunRecipient, recipientRunIntent, recipientTitle]);
    const executionRunRecipientState = useSessionRecipientState({
        targets: executionRunParticipantTargets,
        autoRecipient: executionRunParticipantTargets[0]!.recipient,
    });
    const walkthroughConversation = state.status === 'loaded' && state.run.intent === 'scm_diff_summary';
    const canSendRunMessages = props.sessionId === null ? actionScopeIsCurrent() : interaction.canSendMessages;
    const machineNotShared = useSessionMachineNotShared(props.sessionId, explicitServerId ?? session?.serverId);
    const executionRunRoutingControls = useSessionAgentInputRoutingControls({
        isReadOnly: !canSendRunMessages,
        participantTargets: executionRunParticipantTargets,
        recipientState: executionRunRecipientState,
        showExecutionRunRequestedAction: !walkthroughConversation
            && (props.sessionId !== null && !promotedSideQuestion || targetRunTurnInFlight === true),
    });
    const browserContextRuntime = useSessionBrowserContextRuntimeContext();
    const transcriptSidechainIds = React.useMemo(
        () => transcriptToolId === null ? [] : [transcriptToolId],
        [transcriptToolId],
    );

    const sidechainHydration = useEnsureSidechainsLoaded({
        enabled: props.sessionId !== null && transcriptToolId !== null,
        sessionId: props.sessionId ?? '',
        sidechainIds: transcriptSidechainIds,
    });
    // A Run whose profile materializes nothing in the parent transcript never
    // gets a tool marker, so `SessionMessageDetailsView` — which is keyed on that
    // marker — can never host its transcript. The committed rows still exist under
    // the Run's own sidechain, so this branch reads the same sync-owned sidechain
    // projection and renders them through the same shared list, including the
    // pending-to-committed crossover for this exact target.
    const runSidechainMessages = useSessionSidechainMessages(props.sessionId ?? '', props.sessionId === null ? null : transcriptToolId);
    const detachedTranscript = state.status === 'loaded' ? state.transcript : undefined;
    const detachedTranscriptRows = detachedTranscript?.messages;
    const hasDetachedTranscript = Boolean(detachedTranscriptRows?.length || detachedTranscript?.hasMore);
    const runTranscriptMessages = React.useMemo(() => {
        if (props.sessionId !== null) return [...resolveExecutionRunVisibleMessages({
            runId: props.runId, ownerAccountId: session?.ownerAccountId, messages: sessionMessages, focusedMessages: runSidechainMessages,
        })];
        if (!detachedTranscriptRows?.length) return NO_TRANSCRIPT_MESSAGES;
        const normalized = normalizeRawMessages(detachedTranscriptRows.flatMap(row => row.content.t === 'plain' ? [{
            id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt,
            messageRole: row.messageRole, sidechainId: row.sidechainId, raw: row.content.v,
        }] : []));
        return sortTranscriptMessagesOldestFirst(reducer(createReducer(), normalized).messages);
    }, [props.runId, props.sessionId, session?.ownerAccountId, sessionMessages, runSidechainMessages, detachedTranscriptRows]);
    // The Run can be admitted before its transcript marker is materialized. Keep
    // this brief state visible until the canonical sidechain/pending projections
    // provide content; do not infer a timer, queue, or producer-owned lifecycle.
    const showPreMarkerState = props.sessionId !== null && state.status === 'loaded'
        && state.run.status === 'running'
        && transcriptMessage === null
        && runTranscriptMessages.length === 0
        && !hasTargetPending;
    const runTranscriptDatasetKey = React.useMemo(() => {
        const address = normalizeSessionAddress(pendingScopeServerId ?? null, props.sessionId);
        return JSON.stringify([
            address ? sessionAddressKey(address) : props.sessionId,
            transcriptToolId ?? props.runId,
        ]);
    }, [pendingScopeServerId, props.runId, props.sessionId, transcriptToolId]);
    const loadOlderRunSidechain = React.useMemo(
        () => createAppSidechainHistoryLoader(props.sessionId ?? '', props.sessionId === null ? null : transcriptToolId),
        [props.sessionId, transcriptToolId],
    );
    const isRunSidechainHydrating = runTranscriptMessages.length === 0
        && isSidechainHydrationPendingStatus(
            transcriptToolId ? sidechainHydration.bySidechainId[transcriptToolId]?.status : undefined,
        );

    React.useEffect(() => {
        if (!hasQualifiedSession || props.sessionId === null) return;
        if (pendingScopeServerId && !pendingOutboxScope) return;
        fireAndForget(
            sync.fetchPendingMessages(props.sessionId, pendingOutboxScope ?? undefined, executionRunRecipient),
            { tag: 'SessionExecutionRunDetailsView.fetchTargetPending' },
        );
    }, [executionRunRecipient, hasQualifiedSession, pendingOutboxScope, pendingScopeServerId, props.sessionId]);

    const lastTurn = state.status === 'loaded' ? state.run.inputTurns?.last : undefined;
    const unfinishedAnswer = props.sessionId === null && (lastTurn?.state === 'failed' || lastTurn?.state === 'cancelled')
        && lastTurn.result?.kind === 'text' ? lastTurn.result.value : null;

    /**
     * Presentation-only envelope so the Run's own result reaches the transcript's
     * structured projection owner, which reads `state` and `result` and nothing
     * else. It is not a transcript row and is never published anywhere.
     */
    const latestToolResultProjection = React.useMemo<ToolCall | null>(() => {
        if (state.status !== 'loaded') return null;
        const meta = state.structuredMeta;
        const result = unfinishedAnswer ?? (state.latestToolResult === undefined && props.sessionId === null
            && meta !== null && typeof meta === 'object' && 'payload' in meta ? meta.payload : state.latestToolResult);
        const failure = state.run.status === 'failed' ? state.run.error : undefined;
        if (result === undefined && !failure) return null;
        return {
            name: 'SubAgentRun',
            state: 'completed',
            input: { runId: state.run.runId },
            createdAt: 0,
            startedAt: null,
            completedAt: null,
            description: null,
            result: failure && unfinishedAnswer === null ? { status: 'failed', runId: state.run.runId, error: failure } : result,
        };
    }, [state, props.sessionId, unfinishedAnswer]);

    // Result first (agents lab RP1): a Run with a structured result shows that result as the page,
    // and how it got there — its transcript — waits behind one disclosure row. A Run without one
    // (a conversation, a Run still working) keeps its transcript as the body.
    const [showSteps, setShowSteps] = React.useState(false);
    const stepCount = runTranscriptMessages.length;
    const toggleSteps = React.useCallback(() => setShowSteps((current) => !current), []);
    const stepsRow = <ExecutionRunStepsRow expanded={showSteps} stepCount={stepCount} onToggle={toggleSteps} />;
    const structuredMeta = React.useMemo(() => {
        if (state.status !== 'loaded') return null;
        const meta = state.structuredMeta;
        if (!meta || typeof meta !== 'object') return null;
        const kind = typeof (meta as { kind?: unknown }).kind === 'string' ? (meta as { kind: string }).kind : '';
        if (!kind) return null;
        return { kind, payload: (meta as { payload?: unknown }).payload };
    }, [state]);
    // Only a kind with a result page leads with it; any other structured meta (a walkthrough's saved
    // publication) leaves the conversation as the page, with no steps disclosure that hides nothing.
    const resultPage = props.sessionId !== null && structuredMeta
        ? renderExecutionRunStructuredMeta({
            meta: structuredMeta,
            sessionId: props.sessionId,
            interaction,
            presentation: 'page',
            after: stepsRow,
            serverId: runActivityServerId,
            groupId: state.status === 'loaded' ? state.run.display?.groupId ?? null : null,
        })
        : null;
    const structuredCard = showSteps ? null : resultPage;
    const hasStructuredResult = resultPage !== null;
    /** An answer in the form this Run was asked for: its fields read as rows, as a Workflow step's do. */
    const askedForm = state.status === 'loaded' ? state.run.inputTurns?.last?.result?.kind : undefined;
    const answerFields = React.useMemo(() => {
        if (state.status !== 'loaded' || (askedForm !== 'json' && askedForm !== 'decision')) return null;
        const parsed = StrictJsonValueSchema.safeParse(state.latestToolResult);
        return parsed.success && parsed.data !== null && typeof parsed.data === 'object' ? parsed.data : null;
    }, [askedForm, state]);
    /** The result as text for ⋯ → Copy result: the structured summary, else the raw result. */
    const copyResultText = React.useMemo(() => {
        if (unfinishedAnswer !== null) return unfinishedAnswer;
        const summary = (structuredMeta?.payload as { summary?: unknown } | undefined)?.summary;
        if (typeof summary === 'string' && summary.trim()) return summary.trim();
        if (state.status !== 'loaded' || state.latestToolResult === undefined || state.latestToolResult === null) return null;
        if (typeof state.latestToolResult === 'string') return state.latestToolResult;
        try {
            return JSON.stringify(state.latestToolResult, null, 2);
        } catch {
            return null;
        }
    }, [state, structuredMeta, unfinishedAnswer]);
    const sessionWriteDenied = isSessionWriteKnownDenied(session);
    const hasLiveRunRpc = !detachedMachineOffline && state.status === 'loaded' && state.source === 'session_rpc';
    const canMutateRunViaSessionRpc = hasLiveRunRpc && !sessionWriteDenied;
    const showStopFallback = stopUnconfirmed && !sessionWriteDenied;
    // The run's own interaction projection is the only authority here. A transcript or
    // daemon fallback has no live retained controller behind it, so it stays readable
    // and cannot paint a composer, and a bounded job never acquires one by looking
    // long-lived. Status/intent/run-class inference used to decide this locally.
    const interactionAffordances = state.status === 'loaded' && canMutateRunViaSessionRpc
        ? resolveExecutionRunInteractionAffordances(state.run)
        : NO_EXECUTION_RUN_INTERACTION;
    const cancellableInputTurn = state.status === 'loaded'
        && state.run.inputTurns?.current?.state === 'active'
        ? {
            occurrenceId: state.run.inputTurns.occurrenceId,
            turnId: state.run.inputTurns.current.turnId,
        }
        : null;
    const attachedDraftAddress = React.useMemo(() => props.sessionId === null ? null
        : { kind: 'run' as const, sessionId: props.sessionId, runId: props.runId }, [props.runId, props.sessionId]);
    const subscribeAttachedDraft = React.useCallback((listener: () => void) => pendingOutboxScope && attachedDraftAddress
        ? subscribeSessionDraft(pendingOutboxScope, attachedDraftAddress, listener) : () => undefined, [attachedDraftAddress, pendingOutboxScope]);
    // Only whether something is written: typing must not redraw the page.
    const readHasAttachedDraft = React.useCallback(() => pendingOutboxScope !== null && attachedDraftAddress !== null
        && String(getSessionDraftDocumentField(getSessionDraftSnapshot(pendingOutboxScope, attachedDraftAddress)?.document ?? null,
            { kind: 'composer', field: 'text' })?.value ?? '').trim() !== '', [attachedDraftAddress, pendingOutboxScope]);
    const hasAttachedDraft = React.useSyncExternalStore(subscribeAttachedDraft, readHasAttachedDraft, readHasAttachedDraft);
    const resumeNeedsInput = canMutateRunViaSessionRpc && state.status === 'loaded'
        && state.run.lifecycle?.state === 'recoverable_with_input'
        && !walkthroughConversation && !interactionAffordances.canSend && canSendRunMessages && props.showSendComposer !== false;
    const composingResumeInput = resumeNeedsInput && resumeInputAddress === runAddressKey;
    const showResume = !machineNotShared && (interactionAffordances.canResume || resumeNeedsInput && !composingResumeInput);
    const canSend = interactionAffordances.canSend || composingResumeInput && !machineNotShared;
    // What a person wrote but had not sent stays in the box when the Run finishes first, or was never theirs to write to.
    const keepSendDraft = state.status === 'loaded' && (props.sessionId === null
        ? retainedDraftAddressRef.current === runAddressKey
        : hasAttachedDraft && !canSend && (sessionWriteDenied || isExecutionRunTerminalStatus(state.run.status)));
    const canShowSendComposer = props.showSendComposer !== false && (canSend || keepSendDraft);
    const keptDraftRunFinished = state.status === 'loaded' && keepSendDraft && isExecutionRunTerminalStatus(state.run.status);
    const keptDraftClosed = keptDraftRunFinished;
    const composerShown = canShowSendComposer && (!structuredCard || keptDraftClosed || composingResumeInput);
    const promptCardsShown = state.status === 'loaded' && !composerShown && session !== null && Boolean(pendingScopeServerId)
        && runPrompts !== undefined && runPrompts.permissions.length + runPrompts.userActions.length > 0;
    const presentedQuestionCallIds = composerShown ? runPrompts?.composerQuestionCallIds
        : promptCardsShown ? runPrompts.cardQuestionCallIds : undefined;
    const presentedTranscriptMessages = React.useMemo(
        () => withoutPresentedRunQuestionCalls(runTranscriptMessages, presentedQuestionCallIds),
        [presentedQuestionCallIds, runTranscriptMessages],
    );
    const composerSendDisabled = !canSend || keptDraftClosed;
    const runRecipientSelected = executionRunRecipientState.recipient?.kind === 'execution_run'
        && executionRunRecipientState.recipient.runId === props.runId;
    const canSubmitSuggestedReply = composerShown && !composerSendDisabled && canSendRunMessages && runRecipientSelected;
    const runComposerRef = React.useRef<ComposerRefV1 | null>(null);
    const onRunComposerRefAvailable = React.useCallback((ref: ComposerRefV1 | null) => {
        runComposerRef.current = ref;
    }, []);
    const submitSuggestedReply = useEventCallback((text: string) => {
        if (!canSubmitSuggestedReply || !pendingOutboxScope || !runComposerRef.current) return;
        const submitted = requestRegisteredComposerSubmit({
            ref: runComposerRef.current,
            scope: pendingOutboxScope,
            options: { inputTextOverride: text, preserveDraft: true },
        });
        if (submitted) fireAndForget(submitted, { tag: 'SessionExecutionRunDetailsView.suggestedReply' });
    });
    // Reopening a recoverable Run may have to wake the computer.
    const showMachineNotShared = machineNotShared && props.showSendComposer !== false
        && !canSend && (interactionAffordances.canResume || resumeNeedsInput);
    // The conversation this Run was started from (Ask Agent), named in the header and shown as the
    // body's context chip. Its source is qualified by the captured Home.
    const runFolder = useExecutionRunFolder(state.status === 'loaded' ? state.run.workspace : undefined, session, pendingScopeServerId);
    const discussionOrigin = state.status === 'loaded' ? readRunDiscussionOrigin(state.run.launchOrigin, explicitServerId ?? session?.serverId) : null;
    const discussionOriginAddress = React.useMemo(
        () => discussionOrigin ? { serverId: discussionOrigin.serverId } : null,
        [discussionOrigin?.serverId],
    );
    const discussionOriginIds = React.useMemo(
        () => discussionOrigin ? [discussionOrigin.discussionId] : NO_DISCUSSION_IDS,
        [discussionOrigin?.discussionId],
    );
    const discussionTitles = useDiscussionTitles({
        address: discussionOrigin ? discussionOriginAddress : null,
        discussionIds: discussionOriginIds,
    });
    const discussionOriginTitle = discussionOrigin ? discussionTitles.get(discussionOrigin.discussionId) ?? null : null;
    // Whether the Run waits on a person: the roster's canonical attention (the enriched roster is the
    // only owner that observes pending prompts), read into the same words the roster row uses.
    const roster = useSessionAgentActivityRoster({
        sessionId: props.sessionId ?? '',
        serverId: explicitServerId ?? session?.serverId ?? undefined,
        session,
    });
    const rosterRunEntry = roster.readExecutionRunEntry(props.runId);
    const runAttention = React.useMemo(
        () => rosterRunEntry ? resolveSessionAgentActivityPresentation({ entry: rosterRunEntry }).attention : null,
        [rosterRunEntry],
    );
    const setupServerId = explicitServerId ?? session?.serverId ?? pendingScopeServerId;
    const setupWait = useRunSetupWait(state.status === 'loaded' ? state.run : null, setupServerId);
    // The setup notice names the question; the Run status names who it waits for.
    const attention = setupWait === 'you' ? resolveSessionAgentActivityAttention(['user_action'])
        : props.sessionId === null ? undefined : runAttention;
    const runStatus = state.status === 'loaded'
        ? resolveExecutionRunStatusPresentation(state.run, machineReachable, setupWait, attention).label : null;
    const runAnnouncement = stopFailure?.message ?? interactionError ?? (runStatus === null
        ? ''
        : t('executionRuns.details.labels.statusValue', { value: runStatus }));
    const runAnnouncementKey = stopFailure
        ? `stop-error:${stopFailure.message}`
        : interactionError
            ? `interaction-error:${interactionError}`
            : runStatus === null
                ? 'run:unavailable'
                : `run:${props.runId}:${runStatus}`;
    const fallbackReason = state.status === 'loaded' && state.source !== 'session_rpc'
        // Only the computer is missing: sending a message would bring nothing back.
        ? machineReachable === false
            ? `${t('session.transcriptNavigation.machineOffline', { machine: machine.name })} · ${t('runPage.savedConversation')}`
            : session?.active === false && (session.archivedAt ?? null) === null
            ? t('sessionPages.newRun.sessionStoppedReadOnly')
            : state.source === 'transcript_fallback'
            ? t('sessionPages.newRun.transcriptReadOnly')
            : t('sessionPages.newRun.daemonReadOnly')
        : null;
    const loadedIntent = state.status === 'loaded' ? state.run?.intent : undefined;
    const keepWaitingMessages = useEventCallback((count: number | undefined) => {
        const turns = state.status === 'loaded' ? state.run.inputTurns : undefined;
        setGoingOnAfterStop(count ? { count, turnId: turns?.current?.turnId ?? turns?.last?.turnId ?? null, address: runAddressKey } : null);
    });
    const stopRun = React.useCallback(() => {
        if (isStopping) return;
        fireAndForget((async () => {
            setStopFailure(null);
            setInteractionError(null);
            setStopUnconfirmed(false);
            setIsStopping(true);
            let transportIssued = false;
            try {
                const result = await executeAction('execution.run.stop', executionRunStopInput(props.sessionId, { runId: props.runId, intent: loadedIntent }), {
                    ...runOperation,
                    onTransportIssued: () => { transportIssued = true; },
                });
                if (!actionScopeIsCurrent() || isExecutionRunMutationCancelled(result)) return;
                if (result.ok === false) {
                    setStopFailure({
                        message: resolveActionExecutionErrorMessage(result, t('runs.stop.failedToStopRun')),
                        diagnostic: transportIssued ? result.error : null,
                    });
                    if (isExecutionRunNotRunningMutationError(result)) {
                        await load();
                    } else {
                        // The machine did not confirm: offer the existing whole-session fallback.
                        setStopUnconfirmed(props.sessionId !== null && transportIssued && !isExecutionRunMutationForbidden(result));
                    }
                } else {
                    keepWaitingMessages(ExecutionRunStopResponseSchema.safeParse(result.result).data?.queuedPersonMessageCount);
                    await load();
                }
            } catch (error) {
                if (!actionScopeIsCurrent() || isExecutionRunMutationCancelled(error)) return;
                setStopFailure({
                    message: resolveActionExecutionErrorMessage(error, t('runs.stop.failedToStopRun')),
                    diagnostic: transportIssued && error instanceof Error ? error.message : null,
                });
                setStopUnconfirmed(props.sessionId !== null && transportIssued && !isExecutionRunMutationForbidden(error));
            } finally {
                setIsStopping(false);
            }
        })(), { tag: 'SessionExecutionRunDetailsView.stopRun' });
    }, [actionScopeIsCurrent, executeAction, runOperation, isStopping, load, loadedIntent, props.runId, props.sessionId]);
    const deleteRun = React.useCallback(() => {
        const machineId = props.workspace?.machineId;
        if (isDeleting || !machineId) return;
        fireAndForget((async () => {
            setIsDeleting(true);
            try {
                if (!await confirmSessionDelete({ detachedHistory: true }) || !actionScopeIsCurrent()) return;
                const result = await executeAction('session.delete', { machineId, runId: props.runId }, { ...runOperation, confirmed: true });
                if (!actionScopeIsCurrent() || isExecutionRunMutationCancelled(result)) return;
                if (!result.ok) {
                    Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(result, result.error || t('sessionInfo.failedToDeleteSession')));
                    return;
                }
                await load();
            } catch (error) {
                if (!actionScopeIsCurrent() || isExecutionRunMutationCancelled(error)) return;
                Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, error instanceof Error ? error.message : t('sessionInfo.failedToDeleteSession')));
            } finally {
                setIsDeleting(false);
            }
        })(), { tag: 'SessionExecutionRunDetailsView.deleteRun' });
    }, [actionScopeIsCurrent, executeAction, isDeleting, load, props.runId, props.workspace?.machineId, runOperation]);
    const onSessionStopped = React.useCallback(() => {
        setStopUnconfirmed(false);
        setStopFailure(null);
        void load();
    }, [load]);
    const modelRun = state.status === 'loaded' && loadedRunAddressRef.current === runAddressKey ? state.run : null;
    const { engine: answeringEngine, sessionModels, catalogProfiles: nativeModelCatalog } = useRunAnsweringEngine({
        backendTarget: modelRun?.backendTarget, modelId: modelRun ? readExecutionRunModelId(modelRun) : null,
        selection: modelRun?.resolvedSelection, sessionId: props.sessionId, serverId: pendingScopeServerId,
        machineId: props.workspace?.machineId, cwd: props.workspace?.cwd, presented: props.showInfoCard !== false,
    });
    // Show in transcript (⋯): the session transcript owns the jump; this surface only names the
    // Run's row. Offered where the transcript sits beside the Run (the Details tab); the phone
    // route has no reveal owner for it yet.
    const transcriptRouteMessageId = resolvedTranscriptMessageId ?? transcriptToolRouteId ?? null;
    const transcriptMessageSeq = typeof (transcriptMessage as { seq?: unknown } | null)?.seq === 'number'
        ? (transcriptMessage as { seq: number }).seq
        : null;
    const runTitle = state.status === 'loaded' && loadedRunAddressRef.current === runAddressKey
        ? resolveExecutionRunTitle(state.run, 'conversation') : null;
    useDestinationPageTitle(props.presentation === 'screen' ? runTitle : undefined);
    const givenRunTitle = state.status === 'loaded'
        ? state.run.intent === 'scm_diff_summary' ? runTitle : state.run.display?.title?.trim() || null : null;
    const onTitleResolved = props.onTitleResolved;
    React.useEffect(() => {
        if (!onTitleResolved || !runTitle) return;
        const current = props.openingTitle?.trim() ?? '';
        const next = givenRunTitle ?? (current.length === 0 || current.includes(props.runId) ? runTitle : null);
        if (next && next !== current) onTitleResolved(next);
    }, [givenRunTitle, onTitleResolved, props.openingTitle, props.runId, runTitle]);
    const showInTranscript = React.useMemo(() => {
        const sessionId = props.sessionId;
        if (sessionId === null || props.presentation !== 'panel' || !transcriptRouteMessageId || !runTitle) return null;
        const entry: TranscriptNavigationEntry = {
            id: `execution-run:${props.runId}`,
            sessionId,
            seq: transcriptMessageSeq,
            routeMessageId: transcriptRouteMessageId,
            transcriptBlockIndex: null,
            kind: 'deep-link-target',
            role: 'tool',
            label: runTitle,
            promptPreview: null,
            responsePreview: null,
            createdAtMs: null,
            pinned: false,
            pinnedAtMs: null,
            loaded: true,
        };
        return () => {
            const handler = readTranscriptNavigationJumpHandler(sessionId);
            if (handler) {
                void handler(entry);
                return;
            }
            void awaitTranscriptNavigationJumpHandler(sessionId).then((published) => published?.(entry));
        };
    }, [props.presentation, props.runId, props.sessionId, runTitle, transcriptMessageSeq, transcriptRouteMessageId]);
    // ⋯ → Send to ⟨lead⟩: the finished result into the lead Session's composer (canonical handoff).
    const sendTemplate = useSetting('transcriptMessageSendToSessionTemplate');
    const leadServerId = explicitServerId ?? session?.serverId ?? null;
    const leadTitle = session ? getSessionName(session, leadServerId) : null;
    const presentation = props.presentation;
    const leadSessionId = props.sessionId;
    const openRunHref = presentation === 'panel' && !transcriptMessage && leadSessionId !== null
        ? buildSessionExecutionRunRouteHref({ sessionId: leadSessionId, serverId: explicitServerId, runId: props.runId })
        : null;
    const sendToSession = React.useMemo(() => (!sessionWriteDenied && leadSessionId !== null && leadTitle && leadServerId ? {
        sessionTitle: leadTitle,
        onSend: (resultText: string) => {
            fireAndForget(sendExecutionRunResultToSession({
                sessionId: leadSessionId,
                serverId: leadServerId,
                resultText,
                runTitle,
                template: typeof sendTemplate === 'string' ? sendTemplate : '',
                appendDraft: async ({ sessionId, text, sourceSessionId }) => {
                    const result = await executeAction('session.draft.append', { sessionId, text, sourceSessionId });
                    if (!result.ok || !actionScopeIsCurrent()) return false;
                    const parsed = AppShellActionOutputSchemas['session.draft.append'].safeParse(result.result);
                    return parsed.success && parsed.data.status === 'appended';
                },
                // Beside the Session its composer is already on screen; the phone page returns to it.
                revealPrimaryComposer: presentation === 'panel'
                    ? () => undefined
                    : () => router.replace(buildScopedSessionRouteHref({ sessionId: leadSessionId, serverId: leadServerId })),
                focusPrimaryComposer: () => requestRegisteredSessionComposerFocus({ serverId: leadServerId, sessionId: leadSessionId }),
            }), { tag: 'SessionExecutionRunDetailsView.sendToSession' });
        },
    } : null), [actionScopeIsCurrent, executeAction, leadServerId, leadTitle, presentation, leadSessionId, router, runTitle, sendTemplate, sessionWriteDenied]);
    // The one composer here answers this agent, and says so (lab `convo-C1`).
    // The composer invites a reply to who it talks to: a walkthrough conversation's recipient ("Walkthrough"),
    // else the Run's agent. Both entrances (pre-marker and tool-marker) use the same words.
    const replyAgentLabel = state.status === 'loaded'
        ? state.run.intent === 'scm_diff_summary' ? recipientTitle : resolveExecutionRunBackendLabel(state.run.backendTarget, acpCatalogSnapshot)
        : null;
    const replyPlaceholder = replyAgentLabel ? t('agentStart.pane.replyTo', { agent: replyAgentLabel }) : undefined;
    // A walkthrough conversation answers with the model that wrote it, named as the header names it (lab WT3-D3).
    const walkthroughEngine = walkthroughConversation ? answeringEngine : undefined;
    const invokeInteraction = React.useCallback((kind: 'cancel_turn' | 'resume') => {
        if (pendingInteraction !== null) return;
        if (kind === 'resume' && resumeNeedsInput) {
            setResumeInputAddress(runAddressKey);
            return;
        }
        fireAndForget((async () => {
            setInteractionError(null);
            setPendingInteraction(kind);
            try {
                const result = kind === 'cancel_turn'
                    ? cancellableInputTurn
                        ? await executeAction('execution.run.cancel_turn', {
                            sessionId: props.sessionId,
                            runId: props.runId,
                            occurrenceId: cancellableInputTurn.occurrenceId,
                            turnId: cancellableInputTurn.turnId,
                            ...(loadedIntent === 'side_question' ? { sideQuestion: true } : {}),
                        }, runOperation)
                        : { ok: false as const, error: t('runs.runDetails.controlFailed') }
                    : await executeAction('execution.run.ensure', { sessionId: props.sessionId, runId: props.runId, resume: true }, runOperation);
                if (!actionScopeIsCurrent()) return;
                if (result.ok === false) {
                    setInteractionError(resolveActionExecutionErrorMessage(result, t('runs.runDetails.controlFailed')));
                    if (isExecutionRunNotRunningMutationError(result)) await load();
                    return;
                }
                if (kind === 'cancel_turn') {
                    const cancelled = ExecutionRunCancelTurnResponseSchema.safeParse(result.result).data;
                    keepWaitingMessages(cancelled?.ok ? cancelled.queuedPersonMessageCount : undefined);
                }
                await load();
            } catch (error) {
                if (actionScopeIsCurrent()) setInteractionError(resolveActionExecutionErrorMessage(error, t('runs.runDetails.controlFailed')));
            } finally {
                setPendingInteraction(null);
            }
        })(), { tag: `SessionExecutionRunDetailsView.${kind}` });
    }, [actionScopeIsCurrent, cancellableInputTurn, executeAction, runOperation, load, loadedIntent, pendingInteraction,
        props.runId, props.sessionId, resumeNeedsInput, runAddressKey]);
    const busyRun = targetRunTurnInFlight === true;
    const requestedRunAction = executionRunRecipientState.executionRunRequestedAction.kind;
    const recoveringAttachedBoundedRun = props.sessionId !== null && composingResumeInput
        && state.status === 'loaded' && state.run.runClass === 'bounded';
    const sendWithResume = promotedSideQuestion || composingResumeInput;
    const submitDirectlyToRun = props.sessionId === null || (sendWithResume && !recoveringAttachedBoundedRun);
    const submitRunConversationMessage = React.useCallback(async (submission: ParticipantComposerPreparedSubmission) => {
        if (!submitDirectlyToRun || (props.sessionId === null && !props.workspace)) throw new Error(t('common.unavailable'));
        if ((props.sessionId === null || !composingResumeInput) && hasRawSessionAttachmentSelectionV1(submission.metaOverrides)) {
            throw new Error(EXECUTION_RUN_RECOVERY_ATTACHMENT_REFUSAL_V1.error);
        }
        const structuredInput = readHappierStructuredInputV1FromMeta(submission.metaOverrides);
        const requested = submission.requestedAction?.kind ?? requestedRunAction;
        const delivery = !busyRun || requested === 'enqueue'
            ? 'prompt'
            : requested === 'send_now' ? 'interrupt'
                : requested === 'steer_now' ? 'steer' : 'steer_if_supported';
        const result = await executeAction('execution.run.send', { sessionId: props.sessionId, runId: props.runId,
            message: submission.text,
            ...(busyRun ? {} : { localInputId: submission.localId }),
            ...(structuredInput ? { structuredInput } : {}),
            delivery,
            ...(sendWithResume ? { resume: true } : {}) }, runOperation);
        if (!actionScopeIsCurrent() || (props.sessionId === null && loadedRunAddressRef.current !== runAddressKey)) {
            throw new Error(t('common.unavailable'));
        }
        if (!result.ok) {
            if (props.sessionId === null) void load();
            throw new Error(isActionOutcomeUnknownErrorCodeV1(result.errorCode)
                ? t('session.pendingMessages.deliveryBlockedReasons.deliveryOutcomeUncertain')
                : resolveActionExecutionErrorMessage(result, t('errors.failedToSendMessage')));
        }
        submission.onOutboundHandoff();
        // The accepted message starts a turn: read the Run again, so its state is never the one from before the Send.
        void load();
    }, [actionScopeIsCurrent, composingResumeInput, executeAction, runOperation, load, sendWithResume, props.runId, props.sessionId, props.workspace, runAddressKey, busyRun, requestedRunAction, submitDirectlyToRun]);
    const submitScmConversationMessage = React.useCallback(async (submission: ParticipantComposerPreparedSubmission) => {
        if (state.status !== 'loaded' || state.run.intent !== 'scm_diff_summary' || !pendingOutboxScope) throw new Error(t('common.unavailable'));
        const output = ScmDiffSummaryGenerateOutputSchema.safeParse(structuredMeta?.payload ?? state.latestToolResult);
        if (!output.success || !output.data.resultId || !output.data.comparison) throw new Error(t('common.unavailable'));
        if (submission.draft.attachments.length > 0 || submission.draft.mentions.length > 0
            || hasBrowserContextComposerAttachments(browserContextRuntime?.composerContext.state)) {
            throw new Error(t('session.participants.unsupportedAttachmentsOrReviewComments'));
        }
        const operations = createScmDiffSummaryResultOperations({
            ...(props.sessionId !== null ? { sessionId: props.sessionId } : { machineId: props.workspace!.machineId }),
            serverId: pendingOutboxScope.serverId, accountId: pendingOutboxScope.accountId,
            shouldContinue: actionScopeIsCurrent, actionExecutor: createFrontDoorActionExecute({ execute: executeAction }),
        });
        const address = { cwd: output.data.comparison.repository.rootPath, resultId: output.data.resultId };
        // The transcript receipt may predate manual edits. Read the saved owner at send time;
        // its revision check still refuses any later edit that races this admission.
        const current = await operations.read(address);
        if (!current.success) throw new Error(current.error);
        if (current.result.output.runId !== props.runId) throw new Error(t('common.unavailable'));
        const admitted = await operations.discuss({ ...address, expectedRevision: current.result.revision,
            message: submission.displayText ?? submission.text });
        if (!admitted.success) throw new Error(admitted.error);
        if (!actionScopeIsCurrent()) throw new Error(t('common.unavailable'));
        submission.onOutboundHandoff();
        void load();
    }, [actionScopeIsCurrent, browserContextRuntime?.composerContext.state, executeAction, load, pendingOutboxScope, props.runId, props.sessionId, props.workspace?.machineId, state, structuredMeta]);
    const submitRunMessage = state.status === 'loaded' && state.run.intent === 'scm_diff_summary'
        ? submitScmConversationMessage : submitDirectlyToRun ? submitRunConversationMessage : undefined;
    const expressionAttachmentDelivery = submitRunMessage ? 'unavailable' as const : undefined;
    const lastIdleTurn = state.status === 'loaded' ? readExecutionRunIdleInputTurn(state.run) : undefined;
    const failedTurn = lastIdleTurn?.state === 'failed' ? lastIdleTurn : null;
    const stoppedDetachedTurn = props.sessionId === null && lastIdleTurn?.state === 'cancelled';
    const lastTurnId = state.status === 'loaded' ? state.run.inputTurns?.last?.turnId : undefined;
    const waitingMessagesGoOn = goingOnAfterStop?.address === runAddressKey && state.status === 'loaded' && state.run.status === 'running'
        && (lastTurnId === undefined || lastTurnId === goingOnAfterStop.turnId) ? goingOnAfterStop.count : 0;
    const runFailed = state.status === 'loaded' && state.run.status === 'failed';
    const markerFailure = transcriptMessage?.kind === 'tool-call'
        ? readExecutionRunResultFailure(transcriptMessage.tool.result) : null;
    const failedBeforeReply = runFailed && unfinishedAnswer === null && !structuredCard
        && runTranscriptMessages.every(message => message.kind === 'user-text');
    const renderMarker = transcriptMessage?.kind === 'tool-call' && !failedBeforeReply;
    const completionNotice = presentExecutionRunCompletionNotice(
        state.status === 'loaded' ? readExecutionRunCompletionError(state.run, lastIdleTurn) : undefined,
    );
    const runError = failedTurn?.error
        ?? (runFailed ? state.run.error ?? markerFailure?.error ?? { code: 'execution_run_failed' } : undefined);
    const turnIssue = runError?.runtimeIssueV1;
    // With agent messages, the marker's transcript can present its own result.
    const transcriptStatesFailure = failedTurn === null && renderMarker && markerFailure !== null;
    const ownPoolName = useExecutionRunEmptyPoolName(state.status === 'loaded' ? state.run : undefined, pendingScopeServerId, true);
    const turnFailure = presentExecutionRunFailure(runError, state.status === 'loaded'
        ? resolveExecutionRunBackendLabel(state.run.backendTarget, acpCatalogSnapshot) : null, ownPoolName);
    const usageLimitRecovery = state.status === 'loaded' ? state.run.usageLimitRecovery : undefined;
    // The failure text a Run also returned as its latest result is that failure, already said above.
    const latestResultIsFailure = unfinishedAnswer === null && state.status === 'loaded' && (
        runError?.code === 'execution_run_host_lost' && state.run.status === 'failed' && state.run.error?.code === runError.code
        || (turnIssue !== undefined || runError?.refusedTool !== undefined) && typeof state.latestToolResult === 'string'
            && (state.latestToolResult === turnIssue?.sanitizedPreview || state.latestToolResult === state.run.error?.message)
    );
    const showsConversation = props.sessionId === null ? hasDetachedTranscript
        : Boolean(session) && transcriptToolId !== null && !structuredCard
            && !renderMarker && (!failedBeforeReply || launchTaskMessage !== null || runTranscriptMessages.length > 0 || isRunSidechainHydrating);
    const showsMarkerConversation = props.sessionId !== null && Boolean(session) && !structuredCard && renderMarker;
    const refusedService = turnIssue?.usageLimit?.limitCategory === 'auth_invalid' ? turnIssue.usageLimit.connectedService : null;
    const directServiceKey = refusedService?.groupId === null ? resolveQualifiedConnectedAccountServiceKey(refusedService.serviceId) : null;
    const directService = directServiceKey ? parseQualifiedPluginContributionKey(directServiceKey) : null;
    const directAccount = directService && refusedService?.profileId
        ? { service: directService, accountId: refusedService.profileId } : null;
    const { binding: credentialBinding, resolution: credentialScope } = useServerCredentialAccountScopeBinding(directAccount ? runActivityServerId : null);
    const starterBinding = credentialBinding && state.status === 'loaded' && credentialBinding.accountId === state.run.startedByAccountId
        ? credentialBinding : null;
    const { source: accountProfile } = useQualifiedConnectedAccountProfileSource(starterBinding, Boolean(starterBinding), true);
    const refusedKey = directAccount
        ? accountProfile?.connectedAccountsV4?.find(account => sameQualifiedConnectedAccountRef(account.ref, directAccount))
        : undefined;
    const replaceDirectKey = resolveConnectedAccountAccessMode(refusedKey)?.kind === 'apiKey';
    const canSwitchAccount = !directAccount || starterBinding !== null || credentialScope.kind === 'resolving'
        || (state.status === 'loaded' && !state.run.startedByAccountId);
    const accountRecovery = turnFailure?.recovery && canSwitchAccount ? <RoundButton
        testID="session-run-details-turn-failure-action" size="small" display="default" title={turnFailure.recovery}
        style={{ alignSelf: 'flex-start' }}
        onPress={() => {
            props.onRequestClose?.();
            router.push('/(app)/settings/connected-services');
        }}
    /> : null;
    const ownerCanRecoverKey = props.sessionId === null ? actionScopeIsCurrent()
        : session !== null && isSessionAccessOwner(session.access, session.accessLevel);
    const runModel = modelRun?.resolvedSelection?.modelSelection;
    const runConnectionId = runModel ? readSessionModelRefProviderConnectionId(runModel) : null;
    const refusedTarget = turnFailure?.providerKeyError?.connectedAccountTarget;
    const refusedAccount = refusedTarget?.kind === 'account' ? refusedTarget.account : null;
    const connectedService = refusedAccount
        ? { serviceId: buildQualifiedPluginContributionKey(refusedAccount.service), profileId: refusedAccount.accountId, groupId: null }
        : undefined;
    const recoverProviderKey = turnFailure?.providerKeyError && ownerCanRecoverKey
        && (!directAccount || starterBinding) && (connectedService || runConnectionId);
    const keyRecovery = replaceDirectKey || recoverProviderKey ? <ProviderKeyRecovery
        error={turnFailure?.providerKeyError} connectionId={runConnectionId}
        connectedService={replaceDirectKey && directAccount && directServiceKey
            ? { serviceId: directServiceKey, profileId: directAccount.accountId, groupId: null } : connectedService}
        serverId={runActivityServerId ?? null}
        machine={providerConnectionRouteTargetForAddress({
            serverId: runActivityServerId ?? null, machineId: runActivityMachineId ?? session?.metadata?.machineId ?? null,
        }).machine}
        navigate={href => {
            if (directAccount && !starterBinding?.isCurrent()) return;
            props.onRequestClose?.();
            router.push(href as never);
        }}
    /> : null;
    const visibleStartFailure = React.useContext(VisibleSessionStartFailureContext);
    const recoveryMessages = showsMarkerConversation && transcriptMessage?.kind === 'tool-call' ? transcriptMessage.children
        : showsConversation ? runTranscriptMessages : [];
    // The marker and sidechain branches project the same agent rows. Match the Run's current issue
    // to its committed notice; an older notice with the same error code is still history.
    const recoveryMessage = keyRecovery && turnIssue
        && !(visibleStartFailure?.code === turnIssue.code && visibleStartFailure.occurredAt === turnIssue.occurredAt)
        ? findLast(recoveryMessages, message => {
            if (message.kind !== 'agent-text' || message.isThinking) return false;
            const issue = readRuntimeIssueMessageMeta(message.meta);
            return issue?.code === turnIssue.code && issue.occurredAt === turnIssue.occurredAt;
        })
        : undefined;
    const inlineKeyRecovery = recoveryMessage ? { messageId: recoveryMessage.id, action: keyRecovery } : null;
    const headerKeyRecovery = inlineKeyRecovery ? null : keyRecovery;
    const sessionRecovery = showInTranscript ? {
        title: t('runPage.menu.showInTranscript'), onPress: showInTranscript,
    } : props.presentation === 'screen' && leadSessionId !== null ? {
        title: t('runs.openSession'),
        onPress: () => router.replace(buildScopedSessionRouteHref({ sessionId: leadSessionId, serverId: leadServerId })),
    } : null;
    // An answer the conversation below already shows is said there, and an empty one (a stopped turn) says nothing.
    const latestResult = latestToolResultProjection?.result;
    const latestResultText = typeof latestResult === 'string' ? latestResult.trim() : null;
    const latestResultSaysNothingNew = latestResult === null || latestResultText === ''
        || state.status === 'loaded' && isExecutionRunStopReceipt(latestResult, state.run)
        || latestResultText !== null && showsConversation && findLast(runTranscriptMessages, message => message.kind === 'agent-text'
            && message.isThinking !== true && resolveTranscriptMessageDisplayText(message, { ownerAccountId: undefined }).text?.trim() === latestResultText) !== undefined;

    const startContentNotice = modelRun?.startContentOmissions ? (
        <SurfaceStateCard testID="session-run-start-content-warning" size="line" kind="warning"
            title={describeRunStartContentOmissions(modelRun.startContentOmissions)} />
    ) : null;
    const followSource: RunWorkNotificationSource | null = props.sessionId !== null
        ? { kind: 'execution_run', runId: props.runId, sessionId: props.sessionId }
        : props.workspace ? { kind: 'execution_run', runId: props.runId, machineId: props.workspace.machineId } : null;
    // A walkthrough or commit-proposal Run offers its own notification beside the output it writes.
    const notifyChoice = followSource && hasLiveRunRpc && state.status === 'loaded' && state.run.status === 'running'
        && structuredMeta?.kind !== EXECUTION_RUN_KIND_BY_INTENT.scm_diff_summary
        ? <RunWorkNotifications source={followSource} serverId={explicitServerId} sheet /> : null;
    // On a phone the conversation gets the room: with the keyboard up, a choice standing above it left no line to read.
    const notifyScrolls = deviceType === 'phone' && (showsConversation || showsMarkerConversation);
    const conversationFoot = state.status !== 'loaded' ? null : (
        <View style={{ paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12, gap: theme.space.s10 }}>
            {exchangeCheckInRoot && pendingScopeServerId && session && hasSessionAgentInputAccess(session) ? (
                <ComposerColumn>
                    <SessionExchangeCheckInBanner serverId={pendingScopeServerId} root={exchangeCheckInRoot} />
                </ComposerColumn>
            ) : null}
            {composerShown ? (
                <SessionParticipantComposer
                    key={JSON.stringify([
                        props.serverId ?? session?.serverId ?? '',
                        pendingOutboxScope?.accountId,
                        props.sessionId,
                        executionRunRecipient.runId,
                        props.retryInputLocalId ?? '',
                    ])}
                    sessionId={props.sessionId}
                    workspace={props.workspace}
                    serverId={props.serverId ?? session?.serverId}
                    canSendMessages={canSendRunMessages}
                    isSendDisabled={composerSendDisabled}
                    onComposerRefAvailable={onRunComposerRefAvailable}
                    submitAccessibilityLabel={props.sessionId === null
                        ? busyRun ? resolveExecutionRunRequestedActionLabel(requestedRunAction) : t('common.send')
                        : undefined}
                    recipient={props.sessionId === null ? null : executionRunRecipientState.recipient}
                    requestsOfRunId={props.sessionId === null ? props.runId : undefined}
                    runPrompts={runPrompts}
                    submitPreparedMessage={props.sessionId === null || runRecipientSelected ? submitRunMessage : undefined}
                    expressionAttachmentDelivery={expressionAttachmentDelivery}
                    initialText={props.initialText}
                    executionRunRequestedAction={recoveringAttachedBoundedRun
                        ? { v: 2, kind: 'recover_execution_run' }
                        : executionRunRecipientState.executionRunRequestedAction}
                    onExecutionRunRequestedActionSent={executionRunRecipientState.clearSentExecutionRunRequestedAction}
                    onExecutionRunRequestedActionRestored={executionRunRecipientState.restoreSentExecutionRunRequestedAction}
                    onDraftRetentionChange={props.sessionId === null ? onDetachedDraftRetentionChange : undefined}
                    extraActionChips={executionRunRoutingControls.extraActionChips}
                    initialLocalId={props.retryInputLocalId}
                    initialSendFailure={props.inputFailure}
                    browserContextState={browserContextRuntime?.composerContext.state ?? null}
                    {...(replyPlaceholder ? { placeholder: replyPlaceholder } : {})}
                    fixedEngine={walkthroughEngine}
                />
            ) : null}
            {showMachineNotShared ? (
                <Text testID="session-run-details-machine-not-shared" style={{ color: theme.colors.text.secondary, fontSize: 12 }}>
                    {t('runPage.machineNotShared')}
                </Text>
            ) : canShowSendComposer && keptDraftRunFinished ? (
                <Text style={{ color: theme.colors.text.secondary, fontSize: 12 }}>
                    {t('sessionWork.notify.runFinished')}
                </Text>
            ) : null}
            {canShowSendComposer && !keptDraftClosed && !structuredCard && !renderMarker && leadTitle ? (
                <Text testID="session-run-details-replies-foot" numberOfLines={2} style={{ color: theme.colors.text.secondary, fontSize: 12 }}>
                    {t('agentStart.pane.repliesGoTo', { session: leadTitle })}
                </Text>
            ) : null}
            {props.sessionId === null ? (
                <DetachedRunPendingPrompts key={runAddressKey} machineAway={detachedMachineOffline} serverId={pendingOutboxScope?.serverId}
                    executionRun={detachedPromptTarget} attention={state.run.attention}
                    permissionOffers={state.permissionOffers} questionOffers={state.questionOffers} />
            ) : null}
            {promptCardsShown && props.sessionId !== null && pendingScopeServerId && session && runPrompts ? (
                <SessionPendingPromptCards testID="session-run-details-prompts" chrome="card" sessionId={props.sessionId}
                    serverId={pendingScopeServerId} session={session} permissions={runPrompts.permissions} userActions={runPrompts.userActions} />
            ) : null}
        </View>
    );
    const launchTaskRow = launchTaskMessage && props.sessionId !== null ? (
        <MessageView
            message={launchTaskMessage}
            metadata={session?.metadata ?? null}
            sessionId={props.sessionId}
            serverId={pendingScopeServerId}
            interaction={launchTaskInteraction}
        />
    ) : null;
    const chainHeader = notifyScrolls && notifyChoice ? <View style={{ paddingBottom: theme.space.s12 }}>{notifyChoice}</View> : null;
    const chainTranscript = showsConversation ? (
        <ChainTranscriptList
            key={props.sessionId === null ? runAddressKey : runTranscriptDatasetKey}
            sessionId={props.sessionId ?? props.runId}
            serverId={pendingScopeServerId ?? null}
            datasetKey={props.sessionId === null ? runAddressKey : runTranscriptDatasetKey}
            messages={presentedTranscriptMessages}
            metadata={session?.metadata ?? null}
            interaction={deriveReadOnlyTranscriptInteraction(interaction, state.status === 'error')}
            isInitialLoadInFlight={isRunSidechainHydrating}
            loadOlder={props.sessionId === null ? readOlderDetachedRun : loadOlderRunSidechain}
            header={launchTaskRow ? <>{chainHeader}{launchTaskRow}</> : chainHeader}
            pendingMessages={state.status === 'loaded' ? targetPending.messages : undefined}
            discardedMessages={state.status === 'loaded' ? targetPending.discarded : undefined}
            pendingRecipient={executionRunRecipient}
            pendingRunTurnInFlight={targetRunTurnInFlight}
            activity="run"
            messageWrapperTestIdPrefix="session-run-details-transcript-message"
        />
    ) : null;
    const hasLoadedRun = state.status === 'loaded' && loadedRunAddressRef.current === runAddressKey;
    const loadErrorCard = state.status === 'error' ? (
        <SurfaceStateCard
            testID="session-run-details-load-error"
            kind="error"
            title={t('runs.runDetails.failedToLoad')}
            reason={state.reason}
            diagnosticCode={state.error === t('runs.runDetails.failedToLoad') ? null : state.error}
            action={{ label: t('surfaceState.tryAgain'), onPress: () => load() }}
        />
    ) : null;
    const content = detachedMachineOffline && !hasLoadedRun && state.status !== 'gone' ? (
        <SurfaceStateCard
            testID="session-run-details-offline"
            kind="unavailable"
            iconName="desktop"
            title={t('session.machineOfflineNoticeTitle')}
            reason={machine.name}
        />
    ) : state.status === 'loading' || state.status === 'loaded' && !hasLoadedRun ? (
        // A named wait (agents lab ST "opening"): what is opening and where it is read from. The
        // sized loading card narrates "Still waiting · N s" by itself once the wait runs long.
        <SurfaceStateCard
            testID="session-run-details-loading"
            kind="loading"
            title={t('surfaceState.opening', { name: props.openingTitle?.trim() || t('runPage.untitledRun') })}
            reason={t('runPage.opening.reading', { machine: machine.name })}
        />
    ) : state.status === 'gone' ? (
        <SurfaceStateCard
            testID="session-run-details-gone"
            kind="unavailable"
            iconName="robot"
            title={props.sessionRemoved ? t('runPage.gone.sessionRemoved.title') : t('runPage.gone.title', { machine: machine.name })}
            reason={props.sessionRemoved ? t('runPage.gone.sessionRemoved.reason', { machine: machine.name }) : t('runPage.gone.reason')}
            action={props.onRequestClose
                ? { label: props.presentation === 'panel' ? t('common.close') : t('runPage.gone.closeTab'), onPress: props.onRequestClose }
                : { label: t('surfaceState.checkAgain'), onPress: () => load() }}
            // A removed Session took the details with it for good: nothing to check again.
            secondaryAction={props.onRequestClose && !props.sessionRemoved ? { label: t('surfaceState.checkAgain'), onPress: () => load() } : undefined}
            diagnosticCode="execution_run_not_found"
        />
    ) : state.status === 'error' ? (
        // The mobile route carries a header Refresh over this same view's `reload`
        // handle; the desktop workspace and the subagent panel have no header, so
        // the card's Try again is the in-place recovery. It calls the one existing
        // loader, which re-enters the loading state above — no reconnect
        // subscription, retry timer or second load owner. The failure text may be
        // transport vocabulary, so it is the diagnostic behind Details.
        chainTranscript ? (
            <ConversationDetailsFrame>
                {/* The conversation is here; only the computer is missing. A line, not a failure over it. */}
                {retainedTranscript ? (
                    <SurfaceStateCard
                        testID={retainedTranscript.hostAbsent ? 'session-run-details-offline' : 'session-run-details-gone'}
                        kind="unavailable"
                        size="line"
                        iconName="desktop"
                        title={retainedTranscript.hostAbsent ? t('session.machineOfflineNoticeTitle') : t('runPage.gone.title', { machine: machine.name })}
                        reason={retainedTranscript.hostAbsent ? `${machine.name} · ${t('runPage.savedConversation')}` : t('runPage.savedConversation')}
                        action={{ label: t('surfaceState.tryAgain'), onPress: () => load() }}
                    />
                ) : loadErrorCard}
                <View style={{ flex: 1, minHeight: 0 }}>{chainTranscript}</View>
            </ConversationDetailsFrame>
        ) : loadErrorCard
    ) : (
        <ConversationDetailsFrame composer={conversationFoot}>
                {props.showInfoCard === false ? null : (
                    <SessionExecutionRunInfoCard
                        run={state.run}
                        serverId={explicitServerId}
                        acpCatalogSnapshot={acpCatalogSnapshot}
                        nativeModelCatalog={nativeModelCatalog}
                        sessionModels={sessionModels}
                        hostSessionId={props.sessionId}
                        daemonProcessLine={state.source === 'daemon_fallback' ? daemonProcessLine : null}
                        readProcessLine={state.source === 'session_rpc' && props.sessionId !== null ? readProcessLine : undefined}
                        originTitle={discussionOriginTitle}
                        machineName={machine.name}
                        machineReachable={machineReachable}
                        folder={runFolder}
                        attention={attention}
                        setupWait={setupWait}
                        stopAction={canMutateRunViaSessionRpc && state.run.status === 'running'
                            ? { stopping: isStopping, onStop: stopRun }
                            : null}
                        deleteAction={canMutateRunViaSessionRpc && props.sessionId === null && props.workspace && !isExecutionRunActive(state.run)
                            ? { pending: isDeleting, onDelete: deleteRun }
                            : null}
                        cancelResponseAction={canMutateRunViaSessionRpc && interactionAffordances.canCancelTurn && cancellableInputTurn
                            ? { pending: pendingInteraction !== null, onCancel: () => invokeInteraction('cancel_turn') }
                            : null}
                        copyResultText={copyResultText}
                        onShowInTranscript={showInTranscript}
                        sendToSession={sendToSession}
                    />
                )}
            <View style={{ flex: 1, minHeight: 0, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12, gap: theme.space.s12 }}>
            <View style={{ gap: theme.space.s8 }}>
                {startContentNotice}
                {notifyScrolls ? null : notifyChoice}
                {presented && pendingOutboxScope && state.source === 'session_rpc' ? <VoiceRunWatchControl
                    key={runAddressKey}
                    run={{ scope: pendingOutboxScope, sessionId: props.sessionId, workspace: props.workspace,
                        runId: props.runId, title: resolveExecutionRunTitle(state.run) }}
                    running={state.run.status === 'running'}
                /> : null}
                {discussionOrigin ? (
                    <ExecutionRunContextChip
                        testID="session-run-details-context"
                        title={discussionOriginTitle}
                        messageCount={discussionOrigin.messageCount}
                    />
                ) : null}
                {fallbackReason ? (
                    <>
                        <Text testID="session-run-details-read-only-reason" style={{ color: theme.colors.text.secondary }}>
                            {fallbackReason}
                        </Text>
                        {state.source === 'transcript_fallback' && props.sessionId !== null && !props.sessionRemoved && session?.active !== false ? (
                            <RoundButton
                                testID="session-run-details-history-retry"
                                size="small"
                                display="secondary"
                                style={{ alignSelf: 'flex-start' }}
                                title={t('surfaceState.checkAgain')}
                                onPress={() => load()}
                            />
                        ) : null}
                    </>
                ) : null}
                {usageLimitRecovery ? (
                    <SessionUsageLimitRecoveryCard
                        testID="session-run-details-usage-limit-recovery"
                        serverId={runActivityServerId}
                        runRecoveryTarget={state.status === 'loaded' ? state.usageLimitRecoveryTarget : undefined}
                        title={readExecutionRunRecoveryWaitTitle(usageLimitRecovery)}
                        body={t('session.usageLimitRecovery.banner.waitingBody')}
                        quotaRetryAtMs={usageLimitRecovery.nextCheckAtMs}
                        resetAtMs={usageLimitRecovery.reason === 'usage_limit' ? usageLimitRecovery.resetAtMs : undefined}
                        waiting
                    />
                ) : null}
                {stoppedDetachedTurn ? <Text testID="session-run-details-turn-stopped" style={{ color: theme.colors.text.secondary }}>
                    {t('status.canceled')}
                </Text> : null}
                {waitingMessagesGoOn > 0 ? <Text testID="session-run-details-queued-go-on" accessibilityLiveRegion="polite" style={{ color: theme.colors.text.secondary }}>
                    {t('stepIn.queuedGoOn', { count: waitingMessagesGoOn })}
                </Text> : null}
                {failedBeforeReply && turnFailure ? (
                    <View testID="session-run-details-turn-failure">
                        <TranscriptFailureNotice
                            text={[turnFailure.message, turnFailure.reset].filter(Boolean).join(' · ')}
                            issue={turnIssue ?? null}
                            recovery={headerKeyRecovery ?? accountRecovery ?? (sessionRecovery ? <RoundButton
                                testID="session-run-details-turn-failure-action" size="small" display="secondary"
                                style={{ alignSelf: 'flex-start' }} title={sessionRecovery.title} onPress={sessionRecovery.onPress}
                            /> : null)}
                        />
                    </View>
                ) : turnFailure && (ownPoolName || !transcriptStatesFailure) && !conversationStatesFailure(runTranscriptMessages, turnFailure.providerKeyError
                    ? formatSessionFailureLine([turnFailure.message]) : turnFailure.message) ? <>
                    <Text testID="session-run-details-turn-failure" accessibilityRole="alert" style={{ color: theme.colors.text.secondary }}>
                        {[turnFailure.message, turnFailure.reset].filter(Boolean).join(' · ')}
                    </Text>
                    {turnFailure.modelDetails?.length ? <TechnicalDetailsDisclosure
                        testID="session-run-details-model-failure-details"
                        title={t('approvals.technicalDetails')}
                        lines={turnFailure.modelDetails}
                    /> : null}
                </> : null}
                {completionNotice && !conversationStatesFailure(runTranscriptMessages, completionNotice) ? (
                    <Text testID="session-run-details-completion-notice" accessibilityRole="alert" style={{ color: theme.colors.text.secondary }}>
                        {completionNotice}
                    </Text>
                ) : null}
                {failedBeforeReply ? null : headerKeyRecovery ?? accountRecovery}
                {showPreMarkerState ? (
                    <View
                        testID="session-run-details-pre-marker-state"
                        accessibilityRole="text"
                        style={{ paddingVertical: theme.space.s4 }}
                    >
                        <Text style={{ color: theme.colors.text.secondary }}>
                            {t('status.awaitingUpdates')}
                        </Text>
                    </View>
                ) : null}
                {openRunHref ? (
                    <HappierPressable
                        accessibilityRole="button"
                        accessibilityLabel={t('toolView.open')}
                        testID="session-run-details-open-run"
                        onPress={() => navigateWithBlurOnWeb(() => router.push(openRunHref as Href))}
                        style={{
                            alignSelf: 'flex-start',
                            paddingVertical: theme.space.s8,
                            paddingHorizontal: theme.space.s10,
                            borderRadius: 10,
                            backgroundColor: theme.colors.surface.inset,
                            borderWidth: 1,
                            borderColor: theme.colors.border.default,
                        }}
                    >
                        <Text style={{ color: theme.colors.text.primary, fontWeight: '600' }}>{t('toolView.open')}</Text>
                    </HappierPressable>
                ) : null}
            </View>

            <ExecutionRunSetupAnswerNotice runId={props.runId} serverId={setupServerId} />
            {approval.approvalPending && approval.approvalId && pendingOutboxScope ? (
                <ActionApprovalPendingNotice
                    message={t('approvals.title')}
                    onOpenApproval={() => {
                        props.onRequestClose?.();
                        router.push(`/inbox/approvals/${encodeURIComponent(approval.approvalId!)}?serverId=${encodeURIComponent(pendingOutboxScope.serverId)}`);
                    }}
                />
            ) : null}
            {props.sessionId !== null && showStopFallback ? (
                <ExecutionRunStopFailedState
                    sessionId={props.sessionId}
                    serverId={explicitServerId ?? session?.serverId ?? null}
                    intent={state.run.intent}
                    machineId={machine.machineId}
                    machineName={machine.name}
                    diagnostic={stopFailure?.diagnostic ?? null}
                    onRetry={stopRun}
                    onSessionStopped={onSessionStopped}
                />
            ) : null}

            {structuredCard ? (
                <View style={{ flex: 1, minHeight: 0 }}>
                    {structuredCard}
                </View>
            ) : hasStructuredResult ? stepsRow : null}

            {(stopFailure && !showStopFallback) || (canMutateRunViaSessionRpc && (state.run.status === 'running' || showResume)) ? (
                <View style={{ gap: theme.space.s8 }}>
                    {stopFailure && !showStopFallback ? <Text style={{ color: theme.colors.text.secondary }}>{stopFailure.message}</Text> : null}
                    {interactionError ? <Text style={{ color: theme.colors.text.secondary }}>{interactionError}</Text> : null}
                    {showResume ? (
                        <HappierPressable
                            accessibilityRole="button"
                            accessibilityLabel={t('runs.runDetails.resumeRun')}
                            busy={pendingInteraction === 'resume'}
                            testID="session-run-details-resume"
                            disabled={pendingInteraction !== null}
                            onPress={() => invokeInteraction('resume')}
                            style={{
                                paddingVertical: theme.space.s10,
                                paddingHorizontal: theme.space.s12,
                                borderRadius: 10,
                                backgroundColor: theme.colors.surface.inset,
                                borderWidth: 1,
                                borderColor: theme.colors.border.default,
                                opacity: pendingInteraction !== null ? 0.6 : 1,
                            }}
                        >
                            <Text style={{ color: theme.colors.text.primary, fontWeight: '600' }}>
                                {t('runs.runDetails.resumeRun')}
                            </Text>
                        </HappierPressable>
                    ) : null}
                </View>
            ) : null}

            <PoliteAccessibilityStatus
                statusTestID="session-run-details-accessibility-status"
                transitionKey={runAnnouncementKey}
                announcement={runAnnouncement}
            />

            {/* Not truthiness: a valid run result may be false or 0. Absent, empty,
                or already said in the conversation hides the card.
                The result is presented through the transcript's own structured
                projection; the exact payload a plugin returned stays reachable
                under its own disclosure rather than being the primary content. */}
            {latestToolResultProjection !== null && !hasStructuredResult && !renderMarker && !failedBeforeReply && !latestResultIsFailure && !latestResultSaysNothingNew ? answerFields !== null ? (
                <View testID="session-run-details-answer"><ListPresentationProvider value="page">
                    <ItemGroup title={t('workflows.input.result')}>
                        <WorkflowReviewValue value={answerFields} contract={undefined} testIDPrefix="session-run-details-answer" />
                    </ItemGroup>
                </ListPresentationProvider></View>
            ) : (
                <View
                    testID="session-run-details-latest-tool-result"
                    style={{
                        padding: theme.space.s12,
                        borderRadius: 12,
                        backgroundColor: theme.colors.surface.inset,
                        borderWidth: 1,
                        borderColor: theme.colors.border.default,
                        gap: theme.space.s6,
                    }}
                >
                    <Text style={{ color: theme.colors.text.primary, fontWeight: '600' }}>
                        {unfinishedAnswer === null ? t('runs.runDetails.latestToolResultTitle') : t('runs.runDetails.unfinishedAnswer')}
                    </Text>
                    {latestToolResultProjection ? (
                        <StructuredResultView
                            tool={latestToolResultProjection}
                            metadata={null}
                            messages={NO_TRANSCRIPT_MESSAGES}
                        />
                    ) : null}
                    <HappierPressable
                        accessibilityRole="button"
                        expanded={rawToolResultExpanded}
                        testID="session-run-details-latest-tool-result-raw-toggle"
                        onPress={() => setRawToolResultExpanded((current) => !current)}
                        style={{ alignSelf: 'flex-start', paddingVertical: theme.space.s4 }}
                    >
                        <Text style={{ color: theme.colors.text.secondary }}>{t('runs.runDetails.latestToolResultRaw')}</Text>
                    </HappierPressable>
                    {rawToolResultExpanded ? (
                        <Text
                            testID="session-run-details-latest-tool-result-raw"
                            style={{ color: theme.colors.text.secondary, fontFamily: 'Menlo' }}
                        >
                            {JSON.stringify(unfinishedAnswer ?? (state.latestToolResult !== undefined ? state.latestToolResult : state.run.error), null, 2)}
                        </Text>
                    ) : null}
                </View>
            ) : null}

            {/* Exactly one composer on this surface: the page's own, at its foot, before and after the
                Run's tool marker arrives. The message details host owns the Run's sidechain and its
                exact-target pending rows; this view decides only whether the Run's own interaction
                projection permits a composer. */}
            <SuggestedReplySubmitContext.Provider value={canSubmitSuggestedReply && pendingOutboxScope ? submitSuggestedReply : null}>
            <RunProviderKeyRecoveryContext.Provider value={inlineKeyRecovery}>
            {showsMarkerConversation && props.sessionId !== null && session && transcriptMessage ? (
                <SessionMessageDetailsView
                    sessionId={props.sessionId}
                    session={session}
                    message={transcriptMessage}
                    showComposer={composerShown && !keptDraftClosed ? 'host' : false}
                    presentedRunQuestionCallIds={presentedQuestionCallIds}
                    bottomCleared
                    header={notifyScrolls ? notifyChoice : null}
                    openingRow={launchTaskRow}
                    recipientOverride={executionRunParticipantTargets[0]!.recipient}
                    transcriptActivity="run"
                    pendingRunTurnInFlight={targetRunTurnInFlight}
                />
            ) : null}
            {chainTranscript ? (
                <View style={{ flex: 1, minHeight: 0 }}>
                    {props.sessionId === null ? (
                        <DetachedRunTranscriptSource key={runAddressKey} runId={props.runId}
                            questionOffers={state.status === 'loaded' ? state.questionOffers : undefined}
                            serverId={pendingScopeServerId ?? null} loadOlder={readOlderDetachedRun}>
                            {chainTranscript}
                        </DetachedRunTranscriptSource>
                    ) : chainTranscript}
                </View>
            ) : props.sessionId !== null && hasTargetPending && (structuredCard || !renderMarker) ? (
                // Before the Run resolves (no sidechain id yet), and beside a finished result: the
                // rows still belong on screen. The transcript owns them wherever one is shown.
                <PendingMessagesTranscriptBlock
                    sessionId={props.sessionId}
                    serverId={pendingScopeServerId ?? null}
                    recipient={executionRunRecipient}
                    pendingRunTurnInFlight={targetRunTurnInFlight}
                    pendingMessages={targetPending.messages}
                    discardedMessages={targetPending.discarded}
                    canOpenFiles={interaction.canOpenFiles === true}
                    canPreviewMedia={interaction.canPreviewMedia === true}
                />
            ) : null}
            </RunProviderKeyRecoveryContext.Provider>
            </SuggestedReplySubmitContext.Provider>
            </View>
        </ConversationDetailsFrame>
    );

    const catalogWarning = modelRun?.connectedServicesDefaultWarning;
    const connectedAccountsNotice = catalogWarning ? (
        <SurfaceStateCard testID="session-run-connected-accounts-warning" size="line" kind="warning"
            title={t('session.startFailure.defaultAccountsUnavailable')}
            reason={catalogWarning.catalogReason ?? catalogWarning.reason} />
    ) : null;
    const reviewNotice = props.reviewersNotStarted?.length || props.narrationError ? (
        // A reviewer that didn't start failed (rose, lab flRun `partial`); the started ones keep running below.
        <SurfaceStateCard testID="session-run-details-review-partial" size="line" kind="error"
            title={props.reviewersNotStarted?.length
                ? t('runPage.review.reviewersNotStarted', { count: props.reviewersNotStarted.length })
                : t('reviewWalkthrough.started.narrationFailed')}
            reason={[
                ...(props.reviewersNotStarted ?? []).map(reviewer => t('runPage.review.reviewerNotStarted', { reviewer })),
                ...(props.narrationError ? [t('reviewWalkthrough.started.narrationFailed')] : []),
            ].join('\n')} />
    ) : null;
    if (props.presentation === 'panel') {
        // A settled gone state is a short message: the panel (a dialog) takes its height, not the full card.
        return <View style={state.status === 'gone' ? undefined : { flex: 1 }}>{reviewNotice}{connectedAccountsNotice}{content}</View>;
    }

    return (
        <ConstrainedScreenContent style={{ flex: 1 }}>
            {reviewNotice}
            {connectedAccountsNotice}
            {content}
        </ConstrainedScreenContent>
    );
});
