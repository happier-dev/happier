import { readQueuedPromptDeliveryIdentity, hasQueuedPromptDeliveryIdentity, confirmLocallyConsumedPrompt, observeLocalSpecialCommandSettlement } from './permissions/localSpecialCommandSettlement';
import { makeHappierAuthoredPromptTextInertForSession } from '@/agent/runtime/prompt/happierAuthoredPromptText';
import type { ManualCompactionQueue } from './queueSpecialCommands';
import { randomUUID } from 'node:crypto';

import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { AgentSessionStartupInstructionsV1Schema, type AgentSessionStartupInstructionsV1 } from '@happier-dev/protocol/runtime/agentSessionStartupInstructionsV1';
import { validatePluginHookPayloadV1 } from '@happier-dev/protocol/plugins/hooks';
import { ProviderErrorCodeV1Schema, type ProviderErrorCodeV1 } from '@happier-dev/protocol/providers/errors';
import { formatSessionModelTransitionFailureCode } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { SESSION_MODEL_TRANSITION_APPLY_FAILED_CODE, isPreDispatchInputRejectionCodeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { isModelRefGrantedV1, isPermissionModeGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { SessionPendingQueueDeliveryTiming, AgentSessionStartupInstructionsMarkerV1 } from '@happier-dev/protocol';
import { projectSessionModelTransitionRequestedSelectionV1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { readAgentStartupFailureCode } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { AgentRuntimeDiagnosticDataV1 } from '@happier-dev/protocol/runtime/agentRuntimeDiagnosticV1';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import { SessionInputDispatchAdmissionError } from '@/api/session/sessionInputDispatchAdmissionError';
import { resolveOfflineReconnectionBackoffDelayMs } from '@/api/offline/serverConnectionErrors';
import type { ACPProvider } from '@/api/session/sessionMessageTypes';
import { claimedPendingInputOriginal, nativePendingVerifiedPresentWriter, type Metadata, type PermissionMode } from '@/api/types';
import { parseSpecialCommand } from '@/cli/parsers/specialCommands';
import { describeProviderAccountSlashCommand } from '@/agent/runtime/providerAccountSlashCommands';
import type { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { isDefaultWriteLikeToolName } from '@/agent/permissions/writeLikeToolNameHeuristics';
import type { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { resolveAppendSystemPromptBaseOverride } from '@/agent/runtime/permissions/appendSystemPrompt';
import {
  isRuntimeTurnFailureAlreadySurfaced,
  type RuntimeInputRejectionError,
  type RuntimeTurnOperations,
  type RuntimeTurnMessage,
  type RuntimeTurnPromptMeta,
  type RuntimeTurnSessionOpenIntent,
} from '@happier-dev/agent-session-host/runtimeTurnOperations';
import {
  initializePermissionModeStateSync,
} from '@/agent/runtime/permissions/modeStateSync';
import { requiresReadOnlyPlanWorkspace, type AdmittedPermissionModeMetadata } from '@/agent/runtime/permissions/modeFromMetadata';
import { createSessionProviderInputConsumerSessionAdapter } from '@/agent/runtime/waitForNextPermissionModeMessage';
import type { MessageBuffer } from '@/ui/ink/messageBuffer';
import type {
  PermissionModeQueuedPrompt,
  PermissionModeQueuedPromptMode,
} from '@/agent/runtime/permissions/queuedPrompt';
import {
  normalizePermissionModeQueuedPromptLocalIds,
  isNextTurnContextQueuedPrompt,
  readFollowWakeQueuePrefix,
} from '@/agent/runtime/permissions/queuedPrompt';
import { fitHappierReplaySeedWithinTotalBudget } from '@happier-dev/agents/sessions/replay/happierReplayPrompt';
import { isRuntimeConfigUpdateOutcomeApplied } from '@happier-dev/agents/runtime/session/runtimeConfigUpdateOutcome';

import { countMaterializablePendingRows } from '@/api/session/pendingQueueState';
import { configuration } from '@/configuration';
import { DIRECT_SIGN_IN_REFUSED_RESTART } from '@/daemon/plannedRunnerRestart/sessionRunnerRestartAdmission';
import {
  resolveProviderPromptWithReplaySeed,
  type ReplaySeedSettlementOutcome,
} from '@/agent/runtime/replaySeed/replaySeedV1';
import type { UnsettledReplaySeedRetirement } from '@/agent/runtime/replaySeed/unsettledReplaySeedRetirement';
import { isAbortLikeError } from '@/agent/runtime/lifecycle/classifyAbortLikeError';
import { SESSION_TEAM_ACCOUNT_NOT_RESTORED_PREVIEW } from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';
import { stoppedProviderInputRejection, stopsClaimedForegroundInput } from '@/agent/runtime/session/input/foregroundInputStop';
import { readSessionRuntimeFailureCause } from '@/agent/runtime/session/errors/readSessionRuntimeFailureCause';
import { shouldReopenAfterPersonalProviderCredentialRefusal } from '@/providers/lifecycle/shouldReopenAfterPersonalProviderCredentialRefusal';
import { isConnectedServicePoolAdmissionPending, isDirectCredentialWithdrawalAdmissionRefusal, isStaleTeamEndpointAdmissionRefusal } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { TURN_ADMISSION_TEAM_CREDENTIAL_BINDING_NOT_CURRENT } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { isAgentNativeResumeIdentityMismatchError } from '@/session/agentTransition/agentNativeReturn';
import {
  createSessionProviderInputConsumer,
  PendingQueueMaterializationAuthError,
  ProviderInputGroupUnavailableError,
} from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import type { RegisterProviderAcceptedEffect, SessionProviderInputRejectedBeforeEffectReason } from '@happier-dev/agent-session-host/providerInputOutcome';
import type {
  DrainPendingResult,
  MessageBatch,
  SessionProviderInputConsumer,
} from '@/agent/runtime/session/input/_types';
import { waitForInputPreparationRecovery } from '@/agent/runtime/session/metadataWaitRetryBackoff';
import {
  beginAssistantTextSnapshotTurnScope,
  completeAssistantTextSnapshotTurnScope,
  resetAssistantTextSnapshotTurnScope,
  type AssistantTextSnapshotTurnScope,
} from '@/agent/runtime/turns/assistantTextSnapshotTurnScope';
import { StructuredInputComposerAttachmentResolutionError, type StructuredInputCatalogReaders, type StructuredInputComposerReferenceResolver } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import { prepareSessionInputForProviderDispatch, renderSessionInputProviderPrompt, resolveSessionInputForProviderDispatch, readStructuredInputPreparationFailure, isStructuredInputPreparationPending, type ComposerAttachmentDispatchResolver } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import { logger } from '@/ui/logger';
import { projectProviderFailureSourceLocations } from '@/providers/diagnostics';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import type { AgentCompositionToolSelection } from '@/plugins/runtime/hooks/execution/dispatchAgentTurnHooks';
import type { HostPreparedContext } from '@/agent/runtime/session/contextOnly/hostContextOnlyInput';
import { readTogetherOpeningLocalId, type TurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { createPromptCompositionScope, type PromptPlanComposition } from '@/agent/prompting/promptComposition';
import type { SessionPromptPlanResolver } from '@/agent/prompting/coding/sessionPromptPlan';
import type { ReadyNotificationTurnContext } from '@/agent/runtime/notifications/createReadyNotificationDispatcher';
import { SESSION_MODEL_UNCONFIRMED_DIAGNOSTIC } from '@/providers/sessions/sessionModelTransitionCoordinator';
import type { HostedSessionModelTransitionResult, RunPromptWithActiveModelSelection, SessionModelTransitionRestart } from '@/providers/sessions/sessionModelTransitionCoordinator';
import type { SessionRouteModelTransitionDividerV2 } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { TEAM_ACCESS_REMOVED } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';

export { projectSessionComposerAttachmentDispatchInput } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
export type { ComposerAttachmentDispatchResolver } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';

export type PermissionModePromptLoopTurnOperations = RuntimeTurnOperations & Readonly<{
  supportsInFlightSteer?: () => boolean;
  canSteerPrompt?: () => boolean;
  compactContext?: (command: string) => Promise<void>;
  sendTurnPrompt: (
    prompt: string,
    meta?: RuntimeTurnPromptMeta,
  ) => Promise<void>;
  // Read at dispatch to reconstruct provider context for composer references (INV-9).
  listVendorPlugins?: () => Promise<unknown>;
  listSkills?: () => Promise<unknown>;
  resolveComposerReference?: StructuredInputComposerReferenceResolver['resolve'];
  prepareHostContext?: (input: Readonly<{
    signal: AbortSignal;
    /** Final required provider prompt before optional Follow blocks are admitted. */
    requiredPrompt: string;
    localId?: string;
    contextOnlyWorkerUpdate?: import('@happier-dev/protocol').WorkerUpdateV1;
    contextOnlyWorkerLocalId?: string;
    followDeliveries?: PermissionModeQueuedPrompt['followDeliveries'];
  }>) => Promise<HostPreparedContext | null>;
}>;

export type PromptLoopOverrideSynchronizer = Readonly<{
  syncFromMetadata: (permissionModeIntent?: AdmittedPermissionModeMetadata | null) => void;
  flushPendingAfterStart: () => Promise<void>;
}>;

export type PromptLoopPermissionHandler = Readonly<
  Pick<ProviderEnforcedPermissionHandler, 'setPermissionMode'> & {
    reset: (options?: Parameters<ProviderEnforcedPermissionHandler['reset']>[0]) => void | Promise<void>;
  }
>;

type QueuedPermissionModeMessage = Pick<MessageBatch<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>,
  'message' | 'mode' | 'hash' | 'returnCollectedInputs' | 'discardCollectedInput' | 'opener'> & {
  abortSignal: AbortSignal;
  userEchoPublished?: true;
  preparationFailureCount?: number;
};

export type PromptLoopResetReason =
  | 'mode_change'
  | 'clear';

export type PromptLoopBoundaryReason =
  | 'turn_completed'
  | 'mode_change_reset'
  | 'clear_reset';

export type PromptLoopCheckpointLifecycle = Readonly<{
  /** This lifecycle orders capture, publication, and teardown itself. */
  ownsOrdering?: true;
  onBeforePromptDispatch?: (params: Readonly<{
    messageId: string;
  }>) => void | Promise<void>;
  onTurnStarted?: (params: Readonly<{
    messageId: string;
    turnId: string;
    sequence?: number;
  }>) => void | Promise<void>;
  onTurnFinal?: (params: Readonly<{
    messageId: string;
    turnId: string;
    status: 'completed' | 'aborted' | 'interrupted' | 'unknown';
    sequence?: number;
  }>) => void | Promise<void>;
  onTurnAbortedBeforeStart?: (params: Readonly<{
    messageId: string;
  }>) => void | Promise<void>;
  onSessionEnd?: () => void | Promise<void>;
}>;

type CheckpointRuntimeMessage = Readonly<{
  type?: unknown;
  id?: unknown;
  reason?: unknown;
  sequence?: number;
}>;

type PromptLoopStatusPublisherOptions = Readonly<{
  agentMessageType: ACPProvider;
  messageBuffer: MessageBuffer;
  session: ApiSessionClient;
}>;

class StrictInitialResumeError extends Error {
  public readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'StrictInitialResumeError';
    this.cause = cause;
  }
}

function parkUntilPromptRecovery(params: Readonly<{
  messageQueue: MessageQueue2<QueuedPermissionModeMessage['mode'], PermissionModeQueuedPrompt>;
  session: ApiSessionClient;
  queuedDepthBeforeAttempt: number;
  abortSignal: AbortSignal;
  preparationRetryDelayMs?: number;
}>): Promise<void> {
  const { messageQueue, session, queuedDepthBeforeAttempt, ...recovery } = params;
  return waitForInputPreparationRecovery({
    ...recovery,
    waitForQueueChange: signal => messageQueue.waitForQueueGrowthBeyond(queuedDepthBeforeAttempt, signal),
    waitForMetadataUpdate: signal => session.waitForMetadataUpdate(signal),
  });
}

function readCheckpointRuntimeMessage(runtimeEvent: RuntimeTurnMessage): CheckpointRuntimeMessage | null {
  switch (runtimeEvent.kind) {
    case 'turn-start':
      return { type: 'task_started', id: runtimeEvent.turnId, sequence: runtimeEvent.sequence };
    case 'turn-complete':
      return { type: 'task_complete', id: runtimeEvent.turnId, sequence: runtimeEvent.sequence };
    case 'turn-cancelled':
      return { type: 'turn_aborted', id: runtimeEvent.turnId, reason: runtimeEvent.cause, sequence: runtimeEvent.sequence };
    case 'turn-failed':
      return { type: 'turn_failed', id: runtimeEvent.turnId, sequence: runtimeEvent.sequence };
    default:
      return null;
  }
}

function readCheckpointTurnId(message: CheckpointRuntimeMessage): string | null {
  return typeof message.id === 'string' && message.id.trim().length > 0 ? message.id : null;
}

function readRuntimeRestartModeHash(mode: QueuedPermissionModeMessage['mode'], readOnlyPlanWorkspace: boolean): string {
  return JSON.stringify({
    readOnlyPlanWorkspace,
    appendSystemPrompt: mode.appendSystemPrompt ?? null,
  });
}


type PreTurnFailure = Readonly<{
  code: string;
  message: string;
  retryable: boolean;
  reason?: SessionProviderInputRejectedBeforeEffectReason;
  diagnostic?: AgentRuntimeDiagnosticDataV1;
}>;

class PreTurnPromptFailure extends Error {
  /** A closed Provider refusal, read by the runtime-issue owner for its recovery. */
  readonly code?: ProviderErrorCodeV1;
  constructor(
    readonly settlement: PreTurnFailure,
    providerCode?: ProviderErrorCodeV1,
    /** Codes only: which model check refused, and the refused operation behind it. */
    readonly modelTransition?: Readonly<{ reason: string | null; phase?: string; errorCode?: string | null }>,
  ) {
    super(settlement.message);
    this.name = 'PreTurnPromptFailure';
    if (providerCode) this.code = providerCode;
  }
}

class FollowPreparationFailure extends PreTurnPromptFailure {}

function createModelTransitionPreTurnFailure(
  transition: Pick<Extract<HostedSessionModelTransitionResult, { ok: false }>,
    'status' | 'reason' | 'failureCause' | 'promptInputRejectedBeforeDispatch'>,
): PreTurnPromptFailure {
  const reason = transition.status === 'owner_unavailable'
    ? 'provider_unavailable_before_acceptance'
    : transition.status === 'reconciliation_required'
      ? 'runtime_config_blocked'
      : transition.promptInputRejectedBeforeDispatch
        ? SESSION_MODEL_TRANSITION_APPLY_FAILED_CODE
        : 'provider_rejected_before_acceptance';
  const providerCode = ProviderErrorCodeV1Schema.safeParse(transition.reason);
  // The way on is the status; the Provider's refusal travels as its cause.
  const teamAccountNotRestored = transition.status === 'team_account_not_restored';
  const code = providerCode.success && !teamAccountNotRestored ? providerCode.data : formatSessionModelTransitionFailureCode(transition.status);
  const message = teamAccountNotRestored ? SESSION_TEAM_ACCOUNT_NOT_RESTORED_PREVIEW
    : transition.reason ?? `Structured model transition failed: ${transition.status}`;
  const failureCause = teamAccountNotRestored
    ? { ...(transition.failureCause ?? { phase: 'turn_start' as const, failureReason: 'unknown' as const }),
      ...(providerCode.success ? { code: providerCode.data } : {}) }
    : transition.failureCause;
  const diagnostic: AgentRuntimeDiagnosticDataV1 | undefined = failureCause
    ? { code, severity: 'error', message, details: { failureCause } }
    : undefined;
  const error = new PreTurnPromptFailure({
    code,
    message,
    retryable: reason === 'provider_unavailable_before_acceptance' || reason === 'runtime_config_blocked',
    reason,
    ...(diagnostic ? { diagnostic } : {}),
  }, providerCode.success ? providerCode.data : undefined, {
    reason: transition.reason && /^[a-z][a-z0-9_]{0,127}$/u.test(transition.reason) ? transition.reason : null,
    ...(transition.failureCause?.actionCause
      ? { phase: transition.failureCause.actionCause.phase, errorCode: transition.failureCause.actionCause.errorCode } : {}),
  });
  // The refusal of an unknown running model has one sentence, not its internal reason.
  const shown = transition.status === 'reconciliation_required' && !diagnostic ? SESSION_MODEL_UNCONFIRMED_DIAGNOSTIC : diagnostic;
  return shown ? Object.assign(error, { diagnostic: shown }) : error;
}

/** A start refusal with its own sentence. The general `agent_startup_` codes may mean the model instead. */
function namesRefusedStart(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? readAgentStartupFailureCode(error.code) : null;
  return code !== null && !code.startsWith('agent_startup_');
}

/** The Home refused the shared connection this model uses. Any model on it would be refused for the same reason. */
function namesRefusedShare(error: unknown): boolean {
  if (!error) return false;
  const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error, startupPhase: 'turn_start' });
  return issue.source === 'team_credential' || issue.code === 'team_credential_provider_selection_not_current';
}

function readPreTurnFailure(error: unknown): PreTurnFailure {
  if (error instanceof PreTurnPromptFailure) {
    return error.settlement;
  }
  const structuredFailure = readStructuredInputPreparationFailure(error);
  if (structuredFailure) return structuredFailure;
  const candidate = error && typeof error === 'object' && !Array.isArray(error)
    ? error as Readonly<{ code?: unknown; status?: unknown; retryable?: unknown }>
    : null;
  const code = typeof candidate?.code === 'string' && candidate.code.trim().length > 0
    ? candidate.code
    : 'provider_pre_turn_failed';
  const message = error instanceof Error && error.message.trim().length > 0
    ? error.message
    : 'Provider input preparation failed before provider acceptance';
  return {
    code,
    message,
    // Prompt preparation owns this status. Preserve its pending custody instead
    // of turning an unavailable required source into a terminal provider refusal.
    retryable: typeof candidate?.retryable === 'boolean'
      ? candidate.retryable
      : candidate?.status === 'preparation_pending',
  };
}

/**
 * All provider-input work before `beginTurnLifecycle` shares one durable settlement owner. It
 * may park or terminally reject the exact pending input. No native turn began, so a durable
 * block can release local custody and let an explicit Pending action materialize it again.
 */
/** What the sender reads in the Session, whether they are a guest, an Embed's visitor or a limited token. */
const CALLER_INPUT_REFUSALS = {
  model_not_granted: 'Message not sent. This Session uses a model you can’t use here. Choose another model if one is offered, or ask the Session’s owner.',
  permission_mode_not_granted: 'Message not sent. This Session runs in a permission mode you can’t use here. Choose another mode if one is offered, or ask the Session’s owner.',
} as const;

async function observePreTurnFailureSettlement(params: Readonly<{
  session: ApiSessionClient;
  message: PermissionModeQueuedPrompt;
  error: PreTurnFailure;
}>): Promise<void> {
  if (params.message.hostContextOnly) return;
  const identity = readQueuedPromptDeliveryIdentity(params.message);
  if (identity.localIds.length === 0) return;
  const reason = params.error.reason
    ?? (params.error.retryable
      ? 'provider_unavailable_before_acceptance' as const
      : 'provider_rejected_before_acceptance' as const);
  await Promise.all(identity.localIds.map(async (localId) => {
    try {
      await params.session.observeProviderInputSettlement({
        kind: 'rejected_before_effect',
        localId,
        userMessageSeq: identity.localIds.length === 1 ? identity.userMessageSeq : null,
        reason,
        diagnostic: params.error.diagnostic ?? {
          code: params.error.code,
          severity: 'error',
          message: params.error.message,
        },
        retryable: params.error.retryable,
        retireLocalCustodyAfterDurableBlock: true,
      });
    } catch {
      // Settlement is best effort. The already-durable Message remains pending if the block
      // write itself is unavailable, and normal queue recovery owns the retry.
    }
  }));
}

function isLocalSpecialCommandPrompt(
  message: PermissionModeQueuedPrompt,
  mode: QueuedPermissionModeMessage['mode'] | undefined,
  agentMessageType: ACPProvider,
): boolean {
  if (mode?.providerPromptAlreadyResolved === true) return false;
  return parseSpecialCommand(message.text).type !== null
    || describeProviderAccountSlashCommand(agentMessageType, message.text, '') !== null;
}

function isQueuedPromptAlreadyLocallyConsumed(
  session: ApiSessionClient,
  message: PermissionModeQueuedPrompt,
  mode: QueuedPermissionModeMessage['mode'] | undefined,
  agentMessageType: ACPProvider,
): boolean {
  if (message.hostContextOnly) return false;
  if (!isLocalSpecialCommandPrompt(message, mode, agentMessageType)) return false;
  const hasUserMessageLocalConsumption = session.hasUserMessageLocalConsumption;
  if (typeof hasUserMessageLocalConsumption !== 'function') return false;
  const identity = readQueuedPromptDeliveryIdentity(message);
  if (!hasQueuedPromptDeliveryIdentity(identity)) return false;
  return hasUserMessageLocalConsumption.call(session, identity);
}

function mapCheckpointFinalStatus(message: CheckpointRuntimeMessage): 'completed' | 'aborted' | 'interrupted' | 'unknown' {
  if (message.type === 'task_complete') return 'completed';
  if (message.type === 'turn_failed') return 'aborted';
  if (message.type === 'turn_aborted') {
    return typeof message.reason === 'string' && /\b(interrupted|interrupt|user)\b/i.test(message.reason)
      ? 'interrupted'
      : 'aborted';
  }
  return 'unknown';
}

async function runCheckpointHook(fn: (() => void | Promise<void>) | undefined): Promise<void> {
  if (!fn) return;
  try {
    await fn();
  } catch {
    // Checkpoint evidence is best-effort and must not block turn lifecycle.
  }
}

function readEagerPendingDrainFailureMessage(result: DrainPendingResult): string | null {
  if (result.stoppedReason === 'auth_failure') {
    return 'Pending prompts could not be restored after startup because session authentication failed; reconnect and retry.';
  }
  if (result.stoppedReason === 'error') {
    return 'Pending prompts could not be restored after startup; please retry once the session is reachable.';
  }
  return null;
}

async function publishPromptLoopAgentMessage(
  opts: PromptLoopStatusPublisherOptions,
  body: Parameters<ApiSessionClient['enqueueAgentMessageCommitted']>[1],
  localId = randomUUID(),
): Promise<void> {
  await opts.session.enqueueAgentMessageCommitted(
    opts.agentMessageType,
    body,
    {
      localId,
      provenance: { kind: 'non_dependent', source: 'external' },
    },
  );
}

async function publishPromptLoopStatus(
  opts: PromptLoopStatusPublisherOptions,
  message: string,
): Promise<void> {
  opts.messageBuffer.addMessage(message, 'status');
  await publishPromptLoopAgentMessage(opts, { type: 'message', message });
}

function readAgentContextMessageContentText(message: unknown): string | null {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return null;
  }
  const content = (message as Readonly<Record<string, unknown>>).content;
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return null;
  }
  const text = content.flatMap((part) => (
    part && typeof part === 'object' && !Array.isArray(part) && typeof (part as Readonly<Record<string, unknown>>).text === 'string'
      ? [(part as Readonly<Record<string, string>>).text]
      : []
  )).join('');
  return text.length > 0 ? text : null;
}

function renderAgentContextMessagesPrompt(messages: unknown): string | null {
  if (!Array.isArray(messages)) {
    return null;
  }
  const parts = messages.flatMap((message) => {
    const text = readAgentContextMessageContentText(message);
    return text !== null && text.length > 0 ? [text] : [];
  });
  return parts.length > 0 ? parts.join('\n\n') : null;
}

async function transformAgentContextPromptBeforeDispatch(params: Readonly<{
  transformAgentContextBeforeDispatch?: (payload: Record<string, unknown>, signal: AbortSignal) => Promise<Record<string, unknown>> | Record<string, unknown>;
  errorPolicy?: 'fallback' | 'throw';
  signal: AbortSignal;
  sessionId: string;
  agentId: string;
  prompt: string;
  timestampMs: number;
}>): Promise<string> {
  if (!params.transformAgentContextBeforeDispatch) {
    return params.prompt;
  }
  try {
    const transformed = await params.transformAgentContextBeforeDispatch({
      sessionId: params.sessionId,
      agentId: params.agentId,
      runtimeFamily: 'hostSession',
      prompt: params.prompt,
      messages: [{ role: 'user', content: params.prompt }],
      timestampMs: params.timestampMs,
    }, params.signal);
    const validation = validatePluginHookPayloadV1({
      hookId: 'agent.context.before',
      payload: transformed,
    });
    if (!validation.success) {
      logger.debug('[plugins] agent.context.before returned an invalid payload; using original provider prompt', {
        error: validation.message,
      });
      return params.prompt;
    }
    if (!transformed || typeof transformed !== 'object' || Array.isArray(transformed)) {
      return params.prompt;
    }
    const transformedPrompt = typeof transformed.prompt === 'string' ? transformed.prompt : params.prompt;
    if (transformedPrompt !== params.prompt) {
      return transformedPrompt;
    }
    return renderAgentContextMessagesPrompt(transformed.messages) ?? transformedPrompt;
  } catch (error) {
    if (params.errorPolicy === 'throw') {
      throw error;
    }
    logger.debug('[plugins] agent.context.before failed; using original provider prompt');
    return params.prompt;
  }
}

export async function runPermissionModePromptLoop(opts: {
  providerName: string;
  uploadWorkspace?: string;
  readIndexedSkill?: StructuredInputCatalogReaders['readIndexedSkill'];
  agentMessageType: ACPProvider;
  explicitPermissionMode: PermissionMode | undefined;
  session: ApiSessionClient;
  /** Where the chosen Mode is read; the Session's metadata by default. */
  readConfigurationMetadata?: () => Metadata | null;
  messageQueue: MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
  manualCompaction?: Pick<ManualCompactionQueue<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>, 'setRunning'>;
  permissionHandler: PromptLoopPermissionHandler;
  runtime: PermissionModePromptLoopTurnOperations;
  /** Host composition must not clone the Agent's receiver-sensitive operations. */
  prepareHostContext?: PermissionModePromptLoopTurnOperations['prepareHostContext'];
  createOverrideSynchronizer: (
    isStarted: () => boolean,
    isInputSettled: () => boolean,
    onPermissionModeApplied: (mode: PermissionMode) => void,
  ) => PromptLoopOverrideSynchronizer;
  messageBuffer: MessageBuffer;
  shouldExit: () => boolean;
  getAbortSignal: () => AbortSignal;
  keepAlive: () => void;
  setThinking: (value: boolean) => void;
  sendReady: (context?: ReadyNotificationTurnContext) => void | Promise<void>;
  /** The Agent holds the input of this turn. The returned call says that its turn is over, started or not. */
  onInputHandedOver?: (turnId: string) => () => void;
  currentPermissionModeUpdatedAt: number;
  getCurrentPermissionMode?: () => PermissionMode | undefined;
  setCurrentPermissionMode: (mode: PermissionMode) => void;
  setCurrentPermissionModeUpdatedAt: (updatedAt: number) => void;
  initialResumeId?: string;
  strictInitialResume?: boolean;
  /**
   * The host invalidates a requested native identity before a failed strict
   * resume can be observed by a later departure capture.
   */
  onStrictInitialResumeFailure?: ((params: Readonly<{
    resumeId: string;
    error: unknown;
  }>) => void | Promise<void>) | null;
  /** Host lifecycle records preparation/dispatch failures that have no native turn event. */
  onPromptFailure?: (error: unknown, context?: Readonly<{
    preparingPrompt: boolean;
    startupPhase: 'turn_start' | 'turn';
    startupRejection?: RuntimeInputRejectionError['rejection'];
  }>) => void | Promise<void>;
  startRuntimeBeforeFirstPrompt?: boolean;
  shouldWaitForIdleOverrides?: () => boolean;
  onAfterStart?: (() => void | Promise<void>) | null;
  /** Everything that runs before the first prompt has run. An Agent that starts with its first prompt has not started yet. */
  onStartupSettled?: (() => void) | null;
  onBeforeReset?: ((params: { reason: PromptLoopResetReason }) => void | Promise<void>) | null;
  onAfterReset?: ((params: { reason: PromptLoopResetReason }) => void | Promise<void>) | null;
  onAfterLoopBoundary?: ((params: { reason: PromptLoopBoundaryReason }) => void | Promise<void>) | null;
  checkpointLifecycle?: PromptLoopCheckpointLifecycle | null;
  beforePendingMaterialize?: (() => boolean | Promise<boolean>) | null;
  pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
  inputConsumer?: SessionProviderInputConsumer<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>;
  resolveFreshSessionSystemPrompt?: ((args: {
    signal: AbortSignal;
    baseOverride?: string | null;
    excludePluginIds?: readonly string[];
    excludePluginIdsPromise?: Promise<readonly string[] | undefined>;
  }) => Promise<string | null | undefined>) & Pick<SessionPromptPlanResolver, 'assertPreparedPlanCurrent' | 'supportsDeferredExcludePluginIds'>;
  /** Catalog support and current full-plan native acceptance, supplied by the host owner. */
  readSessionPromptPlanDeliveryState?: () => Readonly<{
    marker?: AgentSessionStartupInstructionsMarkerV1;
    startupInstructionsSupported: boolean;
    revisionChanges?: 'resume';
    nativeDeliveredMarker?: AgentSessionStartupInstructionsMarkerV1;
  }>;
  readSessionPromptPlanComposition?: () => PromptPlanComposition | null;
  /**
   * Resolves bounded plugin-selected material for this next provider turn.
   * The loop owns placement; this callback cannot replace a provider prompt
   * or start an in-flight turn.
   */
  resolveAgentCompositionBeforeDispatch?: (args: {
    signal: AbortSignal;
  }) => Promise<AgentCompositionToolSelection & Readonly<{
    prompt: string | null | undefined;
  }> | null | undefined>;
  /**
   * Exposes the exact active composition selection to the already-configured
   * native MCP server. A null value restores ordinary un-managed catalog visibility.
   */
  setActiveAgentCompositionToolSelection?: (
    selection: AgentCompositionToolSelection | null,
  ) => void;
  /**
   * The daemon-owned current-generation attachment resolver. The loop owns
   * only its immediately-before-dispatch call and supplies cancellation.
   */
  resolveComposerAttachmentForDispatch?: ComposerAttachmentDispatchResolver;
  readReferenceAction?: StructuredInputCatalogReaders['readReferenceAction'];
  readWidgetMentions?: StructuredInputCatalogReaders['readWidgetMentions'];
  transformAgentContextBeforeDispatch?: (payload: Record<string, unknown>, signal: AbortSignal) => Promise<Record<string, unknown>> | Record<string, unknown>;
  transformAgentContextErrorPolicy?: 'fallback' | 'throw';
  transitionModelSelectionBeforePrompt?: (
    selection: SessionModelRef,
    runWithActiveSelection: RunPromptWithActiveModelSelection,
    restartRuntime?: SessionModelTransitionRestart,
  ) => Promise<HostedSessionModelTransitionResult>;
  commitRouteModelTransitionDivider?: (
    localId: string,
    change: Pick<SessionRouteModelTransitionDividerV2, 'from' | 'to'>,
    signal: AbortSignal,
  ) => Promise<void>;
  readActiveModelSelection?: () => SessionModelRef;
  readArmedModelSelection?: () => SessionModelRef | null;
  isActivePromptModelSelection?: (selection: SessionModelRef) => boolean;
  /**
   * Registers replay/Follow effects against the exact localId settled by the host's canonical
   * provider-input outcome normalizer. Transport send completion is never provider acceptance.
   */
  registerProviderAcceptedEffect: RegisterProviderAcceptedEffect;
  prepareAcceptedTitleInput?: (input: PermissionModeQueuedPrompt) => (() => void) | undefined;
  /** Host lifecycle freezes protected cause facts immediately before runtime begin. */
  onBeforeTurnBegin?: (
    input: PermissionModeQueuedPrompt,
    snapshotScope: AssistantTextSnapshotTurnScope | null,
  ) => void | (() => ReadyNotificationTurnContext | undefined);
  /**
   * Session-scoped hold for a replay seed the provider already accepted whose metadata
   * retirement has not succeeded. The loop records failed settlement outcomes here and, at
   * each admission boundary, retries the same idempotent settler once — no provider input is
   * popped or dispatched while a retirement keeps failing.
   */
  replaySeedRetirement?: UnsettledReplaySeedRetirement;
  /** Whose turn an input starts; without it, its own sender's. */
  turnRequester?: Pick<TurnRequester, 'resolve'>;
  formatPromptErrorMessage: (error: unknown) => string;
}): Promise<void> {
  let modelRequestScope = createPromptCompositionScope();
  const prepareHostContext: PermissionModePromptLoopTurnOperations['prepareHostContext'] = opts.prepareHostContext
    ?? (async (input) => await opts.runtime.prepareHostContext?.(input) ?? null);
  let wasStarted = false;
  let runtimeNeedsBindingRecovery = false;
  const observeBindingRefusal = (error: unknown, settledTurn = false): void => {
    const cause = readSessionRuntimeFailureCause(error);
    // Withdrawn Team access, or a brokered endpoint the daemon no longer holds
    // (daemon restart, resource moved past the pinned revision): the next input
    // reopens the runtime through a fresh binding admission.
    if ((cause?.phase === 'turn_start' && ((cause.code === 'session_team_credential_binding_rejected'
      && cause.providerErrorCode === 'access_removed') || cause.code === TURN_ADMISSION_TEAM_CREDENTIAL_BINDING_NOT_CURRENT))
      || (settledTurn && shouldReopenAfterPersonalProviderCredentialRefusal(cause, opts.readActiveModelSelection?.()))) {
      runtimeNeedsBindingRecovery = true;
    }
  };
  const reopensRuntimeForRecovery = (): boolean => (
    runtimeNeedsBindingRecovery || opts.runtime.getRuntimeLifetimeSignal?.()?.aborted === true
  );
  const readsOnlyInPlan = () => requiresReadOnlyPlanWorkspace(opts.agentMessageType,
    opts.readConfigurationMetadata ? opts.readConfigurationMetadata() : opts.session.getMetadataSnapshot());
  let openedReadOnlyPlanWorkspace = readsOnlyInPlan();
  let currentRuntimeRestartModeHash: string | null = null;
  let pending: QueuedPermissionModeMessage | null = null;
  let turnInFlight = false;
  let pendingFreshSessionSystemPrompt = false;
  type SessionSystemPromptDelivery = Readonly<{
    text: string;
    marker?: AgentSessionStartupInstructionsMarkerV1;
    native?: boolean;
    includedVerbatim?: boolean;
  }>;
  let lastDeliveredSessionSystemPrompt: SessionSystemPromptDelivery | null = null;
  let pendingSessionSystemPromptDelivery: SessionSystemPromptDelivery | null = null;
  let nativeSessionPlanRevision = opts.runtime.readSessionStartupInstructions?.()?.revision ?? 0;
  let hasNativeStartupPlan = opts.runtime.readSessionStartupInstructions?.() != null;
  let runtimePermissionModeApplied: PermissionMode | null = null;
  let activeCheckpointMessageId: string | null = null;
  let activeCheckpointTurnId: string | null = null;
  let activeCheckpointFinalSequence: number | undefined;
  let activeCheckpointFinalStatus: 'completed' | 'aborted' | 'interrupted' | 'unknown' = 'unknown';
  let checkpointLifecycleTail: Promise<void> = Promise.resolve();
  const enqueueCheckpointHook = (fn: (() => void | Promise<void>) | undefined): Promise<void> => {
    if (opts.checkpointLifecycle?.ownsOrdering) return runCheckpointHook(fn);
    const pending = checkpointLifecycleTail.then(() => runCheckpointHook(fn));
    checkpointLifecycleTail = pending;
    return pending;
  };
  let snapshotFreshForNextPromptBoundary = false;
  const inputConsumer = opts.inputConsumer ?? createSessionProviderInputConsumer({
    messageQueue: opts.messageQueue,
    session: createSessionProviderInputConsumerSessionAdapter(opts.session),
    reconcileWhenEmpty: 'skip',
    pendingQueueDeliveryTiming: opts.pendingQueueDeliveryTiming,
    refreshBeforeQueuedBatch: false,
  });
  let activeTurnPendingPumpController: AbortController | null = null;
  const stopActiveTurnPendingPump = (): void => {
    const controller = activeTurnPendingPumpController;
    if (!controller) return;
    activeTurnPendingPumpController = null;
    controller.abort('permission-mode-prompt-loop:turn-ended');
  };
  const startActiveTurnPendingPump = (togetherWithLocalId?: string): void => {
    // Arm the single Pending consumer for the live turn. The server decides whether a
    // claimed row is enqueue, send-now/interrupt, or steer. Steering capability is not
    // a prerequisite for send-now interrupt while the turn is in flight.
    if (activeTurnPendingPumpController) return;
    const controller = new AbortController();
    activeTurnPendingPumpController = controller;
    void inputConsumer.pumpPendingWhileActive({
      abortSignal: controller.signal,
      // Once an exact provider turn exists, keep the single Pending consumer armed
      // through non-steerable settling windows. The server remains the sole owner of
      // whether a row is eligible and whether its provider action is steer or interrupt.
      shouldContinue: () => turnInFlight,
      logPrefix: `[${opts.providerName}]`,
      reason: 'active-turn',
      ...(togetherWithLocalId ? { togetherWithLocalId } : {}),
    }).catch(() => {
      logger.debug(`[${opts.providerName}] Active-turn Pending pump stopped after non-fatal error`);
    }).finally(() => {
      if (activeTurnPendingPumpController === controller) {
        activeTurnPendingPumpController = null;
      }
    });
  };

  const unsubscribeCheckpointRuntimeMessages = (() => {
    try {
      return opts.runtime.subscribeRuntimeEvents((event) => {
        if (event.kind === 'turn-failed') observeBindingRefusal(event.diagnostic, true);
        if (event.kind === 'context-compaction' && event.phase !== 'progress') {
          opts.manualCompaction?.setRunning(event.phase === 'started');
        } else if (event.kind === 'runtime-ended') {
          opts.manualCompaction?.setRunning(false);
        }
        if (!turnInFlight && (event.kind === 'turn-complete'
          || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')) {
          // Native terminal input can finish while this loop is parked rather than
          // awaiting its own turn. Reuse the same settlement boundary before waking
          // the existing Pending consumer; terminal events are not metadata updates.
          void (async () => {
            await opts.onAfterLoopBoundary?.({ reason: 'turn_completed' });
            inputConsumer.notifyInputReadinessChanged();
          })().catch(() => {
            logger.debug(`[${opts.providerName}] Native-turn Pending wake could not settle`);
          });
        }
        if (event.kind === 'context-compaction' && event.phase === 'completed') {
          // The canonical event invalidates this delivery owner. No compact
          // command heuristic, separate cadence or provider-specific marker.
          pendingFreshSessionSystemPrompt = true;
          pendingSessionSystemPromptDelivery = null;
        }
        if (!opts.checkpointLifecycle) return;
        const message = readCheckpointRuntimeMessage(event);
        if (!message || typeof message.type !== 'string') return;
        const messageId = activeCheckpointMessageId;
        if (!messageId) return;
        const turnId = readCheckpointTurnId(message);
        // Once this message's turn has ended, a turn that follows on its own must not take over its diff.
        // Before that, a retried message may still get its real turn.
        if (activeCheckpointFinalStatus !== 'unknown' && turnId !== activeCheckpointTurnId) return;
        if (message.type === 'task_started' && turnId) {
          activeCheckpointTurnId = turnId;
          // Register the native turn immediately so terminal publication can join
          // the checkpoint owner's preparation even while capture is still running.
          const started = runCheckpointHook(() => opts.checkpointLifecycle?.onTurnStarted?.({
            messageId, turnId, ...(message.sequence === undefined ? {} : { sequence: message.sequence }),
          }));
          if (!opts.checkpointLifecycle.ownsOrdering) {
            checkpointLifecycleTail = checkpointLifecycleTail.then(() => started);
          }
          return;
        }
        if (
          (message.type === 'task_complete' || message.type === 'turn_aborted' || message.type === 'turn_failed')
          && turnId
        ) {
          activeCheckpointTurnId = activeCheckpointTurnId ?? turnId;
          activeCheckpointFinalStatus = mapCheckpointFinalStatus(message);
          activeCheckpointFinalSequence = message.sequence;
        }
      });
    } catch {
      return () => undefined;
    }
  })();

  // Opaque Agent identity: used for presence here and reported verbatim.
  const normalizedResumeId = readNonBlankOpaqueIdentifier(opts.initialResumeId) ?? '';
  let nextSessionIsFresh = normalizedResumeId.length === 0;
  // An Agent may name its conversation only with its first answer. Until then the one it was opened with counts.
  let openedProviderSessionId = normalizedResumeId || null;
  const readReopenIntent = (keepsConversation = true): RuntimeTurnSessionOpenIntent => {
    const providerSessionId = opts.runtime.readSessionIdentity().sessionId ?? openedProviderSessionId;
    return providerSessionId && keepsConversation
      ? { kind: 'resume', providerSessionId, importHistory: false }
      : { kind: 'create' };
  };
  // The permission selected when the current native conversation was opened.
  let openedPermissionMode = opts.getCurrentPermissionMode?.() ?? opts.explicitPermissionMode
    ?? opts.session.getMetadataSnapshot()?.permissionMode;
  let announceInitialResume = normalizedResumeId.length > 0;
  let strictInitialResumePending = opts.strictInitialResume === true && normalizedResumeId.length > 0;
  const reportStrictInitialResumeFailure = async (error: unknown): Promise<boolean> => {
    if (
      !strictInitialResumePending
      || !isAgentNativeResumeIdentityMismatchError(error)
    ) return false;
    // Clear this before awaiting the owner callback. A callback failure still
    // must not re-enter another path that interprets the same offered identity
    // as accepted.
    strictInitialResumePending = false;
    await opts.onStrictInitialResumeFailure?.({ resumeId: normalizedResumeId, error });
    return true;
  };
  if (normalizedResumeId) {
    snapshotFreshForNextPromptBoundary = opts.session.getMetadataSnapshot() !== null;
  }

  // Native turn facts start only after prompt preparation succeeds. Capability
  // replacement must also wait for this loop's already-collected input.
  const overrideSync = opts.createOverrideSynchronizer(() => wasStarted, () => !turnInFlight,
    mode => { runtimePermissionModeApplied = mode; });

  const initialMode = opts.getCurrentPermissionMode?.();
  let modeIntent: AdmittedPermissionModeMetadata | null | undefined = initialMode
    ? { intent: initialMode, updatedAt: opts.currentPermissionModeUpdatedAt }
    : opts.getCurrentPermissionMode ? null : undefined;
  const permissionModeStateSync = await initializePermissionModeStateSync({
    explicitPermissionMode: opts.explicitPermissionMode,
    session: opts.session,
    currentPermissionModeUpdatedAt: opts.currentPermissionModeUpdatedAt,
    take: 50,
    applyMode: ({ mode, updatedAt }) => {
      opts.setCurrentPermissionMode(mode);
      opts.setCurrentPermissionModeUpdatedAt(updatedAt);
      opts.permissionHandler.setPermissionMode(mode);
      modeIntent = { intent: mode, updatedAt };
    },
    refuseMode: (refusal) => {
      if (!('field' in refusal)) return;
      const notice = refusal.reason === 'permission_exceeds_ceiling'
        ? 'The permission mode was not changed because it exceeds this Machine’s organization policy limit.'
        : 'The permission mode was not changed because this Machine’s organization policy could not be applied.';
      void publishPromptLoopStatus(opts, notice).catch((error: unknown) => {
        logger.debug('[permissionMode] Could not publish the organization policy refusal', error);
      });
    },
  });
  opts.setCurrentPermissionModeUpdatedAt(permissionModeStateSync.permissionModeUpdatedAt);

  const syncOverridesFromMetadata = () => {
    const updatedAt = permissionModeStateSync.syncFromMetadata(opts.session.getMetadataSnapshot());
    opts.setCurrentPermissionModeUpdatedAt(updatedAt);
    overrideSync.syncFromMetadata(modeIntent);
    modeIntent = null;
  };

  /**
   * Metadata is otherwise read only between turns. A permission mode chosen in the composer while a turn runs
   * reaches the handler and the running provider at once instead of after the turn.
   */
  let stopObservingPermissionMode = () => {};
  const observePermissionModeWhileTurnRuns = (): void => {
    stopObservingPermissionMode();
    const controller = new AbortController();
    stopObservingPermissionMode = () => controller.abort('permission-mode-turn-observer-stop');
    void (async () => {
      while (!controller.signal.aborted && await opts.session.waitForMetadataUpdate(controller.signal)) {
        if (controller.signal.aborted) return;
        syncOverridesFromMetadata();
      }
    })().catch((error: unknown) => {
      logger.debug('[permissionMode] Stopped observing permission changes during the turn', error);
    });
  };

  const refreshSessionSnapshotBeforeTurnBestEffort = async (): Promise<void> => {
    if (typeof opts.session.refreshSessionSnapshotFromServerBestEffort === 'function') {
      try {
        await opts.session.refreshSessionSnapshotFromServerBestEffort({ reason: 'primaryTurnRuntimeState' });
        snapshotFreshForNextPromptBoundary = true;
      } catch {
        // Best-effort only: prompt delivery must not block on snapshot refresh failures.
      }
      return;
    }
    if (typeof opts.session.ensureMetadataSnapshot === 'function') {
      try {
        await opts.session.ensureMetadataSnapshot();
        snapshotFreshForNextPromptBoundary = true;
      } catch {
        // Best-effort only.
      }
    }
  };

  const ensureFreshSessionSnapshotBeforeTurnBestEffort = async (): Promise<void> => {
    if (snapshotFreshForNextPromptBoundary) {
      return;
    }
    await refreshSessionSnapshotBeforeTurnBestEffort();
  };

  syncOverridesFromMetadata();

  const flushIdleOverrides = async (): Promise<void> => {
    // An exclusive native terminal holds the active model until handoff.
    // Keep consuming input wakes so a queued prompt can request that handoff.
    if (!turnInFlight && (opts.shouldWaitForIdleOverrides?.() ?? true)) {
      await overrideSync.flushPendingAfterStart();
    }
  };

  const ensureRuntimeStarted = async (): Promise<{ startedFreshSessionForTurn: boolean; exitRequested: boolean }> => {
    if (wasStarted) return { startedFreshSessionForTurn: false, exitRequested: false };
    const startedFreshSessionForTurn = nextSessionIsFresh;
    if (announceInitialResume) {
      announceInitialResume = false;
      opts.messageBuffer.addMessage('Resuming previous context…', 'status');
    }

    await opts.onAfterStart?.();
    nextSessionIsFresh = false;
    wasStarted = true;
    if (turnInFlight) await overrideSync.flushPendingAfterStart();
    else await flushIdleOverrides();
    if (!snapshotFreshForNextPromptBoundary) {
      await refreshSessionSnapshotBeforeTurnBestEffort();
    }
    syncOverridesFromMetadata();
    return { startedFreshSessionForTurn, exitRequested: false };
  };

  const replaceRuntimeForPrompt = async (
    intent: RuntimeTurnSessionOpenIntent,
    reason?: Parameters<RuntimeTurnOperations['resetOrDisposeRuntime']>[0],
  ): Promise<void> => {
    await opts.runtime.resetOrDisposeRuntime(reason, intent);
    openedProviderSessionId = intent.kind === 'resume' ? intent.providerSessionId : null;
    openedPermissionMode = intent.admittedPermissionMode;
    modelRequestScope = createPromptCompositionScope();
    runtimeNeedsBindingRecovery = false;
  };

  const reopenRuntimeForRecovery = async (
    admittedPermissionMode: PermissionMode,
    startupInstructions?: AgentSessionStartupInstructionsV1 | null,
  ): Promise<void> => {
    const intent = readReopenIntent();
    await replaceRuntimeForPrompt({ ...intent, admittedPermissionMode,
      ...(intent.kind === 'resume' && startupInstructions ? { startupInstructions } : {}) }, 'runtime_recovery');
    wasStarted = false;
    nextSessionIsFresh = intent.kind === 'create';
    if (nextSessionIsFresh) lastDeliveredSessionSystemPrompt = null;
    runtimePermissionModeApplied = null;
    pendingFreshSessionSystemPrompt = false;
  };

  try {
    if ((opts.startRuntimeBeforeFirstPrompt === true || normalizedResumeId.length > 0) && !wasStarted) {
      if (!snapshotFreshForNextPromptBoundary) {
        await refreshSessionSnapshotBeforeTurnBestEffort();
      }
      syncOverridesFromMetadata();
      let eagerStart: { startedFreshSessionForTurn: boolean; exitRequested: boolean };
      try {
        eagerStart = await ensureRuntimeStarted();
      } catch (error) {
        // A resume request does not make every startup fault an identity fact.
        // Quota, overload, auth and ordinary transport failures retain the
        // provider's normal error path; only its typed strict-native mismatch
        // can invalidate the same-machine record or fail closed as identity.
        if (
          strictInitialResumePending
          && !isAbortLikeError(error)
          && isAgentNativeResumeIdentityMismatchError(error)
        ) {
          await reportStrictInitialResumeFailure(error);
          strictInitialResumePending = false;
          throw new StrictInitialResumeError('Strict initial resume failed', error);
        }
        if (strictInitialResumePending && !isAbortLikeError(error)) {
          strictInitialResumePending = false;
          await opts.onStrictInitialResumeFailure?.({
            resumeId: normalizedResumeId,
            error,
          });
        }
        throw error;
      }
      if (eagerStart.exitRequested) return;
      const pendingDrainResult = await inputConsumer.drainPending({
        abortSignal: opts.getAbortSignal(),
        shouldContinue: async () => (await (opts.beforePendingMaterialize?.() ?? true)) !== false,
        logPrefix: `[${opts.providerName}]`,
        reason: 'permission-mode-eager-start',
        beforeFirstPrompt: true,
        ...(opts.pendingQueueDeliveryTiming === 'after_runtime_idle' ? { deliveryTiming: 'after_runtime_idle' } : {}),
      });
      const pendingDrainFailureMessage = readEagerPendingDrainFailureMessage(pendingDrainResult);
      if (pendingDrainFailureMessage) {
        await publishPromptLoopStatus(opts, pendingDrainFailureMessage);
      }
      pendingFreshSessionSystemPrompt = eagerStart.startedFreshSessionForTurn;
    }
    opts.onStartupSettled?.();

    // The pop path's wait for the next queued provider input: it materializes server-pending
    // rows into the queue and observes queue, metadata, and admission wakes.
    const waitForNextQueuedPermissionModeMessage = async (): Promise<
      MessageBatch<QueuedPermissionModeMessage['mode'], PermissionModeQueuedPrompt> | null
    > => {
      const next = await inputConsumer.waitForNextInput({
        takeInputForGroupRefusal: true,
        readQueuedFollowWakeLocalIds: () => readFollowWakeQueuePrefix(opts.messageQueue.readDispatchableMessages())
          .map(follow => follow.localInputId),
        abortSignal: opts.getAbortSignal(),
        beforeCollectQueuedBatch: async () => {
          // The metadata wake is armed by the input consumer before this callback runs. Re-read
          // the already-projected snapshot here so an update that landed during post-turn
          // lifecycle work cannot fall between the previous sync and the next one-shot wait.
          syncOverridesFromMetadata();
          await flushIdleOverrides();
          opts.messageQueue.discardMatching((queuedMessage, queuedMode) =>
            isQueuedPromptAlreadyLocallyConsumed(opts.session, queuedMessage, queuedMode, opts.agentMessageType),
          );
        },
        beforePendingMaterialize: opts.beforePendingMaterialize,
        onMetadataUpdate: async () => {
          // The session client raises this wake only after the pushed (or tuple-refreshed)
          // state is applied to its snapshot; re-reading the snapshot here fetched what it
          // already held. Turn boundaries keep their own freshness read.
          syncOverridesFromMetadata();
          await flushIdleOverrides();
        },
      });
      if (!next) return null;
      const companions = readFollowWakeQueuePrefix(opts.messageQueue.readDispatchableMessages(), next.message);
      return companions.length === 0 ? next : { ...next, message: {
        ...next.message, followDeliveries: [...next.message.followDeliveries ?? [], ...companions],
      } };
    };

    while (!opts.shouldExit()) {
      let attempt: QueuedPermissionModeMessage | null = null;
      try {
      // A seed the provider already ACCEPTED must be retired before any further provider input
      // is admitted. The admission boundary retries the same idempotent settler once; while the
      // retirement keeps failing, nothing is dispatched and nothing is consumed. The loop
      // parks without taking queue custody and wakes when another input seeks admission or on
      // shutdown. Each wake re-runs this gate before any dispatch, so a recovered write admits
      // queued input without reapplying the seed.
      // Capture the queue edge before the retirement attempt. Input can arrive while that
      // async write is settling; using the later park-entry depth would miss that wake.
      const queuedDepthBeforeRetirementAttempt = opts.messageQueue.size();
      const unsettledRetirementOutcome = opts.replaySeedRetirement
        ? (opts.getAbortSignal().aborted
          // Shutdown with a possibly-outstanding retirement stays blocked. The park returns
          // immediately on the aborted signal and the loop's exit check ends it.
          ? 'failed' as const
          : await opts.replaySeedRetirement.settleBeforeAdmitting())
        : null;
      if (unsettledRetirementOutcome === 'failed') {
        await parkUntilPromptRecovery({
          messageQueue: opts.messageQueue,
          session: opts.session,
          queuedDepthBeforeAttempt: queuedDepthBeforeRetirementAttempt,
          abortSignal: opts.getAbortSignal(),
        });
        continue;
      }

      let message: QueuedPermissionModeMessage | null = pending;
      pending = null;

    if (!message) {
      let next: MessageBatch<QueuedPermissionModeMessage['mode'], PermissionModeQueuedPrompt> | null;
      const queuedDepthBeforeClaim = opts.messageQueue.size();
      try {
        next = await waitForNextQueuedPermissionModeMessage();
      } catch (error) {
        if (!(error instanceof PendingQueueMaterializationAuthError)) throw error;
        logger.debug('[INPUT-CONSUMER] Parking permission-mode prompt loop after pending materialization auth failure');
        await parkUntilPromptRecovery({
          messageQueue: opts.messageQueue,
          session: opts.session,
          queuedDepthBeforeAttempt: queuedDepthBeforeClaim,
          abortSignal: opts.getAbortSignal(),
        });
        continue;
      }
      if (!next) continue;
      message = { ...next, abortSignal: opts.getAbortSignal() };
    }
    if (!message) continue;
    attempt = message;
    const discardUnavailablePeer = (localId: string): PermissionModeQueuedPrompt | undefined =>
      message.discardCollectedInput?.(prompt => prompt !== message.opener && prompt.localId === localId);
    const inputAbortSignal = message.abortSignal;
    const wasClaimStopped = (prompt: PermissionModeQueuedPrompt): boolean =>
      prompt[claimedPendingInputOriginal]?.some(original =>
        original.localId === prompt.localId && stopsClaimedForegroundInput(original.admissionSignal)) ?? false;
    const settleStoppedInput = async (stopped: QueuedPermissionModeMessage): Promise<void> => {
      // The retiring Session client returns claims that never reached the Agent.
      const opener = stopped.opener ?? stopped.message;
      if (opts.shouldExit() || (!stopsClaimedForegroundInput(stopped.abortSignal) && !wasClaimStopped(opener))) return;
      await observePreTurnFailureSettlement({
        session: opts.session,
        message: opener,
        error: { ...stoppedProviderInputRejection.diagnostic, retryable: stoppedProviderInputRejection.retryable,
          reason: stoppedProviderInputRejection.reason },
      });
    };
    if (inputAbortSignal.aborted || wasClaimStopped(message.opener ?? message.message)) {
      await settleStoppedInput(message);
      continue;
    }
    const readRequestedModelSelection = () => message.mode.modelSelection ?? opts.readArmedModelSelection?.() ?? null;
    const hasModelChange = () => {
      const requested = readRequestedModelSelection();
      return requested !== null && opts.isActivePromptModelSelection?.(requested) === false;
    };
    const waitForConnectedPool = async (
      heldMessage: QueuedPermissionModeMessage,
      reason: ProviderInputGroupUnavailableError['reason'],
    ) => {
      const localIds = normalizePermissionModeQueuedPromptLocalIds(heldMessage.message);
      await inputConsumer.waitForPreparationRetry(localIds, async () => {
        await opts.onPromptFailure?.(new ProviderInputGroupUnavailableError(reason, localIds),
          { preparingPrompt: false, startupPhase: 'turn_start' });
        await opts.sendReady();
        await inputConsumer.waitUntilProviderInputAdmitted({ abortSignal: inputAbortSignal, hasModelChange });
      });
      if (inputAbortSignal.aborted) {
        await settleStoppedInput(heldMessage);
      } else {
        pending = heldMessage;
      }
    };
    const admission = inputConsumer.readProviderInputAdmission();
    if (admission.kind === 'action_required' && admission.reason !== 'generation_pending'
      && !message.message.hostContextOnly && !hasModelChange()) {
      await waitForConnectedPool(message, admission.reason);
      continue;
    }
    turnInFlight = true;
    // Optional quiet inputs keep queue custody until their exact original
    // occurrence reaches the provider. A local command, blocked user input or
    // omitted context must leave them available to the next real turn.
    for (const follow of message.message.followDeliveries ?? []) {
      if (opts.messageQueue.isClosed()) break;
      if (follow.localInputId === message.message.localId) continue;
      const retained: PermissionModeQueuedPrompt = { text: '', localId: follow.localInputId,
        ...(follow.userMessageSeq === null ? {} : { userMessageSeq: follow.userMessageSeq }),
        followDeliveries: [follow] };
      if (!isNextTurnContextQueuedPrompt(retained)) continue;
      opts.messageQueue.discardMatching(prompt => prompt.localId === follow.localInputId
        && Boolean(prompt.followDeliveries?.some(item => item.localInputId === follow.localInputId)));
      opts.messageQueue.push(retained, { permissionMode: message.mode.permissionMode });
    }
    const inputPreparationStartedAt = performance.now();
    const queuedDepthBeforePreparation = opts.messageQueue.size();
    logger.infoFile('[PermissionModePromptLoop] Input collected', {
      sessionId: opts.session.sessionId,
      localIds: normalizePermissionModeQueuedPromptLocalIds(message.message),
    });

    if (isQueuedPromptAlreadyLocallyConsumed(opts.session, message.message, message.mode, opts.agentMessageType)) {
      message.returnCollectedInputs?.(() => false);
      continue;
    }

    const causalAuthority = message.mode.causalPermissionAuthority;
    const readCallerInputFailure = (): PreTurnFailure | null => {
      const constraints = message.mode.callerInputConstraints;
      if (!constraints) return null;
      const effectiveModel = readRequestedModelSelection() ?? opts.readActiveModelSelection?.() ?? 'automatic';
      const code = !isModelRefGrantedV1(constraints, effectiveModel)
        ? 'model_not_granted'
        : !isPermissionModeGrantedV1(constraints, message.mode.permissionMode)
          ? 'permission_mode_not_granted' : null;
      return code ? { code, message: CALLER_INPUT_REFUSALS[code], retryable: false, reason: code } : null;
    };
    // Reject before permission mutation/reset, then recheck under provider dispatch custody.
    const callerInputFailure = readCallerInputFailure();
    if (callerInputFailure) {
      await observePreTurnFailureSettlement({ session: opts.session, message: message.opener ?? message.message, error: callerInputFailure });
      await publishPromptLoopAgentMessage(opts, { type: 'message', message: callerInputFailure.message });
      await opts.sendReady();
      continue;
    }

    // An Agent may refuse to go on in this message's mode or settings. The turn below reports that as the
    // message's own failure, so the message waits with the reason and the Session stays usable.
    let refusedPreparation: Readonly<{ error: unknown; localCommand?: true }> | null = null;
    try {
      if (await opts.session.refreshScopedModelBindingBeforeInput?.()) snapshotFreshForNextPromptBoundary = true;
      await opts.session.captureUsageLimitRecoveryPreference?.(message.message);
    } catch (error) {
      refusedPreparation = { error };
    }
    // Plan can be chosen just before the message is sent, so read it before deciding what this turn may write.
    if (!refusedPreparation) await ensureFreshSessionSnapshotBeforeTurnBestEffort();
    let readOnlyPlanWorkspace = readsOnlyInPlan();
    // Plan confines the provider without replacing the permission mode admitted for this input.
    let runtimePermissionMode: PermissionMode = readOnlyPlanWorkspace ? 'read-only' : message.mode.permissionMode;
    opts.permissionHandler.setPermissionMode(runtimePermissionMode);

    let runtimeRestartModeHash = readRuntimeRestartModeHash(message.mode, readOnlyPlanWorkspace);
    // The opening already bound a workspace policy, even before we record the first turn's settings.
    const restartSettingsChanged = currentRuntimeRestartModeHash === null
      ? readOnlyPlanWorkspace !== openedReadOnlyPlanWorkspace
      : runtimeRestartModeHash !== currentRuntimeRestartModeHash;
    let permissionModeRequiresRestart = false;
    const sessionIsFresh = nextSessionIsFresh;
    // A native conversation may already exist before it has handled a prompt.
    // Once a replacement was opened in the admitted mode, dispatch verifies its configuration.
    const freshConversationNeedsMode = sessionIsFresh
      && (causalAuthority || openedPermissionMode !== undefined)
      && openedPermissionMode !== runtimePermissionMode;
    if (!refusedPreparation && (wasStarted || freshConversationNeedsMode) && !restartSettingsChanged && !reopensRuntimeForRecovery()
      && runtimePermissionModeApplied !== runtimePermissionMode) {
      try {
        const outcome = await opts.runtime.updateSessionRuntimeConfig({ permissionMode: runtimePermissionMode });
        // Legacy Agents may return void while preparing their first prompt, including on resume.
        if (outcome?.diagnostic?.code === 'acp_default_mode_restore_unsupported') {
          refusedPreparation = { error: Object.assign(new Error(outcome.diagnostic.message), {
            code: 'acp_permission_intent_unsupported',
          }) };
        } else if ((outcome || sessionIsFresh || currentRuntimeRestartModeHash === null) && isRuntimeConfigUpdateOutcomeApplied(outcome)) {
          runtimePermissionModeApplied = runtimePermissionMode;
        } else {
          permissionModeRequiresRestart = true;
        }
      } catch (error) {
        // A fresh conversation applies the mode again at dispatch.
        if (!sessionIsFresh) refusedPreparation = { error };
      }
    }
    const runtimeRestartRequired = !runtimeNeedsBindingRecovery
      // An Agent that opened in Plan by itself still needs the confined opening, before its first turn too.
      && ((restartSettingsChanged && (wasStarted || readOnlyPlanWorkspace !== openedReadOnlyPlanWorkspace)) || permissionModeRequiresRestart);
    // A selected model and permission/settings change share one admitted
    // replacement, after the model owner has admitted the requested target.
    if (runtimeRestartRequired && !refusedPreparation && !readRequestedModelSelection()) {
      const nextSessionOpenIntent = readReopenIntent(!sessionIsFresh);

      opts.messageBuffer.addMessage(`Restarting ${opts.providerName} session (permission settings changed)…`, 'status');
      await opts.onBeforeReset?.({ reason: 'mode_change' });
      resetAssistantTextSnapshotTurnScope(opts.session, 'mode_change');
      await opts.permissionHandler.reset({ scope: 'agent_restart' });
      try {
        await replaceRuntimeForPrompt({ ...nextSessionOpenIntent, admittedPermissionMode: runtimePermissionMode });
      } catch (error) {
        refusedPreparation = { error };
      }
      if (!refusedPreparation) {
        currentRuntimeRestartModeHash = runtimeRestartModeHash;
        openedReadOnlyPlanWorkspace = readOnlyPlanWorkspace;
        wasStarted = false;
        nextSessionIsFresh = nextSessionOpenIntent.kind === 'create';
        if (nextSessionIsFresh) lastDeliveredSessionSystemPrompt = null;
        pendingSessionSystemPromptDelivery = null;
        runtimePermissionModeApplied = null;
        pendingFreshSessionSystemPrompt = false;
        await opts.onAfterReset?.({ reason: 'mode_change' });
        opts.setThinking(false);
        opts.keepAlive();
        await opts.onAfterLoopBoundary?.({ reason: 'mode_change_reset' });

        pending = message;
        continue;
      }
    }

    // A refused restart leaves the Agent with its earlier settings, so the next message has to ask again.
    if (!refusedPreparation) currentRuntimeRestartModeHash = runtimeRestartModeHash;
    syncOverridesFromMetadata();
    await overrideSync.flushPendingAfterStart();
    if (inputAbortSignal.aborted) {
      await settleStoppedInput(message);
      continue;
    }
    if (!message.mode.suppressUserEcho && !message.userEchoPublished) {
      opts.messageBuffer.addMessage(message.message.displayText ?? message.message.text, 'user');
      message.userEchoPublished = true;
    }

    const providerPromptAlreadyResolved = message.mode.providerPromptAlreadyResolved === true;
    const special = providerPromptAlreadyResolved
      ? { type: null } as const
      : parseSpecialCommand(message.message.text);
    const accountCommandNotice = providerPromptAlreadyResolved
      ? null
      : describeProviderAccountSlashCommand(opts.agentMessageType, message.message.text, opts.providerName);
    if (accountCommandNotice) {
      message.returnCollectedInputs?.(() => false);
      opts.session.markPendingProviderInputDispatched(normalizePermissionModeQueuedPromptLocalIds(message.message));
      await publishPromptLoopStatus(opts, accountCommandNotice).catch((error: unknown) => {
        logger.debug('[PermissionModePromptLoop] Could not publish the account command notice', error);
      });
      observeLocalSpecialCommandSettlement({
        session: opts.session,
        message: message.message,
      });
      confirmLocallyConsumedPrompt(opts.session, message.message);
      await opts.sendReady();
      continue;
    }
    if (special.type === 'clear' && !refusedPreparation) {
      opts.session.markPendingProviderInputDispatched(normalizePermissionModeQueuedPromptLocalIds(message.message));
      opts.messageBuffer.addMessage(`Resetting ${opts.providerName} session…`, 'status');
      await opts.onBeforeReset?.({ reason: 'clear' });
      resetAssistantTextSnapshotTurnScope(opts.session, 'clear');
      await opts.permissionHandler.reset();
      try {
        await replaceRuntimeForPrompt({ kind: 'create', admittedPermissionMode: runtimePermissionMode });
      } catch (error) {
        refusedPreparation = { error, localCommand: true };
      }
      if (!refusedPreparation) {
        lastDeliveredSessionSystemPrompt = null;
        pendingSessionSystemPromptDelivery = null;
        wasStarted = false;
        nextSessionIsFresh = true;
        runtimePermissionModeApplied = null;
        pendingFreshSessionSystemPrompt = false;
        await opts.onAfterReset?.({ reason: 'clear' });
        opts.setThinking(false);
        opts.keepAlive();
        opts.messageBuffer.addMessage('Session reset.', 'status');
        await opts.onAfterLoopBoundary?.({ reason: 'clear_reset' });
        observeLocalSpecialCommandSettlement({
          session: opts.session,
          message: message.message,
        });
        confirmLocallyConsumedPrompt(opts.session, message.message);
        await opts.sendReady();
        continue;
      }
    }

    let shouldSendReady = true;
    let suppressFlushTurnFailure = false;
    let beganTurn = false;
    let endHandedOverTurn: (() => void) | undefined;
    let handledPreTurnFailure = false;
    // The input was withdrawn before dispatch: nothing reached the provider,
    // so no turn, no ACK and no ready/finished notification is manufactured.
    let inputWithdrawnBeforeTurn = false;
    const settleInputStoppedBeforeTurn = async (stopped: QueuedPermissionModeMessage): Promise<void> => {
      if (beganTurn || !inputAbortSignal.aborted || opts.shouldExit()) return;
      inputWithdrawnBeforeTurn = true;
      shouldSendReady = false;
      await settleStoppedInput(stopped);
    };
    let currentCheckpointMessageId: string | null = null;
    let assistantTextSnapshotScope: AssistantTextSnapshotTurnScope | null = null;
    let readReadyTurnContext: (() => ReadyNotificationTurnContext | undefined) | undefined;
    // Retiring the replay seed belongs to provider ACCEPTANCE of the prompt the seed was
    // prefixed to — not to that prompt's turn completing. Once the provider has taken
    // custody the seed is in its context whether the turn then completes, aborts, errors,
    // or the backend is disposed. Gating retirement on the send returning leaves the seed
    // live for any runtime whose send spans the whole turn, and the next message re-carries
    // the entire carry-over context. Retirement therefore starts at the acceptance signal
    // and is drained in this iteration's `finally` so a later failure still settles it.
    let pendingReplaySeedSettlement: (() => Promise<ReplaySeedSettlementOutcome>) | null = null;
    let replaySeedSettlement: Promise<ReplaySeedSettlementOutcome> | null = null;
    let releaseUndispatchedReplaySeed: (() => Promise<void>) | null = null;
    const releaseReplaySeedBeforeProviderDispatch = async (): Promise<void> => {
      const release = releaseUndispatchedReplaySeed;
      if (!release) return;
      releaseUndispatchedReplaySeed = null;
      pendingReplaySeedSettlement = null;
      await release();
    };
    // Idempotent: the first call takes the pending settler, so a runtime that both signals
    // acceptance and then returns normally retires exactly once.
    const confirmProviderAccepted = (): void => {
      const settle = pendingReplaySeedSettlement;
      if (!settle) return;
      pendingReplaySeedSettlement = null;
      // The seed owner reports its own failures through the outcome and never rejects; the
      // promise is drained below so retirement is durable before the next prompt is read.
      replaySeedSettlement = opts.replaySeedRetirement
        ? opts.replaySeedRetirement.settleOnProviderAcceptance(settle)
        : settle();
    };
    const drainReplaySeedSettlement = async (): Promise<void> => {
      const settlement = replaySeedSettlement;
      if (!settlement) return;
      replaySeedSettlement = null;
      await settlement;
    };
    let promptFailurePhase = 'runtime_start';
    observePermissionModeWhileTurnRuns();
    try {
      if (refusedPreparation) throw refusedPreparation.error;
      // Recovery reopens the model that was running. Another one chosen meanwhile opens through its own
      // admission below: the old model cannot open with the binding the Home holds for the new one.
      const recoverySelection = reopensRuntimeForRecovery() ? readRequestedModelSelection() : null;
      const successorSelection = recoverySelection && opts.isActivePromptModelSelection?.(recoverySelection) === false
        ? recoverySelection : null;
      if (reopensRuntimeForRecovery() && !successorSelection) {
        // A failed replacement can leave the previous native lifetime closed.
        // Reopen for the new input with current startup instructions and Provider binding admission.
        await reopenRuntimeForRecovery(runtimePermissionMode);
        openedReadOnlyPlanWorkspace = readOnlyPlanWorkspace;
        if (!readOnlyPlanWorkspace && readsOnlyInPlan()) {
          // The Agent stayed in Plan. This message still needs the confined opening.
          readOnlyPlanWorkspace = true;
          runtimePermissionMode = 'read-only';
          runtimeRestartModeHash = readRuntimeRestartModeHash(message.mode, readOnlyPlanWorkspace);
          await reopenRuntimeForRecovery(runtimePermissionMode);
          openedReadOnlyPlanWorkspace = true;
          currentRuntimeRestartModeHash = runtimeRestartModeHash;
        }
        pendingSessionSystemPromptDelivery = null;
      }
      inputAbortSignal.throwIfAborted();
      const promptDeliveryIdentity = readQueuedPromptDeliveryIdentity(message.message);
      const localIds = [...promptDeliveryIdentity.localIds];
      const userMessageSeqs = [...promptDeliveryIdentity.userMessageSeqs];
      let { userMessageSeq } = promptDeliveryIdentity;
      const localId = localIds[0] ?? null;
      currentCheckpointMessageId = localId ?? message.hash;
      if (!wasStarted) {
        const runtimeStart = await ensureRuntimeStarted();
        logger.infoFile('[PermissionModePromptLoop] Runtime startup settled', {
          sessionId: opts.session.sessionId, localId,
          durationMs: Math.round(performance.now() - inputPreparationStartedAt),
          exitRequested: runtimeStart.exitRequested,
        });
        if (runtimeStart.exitRequested) {
          shouldSendReady = false;
          return;
        }
        pendingFreshSessionSystemPrompt ||= runtimeStart.startedFreshSessionForTurn;
      }
      const providerNativeCommand = (special.type === null
        || (special.type === 'compact' && typeof opts.runtime.compactContext !== 'function'))
        && opts.runtime.isProviderNativeCommand?.(message.message.text) === true;
      const runProviderInputDispatch = async (
        dispatch: () => Promise<void>,
      ): Promise<'dispatched' | 'cancelled'> => {
        if (!inputConsumer) {
          await dispatch();
          return 'dispatched';
        }
        return (
          await inputConsumer.runProviderInputDispatch({
            abortSignal: inputAbortSignal,
            onGroupUnavailable: ({ reason }) => { throw new ProviderInputGroupUnavailableError(reason); },
            dispatch,
          })
        ).status;
      };
      const applyMessagePermissionMode = async (): Promise<void> => {
        opts.permissionHandler.setPermissionMode(runtimePermissionMode);
        if (runtimePermissionModeApplied !== runtimePermissionMode) {
          const outcome = await opts.runtime.updateSessionRuntimeConfig({ permissionMode: runtimePermissionMode });
          if (outcome?.diagnostic?.code === 'acp_default_mode_restore_unsupported') {
            throw Object.assign(new Error(outcome.diagnostic.message), { code: 'acp_permission_intent_unsupported' });
          }
          if (causalAuthority && !isRuntimeConfigUpdateOutcomeApplied(outcome)) {
            throw new PreTurnPromptFailure({
              code: 'permission_mode_not_granted', message: 'permission_mode_not_granted', retryable: false,
              reason: 'runtime_config_blocked',
              ...(outcome?.diagnostic ? { diagnostic: outcome.diagnostic } : {}),
            });
          }
          runtimePermissionModeApplied = runtimePermissionMode;
        }
      };
      const transitionAndDispatchProviderInput = async (
        dispatch: () => Promise<void>,
      ): Promise<'dispatched' | 'cancelled' | 'runner_restarting'> => {
        const failure = readCallerInputFailure();
        if (failure) throw new PreTurnPromptFailure(failure);
        const dispatchGrantedInput = async (
          routeModelChange?: Pick<SessionRouteModelTransitionDividerV2, 'from' | 'to'>,
        ): Promise<void> => {
          const failure = readCallerInputFailure();
          if (failure) throw new PreTurnPromptFailure(failure);
          inputAbortSignal.throwIfAborted();
          await applyMessagePermissionMode();
          inputAbortSignal.throwIfAborted();
          const localId = message.message.localId ?? localIds[0];
          if (routeModelChange && localId) {
            await opts.commitRouteModelTransitionDivider?.(localId, routeModelChange, inputAbortSignal);
          }
          await dispatch();
        };
        const requestedSelection = successorSelection ?? readRequestedModelSelection();
        if (!requestedSelection) {
          return await runProviderInputDispatch(dispatchGrantedInput);
        }
        if (!opts.transitionModelSelectionBeforePrompt) {
          throw createModelTransitionPreTurnFailure({
            status: 'owner_unavailable',
            reason: 'Structured model transition owner is unavailable',
          });
        }

        let dispatchStatus: 'dispatched' | 'cancelled' | null = null;
        let refusedReopen: unknown;
        let retiringRunner = false;
        // A held input can be stopped while it is waiting for model authorization.
        opts.setThinking(true);
        const transition = await opts.transitionModelSelectionBeforePrompt(
          requestedSelection,
          async (transferPromptAdmission, routeModelChange) => {
            dispatchStatus = (
              await transferPromptAdmission({
                abortSignal: inputAbortSignal,
                dispatch: () => dispatchGrantedInput(routeModelChange),
              })
            ).status;
          },
          { required: runtimeRestartRequired || successorSelection !== null,
            signal: inputAbortSignal,
            handOverUnsentInput: wait => inputConsumer.waitForPreparationRetry(localIds, async () => {
              retiringRunner = await wait();
            }),
            run: async () => {
            const intent = readReopenIntent(!runtimeRestartRequired || !sessionIsFresh);
            opts.messageBuffer.addMessage(`Restarting ${opts.providerName} session (model settings changed)…`, 'status');
            await opts.onBeforeReset?.({ reason: 'mode_change' });
            resetAssistantTextSnapshotTurnScope(opts.session, 'mode_change');
            await opts.permissionHandler.reset({ scope: 'agent_restart' });
            try {
              await replaceRuntimeForPrompt({
                ...intent,
                admittedPermissionMode: runtimePermissionMode,
                predecessorPreparationSignal: inputAbortSignal,
              });
              if (!readOnlyPlanWorkspace && readsOnlyInPlan()) {
                // The Agent stayed in Plan. This message still needs the confined opening.
                readOnlyPlanWorkspace = true;
                runtimePermissionMode = 'read-only';
                runtimeRestartModeHash = readRuntimeRestartModeHash(message.mode, readOnlyPlanWorkspace);
                await replaceRuntimeForPrompt({
                  ...intent,
                  admittedPermissionMode: runtimePermissionMode,
                  predecessorPreparationSignal: inputAbortSignal,
                });
              }
            } catch (error) {
              refusedReopen = error;
              throw error;
            }
            currentRuntimeRestartModeHash = runtimeRestartModeHash;
            openedReadOnlyPlanWorkspace = readOnlyPlanWorkspace;
            runtimePermissionModeApplied = null;
            pendingSessionSystemPromptDelivery = null;
            if (intent.kind === 'create') {
              lastDeliveredSessionSystemPrompt = null;
              pendingFreshSessionSystemPrompt = true;
            }
            // The native factory has reopened inside this prompt's custody.
            // Re-entering startup synchronizers here would await this proposal.
            await opts.onAfterReset?.({ reason: 'mode_change' });
            await opts.onAfterLoopBoundary?.({ reason: 'mode_change_reset' });
          } },
        ).finally(() => {
          if (!beganTurn) opts.setThinking(false);
        });
        if (!transition.ok) {
          // The Agent reopened for this message's permission or settings and refused them by name, or the
          // shared connection is off, withdrawn or gone. That refusal is the answer, as it is for a stopped
          // Session; no model was refused.
          if (transition.status === 'apply_failed' && ((runtimeRestartRequired && namesRefusedStart(refusedReopen))
            || namesRefusedShare(refusedReopen))) throw refusedReopen;
          throw createModelTransitionPreTurnFailure(transition);
        }
        if (dispatchStatus === null) {
          if (retiringRunner) return 'runner_restarting';
          throw new Error(
            'Structured model transition owner did not enter canonical prompt custody',
          );
        }
        return dispatchStatus;
      };
      if (special.type === 'compact' && !providerNativeCommand) {
        const dispatchCompactContext = async (): Promise<void> => {
          try {
            if (typeof opts.runtime.compactContext === 'function') {
              opts.session.markPendingProviderInputDispatched(localIds);
              await opts.runtime.compactContext(special.originalMessage ?? message.message.text.trim());
            } else {
              throw new Error('/compact is not supported by this runtime');
            }
          } catch (error) {
            if (isAbortLikeError(error)) throw error;
            await publishPromptLoopAgentMessage(opts, { type: 'message', message: opts.formatPromptErrorMessage(error) });
          }
        };
        const dispatchStatus = await transitionAndDispatchProviderInput(dispatchCompactContext);
        if (dispatchStatus === 'runner_restarting') break;
        if (dispatchStatus === 'cancelled') {
          shouldSendReady = false;
          continue;
        }
        opts.setThinking(false);
        opts.keepAlive();
        await opts.onAfterLoopBoundary?.({ reason: 'turn_completed' });
        if (shouldSendReady) {
          await opts.sendReady();
        }
        observeLocalSpecialCommandSettlement({
          session: opts.session,
          message: message.message,
        });
        confirmLocallyConsumedPrompt(opts.session, message.message);
        continue;
      }
      const dispatchProviderPrompt = async (): Promise<void> => {
        const preparationStartedAt = performance.now();
        let phaseStartedAt = preparationStartedAt;
        const recordPreparationPhase = (phase: string): void => {
          promptFailurePhase = phase;
          const now = performance.now();
          logger.infoFile('[PermissionModePromptLoop] Turn preparation phase', {
            phase, sessionId: opts.session.sessionId, localId,
            durationMs: Math.round(now - phaseStartedAt),
            elapsedMs: Math.round(now - preparationStartedAt),
            sinceInputCollectedMs: Math.round(now - inputPreparationStartedAt),
          });
          phaseStartedAt = now;
        };
        recordPreparationPhase('entered');
        activeCheckpointMessageId = currentCheckpointMessageId;
        activeCheckpointTurnId = null;
        activeCheckpointFinalStatus = 'unknown';
        const nowMs = Date.now();
        const resolveSessionPlan = !providerPromptAlreadyResolved && !providerNativeCommand;
        const explicitBaseOverride = resolveAppendSystemPromptBaseOverride(message.mode);
        const referenceServices = {
          sessionId: opts.session.sessionId,
          readAutomaticFixRounds: () => opts.session.readCurrentAutomaticFixRounds(),
          inertHappierText: (text: string) => makeHappierAuthoredPromptTextInertForSession(text, opts.session.getMetadataSnapshot()),
          uploadWorkspace: opts.uploadWorkspace,
          materializeDiscussionAttachmentsForDispatch: (input: Parameters<ApiSessionClient['materializeDiscussionAttachmentsForDispatch']>[0]) =>
            opts.session.materializeDiscussionAttachmentsForDispatch(input),
          catalogs: {
            readReferenceAction: opts.readReferenceAction,
            readWidgetMentions: opts.readWidgetMentions,
            readIndexedSkill: opts.readIndexedSkill,
            ...(typeof opts.runtime.listSkills === 'function' ? { listSkills: () => opts.runtime.listSkills!() } : {}),
            ...(typeof opts.runtime.listVendorPlugins === 'function' ? { listVendorPlugins: () => opts.runtime.listVendorPlugins!() } : {}),
          },
          ...(opts.runtime.resolveComposerReference ? { resolveComposerReference: (input: Parameters<StructuredInputComposerReferenceResolver['resolve']>[0]) => opts.runtime.resolveComposerReference!(input) } : {}),
          ...(opts.resolveComposerAttachmentForDispatch ? { resolveComposerAttachmentForDispatch: opts.resolveComposerAttachmentForDispatch } : {}),
        };
        // Overlap mutually independent turn-preparation reads (replay seed, structured input,
        // agent composition, and composition-independent prompt-plan sources) while preserving
        // exact error/custody ordering and passing resolved managedPluginIds as excludePluginIds.
        const replaySeedPromise = providerPromptAlreadyResolved || providerNativeCommand
          ? Promise.resolve(null)
          : resolveProviderPromptWithReplaySeed({
              session: opts.session,
              userText: message.message.text,
              allowSeed: special.type === null,
              localId,
              nowMs,
              refreshMetadataBeforeRead: false,
            });
        const inputContextPromise = resolveSessionInputForProviderDispatch({
          prompt: message.message, signal: inputAbortSignal,
          localId: localIds.length === 1 ? localId : null, services: referenceServices,
        });
        const agentCompositionPromise = providerNativeCommand
          ? Promise.resolve(undefined)
          : Promise.resolve().then(() => opts.resolveAgentCompositionBeforeDispatch?.({
              signal: inputAbortSignal,
            }));
        const deferredSessionPromptPlanPromise = resolveSessionPlan
          && opts.resolveFreshSessionSystemPrompt?.supportsDeferredExcludePluginIds === true
          ? Promise.resolve().then(() => opts.resolveFreshSessionSystemPrompt!({
              signal: inputAbortSignal,
              baseOverride: explicitBaseOverride,
              excludePluginIdsPromise: agentCompositionPromise.then((composition) => (
                composition?.managedPluginIds.length ? composition.managedPluginIds : undefined
              )),
            }))
          : null;
        void inputContextPromise.catch(() => undefined);
        void agentCompositionPromise.catch(() => undefined);
        void deferredSessionPromptPlanPromise?.catch(() => undefined);

        promptFailurePhase = 'replay_seed_resolution';
        const resolvedReplaySeed = await replaySeedPromise;
        pendingReplaySeedSettlement = resolvedReplaySeed?.settleOnProviderAcceptance ?? null;
        releaseUndispatchedReplaySeed = resolvedReplaySeed?.seedApplied
          ? resolvedReplaySeed.releaseUndispatchedSeed
          : null;
        promptFailurePhase = 'structured_input_resolution';
        const resolvedInputContext = await inputContextPromise;
        // The baseline needs none of the preparation below, so the person doesn't wait for it after that.
        // Input attachments are already in the folder and stay out of the Agent's changes.
        const checkpointBaseline = enqueueCheckpointHook(() => opts.checkpointLifecycle?.onBeforePromptDispatch?.({
          messageId: currentCheckpointMessageId!,
        }));
        // Replay and final dispatch measure the same required frame, including
        // selected evidence and file listings, in UTF-16 code units.
        promptFailurePhase = 'replay_seed_fitting';
        let replaySeedWasOmitted = false;
        const seedResolution = ((): { providerPrompt: string } => {
          if (!resolvedReplaySeed) return { providerPrompt: message.message.text };
          if (!resolvedReplaySeed.seedApplied) return resolvedReplaySeed;
          const requiredFrame = renderSessionInputProviderPrompt({ prompt: message.message,
            transformedUserText: '', providerNativeCommand, resolvedContext: resolvedInputContext });
          const fittedSeedText = fitHappierReplaySeedWithinTotalBudget({
            seedText: resolvedReplaySeed.seedText,
            // A persisted seed may have been sealed under a larger Account or
            // wire cap than this daemon allows. Even without a Session
            // reference it therefore goes through the one dispatch budget;
            // only the actual required input frame consumes a reservation.
            reservedChars: requiredFrame.length === 0 ? 0 : requiredFrame.length + 2,
            maxPromptChars: configuration.replaySeedMaxChars,
          });
          if (!fittedSeedText) {
            // The reservation left no room, so the provider gets the user's text
            // and none of the seed. Retiring it here would be the worst outcome
            // available: the consume updater blanks `seedText`, so the whole
            // replay context would be destroyed for a prompt that never carried
            // a byte of it. Undelivered means unsettled — the seed stays for the
            // next dispatch, which may well have room. Its durable dispatch association is
            // released for the same reason: this prompt may still be accepted, and an
            // association left behind would make that acceptance retire an undelivered seed.
            pendingReplaySeedSettlement = null;
            replaySeedWasOmitted = true;
            return { providerPrompt: message.message.text };
          }
          return {
            providerPrompt: `${fittedSeedText}\n\n${message.message.text}`,
          };
        })();
        if (replaySeedWasOmitted) {
          promptFailurePhase = 'replay_seed_release';
          await releaseReplaySeedBeforeProviderDispatch();
        }
        recordPreparationPhase('replay_seed');
        promptFailurePhase = 'agent_composition';
        const agentComposition = await agentCompositionPromise;
        recordPreparationPhase('agent_composition');
        const effectiveAgentCompositionPrompt =
          typeof agentComposition?.prompt === 'string'
            ? agentComposition.prompt.trim()
            : '';
        snapshotFreshForNextPromptBoundary = false;
        promptFailurePhase = 'session_prompt_plan';
        const freshSessionSystemPrompt = deferredSessionPromptPlanPromise
          ? await deferredSessionPromptPlanPromise
          : resolveSessionPlan
            ? await opts.resolveFreshSessionSystemPrompt?.({
                signal: inputAbortSignal,
                baseOverride: explicitBaseOverride,
                ...(agentComposition?.managedPluginIds.length
                  ? { excludePluginIds: agentComposition.managedPluginIds }
                  : {}),
              })
            : undefined;
        recordPreparationPhase('session_prompt_plan');
        const effectiveAppendSystemPrompt = typeof freshSessionSystemPrompt === 'string'
          ? freshSessionSystemPrompt.trim()
          : '';
        if (resolveSessionPlan) opts.resolveFreshSessionSystemPrompt?.assertPreparedPlanCurrent?.();
        const planDeliveryState = resolveSessionPlan ? opts.readSessionPromptPlanDeliveryState?.() : undefined;
        const marker = planDeliveryState?.marker;
        const nativeMarker = planDeliveryState?.nativeDeliveredMarker;
        const nativeStartup = opts.runtime.readSessionStartupInstructions?.();
        if (nativeStartup || nativeMarker) hasNativeStartupPlan = true;
        const planChanged = lastDeliveredSessionSystemPrompt === null
          || effectiveAppendSystemPrompt !== lastDeliveredSessionSystemPrompt.text
          || (marker !== undefined && (marker.id !== lastDeliveredSessionSystemPrompt.marker?.id
            || marker.revision !== lastDeliveredSessionSystemPrompt.marker?.revision));
        const canReopenForNativePlan = planDeliveryState?.startupInstructionsSupported === true
          && opts.runtime.readSessionStartupInstructionsSupport?.() !== false
          && planDeliveryState.revisionChanges === 'resume';
        const nativePlanMatches = () => {
          const startup = opts.runtime.readSessionStartupInstructions?.();
          return planDeliveryState?.startupInstructionsSupported === true
            && (startup?.instructions ?? '') === effectiveAppendSystemPrompt.normalize('NFC')
            && (!effectiveAppendSystemPrompt || marker === undefined
              || (startup?.id === marker.id && startup.revision === marker.revision));
        };
        let preparedNativePlan = lastDeliveredSessionSystemPrompt === null && nativePlanMatches();
        const lostNativePlan = lastDeliveredSessionSystemPrompt?.native === true && !nativePlanMatches();
        if (resolveSessionPlan && canReopenForNativePlan
          && !preparedNativePlan && (planChanged || lostNativePlan)) {
          const startupInstructions = effectiveAppendSystemPrompt
            ? AgentSessionStartupInstructionsV1Schema.parse({
                ...(marker ?? { v: 1, id: 'happier.coding_session_plan', revision: ++nativeSessionPlanRevision }),
                instructions: effectiveAppendSystemPrompt.normalize('NFC'),
              }) : null;
          // A preserved terminal host retains old startup text. Close only the native runtime
          // incarnation and reopen the same conversation through its canonical factory.
          opts.resolveFreshSessionSystemPrompt?.assertPreparedPlanCurrent?.();
          await replaceRuntimeForPrompt({
            ...readReopenIntent(), startupInstructions, admittedPermissionMode: runtimePermissionMode,
          }, 'session_closed');
          if (startupInstructions) {
            nativeSessionPlanRevision = startupInstructions.revision;
            hasNativeStartupPlan = true;
          }
          preparedNativePlan = startupInstructions === null || nativePlanMatches();
        }
        recordPreparationPhase('native_plan_delivery');
        const deliveredNatively = preparedNativePlan
          || (!planChanged && !lostNativePlan && lastDeliveredSessionSystemPrompt?.native === true)
          || (planDeliveryState?.startupInstructionsSupported === true
          && marker !== undefined && nativeMarker !== undefined
          && marker.id === nativeMarker.id && marker.revision === nativeMarker.revision);
        const shouldApplyFreshSessionSystemPrompt = resolveSessionPlan && !deliveredNatively
          && (pendingFreshSessionSystemPrompt || planChanged || lostNativePlan);
        // Happier's own instructions keep quoted slash commands inert for an Agent that runs them
        // anywhere in a prompt; the user's message (inside the seed resolution) keeps its bytes.
        const inertHappierText = (text: string): string =>
          makeHappierAuthoredPromptTextInertForSession(text, opts.session.getMetadataSnapshot());
        const providerPrompt = [
          shouldApplyFreshSessionSystemPrompt && effectiveAppendSystemPrompt.length > 0
            ? [
                (hasNativeStartupPlan || (Boolean(opts.initialResumeId)
                  && planDeliveryState?.startupInstructionsSupported === true)) && !canReopenForNativePlan
                  ? 'These instructions supersede the Happier startup instructions and any earlier Happier session plan.'
                  : '',
                inertHappierText(effectiveAppendSystemPrompt),
              ].filter(Boolean).join('\n\n')
            : '',
          effectiveAgentCompositionPrompt ? inertHappierText(effectiveAgentCompositionPrompt) : '',
          seedResolution.providerPrompt,
        ].filter((part) => part.length > 0).join('\n\n');
        const transformedDispatchPrompt = providerNativeCommand
          ? message.message.text
          : await transformAgentContextPromptBeforeDispatch({
              transformAgentContextBeforeDispatch: opts.transformAgentContextBeforeDispatch,
              signal: inputAbortSignal,
              errorPolicy: opts.transformAgentContextErrorPolicy,
              sessionId: opts.session.sessionId,
              agentId: opts.agentMessageType,
              prompt: providerPrompt,
              timestampMs: nowMs,
            });
        // Composer references and attachments carry durable identity only, so their current
        // provider projection is reconstructed here — at the single host dispatch choke
        // point, after the queue has drained and immediately before the provider call.
        // Resolving at admission would freeze a snapshot for however long the message sits
        // in the permission-mode queue.
        recordPreparationPhase('agent_context_transform');
        const includesSystemPromptVerbatim = shouldApplyFreshSessionSystemPrompt && transformedDispatchPrompt === providerPrompt;
        const sessionSystemPrompt = resolveSessionPlan && (deliveredNatively || includesSystemPromptVerbatim
          || (!planChanged && !shouldApplyFreshSessionSystemPrompt && lastDeliveredSessionSystemPrompt?.includedVerbatim))
          ? effectiveAppendSystemPrompt : undefined;
        const preparedDispatch = await prepareSessionInputForProviderDispatch({
          prompt: message.message,
          mode: message.mode,
          transformedUserText: transformedDispatchPrompt,
          providerNativeCommand,
          signal: inputAbortSignal,
          localId: localIds.length === 1 ? localId : null,
          resolvedContext: resolvedInputContext,
          services: {
            ...referenceServices,
            reconcileSessionInputForProviderDispatch: input => opts.session.reconcileSessionInputForProviderDispatch(input),
            ...(opts.readActiveModelSelection ? { modelRequest: { scope: modelRequestScope,
              startupInstructions: effectiveAppendSystemPrompt,
              toolSelection: agentComposition ? { managedPluginIds: agentComposition.managedPluginIds,
                selectedTools: agentComposition.selectedTools, selectedToolBindings: agentComposition.selectedToolBindings } : null,
              readSelection: () => projectSessionModelTransitionRequestedSelectionV1(opts.readActiveModelSelection!()) } } : {}),
            sessionSystemPrompt,
            ...(includesSystemPromptVerbatim
              ? { injectedPromptComponents: opts.readSessionPromptPlanComposition?.()?.components } : {}),
            retainPromptComposition: async composition => {
              await opts.session.enqueueSessionEventCommitted({ type: 'prompt-composition', composition });
            },
          },
        });
        recordPreparationPhase('input_preparation');
        const requiredProviderContextForBudget = preparedDispatch.requiredProviderContextForBudget;
        // Interceptable runtimes dispatch during capture; their first write-like
        // tool joins this baseline. Observable runtimes must capture before send.
        // Follow authorization remains the final admission before native dispatch.
        if (opts.runtime.setBeforeToolExecution) {
          opts.runtime.setBeforeToolExecution(async toolName => {
            if (!isDefaultWriteLikeToolName(toolName)) return;
            await checkpointBaseline;
            opts.runtime.setBeforeToolExecution?.(null);
          });
        } else {
          await checkpointBaseline;
        }
        recordPreparationPhase('checkpoint');

        const requestedBy = preparedDispatch.reusesTurnAdmission || !opts.turnRequester
          ? message.message.actionRequestAttributionV1
          : await opts.turnRequester.resolve(message.message, inputAbortSignal);
        const hostContextOnly = message.message.hostContextOnly;
        const followDeliveries = message.message.followDeliveries ?? [];
        const openerFollowDelivery = localId === null ? undefined
          : followDeliveries.find(follow => follow.localInputId === localId);
        const collectedFollows = followDeliveries.some(follow => follow.collectedSessionMessage);
        const prepareContext = async (deliveries: typeof followDeliveries) => await prepareHostContext?.({
          signal: inputAbortSignal,
          requiredPrompt: requiredProviderContextForBudget,
          ...(localId ? { localId } : {}),
          ...(deliveries.length ? { followDeliveries: deliveries } : {}),
          ...(hostContextOnly?.kind === 'worker_update' ? {
            contextOnlyWorkerUpdate: hostContextOnly.update,
            ...(localId ? { contextOnlyWorkerLocalId: localId } : {}),
          } : {}),
        }) ?? null;
        const withdrawnFollowLocalInputIds = new Set<string>();
        const recheckFollowContext = async (prepared: HostPreparedContext | null) => {
          const admitted = !prepared?.recheckAdmission || await prepared.recheckAdmission(inputAbortSignal);
          for (const id of prepared?.withdrawnFollowLocalInputIds ?? []) withdrawnFollowLocalInputIds.add(id);
          return admitted ? prepared : null;
        };
        // Required workflow text is already FIN-materialized, not optional context.
        let preparedHostContext: HostPreparedContext | null = null;
        if (hostContextOnly?.kind === 'session_follow') {
          preparedHostContext = hostContextOnly.prepared;
        } else if (hostContextOnly?.kind !== 'workflow_step' && !providerNativeCommand && localId) {
          if (hostContextOnly) {
            preparedHostContext = await prepareContext(followDeliveries);
          } else if (!collectedFollows) {
            preparedHostContext = await recheckFollowContext(await prepareContext(followDeliveries));
          } else {
            try {
              preparedHostContext = await recheckFollowContext(await prepareContext(followDeliveries));
            } catch (error) {
              logger.debug('[Session Follow] Could not prepare collected reports', { error });
            }
            const retryDeliveries = followDeliveries.some(follow => !follow.collectedSessionMessage)
              ? followDeliveries.filter(follow => !follow.collectedSessionMessage)
              : openerFollowDelivery ? [openerFollowDelivery] : [];
            const openerNeedsRetry = openerFollowDelivery !== undefined
              && !preparedHostContext?.representedFollowLocalInputIds?.includes(openerFollowDelivery.localInputId);
            if ((!preparedHostContext || openerNeedsRetry) && !inputAbortSignal.aborted && retryDeliveries.length) {
              preparedHostContext = await recheckFollowContext(await prepareContext(retryDeliveries));
            }
          }
        }
        const withdrawFollowInput = (localId: string) =>
          opts.session.withdrawSessionInputBeforeProviderDispatch({ localId, signal: inputAbortSignal });
        const keepForNextTurn = new Set<string>();
        for (const follow of followDeliveries) {
          if (!withdrawnFollowLocalInputIds.has(follow.localInputId) || follow.localInputId === localId) continue;
          if (follow.collectedSessionMessage) {
            try {
              if (await withdrawFollowInput(follow.localInputId)) discardUnavailablePeer(follow.localInputId);
              else keepForNextTurn.add(follow.localInputId);
            } catch (error) {
              keepForNextTurn.add(follow.localInputId);
              logger.debug('[Session Follow] Could not reconcile an omitted collected report', { error });
            }
            continue;
          }
          if (!await withdrawFollowInput(follow.localInputId)) continue;
          opts.messageQueue.discardMatching(prompt => prompt.localId === follow.localInputId
            && Boolean(prompt.followDeliveries?.some(item => item.localInputId === follow.localInputId)));
        }
        if (localId && withdrawnFollowLocalInputIds.has(localId)) {
          if (!await withdrawFollowInput(localId)) {
            throw new FollowPreparationFailure({ code: 'session_follow_withdrawal_unavailable',
              message: 'The followed request withdrawal could not be confirmed', retryable: true,
              reason: 'provider_unavailable_before_acceptance' });
          }
          inputWithdrawnBeforeTurn = true;
          return;
        }
        if (message.message.followDeliveries?.some(delivery => delivery.localInputId === message.message.localId)
          && !preparedHostContext?.representedFollowLocalInputIds?.includes(localId ?? '')) {
          // Losing the route also removes the source observation, so hydration
          // cannot prove withdrawal. Pending still owns that exact original.
          if (localId && await opts.session.reconcileSessionInputForProviderDispatch({ localId, signal: inputAbortSignal }) === 'withdrawn') {
            inputWithdrawnBeforeTurn = true;
            return;
          }
          throw new FollowPreparationFailure({ code: 'session_follow_context_unavailable',
            message: 'Follow context is unavailable before provider dispatch', retryable: true,
            reason: 'provider_unavailable_before_acceptance' });
        }
        const contextOnlyWorkerUpdate = hostContextOnly?.kind === 'worker_update'
          ? preparedHostContext?.contextOnlyWorkerUpdate === undefined
            ? hostContextOnly.update
            : preparedHostContext.contextOnlyWorkerUpdate
          : null;
        if (hostContextOnly?.kind === 'worker_update' && !contextOnlyWorkerUpdate) {
          if (preparedHostContext?.contextOnlyWorkerDisposition === 'deferred'
            && await hostContextOnly.recheckAdmission(inputAbortSignal)
            && !inputAbortSignal.aborted) {
            inputConsumer.deferContextOnlyInput({ ...message, isolate: true });
          }
          inputWithdrawnBeforeTurn = true;
          return;
        }
        if (hostContextOnly) {
          const result = await inputConsumer.finalizeContextOnlyInput({
            batch: { ...message, isolate: true },
            abortSignal: inputAbortSignal,
            recheck: async () => {
              if (hostContextOnly.kind === 'session_follow') {
                return await hostContextOnly.prepared.recheckAdmission(inputAbortSignal);
              }
              if (hostContextOnly.kind === 'worker_update') {
                return await hostContextOnly.recheckAdmission(inputAbortSignal)
                  && (await preparedHostContext?.recheckAdmission?.(inputAbortSignal) ?? true);
              }
              const identity = { localInputId: hostContextOnly.localInputId };
              const deliverable = await hostContextOnly.isWorkflowStepDeliverable(identity);
              if (!deliverable || hostContextOnly.withdrawal.isWithdrawn(identity)) {
                await hostContextOnly.withdrawal.reportWorkflowStepWithdrawn(identity);
                return false;
              }
              return true;
            },
            commit: async () => {
              if (hostContextOnly.kind !== 'workflow_step') {
                await hostContextOnly.commitHostEvent([
                  ...(contextOnlyWorkerUpdate && localId ? [{ localId, update: contextOnlyWorkerUpdate }] : []),
                  ...(preparedHostContext?.workerUpdateEvents ?? []),
                ]);
                return true;
              }
              return await hostContextOnly.withdrawal.claimDispatch(
                { localInputId: hostContextOnly.localInputId },
                hostContextOnly.commitHostEvent,
              );
            },
          });
          if (result !== 'committed') {
            inputWithdrawnBeforeTurn = true;
            return;
          }
        }
        const representedFollowDeliveries = message.message.followDeliveries?.filter(follow =>
          preparedHostContext?.representedFollowLocalInputIds?.includes(follow.localInputId)) ?? [];
        const collectedMessages = message.message.collectedSessionMessages ?? [];
        const unrepresentedFollow = collectedMessages.filter(item => item.kind === 'follow'
          && !preparedHostContext?.representedFollowLocalInputIds?.includes(item.localId));
        const omittedFollowIds = new Set(unrepresentedFollow.map(item => item.localId));
        for (const item of unrepresentedFollow) {
          if (withdrawnFollowLocalInputIds.has(item.localId)) continue;
          try {
            const relinquished = typeof item.claimUpdatedAt === 'number'
              ? await opts.session.returnInputForPreparation(item.localId, item.claimUpdatedAt, inputAbortSignal)
              : await opts.session.reconcileSessionInputForProviderDispatch({ localId: item.localId,
                signal: inputAbortSignal }) === 'withdrawn';
            if (relinquished) {
              message.discardCollectedInput?.(prompt => prompt.localId === item.localId);
              continue;
            }
          } catch (error) {
            logger.debug('[Session Follow] Could not reconcile an omitted collected report', { error });
          }
          keepForNextTurn.add(item.localId);
        }
        // Settlement and replay custody for omitted reports belong to their next turn.
        if (omittedFollowIds.size) {
          const omittedSeqs = new Set(unrepresentedFollow.map(item => item.userMessageSeq));
          message.message = { ...message.message, localIds: localIds.filter(id => !omittedFollowIds.has(id)),
            userMessageSeqs: userMessageSeqs.filter(seq => !omittedSeqs.has(seq)),
            [claimedPendingInputOriginal]: message.message[claimedPendingInputOriginal]
              ?.filter(original => !omittedFollowIds.has(original.localId)) };
        }
        const representedPendingInputs = [
          ...collectedMessages.flatMap(item => item.kind === 'message'
            ? [{ localId: item.localId, userMessageSeq: item.userMessageSeq }] : []),
          ...(providerNativeCommand ? [] : message.message.fileReviewNoteContext ?? []).flatMap(note => note.localId
            ? [{ localId: note.localId, userMessageSeq: note.userMessageSeq }] : []),
          ...representedFollowDeliveries.map(follow => ({ localId: follow.localInputId, userMessageSeq: follow.userMessageSeq,
            ...(follow.delivery.delivery === 'wake' && !follow.quietFollowReport && !follow.collectedSessionMessage
              ? { settleAfterPrimary: true as const } : {}) })),
          ...(message.message.returnedAnswerContext ?? []).flatMap(answer => answer.localId
            ? [{ localId: answer.localId, userMessageSeq: answer.userMessageSeq }] : []),
        ].filter(input => input.localId !== localId);
        // Native grammar stays first; the canonical resolved context follows as arguments.
        const dispatchPrompt = preparedDispatch.renderPrompt({
          ...(preparedHostContext && !providerNativeCommand
            ? { sessionFollowUpdates: preparedHostContext.updates, workerUpdates: preparedHostContext.workerUpdates,
              ...(preparedHostContext.orderHeldReportsByFinish ? { orderHeldReportsByFinish: preparedHostContext.orderHeldReportsByFinish } : {}),
              collectedFollowPromptEntries: preparedHostContext.collectedFollowPromptEntries,
              ...(preparedHostContext.userTextPlacement ? { userTextPlacement: preparedHostContext.userTextPlacement } : {}) }
            : {}),
          ...(contextOnlyWorkerUpdate && !providerNativeCommand ? { workerUpdates: [contextOnlyWorkerUpdate, ...(preparedHostContext?.workerUpdates ?? [])] } : {}),
          // Only exact originals re-admitted by the Follow owner earn native
          // representation, including quiet originals joining a real input.
          runFollowDeliveries: representedFollowDeliveries,
        }, providerNativeCommand ? undefined : preparedHostContext?.prepareLiveWorkPrompt);

        const resolvedStructuredInput = preparedDispatch.structuredInput;
        // Pending owns a result for each original. Native admits only the turn's opener.
        const nativeLocalIds = collectedMessages.length && localId !== null ? [localId] : localIds;
        const nativeUserMessageSeqs = collectedMessages.length
          ? message.message.userMessageSeq == null ? [] : [message.message.userMessageSeq]
          : userMessageSeqs;
        const nativeUserMessageSeq = collectedMessages.length ? message.message.userMessageSeq ?? null : userMessageSeq;
        const promptDeliveryMeta = {
          ...(message.message.workStartPlanModeUpdatedAt !== undefined
            ? { workStartPlanModeUpdatedAt: message.message.workStartPlanModeUpdatedAt } : {}),
          ...(message.message.workStartPreferencesV1 ? { workStartPreferencesV1: message.message.workStartPreferencesV1 } : {}),
          ...(message.message.discussionAddressing ? { discussionAddressing: message.message.discussionAddressing } : {}),
          ...(requestedBy ? { actionRequestAttributionV1: requestedBy } : {}),
          ...(hostContextOnly?.kind === 'worker_update' && hostContextOnly.requestLocalId
            ? { requestLocalId: hostContextOnly.requestLocalId } : {}),
          ...(message.message.sealedGitIdentityV1 ? { sealedGitIdentityV1: message.message.sealedGitIdentityV1 } : {}),
          ...(localId === null ? {} : { localId }),
          ...(nativeLocalIds.length === 0 ? {} : { localIds: nativeLocalIds }),
          ...(nativeUserMessageSeq === null ? {} : { userMessageSeq: nativeUserMessageSeq }),
          ...(nativeUserMessageSeqs.length === 0 ? {} : { userMessageSeqs: nativeUserMessageSeqs }),
          ...(resolvedStructuredInput
            ? { structuredInput: resolvedStructuredInput }
            : {}),
          ...(message.message.followsSessionPolicy && !hostContextOnly
              && requestedBy === message.message.actionRequestAttributionV1
            ? { followsSessionPolicy: true as const } : {}),
          // The sender's own confirmation doesn't carry over to another person's turn.
          ...(message.message[nativePendingVerifiedPresentWriter] && requestedBy === message.message.actionRequestAttributionV1
            ? { [nativePendingVerifiedPresentWriter]: message.message[nativePendingVerifiedPresentWriter] } : {}),
          ...(message.message.causalPermissionAuthority
            ? { causalPermissionAuthority: message.message.causalPermissionAuthority }
            : {}),
        };
        // Reference/catalog resolution is fail-closed prompt preparation. Starting a runtime
        // turn before it succeeds would leave providers with an active lifecycle that never
        // received a prompt when current access is denied.
        opts.setActiveAgentCompositionToolSelection?.(
          agentComposition?.managedPluginIds.length
            ? {
                managedPluginIds: agentComposition.managedPluginIds,
                selectedTools: agentComposition.selectedTools,
                selectedToolBindings: agentComposition.selectedToolBindings,
              }
            : null,
        );
        // Awaited context and checkpoint preparation can withdraw the resolved plan.
        if (resolveSessionPlan) opts.resolveFreshSessionSystemPrompt?.assertPreparedPlanCurrent?.();
        recordPreparationPhase('host_context');
        if (!hostContextOnly) await preparedHostContext?.commitWorkerUpdateEvents?.();
        const withdrawnLocalId = await preparedDispatch.assertAdmission(message.message.localIds);
        if (withdrawnLocalId !== null) {
          if (discardUnavailablePeer(withdrawnLocalId)) message.returnCollectedInputs?.(() => true);
          inputWithdrawnBeforeTurn = true;
          return;
        }
        inputAbortSignal.throwIfAborted();
        assistantTextSnapshotScope = beginAssistantTextSnapshotTurnScope(opts.session);
        const readyTurnContext = opts.onBeforeTurnBegin?.(message.message, assistantTextSnapshotScope);
        if (typeof readyTurnContext === 'function') readReadyTurnContext = readyTurnContext;
        opts.runtime.beginTurnLifecycle();
        beganTurn = true;
        const togetherOpeningLocalId = readTogetherOpeningLocalId(message.message, localId, requestedBy, opts.session);
        startActiveTurnPendingPump(togetherOpeningLocalId);
        const acknowledgeHostContextAccepted = (pendingSettlement?: Promise<void>): void => {
          if (!localId) return;
          if (hostContextOnly && hostContextOnly.kind !== 'session_follow') hostContextOnly.acknowledgeAccepted();
          preparedHostContext?.acknowledgeAccepted(message.message.hostContextOnly
            ? { kind: 'context_only_wake', eventLocalId: localId }
            : { kind: 'admitted_input', localInputId: localId, userMessageSeq }, pendingSettlement);
        };
        if (localId) {
          // Home can assign the transcript sequence after the provider accepts a claimed Pending input.
          const titleInput = opts.prepareAcceptedTitleInput && !hostContextOnly && !providerNativeCommand
            && !providerPromptAlreadyResolved && message.message.text.trim()
            && (userMessageSeq !== null || opts.session.hasPendingProviderInput(localId))
            ? opts.prepareAcceptedTitleInput(message.message) : undefined;
          const sessionSystemPromptDelivery = shouldApplyFreshSessionSystemPrompt || preparedNativePlan
            ? { text: effectiveAppendSystemPrompt, ...(marker ? { marker } : {}),
                ...(preparedNativePlan ? { native: true } : {}), includedVerbatim: includesSystemPromptVerbatim } : null;
          if (sessionSystemPromptDelivery) pendingSessionSystemPromptDelivery = sessionSystemPromptDelivery;
          opts.registerProviderAcceptedEffect(
            localId,
            pendingReplaySeedSettlement || preparedHostContext || hostContextOnly || sessionSystemPromptDelivery || titleInput
              ? (pendingSettlement) => {
                  if (pendingReplaySeedSettlement) confirmProviderAccepted();
                  acknowledgeHostContextAccepted(pendingSettlement);
                  titleInput?.();
                  if (sessionSystemPromptDelivery && pendingSessionSystemPromptDelivery === sessionSystemPromptDelivery) {
                    lastDeliveredSessionSystemPrompt = sessionSystemPromptDelivery;
                    pendingSessionSystemPromptDelivery = null;
                    pendingFreshSessionSystemPrompt = false;
                  }
                }
              : null,
            representedPendingInputs,
          );
        }
        for (const follow of representedFollowDeliveries) {
          if (follow.localInputId === localId) continue;
          opts.registerProviderAcceptedEffect(follow.localInputId, (pendingSettlement) => {
            preparedHostContext?.acknowledgeAccepted({ kind: 'admitted_input',
              localInputId: follow.localInputId, userMessageSeq: follow.userMessageSeq }, pendingSettlement);
          });
        }
        const markProviderSend = (): void => {
          // A transport failure after this point can have a provider effect.
          opts.session.markPendingProviderInputDispatched([
            ...localIds.filter(id => !omittedFollowIds.has(id)), ...representedPendingInputs.map(input => input.localId),
          ]);
          releaseUndispatchedReplaySeed = null;
          message.returnCollectedInputs?.(prompt => prompt.localId !== null && keepForNextTurn.has(prompt.localId));
          for (const follow of representedFollowDeliveries) {
            opts.messageQueue.discardMatching(prompt => prompt.localId === follow.localInputId
              && Boolean(prompt.followDeliveries?.some(item => item.localInputId === follow.localInputId)));
          }
          for (const answer of message.message.returnedAnswerContext ?? []) {
            if (!answer.localId) continue;
            opts.messageQueue.discardMatching(prompt => prompt.localId === answer.localId
              && prompt.returnedAnswer?.delivery === 'next_turn');
          }
          for (const note of providerNativeCommand ? [] : message.message.fileReviewNoteContext ?? []) {
            if (!note.localId) continue;
            opts.messageQueue.discardMatching(prompt => prompt.localId === note.localId && prompt.fileReviewNote !== undefined);
          }
          void preparedDispatch.retainComposition({ deliveryKind: 'newTurn', observedAtMs: Date.now(), turnId: null });
        };
        const returnUnrepresentedCollectedInputs = (): void => {
          const representedIds = new Set(representedPendingInputs.map(input => input.localId));
          message.returnCollectedInputs?.(prompt => prompt !== message.opener
            && (prompt.localId === null || !representedIds.has(prompt.localId)));
        };
        const sendWithNativeAdmission = async (canReopenTeamBinding: boolean): Promise<void> => {
          try {
            await opts.runtime.sendTurnPrompt(dispatchPrompt, {
              ...promptDeliveryMeta,
              onBeforeProviderSend: markProviderSend,
              hostRetainsInputOnAdmissionFailure: error => {
                if ((canReopenTeamBinding && isStaleTeamEndpointAdmissionRefusal(error))
                    || isConnectedServicePoolAdmissionPending(error) || isDirectCredentialWithdrawalAdmissionRefusal(error)) {
                  return true;
                }
                returnUnrepresentedCollectedInputs();
                return false;
              },
            });
          } catch (error) {
            // Stop settles the represented originals before send. After send, markProviderSend has already drained this set.
            if (isAbortLikeError(error) && readActionErrorCodeV1(error) !== DIRECT_SIGN_IN_REFUSED_RESTART) {
              returnUnrepresentedCollectedInputs();
            }
            throw error;
          }
        };
        recordPreparationPhase('native_send_entered');
        const nativeAdmission = localId !== null && Boolean(opts.runtime.readActiveTurnAdmissionWitness);
        if (!nativeAdmission) markProviderSend();
        const providerSend = nativeAdmission
          ? sendWithNativeAdmission(true)
          : Object.keys(promptDeliveryMeta).length === 0
            ? opts.runtime.sendTurnPrompt(dispatchPrompt)
            : opts.runtime.sendTurnPrompt(dispatchPrompt, promptDeliveryMeta);
        // Runtime adapters update exact steerability synchronously when provider dispatch
        // acquires a live turn. Re-check only at that lifecycle edge; no cadence or inferred
        // turn-in-flight state is allowed to start the Pending pump.
        startActiveTurnPendingPump(togetherOpeningLocalId);
        try {
          await providerSend;
        } catch (error) {
          if (!nativeAdmission || !isStaleTeamEndpointAdmissionRefusal(error)) throw error;
          // Admission proved there was no native dispatch. Keep this input's
          // custody while reopening through the ordinary Team binding owner.
          stopActiveTurnPendingPump();
          beganTurn = false;
          inputAbortSignal.throwIfAborted();
          await reopenRuntimeForRecovery(runtimePermissionMode, opts.runtime.readSessionStartupInstructions?.());
          inputAbortSignal.throwIfAborted();
          await applyMessagePermissionMode();
          opts.runtime.beginTurnLifecycle();
          beganTurn = true;
          const reopenedSend = sendWithNativeAdmission(false);
          startActiveTurnPendingPump(togetherOpeningLocalId);
          await reopenedSend;
        }
        recordPreparationPhase('native_send_returned');
        // Some Agents answer a message only when they speak or finish. They have it now, so they work now;
        // a refusal has already withdrawn this witness.
        const handedOver = opts.runtime.readActiveTurnAdmissionWitness?.();
        if (localId && handedOver?.inputId === localId) endHandedOverTurn = opts.onInputHandedOver?.(handedOver.turnId);
        // Provider transport custody alone cannot settle replay or Follow effects. The
        // mandatory localId-correlated delivery outcome port owns that exact decision.
        await drainReplaySeedSettlement();
      };
      const dispatchStatus = await transitionAndDispatchProviderInput(dispatchProviderPrompt);
      if (dispatchStatus === 'runner_restarting') break;
      if (dispatchStatus === 'cancelled') {
        shouldSendReady = false;
        await settleInputStoppedBeforeTurn(message);
        continue;
      }
    } catch (error) {
      if (error instanceof ProviderInputGroupUnavailableError) {
        await releaseReplaySeedBeforeProviderDispatch().catch(() => undefined);
        handledPreTurnFailure = true;
        shouldSendReady = false;
        turnInFlight = false;
        await waitForConnectedPool(message, error.reason);
        continue;
      }
      const awaitingPool = isConnectedServicePoolAdmissionPending(error);
      const directCredentialWithdrawn = isDirectCredentialWithdrawalAdmissionRefusal(error);
      if (awaitingPool || directCredentialWithdrawn) {
        stopActiveTurnPendingPump();
        beganTurn = false;
      }
      if (!beganTurn && inputAbortSignal.aborted) {
        await settleInputStoppedBeforeTurn(message);
        continue;
      }
      observeBindingRefusal(error);
      const preparation = readStructuredInputPreparationFailure(error);
      const failureBeforeEffect = !beganTurn && !isAbortLikeError(error) ? readPreTurnFailure(error) : null;
      const withdrawalCause = directCredentialWithdrawn ? readSessionRuntimeFailureCause(error) : null;
      const preTurnFailure: PreTurnFailure | null = withdrawalCause && failureBeforeEffect
        ? { ...failureBeforeEffect, reason: TEAM_ACCESS_REMOVED, retryable: false,
          diagnostic: { code: 'session_team_credential_binding_rejected', severity: 'error' as const,
            details: { source: 'team_credential', failureCause: withdrawalCause } } }
        : failureBeforeEffect;
      const followPreparationFailed = error instanceof FollowPreparationFailure;
      // Ordinary messages collected behind an unreadable report go on without it.
      let followCanWait = followPreparationFailed
        && !message.message.collectedSessionMessages?.some(item => item.kind === 'message');
      if (followCanWait) {
        // Preserve the order of queued Follow reports and let other inputs through.
        // Home still counts the Follow originals already claimed by this host.
        let claimedFollowCount = message.message[claimedPendingInputOriginal]?.length ?? 0;
        for (const queued of opts.messageQueue.readDispatchableMessages()) {
          if (!queued.followDeliveries?.some(follow => follow.localInputId === queued.localId)) {
            followCanWait = false;
            break;
          }
          claimedFollowCount += queued[claimedPendingInputOriginal]?.length ?? 0;
        }
        const pendingQueue = opts.session.getPendingQueueState?.();
        if (pendingQueue && countMaterializablePendingRows(pendingQueue) > claimedFollowCount) followCanWait = false;
      }
      // The daemon refused the connection before dispatch. Retry preparation
      // so it can acquire a new invocation from the replacement daemon.
      const managedServiceCause = preTurnFailure?.code === 'plugin_managed_service_establishment_failed'
        ? readSessionRuntimeFailureCause(error, 'turn_start')?.actionCause : undefined;
      const daemonRefusedBeforeDispatch = managedServiceCause?.phase === 'agent_runtime.daemon_connect'
        && managedServiceCause.errorCode === 'ECONNREFUSED';
      if (awaitingPool || daemonRefusedBeforeDispatch
        || (preTurnFailure?.retryable && (followCanWait || isStructuredInputPreparationPending(error)))) {
        await releaseReplaySeedBeforeProviderDispatch().catch(() => undefined);
        // No native effect occurred. Keep this exact input in the existing loop
        // custody instead of durably blocking it and publishing a failed turn.
        // Each event or paced retry re-runs full preparation/currentness checks.
        // Reuse offline reconnection's 5s..60s jittered policy with saturation at
        // ten failures (not an attempt cap); no separate prompt retry budget.
        message.preparationFailureCount = (message.preparationFailureCount ?? 0) + 1;
        opts.setThinking(false);
        opts.keepAlive();
        logger.infoFile('[PermissionModePromptLoop] Prompt preparation waiting for recovery', {
          code: 'preparation_pending',
        });
        const preparationRetryDelayMs = resolveOfflineReconnectionBackoffDelayMs(message.preparationFailureCount);
        await inputConsumer.waitForPreparationRetry(normalizePermissionModeQueuedPromptLocalIds(message.message), () => parkUntilPromptRecovery({
          messageQueue: opts.messageQueue,
          session: opts.session,
          queuedDepthBeforeAttempt: queuedDepthBeforePreparation,
          abortSignal: inputAbortSignal,
          preparationRetryDelayMs,
        }));
        if (inputAbortSignal.aborted) {
          await settleInputStoppedBeforeTurn(message);
          continue;
        }
        pending = message;
        handledPreTurnFailure = true;
        shouldSendReady = false;
        continue;
      }
      if (followPreparationFailed) shouldSendReady = false;
      let reportedStartupRejection = false;
      if (preTurnFailure) {
        const refusedPeer = error instanceof SessionInputDispatchAdmissionError && error.localId
          ? discardUnavailablePeer(error.localId) : undefined;
        if (refusedPeer) message.returnCollectedInputs?.(() => true);
        const failedInput = refusedPeer ?? message.opener ?? message.message;
        const issue = refusedPreparation?.localCommand || !preTurnFailure.reason
          ? classifyPrimarySessionRuntimeIssue({
            provider: opts.agentMessageType,
            cause: 'session_error',
            error,
            preparingPrompt: promptFailurePhase !== 'runtime_start',
            startupPhase: 'turn_start',
          })
          : null;
        const dependencyFailure: Pick<PreTurnFailure, 'reason'> = {
          reason: error instanceof StructuredInputComposerAttachmentResolutionError
            ? 'provider_rejected_before_acceptance'
            : issue?.code === 'attachment_unavailable' ? issue.code : 'runtime_config_blocked',
        };
        const causeCode = issue?.failureCause?.code ?? issue?.code;
        const preDispatchCode = isPreDispatchInputRejectionCodeV1(causeCode) ? causeCode : undefined;
        const settlement: PreTurnFailure = { ...(issue?.source === 'dependency_failure'
            ? { ...preTurnFailure, ...dependencyFailure }
            : issue ? { ...preTurnFailure, code: preDispatchCode ?? issue.code, message: issue.sanitizedPreview,
                ...(preDispatchCode ? { reason: preDispatchCode } : {}) }
              : preTurnFailure), ...(issue ? { diagnostic: {
                code: issue.source === 'dependency_failure'
                  ? preparation?.code ?? issue.code : preDispatchCode ?? issue.code,
                severity: 'error' as const,
                message: preparation?.message ?? issue.sanitizedPreview,
                details: { v: 1, source: issue.source, ...(issue.failureCause ? { failureCause: issue.failureCause } : {}) },
              } } : {}) };
        if (opts.onPromptFailure && issue?.failureCause?.phase === 'client_start'
          && settlement.diagnostic && !message.message.hostContextOnly && !isRuntimeTurnFailureAlreadySurfaced(error)) {
          const [firstInputId, ...otherInputIds] = readQueuedPromptDeliveryIdentity(failedInput).localIds;
          if (firstInputId !== undefined) {
            // Publish the exact input's diagnostic before Home settles its Reply.
            reportedStartupRejection = true;
            try {
              await opts.onPromptFailure(error, {
                preparingPrompt: promptFailurePhase !== 'runtime_start', startupPhase: 'turn_start',
                startupRejection: { kind: 'input-rejected', sessionId: opts.session.sessionId,
                  inputIds: [firstInputId, ...otherInputIds], emittedAtMs: issue.occurredAt,
                  diagnostic: settlement.diagnostic, retryable: settlement.retryable },
              });
            } catch {
              logger.infoFile('[PermissionModePromptLoop] Could not publish the startup diagnostic');
            }
          }
        }
        if (refusedPreparation?.localCommand && issue) {
          observeLocalSpecialCommandSettlement({
            session: opts.session,
            message: message.message,
            localCommandFailure: issue,
          });
          confirmLocallyConsumedPrompt(opts.session, message.message);
        } else {
          await observePreTurnFailureSettlement({
            session: opts.session,
            message: failedInput,
            error: settlement,
          });
        }
      }
      if (
        strictInitialResumePending
        && !(error instanceof StrictInitialResumeError)
        && !isAbortLikeError(error)
        && isAgentNativeResumeIdentityMismatchError(error)
      ) {
        await reportStrictInitialResumeFailure(error);
        strictInitialResumePending = false;
        const formatted = opts.formatPromptErrorMessage(error);
        opts.messageBuffer.addMessage(`Resume failed; cannot continue: ${formatted}`, 'status');
        await publishPromptLoopAgentMessage(opts, {
          type: 'message',
          message: `Resume failed; cannot continue: ${formatted}`,
        });
        shouldSendReady = false;
        suppressFlushTurnFailure = true;
        throw new StrictInitialResumeError('Strict initial resume failed', error);
      }
      if (error instanceof StrictInitialResumeError) {
        shouldSendReady = false;
        suppressFlushTurnFailure = true;
        throw error;
      }
      if (!isAbortLikeError(error) && !isRuntimeTurnFailureAlreadySurfaced(error)) {
        const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
        const planFailure = promptFailurePhase === 'session_prompt_plan'
          ? readSessionRuntimeFailureCause(error) : undefined;
        const modelTransitionFailure = error instanceof PreTurnPromptFailure ? error.modelTransition : undefined;
        logger.infoFile('[PermissionModePromptLoop] Prompt failed', {
          sessionId: opts.session.sessionId,
          localId: normalizePermissionModeQueuedPromptLocalIds(message.message)[0] ?? null,
          phase: promptFailurePhase,
          errorClass: diagnostic.errorClass,
          errorCode: preparation?.code ?? planFailure?.actionCause?.errorCode ?? planFailure?.code
            ?? (error instanceof PreTurnPromptFailure ? error.settlement.code : diagnostic.errorCode),
          ...(modelTransitionFailure ? { modelTransitionFailure } : {}),
          ...(planFailure?.actionCause ? { actionPhase: planFailure.actionCause.phase } : {}),
          sourceLocations: projectProviderFailureSourceLocations(diagnostic),
          ...(preparation?.preparationCause ? { preparationCause: preparation.preparationCause } : {}),
        });
        if (!reportedStartupRejection && !followPreparationFailed) {
          await opts.onPromptFailure?.(error, {
            preparingPrompt: !beganTurn && promptFailurePhase !== 'runtime_start',
            startupPhase: beganTurn ? 'turn' : 'turn_start',
          });
        }
        handledPreTurnFailure = !beganTurn;
      }
    } finally {
      // The seed owner reports release failure and retains the association for reconciliation.
      await releaseReplaySeedBeforeProviderDispatch().catch(() => undefined);
      try {
        if (beganTurn) {
          if (suppressFlushTurnFailure) {
            try {
              await opts.runtime.waitForTurnCompletion();
            } catch {}
          } else {
            // A turn-completion failure (e.g. a classified terminal injection/acceptance failure
            // from the Claude unified host) must NOT escape the loop into a process-killing fatal:
            // surface it to the transcript and let the loop re-enter on the next queued message.
            // Abort-like errors are the shutdown signal and are re-thrown so teardown proceeds.
            try {
              await opts.runtime.waitForTurnCompletion();
              strictInitialResumePending = false;
            } catch (completionError) {
              if (isAbortLikeError(completionError)) {
                throw completionError;
              }
              observeBindingRefusal(completionError);
              if (await reportStrictInitialResumeFailure(completionError)) {
                shouldSendReady = false;
                suppressFlushTurnFailure = true;
                throw new StrictInitialResumeError('Strict initial resume failed', completionError);
              }
              // A generic completion failure is loop-local. It cannot prove a
              // requested native identity mismatched, so it must not erase the
              // native-return record or turn into a strict identity failure.
              strictInitialResumePending = false;
              if (!isRuntimeTurnFailureAlreadySurfaced(completionError)) {
                if (opts.onPromptFailure) {
                  await opts.onPromptFailure(completionError, { preparingPrompt: false, startupPhase: 'turn' });
                } else {
                  await publishPromptLoopAgentMessage(opts, {
                    type: 'message',
                    message: opts.formatPromptErrorMessage(completionError),
                  });
                }
              }
            }
          }
        }
      } finally {
        // Keep the selection live for every provider tool call in this turn,
        // then clear it before the loop can admit the next prompt.
        opts.setActiveAgentCompositionToolSelection?.(null);
        endHandedOverTurn?.();
        stopActiveTurnPendingPump();
        stopObservingPermissionMode();
        turnInFlight = false;
      }
      // Exact provider acceptance can arrive while waitForTurnCompletion is pending. Drain only
      // after that boundary so the next prompt cannot read replaySeedV1 before the accepted
      // prompt's metadata settlement has completed. Rejected or ambiguous input never invokes
      // the registered effect and therefore leaves the seed live.
      await drainReplaySeedSettlement();
      if (beganTurn) {
        if (currentCheckpointMessageId && !activeCheckpointTurnId) {
          activeCheckpointTurnId = currentCheckpointMessageId;
          await enqueueCheckpointHook(() => opts.checkpointLifecycle?.onTurnStarted?.({
            messageId: currentCheckpointMessageId!,
            turnId: activeCheckpointTurnId!,
          }));
        }
        if (currentCheckpointMessageId && activeCheckpointTurnId) {
          const checkpointMessageId = currentCheckpointMessageId;
          const checkpointTurnId = activeCheckpointTurnId;
          const checkpointFinalSequence = activeCheckpointFinalSequence;
          await enqueueCheckpointHook(() => opts.checkpointLifecycle?.onTurnFinal?.({
            messageId: checkpointMessageId,
            turnId: checkpointTurnId,
            status: activeCheckpointFinalStatus,
            ...(checkpointFinalSequence === undefined ? {} : { sequence: checkpointFinalSequence }),
          }));
        } else if (currentCheckpointMessageId) {
          await enqueueCheckpointHook(() => opts.checkpointLifecycle?.onTurnAbortedBeforeStart?.({
            messageId: currentCheckpointMessageId!,
          }));
        }
        activeCheckpointMessageId = null;
        activeCheckpointTurnId = null;
        activeCheckpointFinalStatus = 'unknown';
        activeCheckpointFinalSequence = undefined;
        // Metadata updates can arrive while we're mid-turn.
        syncOverridesFromMetadata();
        opts.setThinking(false);
        opts.keepAlive();
        await opts.onAfterLoopBoundary?.({ reason: 'turn_completed' });
        if (shouldSendReady) {
          const ready = readReadyTurnContext?.();
          if (ready?.completedTurn || !readReadyTurnContext) await opts.sendReady(ready);
        }
        completeAssistantTextSnapshotTurnScope(opts.session, assistantTextSnapshotScope);
      } else if (handledPreTurnFailure || inputWithdrawnBeforeTurn) {
        if (currentCheckpointMessageId) {
          await enqueueCheckpointHook(() => opts.checkpointLifecycle?.onTurnAbortedBeforeStart?.({
            messageId: currentCheckpointMessageId!,
          }));
        }
        activeCheckpointMessageId = null;
        activeCheckpointTurnId = null;
        activeCheckpointFinalStatus = 'unknown';
        activeCheckpointFinalSequence = undefined;
        opts.setThinking(false);
        opts.keepAlive();
        if (handledPreTurnFailure && shouldSendReady && !opts.onBeforeTurnBegin) {
          await opts.sendReady();
        }
      }
    }
      } finally {
        stopObservingPermissionMode();
        turnInFlight = false;
        // An internal retry keeps the same batch. Its opener owns any other pre-send failure.
        if (attempt && attempt !== pending) attempt.returnCollectedInputs?.(prompt => prompt !== attempt?.opener);
        inputConsumer.releaseInputBatch();
      }
  }

  } finally {
    resetAssistantTextSnapshotTurnScope(opts.session, 'session_end');
    unsubscribeCheckpointRuntimeMessages();
    opts.runtime.setBeforeToolExecution?.(null);
    await enqueueCheckpointHook(() => opts.checkpointLifecycle?.onSessionEnd?.());
  }
}
