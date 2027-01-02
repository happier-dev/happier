import { resolvePermissionPrivilegeOrdinal } from '@happier-dev/protocol/actions/permissionPrivilege';
import { randomUUID } from 'node:crypto';
import { readTurnSourceInput } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';
import { createHelperQuietDeadline, DEFAULT_TELL_LEAD_WHEN_QUIET_AFTER_MS, formatHelperQuietForLead, projectHelperQuietFacts } from '../activity/helperQuietDeadline';
import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { endSessionStartHomeWaits } from '@/api/client/silentHomeWait';
import { applyRunnerMcpSessionContext } from '@/mcp/runtime/applyRunnerMcpSessionContext';
import { isFromAnotherPersonV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { applySessionLifecycleExit, writeSessionOwnerRuntimeFacts, type PublishSessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import type { SessionBrokerApplicationFailureEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { isContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { attributeConnectedAccountSignInFailure, withConnectedAccountSignInFailure } from '@/daemon/connectedServices/runtimeAuth/attributeConnectedAccountSignInFailure';
import { ForegroundInputStop } from '@/agent/runtime/session/input/foregroundInputStop';
import { isSessionRuntimeIssueSignInFailure, readSessionRuntimeIssueNativeAuthAgentId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildRuntimeAuthRecoveryAttemptTransitionLocalId, buildTurnSignInReportId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { buildUndatedUsageLimitIssueFingerprint, buildUsageLimitIssueFingerprint, readSessionUsageLimitWaitFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { projectActionFailureCauseV1, readActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_TURN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isForegroundTurnRuntimeTranscriptEvent, isSessionScopedRuntimeTranscriptEvent } from '@happier-dev/agent-session-host/runtimeTranscriptScope';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { projectPersonExplicitStopAtMs, readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isRecord } from '@happier-dev/plugin-sdk';
import { SessionCompactRequestV1Schema } from '@happier-dev/protocol/sessions/control/index';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readRpcErrorCode, RpcError } from '@happier-dev/protocol/rpcErrors';
import type { ManualCompactionQueue } from '@/agent/runtime/queueSpecialCommands';
import type { AgentSessionRuntimeEvent, SessionTurnFactsV1, SessionRolePromptContextV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import type { render } from 'ink';
import type React from 'react';

import type { ApiClient } from '@/api/api';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { RuntimeSessionTurnMutationV1 } from '@/api/session/client/transport/mutations/createRuntimeSessionClientDurableMutationOutbox';
import { createRegisteredSessionStateFieldMutation } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import type { RegisterProviderAcceptedEffect } from '@happier-dev/agent-session-host/providerInputOutcome';
import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import { acceptHeldSessionTerminalTurn, consumeAdoptedSessionTurn, hasExitingHeldSessionTranscript } from '@/subprocess/supervision/sessionHolder';
import { HOLDER_REPLAY_METADATA_KEY, type CommittedHolderReplayRow } from '@/api/session/streamedTranscriptWriter/holderReplayCoverage';
import { isTerminalSessionTurnMutationAction } from '@/api/session/sessionTurnStatusSnapshot';
import type { Metadata, PermissionMode } from '@/api/types';
import { cleanupBackendRunResources, runCleanupSteps } from '@/agent/runtime/cleanupBackendRunResources';
import { getAgentTerminalSessionManager } from '@/terminal/pty/agentTerminals';
import type { SessionRunnerRestartAdmissionRead } from '@/daemon/plannedRunnerRestart/sessionRunnerRestartAdmission';
import {
  createRuntimeOverrideSynchronizers,
  createRuntimeOverrideTarget,
  type RuntimeOverrideSynchronizers,
  type RuntimeOverrideTarget,
} from '@/agent/runtime/createRuntimeOverrideSynchronizers';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { onHostedSessionHandover, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { CapabilitySelectionSynchronizerInput } from '@/agent/runtime/capabilitySelectionSynchronizer';
import { readDeclaredNativeRuntimeIssueOccurredAt } from '@happier-dev/agent-session-host/nativeRuntimeDiagnostic';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { surfacePrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/surfacePrimarySessionRuntimeIssue';
import {
  runPermissionModePromptLoop,
  projectSessionComposerAttachmentDispatchInput,
  type PromptLoopPermissionHandler,
  type PermissionModePromptLoopTurnOperations,
  type PromptLoopOverrideSynchronizer,
  type PromptLoopBoundaryReason,
  type PromptLoopResetReason,
} from '@/agent/runtime/runPermissionModePromptLoop';
import { createReadyNotificationDispatcher, type ReadyNotificationTurnContext } from '@/agent/runtime/notifications/createReadyNotificationDispatcher';
import { sendReadyWithPushNotification } from '@/agent/runtime/notifications/sendReadyWithPushNotification';
import { resetAssistantTextSnapshotTurnScope, type AssistantTextSnapshotTurnScope } from '@/agent/runtime/turns/assistantTextSnapshotTurnScope';
import {
  resolveAgentCompositionPromptText,
} from '@/agent/prompting/coding/resolveEffectiveCodingPrompt';
import { createSessionPromptPlanResolver, type SessionPromptPlanResolver } from '@/agent/prompting/coding/sessionPromptPlan';
import type { InFlightSteerController } from '@/agent/runtime/permissions/bindModeQueue';
import type { UnsettledReplaySeedRetirement } from '@/agent/runtime/replaySeed/unsettledReplaySeedRetirement';
import { nameTurnStoppedByPerson } from '@/agent/runtime/session/turn/nameTurnStoppedByPerson';
import type { TurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { registerKillSessionHandler } from '@/rpc/handlers/killSession';
import { cleanupStdinAfterInk } from '@/ui/ink/cleanupStdinAfterInk';
import type { MessageBuffer } from '@/ui/ink/messageBuffer';
import {
  resolveRemoteModeControlSurface,
  startRemoteModeStaticControl,
  type RemoteModeStaticControl,
} from '@/ui/remoteControl/remoteModeControl';
import { updateAgentStateBestEffort } from '@/api/session/sessionWritesBestEffort';
import { logger } from '@/ui/logger';
import type { StructuredInputCatalogReaders } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { findCatalogEntry, readDeclaredCatalogConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { NormalizedToolTurnChangeTracker } from '@/agent/tools/diff/normalizedToolTurnChangeTracker';
import { createRepositoryCheckpointPromptLifecycle } from '@/agent/runtime/checkpoints/repositoryCheckpointPromptLifecycle';
import { repositoryCheckpointPhaseUnavailable } from '@/scm/checkpoints/repositoryCheckpointPhase';
import { notifyDaemonConnectedServiceRuntimeAuthFailure, notifyDaemonConnectedServiceTurnLifecycle } from '@/daemon/controlClient';
import {
  classifySelectedConnectedServiceRuntimeFailure,
  readConnectedServiceRuntimeFailureFromDiagnostic,
  type ConnectedServiceFailureSelection,
} from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { reportConnectedServiceRuntimeAuthFailureToDaemon } from '@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { USER_CANCELLED_USAGE_LIMIT_WAIT } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readRuntimeAuthRecoveryDeferredRestartReason } from '@/daemon/connectedServices/runtimeAuth/resolveRuntimeAuthRecoveryResultDisposition';
import { projectConnectedServiceRuntimeAuthRecoveryReport } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoverySessionEvent';
import { readDirectTeamSignInResourceId } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY, HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, readConnectedServiceChildSelectionsFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createSessionProviderInputConsumer, holdProviderInputForRecovery, usageLimitRecoveryInputScope } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import type { SessionProviderInputConsumer } from '@/agent/runtime/session/input/_types';
import { createSessionProviderInputConsumerSessionAdapter } from '@/agent/runtime/waitForNextPermissionModeMessage';
import { isConnectedServiceAccountRecoveryApplicable } from '@/daemon/connectedServices/runtimeAuth/ConnectedServiceRecoveryPolicy';
import type {
  PermissionModeQueuedPrompt,
  PermissionModeQueuedPromptMode,
} from '@/agent/runtime/permissions/queuedPrompt';
import {
  resolveSessionPendingQueueDeliveryTiming,
} from '@/agent/runtime/session/input/pendingQueueDrainPolicy';
import { resolvePendingQueueHandoff } from '@/agent/runtime/mode/switching/pendingQueueHandoffOrchestrator';
import { createTerminalTurnStateMachine } from '@/agent/runtime/terminal/turnStateMachine';
import { mapRuntimeMessageToTerminalLifecycleObservation } from '@/agent/runtime/terminal/runtimeMessageObservationAdapter';
import {
  abortAndDisposeRunnerRuntime,
  requestExplicitRunnerStop,
  resolveRunnerRuntimeDisposalReason,
} from './runnerRuntimeDisposal';
import { formatCloudTurnDisconnectNotice } from '../errors/sessionRuntimeIssuePreview';
import {
  createSessionTurnLifecycle,
} from '@/agent/runtime/session/turn/lifecycle';
import {
  createRuntimeTranscriptProjector,
  RuntimeTranscriptRequiredAdmissionError,
  type RuntimeTranscriptProjectionResult,
} from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import {
  observeAgentStreamTokenThroughPluginHooks,
  resolveAgentCompositionThroughPluginHooks,
  transformAgentContextThroughPluginHooks,
  type AgentCompositionToolSelection,
} from '@/plugins/runtime/hooks/execution/dispatchAgentTurnHooks';
import type {
  DaemonAgentRuntimeTurnContributionsBridge,
} from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';
import type {
  HostSessionRuntimeConfig,
  HostSessionKeepAliveMode,
  HostSessionRuntimeHookRuntime,
  HostSessionRuntimeLoopApi,
  CanonicalHostSessionRuntimeRunOptions,
  HostSessionRuntimeSessionSwapStrategy,
} from '@/agent/runtime/session/loop/runHostSessionRuntime';
import {
  RuntimeInputRejectionError,
  type RuntimeTurnCancelReason,
  type RuntimeTurnDisposeReason,
  type RuntimeTurnOperations,
} from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type { RemoteOnlyTerminalDisplayProps } from './display/types';
import { resolveStartingMode } from './resolveStartingMode';
import { runTerminalRemoteSessionModeLoop, type TerminalRemoteSessionMode } from './runTerminalRemoteSessionModeLoop';
import type {
  HostSessionTerminalRemoteHandoffReason,
  HostSessionTerminalRemoteHandoffResult,
  HostSessionTerminalRemoteModeLoop,
} from './terminalRemoteModeRuntime';
import { createSessionReviewAnswerDescriber } from '@/agent/reviews/normalize/sessionReviewAnswer';
import { stampTurnFacts } from '@/agent/runtime/session/turn/stampTurnFacts';
import type { HostedSessionModelTransitionResult, RunPromptWithActiveModelSelection, SessionModelTransitionRestart } from '@/providers/sessions/sessionModelTransitionCoordinator';
import type { SessionRouteModelTransitionDividerV2 } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { createRuntimeFailureTranscriptProjector, readStopAndSendRefusal } from '@/agent/runtime/session/transcripts/runtimeFailureTranscript';

const KEEP_ALIVE_DUPLICATE_SUPPRESSION_MS = 100;

function normalizeAcpProvider(value: string | null | undefined, fallback: string): ACPProvider {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (normalized.length > 0) return normalized as ACPProvider;
  const fallbackNormalized = fallback.trim();
  return (fallbackNormalized.length > 0 ? fallbackNormalized : 'agent') as ACPProvider;
}

export type SessionLoopLifecycleDeps = Readonly<{
  daemonTurnContributionsBridge?: DaemonAgentRuntimeTurnContributionsBridge;
  readTeamCredentialFailureEvidence?: (turnId: string) => Promise<SessionBrokerApplicationFailureEvidence | null>;
  cleanupBackendRunResourcesFn?: typeof cleanupBackendRunResources;
  createRuntimeOverrideSynchronizersFn?: typeof createRuntimeOverrideSynchronizers;
  runPermissionModePromptLoopFn?: typeof runPermissionModePromptLoop;
  observeAgentStreamToken?: (payload: Record<string, unknown>) => void | Promise<void>;
  notifyDaemonConnectedServiceTurnLifecycleFn?: typeof notifyDaemonConnectedServiceTurnLifecycle;
  registerRunnerTerminationHandlersFn?: typeof registerRunnerTerminationHandlers;
  sendReadyWithPushNotificationFn?: typeof sendReadyWithPushNotification;
  registerKillSessionHandlerFn?: typeof registerKillSessionHandler;
  renderFn?: typeof render;
  startRemoteModeStaticControlFn?: typeof startRemoteModeStaticControl;
  runTerminalRemoteSessionModeLoopFn?: typeof runTerminalRemoteSessionModeLoop;
  onBeforeSessionClose?: (params: Readonly<{
    session: ApiSessionClient;
    runtime: HostSessionRuntimeHookRuntime;
  }>) => void | Promise<void>;
  remoteOnlyTerminalDisplayComponent?: React.ComponentType<RemoteOnlyTerminalDisplayProps>;
}>;

async function observeAgentStreamTokenEvent(params: Readonly<{
  event: AgentSessionRuntimeEvent;
  agentId: string;
  observeAgentStreamToken?: (payload: Record<string, unknown>) => void | Promise<void>;
  uiLogPrefix: string;
}>): Promise<void> {
  if (!params.observeAgentStreamToken || params.event.kind !== 'message-delta'
    || !isForegroundTurnRuntimeTranscriptEvent(params.event)) {
    return;
  }
  const tokenText = params.event.text;
  const payload = {
    sessionId: params.event.sessionId,
    agentId: params.agentId,
    runtimeFamily: 'hostSession',
    turnId: params.event.turnId,
    tokenText,
    streamKind: params.event.channel === 'reasoning' ? 'thinking' : 'assistant',
    timestampMs: params.event.emittedAtMs,
  };
  try {
    await params.observeAgentStreamToken(payload);
  } catch {
    logger.debug(`${params.uiLogPrefix} agent.stream.token observer failed (non-fatal)`);
  }
}

export type SessionLoopLifecycleParams = Readonly<{
  settleFollowAnswers?: (turnId: string, completed: boolean) => void;
  readReferenceAction?: StructuredInputCatalogReaders['readReferenceAction'];
  /** A protected runner's owner facts go to its daemon, which seals them with the person's key. */
  publishOwnerRuntimeFacts?: PublishSessionOwnerRuntimeFacts;
  readWidgetMentions?: StructuredInputCatalogReaders['readWidgetMentions'];
  opts: CanonicalHostSessionRuntimeRunOptions;
  config: HostSessionRuntimeConfig;
  api: HostSessionRuntimeLoopApi;
  session: ApiSessionClient;
  sessionIsNew?: boolean;
  scopedRequester?: boolean;
  runtime: RuntimeTurnOperations;
  hookRuntime: HostSessionRuntimeHookRuntime;
  capabilitySelection?: Pick<CapabilitySelectionSynchronizerInput, 'agent' | 'skillsRunner' | 'admittedSkillSelection' | 'readSkillRules' | 'recoverSkillRules' | 'initialSkillRules' | 'readMcpRules' | 'recoverMcpRules' | 'initialMcpRules' | 'subscribeAccountSettings' | 'ownerMetadata'>;
  registerProviderAcceptedEffect: RegisterProviderAcceptedEffect;
  readConnectedServiceReplacement?: (signal?: AbortSignal, reason?: SessionRunnerRestartAdmissionRead['reason']) => Promise<boolean>;
  prepareAcceptedTitleInput?: (input: PermissionModeQueuedPrompt) => (() => void) | undefined;
  terminalRemoteModeLoop?: HostSessionTerminalRemoteModeLoop | null;
  prepareStartupPresentation?: () => Promise<Readonly<{
    terminalRemoteModeLoop: HostSessionTerminalRemoteModeLoop | null;
    ownsCurrentTerminalDisplay: boolean;
  }>>;
  messageBuffer: MessageBuffer;
  permissionHandler: PromptLoopPermissionHandler;
  permissionModeState: Readonly<{
    rebindSession: (session: ApiSessionClient) => void;
    getCurrentPermissionMode: () => PermissionMode | undefined;
    getCurrentPermissionModeUpdatedAt: () => number;
    setCurrentPermissionMode: (mode: PermissionMode | undefined) => void;
    setCurrentPermissionModeUpdatedAt: (updatedAt: number) => void;
    readConfigurationMetadata?: (session: ApiSessionClient) => Metadata | null;
    messageQueue: MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
    manualCompaction: ManualCompactionQueue<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
    replaySeedRetirement: UnsettledReplaySeedRetirement;
    turnRequester?: Pick<TurnRequester, 'resolve'>;
  }>;
  sessionSwapStrategy: HostSessionRuntimeSessionSwapStrategy;
  runtimeDirectory: string;
  runtimeMetadata: Metadata;
  machineId: string;
  memoryRecallGuidanceEnabled: boolean;
  policyAgentId: string;
  agentCatalogEntry?: import('@/plugins/projection/registry/types').ResolvedCatalogEntry | null;
  /** The Session's own Agent facts (lease or exact admitted Agent); absent → current catalog. */
  sessionAgentCatalog?: Pick<ReturnType<typeof readAgentCatalogSnapshot>, 'agentDefinitionsById'>;
  setActiveAgentCompositionToolSelection: (
    selection: AgentCompositionToolSelection | null,
  ) => void;
  happyMcpServerStop: () => void | Promise<void>;
  reconnectionHandle: { cancel: () => void } | null;
  startupCoordinator: Readonly<{
    start?: (() => void | Promise<void>) | null;
    cancel?: (() => void) | null;
    cleanup?: (() => void | Promise<void>) | null;
  }> | null;
  runtimeState: {
    thinking: boolean;
  };
  onPersonStoppedTurn?: () => void;
  setAbortRequestedCallback: (callback: ((inputIds?: readonly string[], stoppedByPerson?: boolean) => void | Promise<void>) | null, readSignal?: () => AbortSignal) => void;
  transitionModelSelection: (
    selection: SessionModelRef,
    source: 'metadata' | 'prompt',
    runWithActiveSelection?: RunPromptWithActiveModelSelection,
    restartRuntime?: SessionModelTransitionRestart,
  ) => Promise<HostedSessionModelTransitionResult>;
  inputConsumer?: SessionProviderInputConsumer<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
  readActiveModelSelection?: () => SessionModelRef;
  readAppliedConnectedAccount?: () => ConnectedServiceFailureSelection | null;
  isActiveModelAccountPooled?: () => boolean;
  readArmedModelSelection?: () => SessionModelRef | null;
  isActivePromptModelSelection?: (selection: SessionModelRef) => boolean;
  commitRouteModelTransitionDivider?: (
    localId: string,
    change: Pick<SessionRouteModelTransitionDividerV2, 'from' | 'to'>,
    signal: AbortSignal,
  ) => Promise<void>;
  resolveSessionRolePromptContext?: (signal?: AbortSignal) => Promise<SessionRolePromptContextV1 | null>;
  resolveFreshSessionSystemPrompt?: SessionPromptPlanResolver;
  prepareSessionRolePromptPolicy?: () => Promise<void>;
  deps: SessionLoopLifecycleDeps;
  initialResumeId: string;
  onStrictInitialResumeFailure?: ((params: Readonly<{
    resumeId: string;
    error: unknown;
  }>) => void | Promise<void>) | null;
}>;

export type RuntimeEventSubscriptionRequiredFailureReason =
  | 'subscription_failed'
  | 'invalid_unsubscribe';

export class RuntimeEventSubscriptionRequiredError extends Error {
  readonly code = 'runtime_event_subscription_required' as const;

  constructor(readonly reason: RuntimeEventSubscriptionRequiredFailureReason) {
    super(`Required runtime event subscription failed: ${reason}`);
    this.name = 'RuntimeEventSubscriptionRequiredError';
  }
}

export async function runSessionLoopLifecycle(params: SessionLoopLifecycleParams): Promise<number | void> {
  const environment = sessionProcessEnvironment();
  const cleanupBackendRunResourcesFn = params.deps.cleanupBackendRunResourcesFn ?? cleanupBackendRunResources;
  const createRuntimeOverrideSynchronizersFn = params.deps.createRuntimeOverrideSynchronizersFn ?? createRuntimeOverrideSynchronizers;
  const runPermissionModePromptLoopFn = params.deps.runPermissionModePromptLoopFn ?? runPermissionModePromptLoop;
  const registerRunnerTerminationHandlersFn = params.deps.registerRunnerTerminationHandlersFn ?? registerRunnerTerminationHandlers;
  const sendReadyWithPushNotificationFn = params.deps.sendReadyWithPushNotificationFn;
  const registerKillSessionHandlerFn = params.deps.registerKillSessionHandlerFn ?? registerKillSessionHandler;
  const startRemoteModeStaticControlFn = params.deps.startRemoteModeStaticControlFn ?? startRemoteModeStaticControl;
  const runTerminalRemoteSessionModeLoopFn = params.deps.runTerminalRemoteSessionModeLoopFn ?? runTerminalRemoteSessionModeLoop;
  const onBeforeSessionClose = params.deps.onBeforeSessionClose;
  const notifyDaemonConnectedServiceTurnLifecycleFn =
    params.deps.notifyDaemonConnectedServiceTurnLifecycleFn ?? notifyDaemonConnectedServiceTurnLifecycle;
  const daemonTurnContributionsBridge =
    params.deps.daemonTurnContributionsBridge;
  const observeAgentStreamToken = params.deps.observeAgentStreamToken
    ?? (daemonTurnContributionsBridge
      ? undefined
      : observeAgentStreamTokenThroughPluginHooks);

  const hasTTY = process.stdout.isTTY && process.stdin.isTTY;
  let shouldRenderTerminalDisplay = params.config.shouldRenderTerminalDisplay?.({ opts: params.opts, session: params.session, metadata: params.runtimeMetadata }) ?? true;
  const remoteControlSurface = resolveRemoteModeControlSurface({
    stdoutIsTTY: process.stdout.isTTY,
    stdinIsTTY: process.stdin.isTTY,
    startedBy: params.opts.startedBy,
    terminalMode: params.opts.terminalRuntime?.mode ?? null,
  });
  const hookRuntime = params.hookRuntime;
  const hookRuntimeForCallbacks = hookRuntime;
  let preparedTurnFacts: SessionTurnFactsV1 | null = null;
  let describeAnswer: ReturnType<typeof createSessionReviewAnswerDescriber>;
  type HostReadyCapture = {
    turnId: string | null;
    snapshotScope: AssistantTextSnapshotTurnScope | null;
    context?: ReadyNotificationTurnContext;
    questionReply?: Readonly<{ inputId: string; continuesTurnId: string }>;
  };
  let hostReadyCapture: HostReadyCapture | null = null;
  const buildSendReady = () => params.config.createSendReady
    ? params.config.createSendReady({ session: params.session, api: params.api })
    : createReadyNotificationDispatcher({
        session: params.session,
        // A process that holds only the person's launch choices can't open their notification channels: their Home sends the notice.
        pushSender: params.opts.accountSettingsContext?.sessionHostLaunchOnly ? null : params.api.push(),
        waitingForCommandLabel: params.config.waitingForCommandLabel,
        logPrefix: params.config.uiLogPrefix,
        accountSettings: params.opts.accountSettingsContext?.settings ?? null,
        settingsSecretsReadKeys: params.opts.accountSettingsContext?.settingsSecretsReadKeys ?? [],
        readIncludeAssistantPreviewText: () => {
          const settings = params.session.getProtectedSessionSettings?.();
          return settings === undefined
            ? params.opts.accountSettingsContext?.settings?.notificationsSettingsV1?.readyIncludeMessageText !== false
            : settings?.readyIncludeMessageText === true;
        },
        sendReadyWithPushNotificationFn,
      });
  let sendReady: ReturnType<typeof buildSendReady> | undefined;
  let releaseFinishedObservation: (() => void) | undefined;
  const sendReadyAfterSettlement = async (context?: ReadyNotificationTurnContext): Promise<void> => {
    const dispatchReady = sendReady ??= buildSendReady();
    if (!context?.completedTurn) {
      await dispatchReady(context);
      return;
    }
    releaseFinishedObservation?.();
    let published = false;
    releaseFinishedObservation = params.session.observeFinishedTurn?.(context.completedTurn.turnId, () => {
      if (published) return;
      published = true;
      void Promise.resolve().then(() => dispatchReady(context)).catch(error => {
        logger.debug(`${params.config.uiLogPrefix} Finished notification could not be committed`, { error });
      });
    });
  };
  // The foreground Runner owns current-generation Composer callbacks through its authenticated
  // daemon bridge. The prompt loop only receives these narrow dispatch operations; it never
  // gains registry or PluginInvocationContext authority of its own.
  const requestAttributionByInputLocalId = new Map<string, ActionRequestAttributionV1>();
  const ownAccountId = params.opts.credentials ? readAccountIdFromToken(params.opts.credentials.token) : null;
  /** Someone other than the Session's own Account this process may still work for, by name if it knows it. */
  let latestOtherPerson: ActionRequestAttributionV1 | null = null;
  /** Only the crashed process knew who asked for the turn this one took over. */
  let tookOverTurn = false;
  /** Its Home's identity, kept once seen: a Session that lost its connection no longer reports it. */
  let takenOverHomeId: string | null | undefined;
  // Names nobody and no message, so whoever reads it can't settle on a person.
  const withoutKnownPerson = (attribution: ActionRequestAttributionV1, turnId: string): ActionRequestAttributionV1 =>
    ({ ...attribution, requestRef: turnId, requester: null, origin: null });
  const runtimeForPromptLoop: PermissionModePromptLoopTurnOperations =
    Object.freeze({
      ...hookRuntimeForCallbacks,
      beginTurnLifecycle: hookRuntimeForCallbacks.beginTurnLifecycle.bind(hookRuntimeForCallbacks),
      waitForTurnCompletion: async (...args) => {
        const quiet = helperQuiet;
        try {
          await hookRuntimeForCallbacks.waitForTurnCompletion(...args);
        } finally {
          // A refused or ambiguous dispatch can settle without a provider turn event.
          retireHelperQuiet(quiet);
        }
      },
      // The decorated operations own event normalization; native hooks retain controls.
      subscribeRuntimeEvents: params.runtime.subscribeRuntimeEvents.bind(params.runtime),
      cancelTurn: hookRuntimeForCallbacks.cancelTurn.bind(hookRuntimeForCallbacks),
      readSessionIdentity: hookRuntimeForCallbacks.readSessionIdentity.bind(hookRuntimeForCallbacks),
      updateSessionRuntimeConfig: hookRuntimeForCallbacks.updateSessionRuntimeConfig.bind(hookRuntimeForCallbacks),
      resetOrDisposeRuntime: async (...args) => {
        await hookRuntimeForCallbacks.resetOrDisposeRuntime(...args);
        params.permissionModeState.manualCompaction.setRunning(false);
      },
      sendTurnPrompt: async (prompt, meta) => {
        if (meta?.localId && meta.actionRequestAttributionV1) {
          if (isFromAnotherPersonV1(meta.actionRequestAttributionV1, ownAccountId)) latestOtherPerson = meta.actionRequestAttributionV1;
          requestAttributionByInputLocalId.set(meta.localId, meta.actionRequestAttributionV1);
        }
        const starterDepth = params.session.getWorkDepth?.();
        const turnDepth = preparedTurnFacts?.workDepth;
        let dispatchedQuiet: typeof helperQuiet;
        try {
          await hookRuntimeForCallbacks.sendTurnPrompt(prompt, {
            ...meta,
            agentStartCaller: starterDepth !== undefined && turnDepth !== undefined
              ? { kind: 'session', sessionId: params.session.sessionId, starterDepth, turnDepth }
              : undefined,
            onBeforeProviderSend: () => {
              meta?.onBeforeProviderSend?.();
              // Dispatch owns the clock even while the provider has yet to prove consumption.
              const admission = hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.();
              if (admission) dispatchedQuiet = beginHelperQuietTurn(admission.turnId);
            },
          });
        } catch (error) {
          retireHelperQuiet(dispatchedQuiet);
          throw error;
        }
      },
      steerInFlightTurn: (prompt, meta) => hookRuntimeForCallbacks.steerInFlightTurn(prompt, {
        ...meta,
        agentStartCaller: hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.()?.agentStartCaller,
      }),
      ...(daemonTurnContributionsBridge ? {
          resolveComposerReference: async (input: Parameters<NonNullable<PermissionModePromptLoopTurnOperations['resolveComposerReference']>>[0]) =>
            await daemonTurnContributionsBridge.resolveComposerReference({
              sessionId: params.session.sessionId,
              reference: input.reference,
              candidateId: input.candidateId,
              signal: input.signal,
            }),
      } : {}),
    });
  const toolNormalizationSource = params.config.checkpointToolSource;
  const configuredCheckpointLifecycle = await params.config.lifecycleHooks?.createCheckpointLifecycle?.({
    session: params.session,
    runtime: hookRuntimeForCallbacks,
    runtimeDirectory: params.runtimeDirectory,
    policyAgentId: params.policyAgentId,
  }) ?? null;
  const repositoryCheckpointLifecycle = configuredCheckpointLifecycle || !toolNormalizationSource ? null : createRepositoryCheckpointPromptLifecycle({
    session: params.session,
    sessionIsNew: params.sessionIsNew,
    runtimeDirectory: params.runtimeDirectory,
    provider: params.config.agentMessageType,
    source: toolNormalizationSource,
    scmCommandRunner: input => hookRuntimeForCallbacks.runScmCommand?.(input)
      ?? Promise.resolve({ success: false, stdout: '', stderr: 'scm_exec_unavailable', exitCode: -1 }),
    scmCheckpointPhaseRunner: (request, onCaptured) => hookRuntimeForCallbacks.runScmCheckpointPhase?.(request, onCaptured)
      ?? Promise.resolve(repositoryCheckpointPhaseUnavailable()),
  });
  const checkpointLifecycle = configuredCheckpointLifecycle ?? repositoryCheckpointLifecycle;
  let terminalRemoteModeLoop = params.terminalRemoteModeLoop ?? null;
  const readStartingMode = () => resolveStartingMode({
    terminalCapable: terminalRemoteModeLoop !== null,
    userIntent: (params.opts as Readonly<{ startingMode?: unknown }>).startingMode,
    providerHint: terminalRemoteModeLoop?.ownsCurrentTerminalDisplay === true && !hasTTY
      ? 'remote' : terminalRemoteModeLoop?.startingMode,
  });
  let resolvedStartingMode = readStartingMode();
  let terminalAnswerStream: Readonly<{ turnId: string; messageId: string | null; rowId: string }> | undefined;
  const terminalTurnStateMachine = createTerminalTurnStateMachine();
  /** Each unfinished transcript write with the number of the event it belongs to; an ending turn's own write has 0. */
  const pendingRuntimeTranscriptProjections = new Map<Promise<void>, number>();
  let runtimeTranscriptEventNumber = 0;
  /** Set once the Home refused this process for good: what it saves here is then a finished turn's whole record. */
  let homeRefused = false;
  const runtimeTranscriptStateByTurnId = new Map<string, {
    failure?: RuntimeTranscriptRequiredAdmissionError;
    userLocalIds: Set<string>;
    assistantTextRows: Map<string | null, string | undefined>;
    assistantMessageSeqs: Set<number>;
    changedFiles?: boolean | null;
    committed?: boolean;
    failureMessageSeq?: number;
    /** The number of the event that ended this turn; its end waits for no later write. */
    endEventNumber?: number;
    /** Lets the next turn's rows through once this turn's failure line is written. */
    releaseNextTurnRows?: () => void;
    failureEvent?: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>;
    terminalSourceMessage?: NonNullable<Extract<RuntimeTranscriptProjectionResult, { projected: true }>['terminalSourceMessage']>;
    projectedTranscriptRange?: { first: number; last: number };
    adoptedReadyCapture?: HostReadyCapture;
    /** The person this turn works for; absent when nobody but the Session's own Account does. */
    actionRequestAttributionV1?: ActionRequestAttributionV1;
    hasAcceptedInput?: boolean;
    /** Started without a message after a crash, so nobody here knows whose work it is. */
    requesterLost?: true;
  }>();
  /** Home's identity can arrive after the turn started, so a lost requester is named only here. */
  const readClosingRowRequester = (turnId: string): ActionRequestAttributionV1 | undefined => {
    const state = runtimeTranscriptStateByTurnId.get(turnId);
    const serverId = state?.requesterLost && !state.hasAcceptedInput
      ? takenOverHomeId ??= params.session.getServerIdentityId() : null;
    return serverId ? { requestRef: turnId, requester: null, persona: { serverId, sessionId: params.session.sessionId }, origin: null }
      : state?.actionRequestAttributionV1;
  };
  const pendingInputSettlementsByLocalId = new Map<string, Promise<void>>();

  const retainedQuietInterval = params.session.getMetadataSnapshot()?.tellLeadWhenQuietAfterMs;
  const admittedQuietInterval = retainedQuietInterval === undefined ? params.opts.tellLeadWhenQuietAfterMs : retainedQuietInterval;
  const quietInterval = admittedQuietInterval === undefined ? DEFAULT_TELL_LEAD_WHEN_QUIET_AFTER_MS : admittedQuietInterval;
  let helperQuiet: ReturnType<typeof createHelperQuietDeadline> | undefined;
  let unsubscribeHelperRequests: (() => void) | undefined;
  const retireHelperQuiet = (quiet: typeof helperQuiet) => {
    if (!quiet || quiet !== helperQuiet) return;
    quiet.stop();
    helperQuiet = undefined;
    unsubscribeHelperRequests?.();
    unsubscribeHelperRequests = undefined;
  };
  const beginHelperQuietTurn = (turnId: string) => {
    if (helperQuiet?.isTrackingTurn(turnId)) return helperQuiet;
    retireHelperQuiet(helperQuiet);
    const session = params.session;
    if (quietInterval === null || !session.hasSessionManager?.()) return;
    const quiet = createHelperQuietDeadline({
      intervalMs: quietInterval,
      now: Date.now,
      onQuiet: (evidence) => {
        if (!session.hasSessionManager() || session.isForegroundTurnWaitingForPerson(turnId)) return;
        const serverId = session.getServerIdentityId();
        if (!serverId) return;
        const activeAdmission = hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.();
        const admission = activeAdmission?.turnId === turnId ? activeAdmission : null;
        const requester = readClosingRowRequester(turnId) ?? admission?.actionRequestAttributionV1 ?? {
          requestRef: turnId, requester: null, persona: { serverId, sessionId: session.sessionId },
          origin: null, fromAnotherPerson: true as const,
        };
        const permissionCeiling = admission?.causalPermissionAuthority?.admittedPermissionCeiling ?? 'default';
        const content = redactTranscriptSecrets(evidence);
        void session.enqueueAgentMessageCommitted('happier', {
          type: 'helper-quiet-v1', summary: formatHelperQuietForLead(content), quietV1: projectHelperQuietFacts(content),
          requester, permissionCeiling,
        }, { localId: randomUUID(), provenance: { kind: 'non_dependent', source: 'background' } })
          .then(result => result.whenCommitted)
          .catch(() => logger.debug('[Session Follow] Quiet occurrence could not be retained'));
      },
    });
    const readWait = () => quiet.changeWait('answer', session.isForegroundTurnWaitingForPerson(turnId));
    helperQuiet = quiet;
    readWait();
    unsubscribeHelperRequests = session.getAgentStateRequestStore()?.subscribeToForegroundRequestChanges(readWait);
    quiet.start(turnId);
    return quiet;
  };
  const retireTurnTranscriptState = (turnId: string): void => {
    for (const localId of runtimeTranscriptStateByTurnId.get(turnId)?.userLocalIds ?? []) {
      pendingInputSettlementsByLocalId.delete(localId);
      requestAttributionByInputLocalId.delete(localId);
    }
    runtimeTranscriptStateByTurnId.delete(turnId);
    if (activeRuntimeTranscriptTurnId === turnId) activeRuntimeTranscriptTurnId = null;
  };
  const registerProviderAcceptedEffect: RegisterProviderAcceptedEffect = (localId, onAccepted, representedInputs) => {
    // This prompt-loop registration also owns anchor ordering when the prompt
    // has no optional accepted effect. Canonical rejection retires its entry.
    if (!onAccepted) params.registerProviderAcceptedEffect(localId, null, representedInputs);
    params.registerProviderAcceptedEffect(localId, pendingSettlement => {
      if (pendingSettlement) pendingInputSettlementsByLocalId.set(localId, pendingSettlement);
      onAccepted?.(pendingSettlement);
    }, representedInputs);
  };
  const readTurnTranscriptState = (turnId: string) => {
    let state = runtimeTranscriptStateByTurnId.get(turnId);
    if (!state) {
      state = { userLocalIds: new Set(), assistantTextRows: new Map(), assistantMessageSeqs: new Set() };
      runtimeTranscriptStateByTurnId.set(turnId, state);
    }
    return state;
  };
  let activeRuntimeTranscriptTurnId: string | null = null;
  const trackRuntimeTranscriptProjection = (projection: Promise<void>, eventNumber = 0): void => {
    pendingRuntimeTranscriptProjections.set(projection, eventNumber);
    const removeSettledProjection = (): void => {
      pendingRuntimeTranscriptProjections.delete(projection);
    };
    void projection.then(removeSettledProjection, removeSettledProjection);
  };
  // Delivery and runner termination own their budgets. A shorter projection
  // deadline would release ordering and fail valid output still awaiting its ACK.
  const drainRuntimeTranscriptProjections = async (): Promise<void> => {
    while (pendingRuntimeTranscriptProjections.size > 0) {
      await Promise.allSettled([...pendingRuntimeTranscriptProjections.keys()]);
    }
  };
  const enqueueSessionTurnMutation = (
    mutation: RuntimeSessionTurnMutationV1,
    transcriptPreview?: string,
  ): void | Promise<void | Readonly<{ terminalStatusOverride: 'failed' }>> => {
    if (mutation.action === 'begin' && hostReadyCapture?.questionReply) {
      const { inputId, continuesTurnId } = hostReadyCapture.questionReply;
      const startingInputId = runtimeForPromptLoop.readTurnStartingInputId?.(mutation.turnId);
      const handedOver = runtimeForPromptLoop.readActiveTurnAdmissionWitness?.();
      if (startingInputId === inputId || (handedOver?.turnId === mutation.turnId && handedOver.inputId === inputId)) {
        return params.session.enqueueSessionTurnMutation?.({
          ...mutation, transcriptAnchors: { ...mutation.transcriptAnchors, continuesTurnId },
        });
      }
    }
    if (!isTerminalSessionTurnMutationAction(mutation.action)) {
      return params.session.enqueueSessionTurnMutation?.(mutation);
    }
    const endEventNumber = mutation.turnId !== undefined
      ? runtimeTranscriptStateByTurnId.get(mutation.turnId)?.endEventNumber ?? Infinity : Infinity;
    const projectionsBeforeTerminalMutation = [...pendingRuntimeTranscriptProjections]
      .flatMap(([projection, eventNumber]) => eventNumber <= endEventNumber ? [projection] : []);
    const cancellation = mutation.action === 'cancel' ? mutation : undefined;
    const publishCancellation = cancellation && (async () => {
      if (!params.session.enqueueSessionTurnMutation) {
        throw new RuntimeTranscriptRequiredAdmissionError('durable_enqueue_unavailable', cancellation.action);
      }
      await params.session.enqueueSessionTurnMutation(cancellation);
      if (cancellation.turnId !== undefined) turnSourceInputs.delete(cancellation.turnId);
    });
    // Home settles a waiting reply at the first terminal mutation. If the
    // foreground turn produced text, publish its durable anchors first.
    const hasPartialReply = cancellation?.turnId !== undefined
      && (runtimeTranscriptStateByTurnId.get(cancellation.turnId)?.assistantTextRows.size ?? 0) > 0;
    let deferredCancellation = hasPartialReply ? publishCancellation : undefined;
    const cancellationAdmission = hasPartialReply ? undefined : publishCancellation?.();
    void cancellationAdmission?.catch(() => undefined);
    const terminalMutation = (async () => {
      const enqueueTerminalMutation = params.session.enqueueSessionTurnMutation?.bind(params.session);
      if (!enqueueTerminalMutation) {
        throw new RuntimeTranscriptRequiredAdmissionError(
          'durable_enqueue_unavailable',
          mutation.action,
        );
      }
      await cancellationAdmission;
      let transcriptAdmissionFailure: RuntimeTranscriptRequiredAdmissionError | null = null;
      try {
        await Promise.all(projectionsBeforeTerminalMutation);
        if (mutation.turnId !== undefined) {
          const earlierFailure = runtimeTranscriptStateByTurnId.get(mutation.turnId)?.failure;
          if (earlierFailure) throw earlierFailure;
        }
      } catch (error) {
        transcriptAdmissionFailure = error instanceof RuntimeTranscriptRequiredAdmissionError
          ? error
          : new RuntimeTranscriptRequiredAdmissionError(
              'durable_enqueue_failed',
              mutation.action,
            );
      }

      let terminalStatusOverride: 'failed' | undefined;
      if (transcriptAdmissionFailure && mutation.action === 'complete') {
        const { transcriptAnchors: _uncommittedAnchors, ...base } = mutation;
        mutation = { ...base, mutationId: `${mutation.mutationId}:transcript-custody-failed`, action: 'fail',
          issue: { v: 1, scope: 'primary_session', status: 'failed',
            code: 'runtime_transcript_required_admission_failed', source: 'stream_error', occurredAt: mutation.observedAt,
            ...(mutation.agentId ? { agentId: mutation.agentId } : {}),
            ...(mutation.agentTurnId ? { agentTurnId: mutation.agentTurnId } : {}),
            sanitizedPreview: 'Required transcript output could not be stored durably' } };
        terminalStatusOverride = 'failed';
        transcriptAdmissionFailure = null;
      }
      try {
        const turnState = mutation.turnId !== undefined ? readTurnTranscriptState(mutation.turnId) : null;
        if (mutation.action === 'fail') {
          // History consumes the lifecycle's enriched issue, after preceding
          // transcript output settles, including failures without a native event.
          // Reuse any native marker's exact receipt rather than writing it twice.
          const marker = await runtimeFailureTranscriptProjector(turnState?.failureEvent ?? {
            kind: 'turn-failed', sessionId: mutation.sessionId, turnId: mutation.turnId,
            sequence: 0, emittedAtMs: mutation.observedAt,
            ...(mutation.agentTurnId ? { agentTurnId: mutation.agentTurnId } : {}),
            diagnostic: { code: mutation.issue.code, severity: 'error',
              ...(mutation.issue.sanitizedPreview ? { message: mutation.issue.sanitizedPreview } : {}),
              details: { v: 1, source: mutation.issue.source, occurredAt: mutation.issue.occurredAt } },
          }, {
            // Attachment labels are Session content. Only the encrypted
            // transcript receives them, never Home's public turn mutation.
            issue: transcriptPreview === undefined || terminalStatusOverride
              ? mutation.issue : { ...mutation.issue, sanitizedPreview: transcriptPreview },
            terminalSourceMessage: turnState?.terminalSourceMessage,
            actionRequestAttributionV1: readClosingRowRequester(mutation.turnId),
          });
          turnState?.releaseNextTurnRows?.();
          if (turnState && marker) {
            turnState.terminalSourceMessage = marker;
            if (marker.committedSequence !== undefined) turnState.failureMessageSeq = marker.committedSequence;
          }
        }
        // Join the existing Pending write before reading its acknowledged-row
        // projection. A settled attempt is ordering, not invented commit evidence.
        await Promise.all([...turnState?.userLocalIds ?? []]
          .map(localId => pendingInputSettlementsByLocalId.get(localId)));
        // Resolve only acknowledged rows after prior transcript projections.
        // Native acceptance can precede both begin-marker admission and HTTP ACKs.
        const userMessageSeqs = mutation.turnId !== undefined
          ? [...new Set([...readTurnTranscriptState(mutation.turnId).userLocalIds]
              .map(localId => params.session.getCommittedUserMessageSeq?.(localId))
              .filter((seq): seq is number => typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0))]
              .sort((left, right) => left - right)
          : [];
        const startUserMessageSeq = userMessageSeqs[0];
        let finalAssistantMessageSeq: number | null = null;
        for (const sequence of turnState?.assistantMessageSeqs ?? []) {
          finalAssistantMessageSeq = Math.max(finalAssistantMessageSeq ?? sequence, sequence);
        }
        const failureMessageSeq = mutation.action === 'fail' ? turnState?.failureMessageSeq : undefined;
        const projectedRange = turnState?.projectedTranscriptRange;
        const projectedTerminalSeq = turnState?.terminalSourceMessage?.committedSequence;
        const ownedSequences = [...userMessageSeqs, projectedRange?.first, projectedRange?.last,
          finalAssistantMessageSeq, projectedTerminalSeq].filter((sequence): sequence is number => sequence != null);
        const startSeqInclusive = mutation.action === 'fail'
          ? startUserMessageSeq ?? projectedRange?.first ?? failureMessageSeq
          : ownedSequences.length > 0 ? Math.min(...ownedSequences) : undefined;
        const endSeqInclusive = mutation.action === 'fail' ? failureMessageSeq ?? null
          : ownedSequences.length > 0 ? Math.max(...ownedSequences) : null;
        // Terminal mutations are turn-scoped; Session-scoped session_opened never anchors a turn.
        if (mutation.turnId !== undefined
          && (transcriptAdmissionFailure || mutation.action === 'fail' || mutation.action === 'cancel' || mutation.action === 'wait')
          && (mutation.action === 'fail' || startSeqInclusive !== undefined || finalAssistantMessageSeq !== null)) {
          await enqueueTerminalMutation({
            v: mutation.v, sessionId: mutation.sessionId,
            mutationId: `${mutation.mutationId}:input-anchors`, observedAt: mutation.observedAt,
            ...(mutation.agentId ? { agentId: mutation.agentId } : {}),
            action: 'append_transcript_anchors', turnId: mutation.turnId,
            transcriptAnchors: {
              ...(startUserMessageSeq !== undefined ? { startUserMessageSeq, userMessageSeqs } : {}),
              ...(startSeqInclusive !== undefined ? { startSeqInclusive } : {}),
              endSeqInclusive,
              finalAssistantMessageSeq,
            },
          });
        }
        if (deferredCancellation) {
          const publishAfterAnchors = deferredCancellation;
          deferredCancellation = undefined;
          await publishAfterAnchors();
        }
        // Admission already logged the storage failure. Preserve the provider's turn failure.
        if (transcriptAdmissionFailure && mutation.action !== 'fail') throw transcriptAdmissionFailure;
        if (mutation.action === 'complete' || mutation.action === 'fail') {
          mutation = { ...mutation, automationLifecycleFacts: {
            ...mutation.automationLifecycleFacts, changedFiles: turnState?.changedFiles ?? null,
            ...(turnState?.committed ? { committed: true as const } : {}),
          } };
        }
        const settledMutation: RuntimeSessionTurnMutationV1 =
          mutation.action === 'complete'
            ? {
                ...mutation,
                transcriptAnchors: {
                  ...mutation.transcriptAnchors,
                  ...(startUserMessageSeq !== undefined ? { startUserMessageSeq, userMessageSeqs } : {}),
                  ...(startSeqInclusive !== undefined ? {
                    startSeqInclusive, endSeqInclusive,
                  } : {}),
                  finalAssistantMessageSeq,
                },
              }
            : mutation;
        if (mutation.action !== 'cancel') {
          await enqueueTerminalMutation(settledMutation);
          if (mutation.action !== 'wait' && mutation.turnId !== undefined) turnSourceInputs.delete(mutation.turnId);
        }
        if (mutation.action !== 'wait' && mutation.turnId !== undefined) {
          params.settleFollowAnswers?.(mutation.turnId, mutation.action === 'complete');
        }
        if (mutation.action !== 'wait' && !terminalStatusOverride) acceptHeldSessionTerminalTurn();
        const adoptedReady = turnState?.adoptedReadyCapture?.context;
        if (mutation.action === 'complete' && adoptedReady?.completedTurn && !terminalStatusOverride) {
          void sendReadyAfterSettlement(adoptedReady).catch(() => {
            logger.debug(`${params.config.uiLogPrefix} Adopted turn finished observation unavailable`);
          });
        }
        if ((mutation.action === 'fail' || mutation.action === 'cancel') && turnState?.terminalSourceMessage) {
          const marker = turnState.terminalSourceMessage;
          const settledTurn = mutation.turnId !== undefined
            ? { id: mutation.turnId, status: mutation.action === 'fail' ? 'failed' as const : 'cancelled' as const } : null;
          const notifyTerminalOriginal = async (original: Readonly<{ localId: string; committedSequence: number }>) => {
            try {
              const evidence = params.session.captureSessionFollowRuleEvidence({ kind: 'failed_or_stopped' });
              // This hosting Machine reports the Turn it just settled.
              if (evidence) await params.session.notifySessionFollowRuleMessageCommitted({
                localId: original.localId, seq: original.committedSequence, evidence,
                sourceTurn: settledTurn,
              });
            } catch {
              logger.debug(`${params.config.uiLogPrefix} Runtime terminal Follow observation unavailable`, {
                error: 'runtime_terminal_follow_observation_failed', action: mutation.action,
              });
            }
          };
          if (marker.committedSequence !== undefined) void notifyTerminalOriginal({
            localId: marker.localId, committedSequence: marker.committedSequence,
          });
          else if (marker.whenCommitted) {
            // Reuse the append's existing observation under this Session lifetime;
            // cancellation does not gain a new wait, retry or delivery lifetime.
            void marker.whenCommitted.then(original => original ? notifyTerminalOriginal(original) : undefined)
              .catch(() => undefined);
          }
        }
        if (mutation.turnId !== undefined) {
          retireTurnTranscriptState(mutation.turnId);
        }
        if (terminalStatusOverride) return { terminalStatusOverride };
      } catch (error) {
        if (deferredCancellation) {
          // A failed transcript write still leaves a cancelled turn.
          await deferredCancellation().catch(() => {
            logger.debug(`${params.config.uiLogPrefix} Could not publish cancellation after transcript failure`);
          });
        }
        logger.debug(`${params.config.uiLogPrefix} Runtime terminal turn mutation failed`, {
          error: 'runtime_terminal_turn_mutation_failed',
          action: mutation.action,
        });
        throw error;
      }
      return undefined;
    })();
    trackRuntimeTranscriptProjection(terminalMutation.then(() => undefined));
    // Stops without foreground text settle independently of transcript writes.
    return cancellationAdmission ?? terminalMutation;
  };
  let capabilityOverrideSync: RuntimeOverrideSynchronizers | null = null;
  const readCapabilityOverrideSync = (): RuntimeOverrideSynchronizers | null => capabilityOverrideSync;
  let lastCapabilitySettledTurnId: string | undefined;
  const pendingQueueDeliveryTiming = resolveSessionPendingQueueDeliveryTiming(params.opts.accountSettingsContext?.settings ?? null);
  const inputConsumer = params.inputConsumer ?? createSessionProviderInputConsumer({
    messageQueue: params.permissionModeState.messageQueue,
    session: createSessionProviderInputConsumerSessionAdapter(params.session),
    reconcileWhenEmpty: 'skip',
    pendingQueueDeliveryTiming,
    refreshBeforeQueuedBatch: false,
  });
  const sessionTurnLifecycle = createSessionTurnLifecycle({
    onActiveTurnChanged: () => notifyForegroundTurnChanged(),
    session: {
      get sessionId() {
        return params.session.sessionId;
      },
      enqueueSessionTurnMutation,
      awaitTurnPublication: (turnId, signal) => params.session.awaitTurnPublication(turnId, signal),
      getMetadataSnapshot: () => params.session.getMetadataSnapshot(),
      readQuestionWaitTurnId: () => params.session.readQuestionWaitTurnId?.() ?? null,
    },
    agentId: params.policyAgentId,
    ...(hookRuntime.observeCloudTranscript ? { cloudTranscript: true } : {}),
    ...(params.deps.readTeamCredentialFailureEvidence || daemonTurnContributionsBridge?.readTeamCredentialFailureEvidence ? {
      readTeamCredentialFailureEvidence: params.deps.readTeamCredentialFailureEvidence ?? (async (turnId: string) =>
        await daemonTurnContributionsBridge?.readTeamCredentialFailureEvidence?.({ sessionId: params.session.sessionId, turnId }) ?? null),
    } : {}),
    readTurnFacts: () => preparedTurnFacts ?? stampTurnFacts({
      sessionWorkDepth: params.session.getWorkDepth?.() ?? 0, hostContextOnly: true,
    }),
    readStartingInput: (turnId) => {
      const snapshot = params.session.getServerFeaturesSnapshot();
      if (snapshot?.status !== 'ready'
        || readServerEnabledBit(snapshot.features, 'sessions.autonomousExchange') !== true) return null;
      const inputId = runtimeForPromptLoop.readTurnStartingInputId?.(turnId);
      return inputId ? { turnId, inputId } : null;
    },
    readCurrentTurnInput: () => runtimeForPromptLoop.readCurrentTurnAuthorityInput?.() ?? null,
    readHelpersOut: ({ turnId }) => {
      if (wasTurnStoppedByPerson(turnId)) return undefined;
      const source = turnSourceInputs.get(turnId);
      return params.session.readHelpersOut(source?.requestLocalId ?? source?.sourceInputId, source?.sourceInputId);
    },
    onTurnProgressChanged: ({ progress, observedAt }) => {
      void params.session.enqueueRegisteredSessionStateFieldMutation(createRegisteredSessionStateFieldMutation({
        sessionId: params.session.sessionId,
        fieldId: 'runtime.turnProgress',
        source: 'runtime',
        deliveryClass: 'durable_best_effort',
        observedAt,
        op: progress ? { kind: 'set', value: progress } : { kind: 'clear' },
      })).catch(() => {
        logger.debug('[session-turn] Progress metadata publication unavailable');
      });
    },
    onTurnFactsChanged: (input) => {
      params.session.observeHostTurnFacts?.({ ...input, ...(describeAnswer ? { describeAnswer } : {}) });
      if (input.facts === null) {
        preparedTurnFacts = null;
        lastCapabilitySettledTurnId = input.turnId;
        // Do not join this wake to transcript/marker custody: a restart waits
        // for this runner to exit, whose cleanup drains those same owners.
        void flushCapabilitiesAfterSettlement(input.turnId).catch(() => {
          logger.debug('[CapabilitySelection] Settled-turn apply unavailable; selection remains pending');
        });
      }
    },
    onTurnAdmissionRejected: ({ turnId, error }) => {
      if (sessionTurnLifecycle.hasActiveTurn(turnId)) {
        void cancelCurrentTurn('session', 'runtimeRecovery').completed.catch(() => {
          logger.infoFile('[session-turn] Native turn cancellation failed after admission refusal');
        });
      }
      void surfacePrimarySessionRuntimeIssue({
        provider: params.policyAgentId,
        cause: 'usage_limit',
        error,
        session: { sessionId: params.session.sessionId, sessionTurnLifecycle },
        allocateTurnWhenIdle: true,
      }).catch(() => {
        logger.infoFile('[session-turn] Could not publish concurrent-run refusal');
      });
    },
    prepareTurnFailure: (event, initialIssue) => {
      if (initialIssue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE) return;
      const activeModel = params.readActiveModelSelection?.()
        ?? (params.opts.modelSelection?.v === 2 ? params.opts.modelSelection.ref : undefined);
      const connectedModel = activeModel !== undefined && 'source' in activeModel && activeModel.source === 'connected_account';
      const catalogEntry = params.agentCatalogEntry !== undefined ? params.agentCatalogEntry
        : params.sessionAgentCatalog ? params.sessionAgentCatalog.agentDefinitionsById.get(params.policyAgentId)?.catalogEntry
        : findCatalogEntry(params.policyAgentId);
      const declaredServiceIds = readDeclaredCatalogConnectedAccountServiceIds(catalogEntry);
      const selections = readConnectedServiceChildSelectionsFromEnv(environment);
      const teamModel = params.hookRuntime.readAppliedTeamCredentialModel?.();
      const brokeredModel = teamModel?.deliveryMode === 'brokered';
      const parsed = connectedModel && !params.scopedRequester ? null : classifySelectedConnectedServiceRuntimeFailure(
        event.diagnostic,
        selections?.values() ?? [],
        declaredServiceIds,
        { allowScopedSignInRefusal: params.scopedRequester === true && !connectedModel && !brokeredModel },
      );
      const signInFailure = isSessionRuntimeIssueSignInFailure(initialIssue);
      const nativeSignInRefused = !brokeredModel && !connectedModel && signInFailure;
      const nativeModel = !activeModel || ('source' in activeModel
        ? activeModel.source === 'native' : activeModel.providerConnectionId === null);
      // Launch control captures and consumes the bindings environment before the runner starts.
      const savedBindings = brokeredModel || (nativeSignInRefused && nativeModel && !teamModel)
        ? params.opts.launchControlMetadata?.connectedServices
        : null;
      const sharedSignInResourceId = teamModel?.resourceId ?? readDirectTeamSignInResourceId(savedBindings ?? null, declaredServiceIds);
      const usageLimit = initialIssue.usageLimit;
      const limitFailure = initialIssue.source === 'usage_limit' && usageLimit != null;
      let issue = initialIssue;
      if (signInFailure || limitFailure) {
        const admitted = params.readAppliedConnectedAccount?.();
        // Native Agents can provide identity captured when they sent the request.
        // A pool may already be on a different member by the time the Turn fails.
        const reported = nativeModel ? readConnectedServiceRuntimeFailureFromDiagnostic(event.diagnostic) : null;
        const eligible = !signInFailure || (!params.scopedRequester && !sharedSignInResourceId
          && !environment[HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY]);
        let connectedService: NonNullable<SessionRuntimeIssueV1['usageLimit']>['connectedService'];
        if (eligible && reported?.profileId && declaredServiceIds.includes(reported.serviceId)
          && reported.connectedServiceRecovery !== 'unavailable'
          && (signInFailure ? reported.kind === 'auth_expired' || reported.kind === 'refresh_failed' : reported.kind === 'usage_limit')) {
          const groupId = reported.groupId ?? (limitFailure && parsed?.kind === 'usage_limit'
            && parsed.serviceId === reported.serviceId && parsed.profileId === reported.profileId ? parsed.groupId : null);
          connectedService = { serviceId: reported.serviceId, profileId: reported.profileId, groupId };
        } else if (eligible && admitted && (nativeModel || limitFailure)) {
          connectedService = {
            serviceId: admitted.serviceId,
            profileId: admitted.kind === 'group' ? admitted.activeProfileId : admitted.profileId,
            groupId: admitted.kind === 'group' ? admitted.groupId : null,
          };
        } else if (limitFailure && parsed?.kind === 'usage_limit' && (parsed.profileId !== null || parsed.groupId !== null)) {
          // An Agent that names no account of its own ran on the one this Session was started with.
          connectedService = { serviceId: parsed.serviceId, profileId: parsed.profileId, groupId: parsed.groupId };
        }
        const serviceId = usageLimit?.connectedService?.serviceId ?? reported?.serviceId ?? (nativeModel || limitFailure ? admitted?.serviceId : undefined);
        if (signInFailure && connectedService) {
          issue = withConnectedAccountSignInFailure(initialIssue, connectedService);
        } else if (usageLimit || connectedService) {
          issue = { ...initialIssue, usageLimit: {
            ...(usageLimit ?? { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual' }),
            ...(connectedService ? { connectedService }
              : serviceId ? { connectedService: { serviceId, profileId: null, groupId: null } } : {}),
          } };
        }
        if (eligible && nativeModel && signInFailure && !teamModel && !connectedService) {
          issue = attributeConnectedAccountSignInFailure(
            issue, declaredServiceIds.flatMap(serviceId => selections?.get(serviceId) ?? []));
        }
      }
      // A lent sign-in may have been renewed on the person's device even
      // when the Agent has no in-place recovery for this refusal.
      const reportsScopedSignInRefusal = params.scopedRequester && parsed?.groupId === null
        && (parsed.kind === 'auth_expired' || parsed.kind === 'refresh_failed');
      const isRequestAuthFailure = (issue: SessionRuntimeIssueV1): boolean => {
        const cause = issue.failureCause;
        return issue.source === 'usage_limit' || cause?.failureReason === 'usage_limit'
          || cause?.failureReason === 'unclassified_provider_error'
          || (cause?.phase === 'turn' && cause.failureReason === 'unknown')
          || cause?.failureReason === 'rate_limit' || cause?.httpStatus === 402;
      };
      const brokeredPool = brokeredModel && Object.values(savedBindings?.bindingsByServiceId ?? {}).some(binding =>
        binding.source === 'connected' && binding.selection === 'group');
      const failedAccount = issue.usageLimit?.connectedService;
      const reportsScopedAccountLimit = params.scopedRequester === true && issue.source === 'usage_limit'
        && issue.usageLimit?.quotaScope === 'account' && failedAccount?.groupId === null && failedAccount.profileId !== null;
      // A foreground report can identify the service before the daemon attributes its Account.
      const providerPool = connectedModel && params.isActiveModelAccountPooled?.() === true;
      const pooledSignIn = (parsed?.kind === 'auth_expired' || parsed?.kind === 'refresh_failed')
        && parsed.groupId !== null && !params.scopedRequester
        && parsed.connectedServiceRecovery !== 'unavailable' && isConnectedServiceAccountRecoveryApplicable(parsed);
      const directSignIn = nativeSignInRefused && !params.scopedRequester && !sharedSignInResourceId
        && parsed?.kind === 'auth_expired' && parsed.groupId === null && parsed.profileId !== null
        && parsed.connectedServiceRecovery !== 'unavailable' && isConnectedServiceAccountRecoveryApplicable(parsed);
      const holdForFailureReport = directSignIn || pooledSignIn || reportsScopedAccountLimit || brokeredPool || providerPool || (parsed
        ? parsed.kind === 'usage_limit'
          && (parsed.profileId !== null || parsed.groupId !== null || params.opts.startedBy === 'terminal')
          && parsed.connectedServiceRecovery !== 'unavailable'
          && isConnectedServiceAccountRecoveryApplicable(parsed)
        : !connectedModel && isRequestAuthFailure(initialIssue)
          && declaredServiceIds.some(serviceId => selections?.get(serviceId)?.kind === 'group'));
      const signal = abortController.signal;
      const recoveryScope = usageLimitRecoveryInputScope(event.turnId);
      const release = holdForFailureReport && !signal.aborted
        // Report custody and any later generation transition can overlap.
        ? holdProviderInputForRecovery(inputConsumer, recoveryScope, directSignIn || pooledSignIn ? signal : undefined)
        : undefined;
      const waitForNewPersonMessage = (directSignIn || pooledSignIn) && release
        ? params.session.observeNewPendingPersonMessage(signal)
        : undefined;
      const clear = () => {
        signal.removeEventListener('abort', clear);
        release?.();
      };
      if (release) signal.addEventListener('abort', clear, { once: true });
      const usageLimitRecoveryPreference = initialIssue.source === 'usage_limit'
        ? params.session.readAdmittedUsageLimitRecoveryPreference?.()
        : undefined;
      const reportFailure = async (issue: SessionRuntimeIssueV1): Promise<boolean> => {
        const inputLocalId = runtimeForPromptLoop.readTurnStartingInputId?.(event.turnId);
        const usageLimitContinuation = isContinuationLocalId(inputLocalId);
        const providerKeyRefusal = issue.code === 'provider_endpoint_unauthorized' && issue.usageLimit?.limitCategory === 'auth_invalid';
        const requestAuthFailure = providerKeyRefusal || isRequestAuthFailure(issue);
        const brokerLimit = issue.teamCredential?.reasonCode === 'team_credential_usage_limit';
        const usageLimit = issue.usageLimit;
        // Sign-in attribution is for Turn readers. Recovery uses its original evidence.
        const reference = (signInFailure && issue.source === 'auth_error' && !providerKeyRefusal ? initialIssue.usageLimit : usageLimit)?.connectedService;
        const account = reference && (reference.profileId !== null || reference.groupId !== null) ? reference : null;
        const pooled = account?.groupId || parsed?.groupId || brokeredPool || providerPool;
        // The issue's display clock can be the host event time. An undated refusal cannot prove freshness.
        const runtimeIssueFingerprint = pooled && readDeclaredNativeRuntimeIssueOccurredAt(event.diagnostic.details) === null
          ? buildUndatedUsageLimitIssueFingerprint(issue)
          : buildUsageLimitIssueFingerprint(issue);
        if (connectedModel && !requestAuthFailure && !brokerLimit && !reportsScopedSignInRefusal) return false;
        if (brokerLimit || (!account && ((connectedModel && !reportsScopedSignInRefusal) || (!parsed && requestAuthFailure)))) {
          try {
            const report: unknown = await notifyDaemonConnectedServiceRuntimeAuthFailure({
              reportId: runtimeIssueFingerprint, sessionId: params.session.sessionId,
              modelSourceFailure: { runtimeIssueFingerprint, ...(brokerLimit ? { turnId: event.turnId } : {}) },
              ...(inputLocalId && (brokerLimit || issue.source === 'usage_limit') ? { inputLocalId } : {}),
              ...(usageLimitContinuation ? { usageLimitContinuation: true } : {}),
              ...(usageLimitRecoveryPreference ? { usageLimitRecoveryPreference } : {}),
            }, { timeoutMs: null, signal });
            return isRecord(report) && report.ok === true
              && readRuntimeAuthRecoveryDeferredRestartReason(report.result) !== null;
          } catch {
            logger.warn('[connected-services] Failed-turn report for the model source could not complete');
          }
          return false;
        }
        if (parsed?.connectedServiceRecovery === 'unavailable' && !reportsScopedSignInRefusal && !account) return false;
        const launchAccountMatches = parsed && account && parsed.serviceId === account.serviceId
          && parsed.groupId === account.groupId && parsed.profileId === account.profileId;
        const classification = usageLimit && account && (issue.source === 'usage_limit' || providerKeyRefusal) ? {
          ...(launchAccountMatches ? parsed : {}),
          kind: providerKeyRefusal ? 'auth_expired' as const : 'usage_limit' as const,
          serviceId: account.serviceId,
          groupId: account.groupId,
          profileId: account.profileId,
          resetsAtMs: usageLimit.resetAtMs,
          retryAfterMs: usageLimit.retryAfterMs,
          quotaScope: launchAccountMatches ? parsed.quotaScope : usageLimit.quotaScope,
          limitCategory: usageLimit.limitCategory,
          planType: usageLimit.planType ?? null,
          rateLimits: launchAccountMatches ? parsed.rateLimits : null,
          source: launchAccountMatches ? parsed.source : 'structured_provider_error' as const,
          runtimeIssueFingerprint,
        } : parsed && { ...parsed, runtimeIssueFingerprint };
        if (!classification) return false;
        const presentsScopedWait = release && params.scopedRequester
          && classification.kind === 'usage_limit' && classification.groupId === null;
        const report = await reportConnectedServiceRuntimeAuthFailureToDaemon({
          sessionId: params.session.sessionId,
          classification,
          signal,
          ...((classification.kind === 'usage_limit' || providerKeyRefusal) && account ? {
            modelSourceFailure: { runtimeIssueFingerprint, turnId: event.turnId },
          } : {}),
          ...(pooledSignIn ? { failedTurnId: event.turnId } : {}),
          ...(isSessionRuntimeIssueSignInFailure(issue) || readSessionRuntimeIssueNativeAuthAgentId(issue) ? {
            createReportId: () => buildTurnSignInReportId(event.turnId),
          } : {}),
          ...(inputLocalId && (classification.kind === 'usage_limit' || providerKeyRefusal || pooledSignIn) ? { inputLocalId } : {}),
          ...(classification.kind === 'usage_limit' && usageLimitRecoveryPreference ? { usageLimitRecoveryPreference } : {}),
          ...(presentsScopedWait ? {
            onScopedWaitPresentation: (wait, attemptId) => {
              if (!wait) return;
              void params.session.publishScopedUsageLimitWait(wait, attemptId).catch(() => {
                logger.warn('[connected-services] Could not publish the account wait state');
              });
            },
            onScopedWaitScheduled: (event, attemptId) => {
              const id = buildRuntimeAuthRecoveryAttemptTransitionLocalId({ attemptId, transition: 'scheduled' });
              void params.session.enqueueSessionEventCommitted(event, id).catch(() => {
                logger.warn('[connected-services] Could not publish the scheduled account wait');
              });
            },
          } : {}),
          ...(usageLimitContinuation ? { usageLimitContinuation: true } : {}),
        });
        if (isRecord(report.result) && report.result.kind === 'ended'
          && report.result.reason === 'provider_access_withdrawn') endAfterCurrentTurn();
        const keepPending = reportsScopedAccountLimit && isRecord(report.result)
          && report.result.kind === 'ended' && report.result.reason === USER_CANCELLED_USAGE_LIMIT_WAIT;
        let handedPendingToHome = false;
        if (presentsScopedWait && report.recoveryReceipt && isRecord(report.report)
          && report.report.scopedWaitPresentation === null) {
          try {
            await params.session.publishScopedUsageLimitWait(null, report.recoveryReceipt.attemptId, keepPending);
            handedPendingToHome = keepPending;
          } catch {
            logger.warn('[connected-services] Could not publish the end of the account wait');
          }
        }
        const signInRetry = pooledSignIn && report.ok === true && report.statusCode === 'recovery_retry_scheduled';
        // A whole-Session Stop cancels the wait before it retires the runner. Keep its input
        // parked until exit so the cancelled wait cannot release older Pending messages.
        const sessionStopping = presentsScopedWait && isRecord(report.result)
          && report.result.kind === 'ended' && report.result.reason === 'session_stopped';
        const retainInputHold = sessionStopping || (keepPending && !handedPendingToHome) || (report.ok === true
          && readRuntimeAuthRecoveryDeferredRestartReason(report.result) !== null);
        if (shouldExit) return retainInputHold;
        try {
          if (report.report === null) {
            logger.warn('[connected-services] Failed-turn recovery report was not accepted by the daemon');
          }
          const projection = projectConnectedServiceRuntimeAuthRecoveryReport({ report, classification });
          const transcriptEvent = report.projection?.transcriptEvent;
          if (transcriptEvent && isRecord(report.result) && report.result.status === 'scoped_access_ended') {
            await params.session.enqueueSessionEventCommitted(transcriptEvent);
            endAfterCurrentTurn();
          } else if (projection.localTranscriptEvent) {
            await params.session.enqueueSessionEventCommitted(projection.localTranscriptEvent);
          } else if (projection.requiresFallback && report.statusMessage) {
            await params.session.enqueueSessionEventCommitted({ type: 'message', message: report.statusMessage });
          }
        } catch {
          logger.warn('[connected-services] Failed-turn recovery reporting could not complete');
        }
        if (waitForNewPersonMessage && !retainInputHold
          && (signInRetry || report.statusCode === 'recovery_action_reconnect_profile')) {
          const stillHeld = () => {
            const admission = inputConsumer.readProviderInputAdmission();
            return admission?.kind === 'action_required' && admission.reason === 'generation_pending'
              && admission.epochId === recoveryScope.epochId;
          };
          await waitForNewPersonMessage(stillHeld);
        }
        return retainInputHold;
      };
      if (nativeSignInRefused && sharedSignInResourceId) {
        issue = { ...issue, teamCredential: { v: 1, resourceId: sharedSignInResourceId,
          reasonCode: 'connected_service_credential_reconnect_required' } };
      }
      return {
        issue,
        ...(nativeSignInRefused ? { nativeSignInRefused: true as const } : {}),
        accepted: issue => {
          // When held, the runner's exit or the existing account-change path releases the hold.
          void reportFailure(issue).then(retainInputHold => {
            if (!retainInputHold) clear();
          }, () => {
            logger.warn('[connected-services] Could not report accepted turn failure');
            clear();
          });
        },
        rejected: clear,
      };
    },
    ...(params.opts.startedBy === 'daemon'
      ? {
          onAcceptedTurnLifecycle: async (input) => {
            const inputLocalId = input.event === 'task_started' && input.turnId
              ? runtimeForPromptLoop.readTurnStartingInputId?.(input.turnId) : null;
            const result = await notifyDaemonConnectedServiceTurnLifecycleFn({
              sessionId: params.session.sessionId,
              ...input,
              ...(inputLocalId ? { inputLocalId } : {}),
              ...(environment[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]
                ? {
                    connectedServiceSelectionsEnvRaw:
                      environment[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY],
                  }
                : {}),
            });
            const response = result && typeof result === 'object'
              ? result as Readonly<Record<string, unknown>>
              : null;
            const turnCustody = response?.turnCustody && typeof response.turnCustody === 'object'
              ? response.turnCustody as Readonly<Record<string, unknown>>
              : null;
            if (response?.status !== 'continue' || turnCustody?.status !== 'recorded') {
              throw new Error('Daemon did not record exact turn marker custody');
            }
          },
        }
      : {}),
  });
  const notifyForegroundTurnChanged = inputConsumer.bindForegroundTurnActivity(() => sessionTurnLifecycle.hasActiveTurn());
  async function flushCapabilitiesAfterSettlement(turnId?: string): Promise<void> {
    await drainRuntimeTranscriptProjections();
    await sessionTurnLifecycle.drainHomeLifecycle();
    if (!shouldExit) await capabilityOverrideSync?.flushAfterSettledTurn?.(turnId);
  }
  const runtimeTranscriptProvider = normalizeAcpProvider(params.config.agentMessageType, 'agent');
  const normalizedToolTurnChangeTracker = new NormalizedToolTurnChangeTracker({
    provider: runtimeTranscriptProvider,
  });
  const runtimeMessageDeltaBridge = createKeyedStreamedTranscriptBridge({
    provider: runtimeTranscriptProvider,
    createSessionForStream: () => params.session,
    async loadCommittedHolderReplayMetadata() {
      // The existing Session outbox may have admitted a snapshot before the host crashed.
      await params.session.flushDurableMutationDelivery();
      const metadata: CommittedHolderReplayRow[] = [];
      const baseline = await params.session.fetchCommittedTranscriptLocalIdBaseline({
        signal: abortController.signal,
        observeCommittedMeta(meta, seq, openStream) {
          if (meta && typeof meta === 'object' && HOLDER_REPLAY_METADATA_KEY in meta) {
            metadata.push({ meta, seq, openStream });
          }
        },
      });
      if (!baseline.complete) throw new Error('Committed holder replay baseline was incomplete');
      return metadata;
    },
  });
  const runtimeFailureTranscriptProjector = createRuntimeFailureTranscriptProjector({
    session: params.session,
    provider: runtimeTranscriptProvider,
    providerName: params.config.providerName,
  });
  let activeTerminalRemoteMode: TerminalRemoteSessionMode =
    resolvedStartingMode.kind === 'switching' ? resolvedStartingMode.startingMode : 'remote';
  let runtimeTranscriptProjectionSerial = Promise.resolve();
  // A planned host hand-over: the Agent output this Session already took is acknowledged to its
  // holder and never replayed, so its streamed transcript is saved before the holder is released.
  const disposeHandoverSave = onHostedSessionHandover(async () => {
    await runtimeTranscriptProjectionSerial;
    await runtimeMessageDeltaBridge.flushAll({ reason: 'handover' });
    // Save the accepted turn outcome with its output. The daemon marker reply
    // can wait for this host to retire, so only join the Home publication here.
    await sessionTurnLifecycle.drainHomeLifecycle();
  });
  // Identity lookup mutates the recorded account, so preserve native arrival
  // order without making daemon/metadata I/O part of transcript durability.
  let connectedAccountObservationSerial = Promise.resolve();
  const projectRuntimeTranscript = createRuntimeTranscriptProjector();
  // A native runtime ending can mean observer/protocol loss or a crash. It
  // cannot establish a clean process end, even when host cleanup exits zero.
  let runtimeEndedWithoutCleanExit = false;
  let requestRuntimeEndedTermination = (): void => undefined;
  // Who asked for the end of a turn, a person or a restart, is known here.
  let requestedStop: Readonly<{ turnId: string; byPerson: boolean }> | undefined;
  const turnSourceInputs = new Map<string, ReturnType<typeof readTurnSourceInput>>();
  const wasTurnStoppedByPerson = (turnId: string): boolean =>
    requestedStop?.byPerson === true && requestedStop.turnId === turnId;
  let retainedPermissionTurnId: string | undefined;
  const clearRunningTurnPermission = (turnId: string): void => {
    updateAgentStateBestEffort(params.session, state => {
      if (state.activeTurnPermissionV1?.turnId !== turnId) return state;
      const { activeTurnPermissionV1: _cleared, ...rest } = state;
      return rest;
    }, params.config.uiLogPrefix, 'clear running turn permission');
  };
  const stalePermissionTurnId = params.session.getAgentStateSnapshot?.()?.activeTurnPermissionV1?.turnId;
  if (stalePermissionTurnId) clearRunningTurnPermission(stalePermissionTurnId);
  const observeRuntimeLifecycleMessage = (reported: AgentSessionRuntimeEvent): void => {
    if ((reported.kind === 'turn-complete' || reported.kind === 'turn-failed' || reported.kind === 'turn-cancelled')
      && reported.turnId !== undefined
      && runtimeTranscriptStateByTurnId.get(reported.turnId)?.failureEvent?.diagnostic.code === SESSION_HOST_LOST_TURN_ISSUE_CODE) return;
    const message = reported.kind === 'turn-cancelled' && reported.cause === 'user'
      && reported.turnId !== undefined && requestedStop?.byPerson === false && reported.turnId === requestedStop.turnId
      ? { ...reported, cause: 'providerCancelled' as const }
      : nameTurnStoppedByPerson(reported, 'turnId' in reported && reported.turnId !== undefined
        && wasTurnStoppedByPerson(reported.turnId));
    if (message.kind === 'turn-permission-observed') {
      if (message.turnId !== activeRuntimeTranscriptTurnId) return;
      const running = resolvePermissionPrivilegeOrdinal(message.runningPermissionMode);
      const selected = resolvePermissionPrivilegeOrdinal(message.selectedPermissionMode);
      const retained = running !== null && selected !== null && running > selected
        ? { turnId: message.turnId, permissionMode: message.runningPermissionMode }
        : undefined;
      if (retained || retainedPermissionTurnId === message.turnId) {
        retainedPermissionTurnId = retained?.turnId;
        if (retained) {
          updateAgentStateBestEffort(params.session, state => ({ ...state, activeTurnPermissionV1: retained }),
            params.config.uiLogPrefix, 'publish running turn permission');
        } else {
          clearRunningTurnPermission(message.turnId);
        }
      }
      return;
    }
    if (retainedPermissionTurnId && (
      message.kind === 'runtime-ended'
      || (message.kind === 'turn-start' && message.turnId !== retainedPermissionTurnId)
      || ((message.kind === 'turn-complete' || message.kind === 'turn-failed' || message.kind === 'turn-cancelled')
        && message.turnId === retainedPermissionTurnId)
    )) {
      clearRunningTurnPermission(retainedPermissionTurnId);
      retainedPermissionTurnId = undefined;
    }
    if (message.kind === 'connected-account-identity-observed') {
      const signal = abortController.signal;
      connectedAccountObservationSerial = connectedAccountObservationSerial.then(async () => {
        if (signal.aborted) return;
        try {
          if (!daemonTurnContributionsBridge?.observeConnectedAccountIdentity) {
            throw new Error('connected_account_identity_observation_unavailable');
          }
          await daemonTurnContributionsBridge.observeConnectedAccountIdentity(message, { signal });
        } catch {
          if (!signal.aborted) {
            logger.warn('[connected-services] Provider account observation was not accepted by the daemon');
          }
        }
      });
    }
    if (message.kind === 'turn-cancelled') {
      logger.debug(`${params.config.uiLogPrefix} Runtime cancellation observed`, {
        turnId: message.turnId,
        emittedAtMs: message.emittedAtMs,
        pendingTranscriptProjections: pendingRuntimeTranscriptProjections.size,
      });
    }
    const waitingTurn = params.session.readQuestionWaitTurnId?.();
    const questionWaitTurnId = waitingTurn && !wasTurnStoppedByPerson(waitingTurn) ? waitingTurn : null;
    const questionWait = questionWaitTurnId ? params.session.readHeldQuestion?.() : undefined;
    // Asking and waiting also ends the turn. Nobody pressed Stop then, and the answer starts the next turn.
    if (message.kind === 'turn-cancelled' && message.cause === 'user' && message.turnId === activeRuntimeTranscriptTurnId
      && questionWaitTurnId !== message.turnId) {
      params.onPersonStoppedTurn?.();
    }
    if (message.kind === 'turn-start') {
      if (hostReadyCapture?.turnId === null && message.startedBy === 'host') {
        hostReadyCapture.turnId = message.turnId;
      }
      beginHelperQuietTurn(message.turnId);
      activeRuntimeTranscriptTurnId = message.turnId;
      const state = readTurnTranscriptState(message.turnId);
      if (consumeAdoptedSessionTurn(message.turnId, environment)) {
        state.adoptedReadyCapture = { turnId: message.turnId, snapshotScope: null };
        tookOverTurn = true;
      }
      delete state.failure;
      // A turn the Agent starts itself has no input; its admission says whom it goes on for.
      const admission = hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.();
      if (admission?.turnId === message.turnId) {
        turnSourceInputs.set(message.turnId, readTurnSourceInput(admission));
        if (admission.actionRequestAttributionV1) state.actionRequestAttributionV1 = admission.actionRequestAttributionV1;
      } else if (!state.hasAcceptedInput && latestOtherPerson) {
        // Without an admission it may still finish what another person asked for earlier.
        state.actionRequestAttributionV1 = withoutKnownPerson(latestOtherPerson, message.turnId);
      } else if (!state.hasAcceptedInput && tookOverTurn) {
        state.requesterLost = true;
      }
    }
    if (message.kind === 'turn-progress' && message.typedInTerminal) {
      const admission = hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.();
      // Until now it could have been anybody's.
      if (admission?.turnId === message.turnId) readTurnTranscriptState(message.turnId).actionRequestAttributionV1 = admission.actionRequestAttributionV1;
    }
    if (tookOverTurn) takenOverHomeId ??= params.session.getServerIdentityId();
    const state = activeRuntimeTranscriptTurnId ? runtimeTranscriptStateByTurnId.get(activeRuntimeTranscriptTurnId) : undefined;
    if (state && !state.hasAcceptedInput && !state.actionRequestAttributionV1) {
      const admission = hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.();
      // Whose turn it is without a known cause is only decided after it began.
      if (admission?.turnId === activeRuntimeTranscriptTurnId) {
        delete state.requesterLost;
        state.actionRequestAttributionV1 = admission.actionRequestAttributionV1;
      }
    }
    if (message.kind === 'input-accepted') {
      const event = message;
      const state = readTurnTranscriptState(event.delivery.turnId);
      for (const localId of event.inputIds) {
        state.userLocalIds.add(localId);
        const requester = requestAttributionByInputLocalId.get(localId);
        const previous = state.actionRequestAttributionV1;
        const either = requester ?? previous;
        // A turn several people worked on has no single requester.
        const fromAnotherPerson = requester?.fromAnotherPerson ?? previous?.fromAnotherPerson;
        state.actionRequestAttributionV1 = state.hasAcceptedInput && either && (requester?.requester?.accountId !== previous?.requester?.accountId
          || requester?.fromAnotherPerson !== previous?.fromAnotherPerson)
          ? withoutKnownPerson({ ...either, ...(fromAnotherPerson ? { fromAnotherPerson } : {}) }, event.delivery.turnId) : requester;
        state.hasAcceptedInput = true;
      }
    }
    if (message.kind === 'runtime-ended' || ((message.kind === 'turn-complete' || message.kind === 'turn-cancelled'
      || message.kind === 'turn-failed') && helperQuiet?.isTrackingTurn(message.turnId))) {
      retireHelperQuiet(helperQuiet);
    } else if (helperQuiet && isForegroundTurnRuntimeTranscriptEvent(message)) {
      helperQuiet.observe(message);
    }
    if (message.kind === 'transcript-message-committed'
      && message.role === 'user' && message.turnId) {
      readTurnTranscriptState(message.turnId).userLocalIds.add(message.messageId);
    }
    const parsedProjectionTurnId = message.kind === 'input-accepted'
      ? message.delivery.turnId
      : 'turnId' in message ? message.turnId : null;
    const projectionTurnId = isSessionScopedRuntimeTranscriptEvent(message)
      ? null
      : typeof parsedProjectionTurnId === 'string'
        ? parsedProjectionTurnId
        : activeRuntimeTranscriptTurnId;
    if (projectionTurnId && message.kind === 'transcript-message-retracted') {
      // Update the observed text before any replacement delta arrives, even if its row writes are still queued.
      const observed = readTurnTranscriptState(projectionTurnId).assistantTextRows;
      observed.delete(null);
      for (const messageId of message.messageIds) {
        const rowId = observed.get(messageId);
        if (rowId !== undefined) params.messageBuffer.removeMessage(rowId);
        observed.delete(messageId);
        if (terminalAnswerStream?.turnId === projectionTurnId && terminalAnswerStream.messageId === messageId) {
          terminalAnswerStream = undefined;
        }
      }
    } else if (projectionTurnId
      && isForegroundTurnRuntimeTranscriptEvent(message)
      && ((message.kind === 'message-delta' && message.channel === 'assistant')
        || (message.kind === 'transcript-message-committed' && message.role === 'assistant'))) {
      const observed = readTurnTranscriptState(projectionTurnId).assistantTextRows;
      const messageId = message.messageId ?? null;
      let rowId = observed.get(messageId);
      const hasText = message.text.trim().length > 0;
      if (terminalDisplayRequested && resolvedStartingMode.kind === 'remote-only') {
        const stream = terminalAnswerStream?.turnId === projectionTurnId ? terminalAnswerStream : undefined;
        if (message.kind === 'message-delta') {
          if (stream?.messageId === messageId && message.text.length > 0) {
            params.messageBuffer.updateLastMessage(message.text, 'assistant');
          } else if (hasText) {
            params.messageBuffer.removeLastMessage('system');
            rowId = params.messageBuffer.addMessage(message.text, 'assistant');
            terminalAnswerStream = { turnId: projectionTurnId, messageId, rowId };
          }
        } else if (stream && (stream.messageId === messageId || stream.messageId === null)) {
          // A native commit can give the preceding unnamed stream its identity.
          rowId = stream.rowId;
          terminalAnswerStream = undefined;
        } else if (hasText && !observed.has(messageId)) {
          params.messageBuffer.removeLastMessage('system');
          rowId = params.messageBuffer.addMessage(message.text, 'assistant');
          terminalAnswerStream = undefined;
        }
      }
      if (hasText || rowId !== undefined) observed.set(messageId, rowId);
    }
    if (params.config.publishHostRuntimeEvent) {
      try {
        params.config.publishHostRuntimeEvent(message);
      } catch {
        logger.debug(`${params.config.uiLogPrefix} Host Event publication failed (non-fatal)`, {
          error: 'host_event_publication_failed',
          eventKind: message.kind,
        });
      }
    }
    const readyCapture = hostReadyCapture?.turnId === projectionTurnId ? hostReadyCapture
      : projectionTurnId ? runtimeTranscriptStateByTurnId.get(projectionTurnId)?.adoptedReadyCapture : undefined;
    if (message.kind === 'turn-complete' || message.kind === 'turn-failed' || message.kind === 'turn-cancelled') {
      repositoryCheckpointLifecycle?.observeTurnEnd(message.turnId);
    }
    const projectedTranscript = projectRuntimeTranscript({
      session: params.session,
      provider: runtimeTranscriptProvider,
      runtimeMessageDeltaBridge,
      normalizedToolTurnChangeTracker,
      toolNormalizationSource,
      publishTurnChangeSet: repositoryCheckpointLifecycle?.publishTurnChangeSet,
      onTurnChangeFacts: ({ turnId, changedFiles, committed }) => {
        const state = readTurnTranscriptState(turnId);
        state.changedFiles = changedFiles;
        state.committed = committed;
      },
      onTurnRowCommitted: (turnId, sequence, isAssistantAnswer) => {
        const state = readTurnTranscriptState(turnId);
        if (isAssistantAnswer) state.assistantMessageSeqs.add(sequence);
        const range = state.projectedTranscriptRange;
        state.projectedTranscriptRange = range
          ? { first: Math.min(range.first, sequence), last: Math.max(range.last, sequence) }
          : { first: sequence, last: sequence };
      },
      mcpServerIdentities: params.config.mcpServerIdentities,
      skillDelivery: params.config.readSkillDelivery?.(),
      usageAccount: params.config.skillUsageAccount,
      event: message,
      ...(message.kind === 'turn-failed' ? { actionRequestAttributionV1: readClosingRowRequester(message.turnId) } : {}),
      questionWaitTurnId,
      ...(questionWait ? { questionWait } : {}),
      priorProjection: runtimeTranscriptProjectionSerial,
    });
    const transcriptProjection = (async () => {
      let transcriptProjectionError: unknown = null;
      let projectionResult: RuntimeTranscriptProjectionResult | undefined;
      try {
        projectionResult = await projectedTranscript;
      } catch (error) {
        transcriptProjectionError = error;
      }
      if (projectionTurnId && message.kind === 'transcript-message-retracted' && projectionResult?.projected) {
        const withdrawnSequences = projectionResult.withdrawnAssistantMessageSeqs ?? [];
        const sequences = readTurnTranscriptState(projectionTurnId).assistantMessageSeqs;
        for (const sequence of withdrawnSequences) sequences.delete(sequence);

        const snapshots = params.session.getTurnAssistantTextSnapshotStore?.();
        const snapshot = snapshots?.getCurrentTurnSnapshot();
        if (snapshot && (snapshot.seq === null
          ? snapshot.localId !== null && message.messageIds.includes(snapshot.localId)
          : withdrawnSequences.includes(snapshot.seq))) {
          snapshots?.clearSnapshot({ turnToken: snapshot.turnToken, reason: 'clear' });
        }
      }
      if (projectionTurnId && projectionResult?.projected && projectionResult.terminalSourceMessage) {
        readTurnTranscriptState(projectionTurnId).terminalSourceMessage = projectionResult.terminalSourceMessage;
      }
      try {
        await observeAgentStreamTokenEvent({
          event: message,
          agentId: params.policyAgentId,
          observeAgentStreamToken,
          uiLogPrefix: params.config.uiLogPrefix,
        });
        // Accepted failures are projected with their enriched lifecycle issue
        // at terminal mutation admission. Input rejections have no accepted turn.
        if (message.kind !== 'turn-failed' || !projectionTurnId) await runtimeFailureTranscriptProjector(message);
      } catch (error) {
        transcriptProjectionError ??= error;
      }
      if (
        projectionTurnId
        && (message.kind === 'turn-complete' || message.kind === 'turn-failed'
          || message.kind === 'turn-cancelled')
      ) {
        const state = readTurnTranscriptState(projectionTurnId);
        if (message.kind === 'turn-complete' && state.assistantTextRows.size > 0
          && state.assistantMessageSeqs.size === 0 && !homeRefused && !params.session.isTranscriptKeptOutsideHome?.()) {
          transcriptProjectionError ??= new RuntimeTranscriptRequiredAdmissionError('delivery_not_confirmed', message.kind);
        }
      }
      if (
        readyCapture && readyCapture.context === undefined
        && (message.kind === 'turn-complete' || message.kind === 'turn-failed'
          || message.kind === 'turn-cancelled')
      ) {
        // The ordered terminal projection has flushed this host turn's text.
        // Capture it before a successor can update the Session snapshot.
        readyCapture.context = {
          assistantPreviewText: transcriptProjectionError ? null : params.session.getTurnAssistantTextSnapshotStore?.()
            ?.getCurrentTurnSnapshot({ turnToken: readyCapture.snapshotScope?.turnToken ?? null })?.normalizedText ?? null,
          ...(!transcriptProjectionError && message.kind === 'turn-complete'
            && questionWaitTurnId !== message.turnId && projectionResult?.projected ? {
              completedTurn: { turnId: message.turnId,
                ...(projectionResult.terminalSourceMessage ? { original: projectionResult.terminalSourceMessage } : {}),
              },
            } : {}),
        };
      }
      if (transcriptProjectionError) {
        throw transcriptProjectionError;
      }
    })();
    const loggedTranscriptProjection = transcriptProjection.then(
      () => undefined,
      (error) => {
        if (
          projectionTurnId
          && error instanceof RuntimeTranscriptRequiredAdmissionError
        ) {
          readTurnTranscriptState(projectionTurnId).failure = error;
        }
        const causeDiagnostic = error instanceof RuntimeTranscriptRequiredAdmissionError && error.cause !== undefined
          ? {
            ...readUnexpectedActionErrorDiagnosticV1(error.cause),
            ...projectActionFailureCauseV1(error.cause, undefined, { allowUnknownErrorCode: false }),
          }
          : null;
        const originalCauseDiagnostic = error instanceof RuntimeTranscriptRequiredAdmissionError && error.cause instanceof Error
          ? readUnexpectedActionErrorDiagnosticV1(error.cause.cause)
          : null;
        logger.debug(
          error instanceof RuntimeTranscriptRequiredAdmissionError
            ? `${params.config.uiLogPrefix} Required runtime transcript admission failed`
            : `${params.config.uiLogPrefix} Runtime transcript projection failed (non-fatal)`,
          {
            error: error instanceof RuntimeTranscriptRequiredAdmissionError
              ? error.code
              : 'runtime_transcript_projection_failed',
            eventKind: message.kind,
            ...(error instanceof RuntimeTranscriptRequiredAdmissionError
              ? { reason: error.reason }
              : {}),
            ...(message.kind === 'transcript-message-committed' ? { role: message.role } : {}),
            ...(causeDiagnostic ? {
              causeErrorClass: causeDiagnostic.errorClass,
              causeErrorCode: causeDiagnostic.errorCode,
              causeStackFrames: [...(originalCauseDiagnostic?.stackFrames ?? []), ...causeDiagnostic.stackFrames],
            } : {}),
          },
        );
      },
    );
    void loggedTranscriptProjection;
    trackRuntimeTranscriptProjection(transcriptProjection, ++runtimeTranscriptEventNumber);
    runtimeTranscriptProjectionSerial = transcriptProjection.then(
      () => undefined,
      () => undefined,
    );
    let failureLineWritten: Promise<void> | null = null;
    if (message.kind === 'turn-complete' || message.kind === 'turn-failed' || message.kind === 'turn-cancelled') {
      const state = readTurnTranscriptState(message.turnId);
      state.endEventNumber = runtimeTranscriptEventNumber;
      if (message.kind === 'turn-failed') {
        state.failureEvent = message;
        failureLineWritten = new Promise(resolve => { state.releaseNextTurnRows = resolve; });
      }
    }
    sessionTurnLifecycle.observeRuntimeEvent(message);
    if (failureLineWritten) {
      // A turn's failure line stands before every row of the next one. A turn whose end writes no line
      // (never accepted, or the write failed) holds nothing back once that end is settled.
      const settled = Promise.race([failureLineWritten, sessionTurnLifecycle.drainHomeLifecycle()]);
      runtimeTranscriptProjectionSerial = runtimeTranscriptProjectionSerial.then(() => settled);
    }
    setThinkingState(sessionTurnLifecycle.hasActiveTurn());
    const observation = mapRuntimeMessageToTerminalLifecycleObservation({
      agentId: params.policyAgentId,
      message,
    });
    if (observation) {
      terminalTurnStateMachine.observe(observation);
    }
    if (message.kind === 'runtime-ended') {
      runtimeEndedWithoutCleanExit = true;
      if (message.cause === 'processExited' && hasExitingHeldSessionTranscript()) {
        // Transcript replay and terminal turn publication still need the
        // Session transport and its current cancellation scope.
        void drainRuntimeTranscriptProjections().then(() => requestRuntimeEndedTermination());
      } else {
        requestRuntimeEndedTermination();
      }
    }
  };
  let unsubscribeRuntimeEvents = (): void => undefined;
  const subscribeRuntimeEventsRequired = (): void => {
    let unsubscribe: unknown;
    try {
      hookRuntimeForCallbacks.setOnRollbackBoundary?.(
        (input) => sessionTurnLifecycle.observeRollbackBoundary(input),
        async () => {
          await sessionTurnLifecycle.drainHomeLifecycle();
          await drainRuntimeTranscriptProjections();
          // Cancellation exposes terminal status before its separately appended anchors.
          await params.session.flushDurableMutationDelivery();
        },
      );
      unsubscribe = runtimeForPromptLoop.subscribeRuntimeEvents(observeRuntimeLifecycleMessage);
    } catch {
      throw new RuntimeEventSubscriptionRequiredError('subscription_failed');
    }
    if (typeof unsubscribe !== 'function') {
      throw new RuntimeEventSubscriptionRequiredError('invalid_unsubscribe');
    }
    unsubscribeRuntimeEvents = () => {
      hookRuntimeForCallbacks.setOnRollbackBoundary?.(null);
      unsubscribe();
    };
  };
  let runtimeEventsUnsubscribed = false;
  const unsubscribeRuntimeEventsOnce = (): void => {
    if (runtimeEventsUnsubscribed) return;
    runtimeEventsUnsubscribed = true;
    retireHelperQuiet(helperQuiet);
    sessionTurnLifecycle.dispose();
    unsubscribeRuntimeEvents();
  };
  const runtimeOverrideTarget: RuntimeOverrideTarget = createRuntimeOverrideTarget({
    runtime: runtimeForPromptLoop,
    transitionModelSelection: params.transitionModelSelection,
  });
  const resolveFreshSessionSystemPrompt = params.resolveFreshSessionSystemPrompt
    ?? createSessionPromptPlanResolver({
      opts: params.opts, session: params.session, agentId: params.policyAgentId,
      agentCatalog: params.agentCatalogEntry,
      machineId: params.machineId, directory: params.runtimeDirectory,
      memoryRecallGuidanceEnabled: params.memoryRecallGuidanceEnabled,
      readNativeSessionId: () => runtimeForPromptLoop.readSessionIdentity().sessionId,
      resolveRoleContext: params.resolveSessionRolePromptContext,
      daemonBridge: daemonTurnContributionsBridge,
    });
  const runtimeForInFlightSteer: { current: RuntimeTurnOperations | null } = { current: runtimeForPromptLoop };
  let shouldExit = false;
  let requesterAccessLost = false;
  // Ends intake; the admitted turn keeps its own lifetime.
  const endAfterCurrentTurn = (): void => {
    requesterAccessLost = true;
    shouldExit = true;
    params.permissionModeState.messageQueue.close();
  };
  // The next start of the Session gets the sign-ins it was lent anew; this process keeps the ones it started with.
  const lentAccessEndsAtMs = Number(environment[HAPPIER_CONNECTED_SERVICE_ACCESS_ENDS_AT_MS_ENV_KEY]);
  let lentAccessTimer: NodeJS.Timeout | undefined;
  const awaitLentAccessEnd = (): void => {
    const remainingMs = lentAccessEndsAtMs - Date.now();
    if (remainingMs <= 0) return endAfterCurrentTurn();
    lentAccessTimer = setTimeout(awaitLentAccessEnd, Math.min(2_147_483_647, remainingMs));
  };
  if (lentAccessEndsAtMs) awaitLentAccessEnd();
  // This process keeps the sign-in it started with, so a refusal is final here; the next start brings the present one.
  const onHomeRefused = (): void => {
    homeRefused = true;
    // A program somebody has open in their terminal stays with them.
    if (params.opts.startedBy !== 'terminal') endAfterCurrentTurn();
  };
  const unsubscribeHomeConnection = params.session.subscribeToSessionConnectionState?.(state => {
    if (state.phase === 'auth_failed') onHomeRefused();
  });
  let abortController = new AbortController();
  let cleanupPromise: Promise<void> | null = null;
  let runnerTerminationWork: Promise<void> | null = null;
  let runtimeDisposeReason: RuntimeTurnDisposeReason = 'runtime_recovery';
  let runtimeDisposePromise: Promise<void> | null = null;
  const disposeRuntimeOnce = (reason: RuntimeTurnDisposeReason, endOpenRuns = false): Promise<void> => {
    runtimeDisposePromise ??= (async () => {
      // Physical runner retirement owns every child Run in this generation.
      // Start child cleanup before native or transport cleanup can suspend it.
      // A mode handoff/recovery retains the Session's independent child work.
      const outcomes = await Promise.allSettled([
        ...(reason === 'host_shutdown' || reason === 'session_closed'
          ? [Promise.resolve().then(() => endOpenRuns ? params.session.disposeExecutionRuns('session_closed', true) : params.session.disposeExecutionRuns(reason))]
          : []),
        Promise.resolve().then(() => runtimeForPromptLoop.resetOrDisposeRuntime(reason)),
      ]);
      const failure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      if (failure) throw failure.reason;
    })().catch((error: unknown) => {
      runtimeDisposePromise = null;
      throw error;
    });
    return runtimeDisposePromise;
  };
  let startupCoordinatorStarted = false;

  const startStartupCoordinator = async (): Promise<void> => {
    if (startupCoordinatorStarted) return;
    if (!params.startupCoordinator?.start) return;
    startupCoordinatorStarted = true;
    await params.startupCoordinator.start();
  };

  type RetirementStopIntent = 'person' | 'other' | false | undefined;
  const readRetirementStopIntent = async (): Promise<RetirementStopIntent> => {
    try {
      // Daemon Stop commits intent before signalling, but the socket projection can lag.
      await params.session.refreshSessionSnapshotFromServerRequired({ reason: 'explicit-drain', afterCurrentRead: true });
      const stop = readSessionExplicitStopV1FromMetadata(params.session.getMetadataSnapshot());
      return projectPersonExplicitStopAtMs(stop) === undefined ? false : 'person';
    } catch {
      logger.infoFile(`${params.config.uiLogPrefix} Stop intent unavailable during runtime retirement; preserving questions`, {
        error: 'retirement_stop_intent_unavailable',
      });
      return undefined;
    }
  };

  const cancelCurrentTurn = (
    permissionScope: 'foreground' | 'session', reason: RuntimeTurnCancelReason, replacementInputIds?: readonly string[],
    stopIntent: Promise<RetirementStopIntent> = permissionScope === 'foreground'
      ? Promise.resolve('other') : readRetirementStopIntent(),
    abortReason?: ForegroundInputStop,
  ) => {
    logger.debug(`${params.config.uiLogPrefix} Abort requested`);
    resetAssistantTextSnapshotTurnScope(params.session, 'abort');
    abortController.abort(abortReason);
    abortController = new AbortController();
    // Permission withdrawal may await Home persistence. Native cancellation
    // must propagate while that independent write is still pending.
    const permissions = (async () => {
      try {
        const intent = await stopIntent;
        await params.permissionHandler.reset(intent
          ? { scope: 'foreground', ...(intent === 'person' ? { stoppedByPerson: true } : {}) }
          : undefined);
      } catch {
        logger.infoFile(`${params.config.uiLogPrefix} Permission reset failed during Stop; continuing runtime cancellation`, {
          error: 'permission_reset_failed',
        });
      }
    })();
    const completed = Promise.all([
      permissions,
      (async () => {
        try {
          return await runtimeForPromptLoop.cancelTurn(reason);
        } catch (error) {
          let errorCode = 'runtime_cancel_failed';
          try {
            errorCode = readRpcErrorCode(error) || errorCode;
          } catch { /* An exception with hostile accessors is an untyped failure. */ }
          logger.infoFile(`${params.config.uiLogPrefix} Failed to cancel current operation`, {
            error: errorCode,
          });
          const diagnostic = readStopAndSendRefusal(error);
          if (diagnostic) {
            const [firstInputId, ...laterInputIds] = replacementInputIds ?? [];
            if (firstInputId !== undefined) {
              void runtimeFailureTranscriptProjector({ kind: 'input-rejected', sessionId: params.session.sessionId,
                inputIds: [firstInputId, ...laterInputIds], emittedAtMs: Date.now(), diagnostic, retryable: false })?.catch(() => {
                logger.infoFile(`${params.config.uiLogPrefix} Failed to record the reason Stop and send was refused`);
              });
            }
            const status = isRecord(error) && isRecord(error.details) ? error.details.httpStatus : null;
            const cause = readActionFailureCauseV1({
              phase: SESSION_TURN_CANCEL_ACTION_ID_V1,
              errorClass: typeof status === 'number' ? 'HttpStatusError' : 'Error',
              errorCode,
              nativeErrorCode: diagnostic.code,
              httpStatus: status,
            });
            throw new RpcError(diagnostic.details.failureCause.providerErrorMessage, errorCode, cause);
          }
          throw new RpcError('The active turn could not be interrupted', errorCode);
        }
      })(),
    ]).then(([, outcome]) => outcome);
    return { permissions, completed };
  };
  const planContinuationInputIdPrefix = 'plan-continuation:';
  applyRunnerMcpSessionContext(params.session, {
    prepareSessionPlanContinuation() {
      const turnId = activeRuntimeTranscriptTurnId;
      if (!turnId || shouldExit || runtimeForPromptLoop.explicitTurnCancellationSupported === false) return;
      const witness = hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.();
      const actionRequestAttributionV1 = readClosingRowRequester(turnId) ?? witness?.actionRequestAttributionV1;
      const causalPermissionAuthority = witness?.causalPermissionAuthority;
      const permissionMode = params.permissionModeState.getCurrentPermissionMode() ?? params.opts.permissionMode ?? 'default';
      return () => {
        if (shouldExit || activeRuntimeTranscriptTurnId !== turnId || wasTurnStoppedByPerson(turnId)) return;
        const { completed } = cancelCurrentTurn('foreground', 'runtimeRecovery');
        // A Stop can arrive after the cancelled turn exits but before its recovery finishes.
        const continuationSignal = abortController.signal;
        void completed.then(() => {
          if (shouldExit || continuationSignal.aborted || wasTurnStoppedByPerson(turnId)
            || (activeRuntimeTranscriptTurnId !== null && activeRuntimeTranscriptTurnId !== turnId)
            || resolveSessionModeKind(params.session.getMetadataSnapshot()) !== 'plan') return;
          params.permissionModeState.messageQueue.pushIsolate({
            text: 'Continue the previous request in Plan mode. Show the plan and wait for the person before implementing it.',
            localId: `${planContinuationInputIdPrefix}${randomUUID()}`,
            nobodyTyped: true,
            ...(witness?.workStartPlanModeUpdatedAt !== undefined
              ? { workStartPlanModeUpdatedAt: witness.workStartPlanModeUpdatedAt } : {}),
            ...(witness?.workStartPreferencesV1 ? { workStartPreferencesV1: witness.workStartPreferencesV1 } : {}),
            ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
            ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
          }, {
            permissionMode, suppressUserEcho: true, providerPromptAlreadyResolved: true,
            ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
          });
        }).catch(() => logger.infoFile('[session-turn] Plan continuation could not interrupt the current turn'));
      };
    },
  });
  const captureWaitedWorkForStop = (turnId: string | null | undefined) => {
    if (turnId == null) return undefined;
    // Initiate the authenticated Stop before interrupting the lead and its tool transports.
    params.session.stopSessionReplyWaits?.(turnId);
    const witness = hookRuntimeForCallbacks.readActiveTurnAdmissionWitness?.();
    if (!witness || witness.turnId !== turnId) return undefined;
    const source = readTurnSourceInput(witness);
    const requestLocalId = source.requestLocalId ?? source.sourceInputId;
    return requestLocalId ? params.session.captureExclusivelyWaitedRuns?.(requestLocalId) : undefined;
  };
  const handleAbort = async (replacementInputIds?: readonly string[], stoppedByPerson = replacementInputIds === undefined) => {
    const stoppedTurnId = activeRuntimeTranscriptTurnId;
    const stoppedAt = Date.now();
    const stopWaitedRuns = stoppedByPerson ? captureWaitedWorkForStop(stoppedTurnId) : undefined;
    if (stoppedTurnId) requestedStop = { turnId: stoppedTurnId, byPerson: stoppedByPerson || wasTurnStoppedByPerson(stoppedTurnId) };
    params.permissionModeState.messageQueue.discardMatching((prompt, mode) =>
      mode.providerPromptAlreadyResolved === true && prompt.localId?.startsWith(planContinuationInputIdPrefix) === true);
    const stopsUsageLimitWait = replacementInputIds === undefined && Boolean(
      readSessionUsageLimitWaitFromMetadata(params.session.getMetadataSnapshot()),
    );
    const notifiesDaemon = params.opts.startedBy === 'daemon' && (stoppedByPerson || stopsUsageLimitWait);
    const stopNote = notifiesDaemon ? (async () => {
      try {
        const result = await notifyDaemonConnectedServiceTurnLifecycleFn({
          sessionId: params.session.sessionId,
          event: 'foreground_stop_requested',
        });
        if (!('status' in result) || result.status !== 'foreground_stop_recorded') {
          logger.warn('[connected-services] Daemon could not record the foreground Stop');
          return false;
        }
        return result.settleUsageLimitWait === true;
      } catch {
        logger.warn('[connected-services] Daemon could not record the foreground Stop');
        return false;
      }
    })() : undefined;
    const admission = inputConsumer.readProviderInputAdmission();
    // A published refusal may have already retired the local Turn. Its input hold
    // still belongs to this Stop until Home has settled the unread queue.
    const pendingStop = stoppedByPerson && admission.kind === 'action_required' && admission.reason === 'generation_pending'
      ? Promise.withResolvers<void>() : undefined;
    const cancellation = cancelCurrentTurn(
      'foreground', 'user', replacementInputIds, Promise.resolve(stoppedByPerson ? 'person' : 'other'),
      stoppedByPerson && (!stoppedTurnId || pendingStop)
        ? new ForegroundInputStop(!stoppedTurnId, pendingStop?.promise) : undefined,
    ).completed.then(async outcome => {
      if (outcome !== 'runtime_reports_outcome' && stoppedByPerson) {
        await settleExplicitlyStoppedTurn(false, stoppedTurnId);
      }
      return outcome;
    });
    // Home takes custody of the unread queue before releasing the recovery hold.
    // Keep outbox delivery independent of the native Stop acknowledgement.
    void cancellation.then(async outcome => {
      if (outcome === 'runtime_reports_outcome' && !pendingStop) return;
      const settleUsageLimitWait = stopNote && ((await stopNote) || stopsUsageLimitWait);
      if (!settleUsageLimitWait && !pendingStop) {
        await params.session.settleExplicitStopTurn(stoppedTurnId, stoppedAt);
        return;
      }
      await params.session.settleExplicitStopTurn(stoppedTurnId, stoppedAt, { awaitDelivery: true });
      if (!settleUsageLimitWait) return;
      const result = await notifyDaemonConnectedServiceTurnLifecycleFn({
        sessionId: params.session.sessionId,
        event: 'foreground_stop_settled',
        stopRequestedAtMs: stoppedAt,
      });
      if (!('status' in result) || result.status !== 'foreground_stop_recorded') {
        logger.warn('[connected-services] Daemon could not clear the settled foreground Stop wait');
      }
    }, () => undefined).catch(() => logger.warn('[session] Could not finish foreground Stop publication'))
      .finally(pendingStop?.resolve);
    const [result] = await Promise.allSettled([cancellation, stopNote]);
    if (result.status === 'rejected') throw result.reason;
    return stopWaitedRuns?.();
  };
  const settleExplicitlyStoppedTurn = async (
    runtimeReleased: boolean,
    turnId = activeRuntimeTranscriptTurnId,
  ): Promise<void> => {
    if (!turnId || turnId !== activeRuntimeTranscriptTurnId || !sessionTurnLifecycle.hasActiveTurn()
      || runtimeTranscriptStateByTurnId.get(turnId)?.endEventNumber !== undefined) return;
    if (runtimeReleased && runtimeForPromptLoop.explicitTurnCancellationSupported === false) {
      // Best effort: the Session's own close delivers what it still can.
      const { providerName } = params.config;
      const localId = `${turnId}:disconnected`;
      void Promise.resolve().then(() => params.session.enqueueAgentMessageCommitted?.(runtimeTranscriptProvider, {
        type: 'message',
        message: formatCloudTurnDisconnectNotice(providerName),
      }, { localId, provenance: { kind: 'non_dependent', source: 'background' } })).catch(() => {
        logger.debug(`${params.config.uiLogPrefix} The line about the running turn was not written`);
      });
    }
    // An explicit Stop settles the Session's transcript after native cleanup
    // is attempted. The daemon separately reports whether processes survived.
    observeRuntimeLifecycleMessage({
      sequence: 0,
      sessionId: params.session.sessionId,
      emittedAtMs: Date.now(),
      kind: 'turn-cancelled',
      turnId,
      cause: wasTurnStoppedByPerson(turnId) ? 'user' : 'providerCancelled',
    });
    await drainRuntimeTranscriptProjections();
    await sessionTurnLifecycle.drainHomeLifecycle();
  };
  params.setAbortRequestedCallback(async (...args) => {
    await handleAbort(...args);
  }, () => abortController.signal);
  let inkInstance: ReturnType<typeof render> | null = null;
  let staticControl: RemoteModeStaticControl | null = null;
  let terminalDisplayRequested = false;
  let terminalDisplayMount: Promise<void> | null = null;
  const requestTerminalExit = async (): Promise<void> => {
    terminationHandlers.requestTermination({
      kind: 'signal',
      signal: 'SIGINT',
    });
    await terminationHandlers.whenTerminated;
  };
  const mountTerminalDisplay = async (): Promise<void> => {
    if (!hasTTY || shouldExit || inkInstance || staticControl) return;
    terminalDisplayRequested = true;
    const startingMode = resolvedStartingMode;
    const shouldMountRemoteOnlyTerminalDisplay =
      startingMode.kind === 'remote-only' && remoteControlSurface !== 'none';
    if (!shouldMountRemoteOnlyTerminalDisplay && remoteControlSurface === 'static') {
      staticControl = startRemoteModeStaticControlFn({
        providerName: params.config.providerName,
        stdin: process.stdin,
        stdout: process.stdout,
        allowSwitchToTerminal: false,
        onExit: requestTerminalExit,
      });
      return;
    }
    if (!shouldMountRemoteOnlyTerminalDisplay && remoteControlSurface !== 'ink') return;
    terminalDisplayMount ??= (async () => {
      // The catalog/daemon can construct plans without initializing the TUI.
      // Only this existing Ink-render branch owns loading its complete subtree.
      const displayProps = {
        messageBuffer: params.messageBuffer,
        logPath: environment.DEBUG ? logger.getLogPath() : undefined,
        onExit: requestTerminalExit,
      };
      const reactModule = import('react').then(module => ({ ...module.default, ...module }));
      const displayElement = shouldMountRemoteOnlyTerminalDisplay
        ? Promise.all([
            reactModule,
            params.deps.remoteOnlyTerminalDisplayComponent
              ? Promise.resolve(params.deps.remoteOnlyTerminalDisplayComponent)
              : import('./display/remoteOnlyTerminal').then(module => module.RemoteOnlyTerminalDisplay),
          ]).then(([React, Display]) => React.createElement(Display, {
            ...displayProps,
            backendDisplayName: params.config.backendDisplayName,
            requestedMode: startingMode.requestedMode,
          }))
        : Promise.all([reactModule, params.config.loadTerminalDisplay()])
          .then(([React, Display]) => React.createElement(Display, displayProps));
      const [{ render }, element] = await Promise.all([import('ink'), displayElement]);
      // An attach/unmount or termination can retire this request while its
      // module loads. Do not clear or redraw the newly owned terminal then.
      if (!terminalDisplayRequested || shouldExit) return;
      console.clear();
      inkInstance = (params.deps.renderFn ?? render)(element, { exitOnCtrlC: false, patchConsole: false });
    })().catch((error: unknown) => {
      // The display only follows the Session: other devices keep working with it, and a later mount tries again.
      logger.warnLocalFile(`${params.config.uiLogPrefix} Failed to show the terminal display`, error);
      if (terminalDisplayRequested && !shouldExit) {
        process.stdout.write("The terminal display isn't available. The session continues.\n");
      }
    }).finally(() => {
      terminalDisplayMount = null;
    });
    await terminalDisplayMount;
  };
  const unmountTerminalDisplay = async (): Promise<void> => {
    terminalDisplayRequested = false;
    if (staticControl) {
      await staticControl.stop();
      staticControl = null;
    }
    if (!inkInstance) return;
    const display = inkInstance;
    inkInstance = null;
    display.unmount();
    await display.waitUntilExit().catch((error: unknown) => {
      logger.warnLocalFile(`${params.config.uiLogPrefix} Failed to close the terminal display`, error);
    });
    await cleanupStdinAfterInk({ stdin: process.stdin });
  };

  const getKeepAliveMode = (): HostSessionKeepAliveMode =>
    params.config.resolveKeepAliveMode?.()
    ?? (terminalRemoteModeLoop ? activeTerminalRemoteMode : 'remote');
  let lastKeepAliveSentAt = 0;
  let lastKeepAliveSignature: string | null = null;
  let keepAliveStopped = false;
  const stopKeepAlive = (): void => {
    keepAliveStopped = true;
  };
  const publishKeepAlive = (): void => {
    if (keepAliveStopped) return;
    const now = Date.now();
    const mode = getKeepAliveMode() === 'terminal' ? 'local' : 'remote';
    const signature = `${params.session.sessionId}:${params.runtimeState.thinking ? 'thinking' : 'idle'}:${mode}`;
    if (lastKeepAliveSignature === signature && now - lastKeepAliveSentAt < KEEP_ALIVE_DUPLICATE_SUPPRESSION_MS) return;
    params.session.keepAlive(params.runtimeState.thinking, mode);
    lastKeepAliveSignature = signature;
    lastKeepAliveSentAt = now;
  };
  const setThinkingState = (value: boolean): void => {
    const thinking = value || sessionTurnLifecycle.hasActiveTurn();
    if (params.runtimeState.thinking === thinking) return;
    params.runtimeState.thinking = thinking;
    publishKeepAlive();
  };
  publishKeepAlive();

  // Another person's Session without their sign-in: this process holds the Session key only, and of the exit
  // facts just the reason lies under that key. The App reads it once the Session has ended.
  const writeReasonUnderSessionKey = async (reason?: SessionLifecycleStateReason): Promise<void> =>
    await params.session.updateMetadata(({ lifecycleStateReason: _previous, ...metadata }) => ({
      ...metadata, ...(reason ? { lifecycleStateReason: reason } : {}) }));
  if (!params.session.hasOwnerMetadataAuthority() && params.session.getMetadataSnapshot()?.lifecycleStateReason) {
    void writeReasonUnderSessionKey().catch(() => logger.debug('[SESSION] Earlier end reason was not cleared'));
  }
  let closeFailedSession = false;
  const endSessionAfterProcessExit = async (cleanExit: boolean,
    lifecycleStateReason?: SessionLifecycleStateReason): Promise<void> => {
    await runCleanupSteps([async () => {
      if (cleanExit && params.session.hasOwnerMetadataAuthority()) {
        // One exit write; a reason named by the host's own Stop rides on it.
        const lifecycleExit = { stoppedAt: Date.now(), ...(lifecycleStateReason ? { reason: lifecycleStateReason } : {}) };
        await writeSessionOwnerRuntimeFacts({
          session: params.session,
          facts: { lifecycleExit },
          writeLocally: () => params.session.updateMetadataAsCurrentPublisher(metadata =>
            applySessionLifecycleExit(metadata, lifecycleExit)),
          publishToDaemon: params.publishOwnerRuntimeFacts,
        });
      } else if (cleanExit && lifecycleStateReason) {
        await writeReasonUnderSessionKey(lifecycleStateReason);
      }
    },
      // Metadata failure or a superseded publisher must not skip the existing
      // semantic-end/transport cleanup; its own authority checks still apply.
      () => params.session.endSessionAndClose(),
    ]);
  };
  const cleanupOnce = (runtimeRelease?: Promise<void>): Promise<void> => {
    cleanupPromise ??= runCleanupSteps([
      () => unsubscribeHomeConnection?.(),
      () => clearTimeout(lentAccessTimer),
      () => { if (closeFailedSession) params.session.prepareForClose(); },
      unsubscribeRuntimeEventsOnce,
      drainRuntimeTranscriptProjections,
      sessionTurnLifecycle.retireAcceptedLifecyclePublication,
      sessionTurnLifecycle.drainHomeLifecycle,
      () => releaseFinishedObservation?.(),
      async () => {
        if (!closeFailedSession) return;
        // Failed startup/terminal admission still owns an open Session RPC
        // channel. Withdraw controls and settle its callers through normal
        // close before native cleanup can wait on those same observers.
        await runCleanupSteps([
          () => onBeforeSessionClose?.({ session: params.session, runtime: hookRuntimeForCallbacks }),
          () => params.session.close(),
        ]).catch(() => {
          logger.debug(`${params.config.uiLogPrefix} Failed Session close rejected (non-fatal)`, {
            error: 'failed_session_close_failed',
          });
        });
      },
      () => params.config.lifecycleHooks?.onBeforeDispose?.({ session: params.session, runtime: hookRuntimeForCallbacks }),
      () => cleanupBackendRunResourcesFn({
        stopKeepAlive,
        reconnectionHandle: params.reconnectionHandle,
        stopMcpServer: () => params.happyMcpServerStop(),
        resetRuntime: () => runtimeRelease ?? disposeRuntimeOnce(runtimeDisposeReason),
        unmountUi: unmountTerminalDisplay,
      }),
      () => params.startupCoordinator?.cleanup?.(),
      () => params.config.onDispose?.({ session: params.session, runtime: hookRuntimeForCallbacks }),
    ]);
    return cleanupPromise;
  };

  const terminationHandlers = registerRunnerTerminationHandlersFn({
    process,
    exit: (code) => process.exit(code),
    ...(params.config.processLifecycleOwnership
      ? { processLifecycleOwnership: params.config.processLifecycleOwnership }
      : {}),
    sessionExitReport: { sessionId: params.session.sessionId },
    ...(params.opts.startedBy !== 'terminal' ? { onInstalledAccountAccessLost: onHomeRefused } : {}),
    readObservedProviderSessionId: () => {
      try {
        return readNonBlankOpaqueIdentifier(runtimeForPromptLoop.readSessionIdentity().sessionId) ?? undefined;
      } catch {
        // The Agent may already have lost its runtime when the host retires it.
        return undefined;
      }
    },
    onTerminate: (event, outcome) => {
      const cleanProcessExit = outcome.exitCode === 0 && !runtimeEndedWithoutCleanExit;
      const work = (() => {
        const stoppedTurnId = activeRuntimeTranscriptTurnId;
        const stoppedByPerson = event.kind === 'signal'
          && (event.stoppedByPerson || params.session.wasStoppedByPerson?.()
            || (event.signal === 'SIGINT' && (params.opts.startedBy === 'terminal' || hasTTY)));
        const endOpenRuns = event.kind === 'signal' && (event.endOpenRuns || params.session.shouldEndOpenRunsOnStop?.());
        runtimeDisposeReason = stoppedByPerson ? 'session_closed' : resolveRunnerRuntimeDisposalReason(event);
        const stoppedAt = Date.now();
        const stopWaitedRuns = stoppedByPerson ? captureWaitedWorkForStop(stoppedTurnId) : undefined;
        if (stoppedTurnId) requestedStop = { turnId: stoppedTurnId, byPerson: stoppedByPerson || wasTurnStoppedByPerson(stoppedTurnId) };
        shouldExit = true;
        const stopIntent = stoppedByPerson || (event.kind === 'killSession' && event.stoppedByPerson)
          ? Promise.resolve('person' as const)
          : event.kind === 'killSession' ? Promise.resolve('other' as const) : readRetirementStopIntent();
        const resolveTurnStopAuthor = stoppedTurnId && !wasTurnStoppedByPerson(stoppedTurnId) && event.kind === 'signal'
          ? async () => {
            if (await stopIntent === 'person') requestedStop = { turnId: stoppedTurnId, byPerson: true };
          }
          : undefined;
        const hostStopping = event.kind === 'signal' && (event.hostStopping || params.session.isHostStopping?.());
        const readReplacement = event.kind === 'signal' && event.signal === 'SIGTERM' && !stoppedByPerson && !hostStopping
          ? params.readConnectedServiceReplacement : undefined;
        let permissionRetirement = Promise.resolve();
        let runtimeRelease: Promise<void> | undefined;
        return runCleanupSteps([
          () => abortAndDisposeRunnerRuntime({
            retireUndispatchedInput: () => params.session.retireUndispatchedProviderInput(readReplacement
              ? async signal => (await stopIntent) === false && await readReplacement(signal)
              : undefined),
            beforeDisposal: resolveTurnStopAuthor || readReplacement ? async () => {
              // Native cancellation and disposal can both publish the exact turn's outcome.
              await resolveTurnStopAuthor?.();
              if (!readReplacement || (await stopIntent) !== false || !await readReplacement(undefined, 'agent_exit_required')) return;
              // Keep the Agent transcript reader and Home settlement alive
              // until the terminal owner confirms exit. Unconfirmed exit keeps
              // the existing custody question during disposal.
              try {
                if (await getAgentTerminalSessionManager().exitHeldAgentForReplacement(params.session.sessionId)) {
                  await params.session.waitForConnectedProviderInputSettlements();
                }
              } catch {
                logger.warn('[session] Could not confirm the held Agent exited before Session retirement');
              }
            } : undefined,
            // Physical retirement keeps durable questions for the replacement
            // runner. Only explicit Stop withdraws them at the foreground owner.
            abortActiveTurn: async () => {
              if (hostStopping && !stoppedByPerson && !await stopIntent && stoppedTurnId && !wasTurnStoppedByPerson(stoppedTurnId)
                && sessionTurnLifecycle.hasActiveTurn(stoppedTurnId)
                && runtimeTranscriptStateByTurnId.get(stoppedTurnId)?.endEventNumber === undefined) {
                // Settle the interrupted turn before native cancellation can report an outcome.
                observeRuntimeLifecycleMessage({
                  kind: 'turn-failed', sequence: 0, sessionId: params.session.sessionId,
                  turnId: stoppedTurnId, emittedAtMs: stoppedAt,
                  diagnostic: {
                    code: SESSION_HOST_LOST_TURN_ISSUE_CODE, severity: 'error',
                    details: { v: 1, source: 'stream_error', occurredAt: stoppedAt },
                  },
                });
              }
              const cancellation = event.kind === 'killSession'
                ? cancelCurrentTurn('foreground', 'sessionDispose', undefined, stopIntent)
                : cancelCurrentTurn(stoppedByPerson ? 'foreground' : 'session', 'hostShutdown', undefined, stopIntent);
              permissionRetirement = cancellation.permissions;
              await cancellation.completed;
              stopWaitedRuns?.();
            },
            disposeRuntime: reason => {
              runtimeRelease = disposeRuntimeOnce(reason, endOpenRuns);
              return runtimeRelease;
            },
            reason: runtimeDisposeReason,
          }),
          // Native disposal stays independent of provider cancellation. Keep
          // the transport alive until request retirement has read Stop intent.
          () => permissionRetirement,
          async () => {
            if (!await stopIntent && (!stoppedTurnId || !wasTurnStoppedByPerson(stoppedTurnId))) return;
            const runtimeReleased = await runtimeRelease?.then(() => true, () => false) ?? false;
            await settleExplicitlyStoppedTurn(runtimeReleased, stoppedTurnId);
          },
          async () => {
            const shouldSettleStop = await stopIntent;
            params.session.prepareForClose();
            if (!shouldSettleStop) return;
            await params.session.settleExplicitStopTurn(stoppedTurnId, stoppedAt).catch(() => {
              logger.warn('[session] Could not publish the stopped turn before Session close');
            });
          },
          unsubscribeRuntimeEventsOnce,
          drainRuntimeTranscriptProjections,
          sessionTurnLifecycle.retireAcceptedLifecyclePublication,
          sessionTurnLifecycle.drainHomeLifecycle,
          () => onBeforeSessionClose?.({
            session: params.session,
            runtime: hookRuntimeForCallbacks,
          }),
          // Termination ends the runtime, never the Happy session's lifecycle intent:
          // the session becomes inactive and stays resumable. Archiving is a separate
          // user-intent action owned by the session archive service.
          () => endSessionAfterProcessExit(cleanProcessExit, event.kind === 'signal'
            ? event.lifecycleStateReason ?? params.session.getStopReason?.() ?? undefined : undefined),
          () => cleanupOnce(runtimeRelease),
        ]);
      })();
      runnerTerminationWork = work.then(
        () => undefined,
        () => undefined,
      );
      return work;
    },
  });
  requestRuntimeEndedTermination = () => {
    terminationHandlers.requestTermination({ kind: 'exit', code: 0 });
  };

  params.session.rpcHandlerManager.registerHandler('abort', async (_request, context) => {
    if (runtimeForPromptLoop.explicitTurnCancellationSupported === false) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.turn.cancel' };
    }
    const stoppedByPerson = context?.callerAuthority === 'present_user';
    const turnId = activeRuntimeTranscriptTurnId;
    const stoppingRunIds = await handleAbort(undefined, stoppedByPerson);
    if (!stoppedByPerson || !turnId) return undefined;

    const workingRuns = params.session.readActiveExecutionRunCount?.(stoppingRunIds);
    const workingSessions = await params.session.readWorkingManagedSessionCount?.(context?.signal).catch(() => {
      logger.debug('[session] Could not read the managed Session count after Stop');
      return undefined;
    });
    if (workingRuns === undefined && workingSessions == null) return { requested: true };
    return { requested: true, continuingHelperCount: (workingRuns ?? 0) + (workingSessions ?? 0) };
  });
  params.session.rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.SESSION_COMPACT, async (request: unknown) => {
    const { instructions } = SessionCompactRequestV1Schema.parse(request);
    return params.permissionModeState.manualCompaction.enqueue({
      text: instructions === undefined ? '/compact' : `/compact ${instructions}`,
      localId: null,
    }, {
      permissionMode: params.permissionModeState.getCurrentPermissionMode() ?? params.opts.permissionMode ?? 'default',
      suppressUserEcho: true,
    });
  });
  const initiateRuntimeStop = async (stoppedByPerson = false) => {
    logger.debug(`${params.config.uiLogPrefix} Kill session requested`);
    const stoppedTurnId = activeRuntimeTranscriptTurnId;
    if (stoppedTurnId) requestedStop = { turnId: stoppedTurnId, byPerson: stoppedByPerson || wasTurnStoppedByPerson(stoppedTurnId) };
    await requestExplicitRunnerStop({
      retireUndispatchedInput: () => params.session.retireUndispatchedProviderInput(),
      abortActiveTurn: async () => {
        await cancelCurrentTurn('foreground', 'sessionDispose', undefined, Promise.resolve(stoppedByPerson ? 'person' : 'other')).completed;
      },
      disposeRuntime: disposeRuntimeOnce,
      requestTermination: terminationHandlers.requestTermination,
      stoppedByPerson,
    });
  };
  params.config.onRuntimeStopReady?.(async () => {
    await initiateRuntimeStop();
    await terminationHandlers.whenTerminated;
  });
  registerKillSessionHandlerFn(params.session.rpcHandlerManager, context => initiateRuntimeStop(context?.callerAuthority === 'present_user'));

  try {
    if (!shouldExit) {
      // Preparing native presentation can start a resumed provider turn.
      // Its start and completion must reach the same lifecycle as queued input.
      subscribeRuntimeEventsRequired();
      const presentation = params.prepareStartupPresentation ? await params.prepareStartupPresentation() : null;
      if (presentation) {
        terminalRemoteModeLoop = presentation.terminalRemoteModeLoop;
        if (presentation.ownsCurrentTerminalDisplay) shouldRenderTerminalDisplay = false;
      }
    }
    resolvedStartingMode = readStartingMode();
    activeTerminalRemoteMode = resolvedStartingMode.kind === 'switching' ? resolvedStartingMode.startingMode : 'remote';
    params.config.onTerminalDisplayControllerReady?.({
      mount: mountTerminalDisplay,
      unmount: unmountTerminalDisplay,
      isMounted: () => inkInstance !== null || staticControl !== null,
    });
    if (!shouldExit) {
      // An Agent that opens its own screen here never shows the following view first.
      const opensAgentScreen = terminalRemoteModeLoop?.ownsCurrentTerminalDisplay === true
        && activeTerminalRemoteMode === 'terminal';
      if (hasTTY && shouldRenderTerminalDisplay && !opensAgentScreen) await mountTerminalDisplay();
      if (!shouldExit) {
        await startStartupCoordinator();
      }
    }
  } catch (error) {
    closeFailedSession = true;
    await runCleanupSteps([
      () => terminationHandlers.dispose(),
      () => {
        shouldExit = true;
        abortController.abort();
      },
      () => cleanupOnce(),
    ]).catch((cleanupError: unknown) => {
      logger.warn(`${params.config.uiLogPrefix} Session teardown failed after startup failure`,
        readUnexpectedActionErrorDiagnosticV1(cleanupError));
    });
    throw error;
  }

  // Opaque Agent identity: presence gates the strict-resume path below, and
  // the value itself reaches the prompt loop byte for byte.
  const initialResumeId = readNonBlankOpaqueIdentifier(params.initialResumeId) ?? '';
  const resolvePendingCountForHandoff = async (): Promise<number> => {
    const pendingQueueState = params.session.getPendingQueueState?.();
    if (pendingQueueState?.known) {
      return Math.max(0, pendingQueueState.pendingCount);
    }
    if (typeof params.session.shouldAttemptPendingMaterialization === 'function'
      && !params.session.shouldAttemptPendingMaterialization()) {
      return 0;
    }
    return 1;
  };
  const resolveResumeReadiness = (): { ready: boolean; detail?: string } => {
    const adapterReadiness = terminalRemoteModeLoop?.getResumeReadiness?.();
    if (adapterReadiness?.ready) {
      return adapterReadiness;
    }
    try {
      const runtimeIdentity = runtimeForPromptLoop.readSessionIdentity();
      const sessionId = typeof runtimeIdentity.sessionId === 'string' ? runtimeIdentity.sessionId.trim() : '';
      if (sessionId.length > 0 || initialResumeId.length > 0) {
        return { ready: true };
      }
    } catch {
      return adapterReadiness ?? { ready: false, detail: 'runtime_session_identity_unavailable' };
    }
    return adapterReadiness ?? { ready: false, detail: 'missing_runtime_session_identity' };
  };
  const normalizeRemoteHandoffResult = (result: unknown): HostSessionTerminalRemoteHandoffResult => {
    if (result === false) {
      return { ok: false, detail: 'remote_handoff_rejected' };
    }
    if (result && typeof result === 'object') {
      const record = result as Readonly<Record<string, unknown>>;
      if (record.ok === false) {
        return { ok: false, detail: typeof record.code === 'string' ? record.code : 'remote_handoff_rejected' };
      }
      if (record.ok === true) {
        return { ok: true };
      }
    }
    return { ok: true };
  };
  const requestGracefulRemoteHandoff = async (
    reason: HostSessionTerminalRemoteHandoffReason,
  ): Promise<HostSessionTerminalRemoteHandoffResult> => {
    try {
      if (terminalRemoteModeLoop?.requestGracefulRemoteHandoff) {
        return normalizeRemoteHandoffResult(await terminalRemoteModeLoop.requestGracefulRemoteHandoff(reason));
      }
      const result = await params.session.rpcHandlerManager.invokeLocal('switch', { to: 'remote', reason, includeRefusal: true });
      if (result && typeof result === 'object') {
        const record = result as Readonly<Record<string, unknown>>;
        if (typeof record.error === 'string') {
          return { ok: false, detail: 'remote_handoff_rejected' };
        }
      }
      return normalizeRemoteHandoffResult(result);
    } catch {
      logger.debug(`${params.config.uiLogPrefix} Failed to request remote handoff`, {
        error: 'remote_handoff_failed',
        reason,
      });
      return {
        ok: false,
        detail: 'remote_handoff_failed',
      };
    }
  };
  const terminalTopology = terminalRemoteModeLoop?.topology ?? (terminalRemoteModeLoop ? 'exclusive' : null);
  const beforePendingMaterialize = async (): Promise<boolean> => {
    const decision = resolvePendingQueueHandoff({
      currentMode: activeTerminalRemoteMode,
      remoteTurnInFlight: sessionTurnLifecycle.hasActiveTurn(),
      terminalTopology,
      terminalRemoteWritable: terminalRemoteModeLoop?.remoteWritable === true,
      terminalTurnState: terminalTurnStateMachine.getState(),
      pendingCount: await resolvePendingCountForHandoff(),
      resumeReadiness: resolveResumeReadiness(),
      intent: 'queue',
      nowMs: Date.now(),
    });
    if (decision.action.type === 'materialize_remote_pending') return true;
    if (decision.action.type === 'request_graceful_remote_handoff') {
      // Refused while the terminal is still starting: its readiness wakes the message again.
      await requestGracefulRemoteHandoff(decision.action.reason);
      return false;
    }
    if (decision.action.type === 'cancel_terminal_turn_then_handoff') {
      try {
        await runtimeForPromptLoop.cancelTurn();
        terminalTurnStateMachine.observe({
          type: 'turn_aborted',
          agentId: params.policyAgentId,
          reason: decision.action.abortReason,
          detail: decision.action.detail,
          source: 'lifecycle_event',
        });
      } catch {
        return false;
      }
      await requestGracefulRemoteHandoff('switch_now');
      return false;
    }
    return false;
  };
  let terminalRemoteModeLoopFailure: { error: unknown } | undefined;
  let terminalExitCode: number | undefined;
  const terminalRemoteModeLoopPromise = !shouldExit && terminalRemoteModeLoop && resolvedStartingMode.kind === 'switching'
    ? runTerminalRemoteSessionModeLoopFn({
        ...terminalRemoteModeLoop,
        startingMode: resolvedStartingMode.startingMode,
        onBeforeIteration: async (mode) => {
          activeTerminalRemoteMode = mode;
          if (terminalRemoteModeLoop.ownsCurrentTerminalDisplay === true) {
            if (mode === 'terminal') {
              await unmountTerminalDisplay();
            } else {
              await mountTerminalDisplay();
            }
          }
          await terminalRemoteModeLoop.onBeforeIteration?.(mode);
        },
        runTerminal: async (loopParams) => {
          if (shouldExit) return { type: 'exit', code: 0 };
          const result = await terminalRemoteModeLoop.runTerminal(loopParams);
          if (result.type === 'exit') {
            terminalExitCode = result.code;
            terminalTurnStateMachine.observe({
              type: 'process_exited',
              agentId: params.policyAgentId,
              exitCode: result.code,
            });
          } else if (result.followerNotice && hasTTY && !shouldExit) {
            if (remoteControlSurface === 'static') {
              process.stdout.write(`${result.followerNotice}\n`);
            } else if (remoteControlSurface === 'ink') {
              params.messageBuffer.addMessage(result.followerNotice, 'system');
            }
          }
          return result;
        },
        runRemote: async () => {
          if (shouldExit) return 'exit';
          activeTerminalRemoteMode = 'remote';
          // Remote control uses the already-open Agent without a terminal started event.
          endSessionStartHomeWaits();
          return await terminalRemoteModeLoop.runRemote();
        },
        onModeChange: async (mode) => {
          activeTerminalRemoteMode = mode;
          await terminalRemoteModeLoop.onModeChange(mode);
          publishKeepAlive();
          // The pass that asked for the hand-over took nothing; the message still waits.
          if (mode === 'remote') params.session.wakePendingMaterialization?.();
        },
      }).catch((error: unknown) => {
        terminalRemoteModeLoopFailure = { error };
        closeFailedSession = true;
      }).finally(() => {
        shouldExit = true;
        abortController.abort();
      })
    : null;

  let promptLoopFailed = false;
  try {
    await runPermissionModePromptLoopFn({
      providerName: params.config.providerName,
      agentMessageType: params.config.agentMessageType,
      explicitPermissionMode: params.opts.permissionMode,
      session: params.session,
      ...(params.permissionModeState.readConfigurationMetadata
        ? { readConfigurationMetadata: () => params.permissionModeState.readConfigurationMetadata!(params.session) } : {}),
      messageQueue: params.permissionModeState.messageQueue,
      manualCompaction: params.permissionModeState.manualCompaction,
      replaySeedRetirement: params.permissionModeState.replaySeedRetirement,
      turnRequester: params.permissionModeState.turnRequester,
      permissionHandler: params.permissionHandler,
      runtime: runtimeForPromptLoop,
      createOverrideSynchronizer: (isStarted, isInputSettled, onPermissionModeApplied): PromptLoopOverrideSynchronizer | RuntimeOverrideSynchronizers => {
        const sync = createRuntimeOverrideSynchronizersFn({
        agentTargetKey: buildBackendTargetKeyV2(params.opts.backendTarget
          ? params.opts.backendTarget
          : { kind: 'backend', backendId: params.policyAgentId, sourceKind: 'built_in' }),
        session: params.session,
        ...(params.permissionModeState.readConfigurationMetadata
          ? { readConfigurationMetadata: () => params.permissionModeState.readConfigurationMetadata!(params.session) } : {}),
        runtime: runtimeOverrideTarget,
        models: hookRuntime.models,
        isStarted,
        onPermissionModeApplied,
        hasActiveTurn: () => sessionTurnLifecycle.hasActiveTurn(),
        configOptionRejectionTranscript: {
          session: params.session,
          provider: normalizeAcpProvider(params.config.agentMessageType, params.policyAgentId),
        },
        ...(params.capabilitySelection ? { capabilitySelection: {
          ...params.capabilitySelection,
          session: params.session,
          isStarted,
          isSettled: () => isInputSettled() && !sessionTurnLifecycle.hasActiveTurn() && !params.runtimeState.thinking,
        } } : {}),
        });
        capabilityOverrideSync = sync;
        return sync;
      },
      messageBuffer: params.messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => abortController.signal,
      keepAlive: () => publishKeepAlive(),
      setThinking: setThinkingState,
      onInputHandedOver: turnId => {
        const end = sessionTurnLifecycle.beginHandedOverTurn(turnId);
        setThinkingState(true);
        return end;
      },
      sendReady: sendReadyAfterSettlement,
      currentPermissionModeUpdatedAt: params.permissionModeState.getCurrentPermissionModeUpdatedAt(),
      getCurrentPermissionMode: params.permissionModeState.getCurrentPermissionMode,
      setCurrentPermissionMode: params.permissionModeState.setCurrentPermissionMode,
      setCurrentPermissionModeUpdatedAt: params.permissionModeState.setCurrentPermissionModeUpdatedAt,
      registerProviderAcceptedEffect,
      prepareAcceptedTitleInput: params.prepareAcceptedTitleInput,
      onBeforeTurnBegin: (input, snapshotScope) => {
        releaseFinishedObservation?.();
        const capture: HostReadyCapture = {
          turnId: null, snapshotScope,
          ...(input.localId && input.continuesTurnId ? {
            questionReply: { inputId: input.localId, continuesTurnId: input.continuesTurnId },
          } : {}),
        };
        hostReadyCapture = capture;
        const contextOnly = input.hostContextOnly;
        describeAnswer = createSessionReviewAnswerDescriber({ review: input.reviewInput, provenance: input.inputProvenance,
          localInputId: input.localId, agentId: params.policyAgentId });
        preparedTurnFacts = stampTurnFacts({
          sessionWorkDepth: params.session.getWorkDepth?.() ?? 0,
          provenance: input.inputProvenance,
          returnedAnswer: input.returnedAnswer,
          hostContextOnly: contextOnly !== undefined,
          ...(contextOnly?.kind === 'workflow_step' ? {
            workflowInvocation: contextOnly.workflowInvocation,
            workflowWorkDepth: contextOnly.workDepth,
          } : {}),
        });
        return () => capture.context;
      },
      initialResumeId: initialResumeId || undefined,
      strictInitialResume: initialResumeId.length > 0,
      onPromptFailure: async (error, context) => {
        const rejection = context?.startupRejection ?? (error instanceof RuntimeInputRejectionError ? error.rejection : undefined);
        if (rejection) {
          await runtimeFailureTranscriptProjector(rejection);
          return;
        }
        await surfacePrimarySessionRuntimeIssue({
          provider: params.policyAgentId,
          cause: 'session_error',
          error,
          ...context,
          session: { sessionId: params.session.sessionId, sessionTurnLifecycle },
          allocateTurnWhenIdle: true,
        });
      },
      onStrictInitialResumeFailure: async (failure) => {
        try {
          await params.onStrictInitialResumeFailure?.(failure);
        } finally {
          await surfacePrimarySessionRuntimeIssue({
            provider: params.policyAgentId,
            cause: 'status_error',
            error: failure.error,
            session: {
              sessionId: params.session.sessionId,
              sessionTurnLifecycle,
            },
            allocateTurnWhenIdle: true,
          });
        }
      },
      startRuntimeBeforeFirstPrompt: params.config.startRuntimeBeforeFirstPrompt === true,
      shouldWaitForIdleOverrides: () => activeTerminalRemoteMode !== 'terminal' || terminalTopology !== 'exclusive',
      pendingQueueDeliveryTiming,
      inputConsumer,
      setActiveAgentCompositionToolSelection: params.setActiveAgentCompositionToolSelection,
      readReferenceAction: params.readReferenceAction,
      readWidgetMentions: params.readWidgetMentions,
      ...(daemonTurnContributionsBridge
        ? {
            resolveComposerAttachmentForDispatch: async (input) =>
              await daemonTurnContributionsBridge.resolveComposerAttachment(
                projectSessionComposerAttachmentDispatchInput(input, params.session.sessionId),
              ),
          }
        : {}),
      resolveFreshSessionSystemPrompt: Object.assign(async (args: NonNullable<Parameters<SessionPromptPlanResolver>[0]> & { signal: AbortSignal }) => {
        const prompt = await resolveFreshSessionSystemPrompt(args);
        for (;;) {
          const blockingTurn = hookRuntimeForCallbacks.readActiveTurnId?.();
          try {
            await params.prepareSessionRolePromptPolicy?.();
            break;
          } catch (error) {
            if (!blockingTurn || !error || typeof error !== 'object'
              || !('code' in error) || error.code !== 'role_policy_restart_required') throw error;
            // Keep the queued input while the provider finishes with the old sandbox.
            if (hookRuntimeForCallbacks.readActiveTurnId?.() === blockingTurn) {
              await hookRuntimeForCallbacks.waitForTurnCompletion({ signal: args.signal }).catch(() => undefined);
            }
            args.signal.throwIfAborted();
          }
        }
        resolveFreshSessionSystemPrompt.assertPreparedPlanCurrent?.();
        return prompt;
      }, {
        assertPreparedPlanCurrent: resolveFreshSessionSystemPrompt.assertPreparedPlanCurrent,
        ...(resolveFreshSessionSystemPrompt.supportsDeferredExcludePluginIds
          ? { supportsDeferredExcludePluginIds: true as const }
          : {}),
      }),
      readSessionPromptPlanDeliveryState: () => {
        const startup = resolveFreshSessionSystemPrompt.readStartupInstructions?.();
        const capabilities = readAgentSessionCapabilities((params.sessionAgentCatalog ?? readAgentCatalogSnapshot({ agentId: params.policyAgentId }))
          .agentDefinitionsById.get(params.policyAgentId)?.richDefinition?.definition);
        return {
          ...(startup ? { marker: { v: startup.v, id: startup.id, revision: startup.revision } } : {}),
          startupInstructionsSupported: capabilities?.startupInstructions?.versions.includes(1) === true,
          ...(capabilities?.startupInstructions?.revisionChanges
            ? { revisionChanges: capabilities.startupInstructions.revisionChanges } : {}),
          // Spawn custody is not proof that the complete plan reached a native channel.
          // The native delivered marker is supplied only by the accepted full-plan producer.
        };
      },
      readSessionPromptPlanComposition: () => resolveFreshSessionSystemPrompt.readComposition?.() ?? null,
      resolveAgentCompositionBeforeDispatch: async ({ signal }) => {
        const executionRunsFeatureEnabled = resolveCliFeatureDecision({
          featureId: 'execution.runs',
          env: environment,
        }).state === 'enabled';
        try {
          const composition = daemonTurnContributionsBridge
            ? await daemonTurnContributionsBridge.resolveAgentComposition({
                sessionId: params.session.sessionId,
                runtimeFamily: 'hostSession',
                machineId: params.machineId,
                featureIds: executionRunsFeatureEnabled ? ['execution.runs'] : [],
                signal,
              })
            : await resolveAgentCompositionThroughPluginHooks({
                sessionId: params.session.sessionId,
                agentId: params.policyAgentId,
                agentCatalogEntry: params.agentCatalogEntry,
                runtimeFamily: 'hostSession',
                machineId: params.machineId,
                featureIds: executionRunsFeatureEnabled ? ['execution.runs'] : [],
                signal,
              });
          return {
            managedPluginIds: composition.managedPluginIds,
            selectedTools: composition.selectedTools,
            selectedToolBindings: composition.selectedToolBindings,
            prompt: resolveAgentCompositionPromptText(composition),
          };
        } catch (error) {
          if (signal.aborted) throw error;
          logger.debug('[plugins] Agent composition unavailable; retaining the static prompt contribution path', {
            error: 'agent_composition_unavailable',
          });
          return {
            managedPluginIds: Object.freeze([]),
            selectedTools: Object.freeze([]),
            selectedToolBindings: Object.freeze([]),
            prompt: null,
          };
        }
      },
      transformAgentContextBeforeDispatch: daemonTurnContributionsBridge
        ? async (payload, signal) => await daemonTurnContributionsBridge
            .transformAgentContext({
              sessionId: params.session.sessionId,
              payload,
              signal,
            })
        : transformAgentContextThroughPluginHooks,
      transformAgentContextErrorPolicy: daemonTurnContributionsBridge
        ? 'throw'
        : 'fallback',
      transitionModelSelectionBeforePrompt: async (
        selection,
        runWithActiveSelection,
        restartRuntime,
      ) =>
        await params.transitionModelSelection(
          selection,
          'prompt',
          runWithActiveSelection,
          restartRuntime,
        ),
      ...(params.readActiveModelSelection
        ? { readActiveModelSelection: params.readActiveModelSelection }
        : {}),
      ...(params.readArmedModelSelection
        ? { readArmedModelSelection: params.readArmedModelSelection }
        : {}),
      ...(params.isActivePromptModelSelection
        ? { isActivePromptModelSelection: params.isActivePromptModelSelection }
        : {}),
      commitRouteModelTransitionDivider: params.commitRouteModelTransitionDivider,
      onBeforeReset: params.config.lifecycleHooks?.onBeforeReset
        ? (loopParams) => params.config.lifecycleHooks?.onBeforeReset?.({ ...loopParams, session: params.session, runtime: hookRuntimeForCallbacks })
        : undefined,
      onStartupSettled: params.config.onStartupSettled,
      onAfterStart: params.config.onAfterStart ? () => params.config.onAfterStart?.({ session: params.session, runtime: hookRuntimeForCallbacks }) : undefined,
      onAfterReset:
        params.config.lifecycleHooks?.onAfterReset || params.config.onAfterReset
          ? async (loopParams) => {
              await params.config.lifecycleHooks?.onAfterReset?.({ ...loopParams, session: params.session, runtime: hookRuntimeForCallbacks });
              await params.config.onAfterReset?.({ session: params.session, runtime: hookRuntimeForCallbacks });
            }
          : undefined,
      onAfterLoopBoundary:
        async (loopParams) => {
          await drainRuntimeTranscriptProjections();
          if (loopParams.reason === 'turn_completed') {
            // The daemon settles a deferred account change at this marker.
            // Keep the next queued prompt behind that existing boundary.
            await sessionTurnLifecycle.drainAcceptedLifecycle();
          }
          await flushCapabilitiesAfterSettlement(lastCapabilitySettledTurnId);
          await params.sessionSwapStrategy.flushPendingSessionSwap?.();
          await params.config.lifecycleHooks?.onAfterLoopBoundary?.({ ...loopParams, session: params.session, runtime: hookRuntimeForCallbacks });
        },
      checkpointLifecycle: checkpointLifecycle ? {
        ...checkpointLifecycle,
        onTurnFinal: async (input) => {
          // Native terminal projection normally finalizes the combined card. Drain it
          // before the prompt-loop fallback so cleanup cannot publish it a second time.
          await drainRuntimeTranscriptProjections();
          await checkpointLifecycle.onTurnFinal?.(input);
        },
      } : null,
      beforePendingMaterialize,
      formatPromptErrorMessage: params.config.formatPromptErrorMessage,
    });
    // A background Run finishes like the turn did; the end below would cut it. A Stop still ends both at once.
    if (homeRefused && requesterAccessLost) {
      let unsubscribeRunActivity: (() => void) | undefined;
      await Promise.race([terminationHandlers.whenTerminated, new Promise<void>(resolve => {
        unsubscribeRunActivity = params.session.subscribeExecutionRunActivitySnapshots?.(working => { if (working === 0) resolve(); });
        if (!unsubscribeRunActivity) resolve();
      })]);
      unsubscribeRunActivity?.();
    }
  } catch (error) {
    promptLoopFailed = true;
    closeFailedSession = true;
    throw error;
  } finally {
    await runCleanupSteps([
      () => releaseFinishedObservation?.(),
      disposeHandoverSave,
      () => terminationHandlers.dispose(),
      () => {
        shouldExit = true;
        abortController.abort();
      },
      () => readCapabilityOverrideSync()?.dispose?.(),
      async () => {
        if (runnerTerminationWork) {
          await runnerTerminationWork;
          return;
        }
        await runCleanupSteps([async () => {
          if (requesterAccessLost) {
            // Release the runner and transport without a new Stop write through the refused publisher.
            await runCleanupSteps([
              () => disposeRuntimeOnce('host_shutdown'),
              () => onBeforeSessionClose?.({ session: params.session, runtime: hookRuntimeForCallbacks }),
              () => params.session.close(),
            ]);
          } else if (terminalExitCode !== undefined) {
            // Publish unresolved native input custody while the transport is still open.
            await runCleanupSteps([
              () => disposeRuntimeOnce('session_closed'),
              () => onBeforeSessionClose?.({ session: params.session, runtime: hookRuntimeForCallbacks }),
              () => endSessionAfterProcessExit(terminalExitCode === 0),
            ]);
          }
        }, () => cleanupOnce()]);
      },
      async () => { await terminalRemoteModeLoopPromise; },
    ]).catch((cleanupError: unknown) => {
      if (!terminalExitCode && !promptLoopFailed && !terminalRemoteModeLoopFailure) throw cleanupError;
      logger.warn(`${params.config.uiLogPrefix} Session teardown failed`, readUnexpectedActionErrorDiagnosticV1(cleanupError));
    });
    if (!promptLoopFailed && terminalRemoteModeLoopFailure) throw terminalRemoteModeLoopFailure.error;
  }
  return terminalExitCode;
}
