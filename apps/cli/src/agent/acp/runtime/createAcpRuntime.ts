import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { applyAcpModelSelection } from '@/agent/acp/applyAcpModelSelection';
import { reconcileAcpCatalogRows } from '@/agent/acp/reconcileAcpCatalogRows';

import { logger } from '@/ui/logger';
import type { AgentBackend, AgentMessage, McpServerConfig } from '@/agent';
import type { AgentPromptPayload } from '@/agent/core/AgentPromptPayload';
import type { AgentCancelOptions } from '@/agent/core/AgentBackend';
import type { InFlightSteerPromptOptions } from '@/agent/runtime/permission/bindPermissionModeQueue';
import type { CatalogAgentId } from '@/backends/types';
import {
  AcpPromptSubmissionPhaseError,
  type AcpBackend,
  type AcpPermissionHandler,
  type AcpPromptSubmissionEvidence,
  type AcpPromptSubmissionOptions,
  type SessionConfigOption,
} from '@/agent/acp/AcpBackend';
import type { AcpFailedTurnContinuationDecider, AcpTurnOutcome } from '@/agent/acp/backend/turn/_types';
import { readTurnFailureContinuation, resolveRecoverableTurnFailureRetryDecision } from '@/agent/runtime/session/recoverableTurnFailurePolicy';
import { GENERIC_CONTINUATION_RESUME_PROMPT } from '@/daemon/connectedServices/continuation/continuationResumePrompt';
import type { StopReason } from '@agentclientprotocol/sdk';
import type { MessageBuffer } from '@/ui/ink/messageBuffer';
import {
  handleAcpModelOutputDelta,
  handleAcpStatusRunning,
} from '@/agent/acp/bridge/acpCommonHandlers';
import {
  isModelOutputSegmentBoundary,
  reconcileModelOutput,
  resetModelOutputSegment,
  type ModelOutputReconciliationState,
} from '@/agent/core/reconcileModelOutput';
import { createAcpAgentMessageForwarder } from '@/agent/acp/bridge/createAcpAgentMessageForwarder';
import type { AcpSendFn } from '@/agent/acp/bridge/acpSessionForwarding';
import { isThinkingToolName } from '@/agent/acp/bridge/thinkingToolCall';
import { recordToolTraceEvent } from '@/agent/tools/trace/toolTrace';
import { normalizeAvailableCommands, publishSlashCommandsToMetadata } from '@/agent/acp/commands/publishSlashCommands';
import { importAcpReplayHistoryV1 } from '@/agent/acp/history/importAcpReplayHistory';
import { importAcpReplaySidechainV1 } from '@/agent/acp/history/importAcpReplaySidechain';
import { abortPendingAcpPermissionRequests } from '@/agent/acp/backend/permissions/acpPermissionFinalization';
import { createCatalogAcpBackend } from '@/agent/acp/createCatalogAcpBackend';
import { extractAcpMediaContentBlocks } from '@/agent/acp/media/extractAcpMediaContentBlocks';
import type { AcpRuntimeSessionClient } from '@/agent/acp/sessionClient';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { AgentState, Metadata } from '@/api/types';
import {
  computeNextMetadataStringOverrideV1,
  getAgentModelConfig,
  getAgentSessionModeDescriptor,
  SESSION_MODE_OVERRIDE_KEY,
  type AgentId,
} from '@happier-dev/agents';
import { updateAgentStateBestEffort, updateMetadataBestEffort } from '@/api/session/sessionWritesBestEffort';
import { createStreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';
import type { TurnAssistantPreviewTracker } from '@/agent/runtime/turnAssistantPreviewTracker';
import {
  createAcpSessionIdentityBinding,
  AcpSessionIdentityBindingError,
  type AcpSessionIdentityPublication,
  type AcpSessionOpenIntent,
} from '@/agent/acp/runtime/sessionIdentityBinding';
import {
  recordSessionTurnCompleted,
  surfacePrimarySessionRuntimeIssue,
} from '@/agent/runtime/session/errors/surfacePrimarySessionRuntimeIssue';
import {
  classifyPrimarySessionRuntimeIssue,
  PI_PROVIDER_SESSION_FAILURE_AFTER_PROMPT_ACCEPTANCE_DIAGNOSTIC,
} from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import {
  applyAcpSessionModelObservation,
  applyAcpSessionModelObservationToMetadata,
  collectAcpModelScopedConfigOptions,
  normalizeConfigOptionsArray,
  readAcpConfigModelEvidence,
  readAcpSessionModelObservation,
  readAcpSessionModelsMetadata,
  type AcpSessionModelObservation,
} from '@/agent/acp/runtime/sessionModelsState';
import {
  isAcpModeConfigOptionLike,
  resolveAcpModelConfigOption,
} from '@/agent/acp/configOptionChoiceNormalization';
import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import { isGenericSubAgentToolName, readPendingLocalId } from '@happier-dev/protocol';
import { canonicalizeToolNameV2 } from '@/agent/tools/normalization';
import type {
  ProviderPromptSubmissionCallbacks,
  ProviderPromptTurnOwner,
  ProviderPromptWithMeta,
  ProviderTurnCompletionResult,
} from '@/agent/runtime/providerPromptSubmission';
import { isDefinitiveSessionControlApplyError } from '@/agent/runtime/sessionControlApplyError';
import { ProviderPromptSubmissionRejectedBeforeEffectError, ProviderPromptSubmissionUnconfirmedError } from '@/agent/runtime/providerPromptSubmission';
import {
  computePendingModelOverrideApplication,
  computePendingSessionModeOverrideApplication,
  resolveModelOverrideFromMetadataSnapshot,
  resolveSessionModeOverrideFromMetadataSnapshot,
} from '@/agent/runtime/permission/permissionModeFromMetadata';
import type {
  SessionProviderInputConsumer,
} from '@/agent/runtime/sessionInput/types';
import {
  buildProviderObservedUserPromptHandoffMeta,
  PROVIDER_OBSERVED_USER_PROMPT_META_KEY,
} from '@/session/shared/providerObservedUserPrompt';
import { resolveSessionMediaDedupeKey } from '@/session/sessionMedia/sessionMediaDedupeKey';
import type { SessionMediaPersistResult } from '@/session/sessionMedia/createAgentSessionMediaPersister';
import { boundSessionMediaEnvelopeEntries } from '@/session/sessionMedia/boundSessionMediaEnvelopeEntries';
import {
  SESSION_MEDIA_MESSAGE_MAX_ENTRIES_V1,
  SESSION_MEDIA_MESSAGE_META_KIND_V1,
  type SessionRuntimeIssueV1,
  type SessionMediaItemV1,
  type SessionMediaUnavailableV1,
  TranscriptRawAgentEventV1Schema,
  type TranscriptRawAgentEventV1,
} from '@happier-dev/protocol';
import {
  applyAcpPlanSnapshotToMetadata,
  type NormalizedAcpPlanSnapshot,
} from '@/agent/acp/plans';
import { applyProviderSessionInfoUpdate } from '@/agent/acp/runtime/providerSessionInfoState';
import { formatSessionModelChangedMessage } from '@/agent/runtime/session/formatSessionModelChangedMessage';
import { createSessionMediaTurnState, type SessionMediaTurnState } from '@/agent/acp/runtime/sessionMediaTurnState';

const ACP_FAILURE_TRACE_ENV = 'HAPPIER_ACP_FAILURE_TRACE';

/** Returns the sidechain id for subagent tool activity, or null for the main thread. */
export type AcpToolCallSidechainResolver = (call: Readonly<{
  callId: string;
  /** Null for permission requests and tool-start statuses, which carry only the call id. */
  toolName: string | null;
  input: unknown;
  /** The main vendor session id. */
  sessionId: string | null;
}>) => string | null;

type RuntimeSessionMediaMessage = Extract<AgentMessage, { type: 'session-media' }>;
type RuntimeSessionMediaSource = RuntimeSessionMediaMessage['media'][number];
type RuntimeSessionMediaPersistResult = SessionMediaPersistResult;
type AcpPendingQueueCommon = {
  drainDuringTurn?: boolean;
  drainAfterStartOrLoad?: boolean;
};
type AcpPendingQueue = AcpPendingQueueCommon & {
  inputConsumer: Pick<SessionProviderInputConsumer<never, never>, 'drainPending'>
    & Partial<Pick<SessionProviderInputConsumer<never, never>, 'pumpPendingWhileActive'>>;
};

type SessionModelConfigUpdate = Readonly<{
  modelId: string;
  configUpdates?: ReadonlyArray<Readonly<{
    configId: string;
    value: string | number | boolean | null;
  }>>;
}> | null;

type SessionConfigOptionUpdate =
  | Readonly<{
    configId: string;
    value: string | number | boolean | null;
  }>
  | Readonly<{ modelId: string }>
  | null;

type DerivedSessionModelsFromConfigOptions = Readonly<{
  currentModelId: string;
  availableModels: ReadonlyArray<Readonly<{
    id: string;
    name: string;
    description?: string;
    modelOptions?: ReadonlyArray<SessionConfigOption>;
  }>>;
}>;

function readAcpPromptFailureErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : '';
}

function classifyAcpPromptFailureErrorMessageKind(error: unknown): string {
  const message = readAcpPromptFailureErrorMessage(error).trim();
  if (!message) return 'empty';
  if (/^provider session failed$/iu.test(message)) return 'generic_provider_session_failed';
  if (message.startsWith('Pi provider reported ')) return 'pi_provider_diagnostic';
  return 'other';
}

function readAcpPromptFailureErrorMessageLength(error: unknown): number {
  return readAcpPromptFailureErrorMessage(error).length;
}

function isGenericProviderSessionFailureRuntimeIssue(issue: SessionRuntimeIssueV1): boolean {
  return issue.source === 'provider_session_error'
    && issue.code === 'provider_session_error'
    && issue.sanitizedPreview === 'Provider session failed';
}

function findPiRuntimeIssueCarrier(
  error: unknown,
  property: 'piBrokerReadinessFailure' | 'piProviderFailure',
): unknown | null {
  const seen = new Set<object>();
  let current: unknown = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (!current || typeof current !== 'object' || seen.has(current)) return null;
    seen.add(current);
    const record = current as Record<string, unknown>;
    if (record[property] && typeof record[property] === 'object') return current;
    current = record.cause;
  }
  return null;
}

function normalizeAcpPromptFailureRuntimeIssueError(params: Readonly<{
  provider: string;
  error: unknown;
  turnInFlight: boolean;
}>): unknown {
  if (params.error instanceof AcpPromptSubmissionPhaseError) {
    return normalizeAcpPromptFailureRuntimeIssueError({ ...params, error: params.error.cause });
  }
  if (params.provider !== 'pi') return params.error;
  const brokerReadinessCarrier = findPiRuntimeIssueCarrier(params.error, 'piBrokerReadinessFailure');
  if (brokerReadinessCarrier) return brokerReadinessCarrier;
  if (!params.turnInFlight) return params.error;
  const providerFailureCarrier = findPiRuntimeIssueCarrier(params.error, 'piProviderFailure');
  if (providerFailureCarrier) return providerFailureCarrier;
  const issue = classifyPrimarySessionRuntimeIssue({
    cause: 'session_error',
    provider: params.provider,
    error: params.error,
  });
  return isGenericProviderSessionFailureRuntimeIssue(issue)
    ? PI_PROVIDER_SESSION_FAILURE_AFTER_PROMPT_ACCEPTANCE_DIAGNOSTIC
    : params.error;
}

function classifyAcpRuntimeIssuePreviewKind(issue: SessionRuntimeIssueV1 | null): string {
  const preview = issue?.sanitizedPreview?.trim() ?? '';
  if (!preview) return 'none';
  if (preview === 'Provider session failed') return 'generic_provider_session_failed';
  if (preview.startsWith('Pi provider reported ')) return 'pi_provider_diagnostic';
  return 'other';
}

function traceAcpPromptFailureBoundary(params: Readonly<{
  provider: string;
  error: unknown;
  issue: SessionRuntimeIssueV1 | null;
  turnInFlight: boolean;
  lifecycleAvailable: boolean;
  compatibilityMarkerSent: boolean;
}>): void {
  if (params.provider !== 'pi') return;
  if (process.env[ACP_FAILURE_TRACE_ENV] !== '1') return;
  logger.debug('[acp] prompt failure trace', {
    provider: params.provider,
    branch: 'surface_prompt_failure',
    cause: 'session_error',
    errorMessageKind: classifyAcpPromptFailureErrorMessageKind(params.error),
    errorMessageLength: readAcpPromptFailureErrorMessageLength(params.error),
    issueSource: params.issue?.source ?? null,
    issueCode: params.issue?.code ?? null,
    issuePreviewKind: classifyAcpRuntimeIssuePreviewKind(params.issue),
    issuePreviewLength: typeof params.issue?.sanitizedPreview === 'string'
      ? params.issue.sanitizedPreview.length
      : 0,
    turnInFlight: params.turnInFlight,
    lifecycleAvailable: params.lifecycleAvailable,
    compatibilityMarkerSent: params.compatibilityMarkerSent,
  });
}

function normalizeSessionConfigOptionValue(value: string | number | boolean | null): string | number | boolean | null {
  if (typeof value === 'string') {
    return readNonBlankSessionControlIdentifier(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value;
  return null;
}

function stringifySessionConfigOptionValue(value: string | number | boolean | null | undefined): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return '';
}

export type AcpRuntime = Readonly<{
  promptTurnOwner?: ProviderPromptTurnOwner;
  getSessionId: () => string | null;
  /**
   * Whether this runtime can "steer" additional user input into an already running turn now; false while
   * the backend's running prompt waits on a provider permission or question answer.
   */
  supportsInFlightSteer: () => boolean;
  /**
   * Whether a turn is currently in-flight for this runtime (between beginTurn and flushTurn).
   */
  isTurnInFlight: () => boolean;
  beginTurn: () => void;
  cancel: (options?: AgentCancelOptions) => Promise<void>;
  reset: () => Promise<void>;
  startOrLoad: (opts: { resumeId?: string | null; importHistory?: boolean; deferPendingDrain?: boolean }) => Promise<string>;
  /**
   * Drain post-start pending messages after callers have completed startup control synchronization.
   */
  drainPendingAfterStartOrLoad: () => Promise<void>;
  /**
   * Request a provider-native ACP session mode change (e.g. "plan" vs "code") when supported.
   * No-op when unsupported or when the session has not been started/loaded.
   */
  setSessionMode: (modeId: string) => Promise<void>;
  /** Restore the backend's mapped permission policy when a native mode override is cleared. */
  clearSessionModeOverride?: () => Promise<void>;
  /** Apply the session's current permission mode to the running provider session; false means it needs a restart. */
  applyPermissionModeInPlace?: () => Promise<boolean>;
  /**
   * Request a provider-native ACP session model change when supported.
   * No-op when unsupported or when the session has not been started/loaded.
   */
  setSessionModel: (modelId: string) => Promise<void>;
  /**
   * Request an ACP session config option change when supported.
   * No-op when unsupported or when the session has not been started/loaded.
   */
  setSessionConfigOption: (configId: string, value: string | number | boolean | null) => Promise<void>;
  /**
   * Send additional user text into the currently running turn when supported.
   *
   * This should NOT start a new turn and should NOT abort the current turn.
  */
  steerPrompt: (prompt: string, options?: AcpRuntimeSteerPromptOptions) => Promise<void>;
  compactContext: (command: string) => Promise<void>;
  isProviderNativeCommand: (prompt: string) => Promise<boolean>;
  sendPrompt: (prompt: string) => Promise<void>;
  sendPromptWithMeta: (params: ProviderPromptWithMeta) => Promise<void>;
  failTurn: (error: unknown) => Promise<boolean>;
  flushTurn: () => Promise<ProviderTurnCompletionResult>;
}>;

export type AcpRuntimeSteerPromptOptions = InFlightSteerPromptOptions & Readonly<{
  onProviderPromptAccepted?: () => void;
  /** The provider refused this steer before it took effect; the running turn continues without it. */
  onProviderPromptRejected?: () => void;
  onProviderPromptUnconfirmed?: () => void;
}>;

export type AcpRuntimeBackend = Omit<AgentBackend, 'waitForResponseComplete' | 'dispose'> & {
  dispose: AcpBackend['dispose'];
  waitForResponseComplete?: (timeoutMs?: number | null) => Promise<AcpTurnOutcome | void>;
  /**
   * ACP-owned prompt evidence. Unlike sendPrompt(), first-update liveness remains
   * distinguishable from the exact final response for this JSON-RPC request.
   */
  sendPromptWithEvidence?: (
    sessionId: string,
    prompt: string,
    options?: AcpPromptSubmissionOptions,
  ) => Promise<AcpPromptSubmissionEvidence>;
  sendPromptPayloadWithEvidence?: (
    sessionId: string,
    payload: AgentPromptPayload,
  ) => Promise<AcpPromptSubmissionEvidence>;
  /**
   * Optional provider-native ACP session mode change (e.g. "plan" vs "code").
   */
  setSessionMode?: (sessionId: string, modeId: string) => Promise<void>;
  clearSessionModeOverride?: (sessionId: string) => Promise<void>;
  /** Take the current permission mode without a restart; false when the agent cannot. */
  applyPermissionModeInPlace?: (sessionId: string) => Promise<boolean>;
  /**
   * Optional provider-native ACP session model change (UNSTABLE in ACP; may be unsupported).
   */
  setSessionModel?: (sessionId: string, modelId: string) => Promise<void>;
  /**
   * Optional ACP session config option change.
   */
  setSessionConfigOption?: (sessionId: string, configId: string, value: string | number | boolean | null) => Promise<unknown>;
  /**
   * Optional latest ACP session config options snapshot.
   */
  getSessionConfigOptionsState?: () => ReadonlyArray<SessionConfigOption> | null;
  /**
   * Optional: send additional user input into an already running turn.
   */
  sendSteerPrompt?: (sessionId: string, prompt: string, options?: AcpRuntimeSteerPromptOptions) => Promise<void>;
  sendSteerPromptWithEvidence?: (
    sessionId: string,
    prompt: string,
    options?: AcpRuntimeSteerPromptOptions,
  ) => Promise<AcpPromptSubmissionEvidence>;
  /** Optional: false while a steer prompt cannot reach the running turn (see AcpBackend). */
  isInFlightSteerWindowOpen?: () => boolean;
  /** Optional: true while a provider-initiated continuation owns the backend's active turn. */
  hasActiveProviderTurn?: () => boolean;
  setPlanStatePublisher?: (
    publisher: (snapshot: NormalizedAcpPlanSnapshot) => Promise<void>,
  ) => void;
  /** Optional: lets the runtime continue a turn the provider answered with a transient failure (see AcpBackend). */
  setFailedTurnContinuation?: (decide: AcpFailedTurnContinuationDecider) => void;
  setHostTurnStartPending?: (isPending: () => boolean) => void;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function sidechainFailureDetails(phase: 'replay' | 'fallback' | 'dispose', error: unknown) {
  const code = asRecord(error)?.code;
  return {
    phase,
    errorType: error instanceof Error ? 'Error' : typeof error,
    ...(typeof code === 'number' && Number.isFinite(code) ? { errorCode: code } : {}),
  };
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeContextCompactionPayload(payloadRecord: Record<string, unknown>): ACPMessageData | null {
  if (payloadRecord.type !== 'context-compaction') return null;

  const rawPhase = payloadRecord.phase;
  const legacyDetected = rawPhase === 'detected';
  const phase =
    rawPhase === 'started' ||
    rawPhase === 'progress' ||
    rawPhase === 'completed' ||
    rawPhase === 'failed' ||
    rawPhase === 'cancelled'
      ? rawPhase
      : legacyDetected
        ? 'completed'
        : null;
  if (!phase) return null;

  const source =
    payloadRecord.source === 'provider-event' ||
    payloadRecord.source === 'provider-status' ||
    payloadRecord.source === 'provider-hook' ||
    payloadRecord.source === 'transcript-inference' ||
    payloadRecord.source === 'user-command' ||
    payloadRecord.source === 'runtime'
      ? payloadRecord.source
      : legacyDetected
        ? 'transcript-inference'
        : undefined;
  const trigger =
    payloadRecord.trigger === 'manual' ||
    payloadRecord.trigger === 'auto' ||
    payloadRecord.trigger === 'threshold' ||
    payloadRecord.trigger === 'overflow' ||
    payloadRecord.trigger === 'unknown'
      ? payloadRecord.trigger
      : undefined;
  const tokenCountBefore = readFiniteNumber(payloadRecord.tokenCountBefore) ?? readFiniteNumber(payloadRecord.tokensBefore);
  const tokenCountAfter = readFiniteNumber(payloadRecord.tokenCountAfter) ?? readFiniteNumber(payloadRecord.tokensAfter);
  const retryAttempt = readFiniteNumber(payloadRecord.retryAttempt);
  const sanitizedErrorPreview = readNonEmptyString(payloadRecord.sanitizedErrorPreview) ?? readNonEmptyString(payloadRecord.errorMessage);
  const continuation = payloadRecord.continuation === 'paused' ? 'paused' : undefined;
  const pauseReason = payloadRecord.pauseReason === 'provider-idle-after-compaction' ? 'provider-idle-after-compaction' : undefined;

  const normalized: ACPMessageData = {
    type: 'context-compaction',
    phase,
    ...(readNonEmptyString(payloadRecord.lifecycleId) ? { lifecycleId: readNonEmptyString(payloadRecord.lifecycleId) } : {}),
    ...(readNonEmptyString(payloadRecord.provider) ? { provider: readNonEmptyString(payloadRecord.provider) } : {}),
    ...(readNonEmptyString(payloadRecord.backendId) ? { backendId: readNonEmptyString(payloadRecord.backendId) } : {}),
    ...(readNonEmptyString(payloadRecord.agentId) ? { agentId: readNonEmptyString(payloadRecord.agentId) } : {}),
    ...(trigger ? { trigger } : {}),
    ...(source ? { source } : {}),
    ...(readNonEmptyString(payloadRecord.providerEventId) ? { providerEventId: readNonEmptyString(payloadRecord.providerEventId) } : {}),
    ...(readNonEmptyString(payloadRecord.providerSessionId) ? { providerSessionId: readNonEmptyString(payloadRecord.providerSessionId) } : {}),
    ...(readNonEmptyString(payloadRecord.turnId) ? { turnId: readNonEmptyString(payloadRecord.turnId) } : {}),
    ...(tokenCountBefore !== undefined ? { tokenCountBefore } : {}),
    ...(tokenCountAfter !== undefined ? { tokenCountAfter } : {}),
    ...(readNonEmptyString(payloadRecord.tokenCountSource) ? { tokenCountSource: readNonEmptyString(payloadRecord.tokenCountSource) } : {}),
    ...(retryAttempt !== undefined ? { retryAttempt: Math.max(0, Math.trunc(retryAttempt)) } : {}),
    ...(readNonEmptyString(payloadRecord.errorCode) ? { errorCode: readNonEmptyString(payloadRecord.errorCode) } : {}),
    ...(sanitizedErrorPreview ? { sanitizedErrorPreview } : {}),
    ...(continuation ? { continuation } : {}),
    ...(pauseReason ? { pauseReason } : {}),
  };

  return normalized;
}

function parseConnectedServiceRuntimeAuthRecoveryEvent(
  payload: unknown,
): Extract<TranscriptRawAgentEventV1, { type: 'connected-service-runtime-auth-recovery' }> | null {
  const parsed = TranscriptRawAgentEventV1Schema.safeParse(payload);
  if (!parsed.success || parsed.data.type !== 'connected-service-runtime-auth-recovery') return null;
  return parsed.data;
}

export async function abortAcpRuntimeTurnIfNeeded(
  runtime: Pick<AcpRuntime, 'isTurnInFlight' | 'cancel'> | null | undefined,
): Promise<boolean> {
  if (!runtime) return false;
  if (runtime.isTurnInFlight() !== true) return false;
  await runtime.cancel();
  return true;
}

/** Own transcript publication and turn settlement for both host prompts and provider-initiated continuations. */
export function createAcpRuntime(params: {
  provider: string;
  directory: string;
  happierSessionId?: string;
  processEnv?: NodeJS.ProcessEnv;
  session: AcpRuntimeSessionClient;
  messageBuffer: MessageBuffer;
  mcpServers: Record<string, McpServerConfig>;
  permissionHandler: AcpPermissionHandler;
  onThinkingChange: (thinking: boolean) => void;
  /** Hosts that publish presence from onThinkingChange own both its mode and delivery. */
  keepAliveOwner?: 'host' | 'runtime';
  promptTurnOwner?: ProviderPromptTurnOwner;
  onProviderTurnCompleted?: (result: ProviderTurnCompletionResult) => void;
  ensureBackend: () => Promise<AcpRuntimeBackend>;
  /** Provider opt-in for binding backend session open to the enclosing runner cancellation. */
  getSessionOpenAbortSignal?: () => AbortSignal | undefined;
  /**
   * Defensive controls for the tool-call name cache (callId -> toolName).
   *
   * Some backends may emit tool-calls without ever emitting the corresponding tool-result (e.g. cancellations,
   * abrupt disconnects, or errors). This cache is therefore bounded and TTL-evicted to avoid unbounded growth.
   */
  toolCallCache?: {
    maxEntries?: number;
    ttlMs?: number;
  };
  /**
   * Optional hook to create a separate backend for replay capture (used for sidechains).
   * When omitted, a new catalog ACP backend is created on-demand.
   */
  createReplayBackend?: () => Promise<AcpRuntimeBackend>;
  /** Explicit owner for vendor session identity persistence. */
  sessionIdentity: AcpSessionIdentityPublication;
  /**
   * Provider-owned projection from an opaque resume reference to the vendor
   * session id that a successful load must return. The provider still receives
   * the original reference; the generic identity binder remains strict.
   */
  resolveExpectedVendorSessionIdForResume?: (resumeReference: string) => string | null | Promise<string | null>;
  /**
   * Optional in-flight steer support.
   *
   * This is a provider/runtime capability flag, not a UI/queue policy.
   */
  inFlightSteer?: {
    enabled?: boolean;
    /** Catalog `runtimeInput.inFlightSteerReplyBoundary`: where the reply to a steered message starts. */
    replyBoundary?: 'steer' | 'usage_report';
  };
  /**
   * Optional pending-queue drain integration.
   */
  pendingQueue?: AcpPendingQueue;
  /**
   * Optional lifecycle hooks for per-provider turn processing.
   *
   * These hooks are intentionally generic (no provider branching inside the core runtime).
   * Providers can opt into observing tool results and emitting synthetic tool calls/results at
   * turn boundaries (e.g. per-turn diffs), while keeping all provider-specific parsing in their
   * backend folders.
   */
  hooks?: {
    /**
     * Fail a turn the provider reported as finished. `stopReason` is the ACP stop reason of a
     * completed or refused turn (null when the backend reported none); `providerSessionId` is the
     * provider's session id, for providers whose own session store records the failure. `turnText`
     * is the whole turn's model output, across steers. A failure carrying `turnFailureContinuation`
     * (see `readTurnFailureContinuation`) is transient after the model answered: the runtime may
     * continue the turn once instead of failing it.
     */
    classifyAssistantTurnFailure?: (params: Readonly<{
      text: string;
      lastMessageText: string;
      turnText: string;
      processEnv: NodeJS.ProcessEnv;
      stopReason: StopReason | null;
      providerSessionId: string | null;
    }>) => Error | null;
    onTurnFailure?: (params: Readonly<{ error: unknown; issue?: SessionRuntimeIssueV1 | null; sessionId: string | null; session: AcpRuntimeSessionClient; processEnv: NodeJS.ProcessEnv }>) => Promise<void>;
    onBeginTurn?: () => void;
    onToolResult?: (params: { toolName: string; callId: string; result: unknown }) => void;
    onPermissionRequest?: (params: { permissionId: string; toolName: string; payload: unknown; reason: string }) => void;
    /**
     * Provider-owned attribution of tool activity that a provider subagent streams into the main
     * session. Created per attached backend; the resolver sees every tool call, result and permission
     * request and returns the sidechain id (the launching tool call's id when it can be correlated)
     * for subagent activity, or null for the main thread. Sidechain activity never splits the main
     * assistant reply, and its provider call ids must already be unique across threads.
     */
    createToolCallSidechainResolver?: (context: Readonly<{ processEnv: NodeJS.ProcessEnv }>) => AcpToolCallSidechainResolver;
    onBeforeFlushTurn?: (params: {
      /**
       * Send an additional tool-call into the session transcript.
       * Returns the generated callId so the caller can emit a matching tool-result.
       */
      sendToolCall: (params: { toolName: string; input: unknown; callId?: string }) => string;
      /**
       * Send an additional tool-result into the session transcript.
       */
      sendToolResult: (params: { callId: string; output: unknown }) => void;
    }) => void;
  };
  sessionMedia?: {
    persist: (message: RuntimeSessionMediaMessage) => Promise<RuntimeSessionMediaPersistResult> | RuntimeSessionMediaPersistResult;
  };
  /**
   * Legacy compatibility toggle for native ACP runtimes.
   *
   * Shared change-title guidance now belongs to the centralized coding prompt base.
   */
  changeTitleInstruction?: {
    enabled?: boolean;
  };
  memoryRecallGuidance?: {
    enabled?: boolean;
    machineId?: string | null;
  };
  /**
   * Optional provider-owned resolver for translating user-facing/CLI model ids into
   * ACP-native config option values plus companion config updates.
   */
  resolveSessionModelConfigUpdate?: (params: Readonly<{
    modelId: string;
    configOptions: ReadonlyArray<SessionConfigOption> | null;
  }>) => SessionModelConfigUpdate;
  /**
   * Optional provider-owned derivation for ACP agents whose model config values encode
   * model-scoped parameters. A supplied hook owns derivation: null means no catalog
   * publication, including when a backend publishes its own merged model state.
   */
  deriveSessionModelsFromConfigOptions?: (
    configOptions: ReadonlyArray<SessionConfigOption>,
  ) => DerivedSessionModelsFromConfigOptions | null;
  /**
   * Optional provider-owned resolver for translating user-facing virtual config controls
   * into ACP-native config/model updates.
   */
  resolveSessionConfigOptionUpdate?: (params: Readonly<{
    configId: string;
    value: string | number | boolean | null;
    configOptions: ReadonlyArray<SessionConfigOption> | null;
  }>) => SessionConfigOptionUpdate;
  startupOverrides?: {
    mode?: { modeId: string; updatedAt?: number } | null;
    model?: { modelId: string; updatedAt?: number } | null;
  };
  turnAssistantPreviewTracker?: TurnAssistantPreviewTracker;
}): AcpRuntime {
  const setThinking = (thinking: boolean): void => {
    params.onThinkingChange(thinking);
    if (params.keepAliveOwner !== 'host') params.session.keepAlive(thinking, 'remote');
  };
  let backend: AcpRuntimeBackend | null = null;
  let backendPromise: Promise<AcpRuntimeBackend> | null = null;
  let messageForwarder: ReturnType<typeof createAcpAgentMessageForwarder> | null = null;
  let stopObservingProviderTurnEvents: (() => void) | null = null;
  let sessionId: string | null = null;
  let runtimeMetadataPublicationGeneration = 0;
  let pendingProviderSessionInfo: Readonly<{
    update: { title?: string | null; updatedAt?: string | null };
    observedAt: number;
  }> | null = null;
  type RuntimeTurnState = {
    modelOutputState: ModelOutputReconciliationState;
    lastModelOutputText: string;
    accumulatedThinkingText: string;
    isResponseInProgress: boolean;
    taskStartedSent: boolean;
    turnAborted: boolean;
    /** Continuations sent for a transient failure of this turn (`resolveRecoverableTurnFailureRetryDecision` budget). */
    failureContinuations: number;
    pendingTurnOutcome: AcpTurnOutcome | null;
    turnInFlight: boolean;
    /** True when a host prompt adopted an already-running provider-initiated turn. */
    adoptedProviderTurn: boolean;
    /** True when flushTurn released a still-live adopted turn back to provider settlement. */
    notifyOnProviderTurnCompletion: boolean;
    currentTurnId: string | null;
    responseCompletion: Promise<AcpTurnOutcome | void> | null;
    settlement: Promise<void> | null;
    persistedSessionMediaItems: SessionMediaItemV1[];
    unavailableSessionMediaByDedupeKey: Map<string, SessionMediaUnavailableV1[]>;
    sessionMediaTurnState: SessionMediaTurnState<RuntimeSessionMediaSource>;
    /** Assistant text arrived after the last provider usage report (a `usage_report` reply boundary). */
    replyStreamingSinceUsageReport: boolean;
    /** A steer arrived mid-reply; the assistant row closes at the end of that reply instead. */
    steerRowCutPending: boolean;
  };
  const createTurnState = (): RuntimeTurnState => ({
    modelOutputState: { turnText: '', segmentText: '' },
    lastModelOutputText: '',
    accumulatedThinkingText: '',
    isResponseInProgress: false,
    taskStartedSent: false,
    turnAborted: false,
    failureContinuations: 0,
    pendingTurnOutcome: null,
    turnInFlight: false,
    adoptedProviderTurn: false,
    notifyOnProviderTurnCompletion: false,
    currentTurnId: null,
    responseCompletion: null,
    settlement: null,
    persistedSessionMediaItems: [],
    unavailableSessionMediaByDedupeKey: new Map(),
    sessionMediaTurnState: createSessionMediaTurnState<RuntimeSessionMediaSource>({
      maxEntries: SESSION_MEDIA_MESSAGE_MAX_ENTRIES_V1,
      resolveDedupeKey: resolveSessionMediaDedupeKey,
    }),
    replyStreamingSinceUsageReport: false,
    steerRowCutPending: false,
  });
  let turnState = createTurnState();
  // The host caller may finish after a provider-started successor is already active.
  // Keep its reference to the same canonical context until its explicit flush consumes it.
  let hostCallerTurn: RuntimeTurnState | null = null;
  let startOrLoadFlight: Readonly<{ intentKey: string; promise: Promise<string> }> | null = null;
  let postStartPendingDrainFlight: Promise<void> | null = null;
  let startupDrainController: AbortController | null = null;
  let postStartDrainController: AbortController | null = null;
  let completedStartOrLoadIntentKey: string | null = null;
  let resetInProgress = false;
  let resetFlight: Promise<void> | null = null;
  let runtimeGeneration = 0;
  let promptStopSequence = 0;
  let liveSessionModels: ReturnType<typeof readAcpSessionModelsMetadata> = null;
  let hasLiveModelCatalog = false;
  let observedModelId: string | null = null;
  let pendingStartupModelReadback: string | null = null;
  let announceModelChanges = false;

  const publishStatusMessage = (message: string): void => {
    params.messageBuffer.addMessage(message, 'status');
    params.session.sendSessionEvent?.({ type: 'message', message });
  };

  const readStoredModels = () =>
    readAcpSessionModelsMetadata(params.session.getMetadataSnapshot?.() ?? null, params.provider);

  const observeSessionModels = (observation: AcpSessionModelObservation | null): void => {
    if (!observation) return;
    const previous = liveSessionModels ?? readStoredModels();
    const next = applyAcpSessionModelObservation(params.provider, previous, observation);
    liveSessionModels = next;
    if (observation.availableModels !== undefined) hasLiveModelCatalog = true;
    if (!next || !observation.currentModelId) return;
    // A cached model selector echoed by an option update carries no new model evidence.
    if (observation.modelEvidence === 'options_ack') return;
    if (observation.modelEvidence === 'request_ack') {
      if (!announceModelChanges) {
        pendingStartupModelReadback = next.currentModelId !== observedModelId ? next.currentModelId : null;
      } else if (pendingStartupModelReadback !== next.currentModelId) {
        pendingStartupModelReadback = null;
      }
      return;
    }
    const previousObservedModelId = observedModelId;
    observedModelId = next.currentModelId;
    if (previousObservedModelId === next.currentModelId) return;
    const isStartupReadback = pendingStartupModelReadback === next.currentModelId;
    pendingStartupModelReadback = null;
    if (announceModelChanges && previousObservedModelId && !isStartupReadback) {
      // The wizard's initial catalog can settle before the provider publishes its own.
      const catalog = hasLiveModelCatalog ? next.availableModels : readStoredModels()?.availableModels ?? next.availableModels;
      const name = catalog.find((model) => model.id === next.currentModelId)?.name.trim();
      publishStatusMessage(formatSessionModelChangedMessage(name || next.currentModelId));
    }
  };

  const assertRuntimeGeneration = (expectedGeneration: number, onReset?: () => Error): void => {
    if (runtimeGeneration === expectedGeneration) return;
    throw onReset?.() ?? new AcpSessionIdentityBindingError(
      'ACP_SESSION_IDENTITY_STALE_GENERATION',
      'ACP session startup completed after the runtime generation was reset',
    );
  };
  const inFlightSteerEnabled = params.inFlightSteer?.enabled === true;
  const steerReplyStartsAfterUsageReport = params.inFlightSteer?.replyBoundary === 'usage_report';
  const publishInFlightSteerCapabilities = (available: boolean): void => {
    const sessionWithAgentState = params.session as unknown as {
      updateAgentState?: (updater: (state: AgentState) => AgentState) => Promise<void> | void;
    };
    if (typeof sessionWithAgentState.updateAgentState !== 'function') return;
    // Lane P (O-design Seam A): publish WHY steering is unavailable. ACP availability tracks the
    // turn window, so enabled-but-unavailable is an unsafe window; disabled is backend-unsupported.
    const unavailableReason = !inFlightSteerEnabled
      ? 'backend_unsupported'
      : !available
        ? 'unsafe_window'
        : null;
    updateAgentStateBestEffort(
      { updateAgentState: sessionWithAgentState.updateAgentState.bind(sessionWithAgentState) },
      (state) => ({
        ...state,
        capabilities: {
          ...(state.capabilities ?? {}),
          inFlightSteer: inFlightSteerEnabled,
          inFlightSteerSupported: inFlightSteerEnabled,
          inFlightSteerAvailable: inFlightSteerEnabled && available,
          inFlightSteerUnavailableReason: unavailableReason,
          inFlightSteerStateAt: Date.now(),
        },
      }),
      `[${params.provider}]`,
      'in_flight_steer_capabilities',
    );
  };
  publishInFlightSteerCapabilities(false);
  const acpTraceMarkersEnabled = (() => {
    const raw = (
      process.env.HAPPIER_E2E_ACP_TRACE_MARKERS ??
      process.env.HAPPY_E2E_ACP_TRACE_MARKERS ??
      ''
    )
      .toString()
      .trim()
      .toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
  })();
  let pendingPumpController: AbortController | null = null;
  const pendingQueueInputConsumer = params.pendingQueue
    ? params.pendingQueue.inputConsumer
    : null;
  let sessionMediaPersistenceQueueTail: Promise<void> = Promise.resolve();
  const identityBinding = createAcpSessionIdentityBinding({
    persistBound: params.sessionIdentity.kind === 'persist-bound'
      ? params.sessionIdentity.persistBound
      : async () => {},
  });

  const stopPendingPump = () => {
    if (!pendingPumpController) return;
    try {
      pendingPumpController.abort('acp-runtime:stop-pending-pump');
    } catch {
      // ignore
    }
    pendingPumpController = null;
  };

  const drainPendingMessagesOnce = async (controller?: AbortController): Promise<void> => {
    if (!params.pendingQueue || !pendingQueueInputConsumer) return;
    let result;
    try {
      result = await pendingQueueInputConsumer.drainPending({
        abortSignal: controller?.signal,
        logPrefix: '[ACP]',
        reason: controller ? 'acp-pending-pump' : 'acp-start-or-load',
      });
    } catch (error) {
      logger.debug(`[${params.provider}] Pending queue drain failed (non-fatal)`, error);
      stopPendingPump();
      return;
    }
    if (result.stoppedReason === 'auth_failure') {
      stopPendingPump();
    }
  };

  const hasActiveProviderTurn = (): boolean =>
    !turnState.turnInFlight && turnState.currentTurnId !== null && !turnState.turnAborted;
  const hasAnyActiveTurn = (): boolean =>
    turnState.turnInFlight || hasActiveProviderTurn();

  const startPendingPumpIfNeeded = () => {
    if (!params.pendingQueue) return;
    if (params.pendingQueue.drainDuringTurn !== true) return;
    if (pendingPumpController) return;
    if (!pendingQueueInputConsumer?.pumpPendingWhileActive) return;

    const controller = new AbortController();
    pendingPumpController = controller;
    void pendingQueueInputConsumer.pumpPendingWhileActive({
      abortSignal: controller.signal,
      shouldContinue: () => hasAnyActiveTurn() && pendingPumpController === controller,
      logPrefix: '[ACP]',
      reason: 'acp-active-turn',
    }).catch((error) => {
      logger.debug(`[${params.provider}] Pending queue pump stopped after non-fatal drain error`, error);
    }).finally(() => {
      if (pendingPumpController === controller) {
        pendingPumpController = null;
      }
    });
  };

  const toolCallCacheMaxEntries = Math.max(1, params.toolCallCache?.maxEntries ?? 1_000);
  const toolCallCacheTtlMs = Math.max(1, params.toolCallCache?.ttlMs ?? 10 * 60_000);
  const toolNameByCallId = new Map<string, { toolName: string; createdAtMs: number }>();
  const toolCallIdQueue: string[] = [];
  const streamedTranscriptWriter = createStreamedTranscriptWriter({ provider: params.provider, session: params.session });
  const observedTranscriptProvenance = { kind: 'non_dependent', source: 'external' } as const;
  // Provider output has already happened, whether its turn began in Happier or externally.
  // The session journal owns its retention and ordering with subsequent turn mutations.
  streamedTranscriptWriter.setCommitProvenance(observedTranscriptProvenance);
  let pendingTurnSettlement: Promise<void> | null = null;

  // Transcript boundaries and lifecycle publication share one settlement order. Activity
  // changes stay synchronous: a delayed transcript commit must never restore thinking.
  const enqueueTurnSettlement = <T>(settle: () => T | Promise<T>): Promise<T> => {
    const result = pendingTurnSettlement ? pendingTurnSettlement.then(settle) : settle();
    if (!(result instanceof Promise)) return Promise.resolve(result);
    const tracked = result.then(() => undefined, () => undefined).finally(() => {
      if (pendingTurnSettlement === tracked) pendingTurnSettlement = null;
    });
    pendingTurnSettlement = tracked;
    return result;
  };

  const closeModelOutputSegment = (turn: RuntimeTurnState): void | Promise<void> => {
    resetModelOutputSegment(turn.modelOutputState);
    turn.lastModelOutputText = '';
    turn.accumulatedThinkingText = '';
    if (streamedTranscriptWriter.hasPendingSegments()) {
      return streamedTranscriptWriter.flushAll({ reason: 'tool-call-boundary' }).then(() => undefined);
    }
  };

  const closeOpenStreamedTranscriptSegmentsBeforeTurn = () => {
    if (!streamedTranscriptWriter.hasPendingSegments()) return;
    void enqueueTurnSettlement(async () => {
      try {
        await streamedTranscriptWriter.flushAll({ reason: 'turn-end' });
      } catch (error) {
        logger.debug(`[${params.provider}] Failed to flush streamed transcript segments at turn boundary (non-fatal)`, error);
      }
    });
  };

  const clearToolCallCache = () => {
    toolNameByCallId.clear();
    toolCallIdQueue.length = 0;
  };

  const compactToolCallQueue = () => {
    // We lazily remove callIds from the queue (the Map is the source of truth). Compact occasionally to
    // avoid unbounded growth when tool-results arrive out of order.
    const maxQueueLen = toolCallCacheMaxEntries * 4;
    if (toolCallIdQueue.length <= maxQueueLen) return;
    let write = 0;
    for (const callId of toolCallIdQueue) {
      if (toolNameByCallId.has(callId)) {
        toolCallIdQueue[write] = callId;
        write += 1;
      }
    }
    toolCallIdQueue.length = write;
  };

  const evictToolCallCache = (nowMs: number) => {
    // TTL eviction: because the queue is insertion-ordered, we only need to consider the head.
    while (toolCallIdQueue.length > 0) {
      const oldestCallId = toolCallIdQueue[0]!;
      const entry = toolNameByCallId.get(oldestCallId);
      if (!entry) {
        toolCallIdQueue.shift();
        continue;
      }
      if (nowMs - entry.createdAtMs > toolCallCacheTtlMs) {
        toolNameByCallId.delete(oldestCallId);
        toolCallIdQueue.shift();
        continue;
      }
      break;
    }

    // Size eviction: remove oldest entries until within bounds.
    while (toolNameByCallId.size > toolCallCacheMaxEntries && toolCallIdQueue.length > 0) {
      const oldestCallId = toolCallIdQueue.shift()!;
      toolNameByCallId.delete(oldestCallId);
    }

    // Defensive: if the queue was desynced (shouldn't happen), keep memory bounded.
    if (toolNameByCallId.size > toolCallCacheMaxEntries && toolCallIdQueue.length === 0) {
      toolNameByCallId.clear();
    }

    compactToolCallQueue();
  };

  const recordToolCall = (callId: string, toolName: string) => {
    const nowMs = Date.now();
    toolNameByCallId.set(callId, { toolName, createdAtMs: nowMs });
    toolCallIdQueue.push(callId);
    evictToolCallCache(nowMs);
  };

  const ensureCurrentTurnId = (): string => {
    if (!turnState.currentTurnId) turnState.currentTurnId = randomUUID();
    return turnState.currentTurnId;
  };

  const publishTaskStarted = (): void => {
    const turn = turnState;
    handleAcpStatusRunning({
      session: {
        keepAlive: params.session.keepAlive.bind(params.session),
        sendAgentMessage: (provider, body) => {
          void enqueueTurnSettlement(() => { params.session.sendAgentMessage(provider, body); }).catch((error) => {
            logger.infoFile(`[${params.provider}] Failed to publish ACP task start`, error);
          });
        },
      },
      agent: params.provider,
      getTaskStartedSent: () => turn.taskStartedSent,
      setTaskStartedSent: (value) => { turn.taskStartedSent = value; },
      makeId: () => ensureCurrentTurnId(),
    });
  };

  const reportTurnMediaOverflow = (turn: RuntimeTurnState): void => {
    const droppedCount = turn.sessionMediaTurnState.takeOverflowCount();
    if (droppedCount > 0) {
      logger.debug(`[${params.provider}] Bounded excess session media sources for the turn`, {
        droppedCount, maxEntries: SESSION_MEDIA_MESSAGE_MAX_ENTRIES_V1,
      });
    }
  };

  const resetTurnState = () => {
    turnState = createTurnState();
    params.turnAssistantPreviewTracker?.reset();
  };

  const retireCurrentTurn = (): RuntimeTurnState => {
    const turn = turnState;
    stopPendingPump();
    publishInFlightSteerCapabilities(false);
    resetTurnState();
    setThinking(false);
    return turn;
  };

  /** The provider's verdict on a turn it answered: null when the turn succeeded. */
  const classifyAnsweredTurnFailure = (turn: RuntimeTurnState, stopReason: StopReason | null): Error | null =>
    params.hooks?.classifyAssistantTurnFailure?.({ text: turn.modelOutputState.segmentText, lastMessageText: turn.lastModelOutputText,
      turnText: turn.modelOutputState.turnText, processEnv: params.processEnv ?? process.env, stopReason, providerSessionId: sessionId }) ?? null;

  /**
   * Continue, once, a turn the provider answered with a failure it classifies as transient after the
   * model had answered; the backend keeps the turn open meanwhile. Any other answer settles normally,
   * so a real failure, or a continuation that fails too, still fails the turn.
   */
  const decideFailedTurnContinuation: AcpFailedTurnContinuationDecider = async ({ outcome }) => {
    const turn = turnState;
    if (turn.turnAborted || (outcome.kind !== 'completed' && outcome.kind !== 'refused')) return null;
    // The answer's output is applied in provider order before it is judged.
    await pendingTurnSettlement;
    if (turn !== turnState || turn.turnAborted) return null;
    const failure = classifyAnsweredTurnFailure(turn, outcome.stopReason);
    const continuation = readTurnFailureContinuation(failure);
    if (!failure || !continuation) return null;
    const decision = resolveRecoverableTurnFailureRetryDecision({
      attemptCount: turn.failureContinuations,
      maxRetries: 1,
      providerWillRetry: false,
      failureRetryAfterMs: null,
      failedTurnHadMeaningfulActivity: true,
      promptMode: 'continue',
      originalPrompt: '',
      continuationPrompt: GENERIC_CONTINUATION_RESUME_PROMPT,
    });
    if (decision.action !== 'retry') {
      logger.warn(`[${params.provider}] Transient turn failure persisted after its continuation; failing the turn`, { error: failure.message });
      return null;
    }
    turn.failureContinuations += 1;
    logger.warn(`[${params.provider}] Continuing the turn after a transient provider failure`, { error: failure.message });
    params.session.sendSessionEvent?.({ type: 'message', message: continuation.notice });
    // The continued reply starts its own assistant row, as after a steer.
    await enqueueTurnSettlement(() => closeModelOutputSegment(turn));
    return decision.prompt;
  };

  const rememberTurnOutcome = (outcome: AcpTurnOutcome | void, turn: RuntimeTurnState = turnState): void => {
    // A response callback racing the abort acknowledgement cannot replace cancellation.
    if (turn.pendingTurnOutcome?.kind === 'aborted') return;
    if (turn.pendingTurnOutcome?.kind === 'failed') throw turn.pendingTurnOutcome.error;
    if (!turn.turnAborted && (!outcome || outcome.kind === 'completed' || outcome.kind === 'refused')) {
      const failure = classifyAnsweredTurnFailure(turn, outcome?.stopReason ?? null);
      if (failure) throw failure;
    }
    if (!outcome) return;
    turn.pendingTurnOutcome = outcome;
    if (outcome.kind !== 'completed') {
      turn.turnAborted = true;
    }
  };

  /** Share one completion promise per turn and observe rejection while publication delays its settlement consumer. */
  const waitForTurnResponse = (b: AcpRuntimeBackend, turn: RuntimeTurnState): Promise<AcpTurnOutcome | void> => {
    if (!turn.responseCompletion) {
      turn.responseCompletion = b.waitForResponseComplete?.() ?? Promise.resolve();
      // Publication can defer the settlement consumer; keep the rejection observed
      // while that consumer still receives the original completion promise.
      void turn.responseCompletion.catch(() => {});
    }
    return turn.responseCompletion;
  };

  const createRuntimeHandledTurnAbortError = (cause: unknown): Error => {
    const error = new Error(`${params.provider} ACP runtime turn aborted`);
    (error as Error & { cause?: unknown }).cause = cause;
    return error;
  };

  /** Classify cancellation by its error type; provider error prose cannot establish user intent. */
  const isTurnCancellationError = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';

  /** Preserve typed cancellation while distinguishing failures already surfaced by this turn from a fresh prompt error. */
  const rethrowPromptError = (error: unknown, turn: RuntimeTurnState = turnState): never => {
    if (isTurnCancellationError(error)) rememberTurnOutcome({ kind: 'aborted', stopReason: 'cancelled' }, turn);
    if (turn.turnAborted && !isTurnCancellationError(error)) {
      throw createRuntimeHandledTurnAbortError(error);
    }
    throw error;
  };

  const createRejectedBeforeProviderEffectError = (
    cause: unknown,
    reason: 'runtime_disposed_before_delivery' | 'provider_rejected_before_acceptance' = 'runtime_disposed_before_delivery',
  ): ProviderPromptSubmissionRejectedBeforeEffectError =>
    cause instanceof ProviderPromptSubmissionRejectedBeforeEffectError
      ? cause
      : new ProviderPromptSubmissionRejectedBeforeEffectError(
          reason,
          cause,
        );

  const rethrowAcpPromptSubmissionError = (error: unknown, turn: RuntimeTurnState): never => {
    if (
      error instanceof AcpPromptSubmissionPhaseError
      && error.phase === 'rejected_before_effect'
    ) {
      // A backend that knows why it refused (e.g. temporarily unavailable) keeps that reason.
      throw createRejectedBeforeProviderEffectError(
        error.cause instanceof ProviderPromptSubmissionRejectedBeforeEffectError ? error.cause : error,
        'provider_rejected_before_acceptance',
      );
    }
    if (error instanceof AcpPromptSubmissionPhaseError && error.phase === 'effect_may_have_occurred') {
      throw new ProviderPromptSubmissionUnconfirmedError();
    }
    return rethrowPromptError(error, turn);
  };

  const rebalanceTurnUnavailableSessionMedia = (turn: RuntimeTurnState): void => {
    const unavailable = [...turn.unavailableSessionMediaByDedupeKey.values()].flat();
    const bounded = boundSessionMediaEnvelopeEntries({
      media: turn.persistedSessionMediaItems,
      unavailable,
      maxEntries: SESSION_MEDIA_MESSAGE_MAX_ENTRIES_V1,
    });
    turn.sessionMediaTurnState.recordOverflow(bounded.droppedCount);
    let remainingUnavailable = bounded.unavailable.length;
    const retainedByDedupeKey = new Map<string, SessionMediaUnavailableV1[]>();
    for (const [dedupeKey, entries] of turn.unavailableSessionMediaByDedupeKey) {
      if (remainingUnavailable <= 0) break;
      const retained = entries.slice(0, remainingUnavailable);
      if (retained.length > 0) retainedByDedupeKey.set(dedupeKey, retained);
      remainingUnavailable -= retained.length;
    }
    turn.unavailableSessionMediaByDedupeKey.clear();
    for (const [dedupeKey, entries] of retainedByDedupeKey) {
      turn.unavailableSessionMediaByDedupeKey.set(dedupeKey, entries);
    }
  };

  const persistSessionMediaSources = async (
    source: string,
    items: readonly RuntimeSessionMediaSource[],
    recordUnavailableForTurn = true,
    turn: RuntimeTurnState = turnState,
  ): Promise<RuntimeSessionMediaPersistResult> => {
    if (!params.sessionMedia) {
      logger.debug(`[${params.provider}] Session media emitted before media persister is wired; dropping transient sources`);
      return { media: [], unavailable: [] };
    }
    const generation = runtimeGeneration;
    const persistedItems: SessionMediaItemV1[] = [];
    const unavailableItems: SessionMediaUnavailableV1[] = [];
    for (const { item, dedupeKey } of turn.sessionMediaTurnState.admit(items)) {
      const persistence = sessionMediaPersistenceQueueTail.then(async () => {
        if (generation !== runtimeGeneration) return;
        try {
          const persisted = await Promise.resolve(params.sessionMedia!.persist({
            type: 'session-media',
            source,
            media: [item],
          }));
          if (generation !== runtimeGeneration) return;
          if (!recordUnavailableForTurn) {
            const bounded = boundSessionMediaEnvelopeEntries({
              media: persisted.media,
              unavailable: persisted.unavailable,
              maxEntries: SESSION_MEDIA_MESSAGE_MAX_ENTRIES_V1,
            });
            persistedItems.push(...bounded.media);
            unavailableItems.push(...bounded.unavailable);
            turn.sessionMediaTurnState.recordOverflow(bounded.droppedCount);
            turn.sessionMediaTurnState.finish(
              dedupeKey,
              persisted.media.length > 0
                ? 'persisted'
                : persisted.unavailable.length > 0
                  ? 'unavailable'
                  : 'release',
            );
            return;
          }
          if (persisted.media.length > 0) {
            turn.unavailableSessionMediaByDedupeKey.delete(dedupeKey);
            const bounded = boundSessionMediaEnvelopeEntries({
              media: [...turn.persistedSessionMediaItems, ...persisted.media],
              unavailable: [],
              maxEntries: SESSION_MEDIA_MESSAGE_MAX_ENTRIES_V1,
            });
            const acceptedMedia = bounded.media.slice(turn.persistedSessionMediaItems.length);
            turn.sessionMediaTurnState.recordOverflow(bounded.droppedCount);
            if (acceptedMedia.length === 0) {
              // Persistence already completed for this admitted key. Keep the slot terminal even
              // when a multi-item result exceeded the remaining durable-envelope capacity, so a
              // provider cannot force repeated persistence work with the same dropped source.
              turn.sessionMediaTurnState.finish(dedupeKey, 'persisted');
              return;
            }
            persistedItems.push(...acceptedMedia);
            turn.persistedSessionMediaItems.push(...acceptedMedia);
            rebalanceTurnUnavailableSessionMedia(turn);
            turn.sessionMediaTurnState.finish(dedupeKey, 'persisted');
            return;
          }
          if (persisted.unavailable.length > 0) {
            turn.unavailableSessionMediaByDedupeKey.set(dedupeKey, [...persisted.unavailable]);
            rebalanceTurnUnavailableSessionMedia(turn);
            const acceptedUnavailable = turn.unavailableSessionMediaByDedupeKey.get(dedupeKey) ?? [];
            unavailableItems.push(...acceptedUnavailable);
            turn.sessionMediaTurnState.finish(dedupeKey, 'unavailable');
            return;
          }
          turn.sessionMediaTurnState.finish(dedupeKey, 'release');
        } catch (error) {
          turn.sessionMediaTurnState.finish(dedupeKey, 'release');
          throw error;
        }
      });
      sessionMediaPersistenceQueueTail = persistence.then(
        () => undefined,
        () => undefined,
      );
      await persistence;
    }
    return { media: persistedItems, unavailable: unavailableItems };
  };

  const persistSessionMediaMessage = (msg: RuntimeSessionMediaMessage, turn: RuntimeTurnState): void => {
    const persistPromise = persistSessionMediaSources(msg.source, msg.media, true, turn)
      .then(() => undefined)
      .catch((error) => {
        logger.debug(`[${params.provider}] Failed to persist session media (non-fatal)`, error);
      });
    turn.sessionMediaTurnState.track(persistPromise);
  };

  const drainPendingSessionMediaPersistence = async (turn: RuntimeTurnState): Promise<void> => {
    await turn.sessionMediaTurnState.drain();
  };

  const buildSessionMediaEnvelope = (
    media: readonly SessionMediaItemV1[],
    unavailable: readonly SessionMediaUnavailableV1[] = [],
  ): Record<string, unknown> => ({
    kind: SESSION_MEDIA_MESSAGE_META_KIND_V1,
    payload: {
      media,
      ...(unavailable.length > 0 ? { unavailable } : {}),
    },
  });

  const buildSessionMediaMeta = (
    media: readonly SessionMediaItemV1[],
    existingMeta?: Record<string, unknown>,
    unavailable: readonly SessionMediaUnavailableV1[] = [],
  ): Record<string, unknown> => {
    const envelope = buildSessionMediaEnvelope(media, unavailable);
    const base = existingMeta ? { ...existingMeta } : {};
    if (base.happier !== undefined) {
      return {
        ...base,
        happierMedia: envelope,
      };
    }
    return {
      ...base,
      happier: envelope,
    };
  };

  const extractToolResultSessionMedia = (
    callId: string,
    result: unknown,
  ): RuntimeSessionMediaSource[] => {
    const candidates: unknown[] = [result];
    const record = asRecord(result);
    if (record) {
      if (record.output !== undefined) candidates.push(record.output);
      if (record.result !== undefined) candidates.push(record.result);
      if (record.content !== undefined) candidates.push(record.content);
    }

    const byDedupeKey = new Map<string, RuntimeSessionMediaSource>();
    for (const candidate of candidates) {
      const extracted = extractAcpMediaContentBlocks(candidate, {
        source: 'acp-tool-result',
        originSource: 'tool-output',
        toolCallId: callId,
        dedupePrefix: 'acp:tool-result',
      });
      for (const item of extracted.media) {
        byDedupeKey.set(resolveSessionMediaDedupeKey(item), item);
      }
    }
    return [...byDedupeKey.values()];
  };

  const forwardToolResultWithMedia = (
    msg: Extract<AgentMessage, { type: 'tool-result' }>,
    forward: (next: AgentMessage) => void,
    turn: RuntimeTurnState,
  ): void => {
    const media = extractToolResultSessionMedia(msg.callId, msg.result);
    if (media.length === 0 || !params.sessionMedia) {
      forward(msg);
      return;
    }

    const forwardPromise = persistSessionMediaSources('acp-tool-result', media, false, turn)
      .then((result) => {
        if (result.media.length === 0 && result.unavailable.length === 0) {
          forward(msg);
          return;
        }
        forward({
          ...msg,
          meta: buildSessionMediaMeta(result.media, msg.meta, result.unavailable),
        });
      })
      .catch((error) => {
        logger.debug(`[${params.provider}] Failed to persist tool-result session media (non-fatal)`, error);
        forward(msg);
      });
    turn.sessionMediaTurnState.track(forwardPromise);
  };

  type TerminalTurnSnapshot = Readonly<{
    providerTurnId: string | null;
    turnInFlight: boolean;
    taskStartedSent: boolean;
  }>;

  const captureTerminalTurn = (turn: RuntimeTurnState = turnState): TerminalTurnSnapshot => ({
    providerTurnId: turn.currentTurnId ?? (turn.turnInFlight ? (turn.currentTurnId ??= randomUUID()) : null),
    turnInFlight: turn.turnInFlight || turn.currentTurnId !== null,
    taskStartedSent: turn.taskStartedSent,
  });

  const beginCapturedLifecycleTurn = (turn: TerminalTurnSnapshot): Promise<string | null> => {
    if (turn.turnInFlight && !turn.taskStartedSent && params.session.sessionTurnLifecycle) {
      return params.session.sessionTurnLifecycle.beginTurn({
        provider: params.provider,
        ...(turn.providerTurnId ? { providerTurnId: turn.providerTurnId } : {}),
      }).then((handle) => handle.turnId);
    }
    return Promise.resolve(turn.providerTurnId);
  };

  const completeCapturedTurn = async (turn: TerminalTurnSnapshot): Promise<void> => {
    await beginCapturedLifecycleTurn(turn);
    if (!turn.providerTurnId) return;
    params.session.sendAgentMessage(params.provider, { type: 'task_complete', id: turn.providerTurnId });
    await recordSessionTurnCompleted({
      session: params.session,
      provider: params.provider,
      providerTurnId: turn.providerTurnId,
    });
  };

  const publishTerminalCompatibilityMarker = (
    body: Extract<ACPMessageData, { type: 'turn_failed' | 'turn_aborted' }>,
  ): void => {
    const lifecycle = params.session.sessionTurnLifecycle;
    if (!lifecycle || !lifecycle.hasActiveTurn()) {
      params.session.sendAgentMessage(params.provider, body);
      return;
    }

    // The lifecycle mutation above already terminalized the captured turn. If another turn became
    // active while transcript settlement was pending, commit the legacy marker without feeding it
    // back through the lifecycle adapter, where it would otherwise terminalize that newer turn.
    void params.session.sendAgentMessageCommitted(params.provider, body, { localId: randomUUID() }).catch((error) => {
      logger.debug(`[${params.provider}] Failed to commit delayed status:error compatibility marker (non-fatal)`, error);
    });
  };

  const notifyAcceptedTurnFailure = (error: unknown, issue: SessionRuntimeIssueV1): void => {
    void params.hooks?.onTurnFailure?.({ error, issue, sessionId: params.happierSessionId ?? null,
      session: params.session, processEnv: params.processEnv ?? process.env }).catch(() => {
      logger.infoFile('[ACP] accepted_turn_failure_report_unavailable');
    });
  };

  /** Publish a provider failure against its captured turn; only a typed cancellation suppresses the failure record. */
  const beginStatusErrorSurface = (
    detailRaw: unknown,
    turn: TerminalTurnSnapshot = captureTerminalTurn(),
    cause: 'status_error' | 'session_error' = 'status_error',
  ): Promise<Extract<ACPMessageData, { type: 'turn_failed' }> | null> | null => {
    if (isTurnCancellationError(detailRaw)) return null;
    const compatibilityMarkerId = beginCapturedLifecycleTurn(turn);
    let failureTurnId: string | null = null;
    const issuePromise = surfacePrimarySessionRuntimeIssue({
      cause,
      provider: params.provider,
      providerTurnId: turn.providerTurnId,
      error: detailRaw,
      session: { sessionTurnLifecycle: params.session.sessionTurnLifecycle },
      allocateTurnWhenIdle: true,
      onFailureTurn: ({ turnId, issue }) => {
        failureTurnId = turnId;
        notifyAcceptedTurnFailure(detailRaw, issue);
      },
    });
    return Promise.all([compatibilityMarkerId, issuePromise]).then(([markerId, issue]) => {
      if (!params.session.sessionTurnLifecycle && issue) notifyAcceptedTurnFailure(detailRaw, issue);
      const id = markerId ?? failureTurnId;
      if (id || !params.session.sessionTurnLifecycle) {
        return {
          type: 'turn_failed',
          id: id ?? randomUUID(),
          ...(issue ? { issue } : {}),
        };
      }
      return null;
    });
  };

  const beginStatusAbortSurface = (
    turn: TerminalTurnSnapshot,
  ): Promise<Extract<ACPMessageData, { type: 'turn_aborted' }> | null> => {
    if (!params.session.sessionTurnLifecycle) {
      return Promise.resolve(
        turn.providerTurnId ? { type: 'turn_aborted', id: turn.providerTurnId } : null,
      );
    }
    const compatibilityMarkerId = beginCapturedLifecycleTurn(turn);
    const settlement = surfacePrimarySessionRuntimeIssue({
      cause: 'cancelled',
      provider: params.provider,
      providerTurnId: turn.providerTurnId,
      session: params.session,
    });
    return Promise.all([compatibilityMarkerId, settlement]).then(([markerId]) => {
      if (turn.turnInFlight && markerId) {
        return { type: 'turn_aborted', id: markerId };
      }
      return null;
    });
  };

  const flushCapturedTurnTranscript = async (
    turn: RuntimeTurnState,
    options: Parameters<typeof streamedTranscriptWriter.flushAll>[0],
  ): Promise<void> => {
    await drainPendingSessionMediaPersistence(turn);
    const unavailable = [...turn.unavailableSessionMediaByDedupeKey.values()].flat();
    const mediaMeta = turn.persistedSessionMediaItems.length > 0 || unavailable.length > 0
      ? buildSessionMediaMeta(turn.persistedSessionMediaItems, undefined, unavailable)
      : null;
    const attachedMedia = mediaMeta ? streamedTranscriptWriter.mergeAssistantMeta(mediaMeta) : false;
    const summary = await streamedTranscriptWriter.flushAll(options);
    if (mediaMeta && !attachedMedia) {
      await params.session.sendAgentMessageCommitted(
        params.provider,
        { type: 'message', message: '' },
        { localId: randomUUID(), meta: mediaMeta, provenance: observedTranscriptProvenance },
      );
    }
    if (summary.segments.some((segment) => segment.sawText && !segment.didDurablyFlush)) {
      throw new Error('ACP transcript publication remains unresolved');
    }
  };

  const settlePromptFailure = async (detailRaw: unknown, turn: RuntimeTurnState): Promise<boolean> => {
    const failedTurn = captureTerminalTurn(turn);
    const issueError = normalizeAcpPromptFailureRuntimeIssueError({
      provider: params.provider,
      error: detailRaw,
      turnInFlight: failedTurn.turnInFlight,
    });
    const compatibilityMarkerId = beginCapturedLifecycleTurn(failedTurn);
    const issuePromise = surfacePrimarySessionRuntimeIssue({
      cause: 'session_error',
      provider: params.provider,
      providerTurnId: failedTurn.providerTurnId,
      error: issueError,
      session: { sessionTurnLifecycle: params.session.sessionTurnLifecycle },
      onFailureTurn: ({ issue }) => notifyAcceptedTurnFailure(detailRaw, issue),
    });
    try {
      await flushCapturedTurnTranscript(turn, { reason: 'abort', interruptedReason: 'prompt-error' });
    } catch (error) {
      logger.debug(`[${params.provider}] Failed to flush streamed transcript after prompt failure`, error);
    }
    await abortPendingAcpPermissionRequests(
      params.permissionHandler,
      'ACP runtime prompt failed',
      (error) => {
        logger.debug(`[${params.provider}] Failed to abort pending permission requests after prompt failure`, error);
      },
    );

    const [markerId, issue] = await Promise.all([compatibilityMarkerId, issuePromise]);
    let compatibilityMarkerSent = false;
    if (failedTurn.turnInFlight && markerId) {
      publishTerminalCompatibilityMarker({
        type: 'turn_failed',
        id: markerId,
        ...(issue ? { issue } : {}),
      });
      compatibilityMarkerSent = true;
    }
    traceAcpPromptFailureBoundary({
      provider: params.provider,
      error: detailRaw,
      issue: issue ?? null,
      turnInFlight: failedTurn.turnInFlight,
      lifecycleAvailable: !!params.session.sessionTurnLifecycle,
      compatibilityMarkerSent,
    });
    if (!params.session.sessionTurnLifecycle && issue) notifyAcceptedTurnFailure(detailRaw, issue);
    clearToolCallCache();
    params.turnAssistantPreviewTracker?.reset();
    return true;
  };

  const isLiveAdoptedProviderTurn = (turn: RuntimeTurnState): boolean => (
    turn.adoptedProviderTurn
    && turn === turnState
    && backend?.hasActiveProviderTurn?.() === true
    && !turn.turnAborted
    && !turn.settlement
  );

  /** Queue failure settlement once for the originating turn without stopping a newer turn's activity indicator. */
  const surfacePromptFailure = async (detailRaw: unknown, turn = hostCallerTurn ?? turnState): Promise<boolean> => {
    if (isTurnCancellationError(detailRaw)) return false;
    if (isLiveAdoptedProviderTurn(turn)) return false;
    if (turn.turnAborted) return true;
    turn.turnAborted = true;
    if (turn === turnState) {
      setThinking(false);
    }
    return enqueueTurnSettlement(() => settlePromptFailure(detailRaw, turn));
  };

  const settleProviderTurn = (
    turn: RuntimeTurnState,
    successor: RuntimeTurnState | null,
    settle: () => Promise<void>,
  ): Promise<void> => enqueueTurnSettlement(async () => {
    try {
      await settle();
    } finally {
      if (
        turn.notifyOnProviderTurnCompletion
        && turn.pendingTurnOutcome?.kind !== 'aborted'
        && successor
        && successor !== turn
        && successor.currentTurnId !== null
        && !successor.turnInFlight
        && !successor.adoptedProviderTurn
      ) {
        // A failed continuation may pass Ready onward; only a successful one can announce it.
        successor.notifyOnProviderTurnCompletion = true;
      }
    }
  });

  /** Retire the captured turn before awaiting completion so late settlement cannot borrow a successor's transcript identity. */
  const flushCapturedTurn = (turn: RuntimeTurnState, completion?: Promise<AcpTurnOutcome | void>): Promise<void> => {
    if (turn.settlement) return turn.settlement;
    if (!turn.currentTurnId && !turn.turnInFlight) {
      // An idle cancellation has no task to terminalize, but its aborted context
      // must retire before the next provider input is observed.
      if (turn === turnState && turn.turnAborted) retireCurrentTurn();
      return enqueueTurnSettlement(clearToolCallCache);
    }
    const terminalTurn = captureTerminalTurn(turn);
    if (turn === turnState) retireCurrentTurn();
    const nextTurnState = turnState;
    const permissionSettlement = abortPendingAcpPermissionRequests(
      params.permissionHandler,
      turn.turnAborted ? 'ACP runtime turn aborted' : 'ACP runtime turn ended',
      (error) => {
        logger.debug(`[${params.provider}] Failed to abort pending permission requests at turn boundary`, error);
      },
      { keepRetainedPastTurn: !turn.turnAborted },
    );
    turn.settlement = settleProviderTurn(turn, nextTurnState, async () => {
      if (turn.pendingTurnOutcome?.kind === 'failed') {
        if (!turn.turnAborted) {
          turn.turnAborted = true;
          await settlePromptFailure(turn.pendingTurnOutcome.error, turn);
        }
        return;
      }
      if (completion) {
        try {
          const outcome = await completion;
          if (outcome?.kind === 'failed') {
            throw outcome.error;
          }
          rememberTurnOutcome(outcome, turn);
        } catch (error) {
          if (isTurnCancellationError(error)) {
            rememberTurnOutcome({ kind: 'aborted', stopReason: 'cancelled' }, turn);
          } else if (!turn.turnAborted) {
            turn.pendingTurnOutcome = { kind: 'failed', error: error instanceof Error ? error : new Error(String(error)) };
            turn.turnAborted = true;
            await settlePromptFailure(error, turn);
            return;
          }
        }
      }
      try {
        const transcriptError = await flushCapturedTurnTranscript(
          turn,
          turn.turnAborted
            ? { reason: 'abort', interruptedReason: 'turn-aborted' }
            : { reason: 'turn-end' },
        ).then(() => null, (error: unknown) => ({ error }));
        await permissionSettlement;
        if (turn.pendingTurnOutcome && turn.pendingTurnOutcome.kind !== 'completed') {
          const providerTurnId = turn.currentTurnId ??= randomUUID();
          if (!turn.taskStartedSent && params.session.sessionTurnLifecycle) {
            await params.session.sessionTurnLifecycle.beginTurn({
              provider: params.provider,
              providerTurnId,
            });
          }
          const markerType = turn.pendingTurnOutcome.kind === 'aborted' ? 'turn_cancelled' : 'turn_aborted';
          params.session.sendAgentMessage(params.provider, { type: markerType, id: providerTurnId });
          if (params.session.sessionTurnLifecycle) {
            await params.session.sessionTurnLifecycle.cancelTurn({
              provider: params.provider,
              providerTurnId,
            });
          }
        }
        if (transcriptError) throw transcriptError.error;
        if (!turn.turnAborted && turn.turnInFlight) {
          try {
            params.hooks?.onBeforeFlushTurn?.({
              sendToolCall: ({ toolName, input, callId }) => {
                const resolvedCallId = typeof callId === 'string' && callId.length > 0 ? callId : randomUUID();
                params.session.sendAgentMessage(params.provider, {
                  type: 'tool-call',
                  callId: resolvedCallId,
                  name: toolName,
                  input,
                  id: randomUUID(),
                });
                return resolvedCallId;
              },
              sendToolResult: ({ callId, output }) => {
                params.session.sendAgentMessage(params.provider, {
                  type: 'tool-result',
                  callId,
                  output,
                  id: randomUUID(),
                });
              },
            });
          } catch (e) {
            logger.debug(`[${params.provider}] onBeforeFlushTurn hook failed (non-fatal)`, e);
          }
        }

        if (!turn.turnAborted) {
          await completeCapturedTurn(terminalTurn);
        }
      } catch (error) {
        if (!turn.turnAborted) {
          turn.turnAborted = true;
          const marker = await beginStatusErrorSurface(error, terminalTurn, 'session_error');
          if (marker) publishTerminalCompatibilityMarker(marker);
        }
        throw error;
      } finally {
        clearToolCallCache();
        reportTurnMediaOverflow(turn);
        params.turnAssistantPreviewTracker?.reset();
      }

      if (
        (params.promptTurnOwner === 'provider' || turn.notifyOnProviderTurnCompletion)
        && terminalTurn.providerTurnId
        && turnState === nextTurnState
        && turnState.currentTurnId === null
        && !turn.turnAborted
        && (!turn.pendingTurnOutcome || turn.pendingTurnOutcome.kind === 'completed')
      ) {
        params.onProviderTurnCompleted?.({ assistantText: turn.modelOutputState.turnText || null });
      }
    });
    return turn.settlement;
  };

  const flushTurn = async (): Promise<ProviderTurnCompletionResult> => {
    const turn = hostCallerTurn ?? turnState;
    if (isLiveAdoptedProviderTurn(turn)) {
      turn.turnInFlight = false;
      turn.adoptedProviderTurn = false;
      turn.notifyOnProviderTurnCompletion = true;
      hostCallerTurn = null;
      return { assistantText: null, releasedToProviderTurn: true };
    }
    hostCallerTurn = null;
    await flushCapturedTurn(turn);
    return { assistantText: turn.modelOutputState.turnText || null };
  };

  const publishRuntimeMetadataBestEffort = (
    updater: (metadata: Metadata) => Metadata,
    reason: string,
  ): void => {
    const publicationGeneration = runtimeMetadataPublicationGeneration;
    updateMetadataBestEffort(
      params.session,
      (metadata) => publicationGeneration === runtimeMetadataPublicationGeneration
        ? updater(metadata)
        : metadata,
      `[${params.provider}]`,
      reason,
    );
  };

  const publishProviderSessionInfo = (
    update: { title?: string | null; updatedAt?: string | null },
    observedAt: number,
  ): void => {
    const providerSessionId = sessionId;
    if (!providerSessionId) {
      pendingProviderSessionInfo = {
        update: {
          ...(pendingProviderSessionInfo?.update ?? {}),
          ...update,
        },
        observedAt,
      };
      return;
    }
    publishRuntimeMetadataBestEffort(
      (metadata) => {
        // ApiSessionClient may invoke this updater only after waiting for its metadata lock or
        // reconnecting. A reset cannot cancel that external queue, so make the delayed write a
        // no-op unless it still belongs to the active provider-session lifecycle.
        if (sessionId !== providerSessionId) {
          return metadata;
        }
        return applyProviderSessionInfoUpdate({
          metadata,
          provider: params.provider,
          sessionId: providerSessionId,
          observedAt,
          update,
        });
      },
      'session_info_update',
    );
  };

  const flushPendingProviderSessionInfo = (): void => {
    const pending = pendingProviderSessionInfo;
    if (!pending || !sessionId) return;
    pendingProviderSessionInfo = null;
    publishProviderSessionInfo(pending.update, pending.observedAt);
  };

  const attachMessageHandler = (b: AcpRuntimeBackend) => {
    messageForwarder?.dispose();
    stopObservingProviderTurnEvents?.();
    const handlerGeneration = runtimeMetadataPublicationGeneration;
    stopObservingProviderTurnEvents = b.onProviderTurnEvent?.(() => {
      if (handlerGeneration !== runtimeMetadataPublicationGeneration) return;
      params.session.sessionTurnLifecycle?.observeProviderTurnEvent();
    }) ?? null;
    const sendAcp: AcpSendFn = (provider, body, opts) => params.session.sendAgentMessage(provider, body, opts);
    const forwarder = createAcpAgentMessageForwarder({
      sendAcp,
      provider: params.provider,
      makeId: () => randomUUID(),
    });
    const resolveToolCallSidechainId = params.hooks?.createToolCallSidechainResolver?.({ processEnv: params.processEnv ?? process.env }) ?? null;
    const sidechainForwarders = new Map<string, ReturnType<typeof createAcpAgentMessageForwarder>>();
    const forwarderFor = (sidechainId: string | null): ReturnType<typeof createAcpAgentMessageForwarder> => {
      if (!sidechainId) return forwarder;
      let sidechainForwarder = sidechainForwarders.get(sidechainId);
      if (!sidechainForwarder) {
        sidechainForwarder = createAcpAgentMessageForwarder({
          sendAcp,
          provider: params.provider,
          sidechainId,
          preserveProviderCallIds: true,
          makeId: () => randomUUID(),
        });
        sidechainForwarders.set(sidechainId, sidechainForwarder);
      }
      return sidechainForwarder;
    };
    const readMessageSidechainId = (msg: AgentMessage): string | null => {
      if (!resolveToolCallSidechainId) return null;
      try {
        if (msg.type === 'tool-call') {
          return resolveToolCallSidechainId({ callId: msg.callId, toolName: msg.toolName, input: msg.args, sessionId });
        }
        if (msg.type === 'tool-result') {
          return resolveToolCallSidechainId({ callId: msg.callId, toolName: msg.toolName, input: undefined, sessionId });
        }
        const callId = msg.type === 'permission-request' ? readNonBlankOpaqueIdentifier(msg.id)
          : msg.type === 'status' ? readNonBlankOpaqueIdentifier(msg.toolCallId)
            : null;
        if (callId) return resolveToolCallSidechainId({ callId, toolName: null, input: undefined, sessionId });
      } catch (error) {
        logger.warn(`[${params.provider}] Subagent tool attribution failed; keeping the call in the main thread`, error);
      }
      return null;
    };
    messageForwarder = {
      forward: forwarder.forward,
      dispose: () => {
        forwarder.dispose();
        for (const sidechainForwarder of sidechainForwarders.values()) sidechainForwarder.dispose();
        sidechainForwarders.clear();
      },
    };

    const handleProviderSessionInfoMessage = (msg: AgentMessage): boolean => {
      if (msg.type !== 'event' || msg.name !== 'session_info_update') return false;
      const payloadRecord = asRecord(msg.payload);
      if (!payloadRecord) return true;
      const update: { title?: string | null; updatedAt?: string | null } = {};
      if (Object.prototype.hasOwnProperty.call(payloadRecord, 'title')) {
        const title = payloadRecord.title;
        if (title === null || typeof title === 'string') update.title = title;
      }
      if (Object.prototype.hasOwnProperty.call(payloadRecord, 'updatedAt')) {
        const updatedAt = payloadRecord.updatedAt;
        if (updatedAt === null || typeof updatedAt === 'string') update.updatedAt = updatedAt;
      }
      publishProviderSessionInfo(update, Date.now());
      return true;
    };

    b.onMessage((msg: AgentMessage) => {
      if (handlerGeneration !== runtimeMetadataPublicationGeneration) return;
      if (handleProviderSessionInfoMessage(msg)) return;
      if (msg.type === 'status') {
        if (msg.status === 'running' && !turnState.turnInFlight && !turnState.currentTurnId) {
          ensureCurrentTurnId();
          publishInFlightSteerCapabilities(true);
          startPendingPumpIfNeeded();
          setThinking(true);
        }
        if (isModelOutputSegmentBoundary(msg, turnState.modelOutputState) && !readMessageSidechainId(msg)) {
          const turn = turnState;
          void enqueueTurnSettlement(() => closeModelOutputSegment(turn)).catch((error) => {
            logger.debug(`[${params.provider}] Failed to close streamed transcript segment on status boundary`, error);
          });
        }
        if (msg.status === 'running') {
          publishTaskStarted();
          if (turnState.turnInFlight && acpTraceMarkersEnabled && sessionId) {
            recordToolTraceEvent({
              direction: 'inbound',
              sessionId,
              protocol: 'acp',
              provider: params.provider,
              kind: 'trace-marker',
              payload: { event: 'acp_status_running' },
            });
          }
        }

        if (msg.status === 'error') {
          const statusErrorTurn = captureTerminalTurn();
          const turn = turnState;
          const failureError = msg.error ?? msg.detail;
          const shouldSurfaceFailure = !turn.turnAborted && !isTurnCancellationError(failureError);
          turn.turnAborted = true;
          if (!turn.turnInFlight) retireCurrentTurn();
          void settleProviderTurn(turn, shouldSurfaceFailure ? turnState : null, async () => {
            const transcriptFlush = flushCapturedTurnTranscript(turn, { reason: 'abort', interruptedReason: 'status-error' });
            const statusErrorSettlement = shouldSurfaceFailure
              ? beginStatusErrorSurface(failureError, statusErrorTurn)
              : beginStatusAbortSurface(statusErrorTurn);
            try {
              await transcriptFlush;
            } catch (error) {
              logger.debug(`[${params.provider}] Failed to flush streamed transcript after status:error`, error);
            }
            const marker = await statusErrorSettlement;
            if (marker) publishTerminalCompatibilityMarker(marker);
            clearToolCallCache();
            reportTurnMediaOverflow(turn);
            params.turnAssistantPreviewTracker?.reset();
          }).catch((error) => {
            logger.debug(`[${params.provider}] Failed to persist primary session runtime issue (non-fatal)`, error);
          });
          void abortPendingAcpPermissionRequests(params.permissionHandler, 'ACP runtime status:error', (error) => {
            logger.debug(`[${params.provider}] Failed to abort pending permission requests after status:error`, error);
          });
          setThinking(false);
        }
        if (msg.status === 'idle' && (!turnState.turnInFlight || msg.turnFinished || msg.turnCancelled)) {
          const turn = turnState;
          if (msg.turnCancelled && !turn.turnAborted && (turn.currentTurnId || turn.turnInFlight)) {
            rememberTurnOutcome({ kind: 'aborted', stopReason: 'cancelled' }, turn);
          }
          const completion = msg.turnFinished && !msg.turnCancelled ? waitForTurnResponse(b, turn) : undefined;
          void flushCapturedTurn(turn, completion).catch((error) => {
            logger.infoFile(`[${params.provider}] Failed to settle provider turn`, error);
          });
        }
        return;
      }
      const turn = turnState;
      const sidechainId = readMessageSidechainId(msg);
      const threadForwarder = forwarderFor(sidechainId);
      const applyMessage = (): void | Promise<void> => {
        switch (msg.type) {
          case 'model-output': {
            turn.lastModelOutputText = msg.textDelta ?? msg.fullText ?? '';
            const change = reconcileModelOutput(turn.modelOutputState, msg);
            const deltaRaw = change.kind === 'append' ? change.text : '';
            if (acpTraceMarkersEnabled && sessionId && deltaRaw.includes('ACP_STUB_')) {
              // Trace only deterministic stub markers (never arbitrary assistant text) so provider harness
              // can coordinate mid-turn steer without requiring tool-calls or vendor credentials.
              recordToolTraceEvent({
                direction: 'inbound',
                sessionId,
                protocol: 'acp',
                provider: params.provider,
                kind: 'trace-marker',
                payload: { text: deltaRaw },
              });
            }
            handleAcpModelOutputDelta({
              delta: deltaRaw,
              messageBuffer: params.messageBuffer,
              getIsResponseInProgress: () => turn.isResponseInProgress,
              setIsResponseInProgress: (value) => { turn.isResponseInProgress = value; },
              appendToAccumulatedResponse: () => {},
            });
            params.turnAssistantPreviewTracker?.replace(turn.modelOutputState.turnText);

            if (change.kind === 'replace') {
              params.messageBuffer.updateLastMessage(turn.modelOutputState.turnText, 'assistant', { replace: true });
              if (!streamedTranscriptWriter.overrideAssistantText(turn.modelOutputState.segmentText)) {
                streamedTranscriptWriter.appendAssistantDelta(turn.modelOutputState.segmentText);
              }
            } else if (deltaRaw) {
              streamedTranscriptWriter.appendAssistantDelta(deltaRaw);
            }
            if (deltaRaw || change.kind === 'replace') turn.replyStreamingSinceUsageReport = true;
            break;
          }

          case 'user-message': {
            // A user prompt observed on the provider side (extension-injected). Commit it as
            // a user transcript row so Happier clients show why the provider kept working.
            // The localId is occurrence-unique: pi message events carry no provider id, and a
            // text-derived id would collapse legitimate repeats of identical prompt text
            // (e.g. two "continue" injections) into one transcript row. Commit retries reuse
            // the localId captured by this single enqueue, so delivery stays idempotent.
            // When the provider reports which host input this prompt belongs to, the row records
            // it; the row's own localId stays occurrence-unique.
            return params.session.sendUserTextMessageCommitted(msg.text, {
              localId: `provider-user-prompt:${randomUUID()}`,
              meta: {
                [PROVIDER_OBSERVED_USER_PROMPT_META_KEY]: true,
                provider: params.provider,
                ...(msg.handoffLocalId !== undefined ? buildProviderObservedUserPromptHandoffMeta(msg.handoffLocalId) : {}),
              },
              provenance: observedTranscriptProvenance,
            }).catch((error) => {
              if (!turn.turnAborted) {
                turn.pendingTurnOutcome = {
                  kind: 'failed',
                  error: error instanceof Error ? error : new Error('ACP observed input publication failed', { cause: error }),
                };
              }
              throw error;
            });
          }

          case 'tool-call': {
            if (isThinkingToolName(msg.toolName)) {
              forwarder.forward(msg);
              break;
            }

            params.messageBuffer.addMessage(`Executing: ${msg.toolName}`, 'tool');
            recordToolCall(msg.callId, msg.toolName);
            threadForwarder.forward(msg);
            break;
          }

          case 'tool-result': {
            const callId = msg.callId;
            const originToolName = toolNameByCallId.get(callId)?.toolName ?? msg.toolName;
            if (typeof originToolName === 'string' && isThinkingToolName(originToolName)) {
              forwarder.forward(msg);
              break;
            }
            const resultRecord =
              msg.result && typeof msg.result === 'object' && !Array.isArray(msg.result)
                ? (msg.result as Record<string, unknown>)
                : null;
            const maybeStream =
              !!resultRecord && (typeof resultRecord.stdoutChunk === 'string' || resultRecord._stream === true);
            if (!maybeStream) {
              const outputText = typeof msg.result === 'string'
                ? msg.result
                : JSON.stringify(msg.result ?? '').slice(0, 200);
              params.messageBuffer.addMessage(`Result: ${outputText}`, 'result');
            }
            forwardToolResultWithMedia(msg, (next) => threadForwarder.forward(next), turn);

            if (typeof originToolName === 'string' && originToolName.length > 0) {
              try {
                params.hooks?.onToolResult?.({ toolName: originToolName, callId, result: msg.result });
              } catch (e) {
                logger.debug(`[${params.provider}] onToolResult hook failed (non-fatal)`, e);
              }
            }

            // Provider-agnostic sidechain import: if a subagent result includes a vendor session id,
            // capture its replay in a separate backend and import it as a sidechain thread.
            if (typeof originToolName === 'string' && isGenericSubAgentToolName(canonicalizeToolNameV2({ protocol: 'acp', toolName: originToolName }))) {
              const record = asRecord(msg.result);
              const metadata = record ? asRecord(record.metadata) : null;
              const metadataSessionIdRaw = metadata?.sessionId;
              const metadataSessionId = typeof metadataSessionIdRaw === 'string' ? metadataSessionIdRaw : null;
              const outputValue = record?.output;
              const outputText = typeof outputValue === 'string' ? outputValue : null;
              const contentText = typeof record?.content === 'string' ? record.content : null;
              const fallbackSidechainText = (() => {
                const raw = (contentText ?? outputText ?? '').trim();
                if (!raw) return '';
                // Strip embedded task metadata blocks so the sidechain preview is mostly the assistant output.
                return raw.replace(/<task_metadata>[\s\S]*?<\/task_metadata>/gi, '').trim();
              })();
              const embeddedSessionId = outputText
                ? (() => {
                    const match = outputText.match(/<task_metadata>[\s\S]*?session_id:\s*([^\s<]+)[\s\S]*?<\/task_metadata>/i);
                    return match?.[1] ? String(match[1]) : null;
                  })()
                : null;
              const remoteSessionId = readNonBlankOpaqueIdentifier(metadataSessionId ?? embeddedSessionId) ?? '';

              if (remoteSessionId) {
                const createReplayBackend = params.createReplayBackend ?? (async () => {
                  const created = await createCatalogAcpBackend(params.provider as CatalogAgentId, {
                    cwd: params.directory,
                    env: params.processEnv,
                    happierSessionId: params.happierSessionId,
                    mcpServers: params.mcpServers,
                    permissionHandler: undefined,
                  });
                  return created.backend as AcpRuntimeBackend;
                });

                void (async () => {
                  let replayBackend: AcpRuntimeBackend | null = null;
                  let replayImported = false;
                  try {
                    replayBackend = await createReplayBackend();
                    const canReplay = Boolean(replayBackend.loadSessionWithReplayCapture);
                    if (canReplay) {
                      const loaded = await replayBackend.loadSessionWithReplayCapture!(remoteSessionId);
                      const replay = loaded.replay;
                      if (Array.isArray(replay) && replay.length > 0) {
                        await importAcpReplaySidechainV1({
                          session: params.session,
                          provider: params.provider,
                          remoteSessionId,
                          sidechainId: callId,
                          replay: replay as unknown[],
                        });
                        replayImported = true;
                        return;
                      }
                    }
                  } catch (e) {
                    logger.warn(`[${params.provider}] Child replay unavailable; using launch output fallback`, sidechainFailureDetails('replay', e));
                  } finally {
                    // Fallback: if we can't replay-import, at least persist the Task output as a sidechain message.
                    if (!replayImported && fallbackSidechainText) {
                      try {
                        await params.session.sendAgentMessageCommitted(
                          params.provider,
                          { type: 'message', message: fallbackSidechainText, sidechainId: callId },
                          { localId: randomUUID(), meta: { importedFrom: 'acp-sidechain', remoteSessionId, sidechainId: callId } },
                        );
                      } catch (e) {
                        logger.warn(`[${params.provider}] Child replay fallback could not be persisted`, sidechainFailureDetails('fallback', e));
                      }
                    }
                    toolNameByCallId.delete(callId);
                    if (replayBackend) {
                      try {
                        await replayBackend.dispose({ preserveProviderSession: true });
                      } catch (e) {
                        logger.warn(`[${params.provider}] Child replay attachment could not be disposed`, sidechainFailureDetails('dispose', e));
                      }
                    }
                  }
                })();
              } else {
                toolNameByCallId.delete(callId);
              }
            } else {
              toolNameByCallId.delete(callId);
            }
            break;
          }

          case 'session-media': {
            persistSessionMediaMessage(msg, turn);
            break;
          }

          case 'fs-edit': {
            params.messageBuffer.addMessage(`File edit: ${msg.description}`, 'tool');
            forwarder.forward(msg);
            break;
          }

          case 'terminal-output': {
            const data = typeof (msg as any).data === 'string' ? String((msg as any).data) : '';
            if (data) {
              params.messageBuffer.addMessage(data, 'result');
            }
            forwarder.forward(msg);
            break;
          }

          case 'token-count': {
            forwarder.forward(msg);
            if (!steerReplyStartsAfterUsageReport || sidechainId || msg.source !== 'acp-usage-update') break;
            // The usage report ends the reply that was streaming when a steer arrived; the steer's
            // own answer follows in a new assistant row.
            const reportEndsReply = turn.replyStreamingSinceUsageReport;
            turn.replyStreamingSinceUsageReport = false;
            // A report with no reply text since the last one (turn start, between tool rounds)
            // ends no reply, so a pending steer cut waits for the report that does.
            if (!turn.steerRowCutPending || !reportEndsReply) break;
            turn.steerRowCutPending = false;
            return closeModelOutputSegment(turn);
          }

          case 'permission-request': {
            const payloadRecord = asRecord((msg as any).payload);
            const toolNameRaw = typeof payloadRecord?.toolName === 'string' ? payloadRecord.toolName : typeof (msg as any).reason === 'string' ? (msg as any).reason : '';
            const toolName = typeof toolNameRaw === 'string' && toolNameRaw.trim() ? toolNameRaw.trim() : 'unknown_tool';
            const permissionId = readNonBlankOpaqueIdentifier((msg as any).id) ?? randomUUID();
            const reason = typeof (msg as any).reason === 'string' ? String((msg as any).reason) : toolName;
            try {
              params.hooks?.onPermissionRequest?.({ permissionId, toolName, payload: (msg as any).payload, reason });
            } catch (e) {
              logger.debug(`[${params.provider}] Failed to run permission-request hook (non-fatal)`, e);
            }
            if (sidechainId) {
              threadForwarder.forward(msg);
              break;
            }
            return Promise.resolve(closeModelOutputSegment(turn)).finally(() => {
              forwarder.forward(msg);
            });
          }

          case 'event': {
            const name = msg.name;
            if (name === 'message') {
              const message = asRecord(msg.payload)?.message;
              if (typeof message === 'string' && message.trim()) {
                publishStatusMessage(message);
              }
            }
            if (name === 'connected-service-runtime-auth-recovery') {
              const recoveryEvent = parseConnectedServiceRuntimeAuthRecoveryEvent(msg.payload);
              if (recoveryEvent) {
                params.session.sendSessionEvent?.(recoveryEvent);
              }
            }
            if (name === 'context_compaction') {
              const payloadRecord = asRecord(msg.payload);
              const normalizedPayload = payloadRecord ? normalizeContextCompactionPayload(payloadRecord) : null;
              if (normalizedPayload) {
                params.session.sendAgentMessage(params.provider, normalizedPayload);
              }
            }
            if (name === 'available_commands_update') {
              const payload = msg.payload;
              const payloadRecord = asRecord(payload);
              const details = normalizeAvailableCommands(payloadRecord?.availableCommands ?? payload);
              publishSlashCommandsToMetadata({
                session: {
                  updateMetadata: (updater) => publishRuntimeMetadataBestEffort(
                    updater,
                    'available_commands_update',
                  ),
                },
                details,
              });
            }
            if (name === 'session_modes_state') {
              const payloadRecord = asRecord(msg.payload);
              const currentModeIdRaw = payloadRecord?.currentModeId;
              const currentModeId = typeof currentModeIdRaw === 'string' ? currentModeIdRaw : '';
              const availableModesRaw = payloadRecord?.availableModes;
              const availableModes = Array.isArray(availableModesRaw)
                ? availableModesRaw
                    .filter((m: any) => m && typeof m.id === 'string' && typeof m.name === 'string')
                    .map((m: any) => ({
                      id: String(m.id),
                      name: String(m.name),
                      ...(typeof m.description === 'string' ? { description: String(m.description) } : {}),
                    }))
                : [];
              if (currentModeId && availableModes.length > 0) {
                publishRuntimeMetadataBestEffort(
                  (metadata) => {
                    const sessionModes = {
                      v: 1 as const,
                      provider: params.provider,
                      updatedAt: Date.now(),
                      currentModeId,
                      availableModes,
                    };
                    return {
                      ...metadata,
                      sessionModesV1: sessionModes,
                      acpSessionModesV1: sessionModes,
                    };
                  },
                  'session_modes_state',
                );
              }
            }
            if (name === 'session_models_state' || name === 'current_model_update') {
              const observation = readAcpSessionModelObservation(msg.payload, name === 'session_models_state');
              if (observation) {
                observeSessionModels(observation);
                publishRuntimeMetadataBestEffort(
                  (metadata) => applyAcpSessionModelObservationToMetadata(metadata, params.provider, observation),
                  name,
                );
              }
            }
            if ((name === 'config_options_state' || name === 'config_options_update')
              && Array.isArray(asRecord(msg.payload)?.configOptions)) {
              const payloadRecord = asRecord(msg.payload);
              const configOptions = normalizeConfigOptionsArray(payloadRecord?.configOptions);
              const modelOpt = resolveAcpModelConfigOption(configOptions, resolveAcpModelConfigOptionId());
              const derivedModels = (() => {
                if (params.deriveSessionModelsFromConfigOptions) {
                  return params.deriveSessionModelsFromConfigOptions(configOptions);
                }

                if (!modelOpt || !Array.isArray(modelOpt.options)) return null;

                const currentModelId = stringifySessionConfigOptionValue(modelOpt.currentValue);
                if (!currentModelId) return null;

                const availableModels = modelOpt.options
                  .filter((opt) => opt.value !== undefined && typeof opt.name === 'string')
                  .map((opt) => ({
                    id: String(opt.value),
                    name: String(opt.name),
                    ...(typeof opt.description === 'string' ? { description: String(opt.description) } : {}),
                  }))
                  .filter((m) => m.id && m.name);
                if (modelOpt.options.length > 0 && availableModels.length === 0) return null;

                return { currentModelId, availableModels };
              })();
              const derivedModes = (() => {
                const modeOpt = configOptions.find(isAcpModeConfigOptionLike);
                if (!modeOpt || !Array.isArray(modeOpt.options) || modeOpt.options.length === 0) return null;

                const currentModeId = stringifySessionConfigOptionValue(modeOpt.currentValue);
                if (!currentModeId) return null;

                const availableModes = modeOpt.options
                  .map((opt) => ({
                    id: stringifySessionConfigOptionValue(opt.value),
                    name: opt.name,
                    ...(typeof opt.description === 'string' ? { description: opt.description } : {}),
                  }))
                  .filter((mode) => mode.id && mode.name);
                if (availableModes.length === 0) return null;

                return { currentModeId, availableModes };
              })();

              const modelObservation = derivedModels && readAcpSessionModelObservation({
                ...derivedModels,
                modelEvidence: readAcpConfigModelEvidence(payloadRecord, modelOpt?.id),
              }, true);
              const modelOptions = !params.deriveSessionModelsFromConfigOptions
                ? collectAcpModelScopedConfigOptions(configOptions.filter((option) => option !== modelOpt))
                : undefined;
              const observation = modelObservation
                ? { ...modelObservation, modelOptions }
                : !modelOpt && modelOptions
                  ? { modelOptions, observedAt: Date.now() }
                  : null;
              observeSessionModels(observation);

              publishRuntimeMetadataBestEffort(
                (metadata) => {
                  const now = Date.now();
                  let next = metadata;
                  const previousConfig = metadata.sessionConfigOptionsV1 ?? metadata.acpConfigOptionsV1;
                  if (previousConfig?.provider !== params.provider
                    || !isDeepStrictEqual(previousConfig.configOptions, configOptions)) {
                    const sessionConfigOptions = {
                      v: 1 as const,
                      provider: params.provider,
                      updatedAt: now,
                      configOptions: reconcileAcpCatalogRows(previousConfig?.configOptions, configOptions),
                    };
                    next = { ...next, sessionConfigOptionsV1: sessionConfigOptions, acpConfigOptionsV1: sessionConfigOptions };
                  }

                  if (observation) {
                    next = applyAcpSessionModelObservationToMetadata(next, params.provider, observation);
                  }
                  const previousModes = metadata.sessionModesV1 ?? metadata.acpSessionModesV1;
                  if (derivedModes && (previousModes?.provider !== params.provider
                    || previousModes.currentModeId !== derivedModes.currentModeId
                    || !isDeepStrictEqual(previousModes.availableModes, derivedModes.availableModes))) {
                    const sessionModes = {
                      v: 1 as const,
                      provider: params.provider,
                      updatedAt: now,
                      currentModeId: derivedModes.currentModeId,
                      availableModes: reconcileAcpCatalogRows(previousModes?.availableModes, derivedModes.availableModes),
                    };
                    next = { ...next, sessionModesV1: sessionModes, acpSessionModesV1: sessionModes };
                  }

                  return next;
                },
                'config_options_state',
              );
            }
            if (name === 'current_mode_update') {
              const payloadRecord = asRecord(msg.payload);
              const currentModeIdRaw = payloadRecord?.currentModeId;
              const currentModeId = typeof currentModeIdRaw === 'string' ? currentModeIdRaw : '';
              if (currentModeId) {
                publishRuntimeMetadataBestEffort(
                  (metadata) => {
                    const prev = metadata.sessionModesV1 ?? metadata.acpSessionModesV1;
                    const availableModes = Array.isArray(prev?.availableModes) ? prev.availableModes : [];
                    const completedModeId = payloadRecord?.completedModeId;
                    const override = typeof completedModeId === 'string'
                      ? resolveSessionModeOverrideFromMetadataSnapshot({ metadata })
                      : null;
                    // A provider can finish a workflow independently of the picker. Clear only the
                    // already-applied request, leaving a newer selection queued by another client.
                    const completedOverride = typeof completedModeId === 'string'
                      && prev?.provider === params.provider && prev.currentModeId === completedModeId
                      && override?.modeId === completedModeId && override.updatedAt <= prev.updatedAt;
                    const updatedAt = Date.now();
                    const sessionModes = {
                      v: 1 as const,
                      provider: params.provider,
                      updatedAt,
                      currentModeId,
                      availableModes,
                    };
                    const next = {
                      ...metadata,
                      sessionModesV1: sessionModes,
                      acpSessionModesV1: sessionModes,
                    };
                    return completedOverride ? computeNextMetadataStringOverrideV1({
                      metadata: next, overrideKey: SESSION_MODE_OVERRIDE_KEY, valueKey: 'modeId', value: '', updatedAt,
                    }) as Metadata : next;
                  },
                  'current_mode_update',
                );
              }
            }
            if (name === 'thinking') {
              const payloadRecord = asRecord(msg.payload);
              const fullTextRaw = payloadRecord?.fullText;
              if (typeof fullTextRaw === 'string' && fullTextRaw.length > 0) {
                // Authoritative snapshot (e.g. pi message_end): append only what streamed deltas
                // have not already delivered, mirroring the model-output fullText reconciliation.
                if (turn.accumulatedThinkingText && fullTextRaw.startsWith(turn.accumulatedThinkingText)) {
                  const suffix = fullTextRaw.slice(turn.accumulatedThinkingText.length);
                  if (suffix) {
                    streamedTranscriptWriter.appendThinkingDelta(suffix);
                  }
                } else if (!turn.accumulatedThinkingText) {
                  streamedTranscriptWriter.appendThinkingDelta(fullTextRaw);
                } else {
                  // Defensive: divergent authoritative text — surface it rather than lose reasoning.
                  streamedTranscriptWriter.appendThinkingDelta('\n\n');
                  streamedTranscriptWriter.appendThinkingDelta(fullTextRaw);
                }
                turn.accumulatedThinkingText = '';
              } else {
                const textRaw = payloadRecord?.text;
                const text = typeof textRaw === 'string' ? textRaw : '';
                if (text) {
                  streamedTranscriptWriter.appendThinkingDelta(text);
                  turn.accumulatedThinkingText += text;
                }
              }
            }
            break;
          }
        }
      };
      const processMessage = (): void | Promise<void> => {
        if (msg.type === 'tool-result') evictToolCallCache(Date.now());
        const thinkingToolBoundary = (msg.type === 'tool-call' || msg.type === 'tool-result')
          && isThinkingToolName(msg.type === 'tool-result'
            ? toolNameByCallId.get(msg.callId)?.toolName ?? msg.toolName
            : msg.toolName);
        if (isModelOutputSegmentBoundary(msg, turn.modelOutputState) && !thinkingToolBoundary && !sidechainId) {
          const segmentFlush = closeModelOutputSegment(turn);
          if (segmentFlush) return segmentFlush.then(applyMessage);
        }
        return applyMessage();

      };
      const isMetadataEvent = msg.type === 'event' && msg.name !== 'thinking' && msg.name !== 'context_compaction';
      if (!isMetadataEvent) {
        void enqueueTurnSettlement(processMessage).catch((error) => {
          logger.infoFile(`[${params.provider}] Failed to process ACP turn output`, error);
        });
      } else {
        processMessage();
      }
    });
  };

  const ensureBackend = async (): Promise<AcpRuntimeBackend> => {
    if (backend) return backend;
    if (backendPromise) return await backendPromise;
    backendPromise = (async () => {
      const created = await params.ensureBackend();
      if (params.hooks?.classifyAssistantTurnFailure) created.setFailedTurnContinuation?.(decideFailedTurnContinuation);
      // Until the agent starts on a begun turn, work it resumes by itself must not retire that turn.
      created.setHostTurnStartPending?.(() => hostCallerTurn !== null && hostCallerTurn === turnState
        && turnState.turnInFlight && !turnState.taskStartedSent);
      created.setPlanStatePublisher?.(async (snapshot) => {
        await Promise.resolve(params.session.updateMetadata((metadata) => (
          applyAcpPlanSnapshotToMetadata({
            metadata,
            snapshot,
            updatedAt: Date.now(),
          }) as typeof metadata
        )));
      });
      backend = created;
      attachMessageHandler(created);
      logger.debug(`[${params.provider}] ACP backend created`);
      return created;
    })();
    try {
      return await backendPromise;
    } finally {
      backendPromise = null;
    }
  };

  const resolveAcpModeConfigOptionId = (): string => {
    try {
      return getAgentSessionModeDescriptor(params.provider as AgentId).acpModeConfigOptionId ?? 'mode';
    } catch (error) {
      logger.debug(
        `[${params.provider}] Failed to resolve provider mode config option id; falling back to "mode"`,
        error
      );
      return 'mode';
    }
  };

  const resolveAcpModeSetMethod = (): 'set_mode' | 'config_option' | 'set_mode_then_config' => {
    try {
      const descriptor = getAgentSessionModeDescriptor(params.provider as AgentId);
      return descriptor.acpModeSetMethod
        ?? (descriptor.runtimeSwitch === 'acp-config-option' ? 'config_option' : 'set_mode_then_config');
    } catch (error) {
      logger.debug(
        `[${params.provider}] Failed to resolve provider mode set method; falling back to session/set_mode`,
        error
      );
      return 'set_mode_then_config';
    }
  };

  const applySessionModeControl = async (modeId: string): Promise<void> => {
    const normalizedModeId = readNonBlankSessionControlIdentifier(modeId) ?? '';
    if (!normalizedModeId) return;
    if (!sessionId) {
      throw new Error(`${params.provider} ACP session was not started`);
    }

    const activeSessionId = sessionId;
    const b = await ensureBackend();
    const modeConfigOptionId = resolveAcpModeConfigOptionId();
    const modeSetMethod = resolveAcpModeSetMethod();

    if (modeSetMethod === 'set_mode') {
      if (!b.setSessionMode) throw new Error('The active ACP backend cannot set session modes');
      await b.setSessionMode(activeSessionId, normalizedModeId);
      return;
    }

    if (modeSetMethod === 'config_option') {
      if (b.setSessionConfigOption) {
        await b.setSessionConfigOption(activeSessionId, modeConfigOptionId, normalizedModeId);
        return;
      }
      if (!b.setSessionMode) return;
    }

    if (b.setSessionMode) {
      try {
        await b.setSessionMode(activeSessionId, normalizedModeId);
        return;
      } catch (error) {
        if (!b.setSessionConfigOption) throw error;
        try {
          await b.setSessionConfigOption(activeSessionId, modeConfigOptionId, normalizedModeId);
          return;
        } catch {
          throw error;
        }
      }
    }

    if (b.setSessionConfigOption) {
      await b.setSessionConfigOption(activeSessionId, modeConfigOptionId, normalizedModeId);
    }
  };

  function resolveAcpModelConfigOptionId(): string | null {
    try {
      return getAgentModelConfig(params.provider as AgentId)?.acpModelConfigOptionId ?? null;
    } catch (error) {
      logger.debug(
        `[${params.provider}] Failed to resolve provider model config option id; config-option fallback is unavailable`,
        error
      );
      return null;
    }
  }

  const applySessionModelControl = async (modelId: string): Promise<void> => {
    const normalizedModelId = readNonBlankSessionControlIdentifier(modelId) ?? '';
    if (!normalizedModelId) return;
    if (!sessionId) {
      throw new Error(`${params.provider} ACP session was not started`);
    }
    const activeSessionId = sessionId;
    const modelConfigOptionId = resolveAcpModelConfigOptionId();
    const modelSetMethod = (() => {
      try {
        return getAgentModelConfig(params.provider as AgentId)?.acpModelSetMethod ?? 'set_model';
      } catch (error) {
        logger.debug(
          `[${params.provider}] Failed to resolve provider model set method; falling back to session/set_model`,
          error
        );
        return 'set_model';
      }
    })();

    const b = await ensureBackend();
    const providerResolvedModelUpdate = params.resolveSessionModelConfigUpdate?.({
      modelId: normalizedModelId,
      configOptions: b.getSessionConfigOptionsState?.() ?? null,
    });
    if (providerResolvedModelUpdate === null) return;
    const resolvedModelUpdate = providerResolvedModelUpdate ?? { modelId: normalizedModelId };
    const resolvedModelId = readNonBlankSessionControlIdentifier(resolvedModelUpdate.modelId) ?? normalizedModelId;
    if (!resolvedModelId) return;
    const applyCompanionConfigUpdates = async (): Promise<void> => {
      if (!b.setSessionConfigOption) return;
      const updates = resolvedModelUpdate.configUpdates ?? [];
      for (const update of updates) {
        const configId = readNonBlankSessionControlIdentifier(update.configId) ?? '';
        if (!configId || configId === modelConfigOptionId) continue;
        const value = normalizeSessionConfigOptionValue(update.value);
        if (value === null) continue;
        await b.setSessionConfigOption(activeSessionId, configId, value);
      }
    };
    if (!await applyAcpModelSelection(b, activeSessionId, resolvedModelId, {
      method: modelSetMethod,
      ...(modelConfigOptionId ? { configOptionId: modelConfigOptionId } : {}),
    })) {
      throw new Error('The active ACP backend cannot set session models');
    }
    await applyCompanionConfigUpdates();
  };

  /**
   * A model the provider has stopped offering must not make the session impossible to open. The host's
   * override synchronizer already owns a rejected model command (tombstone, dependent options, the one
   * notice), so startup may leave the command to it, but only when it is certain to run before any input.
   */
  const canLeaveRetiredModelToHost = (requestedModelId: string, error: unknown): boolean => {
    if (!isDefinitiveSessionControlApplyError(error) || !hasLiveModelCatalog || !liveSessionModels) return false;
    const { availableModels, currentModelId } = liveSessionModels;
    const isOffered = (modelId: string) => availableModels.some(({ id }) => id === modelId);
    if (isOffered(requestedModelId) || !isOffered(currentModelId)) return false;
    const hostCommand = resolveModelOverrideFromMetadataSnapshot({ metadata: params.session.getMetadataSnapshot?.() ?? null });
    return hostCommand?.modelId === requestedModelId;
  };

  const applyStartupModelOverride = async (options: Readonly<{ hostAppliesOverridesBeforeInput: boolean }>): Promise<void> => {
    const explicitModelId = readNonBlankSessionControlIdentifier(params.startupOverrides?.model?.modelId) ?? '';
    const pendingModel = explicitModelId && explicitModelId !== 'default'
      ? { modelId: explicitModelId, updatedAt: params.startupOverrides?.model?.updatedAt ?? 0 }
      : computePendingModelOverrideApplication({
          metadata: params.session.getMetadataSnapshot?.() ?? null,
          lastAppliedUpdatedAt: 0,
        });
    if (!pendingModel) return;
    try {
      await applySessionModelControl(pendingModel.modelId);
    } catch (error) {
      if (!options.hostAppliesOverridesBeforeInput || !canLeaveRetiredModelToHost(pendingModel.modelId, error)) throw error;
      logger.warnFile(`[${params.provider}] The requested startup model is no longer offered; continuing with the provider's current model`);
    }
  };

  const applyStartupModeOverride = async (): Promise<void> => {
    const explicitModeId = readNonBlankSessionControlIdentifier(params.startupOverrides?.mode?.modeId) ?? '';
    const pendingMode = explicitModeId && explicitModeId !== 'default'
      ? { modeId: explicitModeId, updatedAt: params.startupOverrides?.mode?.updatedAt ?? 0 }
      : computePendingSessionModeOverrideApplication({
          metadata: params.session.getMetadataSnapshot?.() ?? null,
          lastAppliedUpdatedAt: 0,
        });
    if (!pendingMode) return;
    try {
      await applySessionModeControl(pendingMode.modeId);
    } catch (error) {
      logger.debug(`[${params.provider}] Failed to apply startup mode override before pending drain (non-fatal)`, error);
    }
  };

  const scheduleSteerRowCut = (steeredTurn: RuntimeTurnState): void => {
    void enqueueTurnSettlement(() => {
      if (
        steerReplyStartsAfterUsageReport
        && (steeredTurn.replyStreamingSinceUsageReport || !steeredTurn.modelOutputState.segmentText)
      ) {
        steeredTurn.steerRowCutPending = true;
        return;
      }
      return closeModelOutputSegment(steeredTurn);
    }).catch((error) => {
      logger.infoFile(`[${params.provider}] Failed to close the assistant row before a steer`, error);
    });
  };

  const assertPromptRuntimeGeneration = (generation: number): void => {
    assertRuntimeGeneration(generation, () =>
      createRejectedBeforeProviderEffectError(new Error('ACP runtime reset before prompt delivery')));
  };

  const capturePromptDeliveryScope = () => ({ generation: runtimeGeneration, stopSequence: promptStopSequence });
  type PromptDeliveryScope = ReturnType<typeof capturePromptDeliveryScope>;

  const assertPromptCanReachProvider = (scope: PromptDeliveryScope, turn: RuntimeTurnState): void => {
    assertPromptRuntimeGeneration(scope.generation);
    if (scope.stopSequence !== promptStopSequence || turn.pendingTurnOutcome?.kind === 'aborted') {
      throw createRejectedBeforeProviderEffectError(
        new DOMException('ACP turn was cancelled before prompt delivery', 'AbortError'),
      );
    }
  };

  const submitSteerPrompt = async (
    b: AcpRuntimeBackend,
    providerSessionId: string,
    scope: PromptDeliveryScope,
    turn: RuntimeTurnState,
    prompt: string,
    options?: InFlightSteerPromptOptions,
  ): Promise<AcpPromptSubmissionEvidence | null> => {
    assertPromptCanReachProvider(scope, turn);
    if (turn !== turnState) {
      throw createRejectedBeforeProviderEffectError(
        new Error('ACP steer target ended before prompt delivery'),
        'provider_rejected_before_acceptance',
      );
    }
    if (!b.sendSteerPrompt && !b.sendSteerPromptWithEvidence) {
      throw new Error(`${params.provider} ACP backend does not support in-flight steer`);
    }
    if (acpTraceMarkersEnabled) {
      recordToolTraceEvent({
        direction: 'outbound',
        sessionId: providerSessionId,
        protocol: 'acp',
        provider: params.provider,
        kind: 'trace-marker',
        payload: { event: 'acp_in_flight_steer' },
      });
    }
    // Queue the row cut in provider-event order without holding delivery behind transcript writes.
    scheduleSteerRowCut(turn);
    if (b.sendSteerPromptWithEvidence) return await b.sendSteerPromptWithEvidence(providerSessionId, prompt, options);
    if (options === undefined) await b.sendSteerPrompt!(providerSessionId, prompt);
    else await b.sendSteerPrompt!(providerSessionId, prompt, options);
    return null;
  };

  const rebindHostTurn = (): RuntimeTurnState => {
    const adoptingTurn = !turnState.turnInFlight && turnState.currentTurnId !== null && !turnState.turnAborted;
    if (adoptingTurn) {
      turnState.adoptedProviderTurn = true;
    }
    turnState.notifyOnProviderTurnCompletion = false;
    turnState.turnInFlight = true;
    hostCallerTurn = turnState;
    publishInFlightSteerCapabilities(true);
    ensureCurrentTurnId();
    startPendingPumpIfNeeded();
    setThinking(true);
    return turnState;
  };

  const sendPromptToProvider = async (
    prompt: string,
    callbacks: ProviderPromptSubmissionCallbacks = {},
    metadata?: Record<string, unknown>,
    hostInputLocalId?: string | null,
  ): Promise<void> => {
    let turn = turnState;
    const scope = capturePromptDeliveryScope();
    const providerSessionId = sessionId;
    if (!providerSessionId) {
      throw createRejectedBeforeProviderEffectError(
        new Error(`${params.provider} ACP session was not started`),
      );
    }

    const settlePriorProviderTurnAndRebind = async (
      priorTurn: RuntimeTurnState,
      priorCompletion?: Promise<AcpTurnOutcome | void>,
    ): Promise<RuntimeTurnState> => {
      if (pendingTurnSettlement) {
        await pendingTurnSettlement.catch((error) => {
          logger.debug(`[${params.provider}] Prior turn settlement failed before host prompt submission`, error);
        });
      }
      if (priorTurn.settlement) {
        await priorTurn.settlement.catch((error) => {
          logger.debug(`[${params.provider}] Prior turn settlement failed before host prompt submission`, error);
        });
      }
      assertPromptCanReachProvider(scope, priorTurn);
      if (priorTurn === turnState) {
        // The prior provider turn ended without rotating turnState (for example, status:error while
        // adopted by the host already queued transcript flush and error surfacing onto
        // pendingTurnSettlement, or a plain status:idle arrived without turnFinished:true).
        if (priorTurn.turnAborted && priorTurn.pendingTurnOutcome?.kind !== 'aborted') {
          retireCurrentTurn();
        } else {
          await flushCapturedTurn(priorTurn, priorCompletion ?? priorTurn.responseCompletion ?? undefined).catch((error) => {
            logger.debug(`[${params.provider}] Failed to flush prior provider turn before host prompt submission`, error);
          });
        }
      }
      assertPromptCanReachProvider(scope, priorTurn);
      return rebindHostTurn();
    };

    let b: AcpRuntimeBackend;
    try {
      b = await ensureBackend();
    } catch (error) {
      throw createRejectedBeforeProviderEffectError(error);
    }
    assertPromptCanReachProvider(scope, turn);
    if (hostCallerTurn !== null && hostCallerTurn !== turnState) {
      turn = rebindHostTurn();
    }
    const canSteerProviderTurn = inFlightSteerEnabled && Boolean(b.sendSteerPromptWithEvidence || b.sendSteerPrompt);
    let submittedCallbackCalled = false;

    for (;;) {
      if (turn.adoptedProviderTurn && b.hasActiveProviderTurn?.() === false) {
        turn = await settlePriorProviderTurnAndRebind(turn);
      }

      let submissionEvidence: AcpPromptSubmissionEvidence | null = null;
      let handledAsSteer = false;

      while (b.hasActiveProviderTurn?.() === true && !handledAsSteer) {
        assertPromptCanReachProvider(scope, turn);
        if (!canSteerProviderTurn) {
          if (!b.waitForResponseComplete) {
            throw createRejectedBeforeProviderEffectError(
              new Error(`${params.provider} ACP backend cannot await the active provider turn`),
              'provider_rejected_before_acceptance',
            );
          }
          const priorCompletion = waitForTurnResponse(b, turn);
          try {
            await priorCompletion;
          } catch (priorError) {
            logger.debug(`[${params.provider}] Prior provider turn ended with an error before host prompt submission`, priorError);
          }
          turn = await settlePriorProviderTurnAndRebind(turn, priorCompletion);
          continue;
        }

        const steerOptions: InFlightSteerPromptOptions | undefined = (metadata || hostInputLocalId)
          ? {
              ...(metadata ? { metadata } : {}),
              ...(hostInputLocalId ? { localId: hostInputLocalId } : {}),
            }
          : undefined;
        try {
          submissionEvidence = await submitSteerPrompt(b, providerSessionId, scope, turn, prompt, steerOptions);
          handledAsSteer = true;
        } catch (steerError) {
          if (
            steerError instanceof AcpPromptSubmissionPhaseError
            && steerError.phase === 'rejected_before_effect'
            && b.hasActiveProviderTurn?.() === false
          ) {
            turn = await settlePriorProviderTurnAndRebind(turn);
            continue;
          }
          rethrowAcpPromptSubmissionError(steerError, turn);
        }
      }

      if (!handledAsSteer) {
        assertPromptCanReachProvider(scope, turn);
        try {
          if (metadata && b.sendPromptPayloadWithEvidence) {
            submissionEvidence = await b.sendPromptPayloadWithEvidence(providerSessionId, { text: prompt, meta: metadata });
          } else if (metadata && b.sendPromptPayload) {
            await b.sendPromptPayload(providerSessionId, { text: prompt, meta: metadata });
          } else if (b.sendPromptWithEvidence) {
            submissionEvidence = hostInputLocalId
              ? await b.sendPromptWithEvidence(providerSessionId, prompt, { hostInputLocalId })
              : await b.sendPromptWithEvidence(providerSessionId, prompt);
          } else {
            await b.sendPrompt(providerSessionId, prompt);
          }
        } catch (error) {
          rethrowAcpPromptSubmissionError(error, turn);
        }
      }

      if (!submittedCallbackCalled) {
        submittedCallbackCalled = true;
        await callbacks.onProviderPromptSubmitted?.();
      }
      if (submissionEvidence?.kind === 'terminal_handoff') {
        callbacks.onProviderPromptHandedOff?.();
        return;
      }

      let responseCompletion: Promise<AcpTurnOutcome | void> | null = null;
      let acceptedPublished = false;
      try {
        if (b.waitForResponseComplete) {
          responseCompletion = waitForTurnResponse(b, turn);
        }

        if (submissionEvidence?.kind === 'effect_may_have_occurred') {
          const responseCompletionFailure = responseCompletion
            ? responseCompletion.then(
                () => new Promise<never>(() => {}),
                (error: unknown) => Promise.reject(error),
              )
            : new Promise<never>(() => {});
          await Promise.race([
            submissionEvidence.finalResponseEvidence,
            responseCompletionFailure,
          ]);
        }

        // Only the ACP evidence seam may publish acceptance here. Legacy backends
        // complete normally and let the outer prompt loop confirm after return.
        if (submissionEvidence) {
          acceptedPublished = true;
          callbacks.onProviderPromptAccepted?.();
        }
        if (responseCompletion) {
          const outcome = await responseCompletion;
          if (turn.settlement) {
            await turn.settlement;
            if (turn.pendingTurnOutcome?.kind === 'failed') throw turn.pendingTurnOutcome.error;
          } else {
            await pendingTurnSettlement;
            rememberTurnOutcome(outcome, turn);
          }
        }
        return;
      } catch (error) {
        if (
          handledAsSteer
          && !acceptedPublished
          && error instanceof AcpPromptSubmissionPhaseError
          && error.phase === 'rejected_before_effect'
          && b.hasActiveProviderTurn?.() === false
        ) {
          turn = await settlePriorProviderTurnAndRebind(turn);
          continue;
        }
        if (!acceptedPublished && error instanceof AcpPromptSubmissionPhaseError) {
          rethrowAcpPromptSubmissionError(error, turn);
        }
        rethrowPromptError(error, turn);
      }
    }
  };

  return {
    getSessionId: () => sessionId,
    promptTurnOwner: params.promptTurnOwner ?? 'host',
    supportsInFlightSteer: () => inFlightSteerEnabled && backend?.isInFlightSteerWindowOpen?.() !== false,
    isTurnInFlight: () => hasAnyActiveTurn(),

    async isProviderNativeCommand(prompt: string): Promise<boolean> {
      const b = await ensureBackend();
      return b.isProviderNativeCommand?.(prompt) === true;
    },

    beginTurn(): void {
      // A host prompt may steer a provider-started run. Preserve its canonical turn
      // identity, transcript and media rather than opening a competing task lifecycle.
      const adoptingTurn = !turnState.turnInFlight && turnState.currentTurnId !== null && !turnState.turnAborted;
      if (!adoptingTurn) {
        closeOpenStreamedTranscriptSegmentsBeforeTurn();
        resetTurnState();
      } else {
        turnState.adoptedProviderTurn = true;
      }
      turnState.notifyOnProviderTurnCompletion = false;
      turnState.turnInFlight = true;
      hostCallerTurn = turnState;
      publishInFlightSteerCapabilities(true);
      ensureCurrentTurnId();
      startPendingPumpIfNeeded();
      setThinking(true);
      try {
        params.hooks?.onBeginTurn?.();
      } catch (e) {
        logger.debug(`[${params.provider}] onBeginTurn hook failed (non-fatal)`, e);
      }
    },

    async cancel(options?: AgentCancelOptions): Promise<void> {
      if (!sessionId) return;
      // Stop also withdraws submissions waiting on a turn whose transcript is still settling.
      promptStopSequence += 1;
      const providerSessionId = sessionId;
      const turn = turnState;
      if (params.promptTurnOwner === 'provider') {
        const requestedTurnId = turn.currentTurnId;
        // The loaded provider owns this Stop. Do not reopen the backend or wait on Session I/O
        // before dispatching, since a replacement terminal connection could own another turn.
        const cancellation = backend?.cancel(providerSessionId);
        const permissionSettlement = abortPendingAcpPermissionRequests(params.permissionHandler, 'Aborted by user');
        try {
          await cancellation;
          if (requestedTurnId && turnState === turn && turn.currentTurnId === requestedTurnId && !turn.settlement) {
            rememberTurnOutcome({ kind: 'aborted', stopReason: 'cancelled' }, turn);
          }
        } finally {
          await permissionSettlement;
        }
        return;
      }
      turn.turnAborted = true;
      turn.pendingTurnOutcome = { kind: 'aborted', stopReason: 'cancelled' };
      stopPendingPump();
      publishInFlightSteerCapabilities(false);
      setThinking(false);
      try {
        const b = await ensureBackend();
        await b.cancel(providerSessionId, options);
      } finally {
        if (turnState === turn) await flushCapturedTurn(turn);
        else await pendingTurnSettlement;
      }
    },

    async reset(): Promise<void> {
      if (resetFlight) return await resetFlight;
      const operation = (async (): Promise<void> => {
        resetInProgress = true;
        const startupFlight = startOrLoadFlight?.promise ?? null;
        const deferredDrainFlight = postStartPendingDrainFlight;
        runtimeGeneration += 1;
        hostCallerTurn = null;
        runtimeMetadataPublicationGeneration += 1;
        const identityReset = identityBinding.reset();
        startupDrainController?.abort('acp-runtime:generation-reset');
        postStartDrainController?.abort('acp-runtime:generation-reset');
        startOrLoadFlight = null;
        postStartPendingDrainFlight = null;
        completedStartOrLoadIntentKey = null;
        sessionId = null;
        pendingProviderSessionInfo = null;
        liveSessionModels = null;
        hasLiveModelCatalog = false;
        observedModelId = null;
        pendingStartupModelReadback = null;
        announceModelChanges = false;
        turnState.turnInFlight = false;
        publishInFlightSteerCapabilities(false);
        resetTurnState();
        clearToolCallCache();
        stopPendingPump();
        setThinking(false);
        messageForwarder?.dispose();
        messageForwarder = null;
        stopObservingProviderTurnEvents?.();
        stopObservingProviderTurnEvents = null;

        try {
          const backendCreation = backendPromise;
          if (backendCreation) await backendCreation.catch(() => undefined);
          if (backend) {
            try {
              await backend.dispose();
            } catch (e) {
              logger.debug(`[${params.provider}] Failed to dispose backend (non-fatal)`, e);
            }
            backend = null;
          }
          await identityReset;
          await startupFlight?.catch(() => undefined);
          await deferredDrainFlight?.catch(() => undefined);
        } finally {
          startupDrainController = null;
          postStartDrainController = null;
          resetInProgress = false;
        }
      })();
      resetFlight = operation;
      try {
        await operation;
      } finally {
        if (resetFlight === operation) resetFlight = null;
      }
    },

    async startOrLoad(opts: { resumeId?: string | null; importHistory?: boolean; deferPendingDrain?: boolean } = {}): Promise<string> {
      if (resetInProgress) {
        throw new AcpSessionIdentityBindingError(
          'ACP_SESSION_IDENTITY_RESET_REQUIRED',
          'Wait for the ACP runtime reset to complete before opening a session',
        );
      }
      const hasResumeIntent = typeof opts.resumeId === 'string';
      const resumeReference = hasResumeIntent ? opts.resumeId!.trim() : '';
      const intentKey = hasResumeIntent ? `resume:${resumeReference}` : 'create';
      if (startOrLoadFlight) {
        if (startOrLoadFlight.intentKey === intentKey) return await startOrLoadFlight.promise;
        throw new AcpSessionIdentityBindingError(
          'ACP_SESSION_IDENTITY_INTENT_CONFLICT',
          'A different ACP session open intent is already in progress',
        );
      }
      if (completedStartOrLoadIntentKey) {
        if (completedStartOrLoadIntentKey === intentKey && sessionId) return sessionId;
        throw new AcpSessionIdentityBindingError(
          'ACP_SESSION_IDENTITY_INTENT_CONFLICT',
          'The ACP runtime generation is already bound to a different session open intent',
        );
      }

      const operationPromise = (async (): Promise<string> => {
        const operationGeneration = runtimeGeneration;
        const importHistory = opts.importHistory === true;
        const intent: AcpSessionOpenIntent = hasResumeIntent
          ? {
              kind: 'resume',
              expectedVendorSessionId: params.resolveExpectedVendorSessionIdForResume
                ? (await params.resolveExpectedVendorSessionIdForResume(resumeReference)) ?? ''
                : resumeReference,
            }
          : { kind: 'create' };
        assertRuntimeGeneration(operationGeneration);
        const opened = await identityBinding.open({
          intent,
          openSession: async (identityContext) => {
            const b = await ensureBackend();
            identityContext.assertCurrent();
            const sessionOpenSignal = params.getSessionOpenAbortSignal?.();
            const sessionOpenOptions = sessionOpenSignal ? { signal: sessionOpenSignal } : undefined;
            if (!hasResumeIntent) return await b.startSession(undefined, sessionOpenOptions);
            if (!b.loadSession && !b.loadSessionWithReplayCapture) {
              throw new Error(`${params.provider} ACP backend does not support loading sessions`);
            }
            // The backend owns replay suppression. A native resume can emit fresh
            // extension input and output before opening completes, so the runtime
            // must not blanket-drop the live message stream during session load.
            if (b.loadSessionWithReplayCapture) {
              // Happier keeps its own transcript; the replayed history is only needed to import it.
              return await b.loadSessionWithReplayCapture(resumeReference, { historyRequired: importHistory });
            }
            return await b.loadSession!(resumeReference, sessionOpenOptions);
          },
        });
        assertRuntimeGeneration(operationGeneration);
        sessionId = opened.identity.vendorSessionId;
        flushPendingProviderSessionInfo();

        const replay = Array.isArray(opened.result.replay) ? opened.result.replay : null;
        if (replay && importHistory) {
          importAcpReplayHistoryV1({
            session: params.session,
            provider: params.provider,
            remoteSessionId: resumeReference,
            replay: replay as unknown[],
            permissionHandler: params.permissionHandler,
          }).catch((e) => {
            logger.debug(`[${params.provider}] Failed to import replay history (non-fatal)`, e);
          });
        }

        await applyStartupModeOverride();
        assertRuntimeGeneration(operationGeneration);
        await applyStartupModelOverride({ hostAppliesOverridesBeforeInput: opts.deferPendingDrain === true });
        assertRuntimeGeneration(operationGeneration);
        announceModelChanges = true;
        if (params.pendingQueue?.drainAfterStartOrLoad === true && opts.deferPendingDrain !== true) {
          const controller = new AbortController();
          startupDrainController = controller;
          try {
            await drainPendingMessagesOnce(controller);
            assertRuntimeGeneration(operationGeneration);
          } finally {
            if (startupDrainController === controller) startupDrainController = null;
          }
        }
        assertRuntimeGeneration(operationGeneration);
        completedStartOrLoadIntentKey = intentKey;
        return opened.identity.vendorSessionId;
      })();
      startOrLoadFlight = { intentKey, promise: operationPromise };
      try {
        return await operationPromise;
      } finally {
        if (startOrLoadFlight?.promise === operationPromise) startOrLoadFlight = null;
      }
    },

    async drainPendingAfterStartOrLoad(): Promise<void> {
      if (params.pendingQueue?.drainAfterStartOrLoad !== true) return;
      if (postStartPendingDrainFlight) return await postStartPendingDrainFlight;
      if (!completedStartOrLoadIntentKey || !sessionId) return;
      const operationGeneration = runtimeGeneration;
      const controller = new AbortController();
      const operation = (async (): Promise<void> => {
        assertRuntimeGeneration(operationGeneration);
        await drainPendingMessagesOnce(controller);
        assertRuntimeGeneration(operationGeneration);
      })();
      postStartDrainController = controller;
      postStartPendingDrainFlight = operation;
      try {
        await operation;
      } finally {
        if (postStartDrainController === controller) postStartDrainController = null;
        if (postStartPendingDrainFlight === operation) postStartPendingDrainFlight = null;
      }
    },

    async setSessionMode(modeId: string): Promise<void> {
      await applySessionModeControl(modeId);
    },

    async clearSessionModeOverride(): Promise<void> {
      if (!sessionId) return;
      const b = await ensureBackend();
      await b.clearSessionModeOverride?.(sessionId);
    },

    async applyPermissionModeInPlace(): Promise<boolean> {
      if (!sessionId) return false;
      const b = await ensureBackend();
      return await b.applyPermissionModeInPlace?.(sessionId) === true;
    },

    async setSessionModel(modelId: string): Promise<void> {
      await applySessionModelControl(modelId);
    },

    async setSessionConfigOption(configId: string, value: string | number | boolean | null): Promise<void> {
      const normalizedConfigId = readNonBlankSessionControlIdentifier(configId) ?? '';
      if (!normalizedConfigId) return;
      const normalizedValue = normalizeSessionConfigOptionValue(value);
      if (normalizedValue === null) return;
      if (!sessionId) return;

      const b = await ensureBackend();
      const resolvedUpdate = params.resolveSessionConfigOptionUpdate?.({
        configId: normalizedConfigId,
        value: normalizedValue,
        configOptions: b.getSessionConfigOptionsState?.() ?? null,
      }) ?? { configId: normalizedConfigId, value: normalizedValue };
      if (resolvedUpdate === null) return;
      if ('modelId' in resolvedUpdate) {
        await applySessionModelControl(resolvedUpdate.modelId);
        return;
      }

      const resolvedConfigId = readNonBlankSessionControlIdentifier(resolvedUpdate.configId) ?? '';
      if (!resolvedConfigId) return;
      const resolvedValue = normalizeSessionConfigOptionValue(resolvedUpdate.value);
      if (resolvedValue === null) return;
      if (!b.setSessionConfigOption) return;
      await b.setSessionConfigOption(sessionId, resolvedConfigId, resolvedValue);
    },

    async steerPrompt(prompt: string, options?: AcpRuntimeSteerPromptOptions): Promise<void> {
      if (!inFlightSteerEnabled) {
        throw new Error(`${params.provider} runtime does not support in-flight steer`);
      }
      const providerSessionId = sessionId;
      if (!providerSessionId) {
        throw new Error(`${params.provider} ACP session was not started`);
      }

      const scope = capturePromptDeliveryScope();
      const turn = turnState;
      const b = await ensureBackend();
      const {
        onProviderPromptAccepted, onProviderPromptRejected, onProviderPromptUnconfirmed, ...deliveryIdentity
      } = options ?? {};
      let submissionEvidence: AcpPromptSubmissionEvidence | null;
      try {
        submissionEvidence = await submitSteerPrompt(b, providerSessionId, scope, turn, prompt, options === undefined ? undefined : deliveryIdentity);
      } catch (error) {
        if (error instanceof AcpPromptSubmissionPhaseError) {
          if (error.phase === 'rejected_before_effect') {
            throw createRejectedBeforeProviderEffectError(error, 'provider_rejected_before_acceptance');
          }
          throw new ProviderPromptSubmissionUnconfirmedError(error);
        }
        throw error;
      }
      if (submissionEvidence?.kind === 'effect_may_have_occurred') {
        void submissionEvidence.finalResponseEvidence.then(
          () => onProviderPromptAccepted?.(),
          (error: unknown) => {
            if (error instanceof AcpPromptSubmissionPhaseError && error.phase === 'rejected_before_effect') {
              onProviderPromptRejected?.();
            } else {
              onProviderPromptUnconfirmed?.();
            }
          },
        );
      } else {
        onProviderPromptAccepted?.();
      }
    },

    async sendPrompt(prompt: string): Promise<void> {
      await sendPromptToProvider(prompt);
    },

    async sendPromptWithMeta(promptParams: ProviderPromptWithMeta): Promise<void> {
      await sendPromptToProvider(promptParams.text, promptParams, promptParams.meta, promptParams.localId);
    },

    async compactContext(command: string): Promise<void> {
      if (!sessionId) {
        throw new Error(`${params.provider} ACP session was not started`);
      }

      const turn = turnState;
      const b = await ensureBackend();
      try {
        if (b.compactContext) {
          await b.compactContext(sessionId, command);
        } else {
          await b.sendPrompt(sessionId, command);
        }
        if (b.waitForResponseComplete) {
          const outcome = await waitForTurnResponse(b, turn);
          if (turn.settlement) {
            await turn.settlement;
            if (turn.pendingTurnOutcome?.kind === 'failed') throw turn.pendingTurnOutcome.error;
          }
          else {
            await pendingTurnSettlement;
            rememberTurnOutcome(outcome, turn);
          }
        }
      } catch (error) {
        rethrowPromptError(error, turn);
      }
    },

    async failTurn(error: unknown): Promise<boolean> {
      return surfacePromptFailure(error);
    },

    flushTurn,

  };
}
