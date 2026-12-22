import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol';
import { randomUUID } from 'node:crypto';
import type { McpServerConfig } from '@/agent';
import type { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata, PermissionMode } from '@/api/types';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import { configuration } from '@/configuration';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { logger } from '@/ui/logger';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import { formatErrorForUi } from '@/ui/formatErrorForUi';
import {
  isChangeTitleToolNameAlias,
  normalizeOpenCodeAppSkills,
  type SessionRuntimeIssueV1,
} from '@happier-dev/protocol';
import { TurnChangeSetCollector } from '@/agent/tools/diff/turnChangeSetCollector';
import { emitCanonicalTurnDiffTool } from '@/agent/runtime/emitCanonicalTurnDiffTool';
import { isAbortLikeError } from '@/agent/executionRuns/runtime/turnDelivery';
import { surfacePrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/surfacePrimarySessionRuntimeIssue';
import {
  ProviderPromptSubmissionRejectedBeforeEffectError,
  ProviderPromptSubmissionUnconfirmedError,
  type ProviderPromptWithMeta,
} from '@/agent/runtime/providerPromptSubmission';
import { createEventShapeLoggerForLog } from '@/diagnostics/eventShapeForLog';
import type { ActiveTurnPendingPumpOptions, DrainPendingOptions, DrainPendingResult } from '@/agent/runtime/sessionInput/types';
import type { InFlightSteerPromptOptions } from '@/agent/runtime/permission/bindPermissionModeQueue';

import type { OpenCodeGlobalEvent, OpenCodeModelRef, OpenCodePermissionRequest, OpenCodeQuestionRequest, OpenCodeSession } from './types';
import {
  createOpenCodeServerRuntimeClient,
  isOpenCodeRejectedBeforePostError,
  OpenCodeServerCommandUnsupportedError,
  OpenCodeSkillIdentityError,
  resolveOpenCodeServerHttpTimeoutMs,
  type OpenCodeGlobalEventDelivery,
  type OpenCodeServerRuntimeClient,
} from './client';
import { extractOpenCodeTextHistoryItems, importOpenCodeTextHistoryCommitted, reconcileOpenCodeCommittedHistoryIdentities } from './openCodeSessionMessageImport';
import { extractOpenCodeTaskChildSessionId, importOpenCodeTaskSidechainBestEffort } from './openCodeTaskSidechainImport';
import { createOpenCodeTranscriptStreamBridge } from './openCodeTranscriptStreamBridge';
import { asRecord, normalizeString, normalizeStringArray, readOpenCodeEventIdentity, type OpenCodeEventIdentity } from './openCodeParsing';
import { extractOpenCodeErrorText } from './openCodeErrorText';
import {
  createOpenCodeConnectedServiceRuntimeAuthAdapter,
  resolveOpenCodeRuntimeAuthSelection,
} from '../connectedServices/createOpenCodeConnectedServiceRuntimeAuthAdapter';
import { extractOpenCodeSessionMessageId, parseOpenCodeToolPart } from './openCodeMessageParsing';
import {
  buildOpenCodeSessionScopedPermissionRuleset,
  canonicalizeOpenCodeConfiguredMcpToolName,
  projectOpenCodeSessionMcpServers,
} from './openCodeMcpToolNames';
import {
  isOpenCodeModelSelectable,
  modelSupportsReasoningVariants,
  parseOpenCodeModelId,
  resolveOpenCodeDefaultProviderIdFromModelId,
} from './openCodeModelParsing';
import { parsePermissionRequest } from './openCodePermissionParsing';
import { readOpenCodeUsageModelId, readOpenCodeUsageTelemetryFromMessageInfo } from './openCodeUsageTelemetry';
import { mapOpenCodeCompactionEventToAgentMessage, type OpenCodeCompactionAgentMessage } from './openCodeCompactionEvents';
import {
  buildQuestionAnswersArray,
  extractBashCommandHint,
  hasAnyMeaningfulInputFields,
  looksLikeFreeformQuestionHintLabel,
  openCodeQuestionRecordLooksLikeInternalTitleUpdate,
  parseQuestionRequest,
} from './openCodeQuestionParsing';
import {
  createOpenCodeAscendingMessageId,
  resolveOpenCodeUserMessageIdFromMetadata,
  upsertOpenCodeUserMessageIdInMetadata,
} from './openCodeUserMessageIds';
import { resolvePreferredChangeTitleToolNameForProvider } from '@/agent/prompting/coding/providerToolAliasRegistry';
import { extractOpenCodeFileDiff } from '../utils/extractOpenCodeFileDiff';
import { readOpenCodeSessionRuntimeHandleFromMetadata } from '../utils/opencodeSessionAffinity';
import { extractOpenCodeSessionDiffPayload } from './extractOpenCodeSessionDiffPayload';
import { buildOpenCodeThinkingModelOptionsFromVariants } from '../modelOptions/openCodeThinkingModelOption';
import { readContextWindowTokensFromModelRecord } from '@/backends/modelCapabilities/contextWindowTokens';
import { buildOpenCodeTodoWorkState, OPEN_CODE_TODO_WORK_STATE_OWNED_SOURCE_FAMILIES } from './workState';
import { mergeSessionWorkStateMetadataV1 } from '@/session/workState/sessionWorkStateMetadata';
import { readConnectedServiceChildSelectionsFromEnv } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { reportConnectedServiceRuntimeAuthFailureToDaemon } from '@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { projectConnectedServiceRuntimeAuthRecoveryReport } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoverySessionEvent';
import { raceWithTimeout } from './raceWithTimeout';
import {
  buildOpenCodeProviderToolCallKey,
  createOpenCodeForegroundToolTracker,
  isTerminalOpenCodeToolPartStatus,
} from './runtime/createOpenCodeForegroundToolTracker';
import {
  createOpenCodeManagedServerTurnInterruptionSupervisor,
  OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE,
  type OpenCodeManagedServerTurnInterruptionSupervisor,
} from './runtime/createOpenCodeManagedServerTurnInterruptionSupervisor';
import { resolveOpenCodeServerControlPollIntervals } from './runtime/controlPollIntervals';
import {
  verifyOpenCodeBrokerReadyForConnectedSession,
  type OpenCodeBrokerReadiness,
} from '@/backends/opencode/brokerPlugin';
import {
  classifyOpenCodeAssistantCompletion,
  classifyOpenCodeMessageForProjection,
  classifyOpenCodePartForProjection,
} from '../transcriptProjection';
import {
  hasOpenCodeInternalFlag,
  readOpenCodeNestedRecord,
  readOpenCodeTimestampMs,
} from '../transcriptProjection/openCodeProjectionParsing';
import { buildOpenCodePromptParts } from './promptParts';
import { normalizeAvailableCommands, publishSlashCommandsToMetadata } from '@/agent/acp/commands/publishSlashCommands';

function mergeSessionWorkStateIntoMetadata(
  metadata: Metadata,
  params: Omit<Parameters<typeof mergeSessionWorkStateMetadataV1>[0], 'metadata'>,
): Metadata {
  return mergeSessionWorkStateMetadataV1({ ...params, metadata }) as unknown as Metadata;
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

type RequiredMcpServerReadinessOutcome = Readonly<
  | { status: 'ready' }
  | { status: 'failed'; error: unknown }
  | { status: 'superseded' }
>;

type OpenCodeToolObservationProvenance = Readonly<
  | { source: 'provider-live-subscription'; inputComplete?: boolean }
  | { source: 'control-plane-history' }
>;

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function isPromiseLike<T>(value: PromiseLike<T> | T | void): value is PromiseLike<T> {
  return Boolean(value) && typeof (value as PromiseLike<T>).then === 'function';
}

function normalizeEnvVar(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeNonNegativeInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const normalized = Math.trunc(value);
  return normalized >= 0 ? normalized : null;
}

function openCodeRetryStatusLooksLikeUsageLimit(message: string): boolean {
  return /\b(usage\s+limit|quota|limit\s+reached|insufficient\s+credits|billing)\b/iu.test(message);
}

/**
 * OpenCode v1.19.6 `session/retry.ts:99-144` marks native allowance retries with a structured
 * `action.reason`: `account_rate_limit` for the Go allowance and `free_tier_limit` for the Zen free
 * tier. A retry whose text only says "rate limit" is a throttle OpenCode is already waiting out.
 */
function readOpenCodeRetryAllowanceErrorName(status: Record<string, unknown>, message: string): string {
  const action = status.action && typeof status.action === 'object' ? status.action as Record<string, unknown> : null;
  const reason = normalizeString(action?.reason);
  if (reason === 'account_rate_limit') return 'GoUsageLimitError';
  if (reason === 'free_tier_limit') return 'FreeUsageLimitError';
  return openCodeRetryStatusLooksLikeUsageLimit(message) ? 'FreeUsageLimitError' : 'OpenCodeRetryStatusError';
}

export function buildOpenCodeRetryStatusError(status: Record<string, unknown>): Error {
  const message = normalizeString(status.message) || 'OpenCode session is waiting before retrying';
  const retryNextAt = normalizeNonNegativeInteger(status.next);
  const retryAfterMs = retryNextAt === null ? null : Math.max(0, retryNextAt - Date.now());
  const attempt = normalizeNonNegativeInteger(status.attempt);
  const error = new Error(message);
  error.name = readOpenCodeRetryAllowanceErrorName(status, message);
  return Object.assign(error, {
    code: 'opencode_session_retry',
    type: 'opencode_session_retry',
    ...(retryAfterMs === null ? {} : { headers: { 'retry-after-ms': String(retryAfterMs) } }),
    ...(attempt === null ? {} : { metadata: { attempt } }),
  });
}

const OPENCODE_IDLE_WITHOUT_TERMINAL_ASSISTANT_CODE = 'opencode_idle_without_terminal_assistant';
export const OPENCODE_PROMPT_NOT_DISPATCHED_CODE = 'opencode_prompt_not_dispatched';

/**
 * Provider-owned runtime-issue code surfaced when a CONNECTED OpenCode session's auth broker is not
 * materialized/reachable before its first prompt. The session is failed closed rather than falling
 * back to native/upstream OpenCode auth (the stored broker marker is itself non-functional without
 * the plugin). `SessionRuntimeIssueV1.code` is an open string, so no protocol registration is needed.
 */
export const OPENCODE_CONNECTED_AUTH_NOT_MATERIALIZED_CODE = 'opencode_connected_auth_not_materialized';

function openCodeErrorLooksLikeContextOverflow(error: unknown): boolean {
  const text = (extractOpenCodeErrorText(error) ?? '').trim().toLowerCase();
  if (!text) return false;
  return (
    /\bcontext\s+(length|window|limit|overflow)\b/u.test(text)
    || /\b(maximum|max)\s+(context|token|tokens)\b/u.test(text)
    || /\btoken\s+(limit|budget|window)\b/u.test(text)
    || /\btoo\s+many\s+tokens\b/u.test(text)
  );
}

function isOpenCodePreAcceptanceSteerRejection(error: unknown): boolean {
  if (
    error instanceof ProviderPromptSubmissionRejectedBeforeEffectError
    || isOpenCodeRejectedBeforePostError(error)
    || error instanceof OpenCodeServerCommandUnsupportedError
    || error instanceof OpenCodeSkillIdentityError
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  const statusMatch = /^OpenCode HTTP (?:POST|PUT|PATCH|GET|DELETE) .+ failed: (4\d\d)\b/u.exec(message.trim());
  if (!statusMatch) return false;
  // 408 Request Timeout and 499 Client Closed Request are ambiguous transport outcomes where the
  // provider may already have accepted the prompt; never replay them as pre-acceptance rejections.
  return statusMatch[1] !== '408' && statusMatch[1] !== '499';
}

async function raceWithAbortSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<Readonly<{ aborted: true } | { aborted: false; value: T }>> {
  if (!signal) {
    return { aborted: false, value: await promise };
  }
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return { aborted: true };
  }
  let onAbort: (() => void) | null = null;
  try {
    return await Promise.race([
      promise.then((value) => ({ aborted: false as const, value })),
      new Promise<{ aborted: true }>((resolve) => {
        onAbort = () => {
          void promise.catch(() => undefined);
          resolve({ aborted: true });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

function buildOpenCodePromptOptionPayload(configOverrides: Readonly<Record<string, unknown>>): Readonly<{
  variant?: string;
  config?: Record<string, unknown>;
}> {
  const variant = typeof configOverrides.variant === 'string' ? configOverrides.variant.trim() : '';
  const config: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(configOverrides)) {
    if (key === 'variant') continue;
    config[key] = value;
  }
  return {
    ...(variant ? { variant } : {}),
    ...(Object.keys(config).length > 0 ? { config } : {}),
  };
}

export type OpenCodeServerRuntimeDeps = Readonly<{
  createClient?: typeof createOpenCodeServerRuntimeClient;
}>;

export type OpenCodeHappierMcpAdmission = Readonly<
  | { kind: 'required' }
  | { kind: 'not_available_for_execution_run' }
>;

export function createOpenCodeServerRuntime(params: {
  directory: string;
  env?: NodeJS.ProcessEnv;
  session: ApiSessionClient;
  messageBuffer: MessageBuffer;
  mcpServers: Record<string, McpServerConfig>;
  happierMcpAdmission: OpenCodeHappierMcpAdmission;
  permissionHandler: ProviderEnforcedPermissionHandler;
  onThinkingChange: (thinking: boolean) => void;
  getPermissionMode?: () => PermissionMode | null | undefined;
  pendingQueue?: Readonly<{
    drainPending: (opts?: DrainPendingOptions) => Promise<DrainPendingResult>;
    pumpPendingWhileActive?: (opts: ActiveTurnPendingPumpOptions) => Promise<void>;
    shouldDrainPendingMessages?: () => boolean;
    drainAfterStartOrLoad?: boolean;
  }>;
  onInFlightSteerAvailabilityChange?: (available: boolean) => void;
}, deps: OpenCodeServerRuntimeDeps = {}) {
  const provider: ACPProvider = 'opencode';
  const mcpProjection = projectOpenCodeSessionMcpServers(params.session.sessionId, params.mcpServers);
  const createClient = deps.createClient ?? createOpenCodeServerRuntimeClient;
  const env = params.env ?? process.env;
  let connectedBrokerPreflight: Promise<OpenCodeBrokerReadiness> | null = null;
  const runtimeAuthAdapter = createOpenCodeConnectedServiceRuntimeAuthAdapter();
  const shapeLogger = createEventShapeLoggerForLog({ logger, scope: 'opencode-server' });
  let activeLifecycleMarkerId: string | null = null;
  const ensureActiveLifecycleMarkerId = (): string => {
    activeLifecycleMarkerId ??= randomUUID();
    return activeLifecycleMarkerId;
  };
  const surfaceOpenCodeRuntimeFailure = (
    cause: 'status_error' | 'session_error' | 'stream_error' | 'permission_blocked',
    error: unknown,
    providerTurnId: string | null = activeLifecycleMarkerId,
  ): void => {
    const runtimeAuthClassification = runtimeAuthAdapter.classifyRuntimeAuthFailure({
      target: { agentId: provider, targetId: params.session.sessionId },
      error,
      selection: resolveOpenCodeRuntimeAuthSelection({
        selections: readConnectedServiceChildSelectionsFromEnv(env),
        error,
      }),
    });
    const errorWithClassification = runtimeAuthClassification
      ? error instanceof Error
        ? Object.assign(error, { runtimeAuthClassification })
        : { ...(asRecord(error) ?? {}), runtimeAuthClassification }
      : error;
    const reportFailure = (classification = runtimeAuthClassification): void => {
      if (!classification) return;
      void reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId: params.session.sessionId,
        switchesThisTurn: 0,
        classification,
        logPrefix: '[opencode]',
      }).then((recoveryReport) => {
        projectConnectedServiceRuntimeAuthRecoveryReport({
          report: recoveryReport,
          classification,
          sendGenericStatusMessage: (message) => {
            params.session.sendSessionEvent({ type: 'message', message });
            return true;
          },
          commitTypedProjection: (projection) => {
            if (!projection.transcriptEvent) return false;
            params.session.sendSessionEvent(projection.transcriptEvent);
            return true;
          },
        });
      });
    };
    let acceptedFailure = false;
    void surfacePrimarySessionRuntimeIssue({
      cause,
      provider,
      providerTurnId,
      error: errorWithClassification,
      session: params.session,
      suppressUntrustedDuplicate: true,
      onFailureTurn: ({ issue }) => {
        acceptedFailure = true;
        reportFailure(runtimeAuthClassification
          ? { ...runtimeAuthClassification, runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(issue) } : null);
      },
    }).catch((surfaceError) => {
      logger.debug('[opencode] Failed to persist primary session runtime issue (non-fatal)', surfaceError);
    });
    // An idle provider diagnostic has no accepted failed-turn witness; retain diagnostic coalescing.
    if (!acceptedFailure) reportFailure();
  };

  let client: OpenCodeServerRuntimeClient | null = null;
  let clientAcquisition: {
    cancelled: boolean;
    promise: Promise<OpenCodeServerRuntimeClient>;
  } | null = null;
  let resetInFlight: Promise<void> | null = null;
  let sessionId: string | null = null;
  let subscriptionAbort: AbortController | null = null;
  let serverConnectedDeferred = createDeferred<void>();
  let serverConnectedGenerationKey: string | null = null;
  let currentContextModelId: string | null = null;
  const contextWindowTokensByModelId = new Map<string, number>();
  let currentStep: { assistantMessageId: string; model: Record<string, unknown> } | null = null;
  let pendingStepUsageRecovery: AbortController | null = null;
  const observedCompactionLifecycleIds = new Set<string>();
  let manualCompactionSequence = 0;
  let activeManualCompaction: { lifecycleId: string; terminalObserved: boolean } | null = null;

  const isTerminalCompactionPhase = (phase: OpenCodeCompactionAgentMessage['phase']): boolean => (
    phase === 'completed' || phase === 'failed' || phase === 'cancelled'
  );

  const sendContextCompactionEvent = (event: OpenCodeCompactionAgentMessage): void => {
    const lifecycleId = normalizeString(event.lifecycleId);
    if (event.phase === 'progress' && lifecycleId && observedCompactionLifecycleIds.has(lifecycleId)) {
      return;
    }
    if ((event.phase === 'started' || event.phase === 'progress') && lifecycleId) {
      observedCompactionLifecycleIds.add(lifecycleId);
    }
    params.session.sendAgentMessage(provider, event);
    if (isTerminalCompactionPhase(event.phase) && lifecycleId) {
      observedCompactionLifecycleIds.delete(lifecycleId);
    }
  };

  let selectedAgent: string | null = null;
  let selectedModel: OpenCodeModelRef | null = null;
  let selectedModelWasQualifiedOverride = false;
  const configOverrides: Record<string, unknown> = {};
  let omitCustomMessageIdForResumedSession = false;
  let ensuredMcpServersForDirectory = false;
  let currentMcpDirectory = params.directory;
  let mcpServerRegistrationInFlight: Promise<void> | null = null;
  let mcpServerRegistrationRerunRequested = false;
  const registeredMcpServers: Array<{ directory: string; name: string }> = [];
  const requiresHappierMcpServer = params.happierMcpAdmission.kind === 'required';
  const requiredMcpServerName = requiresHappierMcpServer
    ? mcpProjection.requiredHappierServerName
    : null;
  let requiredMcpServerReadiness = {
    deferred: createDeferred<RequiredMcpServerReadinessOutcome>(),
  };
  if (
    requiresHappierMcpServer
    && !requiredMcpServerName
  ) {
    requiredMcpServerReadiness.deferred.resolve({
      status: 'failed',
      error: new Error('required Happier MCP server configuration is missing'),
    });
  }

  let turnDeferred: Deferred<void> | null = null;
  let turnInFlight = false;
  let turnPromptActive = false;
  let promptDispatchedForActiveTurn = false;
  let turnActivitySeen = false;
  let turnLastActivityAtMs = 0;
  let watchdogFired = false;
  let turnUserMessageId: string | null = null;
  let turnPromptLocalId: string | null = null;
  let turnPromptTextForBackfill = '';
  let turnPromptEffectiveTextForBackfill = '';
  let turnPrePromptMessageIdsAll: ReadonlySet<string> | null = null;
  let turnPreexistingMessageIds: ReadonlySet<string> | null = null;
  const turnUserMessageIds = new Set<string>();
  const turnSteeredUserMessageIds = new Set<string>();
  const turnCompletedAssistantParentIds = new Set<string>();
  type PendingSteeredPromptTextEntry = {
    text: string;
    state: 'in_flight' | 'confirmed' | 'uncertain';
    preSteerUserMessageIds: ReadonlySet<string>;
    matchedUserMessageId: string | null;
  };
  type ConfirmedSteerFloor = {
    armedEpoch: number;
    userMessageId: string | null;
    pendingTextEntry: PendingSteeredPromptTextEntry | null;
    preSteerUserMessageIds: Set<string>;
    terminalAssistantIdsBeforeSteer: Set<string>;
  };
  let turnPendingSteeredPromptTexts: PendingSteeredPromptTextEntry[] = [];
  const liveConfirmedUserTextByMessageId = new Map<string, string>();
  const pendingUnconfirmedLivePartTextByMessageId = new Map<string, string>();
  let confirmedSteerFloor: ConfirmedSteerFloor | null = null;
  let latestSteerPendingTextEntry: PendingSteeredPromptTextEntry | null = null;
  let steerPromptSubmissionChain: Promise<void> = Promise.resolve();
  let latestArmedSteerEpoch = 0;
  let turnTerminalAssistantIdsBeforeLatestSteer = new Set<string>();
  let turnPreSteerUserMessageIds = new Set<string>();
  const deferredPreSteerTerminalAssistantInfos = new Map<string, Record<string, unknown>>();
  let turnSteerAwaitingResponse = false;
  let turnSteerOutcomeUncertain = false;
  let uncertainExternalSteerTurnToken: object | null = null;
  let latestSteerHadCallerMessageId = false;
  let steerSubmissionInFlightCount = 0;
  let steerSubmissionPendingSinceMs: number | null = null;
  let steerSubmissionIdlePauseTimer: ReturnType<typeof setTimeout> | null = null;
  let turnControlPlanePollEpoch = 0;
  let turnCancelInFlightCount = 0;
  let currentTurnInstanceToken: object | null = null;
  let latestSteeredUserMessageId: string | null = null;
  const turnAssistantMessageIds = new Set<string>();
  const turnStreamedAssistantMessageIds = new Set<string>();
  const turnLiveKnownAssistantMessageIds = new Set<string>();
  const turnLiveKnownToolCallKeys = new Set<string>();
  let turnAssistantTranscriptActivitySeen = false;
  let turnTerminalAssistantEvidenceSeen = false;
  let turnRequiresPostToolAssistantCompletion = false;
  let idleWithoutTerminalAssistantTimer: ReturnType<typeof setTimeout> | null = null;
  let idleSignalSeen = false;
  let idleSignalSeenViaControlPlane = false;
  let turnInterruptedByProviderOutcome = false;
  const clearIdleSignalState = (): void => {
    idleSignalSeen = false;
    idleSignalSeenViaControlPlane = false;
    turnInterruptedByProviderOutcome = false;
  };
  let statusPollBusySeen = false;
  let resolveOnIdleInFlight = false;
  let resolveOnIdleEpoch = 0;
  let rerunMaybeResolveOnIdleAfterCurrent = false;
  let turnControlAbort: AbortController | null = null;
  let activeTurnPendingPumpController: AbortController | null = null;
  let lastPublishedInFlightSteerState: Readonly<{ supported: boolean; available: boolean }> | null = null;
  const foregroundToolTracker = createOpenCodeForegroundToolTracker();
  // Generation-aware crash recovery (Lane E). Assigned after its dependency helpers are defined; all
  // references are null-safe so the synchronous module body can wire it before any method runs.
  let managedServerTurnSupervisor: OpenCodeManagedServerTurnInterruptionSupervisor | null = null;
  const currentManagedServerGenerationKey = (): string | null =>
    managedServerTurnSupervisor?.getCurrentGenerationKey() ?? null;
  // Liveness must only count work backed by the CURRENT managed-server generation. Work observed
  // under a replaced generation is orphaned and must not keep a turn alive (closes the F4 wedge).
  const hasLiveProviderWorkForCurrentGeneration = (): boolean => {
    const generationKey = currentManagedServerGenerationKey();
    if (!generationKey) return foregroundToolTracker.hasActiveProviderWork();
    return foregroundToolTracker.hasActiveProviderWorkNotOrphanedByGeneration(generationKey);
  };
  // True if any live-known tool call of the active turn is still active after a bounded reconcile —
  // i.e. it stayed non-terminal/missing in the replacement server's durable history.
  const hasUnreconciledActiveLiveKnownToolWork = (): boolean => {
    const workState = foregroundToolTracker.getProviderWorkState();
    if (!workState.active) return false;
    for (const tool of workState.activeToolCalls) {
      if (turnLiveKnownToolCallKeys.has(tool.key)) return true;
    }
    return false;
  };
  let turnAwaitingUserResponseCount = 0;
  let turnAwaitingUserResponseEpoch = 0;
  let compactionInProgress = false;
  let retryBackoffUntilMs: number | null = null;
  let firstGenericRetryAtMs: number | null = null;
  let genericRetryNoticeSentForTurn = false;
  let handledPermissionIds: Set<string> | null = null;
  let handledQuestionIds: Set<string> | null = null;
  let inFlightPermissionIds: Set<string> | null = null;
  let inFlightQuestionIds: Set<string> | null = null;
  let unconfirmedPermissionBlockerIds: Set<string> | null = null;
  let unconfirmedQuestionBlockerIds: Set<string> | null = null;
  let authoritativeRequestInventoryRefreshInFlight: Promise<void> | null = null;
  let authoritativeRequestInventoryRefreshRerunRequested = false;
  let parentRequestEpoch = 0;
  type PendingQuestionReply =
    | Readonly<{ kind: 'reject' }>
    | Readonly<{
        kind: 'reply';
        answers: Record<string, unknown>;
        answerArray: string[][];
        emitToolResult: boolean;
      }>;
  const retainActiveNativeChildEntries = <Value>(
    entries: Map<string, Value> | null,
  ): Map<string, Value> | null => {
    if (!entries || sidechainIdByRemoteSessionId.size === 0) return null;
    const retained = new Map<string, Value>();
    for (const [key, value] of entries) {
      if ([...sidechainIdByRemoteSessionId.keys()].some((id) => key.startsWith(`${id}\u0000`))) {
        retained.set(key, value);
      }
    }
    return retained.size > 0 ? retained : null;
  };

  const inFlightChildPermissionReplyKeys = new Map<string, object>();
  const inFlightChildQuestionReplyKeys = new Map<string, object>();
  const unconfirmedChildPermissionReplyKeys = new Set<string>();
  const unconfirmedChildQuestionReplyKeys = new Set<string>();
  let requestReplyAttemptGeneration = 0;
  const unconfirmedPermissionAttemptGenByKey = new Map<string, number>();
  const unconfirmedQuestionAttemptGenByKey = new Map<string, number>();
  const handledChildPermissionReplyKeys = new Set<string>();
  const handledChildQuestionReplyKeys = new Set<string>();
  let requestReplyRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let requestReplyRecoveryAttempt = 0;

  const clearRequestReplyRecoveryTimer = (): void => {
    if (requestReplyRecoveryTimer) {
      clearTimeout(requestReplyRecoveryTimer);
      requestReplyRecoveryTimer = null;
    }
    requestReplyRecoveryAttempt = 0;
  };

  const hasPendingParentReplyRecovery = (): boolean => (
    ((unconfirmedPermissionBlockerIds?.size ?? 0) > 0 || (unconfirmedQuestionBlockerIds?.size ?? 0) > 0)
    && sessionId !== null
  );

  const hasPendingChildReplyRecovery = (): boolean => (
    (unconfirmedChildPermissionReplyKeys.size > 0 || unconfirmedChildQuestionReplyKeys.size > 0)
    && sidechainIdByRemoteSessionId.size > 0
    && sessionId !== null
  );

  const hasPendingRequestReplyRecovery = (): boolean => (
    hasPendingParentReplyRecovery() || hasPendingChildReplyRecovery()
  );

  const scheduleRequestReplyRecoveryBackoff = (): void => {
    if (!hasPendingRequestReplyRecovery()) {
      clearRequestReplyRecoveryTimer();
      return;
    }
    if (requestReplyRecoveryTimer) return;
    const delayMs = Math.min(10_000, 250 * (2 ** Math.min(requestReplyRecoveryAttempt, 6)));
    requestReplyRecoveryAttempt += 1;
    requestReplyRecoveryTimer = setTimeout(() => {
      requestReplyRecoveryTimer = null;
      if (!hasPendingRequestReplyRecovery()) {
        requestReplyRecoveryAttempt = 0;
        return;
      }
      scheduleAuthoritativeRequestInventoryRefresh?.();
    }, delayMs);
    requestReplyRecoveryTimer.unref?.();
  };

  type ApprovedPermissionRequestMeta = Readonly<{
    requestId: string;
    toolName: string;
    toolInput: unknown;
  }>;
  type PendingPermissionReply = Readonly<{
    reply: 'once' | 'reject';
    approvedRequestMeta?: ApprovedPermissionRequestMeta;
    denialOverrideReason?: string;
  }>;
  let pendingQuestionRepliesByKey: Map<string, PendingQuestionReply> | null = null;
  let pendingPermissionRepliesByKey: Map<string, PendingPermissionReply> | null = null;
  let approvedPermissionRequestMetaByKey: Map<string, ApprovedPermissionRequestMeta> | null = null;
  let userMessageIdLastTimestampMs = 0;
  let userMessageIdCounter = 0;
  const observedRemoteTextMessageIds = new Set<string>();
  let suppressSessionErrorAbortNotificationForSessionId: string | null = null;
  let abortSuppressionGeneration = 0;
  let confirmedInterruptInFlightForSessionId: string | null = null;
  let confirmedInterruptSuppressionGeneration = 0;
  const turnChangeCollector = new TurnChangeSetCollector({
    provider,
    snapshotUnifiedDiff: true,
  });
  let turnChangeCollectorEpoch = 0;
  let turnStartSeqInclusive = 0;

  let turnStreamKey: string | null = null;
  const accumulatedTextByPartKey = new Map<string, string>();
  const pendingInlinePartSnapshotsByMessagePartKey = new Map<string, {
    text: string;
    partType: string;
    remoteSessionId: string;
    messageID: string;
    sidechainId: string | null;
  }>();

  const resolveSessionPermissionRuleset = (): ReadonlyArray<{ permission: string; pattern: string; action: 'ask' | 'allow' | 'deny' }> =>
    buildOpenCodeSessionScopedPermissionRuleset(params.getPermissionMode?.() ?? 'default', mcpProjection);

  const partTypeByPartKey = new Map<string, string>();
  const suppressedLivePartKeys = new Set<string>();
  const liveMessageProjectionByKey = new Map<string, 'assistant' | 'user' | 'suppressed'>();
  const toolCallForwardingByCallKey = new Map<string, Promise<void>>();
  const toolResultSentByCallId = new Set<string>();
  const observedToolPartByCallKey = new Map<string, NonNullable<ReturnType<typeof parseOpenCodeToolPart>>>();

  const buildOpenCodeToolCallKey = buildOpenCodeProviderToolCallKey;
  const buildLivePartKey = (remoteSessionId: string, partId: string): string => `${remoteSessionId}:${partId}`;
  const buildLiveMessageKey = (remoteSessionId: string, messageId: string): string => `${remoteSessionId}:${messageId}`;
  let discardSuppressedLiveMessageStream: ((remoteSessionId: string, messageId: string) => void) | null = null;

  const suppressLiveMessageProjection = (remoteSessionId: string, messageId: string): void => {
    if (!remoteSessionId || !messageId) return;
    liveMessageProjectionByKey.set(buildLiveMessageKey(remoteSessionId, messageId), 'suppressed');
    pendingInlinePartSnapshotsByMessagePartKey.delete(`${remoteSessionId}:${messageId}:reasoning`);
    pendingInlinePartSnapshotsByMessagePartKey.delete(`${remoteSessionId}:${messageId}:text`);
    discardSuppressedLiveMessageStream?.(remoteSessionId, messageId);
  };

  const suppressLivePartProjection = (remoteSessionId: string, partId: string, messageId: string): void => {
    if (remoteSessionId && partId) suppressedLivePartKeys.add(buildLivePartKey(remoteSessionId, partId));
    suppressLiveMessageProjection(remoteSessionId, messageId);
  };

  const resolveOpenCodeToolNameForAcp = (toolRaw: string): string => {
    const normalizedTool = toolRaw.trim();
    const toolLower = normalizedTool.toLowerCase();
    const canonicalMcpToolName =
      canonicalizeOpenCodeConfiguredMcpToolName(normalizedTool, mcpProjection);
    return canonicalMcpToolName ?? (toolLower === 'grep' ? 'search' : normalizedTool);
  };

  const buildOpenCodePermissionFallbackInput = (metadata: Record<string, unknown>): Record<string, unknown> => {
    const filePath =
      normalizeString((metadata as any).filePath)
      || normalizeString((metadata as any).filepath)
      || normalizeString((metadata as any).path);
    const parentDir = normalizeString((metadata as any).parentDir);
    const out: Record<string, unknown> = {};
    if (filePath) {
      out.filePath = filePath;
      out.filepath = filePath;
    }
    if (parentDir) {
      out.parentDir = parentDir;
    }
    return out;
  };

  const findToolPartForPermissionRequest = async (
    req: OpenCodePermissionRequest,
  ): Promise<NonNullable<ReturnType<typeof parseOpenCodeToolPart>> | null> => {
    const remoteCallId = normalizeString(req.tool?.callID);
    const remoteMessageId = normalizeString(req.tool?.messageID);
    if (!remoteCallId || !remoteMessageId) return null;

    const callKey = buildOpenCodeToolCallKey(req.sessionID, remoteCallId);
    const observed = observedToolPartByCallKey.get(callKey);
    if (observed) {
      return observed;
    }

    try {
      const c = await ensureClient();
      const rawMessages = await c.sessionMessagesList({ sessionId: req.sessionID });
      if (!Array.isArray(rawMessages)) return null;

      for (const rawMessage of rawMessages) {
        const message = asRecord(rawMessage);
        if (!message) continue;
        const info = asRecord(message.info);
        if (normalizeString(info?.id) !== remoteMessageId) continue;
        const parts = Array.isArray(message.parts) ? message.parts : [];
        for (const rawPart of parts) {
          const parsed = parseOpenCodeToolPart(rawPart);
          if (!parsed) continue;
          if (parsed.sessionID !== req.sessionID || parsed.callID !== remoteCallId) continue;
          observedToolPartByCallKey.set(callKey, parsed);
          return parsed;
        }
      }
    } catch (error) {
      logger.debug('[OpenCodeServer] failed to resolve blocked tool part for permission request (non-fatal)', {
        requestId: req.id,
        sessionId: req.sessionID,
        toolCallId: remoteCallId,
      }, error);
    }

    return null;
  };

  const observeAssistantCompletionInfoForActiveTurn = (info: Record<string, unknown>): boolean => {
    if (!turnPromptActive) return false;
    const projection = classifyOpenCodeMessageForProjection(info);
    const completion = classifyOpenCodeAssistantCompletion(info);
    const messageID = completion.messageId || projection.messageId || normalizeString(info.id);
    if (!messageID) return false;

    if (completion.kind === 'ignored_internal') {
      suppressLiveMessageProjection(sessionId ?? '', messageID);
      return false;
    }
    if (projection.kind !== 'assistant_transcript') return false;

    noteAssistantMessageIdForActiveTurn(messageID);
    turnLiveKnownAssistantMessageIds.add(messageID);
    turnAssistantTranscriptActivitySeen = true;
    markTurnActivity();

    const parentId = readNonBlankOpaqueIdentifier(info.parentID);
    const hasUnattributedUnidentifiedSteer = (
      latestSteeredUserMessageId === null
      && (
        !turnUserMessageId
        || latestSteerPendingTextEntry !== null
        || turnPendingSteeredPromptTexts.some((entry) => entry.state !== 'uncertain')
      )
    );
    const isStalePreSteerAssistant = turnSteerAwaitingResponse && (
      turnTerminalAssistantIdsBeforeLatestSteer.has(messageID)
      || hasUnattributedUnidentifiedSteer
      || (
        parentId !== null
        && parentId !== latestSteeredUserMessageId
        && (
          turnPreSteerUserMessageIds.has(parentId)
          || parentId === turnUserMessageId
          || latestSteeredUserMessageId !== null
        )
      )
      || (parentId === null && latestSteeredUserMessageId !== null)
    );
    if (isStalePreSteerAssistant) {
      if (completion.kind === 'terminal_success') {
        deferredPreSteerTerminalAssistantInfos.set(messageID, info);
      }
      return false;
    }

    if (completion.kind === 'continuation') {
      turnRequiresPostToolAssistantCompletion = true;
      turnTerminalAssistantEvidenceSeen = false;
      return false;
    }

    if (completion.kind === 'terminal_success') {
      if (parentId && !isPrePromptMessageId(parentId)) {
        turnCompletedAssistantParentIds.add(parentId);
        noteUserMessageIdForActiveTurn(parentId);
      }
      compactionInProgress = false;
      turnTerminalAssistantEvidenceSeen = true;
      turnRequiresPostToolAssistantCompletion = false;
      turnSteerAwaitingResponse = false;
      turnSteerOutcomeUncertain = false;
      latestSteerHadCallerMessageId = false;
      latestSteeredUserMessageId = null;
      latestSteerPendingTextEntry = null;
      turnPendingSteeredPromptTexts = [];
      liveConfirmedUserTextByMessageId.clear();
      pendingUnconfirmedLivePartTextByMessageId.clear();
      confirmedSteerFloor = null;
      deferredPreSteerTerminalAssistantInfos.clear();
      turnTerminalAssistantIdsBeforeLatestSteer.clear();
      turnPreSteerUserMessageIds.clear();
      clearIdleWithoutTerminalAssistantTimer();
      return true;
    }

    return false;
  };

  const refreshLiveKnownOpenCodeStateFromControlPlaneBestEffort = async (): Promise<void> => {
    if (!turnDeferred) return;
    if (!turnPromptActive) return;
    if (!sessionId) return;
    if (turnLiveKnownAssistantMessageIds.size === 0 && turnLiveKnownToolCallKeys.size === 0) return;

    const c = await ensureClient();
    const sessionIds = new Set<string>();
    sessionIds.add(sessionId);
    for (const callKey of turnLiveKnownToolCallKeys) {
      const separatorIndex = callKey.indexOf(':');
      const remoteSessionId = separatorIndex > 0 ? callKey.slice(0, separatorIndex) : '';
      if (remoteSessionId) sessionIds.add(remoteSessionId);
    }

    let clearedCount = 0;
    for (const remoteSessionId of sessionIds) {
      let rawMessages: unknown;
      try {
        rawMessages = await c.sessionMessagesList({ sessionId: remoteSessionId });
      } catch (error) {
        logger.debug('[OpenCodeServer] failed to refresh live-known OpenCode state from session history (non-fatal)', {
          sessionId: remoteSessionId,
          error,
        });
        continue;
      }
      if (!Array.isArray(rawMessages)) continue;

      for (const rawMessage of rawMessages) {
        const message = asRecord(rawMessage);
        if (!message) continue;
        const parts = Array.isArray(message.parts) ? message.parts : [];
        for (const rawPart of parts) {
          const parsed = parseOpenCodeToolPart(rawPart);
          if (!parsed) continue;
          if (parsed.sessionID !== remoteSessionId) continue;
          const callKey = buildOpenCodeToolCallKey(parsed.sessionID, parsed.callID);
          if (!turnLiveKnownToolCallKeys.has(callKey)) continue;
          observedToolPartByCallKey.set(callKey, parsed);
          const status = normalizeString(parsed.state.status);
          if (!isTerminalOpenCodeToolPartStatus(status)) continue;
          await sendToolFromPart(parsed, null, turnChangeCollectorEpoch, { source: 'control-plane-history' });
          clearedCount += 1;
        }
      }
    }

    if (clearedCount > 0) {
      logger.debug('[OpenCodeServer] refreshed terminal live-known OpenCode tool calls from session history', {
        clearedCount,
      });
    }
  };

  const refreshCurrentTurnForegroundToolStateFromHistoryBestEffort = async (): Promise<void> => {
    if (!turnDeferred) return;
    if (!turnPromptActive) return;
    if (!sessionId) return;

    let rawMessages: unknown;
    try {
      const c = await ensureClient();
      rawMessages = await c.sessionMessagesList({ sessionId });
    } catch (error) {
      logger.debug('[OpenCodeServer] failed to refresh current-turn foreground tool state from session history (non-fatal)', {
        sessionId,
        error,
      });
      return;
    }
    if (!Array.isArray(rawMessages)) return;

    for (const rawMessage of rawMessages) {
      const message = asRecord(rawMessage);
      if (!message) continue;
      const info = asRecord(message.info);
      const messageId = normalizeString(info?.id);
      if (messageId && turnPrePromptMessageIdsAll?.has(messageId)) continue;
      const messageMatchesLiveTurn = messageId ? turnLiveKnownAssistantMessageIds.has(messageId) : false;
      const parts = Array.isArray(message.parts) ? message.parts : [];
      for (const rawPart of parts) {
        const parsed = parseOpenCodeToolPart(rawPart);
        if (!parsed) continue;
        if (parsed.sessionID !== sessionId) continue;
        const callKey = buildOpenCodeToolCallKey(parsed.sessionID, parsed.callID);
        if (!messageMatchesLiveTurn && !turnLiveKnownToolCallKeys.has(callKey)) continue;
        observedToolPartByCallKey.set(callKey, parsed);
        foregroundToolTracker.observeToolPart({
          part: parsed,
          source: 'history',
          partId: normalizeString(asRecord(rawPart)?.id),
        });
      }
    }
  };

  const resolvePermissionAskedToolBridge = async (req: OpenCodePermissionRequest): Promise<{
    localRequestId: string;
    toolName: string;
    toolInput: Record<string, unknown>;
  }> => {
    const localRequestId = normalizeString(req.tool?.callID) || req.id;
    const matchedToolPart = await findToolPartForPermissionRequest(req);
    const partInput = matchedToolPart ? (asRecord((matchedToolPart.state as any).input) ?? {}) : {};
    const fallbackInput = buildOpenCodePermissionFallbackInput(req.metadata);
    const rawInput =
      Object.keys(partInput).length > 0
        ? { ...fallbackInput, ...partInput }
        : fallbackInput;
    const toolName = matchedToolPart
      ? resolveOpenCodeToolNameForAcp(normalizeString(matchedToolPart.tool))
      : req.permission;
    const title = matchedToolPart ? normalizeString((matchedToolPart.state as any).title) : '';

    return {
      localRequestId,
      toolName,
      toolInput: {
        ...rawInput,
        permissionId: localRequestId,
        providerPermissionId: req.id,
        sessionId: req.sessionID,
        toolCallId: localRequestId,
        toolName,
        patterns: req.patterns,
        always: req.always,
        metadata: req.metadata,
        permission: {
          id: req.id,
          kind: req.permission,
          patterns: req.patterns,
          always: req.always,
          metadata: req.metadata,
          toolName,
          ...(title ? { title } : null),
        },
        toolCall: {
          toolCallId: localRequestId,
          rawInput,
          status: 'pending',
          kind: req.permission,
          ...(title ? { title } : null),
        },
      },
    };
  };

  const ensureClient = async (): Promise<OpenCodeServerRuntimeClient> => {
    if (resetInFlight) throw new Error('OpenCode runtime reset');
    if (client) return client;
    if (!clientAcquisition) {
      connectedBrokerPreflight = null;
      resetServerConnectedReadiness();
      const acquisition = {
        cancelled: false,
        promise: Promise.resolve().then(async (): Promise<OpenCodeServerRuntimeClient> => {
          if (acquisition.cancelled) throw new Error('OpenCode runtime reset');
          const acquiredClient = await createClient({
            directory: params.directory,
            env,
            messageBuffer: params.messageBuffer,
            onManagedServerIdentityChanged: (change) => {
              connectedBrokerPreflight = null;
              resetServerConnectedReadiness();
              managedServerTurnSupervisor?.handleManagedServerIdentityChange(change);
            },
          });
          if (acquisition.cancelled) {
            await acquiredClient.dispose();
            throw new Error('OpenCode runtime reset');
          }
          client = acquiredClient;
          return acquiredClient;
        }),
      };
      clientAcquisition = acquisition;
    }
    const acquisition = clientAcquisition;
    try {
      return await acquisition.promise;
    } finally {
      if (clientAcquisition === acquisition) clientAcquisition = null;
    }
  };

  const readCurrentServerConnectedGenerationKey = (): string =>
    client?.getManagedServerIdentity()?.generationKey ?? 'untracked';

  const resetServerConnectedReadiness = (): void => {
    serverConnectedGenerationKey = null;
    serverConnectedDeferred.resolve();
    serverConnectedDeferred = createDeferred<void>();
  };

  const markServerConnected = (): void => {
    serverConnectedGenerationKey = readCurrentServerConnectedGenerationKey();
    serverConnectedDeferred.resolve();
  };

  const isActiveSubmission = (turn: Deferred<void>, targetSessionId: string): boolean =>
    turnDeferred === turn && sessionId === targetSessionId;

  const waitForServerConnectedBeforePrompt = async (
    turn: Deferred<void>,
    targetSessionId: string,
  ): Promise<boolean> => {
    for (;;) {
      if (!isActiveSubmission(turn, targetSessionId)) return false;
      const expectedGenerationKey = readCurrentServerConnectedGenerationKey();
      if (serverConnectedGenerationKey === expectedGenerationKey) return true;

      const pendingReadiness = serverConnectedDeferred.promise;
      const outcome = await Promise.race([
        pendingReadiness.then(() => ({ type: 'server_connected' as const })),
        turn.promise.then(
          () => ({ type: 'turn_resolved' as const }),
          (error: unknown) => ({ type: 'turn_rejected' as const, error }),
        ),
      ]);
      if (outcome.type === 'turn_rejected') throw outcome.error;
      if (outcome.type === 'turn_resolved') return false;
    }
  };

  const resolveNativeCommand = async (text: string) => {
    const match = /^\s*\/([^\s]+)(?:\s([\s\S]*))?$/u.exec(text);
    if (!match) return null;
    const c = await ensureClient();
    const details = normalizeAvailableCommands(await c.appCommands());
    publishSlashCommandsToMetadata({ session: params.session, details });
    const command = match[1]!;
    return details.some((detail) => detail.command === command)
      ? { command, arguments: match[2] ?? '' }
      : null;
  };

  const publishDynamicSessionOptionsBestEffort = (): Promise<void> => {
    return (async () => {
      if (!sessionId) return;
      const c = await ensureClient();

      const discoverySessionId = sessionId;
      const isCurrentDiscovery = () => !resetInFlight && client === c && sessionId === discoverySessionId;
      if (!isCurrentDiscovery()) return;

      const [config, agents, discoveredModels, commands] = await Promise.all([
        c.globalConfigGet().catch(() => ({})),
        c.agentsList().catch(() => {
          logger.infoFile('[OpenCodeServer] Mode discovery failed; retaining the last available mode list');
          return null;
        }),
        c.providersList().then((providers) => (
          isCurrentDiscovery() ? observeAvailableModels(c, providers) : null
        )).catch(() => {
          logger.infoFile('[OpenCodeServer] Model discovery failed; retaining the last available model list');
          return null;
        }),
        c.appCommands().catch(() => {
          logger.infoFile('[OpenCodeServer] Command discovery failed; retaining the last available command list');
          return null;
        }),
      ]);

      if (!isCurrentDiscovery()) return;
      if (commands !== null) publishSlashCommandsToMetadata({ session: params.session, details: normalizeAvailableCommands(commands) });

      const defaultModelId = typeof (config as any)?.model === 'string' ? String((config as any).model).trim() : '';
      const variantCandidate = typeof configOverrides.variant === 'string' ? configOverrides.variant.trim() : null;
      const availableModels: SessionModelEntry[] = (discoveredModels ?? []).map(({ id, modelID, model }) => {
        const description = normalizeString(model?.family);
        const contextWindowTokens = contextWindowTokensByModelId.get(id);
        const modelOptions = modelSupportsReasoningVariants(model)
          ? buildOpenCodeThinkingModelOptionsFromVariants(model?.variants, variantCandidate)
          : null;
        return {
          id,
          name: normalizeString(model?.name) || modelID,
          ...(description ? { description } : {}),
          ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
          ...(modelOptions ? { modelOptions } : {}),
        };
      });

      // Released `Agent.Info` separates the switchable `id` from the display `name`; V1 published
      // only `name`, so it remains the fallback identity.
      const availableModes = (Array.isArray(agents) ? agents : [])
        .map((a) => ({
          id: normalizeString((a as any)?.id) || normalizeString((a as any)?.name),
          name: normalizeString((a as any)?.name) || normalizeString((a as any)?.id),
          description: normalizeString((a as any)?.description),
        }))
        .filter((a) => a.id && a.name)
        .map((a) => ({ id: a.id, name: a.name, ...(a.description ? { description: a.description } : {}) }));

      const currentModeId = selectedAgent
        ?? (availableModes.find((m) => m.id === 'build')?.id ?? availableModes[0]?.id ?? 'build');
      const availableModelIds = new Set(availableModels.map((model) => model.id));
      const selectedModelId = selectedModel ? `${selectedModel.providerID}/${selectedModel.modelID}` : '';
      const currentModelId =
        (selectedModelId && availableModelIds.has(selectedModelId) ? selectedModelId : '')
        || (defaultModelId && availableModelIds.has(defaultModelId) ? defaultModelId : '')
        || availableModels[0]?.id
        || selectedModelId || defaultModelId || 'default';
      if (discoveredModels !== null) currentContextModelId = currentModelId;
      const snapshot = await params.session.ensureMetadataSnapshot({ timeoutMs: 60_000 }).catch(() => null);
      if (!snapshot || !isCurrentDiscovery()) return;

      const updatedAt = Date.now();
      await params.session.updateMetadata((prev) => ({
        ...prev,
        ...(agents !== null ? {
          sessionModesV1: {
            v: 1 as const,
            provider,
            updatedAt,
            currentModeId,
            availableModes,
          },
          acpSessionModesV1: {
            v: 1 as const,
            provider,
            updatedAt,
            currentModeId,
            availableModes,
          },
        } : {}),
        ...(discoveredModels !== null ? {
          sessionModelsV1: {
            v: 1 as const,
            provider,
            updatedAt,
            currentModelId,
            availableModels,
          },
          acpSessionModelsV1: {
            v: 1 as const,
            provider,
            updatedAt,
            currentModelId,
            availableModels,
          },
        } : {}),
      }));
    })().catch((error) => {
      logger.debug('[OpenCodeServer] Failed publishing session options metadata (non-fatal)', error);
    });
  };

  const publishNativeTodosWorkStateBestEffort = () => {
    void (async () => {
      if (!sessionId) return;
      const c = await ensureClient();
      const todos = await c.sessionTodo({ sessionId });
      const updatedAt = Date.now();
      const snapshot = buildOpenCodeTodoWorkState({
        backendId: provider,
        agentId: provider,
        updatedAt,
        todos,
      });
      await params.session.updateMetadata((prev) => mergeSessionWorkStateIntoMetadata(prev, {
        nextOwned: snapshot,
        ownedSourceFamilies: OPEN_CODE_TODO_WORK_STATE_OWNED_SOURCE_FAMILIES,
      }));
    })().catch((error) => {
      logger.debug('[OpenCodeServer] Failed publishing native todo work-state metadata (non-fatal)', error);
    });
  };

  const resolveCompactionModel = async (clientForResolve: OpenCodeServerRuntimeClient): Promise<OpenCodeModelRef> => {
    if (selectedModel) return selectedModel;

    const config = await clientForResolve.globalConfigGet().catch(() => ({}));
    const configModelId = normalizeString((config as Record<string, unknown>).model);
    const parsedConfigModel = configModelId ? parseOpenCodeModelId(configModelId) : null;
    if (parsedConfigModel) return parsedConfigModel;

    const providers = await clientForResolve.providersList().catch(() => []);
    for (const providerInfo of providers) {
      const providerId = normalizeString(providerInfo.id);
      if (!providerId) continue;
      const models = asRecord(providerInfo.models);
      if (!models) continue;
      for (const [modelKey, modelValue] of Object.entries(models)) {
        const model = asRecord(modelValue);
        const modelID = normalizeString(model?.id) || modelKey;
        if (!isOpenCodeModelSelectable({ providerID: providerId, modelID, modelRecord: model })) continue;
        return {
          providerID: providerId,
          modelID: normalizeString(model?.id) || modelKey,
        };
      }
    }

    throw new Error('OpenCode server compactContext requires an active model');
  };

  type OpenCodeProviderInventory = Awaited<ReturnType<OpenCodeServerRuntimeClient['providersList']>>;
  type SessionModelEntry = NonNullable<NonNullable<Metadata['sessionModelsV1']>['availableModels']>[number];

  const observeModel = (
    inventoryClient: OpenCodeServerRuntimeClient,
    providerID: string,
    modelKey: string,
    rawModel: unknown,
  ) => {
    const model = asRecord(rawModel);
    const modelID = normalizeString(model?.id) || modelKey;
    if (!isOpenCodeModelSelectable({ providerID, modelID, modelRecord: model })) return null;
    const id = `${providerID}/${modelID}`;
    const contextWindowTokens = readContextWindowTokensFromModelRecord(model ?? {});
    // A missing limit does not supersede a concrete observation for the same model.
    if (contextWindowTokens !== undefined && !resetInFlight && client === inventoryClient) {
      contextWindowTokensByModelId.set(id, contextWindowTokens);
    }
    return { id, modelID, model };
  };

  const observeAvailableModels = (
    inventoryClient: OpenCodeServerRuntimeClient,
    providers: OpenCodeProviderInventory,
  ) => {
    const availableModels: NonNullable<ReturnType<typeof observeModel>>[] = [];
    // Observe the inventory before unrelated discovery waits.
    for (const providerInfo of providers) {
      const providerID = normalizeString(providerInfo.id);
      const models = asRecord(providerInfo.models);
      if (!providerID || !models) continue;
      for (const key of Object.keys(models).sort()) {
        const observed = observeModel(inventoryClient, providerID, key, models[key]);
        if (observed) availableModels.push(observed);
      }
    }
    return availableModels;
  };

  const findModelForProvider = (
    inventoryClient: OpenCodeServerRuntimeClient,
    providers: OpenCodeProviderInventory,
    providerID: string,
    modelID: string,
  ): OpenCodeModelRef | null => {
    const normalizedProviderId = normalizeString(providerID);
    const normalizedModelId = normalizeString(modelID);
    if (!normalizedProviderId || !normalizedModelId) return null;

    const providerInfo = providers.find((providerRecord) => normalizeString(providerRecord.id) === normalizedProviderId);
    const models = asRecord(providerInfo?.models);
    if (!models) {
      return isOpenCodeModelSelectable({ providerID: normalizedProviderId, modelID: normalizedModelId })
        ? { providerID: normalizedProviderId, modelID: normalizedModelId }
        : null;
    }

    const modelRecord = models[normalizedModelId]
      ?? Object.values(models).find((candidate) => normalizeString(asRecord(candidate)?.id) === normalizedModelId);
    if (!modelRecord) return null;
    const observed = observeModel(inventoryClient, normalizedProviderId, normalizedModelId, modelRecord);
    return observed ? { providerID: normalizedProviderId, modelID: observed.modelID } : null;
  };

  const validateQualifiedModelAgainstProviderInventory = async (
    model: OpenCodeModelRef,
  ): Promise<OpenCodeModelRef> => {
    const c = await ensureClient();
    let providers: OpenCodeProviderInventory;
    try {
      providers = await c.providersList();
    } catch {
      // Preserve OpenCode custom-model behavior when the provider inventory is unavailable. A
      // successful inventory response is authoritative; a transport/runtime failure is not.
      return model;
    }

    const providerInfo = providers.find(
      (providerRecord) => normalizeString(providerRecord.id) === model.providerID,
    );
    if (asRecord(providerInfo?.models)) {
      const inventoryMatch = findModelForProvider(
        c,
        providers,
        model.providerID,
        model.modelID,
      );
      if (inventoryMatch) return inventoryMatch;
    }

    const modelId = `${model.providerID}/${model.modelID}`;
    throw new ProviderPromptSubmissionRejectedBeforeEffectError(
      'provider_rejected_before_acceptance',
      new Error(`OpenCode model is not available from the current provider inventory: ${modelId}`),
    );
  };

  const resolveModelOverride = async (
    rawModelId: string,
    options: Readonly<{ validateQualifiedModel?: boolean }> = {},
  ): Promise<OpenCodeModelRef | null> => {
    const trimmed = rawModelId.trim();
    if (!trimmed) return null;

    const parsed = parseOpenCodeModelId(trimmed);
    if (parsed) {
      if (!isOpenCodeModelSelectable(parsed)) return null;
      return options.validateQualifiedModel === true
        ? await validateQualifiedModelAgainstProviderInventory(parsed)
        : parsed;
    }

    const c = await ensureClient();
    const [config, providers] = await Promise.all([
      c.globalConfigGet().catch(() => ({})),
      c.providersList().catch(() => []),
    ]);
    const defaultProviderId = resolveOpenCodeDefaultProviderIdFromModelId(
      normalizeString((config as Record<string, unknown>).model),
    );
    const defaultProviderMatch = defaultProviderId
      ? findModelForProvider(c, providers, defaultProviderId, trimmed)
      : null;
    if (defaultProviderMatch) return defaultProviderMatch;

    const matches = providers
      .map((providerInfo) => findModelForProvider(c, providers, providerInfo.id, trimmed))
      .filter((candidate): candidate is OpenCodeModelRef => candidate !== null);
    if (matches.length === 1) return matches[0];

    if (defaultProviderId) {
      return isOpenCodeModelSelectable({ providerID: defaultProviderId, modelID: trimmed })
        ? { providerID: defaultProviderId, modelID: trimmed }
        : null;
    }

    throw new Error(`Invalid OpenCode model id: ${rawModelId}`);
  };

  const resolvePromptModelOverride = async (meta: unknown): Promise<OpenCodeModelRef | undefined> => {
    const rawModelId = normalizeString(asRecord(meta)?.model).trim();
    if (rawModelId) {
      return (await resolveModelOverride(rawModelId, { validateQualifiedModel: true })) ?? undefined;
    }
    if (!selectedModel) return undefined;
    return selectedModelWasQualifiedOverride
      ? await validateQualifiedModelAgainstProviderInventory(selectedModel)
      : selectedModel;
  };

  const isPrePromptMessageId = (messageId: string): boolean => {
    if (!messageId) return false;
    return turnPrePromptMessageIdsAll?.has(messageId)
      ?? turnPreexistingMessageIds?.has(messageId)
      ?? false;
  };

  const isCurrentTurnObservationMessageId = (messageId: string): boolean => {
    if (!turnPromptActive || !messageId) return false;
    if (turnUserMessageId === messageId || turnUserMessageIds.has(messageId)) return false;
    if (isPrePromptMessageId(messageId)) return false;
    return turnLiveKnownAssistantMessageIds.has(messageId) || turnAssistantMessageIds.has(messageId);
  };

  const isExactCurrentTurnAssistantObservation = (info: Record<string, unknown>): boolean => {
    if (!turnPromptActive || !sessionId || (!turnUserMessageId && turnUserMessageIds.size === 0)) return false;
    if (normalizeString(info.sessionID) !== sessionId) return false;
    const projection = classifyOpenCodeMessageForProjection(info);
    const messageId = projection.messageId || normalizeString(info.id);
    if (projection.kind !== 'assistant_transcript' || !messageId || isPrePromptMessageId(messageId)) return false;
    const parentId = readNonBlankOpaqueIdentifier(info.parentID);
    if (!parentId) return false;
    return parentId === turnUserMessageId || turnUserMessageIds.has(parentId);
  };

  let scheduleAuthoritativeRequestInventoryRefresh: () => void = () => {};

  const attachSubscriptionIfNeeded = (c: OpenCodeServerRuntimeClient): void => {
    if (subscriptionAbort) return;
    const controller = new AbortController();
    subscriptionAbort = controller;
    let acceptedConnectionBoundarySeen = false;

    void c.subscribeGlobalEvents({
      sessionId,
      signal: controller.signal,
      onEvent: (evt, delivery: OpenCodeGlobalEventDelivery) => {
        const eventType = normalizeString(evt.payload.type);
        if (delivery.provenance === 'connection-boundary' && eventType !== 'server.connected') {
          return;
        }
        if (delivery.provenance === 'accepted-live') {
          const identity = readOpenCodeEventIdentity(eventType, evt.payload.properties);
          if (identity && identity.sessionId === sessionId
            && !isPrePromptMessageId(identity.messageId)
            && !hasOpenCodeInternalFlag(identity.record)) {
            params.session.sessionTurnLifecycle?.observeProviderTurnEvent();
          }
        }
        const isInitialConnectionBoundary = delivery.provenance === 'connection-boundary'
          && eventType === 'server.connected'
          && !acceptedConnectionBoundarySeen;
        if (delivery.provenance === 'connection-boundary' && eventType === 'server.connected') {
          acceptedConnectionBoundarySeen = true;
        }
        const eventSequence = nextProviderEventSequence + 1;
        nextProviderEventSequence = eventSequence;
        const processEvent = (): Promise<void> | void => {
          try {
            return handleEvent(evt, { reconcileTranscriptOnConnect: !isInitialConnectionBoundary });
          } catch (error) {
            logger.debug('[OpenCodeServer] Failed handling event (non-fatal)', error);
          }
        };

        const finalizeEvent = (): void => {
          completedProviderEventSequence = Math.max(completedProviderEventSequence, eventSequence);
          if (idleSignalSeen && turnPromptActive) {
            void maybeResolveTurnOnIdleSignal();
          }
        };

        const trackPendingEventWork = (work: Promise<void>): Promise<void> => {
          const tracked = Promise.resolve(work)
            .catch((error) => {
              logger.debug('[OpenCodeServer] Failed handling async event (non-fatal)', error);
            })
            .finally(() => {
              finalizeEvent();
              if (pendingEventWork === tracked) pendingEventWork = null;
            });
          pendingEventWork = tracked;
          return tracked;
        };

        if (pendingEventWork) {
          return trackPendingEventWork(
            pendingEventWork.then(async () => {
              await processEvent();
            }),
          );
        }

        const maybePendingWork = processEvent();
        if (!isPromiseLike(maybePendingWork)) {
          finalizeEvent();
          return maybePendingWork;
        }
        return trackPendingEventWork(Promise.resolve(maybePendingWork));
      },
    }).catch((error) => {
      if (controller.signal.aborted) return;
      logger.debug('[OpenCodeServer] Global event subscription failed (non-fatal)', error);
    });
  };

  let currentThinking = false;
  let providerObservedBusy = false;
  let pendingEventWork: Promise<void> | null = null;

  const supportsInFlightSteer = (): boolean => client?.supportsInFlightSteer() === true;

  const canSteerPrompt = (): boolean => Boolean(
    !resetInFlight
    && turnCancelInFlightCount === 0
    && sessionId
    && supportsInFlightSteer()
    && (turnInFlight ? (turnPromptActive && promptDispatchedForActiveTurn) : providerObservedBusy)
    && currentTurnInstanceToken !== null
    && !watchdogFired
    && !resolveOnIdleInFlight
    && !(
      idleSignalSeen
      && !foregroundToolTracker.hasActiveProviderWork()
      && (
        !idleSignalSeenViaControlPlane
        || statusPollBusySeen
        || turnActivitySeen
        || (turnTerminalAssistantEvidenceSeen && !turnRequiresPostToolAssistantCompletion)
      )
    )
    && !compactionInProgress
    && !activeManualCompaction
    && !turnPendingSteeredPromptTexts.some((entry) => entry.state === 'uncertain')
    && (uncertainExternalSteerTurnToken === null || uncertainExternalSteerTurnToken !== currentTurnInstanceToken)
    && turnAwaitingUserResponseCount === 0
    && (inFlightPermissionIds?.size ?? 0) === 0
    && (inFlightQuestionIds?.size ?? 0) === 0
    && (unconfirmedPermissionBlockerIds?.size ?? 0) === 0
    && (unconfirmedQuestionBlockerIds?.size ?? 0) === 0,
  );

  const stopActiveTurnPendingPump = (): void => {
    const controller = activeTurnPendingPumpController;
    if (!controller) return;
    activeTurnPendingPumpController = null;
    try {
      controller.abort('opencode-server:active-turn-no-longer-steerable');
    } catch {
      // ignore
    }
  };

  const startActiveTurnPendingPump = (): void => {
    if (!canSteerPrompt() || !params.pendingQueue?.pumpPendingWhileActive) return;
    if (activeTurnPendingPumpController) return;
    const pumpTurnToken = currentTurnInstanceToken;
    if (!pumpTurnToken) return;
    const controller = new AbortController();
    activeTurnPendingPumpController = controller;
    void params.pendingQueue.pumpPendingWhileActive({
      abortSignal: controller.signal,
      claimTurnToken: pumpTurnToken,
      shouldContinue: () => (
        canSteerPrompt()
        && currentTurnInstanceToken === pumpTurnToken
        && activeTurnPendingPumpController === controller
      ),
      logPrefix: '[OpenCodeServer]',
      reason: 'active-turn',
    }).catch((error) => {
      logger.warnFile('[OpenCodeServer] Active-turn pending pump stopped after non-fatal error', error);
    }).finally(() => {
      if (activeTurnPendingPumpController === controller) {
        activeTurnPendingPumpController = null;
      }
    });
  };

  const syncInFlightSteerState = (): void => {
    const supported = supportsInFlightSteer();
    const available = supported && canSteerPrompt();
    if (available) {
      startActiveTurnPendingPump();
    } else {
      stopActiveTurnPendingPump();
    }
    if (
      lastPublishedInFlightSteerState !== null
      && lastPublishedInFlightSteerState.supported === supported
      && lastPublishedInFlightSteerState.available === available
    ) {
      return;
    }
    lastPublishedInFlightSteerState = { supported, available };
    params.onInFlightSteerAvailabilityChange?.(available);
  };
  let nextProviderEventSequence = 0;
  let completedProviderEventSequence = 0;
  let pendingTurnToolForwardingWork = new Set<Promise<void>>();
  let activeKeepAliveTimer: ReturnType<typeof setInterval> | null = null;
  let activeKeepAliveOpen = false;

  const stopActiveKeepAliveTimer = (): void => {
    if (!activeKeepAliveTimer) return;
    clearInterval(activeKeepAliveTimer);
    activeKeepAliveTimer = null;
  };

  const startActiveKeepAliveTimer = (): void => {
    if (activeKeepAliveTimer) return;
    activeKeepAliveTimer = setInterval(() => {
      params.session.keepAlive(true, 'remote');
    }, activeKeepAliveIntervalMs);
    activeKeepAliveTimer.unref?.();
  };

  const markOpenCodeSessionActive = (): void => {
    startActiveKeepAliveTimer();
    if (activeKeepAliveOpen) return;
    activeKeepAliveOpen = true;
    params.session.keepAlive(true, 'remote');
  };

  const markOpenCodeSessionInactive = (): void => {
    stopActiveKeepAliveTimer();
    if (!activeKeepAliveOpen) return;
    activeKeepAliveOpen = false;
    params.session.keepAlive(false, 'remote');
  };

  const setThinking = (value: boolean) => {
    if (value === currentThinking) {
      if (value) {
        startActiveKeepAliveTimer();
      } else {
        markOpenCodeSessionInactive();
      }
      return;
    }
    currentThinking = value;
    if (value) {
      markOpenCodeSessionActive();
    } else {
      markOpenCodeSessionInactive();
    }
    params.onThinkingChange(value);
  };

  const openCodePrimarySessionHasActiveProviderWork = (): boolean =>
    foregroundToolTracker.hasActiveProviderWork() || compactionInProgress;

  const settleThinkingOnOpenCodeIdleSignal = (): void => {
    if (
      openCodePrimarySessionHasActiveProviderWork()
      || (Boolean(turnDeferred) && (!turnTerminalAssistantEvidenceSeen || turnRequiresPostToolAssistantCompletion))
    ) {
      markOpenCodeSessionActive();
      return;
    }
    setThinking(false);
  };

  const settleThinkingAfterProviderWorkUpdate = (): void => {
    if (openCodePrimarySessionHasActiveProviderWork()) {
      markOpenCodeSessionActive();
      return;
    }
    if (turnPromptActive) {
      if (idleSignalSeen && turnTerminalAssistantEvidenceSeen && !turnRequiresPostToolAssistantCompletion) {
        setThinking(false);
      }
      return;
    }
    setThinking(false);
  };

  const clearSteerSubmissionIdlePauseTimer = (): void => {
    if (!steerSubmissionIdlePauseTimer) return;
    clearTimeout(steerSubmissionIdlePauseTimer);
    steerSubmissionIdlePauseTimer = null;
  };

  const clearIdleWithoutTerminalAssistantTimer = (): void => {
    clearSteerSubmissionIdlePauseTimer();
    if (!idleWithoutTerminalAssistantTimer) return;
    clearTimeout(idleWithoutTerminalAssistantTimer);
    idleWithoutTerminalAssistantTimer = null;
  };

  const resetTurnEventState = () => {
    stopActiveTurnPendingPump();
    clearIdleWithoutTerminalAssistantTimer();
    pendingTurnToolForwardingWork = new Set<Promise<void>>();
    clearStreamWriters();
    turnStreamKey = null;
    turnPromptActive = false;
    promptDispatchedForActiveTurn = false;
    turnActivitySeen = false;
    turnLastActivityAtMs = 0;
    watchdogFired = false;
    turnUserMessageId = null;
    turnPromptLocalId = null;
    turnPromptTextForBackfill = '';
    turnPromptEffectiveTextForBackfill = '';
    turnPrePromptMessageIdsAll = null;
    turnPreexistingMessageIds = null;
    turnUserMessageIds.clear();
    turnSteeredUserMessageIds.clear();
    turnCompletedAssistantParentIds.clear();
    turnPendingSteeredPromptTexts = [];
    liveConfirmedUserTextByMessageId.clear();
    pendingUnconfirmedLivePartTextByMessageId.clear();
    confirmedSteerFloor = null;
    latestSteerPendingTextEntry = null;
    turnTerminalAssistantIdsBeforeLatestSteer.clear();
    turnPreSteerUserMessageIds.clear();
    deferredPreSteerTerminalAssistantInfos.clear();
    turnSteerAwaitingResponse = false;
    turnSteerOutcomeUncertain = false;
    latestSteerHadCallerMessageId = false;
    steerSubmissionInFlightCount = 0;
    steerSubmissionPendingSinceMs = null;
    clearSteerSubmissionIdlePauseTimer();
    steerPromptSubmissionChain = Promise.resolve();
    turnControlPlanePollEpoch += 1;
    if (!providerObservedBusy) {
      currentTurnInstanceToken = null;
      uncertainExternalSteerTurnToken = null;
    }
    latestSteeredUserMessageId = null;
    turnAssistantMessageIds.clear();
    turnStreamedAssistantMessageIds.clear();
    turnLiveKnownAssistantMessageIds.clear();
    turnLiveKnownToolCallKeys.clear();
    turnAssistantTranscriptActivitySeen = false;
    turnTerminalAssistantEvidenceSeen = false;
    turnRequiresPostToolAssistantCompletion = false;
    idleSignalSeen = false;
    idleSignalSeenViaControlPlane = false;
    turnInterruptedByProviderOutcome = false;
    statusPollBusySeen = false;
    resolveOnIdleInFlight = false;
    resolveOnIdleEpoch += 1;
    rerunMaybeResolveOnIdleAfterCurrent = false;
    turnAwaitingUserResponseCount = 0;
    turnAwaitingUserResponseEpoch += 1;
    compactionInProgress = false;
    retryBackoffUntilMs = null;
    firstGenericRetryAtMs = null;
    genericRetryNoticeSentForTurn = false;
    pendingTaskChildSessionDiscoveryCallKeys.clear();
    // Native child sessions belong to the runtime, not the parent foreground turn.
    // Preserve their projection/dedupe state across completion, cancellation and new turns.
    const clearForegroundEntries = (entries: Map<string, unknown> | Set<string>): void => {
      for (const key of entries.keys()) {
        if (![...sidechainIdByRemoteSessionId.keys()].some((id) => key.startsWith(`${id}:`))) entries.delete(key);
      }
    };
    clearForegroundEntries(accumulatedTextByPartKey);
    clearForegroundEntries(pendingInlinePartSnapshotsByMessagePartKey);
    clearForegroundEntries(partTypeByPartKey);
    clearForegroundEntries(suppressedLivePartKeys);
    clearForegroundEntries(liveMessageProjectionByKey);
    clearForegroundEntries(toolCallForwardingByCallKey);
    clearForegroundEntries(toolResultSentByCallId);
    if (turnControlAbort) {
      try {
        turnControlAbort.abort();
      } catch {
        // ignore
      }
    }
    turnControlAbort = null;
    handledPermissionIds = null;
    handledQuestionIds = null;
    inFlightPermissionIds = null;
    inFlightQuestionIds = null;
    unconfirmedPermissionBlockerIds = null;
    unconfirmedQuestionBlockerIds = null;
    parentRequestEpoch += 1;
    if (!hasPendingRequestReplyRecovery()) {
      clearRequestReplyRecoveryTimer();
      authoritativeRequestInventoryRefreshInFlight = null;
      authoritativeRequestInventoryRefreshRerunRequested = false;
    }
    pendingQuestionRepliesByKey = retainActiveNativeChildEntries(pendingQuestionRepliesByKey);
    pendingPermissionRepliesByKey = retainActiveNativeChildEntries(pendingPermissionRepliesByKey);
    approvedPermissionRequestMetaByKey = retainActiveNativeChildEntries(approvedPermissionRequestMetaByKey);
    for (const map of [unconfirmedPermissionAttemptGenByKey, unconfirmedQuestionAttemptGenByKey]) {
      for (const key of Array.from(map.keys())) {
        if (![...sidechainIdByRemoteSessionId.keys()].some((id) => key.startsWith(`${id}\u0000`))) {
          map.delete(key);
        }
      }
    }
    activeLifecycleMarkerId = null;
  };

  const armSessionAbortErrorSuppression = (targetSessionId: string): number => {
    abortSuppressionGeneration += 1;
    suppressSessionErrorAbortNotificationForSessionId = targetSessionId;
    return abortSuppressionGeneration;
  };

  const clearSessionAbortErrorSuppression = (targetSessionId: string, generation: number): void => {
    if (
      abortSuppressionGeneration === generation
      && suppressSessionErrorAbortNotificationForSessionId === targetSessionId
    ) {
      suppressSessionErrorAbortNotificationForSessionId = null;
    }
  };

  const armConfirmedInterruptErrorSuppression = (targetSessionId: string): number => {
    confirmedInterruptSuppressionGeneration += 1;
    confirmedInterruptInFlightForSessionId = targetSessionId;
    return confirmedInterruptSuppressionGeneration;
  };

  const clearConfirmedInterruptErrorSuppression = (targetSessionId: string, generation: number): void => {
    if (
      confirmedInterruptSuppressionGeneration === generation
      && confirmedInterruptInFlightForSessionId === targetSessionId
    ) {
      confirmedInterruptInFlightForSessionId = null;
    }
  };

  const abortOpenCodeSessionAfterFailedTurn = (targetSessionId: string): void => {
    const generation = armSessionAbortErrorSuppression(targetSessionId);
    const runAbort = (async () => {
      const c = await ensureClient();
      const abortPromise = c.sessionAbort({ sessionId: targetSessionId });
      const outcome = await Promise.race([
        abortPromise.then(() => 'done' as const),
        new Promise<'timeout'>((resolve) => {
          const timer = setTimeout(() => resolve('timeout'), abortTimeoutMs);
          timer.unref?.();
        }),
      ]).catch(() => 'done' as const);
      if (outcome === 'timeout') {
        void abortPromise.catch(() => {});
      }
    })();
    void runAbort
      .catch((error) => {
        logger.debug('[OpenCodeServer] OpenCode session abort after failed turn failed (non-fatal)', {
          sessionId: targetSessionId,
          error,
        });
      })
      .finally(() => {
        clearSessionAbortErrorSuppression(targetSessionId, generation);
      });
  };

  const markTurnActivity = (): void => {
    clearIdleWithoutTerminalAssistantTimer();
    turnActivitySeen = true;
    turnControlPlanePollEpoch += 1;
    turnLastActivityAtMs = Date.now();
    retryBackoffUntilMs = null;
    firstGenericRetryAtMs = null;
  };

  const sleepUntilAbort = async (signal: AbortSignal, delayMs: number): Promise<void> => {
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        cleanup();
        clearTimeout(timer);
        resolve();
      };
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, delayMs);
      timer.unref?.();
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  };

  const fireTurnDeadlockGuard = (input?: {
    error?: Error;
    cause?: 'stream_error' | 'status_error';
    interruptedReason?: string;
    diagnostics?: string;
  }): void => {
    if (watchdogFired || !turnDeferred || !turnPromptActive) return;
    watchdogFired = true;
    const diagnostics = input?.diagnostics ? ` (${input.diagnostics})` : '';
    const error = input?.error ?? new Error(`OpenCode turn timed out after ${turnInactivityTimeoutMs}ms without provider progress${diagnostics}`);
    const cause = input?.cause ?? 'stream_error';
    const interruptedReason = input?.interruptedReason ?? 'turn_deadlock_guard';
    if (sessionId) abortOpenCodeSessionAfterFailedTurn(sessionId);
    try {
      turnControlAbort?.abort();
    } catch {
      // ignore
    }
    setThinking(false);
    void flushAndClearStreamWriters({ reason: 'abort', interruptedReason });
    surfaceOpenCodeRuntimeFailure(cause, error);
    rejectTurn(error);
  };

  type FinalTurnLivenessProbeResult = {
    active: boolean;
    diagnostics: string;
  };

  const refreshActivityFromFinalTurnLivenessProbe = (): void => {
    markTurnActivity();
    markOpenCodeSessionActive();
  };

  const buildFinalTurnLivenessProbeDiagnostics = (input: {
    status: string;
    statusError?: string;
    providerWork: boolean;
    userWaits: number;
    toolForwarding: number;
    taskDiscovery: number;
    taskImports: number;
    compaction: boolean;
  }): string => {
    const parts = [
      `final liveness probe: status=${input.status}`,
      `providerWork=${input.providerWork ? 'yes' : 'no'}`,
      `userWaits=${input.userWaits}`,
      `toolForwarding=${input.toolForwarding}`,
      `taskDiscovery=${input.taskDiscovery}`,
      `taskImports=${input.taskImports}`,
      `compaction=${input.compaction ? 'yes' : 'no'}`,
    ];
    if (input.statusError) parts.push(`statusError=${input.statusError}`);
    return parts.join(', ');
  };

  const probeFinalTurnLivenessBeforeDeadlockAbort = async (
    signal?: AbortSignal,
  ): Promise<FinalTurnLivenessProbeResult> => {
    // Generation-aware: orphaned work from a replaced managed server must not early-exit the probe.
    const providerWork = hasLiveProviderWorkForCurrentGeneration();
    const userWaits = turnAwaitingUserResponseCount;
    const toolForwarding = pendingTurnToolForwardingWork.size;
    const taskDiscovery = pendingTaskChildSessionDiscoveryCallKeys.size;
    const taskImports = pendingTaskSidechainImportsBySidechainId.size;
    const compaction = compactionInProgress || Boolean(activeManualCompaction);

    if (providerWork || userWaits > 0 || toolForwarding > 0 || taskDiscovery > 0 || taskImports > 0 || compaction) {
      refreshActivityFromFinalTurnLivenessProbe();
      return {
        active: true,
        diagnostics: buildFinalTurnLivenessProbeDiagnostics({
          status: 'not_checked_local_activity',
          providerWork,
          userWaits,
          toolForwarding,
          taskDiscovery,
          taskImports,
          compaction,
        }),
      };
    }

    let status = 'not_checked';
    let statusError: string | undefined;
    if (sessionId) {
      const expectedSessionId = sessionId;
      const expectedTurnDeferred = turnDeferred;
      const expectedTurnToken = currentTurnInstanceToken;
      const hadIdleBeforeProbe = idleSignalSeen;
      const pollEpochBeforeProbe = turnControlPlanePollEpoch;
      const isProbeStillCurrent = (): boolean => Boolean(
        !signal?.aborted
        && turnCancelInFlightCount === 0
        && sessionId === expectedSessionId
        && turnDeferred === expectedTurnDeferred
        && currentTurnInstanceToken === expectedTurnToken,
      );
      try {
        const clientOutcome = await raceWithAbortSignal(ensureClient(), signal);
        if (clientOutcome.aborted || !isProbeStillCurrent()) {
          return {
            active: false,
            diagnostics: buildFinalTurnLivenessProbeDiagnostics({
              status: 'stale_turn',
              providerWork,
              userWaits,
              toolForwarding,
              taskDiscovery,
              taskImports,
              compaction,
            }),
          };
        }
        const c = clientOutcome.value;
        const statusesOutcome = await raceWithAbortSignal(c.sessionStatusList(), signal);
        if (statusesOutcome.aborted || !isProbeStillCurrent()) {
          return {
            active: false,
            diagnostics: buildFinalTurnLivenessProbeDiagnostics({
              status: 'stale_turn',
              providerWork,
              userWaits,
              toolForwarding,
              taskDiscovery,
              taskImports,
              compaction,
            }),
          };
        }
        const statuses = statusesOutcome.value;
        const probeSupersededByProgress = (
          turnControlPlanePollEpoch !== pollEpochBeforeProbe
          || (idleSignalSeen && !hadIdleBeforeProbe)
          || resolveOnIdleInFlight
        );
        if (probeSupersededByProgress) {
          return {
            active: true,
            diagnostics: buildFinalTurnLivenessProbeDiagnostics({
              status: 'superseded_by_progress',
              providerWork,
              userWaits,
              toolForwarding,
              taskDiscovery,
              taskImports,
              compaction,
            }),
          };
        }
        const map = statuses && typeof statuses === 'object' && !Array.isArray(statuses)
          ? (statuses as Record<string, unknown>)
          : null;
        const rec = map ? map[expectedSessionId] : null;
        const statusType = normalizeString(asRecord(rec)?.type);
        status = statusType || (rec == null ? 'missing' : 'unknown');
        if (statusType === 'idle' || (map && rec == null)) {
          providerObservedBusy = false;
          if (!turnInFlight) {
            currentTurnInstanceToken = null;
            uncertainExternalSteerTurnToken = null;
          }
          syncInFlightSteerState();
        }
        if (statusType === 'busy') {
          providerObservedBusy = true;
          currentTurnInstanceToken ??= {};
          statusPollBusySeen = true;
          clearIdleSignalState();
          clearIdleWithoutTerminalAssistantTimer();
          refreshActivityFromFinalTurnLivenessProbe();
          syncInFlightSteerState();
          return {
            active: true,
            diagnostics: buildFinalTurnLivenessProbeDiagnostics({
              status,
              providerWork,
              userWaits,
              toolForwarding,
              taskDiscovery,
              taskImports,
              compaction,
            }),
          };
        }
        if (statusType === 'retry' && rec && typeof rec === 'object' && !Array.isArray(rec)) {
          failActiveTurnOnRetryStatus(rec as Record<string, unknown>);
          return {
            active: true,
            diagnostics: buildFinalTurnLivenessProbeDiagnostics({
              status,
              providerWork,
              userWaits,
              toolForwarding,
              taskDiscovery,
              taskImports,
              compaction,
            }),
          };
        }
      } catch (error) {
        status = 'error';
        statusError = extractOpenCodeErrorText(error) ?? String(error);
      }
    }

    return {
      active: false,
      diagnostics: buildFinalTurnLivenessProbeDiagnostics({
        status,
        statusError,
        providerWork,
        userWaits,
        toolForwarding,
        taskDiscovery,
        taskImports,
        compaction,
      }),
    };
  };

  const runTurnDeadlockGuard = async (signal: AbortSignal): Promise<void> => {
    const checkEveryMs = Math.max(250, Math.min(1_000, Math.floor(turnInactivityTimeoutMs / 4)));
    while (!signal.aborted) {
      await sleepUntilAbort(signal, checkEveryMs);
      if (signal.aborted) return;
      if (!turnDeferred || !turnPromptActive || watchdogFired || turnCancelInFlightCount > 0) continue;

      const nowMs = Date.now();
      // Generation-aware: only work backed by the current managed-server generation keeps the turn
      // alive. Orphaned work from a replaced server must not refresh the clock forever (F4 wedge).
      if (
        hasLiveProviderWorkForCurrentGeneration()
        || turnAwaitingUserResponseCount > 0
        || compactionInProgress
        || activeManualCompaction
      ) {
        turnLastActivityAtMs = nowMs;
        continue;
      }

      if (firstGenericRetryAtMs !== null) {
        if (nowMs - firstGenericRetryAtMs > retryMaxWaitMs) {
          fireTurnDeadlockGuard({
            error: new Error(`OpenCode retry did not recover within ${retryMaxWaitMs}ms`),
            cause: 'status_error',
            interruptedReason: 'retry_timeout',
          });
          continue;
        }
      }

      if (retryBackoffUntilMs !== null && nowMs < retryBackoffUntilMs) {
        turnLastActivityAtMs = nowMs;
        continue;
      }
      if (retryBackoffUntilMs !== null) {
        retryBackoffUntilMs = null;
      }

      if (nowMs - turnLastActivityAtMs >= turnInactivityTimeoutMs) {
        const finalLiveness = await probeFinalTurnLivenessBeforeDeadlockAbort(signal);
        if (signal.aborted || !turnDeferred || !turnPromptActive || watchdogFired || turnCancelInFlightCount > 0) continue;
        if (finalLiveness.active) continue;
        fireTurnDeadlockGuard({ diagnostics: finalLiveness.diagnostics });
      }
    }
  };

  const beginFreshTurnChangeCollection = (): void => {
    turnChangeCollectorEpoch += 1;
    turnChangeCollector.beginTurn();
    turnStartSeqInclusive = params.session.getLastObservedMessageSeq?.() ?? 0;
  };

  const resolveTurn = (options?: Readonly<{ preserveProviderWork?: boolean }>) => {
    if (!turnDeferred) return;
    const d = turnDeferred;
    turnDeferred = null;
    turnInFlight = false;
    promptDispatchedForActiveTurn = false;
    if (!options?.preserveProviderWork) {
      providerObservedBusy = false;
      currentTurnInstanceToken = null;
      resetTurnEventState();
      beginFreshTurnChangeCollection();
    }
    syncInFlightSteerState();
    d.resolve();
  };

  const rejectTurn = (error: unknown) => {
    if (!turnDeferred) return;
    const d = turnDeferred;
    turnDeferred = null;
    turnInFlight = false;
    promptDispatchedForActiveTurn = false;
    providerObservedBusy = false;
    currentTurnInstanceToken = null;
    // Turns can be rejected from background callbacks; attach a handler to avoid unhandledRejection warnings.
    void d.promise.catch(() => undefined);
    resetTurnEventState();
    beginFreshTurnChangeCollection();
    syncInFlightSteerState();
    d.reject(error);
  };

  const failActiveTurnOnRetryStatus = (statusRec: Record<string, unknown>): void => {
    if (!turnDeferred || !turnPromptActive) return;
    const error = buildOpenCodeRetryStatusError(statusRec);
    if (error.name === 'OpenCodeRetryStatusError') {
      const nextRetryAtMs = normalizeNonNegativeInteger(statusRec.next);
      retryBackoffUntilMs = nextRetryAtMs;
      firstGenericRetryAtMs ??= Date.now();
      if (!genericRetryNoticeSentForTurn) {
        genericRetryNoticeSentForTurn = true;
        params.session.sendAgentMessage(provider, {
          type: 'message',
          message: 'OpenCode hit a transient provider error and is retrying.',
        });
      }
      return;
    }
    if (sessionId) abortOpenCodeSessionAfterFailedTurn(sessionId);
    setThinking(false);
    void flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'session_error' });
    surfaceOpenCodeRuntimeFailure('status_error', error);
    rejectTurn(error);
  };

  const collectNativeTurnDiffBestEffort = async (expectedOwnership?: Readonly<{
    sessionId: string | null;
    turnDeferred: Deferred<void> | null;
    turnToken: object | null;
    collectorEpoch: number;
  }>): Promise<void> => {
    if (!sessionId) return;
    if (!turnUserMessageId) return;
    const expectedSessionId = expectedOwnership ? expectedOwnership.sessionId : sessionId;
    const expectedTurnDeferred = expectedOwnership ? expectedOwnership.turnDeferred : turnDeferred;
    const expectedTurnToken = expectedOwnership ? expectedOwnership.turnToken : currentTurnInstanceToken;
    const expectedCollectorEpoch = expectedOwnership ? expectedOwnership.collectorEpoch : turnChangeCollectorEpoch;
    const isDiffOwnershipStillValid = (): boolean => Boolean(
      turnCancelInFlightCount === 0
      && sessionId === expectedSessionId
      && turnChangeCollectorEpoch === expectedCollectorEpoch
      && turnDeferred === expectedTurnDeferred
      && currentTurnInstanceToken === expectedTurnToken,
    );
    const messageId = turnUserMessageId;
    const c = await ensureClient();
    if (!isDiffOwnershipStillValid()) return;
    const diffOutcome = await raceWithTimeout(c.sessionDiff({ sessionId: expectedSessionId!, messageId }), nativeSessionDiffTimeoutMs);
    if (!isDiffOwnershipStillValid()) return;
    if (diffOutcome.type === 'timeout') {
      logger.debug('[OpenCodeServer] Native session diff timed out (non-fatal)', {
        sessionId: expectedSessionId,
        messageId,
        timeoutMs: nativeSessionDiffTimeoutMs,
      });
      return;
    }
    if (diffOutcome.type === 'rejected') {
      logger.debug('[OpenCodeServer] Native session diff failed (non-fatal)', {
        sessionId: expectedSessionId,
        messageId,
        error: diffOutcome.error,
      });
      return;
    }
    const raw = diffOutcome.value;
    const payload = extractOpenCodeSessionDiffPayload(raw);
    if (!isDiffOwnershipStillValid()) return;
    if (payload.unifiedDiffs.length > 0) {
      turnChangeCollector.observeUnifiedDiffSnapshot({
        unifiedDiff: payload.unifiedDiffs.join('\n'),
        source: 'provider_native',
        confidence: 'exact',
      });
      return;
    }
    for (const diff of payload.textDiffs) {
      turnChangeCollector.observeTextDiff({
        filePath: diff.filePath,
        oldText: diff.oldText,
        newText: diff.newText,
        source: 'provider_native',
        confidence: 'exact',
      });
    }
  };

  const emitTurnDiffToolIfPresent = async (): Promise<void> => {
    const endSeqInclusive = params.session.getLastObservedMessageSeq?.() ?? turnStartSeqInclusive;
    const turnChangeSet = turnChangeCollector.flushTurn({
      sessionId: params.session.sessionId,
      turnId: turnUserMessageId ?? `opencode-server-turn-${randomUUID()}`,
      seqRange: {
        startSeqInclusive: turnStartSeqInclusive,
        endSeqInclusive: Math.max(turnStartSeqInclusive, endSeqInclusive),
      },
      status: 'completed',
    });
    if (!turnChangeSet) return;
    emitCanonicalTurnDiffTool({
      turnChangeSet,
      protocol: 'acp',
      rawToolName: 'OpenCodeDiff',
      sendToolCall: ({ toolName, input, callId }) => {
        const resolvedCallId = callId ?? randomUUID();
        params.session.sendAgentMessage(
          provider,
          { type: 'tool-call', callId: resolvedCallId, name: toolName, input, id: randomUUID() },
        );
        return resolvedCallId;
      },
      sendToolResult: ({ callId, output }) => {
        params.session.sendAgentMessage(
          provider,
          { type: 'tool-result', callId, output, id: randomUUID() },
        );
      },
    });
  };

  const { pollSleepMs, turnActivePollSleepMs } = resolveOpenCodeServerControlPollIntervals(env);

  const turnPreexistingSnapshotLimit = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_TURN_PREEXISTING_SNAPSHOT_LIMIT ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 200;
    return Math.max(10, Math.min(2_000, configured));
  })();

  const abortTimeoutMs = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_ABORT_TIMEOUT_MS ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 2_500;
    // Keep abort responsive but allow slow local servers a moment to drain.
    return Math.max(25, Math.min(30_000, configured));
  })();

  const nativeSessionDiffTimeoutMs = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_SESSION_DIFF_TIMEOUT_MS ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 2_500;
    return Math.max(25, Math.min(30_000, configured));
  })();

  const idlePendingToolForwardingTimeoutMs = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_IDLE_PENDING_TOOL_FORWARDING_TIMEOUT_MS ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 2_500;
    return Math.max(25, Math.min(30_000, configured));
  })();

  const turnInactivityTimeoutMs = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_TURN_INACTIVITY_TIMEOUT_MS ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 240_000;
    return Math.max(10_000, Math.min(1_800_000, configured));
  })();

  const retryMaxWaitMs = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_RETRY_MAX_WAIT_MS ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 600_000;
    return Math.max(60_000, Math.min(3_600_000, configured));
  })();

  const statusPollEnabled = (() => {
    const raw = normalizeEnvVar(env.HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED);
    if (!raw) return true;
    if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false;
    return true;
  })();

  const activeKeepAliveIntervalMs = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_ACTIVE_KEEPALIVE_INTERVAL_MS ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 60_000;
    return Math.max(25, Math.min(300_000, configured));
  })();

  const idleWithoutTerminalAssistantTimeoutMs = (() => {
    const raw = Number.parseInt(String(env.HAPPIER_OPENCODE_SERVER_IDLE_WITHOUT_TERMINAL_ASSISTANT_TIMEOUT_MS ?? ''), 10);
    const configured = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 15_000;
    return Math.max(25, Math.min(300_000, configured));
  })();

  const steerSubmissionIdlePauseBudgetMs = Math.min(
    resolveOpenCodeServerHttpTimeoutMs(env),
    turnInactivityTimeoutMs,
  );

  const shouldTreatMessageIdAsTurnActivity = (messageID: string): boolean => {
    if (!turnPromptActive) return false;
    if (!messageID) return false;
    if (turnAssistantMessageIds.has(messageID)) return true;
    if (turnUserMessageIds.has(messageID)) return false;
    if (turnUserMessageId && messageID === turnUserMessageId) return false;
    if (isPrePromptMessageId(messageID)) return false;
    return true;
  };

  const shouldTreatInlineSnapshotMessageIdAsTurnActivity = (messageID: string): boolean => {
    return shouldTreatMessageIdAsTurnActivity(messageID);
  };

  const noteUserMessageIdForActiveTurn = (messageID: string): void => {
    if (!turnPromptActive) return;
    if (!messageID) return;
    if (isPrePromptMessageId(messageID) && messageID !== turnUserMessageId) return;
    turnUserMessageIds.add(messageID);
    observedRemoteTextMessageIds.add(messageID);
    if (latestSteeredUserMessageId && messageID === latestSteeredUserMessageId) {
      turnSteerOutcomeUncertain = false;
    }
  };

  const matchesInitialPromptTextForActiveTurn = (normalizedText: string): boolean => {
    if (!normalizedText) return false;
    const rawPrompt = turnPromptTextForBackfill.trim();
    const effectivePrompt = turnPromptEffectiveTextForBackfill.trim();
    return normalizedText === rawPrompt || (effectivePrompt.length > 0 && normalizedText === effectivePrompt);
  };

  const inlineTextMatchesCurrentPromptForActiveTurn = (text: string): boolean => {
    if (!turnPromptActive) return false;
    const normalized = text.trim();
    if (!normalized) return false;
    if (turnPendingSteeredPromptTexts.some((entry) => entry.text === normalized)) {
      return true;
    }
    if (turnUserMessageId) return false;
    return matchesInitialPromptTextForActiveTurn(normalized);
  };

  const matchPendingSteeredPromptTextEntry = (
    messageId: string,
    rawText: string,
    currentUserMessageId: string | null,
    allowedParentUserIds?: Set<string>,
  ): boolean => {
    if (
      !messageId
      || turnPendingSteeredPromptTexts.length === 0
      || isPrePromptMessageId(messageId)
      || messageId === currentUserMessageId
      || turnSteeredUserMessageIds.has(messageId)
    ) {
      return false;
    }
    const normalizedText = rawText.trim();
    if (!normalizedText) return false;
    const isPreSteerUser = turnPreSteerUserMessageIds.has(messageId);
    const canMatchEntry = (entry: PendingSteeredPromptTextEntry): boolean => (
      entry.text === normalizedText
      && !entry.preSteerUserMessageIds.has(messageId)
      && !(entry === latestSteerPendingTextEntry && isPreSteerUser)
      && !(entry === confirmedSteerFloor?.pendingTextEntry && confirmedSteerFloor.preSteerUserMessageIds.has(messageId))
    );
    if (turnPendingSteeredPromptTexts.some((entry) => entry.state === 'in_flight' && canMatchEntry(entry))) {
      // Defer matching while an in-flight steer could still own this user message; wait until
      // the in-flight submission settles into confirmed, uncertain, or 4xx rollback.
      return false;
    }
    // Strict FIFO matching: because `canSteerPrompt()` closes further steers whenever an
    // unidentified steer becomes uncertain, an uncertain entry can never precede a newer
    // confirmed entry with identical text.
    const matchIdx = turnPendingSteeredPromptTexts.findIndex((entry) => canMatchEntry(entry));
    if (matchIdx < 0) return false;
    const [matchedEntry] = turnPendingSteeredPromptTexts.splice(matchIdx, 1);
    if (matchedEntry) {
      matchedEntry.matchedUserMessageId = messageId;
    }
    allowedParentUserIds?.add(messageId);
    turnUserMessageIds.add(messageId);
    turnSteeredUserMessageIds.add(messageId);
    observedRemoteTextMessageIds.add(messageId);
    if (
      matchedEntry
      && confirmedSteerFloor
      && confirmedSteerFloor.userMessageId === null
      && confirmedSteerFloor.pendingTextEntry === matchedEntry
    ) {
      confirmedSteerFloor.userMessageId = messageId;
      confirmedSteerFloor.pendingTextEntry = null;
    }
    if (
      matchedEntry
      && !latestSteerHadCallerMessageId
      && latestSteerPendingTextEntry === matchedEntry
    ) {
      latestSteeredUserMessageId = messageId;
      latestSteerPendingTextEntry = null;
      turnSteerOutcomeUncertain = false;
    }
    if (matchedEntry?.state === 'uncertain') {
      syncInFlightSteerState();
    }
    return true;
  };

  const reconcileLiveObservedUserMessagesAgainstPendingSteers = (): void => {
    if (!turnPromptActive || turnPendingSteeredPromptTexts.length === 0 || liveConfirmedUserTextByMessageId.size === 0) {
      return;
    }
    const currentUserMessageId = readNonBlankOpaqueIdentifier(turnUserMessageId);
    for (const [messageId, text] of [...liveConfirmedUserTextByMessageId.entries()]) {
      if (turnSteeredUserMessageIds.has(messageId) || isPrePromptMessageId(messageId) || messageId === currentUserMessageId) {
        liveConfirmedUserTextByMessageId.delete(messageId);
        continue;
      }
      const normalized = text.trim();
      if (!currentUserMessageId && matchesInitialPromptTextForActiveTurn(normalized)) {
        // Leave identical-text initial-prompt vs steer ordering to authoritative history reconciliation.
        continue;
      }
      if (matchPendingSteeredPromptTextEntry(messageId, text, currentUserMessageId)) {
        liveConfirmedUserTextByMessageId.delete(messageId);
      }
    }
  };

  const noteAssistantMessageIdForActiveTurn = (messageID: string): void => {
    if (!turnPromptActive) return;
    if (!messageID) return;
    if (turnStreamedAssistantMessageIds.has(messageID)) return;
    if (isPrePromptMessageId(messageID) && messageID !== turnUserMessageId) return;
    turnAssistantMessageIds.add(messageID);
    turnLiveKnownAssistantMessageIds.add(messageID);
  };

  const abortTurnFailClosedDueToPermissionProtocolError = (error: unknown) => {
    if (!turnDeferred) return;
    if (!turnPromptActive) return;

    setThinking(false);
    void flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'permission_protocol_error' }).finally(() => {
      surfaceOpenCodeRuntimeFailure('permission_blocked', error);
    });
    rejectTurn(error ?? new Error('OpenCode permission request could not be validated'));
  };

  const pollIdleStatusFromControlPlaneBestEffort = async (signal?: AbortSignal): Promise<void> => {
    if (!statusPollEnabled) return;
    if (signal?.aborted || turnCancelInFlightCount > 0) return;
    if (!sessionId) return;
    if (!turnPromptActive) return;
    if (idleSignalSeen) return;
    const expectedSessionId = sessionId;
    const expectedTurnDeferred = turnDeferred;
    const expectedTurnToken = currentTurnInstanceToken;
    const pollEpochBeforeRequest = turnControlPlanePollEpoch;
    const hadBusyOrActivityBeforePoll = statusPollBusySeen || turnActivitySeen;
    const isPollStillCurrent = (): boolean => Boolean(
      !signal?.aborted
      && turnCancelInFlightCount === 0
      && turnAwaitingUserResponseCount === 0
      && (inFlightPermissionIds?.size ?? 0) === 0
      && (inFlightQuestionIds?.size ?? 0) === 0
      && sessionId === expectedSessionId
      && turnDeferred === expectedTurnDeferred
      && currentTurnInstanceToken === expectedTurnToken
      && turnPromptActive,
    );
    if (!isPollStillCurrent()) return;
    const clientOutcome = await raceWithAbortSignal(ensureClient(), signal);
    if (clientOutcome.aborted || !isPollStillCurrent()) return;
    const c = clientOutcome.value;
    let statuses: unknown;
    try {
      const statusesOutcome = await raceWithAbortSignal(c.sessionStatusList(), signal);
      if (statusesOutcome.aborted || !isPollStillCurrent()) return;
      statuses = statusesOutcome.value;
    } catch (error) {
      logger.debug('[OpenCodeServer] best-effort status fallback failed; waiting for SSE or the inactivity guard', {
        sessionId: expectedSessionId,
        error,
      });
      return;
    }
    if (!isPollStillCurrent()) return;
    const map = statuses && typeof statuses === 'object' && !Array.isArray(statuses) ? (statuses as any as Record<string, unknown>) : null;
    const rec = map ? map[expectedSessionId] : null;
    const statusType = normalizeString(asRecord(rec)?.type);

    // OpenCode (>= 1.2.17) only returns *busy* sessions from /session/status. When the session becomes idle
    // it is omitted from the response map, so interpret "missing entry" as idle once we have evidence
    // that the turn had activity (or we observed it as busy at least once) before this poll started.
    const missingImpliesIdle = rec == null && hadBusyOrActivityBeforePoll;
    if (statusType === 'busy') {
      if (idleSignalSeen) return;
      providerObservedBusy = true;
      currentTurnInstanceToken ??= {};
      statusPollBusySeen = true;
      turnControlPlanePollEpoch += 1;
      idleSignalSeen = false;
      idleSignalSeenViaControlPlane = false;
      turnInterruptedByProviderOutcome = false;
      clearIdleWithoutTerminalAssistantTimer();
      markOpenCodeSessionActive();
      syncInFlightSteerState();
      return;
    }
    if (statusType === 'retry' && rec && typeof rec === 'object' && !Array.isArray(rec)) {
      if (idleSignalSeen || turnControlPlanePollEpoch !== pollEpochBeforeRequest) return;
      failActiveTurnOnRetryStatus(rec as Record<string, unknown>);
      return;
    }
    if (statusType !== 'idle' && !missingImpliesIdle) return;
    // Discard stale pre-activity/pre-steer idle polls if newer turn activity, busy, steer, or an
    // authoritative SSE idle arrived while `sessionStatusList()` was in flight.
    if (idleSignalSeen || turnControlPlanePollEpoch !== pollEpochBeforeRequest) return;
    providerObservedBusy = false;
    if (!turnInFlight) {
      currentTurnInstanceToken = null;
      uncertainExternalSteerTurnToken = null;
    }
    idleSignalSeen = true;
    idleSignalSeenViaControlPlane = true;
    settleThinkingOnOpenCodeIdleSignal();
    syncInFlightSteerState();
  };

  const maybeResolveTurnOnIdleSignal = async () => {
    if (turnCancelInFlightCount > 0) return;
    if (!turnDeferred) return;
    if (!turnPromptActive) return;
    if (!idleSignalSeen) return;
    if (completedProviderEventSequence < nextProviderEventSequence) return;
    if (resolveOnIdleInFlight) {
      rerunMaybeResolveOnIdleAfterCurrent = true;
      return;
    }
    const expectedSessionId = sessionId;
    const expectedTurnDeferred = turnDeferred;
    const expectedTurnToken = currentTurnInstanceToken;
    const expectedCollectorEpoch = turnChangeCollectorEpoch;
    const isSameTurn = (): boolean => Boolean(
      turnCancelInFlightCount === 0
      && sessionId === expectedSessionId
      && turnDeferred
      && turnDeferred === expectedTurnDeferred
      && currentTurnInstanceToken === expectedTurnToken
      && turnPromptActive,
    );
    const canSettleCurrentTurnAsIdle = (): boolean => Boolean(
      isSameTurn()
      && idleSignalSeen
      && !compactionInProgress
      && !activeManualCompaction
      && !foregroundToolTracker.hasActiveProviderWork()
      && turnAwaitingUserResponseCount === 0
      && (inFlightPermissionIds?.size ?? 0) === 0
      && (inFlightQuestionIds?.size ?? 0) === 0
      && turnTerminalAssistantEvidenceSeen
      && !turnRequiresPostToolAssistantCompletion
      && !turnSteerAwaitingResponse
      && completedProviderEventSequence >= nextProviderEventSequence,
    );
    const canSettleCurrentTurnAsInterrupted = (): boolean => Boolean(
      isSameTurn()
      && idleSignalSeen
      && turnInterruptedByProviderOutcome
      && steerSubmissionInFlightCount === 0
      && !compactionInProgress
      && !activeManualCompaction
      && !foregroundToolTracker.hasActiveProviderWork()
      && turnAwaitingUserResponseCount === 0
      && (inFlightPermissionIds?.size ?? 0) === 0
      && (inFlightQuestionIds?.size ?? 0) === 0
      && pendingTaskChildSessionDiscoveryCallKeys.size === 0
      && completedProviderEventSequence >= nextProviderEventSequence,
    );
    const myResolveEpoch = ++resolveOnIdleEpoch;
    resolveOnIdleInFlight = true;
    syncInFlightSteerState();
    try {
      await refreshCurrentTurnForegroundToolStateFromHistoryBestEffort();
      if (!isSameTurn()) return;
      if (foregroundToolTracker.hasActiveProviderWork()) {
        clearIdleWithoutTerminalAssistantTimer();
        return;
      }
      if (turnAwaitingUserResponseCount > 0) return;
      if ((inFlightPermissionIds?.size ?? 0) > 0 || (inFlightQuestionIds?.size ?? 0) > 0) return;

      if (pendingTurnToolForwardingWork.size > 0) {
        const forwardingOutcome = await raceWithTimeout(
          Promise.allSettled(Array.from(pendingTurnToolForwardingWork)).then(() => undefined),
          idlePendingToolForwardingTimeoutMs,
        );
        if (!isSameTurn()) return;
        if (forwardingOutcome.type === 'timeout') {
          logger.debug('[OpenCodeServer] Pending tool forwarding timed out before idle turn completion (non-fatal)', {
            timeoutMs: idlePendingToolForwardingTimeoutMs,
            pendingCount: pendingTurnToolForwardingWork.size,
            sessionId,
            turnUserMessageId,
          });
        }
      }

      if (!isSameTurn()) return;
      await refreshCurrentTurnForegroundToolStateFromHistoryBestEffort();
      if (!isSameTurn()) return;
      if (foregroundToolTracker.hasActiveProviderWork()) return;
      if (completedProviderEventSequence < nextProviderEventSequence) return;
      if (pendingTaskChildSessionDiscoveryCallKeys.size > 0) return;

      if (
        !turnInterruptedByProviderOutcome
        && (
          !turnTerminalAssistantEvidenceSeen
          || turnRequiresPostToolAssistantCompletion
          || turnSteerAwaitingResponse
          || turnStreamedAssistantMessageIds.size === 0
        )
      ) {
        await reconcileCurrentTurnTerminalAssistantFromAuthoritativeInventoryBestEffort();
        if (!isSameTurn()) return;
      }

      // Ensure Task sidechain imports are committed before the turn completes, otherwise
      // downstream scenarios can miss the imported sidechain transcript (e.g. provider tests
      // that assert Task subagent output is present synchronously after task_complete).
      const pendingSidechainImports = Array.from(pendingTaskSidechainImportsBySidechainId.values());
      if (pendingSidechainImports.length > 0) {
        const sidechainOutcome = await raceWithTimeout(
          Promise.allSettled(pendingSidechainImports).then(() => undefined),
          idlePendingToolForwardingTimeoutMs,
        );
        if (!isSameTurn()) return;
        if (sidechainOutcome.type === 'timeout') {
          logger.debug('[OpenCodeServer] Pending Task sidechain imports timed out before idle turn completion (non-fatal)', {
            timeoutMs: idlePendingToolForwardingTimeoutMs,
            pendingCount: pendingSidechainImports.length,
            sessionId,
            turnUserMessageId,
          });
        } else if (sidechainOutcome.type === 'rejected') {
          logger.debug('[OpenCodeServer] Pending Task sidechain imports failed before idle turn completion (non-fatal)', {
            sessionId,
            turnUserMessageId,
            error: sidechainOutcome.error,
          });
        }
      }

      if (
        !idleSignalSeen
        || compactionInProgress
        || activeManualCompaction
        || foregroundToolTracker.hasActiveProviderWork()
        || completedProviderEventSequence < nextProviderEventSequence
        || pendingTaskChildSessionDiscoveryCallKeys.size > 0
        || turnAwaitingUserResponseCount > 0
        || (inFlightPermissionIds?.size ?? 0) > 0
        || (inFlightQuestionIds?.size ?? 0) > 0
      ) {
        return;
      }

      if (turnInterruptedByProviderOutcome) {
        if (steerSubmissionInFlightCount > 0 && steerSubmissionPendingSinceMs !== null) {
          const remainingPauseMs = steerSubmissionIdlePauseBudgetMs - (Date.now() - steerSubmissionPendingSinceMs);
          if (remainingPauseMs > 0) {
            if (!steerSubmissionIdlePauseTimer) {
              steerSubmissionIdlePauseTimer = setTimeout(() => {
                steerSubmissionIdlePauseTimer = null;
                void maybeResolveTurnOnIdleSignal();
              }, remainingPauseMs);
              steerSubmissionIdlePauseTimer.unref?.();
            }
            return;
          }
        }
        if (!canSettleCurrentTurnAsInterrupted()) return;
        const interruptedTurnId = ensureActiveLifecycleMarkerId();
        setThinking(false);
        await flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'cancelled' });
        if (!canSettleCurrentTurnAsInterrupted()) return;
        await surfacePrimarySessionRuntimeIssue({
          cause: 'cancelled',
          provider,
          providerTurnId: interruptedTurnId,
          session: params.session,
        }).catch((error) => {
          logger.warnFile('[opencode] Failed to persist provider-interrupted turn cancellation (non-fatal)', error);
        });
        if (!canSettleCurrentTurnAsInterrupted()) return;
        const interruptedError = new Error('OpenCode execution interrupted');
        interruptedError.name = 'AbortError';
        rejectTurn(interruptedError);
        resetRuntimeState();
        if (expectedSessionId) {
          foregroundToolTracker.resetForProviderSession(expectedSessionId);
        }
        return;
      }

      if (!turnTerminalAssistantEvidenceSeen || turnRequiresPostToolAssistantCompletion || turnSteerAwaitingResponse) {
        if (steerSubmissionInFlightCount > 0 && steerSubmissionPendingSinceMs !== null) {
          const remainingPauseMs = steerSubmissionIdlePauseBudgetMs - (Date.now() - steerSubmissionPendingSinceMs);
          if (remainingPauseMs > 0) {
            if (!steerSubmissionIdlePauseTimer) {
              steerSubmissionIdlePauseTimer = setTimeout(() => {
                steerSubmissionIdlePauseTimer = null;
                void maybeResolveTurnOnIdleSignal();
              }, remainingPauseMs);
              steerSubmissionIdlePauseTimer.unref?.();
            }
            return;
          }
        }
        scheduleIdleWithoutTerminalAssistantFallback();
        return;
      }

      if (!canSettleCurrentTurnAsIdle()) return;
      const flushOutcome = await raceWithTimeout(
        flushStreamWritersForSidechainBoundary(null),
        idlePendingToolForwardingTimeoutMs,
      );
      if (!canSettleCurrentTurnAsIdle()) return;
      if (flushOutcome.type === 'timeout') {
        logger.debug('[OpenCodeServer] Stream flush timed out before idle turn completion (non-fatal)', {
          timeoutMs: idlePendingToolForwardingTimeoutMs,
          sessionId,
          turnUserMessageId,
        });
      } else if (flushOutcome.type === 'rejected') {
        logger.debug('[OpenCodeServer] Stream flush failed before idle turn completion (non-fatal)', {
          sessionId,
          turnUserMessageId,
          error: flushOutcome.error,
        });
      }
      if (!turnUserMessageId && turnPromptLocalId) {
        const backfilledId = await backfillVendorAssignedUserMessageIdBestEffort({
          localIdRaw: turnPromptLocalId,
          promptText: turnPromptTextForBackfill,
          promptTextAlternates: [turnPromptEffectiveTextForBackfill],
          prePromptMessageIds: turnPrePromptMessageIdsAll,
        });
        if (!canSettleCurrentTurnAsIdle()) return;
        turnUserMessageId = backfilledId;
      }
      await collectNativeTurnDiffBestEffort({
        sessionId: expectedSessionId,
        turnDeferred: expectedTurnDeferred,
        turnToken: expectedTurnToken,
        collectorEpoch: expectedCollectorEpoch,
      });
      if (!canSettleCurrentTurnAsIdle()) return;
      await emitTurnDiffToolIfPresent();
      if (!canSettleCurrentTurnAsIdle()) return;
      setThinking(false);
      params.session.sendAgentMessage(provider, { type: 'task_complete', id: ensureActiveLifecycleMarkerId() });
      resolveTurn();
    } finally {
      if (resolveOnIdleEpoch === myResolveEpoch) {
        resolveOnIdleInFlight = false;
        const shouldRerun = rerunMaybeResolveOnIdleAfterCurrent;
        rerunMaybeResolveOnIdleAfterCurrent = false;
        syncInFlightSteerState();
        if (shouldRerun && isSameTurn() && idleSignalSeen) {
          void maybeResolveTurnOnIdleSignal();
        }
      }
    }
  };

  const ensureTurnStreamKey = (): string => {
    if (!turnStreamKey) {
      turnStreamKey = `opencode:turn:${randomUUID()}`;
    }
    return turnStreamKey;
  };

  const sidechainIdByRemoteSessionId = new Map<string, Readonly<{ sidechainId: string }>>();
  const completedBackgroundTaskCallKeys = new Set<string>();
  const backgroundTaskByRemoteSessionId = new Map<string, NonNullable<ReturnType<typeof parseOpenCodeToolPart>>>();

  const retireNativeChildAttention = (remoteSessionId: string): void => {
    const childPrefix = `${remoteSessionId}\u0000`;
    const pruneChildPrefix = (collection: Map<string, unknown> | Set<string> | null): void => {
      if (!collection) return;
      for (const key of [...collection.keys()]) {
        if (key.startsWith(childPrefix)) collection.delete(key);
      }
    };
    pruneChildPrefix(pendingPermissionRepliesByKey);
    pruneChildPrefix(approvedPermissionRequestMetaByKey);
    pruneChildPrefix(pendingQuestionRepliesByKey);
    pruneChildPrefix(inFlightChildPermissionReplyKeys);
    pruneChildPrefix(inFlightChildQuestionReplyKeys);
    pruneChildPrefix(unconfirmedChildPermissionReplyKeys);
    pruneChildPrefix(unconfirmedChildQuestionReplyKeys);
    pruneChildPrefix(unconfirmedPermissionAttemptGenByKey);
    pruneChildPrefix(unconfirmedQuestionAttemptGenByKey);
    pruneChildPrefix(handledChildPermissionReplyKeys);
    pruneChildPrefix(handledChildQuestionReplyKeys);
    if (!hasPendingRequestReplyRecovery()) {
      clearRequestReplyRecoveryTimer();
    }
    // The permission owner already persists the exact native session linkage in request input.
    const requests = params.session.getAgentStateSnapshot?.()?.requests ?? {};
    for (const [requestId, request] of Object.entries(requests)) {
      if (asRecord(request.arguments)?.sessionId !== remoteSessionId) continue;
      params.permissionHandler.cancelPendingRequest(requestId, 'OpenCode child ended');
    }
  };

  const settleNativeChild = async (remoteSessionId: string, error?: unknown): Promise<void> => {
    const sidechainId = sidechainIdByRemoteSessionId.get(remoteSessionId)?.sidechainId;
    if (!sidechainId) return;
    // Retire before awaiting so duplicate terminal frames cannot publish twice.
    sidechainIdByRemoteSessionId.delete(remoteSessionId);
    retireNativeChildAttention(remoteSessionId);
    const task = backgroundTaskByRemoteSessionId.get(remoteSessionId);
    backgroundTaskByRemoteSessionId.delete(remoteSessionId);
    if (task) completedBackgroundTaskCallKeys.add(buildOpenCodeToolCallKey(task.sessionID, task.callID));
    await flushStreamWritersForSidechainBoundary(sidechainId);
    if (!task) return;
    const parentSidechainId = resolveSidechainIdForRemoteSession(task.sessionID);
    params.session.sendAgentMessage(provider, {
      type: 'tool-result', callId: task.callID, id: randomUUID(),
      output: { status: error ? (isAbortLikeError(error) ? 'cancelled' : 'failed') : 'completed',
        ...(error ? { error: extractOpenCodeErrorText(error) || 'OpenCode child failed' } : {}),
        metadata: asRecord(task.state.metadata) ?? {} },
      ...(error ? { isError: true } : {}),
      ...(parentSidechainId ? { sidechainId: parentSidechainId } : {}),
    });
  };
  const sidechainStreamSeenBySidechainId = new Set<string>();
  const pendingTaskSidechainImportsBySidechainId = new Map<string, Promise<void>>();
  const pendingTaskChildSessionDiscoveryCallKeys = new Set<string>();

  const resolveSidechainIdForRemoteSession = (remoteSessionId: string): string | null => {
    if (!remoteSessionId) return null;
    if (remoteSessionId === sessionId) return null;
    return sidechainIdByRemoteSessionId.get(remoteSessionId)?.sidechainId ?? null;
  };

  const markObservedTextHistoryItems = (items: ReadonlyArray<{ messageId: string }>): void => {
    for (const item of items) {
      const messageId = readNonBlankOpaqueIdentifier(item.messageId) ?? '';
      if (!messageId) continue;
      observedRemoteTextMessageIds.add(messageId);
    }
  };

  // Origin-agnostic transcript projection (Lane H / S2). Mirrors messages that THIS Happier session's
  // OpenCode session (and its known sidechains) produced regardless of which surface authored them —
  // crucially, messages typed directly in an attached OpenCode TUI while no Happier turn is active.
  //
  // Idempotency / mirror-only invariants:
  // - `observedRemoteTextMessageIds` is the in-memory dedupe gate; the live-turn projection path
  //   populates it for every turn-owned message, so this passive path only mirrors external turns.
  // - `importOpenCodeTextHistoryCommitted` commits with a deterministic `buildImportLocalId`, so a
  //   re-import after reconnect/resume cannot duplicate (server-side localId dedupe), and the
  //   imported user message is marked passive (never re-enqueued back to OpenCode).
  // - Only SETTLED messages are mirrored: user messages, and assistant messages with terminal
  //   completion evidence (so partial in-progress assistant text is never committed).
  let passiveTranscriptProjectionInFlight = false;
  let passiveTranscriptProjectionRerunRequested = false;
  // A restored controller must reconcile committed identities before treating older native rows
  // as external. Failed reads stay pending for the existing idle/reconnect projection owner.
  let externalHistoryReconciliationPending = false;

  const buildSettledExternalTranscriptItems = (rawMessages: unknown[]): ReturnType<typeof extractOpenCodeTextHistoryItems> => {
    const settledMessageIds = new Set<string>();
    for (const rawMessage of rawMessages) {
      const rec = asRecord(rawMessage);
      if (!rec) continue;
      const projection = classifyOpenCodeMessageForProjection(rec);
      if (!projection.messageId) continue;
      if (projection.kind === 'user_transcript') {
        settledMessageIds.add(projection.messageId);
        continue;
      }
      if (
        projection.kind === 'assistant_transcript'
        && classifyOpenCodeAssistantCompletion(rec).kind === 'terminal_success'
      ) {
        settledMessageIds.add(projection.messageId);
      }
    }
    return extractOpenCodeTextHistoryItems(rawMessages).filter(
      (item) => settledMessageIds.has(item.messageId) && !observedRemoteTextMessageIds.has(item.messageId),
    );
  };

  const projectExternalSessionMessagesBestEffort = async (): Promise<void> => {
    if (!sessionId) return;
    // While a Happier turn is active, the live projection path owns this session's messages; passive
    // mirroring is only for externally (e.g. TUI) authored turns when no Happier turn is in flight.
    if (turnPromptActive) return;
    if (passiveTranscriptProjectionInFlight) {
      passiveTranscriptProjectionRerunRequested = true;
      return;
    }
    passiveTranscriptProjectionInFlight = true;
    try {
      do {
        passiveTranscriptProjectionRerunRequested = false;
        if (!sessionId || turnPromptActive) return;
        const projectionSessionId: string = sessionId;
        const c = await ensureClient();
        if (turnPromptActive || sessionId !== projectionSessionId) return;
        // Ownership: only this session's OpenCode session id and its discovered sidechains.
        const ownedSessions: Array<Readonly<{ remoteSessionId: string; sidechainId: string | null }>> = [
          { remoteSessionId: projectionSessionId, sidechainId: null },
          ...Array.from(sidechainIdByRemoteSessionId.entries()).map(([remoteSessionId, child]) => ({
            remoteSessionId,
            sidechainId: child.sidechainId,
          })),
        ];
        for (const owned of ownedSessions) {
          let raw: unknown;
          try {
            raw = c.sessionMessagesListRaw
              ? await c.sessionMessagesListRaw({ sessionId: owned.remoteSessionId })
              : await c.sessionMessagesList({ sessionId: owned.remoteSessionId });
            if (!Array.isArray(raw)) throw new Error('OpenCode session message inventory was malformed');
          } catch (error) {
            logger.infoFile('[OpenCodeServer] opencode_passive_transcript_projection_failed', { phase: 'history_read' });
            logger.debug('[OpenCodeServer] passive transcript projection: list failed (non-fatal)', {
              sessionId: owned.remoteSessionId,
              error,
            });
            continue;
          }
          // A live prompt can acquire ownership while the passive HTTP inventory is in flight.
          if (turnPromptActive || sessionId !== projectionSessionId) return;
          if (externalHistoryReconciliationPending && owned.sidechainId === null) {
            const historicalItems = extractOpenCodeTextHistoryItems(raw);
            let baseline;
            try {
              baseline = await params.session.fetchCommittedTranscriptIdentitySnapshot();
            } catch (error) {
              logger.infoFile('[OpenCodeServer] opencode_history_reconciliation_incomplete', { reason: 'baseline_read_failed' });
              logger.debug('[OpenCodeServer] Failed reading committed history identities (non-fatal)', error);
              return;
            }
            if (turnPromptActive || sessionId !== projectionSessionId) return;
            const reconciliation = reconcileOpenCodeCommittedHistoryIdentities({ baseline,
              metadata: params.session.getMetadataSnapshot(), remoteSessionId: projectionSessionId, items: historicalItems });
            for (const messageId of reconciliation.observedMessageIds) observedRemoteTextMessageIds.add(messageId);
            if (!reconciliation.complete) {
              // Missing legacy identities cannot prove absence. Suppress only the historical rows
              // present in this snapshot; later new native turns still use the ordinary importer.
              markObservedTextHistoryItems(historicalItems);
              logger.infoFile('[OpenCodeServer] opencode_history_reconciliation_incomplete', {
                reason: 'unproven_committed_identities', unmappedUsers: reconciliation.unmappedUsers,
                unmappedAgents: reconciliation.unmappedAgents, baselineComplete: baseline.complete,
              });
              params.session.sendSessionEvent({ type: 'message', message:
                'Some earlier OpenCode messages could not be reconciled safely because their saved message identities are incomplete. New messages will continue to sync.' });
            }
            externalHistoryReconciliationPending = false;
          }
          if (owned.sidechainId) {
            const latest = [...raw].reverse().map((entry) => asRecord(asRecord(entry)?.info) ?? asRecord(entry))
              .find((info) => info?.role === 'assistant' || info?.role === 'idle');
            if (latest?.role === 'idle' && latest.outcome === 'succeeded') await settleNativeChild(owned.remoteSessionId);
            else if (latest?.role === 'idle' && (latest.outcome === 'failed' || latest.outcome === 'interrupted')) {
              const error = new Error(`OpenCode child ${latest.outcome}`);
              if (latest.outcome === 'interrupted') error.name = 'AbortError';
              await settleNativeChild(owned.remoteSessionId, error);
            } else if (latest && asRecord(latest.time)?.completed !== undefined
              && (latest.error || classifyOpenCodeAssistantCompletion(latest).kind === 'terminal_success')) {
              await settleNativeChild(owned.remoteSessionId, latest.error);
            }
          }
          const items = buildSettledExternalTranscriptItems(raw);
          if (items.length === 0) continue;
          await importOpenCodeTextHistoryCommitted({
            session: params.session,
            provider,
            remoteSessionId: owned.remoteSessionId,
            items,
            importedFrom: owned.sidechainId ? 'acp-sidechain' : 'acp-history',
            ...(owned.sidechainId ? { sidechainId: owned.sidechainId } : {}),
          });
          markObservedTextHistoryItems(items);
        }
      } while (passiveTranscriptProjectionRerunRequested);
    } catch (error) {
      logger.infoFile('[OpenCodeServer] opencode_passive_transcript_projection_failed', { phase: 'history_commit' });
      logger.debug('[OpenCodeServer] passive transcript projection failed (non-fatal)', error);
    } finally {
      passiveTranscriptProjectionInFlight = false;
    }
  };

  const scheduleExternalSessionTranscriptProjection = (): void => {
    void projectExternalSessionMessagesBestEffort();
  };

  const resolveOrCreateUserMessageId = async (localIdRaw: string | null | undefined): Promise<string | null> => {
    const localId = readNonBlankOpaqueIdentifier(localIdRaw) ?? '';
    if (!localId) return null;
    const snapshot = params.session.getMetadataSnapshot();
    const existing = resolveOpenCodeUserMessageIdFromMetadata(snapshot, localId);
    if (existing) return existing;

    const nowMs = Date.now();
    if (nowMs !== userMessageIdLastTimestampMs) {
      userMessageIdLastTimestampMs = nowMs;
      userMessageIdCounter = 0;
    }
    userMessageIdCounter += 1;
    if (userMessageIdCounter > 0xfff) {
      userMessageIdLastTimestampMs = nowMs + 1;
      userMessageIdCounter = 1;
    }

    const created = createOpenCodeAscendingMessageId({
      nowMs: userMessageIdLastTimestampMs,
      counter: userMessageIdCounter,
      entropySeed: localId,
    });

    try {
      await params.session.updateMetadata((prev) => {
        const base = prev && typeof prev === 'object' ? (prev as any as Record<string, unknown>) : {};
        return upsertOpenCodeUserMessageIdInMetadata({ metadata: base, localId, messageId: created }) as any;
      });
    } catch {
      // Best-effort: do not block prompt sending on metadata persistence.
    }

    return resolveOpenCodeUserMessageIdFromMetadata(params.session.getMetadataSnapshot(), localId) ?? created;
  };

  const backfillVendorAssignedUserMessageIdBestEffort = async (paramsForBackfill: {
    localIdRaw: string | null | undefined;
    promptText: string;
    promptTextAlternates?: readonly string[];
    prePromptMessageIds: ReadonlySet<string> | null;
  }): Promise<string | null> => {
    const localId = readNonBlankOpaqueIdentifier(paramsForBackfill.localIdRaw) ?? '';
    if (!localId) return null;
    if (!sessionId) return null;
    const existing = resolveOpenCodeUserMessageIdFromMetadata(params.session.getMetadataSnapshot(), localId);
    if (existing) return existing;

    let raw: unknown;
    try {
      const c = await ensureClient();
      raw = await c.sessionMessagesList({ sessionId });
    } catch {
      return null;
    }

    const items = extractOpenCodeTextHistoryItems(Array.isArray(raw) ? raw : []);
    if (items.length === 0) return null;

    const unseenUserItems = items.filter((item) => {
      if (item.role !== 'user') return false;
      if (turnSteeredUserMessageIds.has(item.messageId)) return false;
      return !paramsForBackfill.prePromptMessageIds || !paramsForBackfill.prePromptMessageIds.has(item.messageId);
    });
    if (unseenUserItems.length === 0) return null;

    const normalizedPromptTexts = new Set(
      [paramsForBackfill.promptText, ...(paramsForBackfill.promptTextAlternates ?? [])]
        .map((text) => text.trim())
        .filter((text) => text.length > 0),
    );
    let candidateMessageId: string | null = null;
    for (let index = 0; index < unseenUserItems.length; index += 1) {
      const item = unseenUserItems[index]!;
      if (normalizedPromptTexts.has(item.text.trim())) {
        candidateMessageId = item.messageId;
        break;
      }
    }
    if (!candidateMessageId) {
      candidateMessageId = unseenUserItems[0]!.messageId;
    }
    if (!candidateMessageId) return null;

    try {
      await params.session.updateMetadata((prev) => {
        const base = prev && typeof prev === 'object' ? (prev as any as Record<string, unknown>) : {};
        return upsertOpenCodeUserMessageIdInMetadata({ metadata: base, localId, messageId: candidateMessageId! }) as any;
      });
    } catch {
      // Best-effort: do not block prompt completion on metadata persistence.
    }

    observedRemoteTextMessageIds.add(candidateMessageId);
    return candidateMessageId;
  };

  const getStreamKeyForMessage = (remoteSessionId: string, messageID: string): string => {
    const normalized = typeof messageID === 'string' ? messageID.trim() : '';
    if (!normalized) return ensureTurnStreamKey();
    if (remoteSessionId !== sessionId && resolveSidechainIdForRemoteSession(remoteSessionId)) {
      return `opencode:child:${JSON.stringify([remoteSessionId, normalized])}`;
    }
    const sessionPart = remoteSessionId ? `:ses:${remoteSessionId}` : '';
    return `${ensureTurnStreamKey()}${sessionPart}:msg:${normalized}`;
  };

  const buildSidechainMeta = (
    meta: Record<string, unknown>,
    remoteSessionId: string,
    sidechainId: string | null,
  ): Record<string, unknown> => {
    if (!sidechainId) return meta;
    const streamKey = typeof (meta as any).happierStreamKey === 'string' ? String((meta as any).happierStreamKey) : '';
    return {
      ...meta,
      importedFrom: 'acp-sidechain',
      remoteSessionId,
      sidechainId,
      ...(streamKey ? { happierSidechainStreamKey: streamKey } : null),
    };
  };

  const transcriptStreamBridge = createOpenCodeTranscriptStreamBridge({
    provider,
    session: params.session,
  });

  const buildTranscriptStreamArgsForMessage = (remoteSessionId: string, messageID: string) => ({
    streamKey: getStreamKeyForMessage(remoteSessionId, messageID),
    remoteSessionId,
    messageId: messageID,
    sidechainId: resolveSidechainIdForRemoteSession(remoteSessionId),
  });

  discardSuppressedLiveMessageStream = (remoteSessionId, messageID) => {
    transcriptStreamBridge.discardStream(buildTranscriptStreamArgsForMessage(remoteSessionId, messageID));
  };

  const enableDurableCommitsForLiveMessageProjection = (remoteSessionId: string, messageID: string): void => {
    if (!remoteSessionId || !messageID) return;
    const messageKey = buildLiveMessageKey(remoteSessionId, messageID);
    const projection = liveMessageProjectionByKey.get(messageKey);
    if (projection === 'user' || projection === 'suppressed') return;
    liveMessageProjectionByKey.set(messageKey, 'assistant');
    transcriptStreamBridge.enableDurableCommitsForStream(buildTranscriptStreamArgsForMessage(remoteSessionId, messageID));
  };

  const clearStreamWriters = () => {
    transcriptStreamBridge.clear();
  };

  const flushAndClearStreamWriters = async (opts: {
    reason: 'tool-call-boundary' | 'turn-end' | 'abort';
    interruptedReason?: string;
  }) => {
    await transcriptStreamBridge.flushAll(opts);
  };

  const flushStreamWritersForSidechainBoundary = async (sidechainId: string | null): Promise<void> => {
    await transcriptStreamBridge.flushStreamsMatching({
      reason: 'tool-call-boundary',
      matches: (stream) => stream.sidechainId === sidechainId,
    });
  };

  const rememberVendorAssignedUserMessageIdBestEffort = async (
    localId: string,
    messageId: string,
  ): Promise<void> => {
    try {
      await params.session.updateMetadata((prev) => {
        const base = prev && typeof prev === 'object' ? (prev as Record<string, unknown>) : {};
        return upsertOpenCodeUserMessageIdInMetadata({ metadata: base, localId, messageId }) as Metadata;
      });
    } catch {
      // Best-effort: current-turn reconciliation still owns the in-memory exact identity.
    }
  };

  const reconcileCurrentTurnTerminalAssistantFromAuthoritativeInventoryBestEffort = async (): Promise<boolean> => {
    if (turnCancelInFlightCount > 0 || !turnDeferred || !turnPromptActive || !sessionId) return false;
    const expectedSessionId = sessionId;
    const expectedTurnDeferred = turnDeferred;
    const expectedTurnToken = currentTurnInstanceToken;
    const isSameTurn = (): boolean => Boolean(
      turnCancelInFlightCount === 0
      && sessionId === expectedSessionId
      && turnDeferred
      && turnDeferred === expectedTurnDeferred
      && currentTurnInstanceToken === expectedTurnToken
      && turnPromptActive,
    );
    const prePromptMessageIds = turnPrePromptMessageIdsAll;
    if (!prePromptMessageIds) return false;
    const hadSteerSubmissionInFlightBeforeRead = steerSubmissionInFlightCount > 0;
    const hadUncertainSteerBeforeRead = turnSteerOutcomeUncertain;
    const hadSteerAwaitingBeforeRead = turnSteerAwaitingResponse;

    let rawMessages: unknown;
    try {
      const c = await ensureClient();
      rawMessages = c.sessionMessagesListRaw
        ? await c.sessionMessagesListRaw({ sessionId: expectedSessionId })
        : await c.sessionMessagesList({ sessionId: expectedSessionId });
    } catch (error) {
      logger.debug('[OpenCodeServer] failed to reconcile current-turn terminal assistant from authoritative inventory (non-fatal)', {
        sessionId: expectedSessionId,
        error,
      });
      return false;
    }
    if (!isSameTurn()) return false;
    if (
      hadSteerAwaitingBeforeRead
      && !turnSteerAwaitingResponse
      && turnTerminalAssistantEvidenceSeen
      && !turnRequiresPostToolAssistantCompletion
    ) {
      return false;
    }
    if (!Array.isArray(rawMessages)) return false;

    const textHistoryItems = extractOpenCodeTextHistoryItems(rawMessages);
    let currentUserMessageId = readNonBlankOpaqueIdentifier(turnUserMessageId);
    if (!currentUserMessageId) {
      const promptTexts = new Set(
        [turnPromptTextForBackfill, turnPromptEffectiveTextForBackfill]
          .map((text) => text.trim())
          .filter((text) => text.length > 0),
      );
      const matchingUserItems = textHistoryItems.filter((item) => (
        item.role === 'user'
        && !prePromptMessageIds.has(item.messageId)
        && !turnSteeredUserMessageIds.has(item.messageId)
        && promptTexts.has(item.text.trim())
      ));
      const matchingUserIds = new Set(matchingUserItems.map((item) => item.messageId));
      const hasSameTextPendingSteer = matchingUserItems.some((item) => {
        const normalized = item.text.trim();
        return turnPendingSteeredPromptTexts.some((entry) => entry.text === normalized);
      });
      if (matchingUserIds.size === 1) {
        currentUserMessageId = matchingUserIds.values().next().value ?? null;
      } else if (matchingUserIds.size > 1 && hasSameTextPendingSteer) {
        // Initial prompt and a resumed/unidentified steered prompt share identical text; the earliest
        // unseen user entry belongs to the initial prompt and subsequent matches belong to the steer.
        currentUserMessageId = matchingUserItems[0]?.messageId ?? null;
      } else {
        return false;
      }
      if (!currentUserMessageId) return false;
      turnUserMessageId = currentUserMessageId;
      turnUserMessageIds.add(currentUserMessageId);
      if (turnSteerAwaitingResponse && currentUserMessageId !== latestSteeredUserMessageId) {
        turnPreSteerUserMessageIds.add(currentUserMessageId);
      }
      if (confirmedSteerFloor && currentUserMessageId !== confirmedSteerFloor.userMessageId) {
        confirmedSteerFloor.preSteerUserMessageIds.add(currentUserMessageId);
      }
      observedRemoteTextMessageIds.add(currentUserMessageId);
      const localId = readNonBlankOpaqueIdentifier(turnPromptLocalId);
      if (localId) {
        await rememberVendorAssignedUserMessageIdBestEffort(localId, currentUserMessageId);
        if (!isSameTurn()) return false;
      }
    }

    const allowedParentUserIds = new Set<string>([
      currentUserMessageId,
      ...[...turnUserMessageIds, ...turnCompletedAssistantParentIds].filter((id) => !prePromptMessageIds.has(id)),
    ]);
    if (turnPendingSteeredPromptTexts.length > 0) {
      for (const item of textHistoryItems) {
        if (item.role !== 'user' || prePromptMessageIds.has(item.messageId)) {
          continue;
        }
        matchPendingSteeredPromptTextEntry(item.messageId, item.text, currentUserMessageId, allowedParentUserIds);
      }
    }

    const candidatesByMessageId = new Map<string, Readonly<{
      parentId: string;
      inventoryIndex: number;
      info: Record<string, unknown>;
      providerError: unknown | null;
      providerErrorFingerprint: string | null;
      text: string;
      createdAtMs: number;
      completedAtMs: number | null;
    }>>();
    const userIndexByMessageId = new Map<string, number>();
    let latestSteeredUserIndex = -1;
    let confirmedSteerFloorUserIndex = -1;
    for (let rawIndex = 0; rawIndex < rawMessages.length; rawIndex += 1) {
      const rawMessage = rawMessages[rawIndex];
      const message = asRecord(rawMessage);
      if (!message) continue;
      const info = asRecord(message.info);
      if (!info) continue;
      if (normalizeString(info.sessionID) !== expectedSessionId) continue;
      const projection = classifyOpenCodeMessageForProjection(info);
      const messageId = readNonBlankOpaqueIdentifier(projection.messageId);
      if (projection.kind === 'user_transcript' && messageId) {
        if (!userIndexByMessageId.has(messageId)) {
          userIndexByMessageId.set(messageId, rawIndex);
        }
        if (messageId === latestSteeredUserMessageId) {
          latestSteeredUserIndex = rawIndex;
        }
        if (confirmedSteerFloor?.userMessageId && messageId === confirmedSteerFloor.userMessageId) {
          confirmedSteerFloorUserIndex = rawIndex;
        }
        continue;
      }
      if (projection.kind !== 'assistant_transcript' || !messageId) continue;
      if (prePromptMessageIds.has(messageId)) continue;
      const parentId = readNonBlankOpaqueIdentifier(info.parentID);
      if (!parentId || !allowedParentUserIds.has(parentId)) continue;
      const providerError = info.error ?? null;
      const completedAtMs = readOpenCodeTimestampMs(
        readOpenCodeNestedRecord(info, 'time')?.completed,
        { allowSecondsNumber: false },
      );
      if (
        (providerError === null || completedAtMs === null)
        && classifyOpenCodeAssistantCompletion(info).kind !== 'terminal_success'
      ) {
        continue;
      }

      const text = extractOpenCodeTextHistoryItems([message])
        .find((item) => item.role === 'assistant' && item.messageId === messageId)?.text ?? '';
      let providerErrorFingerprint: string | null = null;
      if (providerError !== null) {
        try {
          providerErrorFingerprint = JSON.stringify(providerError) ?? 'unserializable-provider-error';
        } catch {
          providerErrorFingerprint = 'unserializable-provider-error';
        }
      }
      const existing = candidatesByMessageId.get(messageId);
      if (
        existing
        && (
          existing.text !== text
          || existing.providerErrorFingerprint !== providerErrorFingerprint
        )
      ) {
        return false;
      }
      candidatesByMessageId.set(messageId, {
        parentId,
        inventoryIndex: rawIndex,
        info,
        providerError,
        providerErrorFingerprint,
        text,
        createdAtMs: projection.createdAtMs,
        completedAtMs,
      });
    }
    if (candidatesByMessageId.size === 0) return false;

    // A recovered provider attempt records a completed assistant message carrying `error` before the
    // retry produces the terminal completion. Order the candidates by provider creation time (the sort
    // is stable, so equal timestamps keep authoritative inventory order) and check per-parent
    // ambiguity: each parent user message may have at most one non-error terminal completion, while
    // steered turns may have one terminal completion per steered user prompt.
    const orderedCandidates = [...candidatesByMessageId.entries()]
      .sort((left, right) => left[1].createdAtMs - right[1].createdAtMs);
    const candidatesByParentId = new Map<string, typeof orderedCandidates>();
    for (const entry of orderedCandidates) {
      const group = candidatesByParentId.get(entry[1].parentId) ?? [];
      group.push(entry);
      candidatesByParentId.set(entry[1].parentId, group);
    }
    for (const parentCandidates of candidatesByParentId.values()) {
      const parentTerminalCandidates = parentCandidates.filter(([, candidate]) => candidate.providerError === null);
      if (parentTerminalCandidates.length > 1) return false;
    }
    const hasConfirmedUnmaterializedSteer = (
      turnPendingSteeredPromptTexts.some((entry) => entry.state !== 'uncertain')
      || (!turnSteerOutcomeUncertain && latestSteeredUserMessageId !== null && latestSteeredUserIndex < 0)
      || (confirmedSteerFloor?.userMessageId != null && confirmedSteerFloorUserIndex < 0)
    );
    const hasUncertainUnmaterializedLatestSteer = (
      turnSteerOutcomeUncertain
      && latestSteeredUserIndex < 0
    );
    if (!hasConfirmedUnmaterializedSteer && latestSteeredUserIndex >= 0) {
      turnSteerOutcomeUncertain = false;
    }
    if (
      turnSteerAwaitingResponse
      && hasUncertainUnmaterializedLatestSteer
      && (hadSteerSubmissionInFlightBeforeRead || !hadUncertainSteerBeforeRead)
    ) {
      // This inventory snapshot was fetched while a steer submission was still in flight (before it
      // settled as uncertain); force a fresh post-settlement inventory read instead of concluding
      // from stale history that the steer never materialized. When another submission is still in
      // flight, its `finally` will re-trigger idle resolution once it settles (avoiding a spin loop).
      if (steerSubmissionInFlightCount === 0) {
        rerunMaybeResolveOnIdleAfterCurrent = true;
      }
      return false;
    }
    let latestMaterializedSteerUserMessageId: string | null = null;
    let latestMaterializedSteerUserIndex = -1;
    for (const steeredId of turnSteeredUserMessageIds) {
      if (prePromptMessageIds.has(steeredId)) continue;
      const idx = userIndexByMessageId.get(steeredId);
      if (idx !== undefined && idx > latestMaterializedSteerUserIndex) {
        latestMaterializedSteerUserIndex = idx;
        latestMaterializedSteerUserMessageId = steeredId;
      }
    }
    const usePreSteerFallbackForUncertainSteer = (
      turnSteerAwaitingResponse
      && !hasConfirmedUnmaterializedSteer
      && hasUncertainUnmaterializedLatestSteer
    );
    if (
      turnSteerAwaitingResponse
      && hasConfirmedUnmaterializedSteer
      && !usePreSteerFallbackForUncertainSteer
    ) {
      return false;
    }
    const filterCandidatesForFloor = (floor: Readonly<{
      userMessageId: string | null;
      userIndex: number;
      preSteerUserMessageIds: ReadonlySet<string>;
      terminalAssistantIdsBeforeSteer: ReadonlySet<string>;
    }>, sourceCandidates: typeof orderedCandidates = orderedCandidates) => sourceCandidates.filter(([candidateMessageId, candidate]) => {
      if (floor.terminalAssistantIdsBeforeSteer.has(candidateMessageId)) return false;
      if (
        candidate.parentId !== floor.userMessageId
        && (
          floor.preSteerUserMessageIds.has(candidate.parentId)
          || candidate.parentId === currentUserMessageId
        )
      ) {
        return false;
      }
      if (
        floor.userIndex >= 0
        && floor.userMessageId
        && candidate.parentId !== floor.userMessageId
      ) {
        const parentUserIndex = userIndexByMessageId.get(candidate.parentId);
        if (
          candidate.inventoryIndex < floor.userIndex
          || (parentUserIndex !== undefined && parentUserIndex < floor.userIndex)
        ) {
          return false;
        }
      }
      return true;
    });
    const baseRelevantCandidates = turnSteerAwaitingResponse
      ? (usePreSteerFallbackForUncertainSteer
          ? (confirmedSteerFloor
              ? filterCandidatesForFloor({
                  userMessageId: confirmedSteerFloor.userMessageId,
                  userIndex: confirmedSteerFloorUserIndex,
                  preSteerUserMessageIds: confirmedSteerFloor.preSteerUserMessageIds,
                  terminalAssistantIdsBeforeSteer: confirmedSteerFloor.terminalAssistantIdsBeforeSteer,
                })
              : orderedCandidates)
          : filterCandidatesForFloor({
              userMessageId: latestSteeredUserMessageId,
              userIndex: latestSteeredUserIndex,
              preSteerUserMessageIds: turnPreSteerUserMessageIds,
              terminalAssistantIdsBeforeSteer: turnTerminalAssistantIdsBeforeLatestSteer,
            }))
      : orderedCandidates;
    const relevantCandidates = (
      turnSteerAwaitingResponse
      && latestMaterializedSteerUserIndex >= 0
      && latestMaterializedSteerUserMessageId !== null
    )
      ? filterCandidatesForFloor({
          userMessageId: latestMaterializedSteerUserMessageId,
          userIndex: latestMaterializedSteerUserIndex,
          preSteerUserMessageIds: new Set<string>(),
          terminalAssistantIdsBeforeSteer: new Set<string>(),
        }, baseRelevantCandidates)
      : baseRelevantCandidates;
    if (relevantCandidates.length === 0) return false;
    const terminalCandidates = relevantCandidates.filter(([, candidate]) => candidate.providerError === null);
    let chosenCandidate: (typeof orderedCandidates)[number] | null = null;
    if (terminalCandidates.length === 0) {
      // Ambiguous provider-error history is not a completion; keep failing closed through the
      // stuck-idle fallback instead of picking one error.
      const onlyCandidate = relevantCandidates.length === 1 ? relevantCandidates[0] : undefined;
      if (onlyCandidate) chosenCandidate = onlyCandidate;
    } else {
      // The last qualifying attempt decides between success and fail-closed: with at most one
      // terminal completion per user prompt, a newer provider error means the turn did not actually finish.
      const latest = relevantCandidates[relevantCandidates.length - 1];
      if (latest) chosenCandidate = latest;
    }
    if (!chosenCandidate) return false;

    const [messageId, candidate] = chosenCandidate;
    if (!messageId || !candidate) return false;
    if (candidate.providerError !== null) {
      if (
        usePreSteerFallbackForUncertainSteer
        && candidate.parentId !== latestSteeredUserMessageId
      ) {
        // Keep an earlier prompt's error scoped to its own prompt while an uncertain steer has
        // not yet materialized; do not tear down local turn tracking prematurely.
        return false;
      }
      if (
        turnTerminalAssistantEvidenceSeen
        && !turnRequiresPostToolAssistantCompletion
        && !turnSteerAwaitingResponse
      ) {
        return false;
      }
      const failureText = extractOpenCodeErrorText(candidate.providerError);
      const failureError = failureText
        ? new Error(failureText)
        : candidate.providerError instanceof Error
          ? candidate.providerError
          : new Error('OpenCode provider session error');
      const terminalMarkerId = ensureActiveLifecycleMarkerId();
      setThinking(false);
      await flushAndClearStreamWriters({
        reason: 'abort',
        interruptedReason: 'provider_session_error',
      });
      if (!isSameTurn()) return false;
      if (isAbortLikeError(failureError)) {
        params.session.sendAgentMessage(provider, { type: 'turn_aborted', id: terminalMarkerId });
      } else {
        surfaceOpenCodeRuntimeFailure('session_error', candidate.providerError, terminalMarkerId);
      }
      rejectTurn(failureError);
      return false;
    }
    for (const [earlierMessageId, earlierCandidate] of orderedCandidates) {
      if (earlierMessageId === messageId) continue;
      if (earlierCandidate.providerError !== null) continue;
      if (earlierCandidate.text) {
        enableDurableCommitsForLiveMessageProjection(expectedSessionId, earlierMessageId);
        applyInlinePartTextSnapshot({
          text: earlierCandidate.text,
          partType: 'text',
          remoteSessionId: expectedSessionId,
          messageID: earlierMessageId,
          sidechainId: null,
        });
      }
      observedRemoteTextMessageIds.add(earlierMessageId);
      noteAssistantMessageIdForActiveTurn(earlierMessageId);
    }
    if (candidate.text) {
      enableDurableCommitsForLiveMessageProjection(sessionId, messageId);
      applyInlinePartTextSnapshot({
        text: candidate.text,
        partType: 'text',
        remoteSessionId: sessionId,
        messageID: messageId,
        sidechainId: null,
      });
    }
    observedRemoteTextMessageIds.add(messageId);
    if (turnSteerAwaitingResponse) {
      // `chosenCandidate` has already passed authoritative floor/stale filtering above.
      // Clear steer waiting guards before handing it to `observeAssistantCompletionInfoForActiveTurn`
      // so a post-floor reply (e.g. a delayed uncertain steer or follow-up user turn) is not rejected.
      turnSteerAwaitingResponse = false;
      turnSteerOutcomeUncertain = false;
      latestSteerHadCallerMessageId = false;
      latestSteeredUserMessageId = null;
      latestSteerPendingTextEntry = null;
      turnPendingSteeredPromptTexts = [];
      confirmedSteerFloor = null;
      deferredPreSteerTerminalAssistantInfos.clear();
      turnTerminalAssistantIdsBeforeLatestSteer.clear();
      turnPreSteerUserMessageIds.clear();
    }
    return observeAssistantCompletionInfoForActiveTurn(candidate.info);
  };

  const buildIdleWithoutTerminalAssistantIssue = (providerTurnId: string): SessionRuntimeIssueV1 => ({
    v: 1,
    scope: 'primary_session',
    status: 'failed',
    code: OPENCODE_IDLE_WITHOUT_TERMINAL_ASSISTANT_CODE,
    source: 'stream_error',
    occurredAt: Date.now(),
    provider,
    providerTurnId,
    sanitizedPreview: turnRequiresPostToolAssistantCompletion
      ? 'OpenCode became idle after tool calls without producing a final assistant response.'
      : turnAssistantTranscriptActivitySeen
        ? 'OpenCode became idle after assistant text without producing a completed assistant message.'
        : 'OpenCode became idle before producing assistant activity.',
  });

  // Canonical OpenCode turn-failure emitter. The idle-without-terminal-assistant fallback, the
  // managed-server-restart recovery (Lane E), and the connected-broker preflight (Lane C) all need
  // the identical terminal sequence: emit a `turn_failed` transcript marker, persist the failure via
  // `sessionTurnLifecycle.failTurn`, stop the thinking indicator, flush+clear the stream writers, and
  // reject the active turn promise. The issue remains the one failure projection; an exact leaf may
  // additionally preserve proven provider-dispatch phase in the rejected Error without creating a
  // second turn-failure path. Single-fire is structurally preserved: the guard short-circuits once
  // `rejectTurn` synchronously nulls `turnDeferred`. NONE of these paths replay the prompt or call
  // sessionAbort.
  const createProviderUnavailableBeforeAcceptanceError = (
    issue: SessionRuntimeIssueV1,
  ): ProviderPromptSubmissionRejectedBeforeEffectError & Readonly<{
    code: string;
    issue: SessionRuntimeIssueV1;
  }> => Object.assign(
    new ProviderPromptSubmissionRejectedBeforeEffectError(
      'provider_unavailable_before_acceptance',
      new Error(issue.sanitizedPreview ?? issue.code),
    ),
    {
      code: issue.code,
      issue,
    },
  );

  const emitOpenCodeTurnFailure = (input: Readonly<{
    issue: SessionRuntimeIssueV1;
    error?: Error;
  }>): void => {
    if (!turnDeferred || !turnPromptActive) return;
    const { issue } = input;
    const code = issue.code;
    const providerTurnId = issue.providerTurnId ?? ensureActiveLifecycleMarkerId();
    const error = input.error ?? Object.assign(new Error(issue.sanitizedPreview ?? code), {
      code,
      issue,
    });
    const failureMarker = {
      type: 'turn_failed',
      id: providerTurnId,
      code,
      reason: code,
      issue,
    } satisfies ACPMessageData & {
      type: 'turn_failed';
      code: string;
      reason: string;
    };
    setThinking(false);
    void flushAndClearStreamWriters({ reason: 'abort', interruptedReason: code }).finally(() => {
      params.session.sendAgentMessage(provider, failureMarker);
      void params.session.sessionTurnLifecycle?.failTurn({
        provider,
        providerTurnId,
        issue,
      }).catch((failError: unknown) => {
        logger.debug(`[OpenCodeServer] failed to persist turn failure (non-fatal) [${code}]`, failError);
      });
    });
    rejectTurn(error);
  };

  const failTurnAfterIdleWithoutTerminalAssistant = (): void => {
    idleWithoutTerminalAssistantTimer = null;
    if (
      !turnDeferred
      || !turnPromptActive
      || !idleSignalSeen
      || turnInterruptedByProviderOutcome
      || compactionInProgress
      || activeManualCompaction
      || turnCancelInFlightCount > 0
      || foregroundToolTracker.hasActiveProviderWork()
      || turnAwaitingUserResponseCount > 0
      || (inFlightPermissionIds?.size ?? 0) > 0
      || (inFlightQuestionIds?.size ?? 0) > 0
      || (turnTerminalAssistantEvidenceSeen && !turnRequiresPostToolAssistantCompletion && !turnSteerAwaitingResponse)
    ) {
      return;
    }
    const providerTurnId = ensureActiveLifecycleMarkerId();
    emitOpenCodeTurnFailure({ issue: buildIdleWithoutTerminalAssistantIssue(providerTurnId) });
  };

  const scheduleIdleWithoutTerminalAssistantFallback = (): void => {
    if (idleWithoutTerminalAssistantTimer) return;
    idleWithoutTerminalAssistantTimer = setTimeout(
      failTurnAfterIdleWithoutTerminalAssistant,
      idleWithoutTerminalAssistantTimeoutMs,
    );
    idleWithoutTerminalAssistantTimer.unref?.();
  };

  // Generation-aware crash recovery (Lane E): the managed `opencode serve` process was replaced
  // mid-turn and the in-flight tool work could not be reconciled from durable history. Mirrors the
  // idle-without-terminal-assistant failure shape but is keyed on the server-restart issue code and
  // never calls `client.sessionAbort` (the old process is already gone) nor replays the prompt.
  const failActiveTurnDueToManagedServerRestart = (input: Readonly<{
    sanitizedPreview: string;
  }>): void => {
    if (!turnDeferred || !turnPromptActive) return;
    const providerTurnId = ensureActiveLifecycleMarkerId();
    // No task_complete, no client.sessionAbort, no prompt replay (the old process is already gone).
    emitOpenCodeTurnFailure({
      issue: {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE,
        source: 'stream_error',
        occurredAt: Date.now(),
        provider,
        providerTurnId,
        sanitizedPreview: input.sanitizedPreview,
      },
    });
  };

  // Fail-closed connected-service broker preflight (Lane C, plan §5 item 5). For a CONNECTED OpenCode
  // session whose Happier auth broker is not materialized/reachable, fail the active turn with a clear
  // auth-materialization issue instead of forwarding the prompt — the stored broker marker is itself
  // non-functional, so falling back to native/upstream OpenCode auth must never happen. Mirrors the
  // canonical idle/managed-server-restart turn-failure shape (no prompt replay, no sessionAbort).
  const failTurnDueToConnectedBrokerNotReady = (reason: string): void => {
    if (!turnDeferred || !turnPromptActive) return;
    const providerTurnId = ensureActiveLifecycleMarkerId();
    const issue: SessionRuntimeIssueV1 = {
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: OPENCODE_CONNECTED_AUTH_NOT_MATERIALIZED_CODE,
      source: 'stream_error',
      occurredAt: Date.now(),
      provider,
      providerTurnId,
      sanitizedPreview:
        'OpenCode connected-service authentication is not materialized for this session '
        + `(${reason}). The session was stopped to avoid falling back to unmanaged OpenCode auth.`,
    };
    // No prompt replay, no native/upstream fallback (the stored broker marker is non-functional).
    emitOpenCodeTurnFailure({
      issue,
      error: createProviderUnavailableBeforeAcceptanceError(issue),
    });
  };

  const createPromptNotDispatchedError = (reason: string): Error & {
    code: typeof OPENCODE_PROMPT_NOT_DISPATCHED_CODE;
    issue: SessionRuntimeIssueV1;
  } => {
    const providerTurnId = activeLifecycleMarkerId ?? ensureActiveLifecycleMarkerId();
    const issue: SessionRuntimeIssueV1 = {
      v: 1,
      scope: 'primary_session',
      status: 'failed',
      code: OPENCODE_PROMPT_NOT_DISPATCHED_CODE,
      source: 'provider_session_error',
      occurredAt: Date.now(),
      provider,
      providerTurnId,
      sanitizedPreview:
        'OpenCode prompt was not dispatched before provider dispatch '
        + `(${reason}). The turn was failed instead of confirming provider delivery.`,
    };
    const error = new Error(issue.sanitizedPreview) as Error & {
      code: typeof OPENCODE_PROMPT_NOT_DISPATCHED_CODE;
      issue: SessionRuntimeIssueV1;
    };
    error.code = OPENCODE_PROMPT_NOT_DISPATCHED_CODE;
    error.issue = issue;
    return error;
  };

  const throwPromptNotDispatched = (reason: string): never => {
    const error = createPromptNotDispatchedError(reason);
    if (turnDeferred && turnPromptActive) {
      emitOpenCodeTurnFailure({ issue: error.issue });
    }
    throw error;
  };

  const awaitPreDispatchTurnSettlement = async (
    turn: Deferred<void>,
    reason: string,
  ): Promise<never> => {
    await turn.promise;
    throw createPromptNotDispatchedError(reason);
  };

  // Memoized once-per-session preflight: the broker readiness is a launch-time fact (plugin assets +
  // daemon bridge reachability), so verify it once and enforce the verdict on every turn (fail-closed).
  const ensureConnectedBrokerPreflight = (): Promise<OpenCodeBrokerReadiness> => {
    connectedBrokerPreflight ??= verifyOpenCodeBrokerReadyForConnectedSession(env);
    return connectedBrokerPreflight;
  };

  const waitForConnectedBrokerPreflightBeforePrompt = async (
    turn: Deferred<void>,
    targetSessionId: string,
  ): Promise<OpenCodeBrokerReadiness | null> => {
    for (;;) {
      if (!isActiveSubmission(turn, targetSessionId)) return null;
      const preflightGenerationKey = readCurrentServerConnectedGenerationKey();
      const outcome = await Promise.race([
        ensureConnectedBrokerPreflight().then(
          (readiness) => ({ type: 'readiness' as const, readiness }),
          (error: unknown) => ({ type: 'readiness_rejected' as const, error }),
        ),
        turn.promise.then(
          () => ({ type: 'turn_resolved' as const }),
          (error: unknown) => ({ type: 'turn_rejected' as const, error }),
        ),
      ]);

      if (outcome.type === 'turn_rejected') throw outcome.error;
      if (outcome.type === 'turn_resolved') return null;
      if (outcome.type === 'readiness_rejected') throw outcome.error;
      if (!isActiveSubmission(turn, targetSessionId)) return null;

      const serverReadyForPrompt = await waitForServerConnectedBeforePrompt(turn, targetSessionId);
      if (!serverReadyForPrompt) return null;
      if (preflightGenerationKey !== readCurrentServerConnectedGenerationKey()) {
        continue;
      }

      return outcome.readiness;
    }
  };

  managedServerTurnSupervisor = createOpenCodeManagedServerTurnInterruptionSupervisor({
    isTurnActive: () => Boolean(turnDeferred) && turnPromptActive,
    getManagedServerIdentity: () => client?.getManagedServerIdentity() ?? null,
    setObservedGenerationKey: (generationKey) => foregroundToolTracker.setObservedGenerationKey(generationKey),
    reconcileLiveKnownToolStateFromHistory: () => refreshLiveKnownOpenCodeStateFromControlPlaneBestEffort(),
    hasUnreconciledActiveLiveKnownToolWork: () => hasUnreconciledActiveLiveKnownToolWork(),
    failActiveTurnDueToManagedServerRestart: (failInput) => failActiveTurnDueToManagedServerRestart(failInput),
    resetProviderWorkForInterruptedTurn: () => {
      foregroundToolTracker.clearActiveWork({ reason: 'turn_reset' });
    },
    clearOrphanedProviderWork: (currentGenerationKey) => {
      foregroundToolTracker.clearActiveWork({
        reason: 'managed_server_generation_replaced',
        generationKey: currentGenerationKey,
      });
    },
    describeActiveProviderWorkForLog: () => {
      const workState = foregroundToolTracker.getProviderWorkState();
      if (!workState.active) return { activeToolCallCount: 0 };
      return {
        activeToolCallCount: workState.activeToolCallCount,
        activeToolCalls: workState.activeToolCalls.map((tool) => ({
          key: tool.key,
          sessionId: tool.sessionId,
          toolName: tool.toolName,
          status: tool.status,
          ...(tool.observedGenerationKey ? { observedGenerationKey: tool.observedGenerationKey.slice(0, 12) } : {}),
        })),
      };
    },
    getProviderSessionId: () => sessionId,
    getActiveSidechainSessionIds: () => Array.from(sidechainIdByRemoteSessionId.keys()),
  });

  const sendDelta = (delta: string, remoteSessionId: string, messageID: string, sidechainId: string | null) => {
    if (!sidechainId && shouldTreatMessageIdAsTurnActivity(messageID)) markTurnActivity();
    if (sidechainId) sidechainStreamSeenBySidechainId.add(sidechainId);
    if (!sidechainId && sessionId && remoteSessionId === sessionId) {
      if (shouldTreatMessageIdAsTurnActivity(messageID)) {
        turnStreamedAssistantMessageIds.add(messageID);
        turnLiveKnownAssistantMessageIds.add(messageID);
        turnAssistantTranscriptActivitySeen = true;
      }
      observedRemoteTextMessageIds.add(messageID);
    }
    transcriptStreamBridge.appendAssistantDelta({
      deltaText: delta,
      streamKey: getStreamKeyForMessage(remoteSessionId, messageID),
      remoteSessionId,
      messageId: messageID,
      sidechainId,
    });
  };

  const sendThinkingDelta = (delta: string, remoteSessionId: string, messageID: string, sidechainId: string | null) => {
    if (!delta) return;
    if (!sidechainId && shouldTreatMessageIdAsTurnActivity(messageID)) markTurnActivity();
    if (sidechainId) sidechainStreamSeenBySidechainId.add(sidechainId);
    transcriptStreamBridge.appendThinkingDelta({
      deltaText: delta,
      streamKey: getStreamKeyForMessage(remoteSessionId, messageID),
      remoteSessionId,
      messageId: messageID,
      sidechainId,
    });
  };

  const applyInlinePartTextSnapshot = (paramsForSnapshot: {
    text: string;
    partType: string;
    remoteSessionId: string;
    messageID: string;
    sidechainId: string | null;
  }) => {
    const { text, partType, remoteSessionId, messageID, sidechainId } = paramsForSnapshot;
    if (!text) return;

    const normalizedPartType = partType === 'reasoning' ? 'reasoning' : 'text';
    const accumulationKey = `${remoteSessionId}:${messageID}:${normalizedPartType}`;
    pendingInlinePartSnapshotsByMessagePartKey.delete(accumulationKey);
    if (normalizedPartType === 'text' && remoteSessionId === sessionId) {
      pendingUnconfirmedLivePartTextByMessageId.delete(messageID);
    }
    const accumulated = accumulatedTextByPartKey.get(accumulationKey) ?? '';
    if (accumulated === text) return;
    accumulatedTextByPartKey.set(accumulationKey, text);

    if (normalizedPartType === 'reasoning') {
      if (!accumulated) {
        sendThinkingDelta(text, remoteSessionId, messageID, sidechainId);
        return;
      }
      if (text.startsWith(accumulated)) {
        const deltaOut = text.slice(accumulated.length);
        if (!deltaOut) return;
        sendThinkingDelta(deltaOut, remoteSessionId, messageID, sidechainId);
        return;
      }
      transcriptStreamBridge.overrideThinkingText({
        text,
        streamKey: getStreamKeyForMessage(remoteSessionId, messageID),
        remoteSessionId,
        messageId: messageID,
        sidechainId,
      });
      if (!sidechainId && shouldTreatMessageIdAsTurnActivity(messageID)) markTurnActivity();
      if (sidechainId) sidechainStreamSeenBySidechainId.add(sidechainId);
      return;
    }

    if (!accumulated) {
      sendDelta(text, remoteSessionId, messageID, sidechainId);
      return;
    }
    if (text.startsWith(accumulated)) {
      const deltaOut = text.slice(accumulated.length);
      if (!deltaOut) return;
      sendDelta(deltaOut, remoteSessionId, messageID, sidechainId);
      return;
    }
    if (!sidechainId && shouldTreatMessageIdAsTurnActivity(messageID)) markTurnActivity();
    if (sidechainId) sidechainStreamSeenBySidechainId.add(sidechainId);
    if (!sidechainId && sessionId && remoteSessionId === sessionId) {
      if (shouldTreatMessageIdAsTurnActivity(messageID)) turnStreamedAssistantMessageIds.add(messageID);
      observedRemoteTextMessageIds.add(messageID);
    }
    transcriptStreamBridge.overrideAssistantText({
      text,
      streamKey: getStreamKeyForMessage(remoteSessionId, messageID),
      remoteSessionId,
      messageId: messageID,
      sidechainId,
    });
  };

  const queuePendingInlinePartSnapshot = (paramsForSnapshot: {
    text: string;
    partType: string;
    remoteSessionId: string;
    messageID: string;
    sidechainId: string | null;
  }) => {
    const normalizedPartType = paramsForSnapshot.partType === 'reasoning' ? 'reasoning' : 'text';
    pendingInlinePartSnapshotsByMessagePartKey.set(
      `${paramsForSnapshot.remoteSessionId}:${paramsForSnapshot.messageID}:${normalizedPartType}`,
      {
        ...paramsForSnapshot,
        partType: normalizedPartType,
      },
    );
  };

  const flushPendingInlineSnapshotsForMessage = (paramsForMessage: {
    remoteSessionId: string;
    messageID: string;
  }): boolean => {
    const keys = [
      `${paramsForMessage.remoteSessionId}:${paramsForMessage.messageID}:reasoning`,
      `${paramsForMessage.remoteSessionId}:${paramsForMessage.messageID}:text`,
    ];
    let applied = false;
    for (const key of keys) {
      const snapshot = pendingInlinePartSnapshotsByMessagePartKey.get(key);
      if (!snapshot) continue;
      pendingInlinePartSnapshotsByMessagePartKey.delete(key);
      applyInlinePartTextSnapshot(snapshot);
      applied = true;
    }
    return applied;
  };

  const sendToolFromPart = async (
    part: ReturnType<typeof parseOpenCodeToolPart>,
    sidechainId: string | null,
    observedTurnChangeCollectorEpoch: number,
    provenance: OpenCodeToolObservationProvenance,
  ) => {
    if (!part) return;
    const status = normalizeString(part.state.status);
    const isTerminalStatus = isTerminalOpenCodeToolPartStatus(status);
    const callId = part.callID;
    const callKey = buildOpenCodeToolCallKey(part.sessionID, callId);

    // History is recovery evidence for the current foreground turn, never live producer input.
    // Keep foreground tool settlement reconcilable after a dropped/replaced stream, but do not
    // forward transcript tool lifecycle, refresh the current-turn clock, or synthesize attention.
    // The discriminant is supplied by this provider adapter, not parsed from editor-controlled
    // message bytes, so persisted rows cannot promote themselves into the live path.
    if (provenance.source === 'control-plane-history') {
      observedToolPartByCallKey.set(callKey, part);
      foregroundToolTracker.observeToolPart({ part, source: 'history' });
      return;
    }

    if (!sidechainId) markTurnActivity();
    if (sidechainId) sidechainStreamSeenBySidechainId.add(sidechainId);

    if (!sidechainId && turnPromptActive) {
      turnLiveKnownToolCallKeys.add(callKey);
    }
    if (!sidechainId) foregroundToolTracker.observeToolPart({ part, source: 'live' });
    if (!sidechainId && !isTerminalStatus) {
      markOpenCodeSessionActive();
    }
    const messageID = part.messageID;
    const toolRaw = normalizeString(part.tool).trim();
    const toolLower = toolRaw.toLowerCase();
    observedToolPartByCallKey.set(callKey, part);
    const isChangeTitleTool =
      toolLower === preferredOpenCodeChangeTitleToolName.toLowerCase() || isChangeTitleToolNameAlias(toolLower);
    if (isChangeTitleTool) {
      if (!sidechainId && isTerminalStatus) settleThinkingAfterProviderWorkUpdate();
      return;
    }

    // Task sidechains must be registered without awaiting, because SSE consumers do not await
    // event handlers and related child-session events (questions/deltas) can arrive immediately.
    if (toolLower === 'task' || toolLower === 'subagent') {
      const metadata = asRecord(part.state.metadata) ?? {};
      const outputText = normalizeString(part.state.output);
      const remoteSessionId = extractOpenCodeTaskChildSessionId({ output: outputText, metadata });
      if (remoteSessionId && remoteSessionId !== sessionId && !completedBackgroundTaskCallKeys.has(callKey)) {
        if (sidechainIdByRemoteSessionId.get(remoteSessionId)?.sidechainId !== callId) {
          sidechainIdByRemoteSessionId.set(remoteSessionId, { sidechainId: callId });
        }
        if (metadata.background === true || asRecord(part.state.input)?.background === true
          || (metadata.status === 'running' && status === 'completed')) {
          backgroundTaskByRemoteSessionId.set(remoteSessionId, part);
        }
        pendingTaskChildSessionDiscoveryCallKeys.delete(callKey);
      } else if (isTerminalStatus) {
        pendingTaskChildSessionDiscoveryCallKeys.delete(callKey);
      } else {
        pendingTaskChildSessionDiscoveryCallKeys.add(callKey);
      }
    }

    const toolNameForAcp = resolveOpenCodeToolNameForAcp(toolRaw);
    const meta = buildSidechainMeta(
      { opencodeMessageId: messageID, opencodeRemoteSessionId: part.sessionID },
      part.sessionID,
      sidechainId,
    );
    const rawInput = (part.state as any).input ?? {};
    const hasMeaningfulInput = hasAnyMeaningfulInputFields(rawInput);
    const isBashLike = part.tool === 'bash' || part.tool === 'Bash' || part.tool === 'execute' || part.tool === 'Terminal';
    const commandHint = isBashLike ? extractBashCommandHint(rawInput) : '';
    let callForwarding = toolCallForwardingByCallKey.get(callKey);
    if (!callForwarding && (provenance.inputComplete || hasMeaningfulInput || commandHint || isTerminalStatus)) {
      // SSE handlers can overlap. Register the call before awaiting the stream flush so
      // further observations share its publication and a terminal result follows it.
      callForwarding = flushStreamWritersForSidechainBoundary(sidechainId)
        .catch((error) => {
          logger.debug('[OpenCodeServer] tool-call boundary transcript flush failed (non-fatal)', {
            error,
            sessionId: part.sessionID,
            messageId: messageID,
            callId,
          });
        })
        .then(() => {
          params.session.sendAgentMessage(
            provider,
            { type: 'tool-call', callId, name: toolNameForAcp, input: rawInput, id: randomUUID(), ...(sidechainId ? { sidechainId } : null) },
            { meta },
          );
        });
      toolCallForwardingByCallKey.set(callKey, callForwarding);
    }
    if (callForwarding) await callForwarding;

    const isBackgroundLaunch = (toolLower === 'task' || toolLower === 'subagent') && status === 'completed'
      && (asRecord(part.state.metadata)?.background === true || asRecord(part.state.metadata)?.status === 'running')
      && extractOpenCodeTaskChildSessionId({ output: normalizeString(part.state.output), metadata: part.state.metadata });
    if (isTerminalStatus && !isBackgroundLaunch && !toolResultSentByCallId.has(callKey)) {
      toolResultSentByCallId.add(callKey);
      if (status === 'completed') {
        const output = {
          output: normalizeString(part.state.output),
          title: normalizeString(part.state.title),
          metadata: asRecord(part.state.metadata) ?? {},
          attachments: Array.isArray((part.state as any).attachments) ? (part.state as any).attachments : undefined,
        };
        const fileDiff = extractOpenCodeFileDiff(output);
        if (fileDiff && observedTurnChangeCollectorEpoch === turnChangeCollectorEpoch) {
          turnChangeCollector.observeTextDiff({
            filePath: fileDiff.filePath,
            oldText: fileDiff.oldText,
            newText: fileDiff.newText,
            source: 'provider_tool',
            confidence: 'exact',
          });
        } else if (fileDiff) {
          logger.debug('[OpenCodeServer] Dropping stale tool diff after turn boundary (non-fatal)', {
            sessionId: part.sessionID,
            callId,
          });
        }
        params.session.sendAgentMessage(
          provider,
          { type: 'tool-result', callId, output, id: randomUUID(), ...(sidechainId ? { sidechainId } : null) },
          { meta },
        );

        if (toolLower === 'task' || toolLower === 'subagent') {
          const remoteSessionId = extractOpenCodeTaskChildSessionId({ output: output.output, metadata: output.metadata });
          if (remoteSessionId) {
            if (!pendingTaskSidechainImportsBySidechainId.has(callId)) {
              const importPromise = (async () => {
                if (sidechainStreamSeenBySidechainId.has(callId)) return;
                const c = await ensureClient();
                const imported = await importOpenCodeTaskSidechainBestEffort({
                  client: c,
                  session: params.session,
                  provider,
                  remoteSessionId,
                  sidechainId: callId,
                });
                if (imported) return;
                const fallback = output.output.replace(/<task_metadata>[\s\S]*?<\/task_metadata>/gi, '').trim();
                if (!fallback) return;
                await params.session.sendAgentMessageCommitted(
                  provider,
                  { type: 'message', message: fallback, sidechainId: callId },
                  { localId: randomUUID(), meta: { importedFrom: 'acp-sidechain', remoteSessionId, sidechainId: callId } },
                );
              })().catch((error) => {
                logger.infoFile('[OpenCodeServer] opencode_task_sidechain_import_failed', { phase: 'history_import' });
                logger.debug('[OpenCodeServer] Failed to import Task sidechain (non-fatal)', error);
              });

              pendingTaskSidechainImportsBySidechainId.set(callId, importPromise);
              void importPromise.finally(() => {
                if (pendingTaskSidechainImportsBySidechainId.get(callId) === importPromise) {
                  pendingTaskSidechainImportsBySidechainId.delete(callId);
                }
              });
            }
          }
        }
      } else {
        const metadata = asRecord(part.state.metadata);
        const error = normalizeString(part.state.error) || `${status || 'tool'} failed`;
        const output = {
          status: 'failed',
          error,
          ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : null),
        };
        params.session.sendAgentMessage(
          provider,
          { type: 'tool-result', callId, output, id: randomUUID(), isError: true, ...(sidechainId ? { sidechainId } : null) },
          { meta },
        );
      }
    }
    if (!sidechainId && isTerminalStatus) settleThinkingAfterProviderWorkUpdate();
  };

  const trackPendingTurnToolForwardingWork = (work: Promise<void>): Promise<void> => {
    const pendingWorkForObservedTurn = pendingTurnToolForwardingWork;
    pendingWorkForObservedTurn.add(work);
    return work.finally(() => {
      pendingWorkForObservedTurn.delete(work);
    });
  };

  const forwardLiveToolPart = (
    part: NonNullable<ReturnType<typeof parseOpenCodeToolPart>>,
    sidechainId: string | null,
    inputComplete = false,
  ): Promise<void> => {
    const observedEpoch = turnChangeCollectorEpoch;
    const work = sendToolFromPart(part, sidechainId, observedEpoch, { source: 'provider-live-subscription', inputComplete })
      .catch((error) => {
        logger.infoFile('[OpenCodeServer] opencode_live_tool_forwarding_failed');
        logger.debug('[OpenCodeServer] live tool forwarding failed', error);
      });
    void trackPendingTurnToolForwardingWork(work).finally(() => {
      if (observedEpoch === turnChangeCollectorEpoch && idleSignalSeen && turnPromptActive) {
        void maybeResolveTurnOnIdleSignal();
      }
    });
    return work;
  };

  const assertProviderRequestReplyAcknowledged = (
    acknowledged: boolean,
    kind: 'permissionReply' | 'questionReply' | 'questionReject',
    requestId: string,
  ): void => {
    if (acknowledged !== true) {
      throw new Error(`OpenCode ${kind} was not acknowledged for request ${requestId}`);
    }
  };

  const handleQuestionAsked = async (req: OpenCodeQuestionRequest) => {
    if (req.sessionID !== sessionId && !sidechainIdByRemoteSessionId.has(req.sessionID)) return;
    const child = sidechainIdByRemoteSessionId.get(req.sessionID);
    const questionIsStillCurrent = () => !child || sidechainIdByRemoteSessionId.get(req.sessionID) === child;

    const replyKey = `${req.sessionID}\u0000${req.id}`;
    const pendingRepliesForOwningTurn = pendingQuestionRepliesByKey ?? new Map<string, PendingQuestionReply>();
    pendingQuestionRepliesByKey = pendingRepliesForOwningTurn;
    const setPendingQuestionReply = (reply: PendingQuestionReply): void => {
      pendingRepliesForOwningTurn.set(replyKey, reply);
      if (child && questionIsStillCurrent()) {
        pendingQuestionRepliesByKey ??= new Map<string, PendingQuestionReply>();
        pendingQuestionRepliesByKey.set(replyKey, reply);
      }
    };
    const clearPendingQuestionReply = (): void => {
      pendingRepliesForOwningTurn.delete(replyKey);
      if (child) {
        pendingQuestionRepliesByKey?.delete(replyKey);
      }
    };
    const existingReply = pendingRepliesForOwningTurn.get(replyKey);
    if (existingReply) {
      const c = await ensureClient();
      if (!questionIsStillCurrent()) return;
      if (existingReply.kind === 'reject') {
        assertProviderRequestReplyAcknowledged(
          await c.questionReject({ requestId: req.id }),
          'questionReject',
          req.id,
        );
        clearPendingQuestionReply();
        return;
      }
      assertProviderRequestReplyAcknowledged(
        await c.questionReply({ requestId: req.id, answers: existingReply.answerArray }),
        'questionReply',
        req.id,
      );
      clearPendingQuestionReply();
      if (existingReply.emitToolResult) {
        params.session.sendAgentMessage(provider, {
          type: 'tool-result',
          callId: req.id,
          output: { answers: existingReply.answers },
          id: randomUUID(),
        });
      }
      return;
    }

    const isParentRequest = req.sessionID === sessionId;
    if (isParentRequest) {
      setThinking(false);
      clearIdleSignalState();
      if (turnPromptActive) markTurnActivity();
    }

    const questions = req.questions
      .map((q) => (asRecord(q) ?? null))
      .filter(Boolean) as Array<Record<string, unknown>>;

    if (questions.length > 0 && questions.every(openCodeQuestionRecordLooksLikeInternalTitleUpdate)) {
      const answerArray = questions.map(() => ['OK']);
      const c = await ensureClient();
      if (!questionIsStillCurrent()) return;
      setPendingQuestionReply({
        kind: 'reply',
        answers: {},
        answerArray,
        emitToolResult: false,
      });
      assertProviderRequestReplyAcknowledged(
        await c.questionReply({ requestId: req.id, answers: answerArray }),
        'questionReply',
        req.id,
      );
      clearPendingQuestionReply();
      return;
    }

    if (isParentRequest) params.session.sendAgentMessage(provider, { type: 'task_started', id: ensureActiveLifecycleMarkerId() });

    const askUserQuestionInput = {
      ...(child ? { sessionId: req.sessionID } : {}),
      questions: questions.map((q) => ({
        question: normalizeString(q.question),
        header: normalizeString(q.header),
        ...(() => {
          const rawOptions = Array.isArray(q.options) ? q.options : [];
          const options = rawOptions
            .map((opt) => (asRecord(opt) ?? null))
            .filter((opt): opt is Record<string, unknown> => Boolean(opt))
            .map((opt) => ({
              label: normalizeString(opt.label),
              description: normalizeString(opt.description),
            }))
            .filter((opt) => opt.label.trim().length > 0);

          // OpenCode represents some freeform prompts as a single “type now” option with a `locations` field,
          // but Happier’s AskUserQuestion should treat these as typed answers (not a real selection).
          const hasLocations = Array.isArray((q as any).locations);
          // Released V2 `custom: true` alongside options projects an explicit `freeform` marker
          // (options plus free-text escape hatch). Preserve it verbatim: the existing hint/location
          // heuristics must not strip a producer-declared freeform capability.
          const incomingFreeformRaw = (q as any).freeform;
          const hasExplicitFreeform =
            incomingFreeformRaw === true ||
            (incomingFreeformRaw !== false &&
              incomingFreeformRaw !== null &&
              incomingFreeformRaw !== undefined &&
              typeof incomingFreeformRaw === 'object' &&
              !Array.isArray(incomingFreeformRaw));
          if (hasExplicitFreeform) {
            const freeformRecord = asRecord(incomingFreeformRaw) ?? {};
            const placeholder = normalizeString(freeformRecord.placeholder);
            const description = normalizeString(freeformRecord.description);
            return {
              options,
              freeform: {
                ...(placeholder ? { placeholder } : {}),
                ...(description ? { description } : {}),
              },
            };
          }
          const hintOption = options.find((opt) => looksLikeFreeformQuestionHintLabel(opt.label)) ?? null;
          const isSingleOptionHint = options.length === 1 && hintOption !== null;

          // If the question offers multiple suggestions plus a freeform “type your own answer” option, model it as:
          // - structured options (excluding the hint option)
          // - plus a freeform text input (placeholder/description taken from the hint option)
          if (q.multiple !== true && hintOption !== null && options.length > 1) {
            const placeholder = hintOption.label.trim();
            const description = hintOption.description.trim();
            return {
              options: options.filter((opt) => opt !== hintOption),
              ...(placeholder || description
                ? { freeform: { ...(placeholder ? { placeholder } : null), ...(description ? { description } : null) } }
                : null),
            };
          }

          const isFreeform = hasLocations || options.length === 0 || (q.multiple !== true && isSingleOptionHint);
          if (!isFreeform) return { options };

          const placeholder = hintOption?.label?.trim() ?? '';
          const description = hintOption?.description?.trim() ?? '';
          return {
            options: [],
            ...(placeholder || description
              ? { freeform: { ...(placeholder ? { placeholder } : null), ...(description ? { description } : null) } }
              : null),
          };
        })(),
        multiSelect: q.multiple === true,
      })),
    };

    const awaitingUserResponseEpoch = isParentRequest ? turnAwaitingUserResponseEpoch : null;
    if (isParentRequest) {
      turnAwaitingUserResponseCount += 1;
      syncInFlightSteerState();
    }
    let decision: Awaited<ReturnType<typeof params.permissionHandler.handleToolCall>>;
    try {
      decision = await params.permissionHandler.handleToolCall(req.id, 'AskUserQuestion', askUserQuestionInput);
    } catch (error) {
      if (!questionIsStillCurrent()) return;
      logger.debug('[OpenCodeServer] question handler threw; rejecting question request (fail-closed)', {
        requestId: req.id,
        sessionId: req.sessionID,
      }, error);
      params.session.sendAgentMessage(provider, {
        type: 'message',
        message: 'Question request handling failed. For safety, the request was rejected.',
      });
      setPendingQuestionReply({ kind: 'reject' });
      try {
        const c = await ensureClient();
        if (!questionIsStillCurrent()) return;
        assertProviderRequestReplyAcknowledged(
          await c.questionReject({ requestId: req.id }),
          'questionReject',
          req.id,
        );
        clearPendingQuestionReply();
      } catch (replyError) {
        logger.debug('[OpenCodeServer] failed to reject question request after handler error', {
          requestId: req.id,
          sessionId: req.sessionID,
        }, replyError);
        throw replyError;
      }
      return;
    } finally {
      if (isParentRequest && turnAwaitingUserResponseEpoch === awaitingUserResponseEpoch) {
        turnAwaitingUserResponseCount = Math.max(0, turnAwaitingUserResponseCount - 1);
        syncInFlightSteerState();
      }
    }
    if (!questionIsStillCurrent()) return;
    if (decision.decision === 'approved' || decision.decision === 'approved_for_session' || decision.decision === 'approved_execpolicy_amendment') {
      const answersByKey = decision.answers;
      const answers = answersByKey && typeof answersByKey === 'object' && !Array.isArray(answersByKey) ? answersByKey : {};
      const answerArray = buildQuestionAnswersArray({ questions, answersByQuestionKey: answers });
      setPendingQuestionReply({
        kind: 'reply',
        answers,
        answerArray,
        emitToolResult: true,
      });
      const c = await ensureClient();
      if (!questionIsStillCurrent()) return;
      assertProviderRequestReplyAcknowledged(
        await c.questionReply({ requestId: req.id, answers: answerArray }),
        'questionReply',
        req.id,
      );
      clearPendingQuestionReply();
      params.session.sendAgentMessage(provider, {
        type: 'tool-result',
        callId: req.id,
        output: { answers },
        id: randomUUID(),
      });
      return;
    }

    setPendingQuestionReply({ kind: 'reject' });
    const c = await ensureClient();
    if (!questionIsStillCurrent()) return;
    assertProviderRequestReplyAcknowledged(
      await c.questionReject({ requestId: req.id }),
      'questionReject',
      req.id,
    );
    clearPendingQuestionReply();
  };

  const handlePermissionAsked = async (req: OpenCodePermissionRequest) => {
    if (req.sessionID !== sessionId && !sidechainIdByRemoteSessionId.has(req.sessionID)) return;
    const child = sidechainIdByRemoteSessionId.get(req.sessionID);
    const permissionIsStillCurrent = () => !child || sidechainIdByRemoteSessionId.get(req.sessionID) === child;
    const replyKey = `${req.sessionID}\u0000${req.id}`;
    const pendingRepliesForOwningTurn = pendingPermissionRepliesByKey ?? new Map<string, PendingPermissionReply>();
    pendingPermissionRepliesByKey = pendingRepliesForOwningTurn;
    const approvedMetaForOwningTurn = approvedPermissionRequestMetaByKey ?? new Map<string, ApprovedPermissionRequestMeta>();
    approvedPermissionRequestMetaByKey = approvedMetaForOwningTurn;
    const setPendingPermissionReply = (entry: PendingPermissionReply): void => {
      pendingRepliesForOwningTurn.set(replyKey, entry);
      if (child && permissionIsStillCurrent()) {
        pendingPermissionRepliesByKey ??= new Map<string, PendingPermissionReply>();
        pendingPermissionRepliesByKey.set(replyKey, entry);
      }
    };
    const clearPendingPermissionReply = (): void => {
      pendingRepliesForOwningTurn.delete(replyKey);
      if (child) {
        pendingPermissionRepliesByKey?.delete(replyKey);
      }
    };
    const setApprovedPermissionRequestMeta = (meta: ApprovedPermissionRequestMeta): void => {
      approvedMetaForOwningTurn.set(replyKey, meta);
      if (child && permissionIsStillCurrent()) {
        approvedPermissionRequestMetaByKey ??= new Map<string, ApprovedPermissionRequestMeta>();
        approvedPermissionRequestMetaByKey.set(replyKey, meta);
      }
    };
    const clearApprovedPermissionRequestMeta = (): void => {
      approvedMetaForOwningTurn.delete(replyKey);
      if (child) {
        approvedPermissionRequestMetaByKey?.delete(replyKey);
      }
    };
    const getApprovedPermissionRequestMeta = (): ApprovedPermissionRequestMeta | undefined => (
      approvedMetaForOwningTurn.get(replyKey) ?? (child ? approvedPermissionRequestMetaByKey?.get(replyKey) : undefined)
    );
    const sendRecordedPermissionReply = async (
      clientToUse: OpenCodeServerRuntimeClient,
      entry: PendingPermissionReply,
    ): Promise<void> => {
      const hasDenialOverride = Boolean(
        entry.reply === 'reject' && entry.approvedRequestMeta && entry.denialOverrideReason,
      );
      if (hasDenialOverride && entry.approvedRequestMeta && entry.denialOverrideReason) {
        // Retain conversion metadata until durable denial admission succeeds so recovery retries
        // durable admission before dispatching `reject` to OpenCode.
        setPendingPermissionReply(entry);
        await params.permissionHandler.recordCompletedDenial?.(
          entry.approvedRequestMeta.requestId,
          entry.approvedRequestMeta.toolName,
          entry.approvedRequestMeta.toolInput,
          entry.denialOverrideReason,
        );
        if (!permissionIsStillCurrent() || !parentRequestStillCurrent()) return;
        setPendingPermissionReply({ reply: 'reject' });
        clearApprovedPermissionRequestMeta();
      } else {
        setPendingPermissionReply(entry);
      }
      assertProviderRequestReplyAcknowledged(
        await clientToUse.permissionReply({ requestId: req.id, reply: entry.reply }),
        'permissionReply',
        req.id,
      );
      clearPendingPermissionReply();
      clearApprovedPermissionRequestMeta();
    };
    const isParentRequest = req.sessionID === sessionId;
    const requestParentEpoch = parentRequestEpoch;
    const awaitingUserResponseEpoch = isParentRequest ? turnAwaitingUserResponseEpoch : null;
    const parentRequestStillCurrent = (): boolean => (
      !isParentRequest
      || (
        req.sessionID === sessionId
        && parentRequestEpoch === requestParentEpoch
        && turnAwaitingUserResponseEpoch === awaitingUserResponseEpoch
      )
    );
    const existingReply = pendingRepliesForOwningTurn.get(replyKey);
    if (existingReply) {
      const c = await ensureClient();
      if (!permissionIsStillCurrent() || !parentRequestStillCurrent()) return;
      const currentMode = params.getPermissionMode?.() ?? 'default';
      const effectiveEntry: PendingPermissionReply = (
        existingReply.reply === 'once' && (currentMode === 'read-only' || currentMode === 'plan')
      )
        ? {
          reply: 'reject',
          ...(existingReply.approvedRequestMeta ? { approvedRequestMeta: existingReply.approvedRequestMeta } : {}),
          denialOverrideReason: `Rejected because permission mode switched to ${currentMode}`,
        }
        : existingReply;
      await sendRecordedPermissionReply(c, effectiveEntry);
      return;
    }
    if (isParentRequest) {
      setThinking(false);
      clearIdleSignalState();
      if (turnPromptActive) markTurnActivity();
    }

    const c = await ensureClient();
    if (!permissionIsStillCurrent() || !parentRequestStillCurrent()) return;
    const mode = params.getPermissionMode?.() ?? 'default';
    // Mirror Happier permission mode semantics for provider-native permission prompts.
    if (mode === 'read-only' || mode === 'plan') {
      const priorApprovedMeta = getApprovedPermissionRequestMeta();
      await sendRecordedPermissionReply(c, {
        reply: 'reject',
        ...(priorApprovedMeta ? {
          approvedRequestMeta: priorApprovedMeta,
          denialOverrideReason: `Rejected because permission mode switched to ${mode}`,
        } : {}),
      });
      return;
    }
    if (mode === 'yolo' || mode === 'acceptEdits' || mode === 'bypassPermissions') {
      // Do not cache mode-derived automatic approvals: if delivery fails and the session switches
      // to a stricter mode (`read-only`, `plan`, or `default`) before retry, revalidate the mode
      // rather than replaying a stale permissive-mode approval.
      assertProviderRequestReplyAcknowledged(
        await c.permissionReply({ requestId: req.id, reply: 'once' }),
        'permissionReply',
        req.id,
      );
      clearApprovedPermissionRequestMeta();
      return;
    }

    let decision: Awaited<ReturnType<typeof params.permissionHandler.handleToolCall>>;
    let resolvedRequestMeta: ApprovedPermissionRequestMeta | null = null;
    try {
      const resolved = await resolvePermissionAskedToolBridge(req);
      if (!permissionIsStillCurrent() || !parentRequestStillCurrent()) return;
      resolvedRequestMeta = {
        requestId: resolved.localRequestId,
        toolName: resolved.toolName,
        toolInput: resolved.toolInput,
      };
      if (isParentRequest) {
        turnAwaitingUserResponseCount += 1;
        syncInFlightSteerState();
      }
      try {
        decision = await params.permissionHandler.handleToolCall(
          resolved.localRequestId,
          resolved.toolName,
          resolved.toolInput,
        );
      } finally {
        if (isParentRequest && turnAwaitingUserResponseEpoch === awaitingUserResponseEpoch) {
          turnAwaitingUserResponseCount = Math.max(0, turnAwaitingUserResponseCount - 1);
          syncInFlightSteerState();
        }
      }
    } catch (error) {
      if (!permissionIsStillCurrent()) return;
      setPendingPermissionReply({ reply: 'reject' });
      logger.debug('[OpenCodeServer] permission handler threw; rejecting permission request (fail-closed)', {
        requestId: req.id,
        permission: req.permission,
        sessionId: req.sessionID,
      }, error);
      params.session.sendAgentMessage(provider, {
        type: 'message',
        message: 'Permission request handling failed. For safety, the request was rejected.',
      });
      try {
        assertProviderRequestReplyAcknowledged(
          await c.permissionReply({ requestId: req.id, reply: 'reject' }),
          'permissionReply',
          req.id,
        );
        clearPendingPermissionReply();
        clearApprovedPermissionRequestMeta();
      } catch (replyError) {
        logger.debug('[OpenCodeServer] failed to reject permission request after handler error (non-fatal)', {
          requestId: req.id,
          sessionId: req.sessionID,
        }, replyError);
        throw replyError;
      }
      return;
    }

    const decisionWasExplicit = resolvedRequestMeta !== null
      && typeof params.permissionHandler.consumeExplicitUserDecision === 'function'
      ? params.permissionHandler.consumeExplicitUserDecision(resolvedRequestMeta.requestId)
      : true;
    if (!permissionIsStillCurrent()) return;

    if (
      decision.decision === 'approved_for_session'
      || decision.decision === 'approved'
      || decision.decision === 'approved_execpolicy_amendment'
    ) {
      if (resolvedRequestMeta) {
        setApprovedPermissionRequestMeta(resolvedRequestMeta);
      }
      const currentMode = params.getPermissionMode?.() ?? 'default';
      if (currentMode === 'read-only' || currentMode === 'plan') {
        await sendRecordedPermissionReply(c, {
          reply: 'reject',
          ...(resolvedRequestMeta ? { approvedRequestMeta: resolvedRequestMeta } : {}),
          denialOverrideReason: `Rejected because permission mode switched to ${currentMode}`,
        });
        return;
      }
      // Happier owns "always allow" persistence and scope. Always reply "once" to OpenCode so
      // vendor-side approvals never leak across sessions via a shared server process.
      // Only cache explicit user approvals on this exact request; policy/allowlist/mode-derived
      // automatic approvals must revalidate against the current permission mode on retry.
      if (decisionWasExplicit) {
        await sendRecordedPermissionReply(c, {
          reply: 'once',
          ...(resolvedRequestMeta ? { approvedRequestMeta: resolvedRequestMeta } : {}),
        });
      } else {
        assertProviderRequestReplyAcknowledged(
          await c.permissionReply({ requestId: req.id, reply: 'once' }),
          'permissionReply',
          req.id,
        );
        clearApprovedPermissionRequestMeta();
      }
      return;
    }
    await sendRecordedPermissionReply(c, { reply: 'reject' });
  };

  const ensureHandledPermissionIds = (): Set<string> => {
    if (!handledPermissionIds) handledPermissionIds = new Set<string>();
    return handledPermissionIds;
  };

  const ensureHandledQuestionIds = (): Set<string> => {
    if (!handledQuestionIds) handledQuestionIds = new Set<string>();
    return handledQuestionIds;
  };

  const ensureInFlightPermissionIds = (): Set<string> => {
    if (!inFlightPermissionIds) inFlightPermissionIds = new Set<string>();
    return inFlightPermissionIds;
  };

  const ensureInFlightQuestionIds = (): Set<string> => {
    if (!inFlightQuestionIds) inFlightQuestionIds = new Set<string>();
    return inFlightQuestionIds;
  };

  const ensureUnconfirmedPermissionBlockerIds = (): Set<string> => {
    if (!unconfirmedPermissionBlockerIds) unconfirmedPermissionBlockerIds = new Set<string>();
    return unconfirmedPermissionBlockerIds;
  };

  const ensureUnconfirmedQuestionBlockerIds = (): Set<string> => {
    if (!unconfirmedQuestionBlockerIds) unconfirmedQuestionBlockerIds = new Set<string>();
    return unconfirmedQuestionBlockerIds;
  };

  const handleQuestionAskedBestEffort = (
    req: OpenCodeQuestionRequest,
    opts?: Readonly<{ fromInventoryRefresh?: boolean }>,
  ) => {
    const isParentRequest = req.sessionID === sessionId;
    const owningChild = !isParentRequest ? sidechainIdByRemoteSessionId.get(req.sessionID) : undefined;
    if (!isParentRequest && !owningChild) return;
    const requestKey = `${req.sessionID}\u0000${req.id}`;
    if (isParentRequest) {
      const handled = ensureHandledQuestionIds();
      const inFlight = ensureInFlightQuestionIds();
      const unconfirmed = ensureUnconfirmedQuestionBlockerIds();
      if (handled.has(req.id) || inFlight.has(req.id) || (!opts?.fromInventoryRefresh && unconfirmed.has(req.id))) return;
      const wasAlreadyUnconfirmed = unconfirmed.has(req.id);
      if (turnPromptActive && idleSignalSeen) {
        clearIdleSignalState();
        clearIdleWithoutTerminalAssistantTimer();
      }
      inFlight.add(req.id);
      syncInFlightSteerState();
      let replyAcknowledged = false;
      void handleQuestionAsked(req)
        .then(() => {
          handled.add(req.id);
          unconfirmed.delete(req.id);
          if (unconfirmed === unconfirmedQuestionBlockerIds) {
            unconfirmedQuestionAttemptGenByKey.delete(requestKey);
          }
          if (!hasPendingRequestReplyRecovery()) {
            clearRequestReplyRecoveryTimer();
          }
          replyAcknowledged = true;
        })
        .catch((error) => {
          logger.debug('[OpenCodeServer] question handler failed (non-fatal)', error);
        })
        .finally(() => {
          inFlight.delete(req.id);
          if (!replyAcknowledged && !handled.has(req.id) && req.sessionID === sessionId) {
            unconfirmed.add(req.id);
            if (unconfirmed === unconfirmedQuestionBlockerIds) {
              requestReplyAttemptGeneration += 1;
              unconfirmedQuestionAttemptGenByKey.set(requestKey, requestReplyAttemptGeneration);
              if (!wasAlreadyUnconfirmed) {
                logger.warnFile('[OpenCodeServer] Parent question reply failed; scheduling recovery retry', {
                  sessionId: req.sessionID,
                  requestId: req.id,
                });
              }
              if (!opts?.fromInventoryRefresh || !wasAlreadyUnconfirmed) {
                scheduleAuthoritativeRequestInventoryRefresh?.();
              } else {
                scheduleRequestReplyRecoveryBackoff();
              }
            }
          }
          syncInFlightSteerState();
        });
      return;
    }

    if (
      handledChildQuestionReplyKeys.has(requestKey)
      || inFlightChildQuestionReplyKeys.has(requestKey)
      || (!opts?.fromInventoryRefresh && unconfirmedChildQuestionReplyKeys.has(requestKey))
    ) return;
    const wasAlreadyUnconfirmed = unconfirmedChildQuestionReplyKeys.has(requestKey);
    const attemptToken = {};
    inFlightChildQuestionReplyKeys.set(requestKey, attemptToken);
    let replyAcknowledged = false;
    void handleQuestionAsked(req)
      .then(() => {
        if (sidechainIdByRemoteSessionId.get(req.sessionID) === owningChild) {
          handledChildQuestionReplyKeys.add(requestKey);
          unconfirmedChildQuestionReplyKeys.delete(requestKey);
          unconfirmedQuestionAttemptGenByKey.delete(requestKey);
          if (!hasPendingRequestReplyRecovery()) {
            clearRequestReplyRecoveryTimer();
          }
        }
        replyAcknowledged = true;
      })
      .catch((error) => {
        logger.debug('[OpenCodeServer] question handler failed (non-fatal)', error);
      })
      .finally(() => {
        if (inFlightChildQuestionReplyKeys.get(requestKey) === attemptToken) {
          inFlightChildQuestionReplyKeys.delete(requestKey);
        }
        if (
          !replyAcknowledged
          && !handledChildQuestionReplyKeys.has(requestKey)
          && sidechainIdByRemoteSessionId.get(req.sessionID) === owningChild
        ) {
          if (!wasAlreadyUnconfirmed) {
            logger.warnFile('[OpenCodeServer] Child question reply failed; scheduling recovery retry', {
              sessionId: req.sessionID,
              requestId: req.id,
            });
          }
          unconfirmedChildQuestionReplyKeys.add(requestKey);
          requestReplyAttemptGeneration += 1;
          unconfirmedQuestionAttemptGenByKey.set(requestKey, requestReplyAttemptGeneration);
          if (!opts?.fromInventoryRefresh || !wasAlreadyUnconfirmed) {
            scheduleAuthoritativeRequestInventoryRefresh?.();
          } else {
            scheduleRequestReplyRecoveryBackoff();
          }
        }
      });
  };

  const handlePermissionAskedBestEffort = (
    req: OpenCodePermissionRequest,
    opts?: Readonly<{ fromInventoryRefresh?: boolean }>,
  ) => {
    const isParentRequest = req.sessionID === sessionId;
    const owningChild = !isParentRequest ? sidechainIdByRemoteSessionId.get(req.sessionID) : undefined;
    if (!isParentRequest && !owningChild) return;
    const requestKey = `${req.sessionID}\u0000${req.id}`;
    if (isParentRequest) {
      const handled = ensureHandledPermissionIds();
      const inFlight = ensureInFlightPermissionIds();
      const unconfirmed = ensureUnconfirmedPermissionBlockerIds();
      if (handled.has(req.id) || inFlight.has(req.id) || (!opts?.fromInventoryRefresh && unconfirmed.has(req.id))) return;
      const wasAlreadyUnconfirmed = unconfirmed.has(req.id);
      if (turnPromptActive && idleSignalSeen) {
        clearIdleSignalState();
        clearIdleWithoutTerminalAssistantTimer();
      }
      inFlight.add(req.id);
      syncInFlightSteerState();
      let replyAcknowledged = false;
      void handlePermissionAsked(req)
        .then(() => {
          handled.add(req.id);
          unconfirmed.delete(req.id);
          if (unconfirmed === unconfirmedPermissionBlockerIds) {
            unconfirmedPermissionAttemptGenByKey.delete(requestKey);
          }
          if (!hasPendingRequestReplyRecovery()) {
            clearRequestReplyRecoveryTimer();
          }
          replyAcknowledged = true;
        })
        .catch((error) => {
          logger.debug('[OpenCodeServer] permission handler failed (non-fatal)', error);
        })
        .finally(() => {
          inFlight.delete(req.id);
          if (!replyAcknowledged && !handled.has(req.id) && req.sessionID === sessionId) {
            unconfirmed.add(req.id);
            if (unconfirmed === unconfirmedPermissionBlockerIds) {
              requestReplyAttemptGeneration += 1;
              unconfirmedPermissionAttemptGenByKey.set(requestKey, requestReplyAttemptGeneration);
              if (!wasAlreadyUnconfirmed) {
                logger.warnFile('[OpenCodeServer] Parent permission reply failed; scheduling recovery retry', {
                  sessionId: req.sessionID,
                  requestId: req.id,
                });
              }
              if (!opts?.fromInventoryRefresh || !wasAlreadyUnconfirmed) {
                scheduleAuthoritativeRequestInventoryRefresh?.();
              } else {
                scheduleRequestReplyRecoveryBackoff();
              }
            }
          }
          syncInFlightSteerState();
        });
      return;
    }

    if (
      handledChildPermissionReplyKeys.has(requestKey)
      || inFlightChildPermissionReplyKeys.has(requestKey)
      || (!opts?.fromInventoryRefresh && unconfirmedChildPermissionReplyKeys.has(requestKey))
    ) return;
    const wasAlreadyUnconfirmed = unconfirmedChildPermissionReplyKeys.has(requestKey);
    const attemptToken = {};
    inFlightChildPermissionReplyKeys.set(requestKey, attemptToken);
    let replyAcknowledged = false;
    void handlePermissionAsked(req)
      .then(() => {
        if (sidechainIdByRemoteSessionId.get(req.sessionID) === owningChild) {
          handledChildPermissionReplyKeys.add(requestKey);
          unconfirmedChildPermissionReplyKeys.delete(requestKey);
          unconfirmedPermissionAttemptGenByKey.delete(requestKey);
          if (!hasPendingRequestReplyRecovery()) {
            clearRequestReplyRecoveryTimer();
          }
        }
        replyAcknowledged = true;
      })
      .catch((error) => {
        logger.debug('[OpenCodeServer] permission handler failed (non-fatal)', error);
      })
      .finally(() => {
        if (inFlightChildPermissionReplyKeys.get(requestKey) === attemptToken) {
          inFlightChildPermissionReplyKeys.delete(requestKey);
        }
        if (
          !replyAcknowledged
          && !handledChildPermissionReplyKeys.has(requestKey)
          && sidechainIdByRemoteSessionId.get(req.sessionID) === owningChild
        ) {
          if (!wasAlreadyUnconfirmed) {
            logger.warnFile('[OpenCodeServer] Child permission reply failed; scheduling recovery retry', {
              sessionId: req.sessionID,
              requestId: req.id,
            });
          }
          unconfirmedChildPermissionReplyKeys.add(requestKey);
          requestReplyAttemptGeneration += 1;
          unconfirmedPermissionAttemptGenByKey.set(requestKey, requestReplyAttemptGeneration);
          if (!opts?.fromInventoryRefresh || !wasAlreadyUnconfirmed) {
            scheduleAuthoritativeRequestInventoryRefresh?.();
          } else {
            scheduleRequestReplyRecoveryBackoff();
          }
        }
      });
  };

  scheduleAuthoritativeRequestInventoryRefresh = () => {
    if (!sessionId) return;
    if (authoritativeRequestInventoryRefreshInFlight) {
      authoritativeRequestInventoryRefreshRerunRequested = true;
      return;
    }
    const refreshSessionId = sessionId;
    const refreshParentRequestEpoch = parentRequestEpoch;
    const refreshReadAttemptGen = requestReplyAttemptGeneration;
    const unconfirmedPermIdsBeforeRead = new Set(unconfirmedPermissionBlockerIds ?? []);
    const unconfirmedQuestionIdsBeforeRead = new Set(unconfirmedQuestionBlockerIds ?? []);
    const unconfirmedChildPermKeysBeforeRead = new Set(unconfirmedChildPermissionReplyKeys);
    const unconfirmedChildQuestionKeysBeforeRead = new Set(unconfirmedChildQuestionReplyKeys);
    authoritativeRequestInventoryRefreshRerunRequested = false;
    let needsRecoveryBackoff = false;
    let work: Promise<void> | null = null;
    work = (async () => {
      const c = await ensureClient();
      const [permissionsResult, questionsResult] = await Promise.allSettled([
        c.permissionList(),
        c.questionList(),
      ]);
      if (
        authoritativeRequestInventoryRefreshInFlight !== work
        || c !== client
        || sessionId !== refreshSessionId
      ) {
        return;
      }
      const isSameParentTurn = parentRequestEpoch === refreshParentRequestEpoch;

      if (permissionsResult.status === 'fulfilled') {
        const activeParentPermissionIds = new Set<string>();
        const activeChildPermissionKeys = new Set<string>();
        for (const raw of permissionsResult.value) {
          const request = parsePermissionRequest(raw);
          if (!request) continue;
          if (request.sessionID === sessionId) {
            const parentKey = `${request.sessionID}\u0000${request.id}`;
            activeParentPermissionIds.add(request.id);
            if (isSameParentTurn) {
              if (
                unconfirmedPermissionBlockerIds?.has(request.id)
                && (
                  !unconfirmedPermIdsBeforeRead.has(request.id)
                  || (unconfirmedPermissionAttemptGenByKey.get(parentKey) ?? 0) > refreshReadAttemptGen
                )
              ) {
                authoritativeRequestInventoryRefreshRerunRequested = true;
                continue;
              }
              handlePermissionAskedBestEffort(request, { fromInventoryRefresh: true });
            }
          } else if (sidechainIdByRemoteSessionId.has(request.sessionID)) {
            const childKey = `${request.sessionID}\u0000${request.id}`;
            activeChildPermissionKeys.add(childKey);
            if (
              unconfirmedChildPermissionReplyKeys.has(childKey)
              && (
                !unconfirmedChildPermKeysBeforeRead.has(childKey)
                || (unconfirmedPermissionAttemptGenByKey.get(childKey) ?? 0) > refreshReadAttemptGen
              )
            ) {
              authoritativeRequestInventoryRefreshRerunRequested = true;
              continue;
            }
            handlePermissionAskedBestEffort(request, { fromInventoryRefresh: true });
          }
        }
        const finalizeClearedPermissionRequest = (entryKey: string): void => {
          pendingPermissionRepliesByKey?.delete(entryKey);
          approvedPermissionRequestMetaByKey?.delete(entryKey);
          unconfirmedPermissionAttemptGenByKey.delete(entryKey);
        };
        if (isSameParentTurn && unconfirmedPermissionBlockerIds && unconfirmedPermIdsBeforeRead.size > 0) {
          for (const id of unconfirmedPermIdsBeforeRead) {
            const parentKey = `${refreshSessionId}\u0000${id}`;
            if (inFlightPermissionIds?.has(id)) continue;
            if ((unconfirmedPermissionAttemptGenByKey.get(parentKey) ?? 0) > refreshReadAttemptGen) {
              authoritativeRequestInventoryRefreshRerunRequested = true;
              continue;
            }
            if (!activeParentPermissionIds.has(id)) {
              unconfirmedPermissionBlockerIds.delete(id);
              finalizeClearedPermissionRequest(parentKey);
            }
          }
          syncInFlightSteerState();
        }
        for (const key of unconfirmedChildPermKeysBeforeRead) {
          if (inFlightChildPermissionReplyKeys.has(key)) continue;
          if ((unconfirmedPermissionAttemptGenByKey.get(key) ?? 0) > refreshReadAttemptGen) {
            authoritativeRequestInventoryRefreshRerunRequested = true;
            continue;
          }
          if (!activeChildPermissionKeys.has(key)) {
            unconfirmedChildPermissionReplyKeys.delete(key);
            finalizeClearedPermissionRequest(key);
          }
        }
      } else {
        if (
          (unconfirmedPermissionBlockerIds?.size ?? 0) > 0
          || unconfirmedChildPermissionReplyKeys.size > 0
        ) {
          needsRecoveryBackoff = true;
        }
        logger.debug('[OpenCodeServer] failed to refresh active permission requests (non-fatal)', {
          sessionId,
          error: permissionsResult.reason,
        });
      }

      if (questionsResult.status === 'fulfilled') {
        const activeParentQuestionIds = new Set<string>();
        const activeChildQuestionKeys = new Set<string>();
        for (const raw of questionsResult.value) {
          const request = parseQuestionRequest(raw);
          if (!request) continue;
          if (request.sessionID === sessionId) {
            const parentKey = `${request.sessionID}\u0000${request.id}`;
            activeParentQuestionIds.add(request.id);
            if (isSameParentTurn) {
              if (
                unconfirmedQuestionBlockerIds?.has(request.id)
                && (
                  !unconfirmedQuestionIdsBeforeRead.has(request.id)
                  || (unconfirmedQuestionAttemptGenByKey.get(parentKey) ?? 0) > refreshReadAttemptGen
                )
              ) {
                authoritativeRequestInventoryRefreshRerunRequested = true;
                continue;
              }
              handleQuestionAskedBestEffort(request, { fromInventoryRefresh: true });
            }
          } else if (sidechainIdByRemoteSessionId.has(request.sessionID)) {
            const childKey = `${request.sessionID}\u0000${request.id}`;
            activeChildQuestionKeys.add(childKey);
            if (
              unconfirmedChildQuestionReplyKeys.has(childKey)
              && (
                !unconfirmedChildQuestionKeysBeforeRead.has(childKey)
                || (unconfirmedQuestionAttemptGenByKey.get(childKey) ?? 0) > refreshReadAttemptGen
              )
            ) {
              authoritativeRequestInventoryRefreshRerunRequested = true;
              continue;
            }
            handleQuestionAskedBestEffort(request, { fromInventoryRefresh: true });
          }
        }
        if (isSameParentTurn && unconfirmedQuestionBlockerIds && unconfirmedQuestionIdsBeforeRead.size > 0) {
          for (const id of unconfirmedQuestionIdsBeforeRead) {
            const parentKey = `${refreshSessionId}\u0000${id}`;
            if (inFlightQuestionIds?.has(id)) continue;
            if ((unconfirmedQuestionAttemptGenByKey.get(parentKey) ?? 0) > refreshReadAttemptGen) {
              authoritativeRequestInventoryRefreshRerunRequested = true;
              continue;
            }
            if (!activeParentQuestionIds.has(id)) {
              unconfirmedQuestionBlockerIds.delete(id);
              unconfirmedQuestionAttemptGenByKey.delete(parentKey);
            }
          }
          syncInFlightSteerState();
        }
        for (const key of unconfirmedChildQuestionKeysBeforeRead) {
          if (inFlightChildQuestionReplyKeys.has(key)) continue;
          if ((unconfirmedQuestionAttemptGenByKey.get(key) ?? 0) > refreshReadAttemptGen) {
            authoritativeRequestInventoryRefreshRerunRequested = true;
            continue;
          }
          if (!activeChildQuestionKeys.has(key)) {
            unconfirmedChildQuestionReplyKeys.delete(key);
            unconfirmedQuestionAttemptGenByKey.delete(key);
          }
        }
      } else {
        if (
          (unconfirmedQuestionBlockerIds?.size ?? 0) > 0
          || unconfirmedChildQuestionReplyKeys.size > 0
        ) {
          needsRecoveryBackoff = true;
        }
        logger.debug('[OpenCodeServer] failed to refresh active question requests (non-fatal)', {
          sessionId,
          error: questionsResult.reason,
        });
      }
      if (!hasPendingRequestReplyRecovery()) {
        clearRequestReplyRecoveryTimer();
      }
    })();
    authoritativeRequestInventoryRefreshInFlight = work;
    void work
      .catch((error) => {
        if (hasPendingRequestReplyRecovery()) {
          needsRecoveryBackoff = true;
        }
        logger.debug('[OpenCodeServer] active request inventory refresh failed (non-fatal)', {
          sessionId,
          error,
        });
      })
      .finally(() => {
        if (authoritativeRequestInventoryRefreshInFlight === work) {
          authoritativeRequestInventoryRefreshInFlight = null;
          if (authoritativeRequestInventoryRefreshRerunRequested && sessionId) {
            authoritativeRequestInventoryRefreshRerunRequested = false;
            scheduleAuthoritativeRequestInventoryRefresh?.();
          } else if (needsRecoveryBackoff && hasPendingRequestReplyRecovery()) {
            scheduleRequestReplyRecoveryBackoff();
          } else if (!hasPendingRequestReplyRecovery()) {
            clearRequestReplyRecoveryTimer();
          }
        }
      });
  };

  const publishUsageTelemetry = (info: unknown, remoteSessionId: string): void => {
    const modelId = readOpenCodeUsageModelId(info);
    const usageTelemetry = readOpenCodeUsageTelemetryFromMessageInfo({
      info,
      fallbackContextWindowTokens: contextWindowTokensByModelId.get(modelId ?? currentContextModelId ?? '') ?? null,
    });
    if (!usageTelemetry) return;

    params.session.sendAgentMessage(provider, {
      type: 'token_count',
      id: randomUUID(),
      key: `opencode-session:${remoteSessionId}`,
      used: usageTelemetry.used,
      size: usageTelemetry.size,
      ...(usageTelemetry.model ? { model: usageTelemetry.model } : {}),
      ...(usageTelemetry.cost ? { cost: usageTelemetry.cost } : {}),
    });
  };

  const publishNativeStepUsage = (
    record: Record<string, unknown>,
    remoteSessionId: string,
    assistantMessageId: string,
  ): void => {
    const step = currentStep?.assistantMessageId === assistantMessageId ? currentStep : null;
    if (step) currentStep = null;
    if (!assistantMessageId || !asRecord(record.tokens)) return;

    pendingStepUsageRecovery?.abort();
    pendingStepUsageRecovery = null;
    const publish = (model: unknown): boolean => {
      const info = { ...record, role: 'assistant', model };
      if (!readOpenCodeUsageModelId(info)) return false;
      publishUsageTelemetry(info, remoteSessionId);
      return true;
    };
    if (step && publish(step.model)) return;

    // V2 does not replay a missed start. Recover its model without delaying turn events.
    const c = client;
    if (!c) return;
    const generation = readCurrentServerConnectedGenerationKey();
    const recovery = new AbortController();
    pendingStepUsageRecovery = recovery;
    const signal = subscriptionAbort ? AbortSignal.any([recovery.signal, subscriptionAbort.signal]) : recovery.signal;
    void c.sessionMessageGet({ sessionId: remoteSessionId, messageId: assistantMessageId, signal }).then((message) => {
      if (resetInFlight || signal.aborted || c !== client || remoteSessionId !== sessionId
        || generation !== readCurrentServerConnectedGenerationKey()) return;
      const info = asRecord(asRecord(message)?.info);
      if (info?.role === 'assistant' && info.id === assistantMessageId) publish(info.model);
    }).catch((error: unknown) => {
      if (!signal.aborted) logger.infoFile('[OpenCodeServer] Could not recover the model for native step usage', error);
    }).finally(() => {
      if (pendingStepUsageRecovery === recovery) pendingStepUsageRecovery = null;
    });
  };

  const handleSessionNextGuardEvent = (
    type: string,
    identity: OpenCodeEventIdentity | null,
  ): boolean => {
    if (!type.startsWith('session.next.')) return false;
    if (!identity) return false;
    const rec = identity.record;
    const eventSessionId = identity.sessionId;
    const nativeChildSidechainId = sidechainIdByRemoteSessionId.get(eventSessionId)?.sidechainId;
    if (!eventSessionId || (eventSessionId !== sessionId && !nativeChildSidechainId)) return true;
    if (eventSessionId !== sessionId && !type.startsWith('session.next.tool.')) return true;

    if (type === 'session.next.retried') {
      const errorRecord = asRecord(rec.error);
      const message = normalizeString(rec.message)
        || extractOpenCodeErrorText(rec.error)
        || normalizeString(errorRecord?.message)
        || 'OpenCode session is waiting before retrying';
      failActiveTurnOnRetryStatus({
        type: 'retry',
        attempt: rec.attempt ?? errorRecord?.attempt,
        message,
        next: rec.next ?? errorRecord?.next,
      });
      return true;
    }

    if (type.startsWith('session.next.tool.')) {
      const phase = type.slice('session.next.tool.'.length);
      const terminalStatus = phase === 'success' ? 'completed' : phase === 'failed' ? 'error' : phase;
      const terminal = isTerminalOpenCodeToolPartStatus(terminalStatus);
      // Released V2 sends the name on input.started. Later frames carry only the call ID.
      const nativeCallId = normalizeString(rec.id);
      const existing = nativeCallId ? observedToolPartByCallKey.get(buildOpenCodeToolCallKey(eventSessionId, nativeCallId)) : null;
      const nativeToolName = normalizeString(rec.name) || existing?.tool || '';
      if (nativeCallId && nativeToolName) {
        const content = Array.isArray(rec.content) ? rec.content : [];
        const output = content.map((entry) => asRecord(entry)).filter((entry) => entry?.type === 'text')
          .map((entry) => typeof entry?.text === 'string' ? entry.text : '').join('\n');
        const part = parseOpenCodeToolPart({
          type: 'tool', sessionID: eventSessionId, messageID: rec.assistantMessageID,
          callID: nativeCallId, tool: nativeToolName,
          state: { status: terminal ? terminalStatus : 'running', input: rec.input ?? existing?.state.input ?? {},
            metadata: rec.metadata ?? existing?.state.metadata,
            output, ...(rec.error ? { error: extractOpenCodeErrorText(rec.error) } : {}) },
        });
        if (part) {
          void forwardLiveToolPart(part, nativeChildSidechainId ?? null, phase === 'called' && asRecord(rec.input) !== null);
          return true;
        }
      }
      // Older or incomplete frames can still establish foreground activity by call ID.
      // Their missing tool identity prevents transcript publication.
      if (nativeChildSidechainId || !turnPromptActive) return true;
      const callId = normalizeString(rec.callID)
        || normalizeString(rec.callId)
        || normalizeString(rec.toolCallID)
        || normalizeString(rec.toolCallId)
        || normalizeString(rec.id);
      if (callId) {
        foregroundToolTracker.observeSessionNextTool({
          sessionId: eventSessionId,
          callId,
          terminal,
          source: 'session-next',
        });
        if (!terminal) {
          markOpenCodeSessionActive();
        } else {
          settleThinkingAfterProviderWorkUpdate();
        }
      }
      markTurnActivity();
      return true;
    }

    if (
      type.startsWith('session.next.text.')
      || type.startsWith('session.next.reasoning.')
      || type.startsWith('session.next.step.')
    ) {
      const assistantMessageId = normalizeString(rec.assistantMessageID);
      if (assistantMessageId) {
        noteAssistantMessageIdForActiveTurn(assistantMessageId);
        if (type.startsWith('session.next.text.') || type.startsWith('session.next.reasoning.')) {
          enableDurableCommitsForLiveMessageProjection(eventSessionId, assistantMessageId);
          flushPendingInlineSnapshotsForMessage({ remoteSessionId: eventSessionId, messageID: assistantMessageId });
        }
      }
      const partId = type.startsWith('session.next.text.')
        ? normalizeString(rec.textID)
        : type.startsWith('session.next.reasoning.')
          ? normalizeString(rec.reasoningID)
          : '';
      if (partId && assistantMessageId) {
        partTypeByPartKey.set(
          `${eventSessionId}:${partId}`,
          type.startsWith('session.next.reasoning.') ? 'reasoning' : 'text',
        );
      }
      markTurnActivity();
      if (type === 'session.next.step.started') {
        const model = asRecord(rec.model);
        currentStep = assistantMessageId && model ? { assistantMessageId, model } : null;
      }
      if (type === 'session.next.step.ended' || type === 'session.next.step.failed') {
        publishNativeStepUsage(rec, eventSessionId, assistantMessageId);
      }
      return true;
    }

    return false;
  };

  const handleEvent = (
    evt: OpenCodeGlobalEvent,
    options: Readonly<{ reconcileTranscriptOnConnect?: boolean }> = {},
  ): Promise<void> | void => {
    const payload = evt.payload;
    const type = normalizeString(payload.type);
    const props = payload.properties;
    const identity = readOpenCodeEventIdentity(type, props);
    shapeLogger.log(`event:${type || 'unknown'}`, payload);

    if (type === 'server.connected') {
      markServerConnected();
      if (hasPendingRequestReplyRecovery()) {
        clearRequestReplyRecoveryTimer();
        scheduleAuthoritativeRequestInventoryRefresh?.();
      }
      syncInFlightSteerState();
      if (options.reconcileTranscriptOnConnect !== false) {
        // Origin-agnostic catch-up after reconnect: mirror external (e.g. TUI-authored) turns that
        // landed while disconnected. The initial owned-session attach is already anchored at the
        // durable tail and resume import has its own owner, so it must not launch a second import.
        scheduleExternalSessionTranscriptProjection();
      }
      // Inventory snapshots can precede V2 plugin settlement; reconnect also catches missed
      // invalidations. Return the publication work to the existing event sequencing owner.
      return Promise.all([
        refreshLiveKnownOpenCodeStateFromControlPlaneBestEffort(),
        publishDynamicSessionOptionsBestEffort(),
      ]).then(() => {});
    }

    if (type === 'model.updated' || type === 'provider.updated' || type === 'agent.updated') {
      if (evt.directory && evt.directory !== currentMcpDirectory) return;
      return publishDynamicSessionOptionsBestEffort();
    }

    const compactionEvent = mapOpenCodeCompactionEventToAgentMessage(evt, sessionId);
    if (compactionEvent) {
      compactionInProgress = !isTerminalCompactionPhase(compactionEvent.phase);
      const manualCompaction = activeManualCompaction;
      if (manualCompaction && compactionEvent.providerSessionId === sessionId) {
        if (isTerminalCompactionPhase(compactionEvent.phase)) {
          manualCompaction.terminalObserved = true;
          sendContextCompactionEvent({
            ...compactionEvent,
            lifecycleId: manualCompaction.lifecycleId,
            trigger: 'manual',
          });
          // The delayed V2 ended/failed event settles the async admission left open by
          // compactContext; release the manual lifecycle so liveness does not stick.
          if (activeManualCompaction === manualCompaction) {
            activeManualCompaction = null;
          }
        }
        syncInFlightSteerState();
        return;
      }
      sendContextCompactionEvent(compactionEvent);
      syncInFlightSteerState();
      return;
    }

    const eventRecord = asRecord(props);
    const childSessionId = identity?.sessionId ?? '';
    if (childSessionId && childSessionId !== sessionId && sidechainIdByRemoteSessionId.has(childSessionId)) {
      const outcome = eventRecord?.executionOutcome;
      if (outcome === 'succeeded') return settleNativeChild(childSessionId);
      if (outcome === 'failed') return settleNativeChild(childSessionId, eventRecord?.error ?? new Error('OpenCode child failed'));
      if (outcome === 'interrupted' && eventRecord?.interruptionReason !== 'shutdown') {
        const error = new Error('OpenCode child interrupted');
        error.name = 'AbortError';
        return settleNativeChild(childSessionId, error);
      }
    }

    if (handleSessionNextGuardEvent(type, identity)) return;

    if (type === 'todo.updated') {
      const eventSessionId = identity?.sessionId ?? '';
      if (!eventSessionId || eventSessionId === sessionId) {
        publishNativeTodosWorkStateBestEffort();
      }
      return;
    }

    if (type === 'message.updated') {
      const info = identity?.record;
      if (!info) return;
      const infoSessionId = identity?.sessionId ?? '';
      if (!infoSessionId) return;
      if (infoSessionId !== sessionId) {
        if (!sidechainIdByRemoteSessionId.has(infoSessionId)) return;
        const childMessageId = normalizeString(info.id);
        if (classifyOpenCodeMessageForProjection(info).kind !== 'assistant_transcript') return;
        if (childMessageId) {
          enableDurableCommitsForLiveMessageProjection(infoSessionId, childMessageId);
          flushPendingInlineSnapshotsForMessage({ remoteSessionId: infoSessionId, messageID: childMessageId });
        }
        const completed = asRecord(info.time)?.completed;
        if (completed !== undefined && (info.error || classifyOpenCodeAssistantCompletion(info).kind === 'terminal_success')) {
          return settleNativeChild(infoSessionId, info.error);
        }
        return;
      }
      const projection = classifyOpenCodeMessageForProjection(info);
      const infoMessageId = projection.messageId || normalizeString(info.id);
      // Origin-agnostic projection (S2): a message materialized for this session while no Happier
      // turn owns it (e.g. typed in an attached OpenCode TUI). Mirror it into the transcript. The
      // passive pass only commits SETTLED messages and dedupes via `observedRemoteTextMessageIds`.
      if (
        !turnPromptActive
        && (projection.kind === 'user_transcript' || projection.kind === 'assistant_transcript')
        && infoMessageId
        && !observedRemoteTextMessageIds.has(infoMessageId)
      ) {
        scheduleExternalSessionTranscriptProjection();
      }
      if (projection.kind === 'user_transcript' && infoMessageId) {
        liveMessageProjectionByKey.set(buildLiveMessageKey(infoSessionId, infoMessageId), 'user');
        pendingInlinePartSnapshotsByMessagePartKey.delete(`${infoSessionId}:${infoMessageId}:text`);
        pendingInlinePartSnapshotsByMessagePartKey.delete(`${infoSessionId}:${infoMessageId}:reasoning`);
        noteUserMessageIdForActiveTurn(infoMessageId);
        const pendingLiveUserText = pendingUnconfirmedLivePartTextByMessageId.get(infoMessageId);
        if (pendingLiveUserText !== undefined) {
          pendingUnconfirmedLivePartTextByMessageId.delete(infoMessageId);
          liveConfirmedUserTextByMessageId.set(infoMessageId, pendingLiveUserText);
          reconcileLiveObservedUserMessagesAgainstPendingSteers();
        }
      } else if (infoMessageId) {
        pendingUnconfirmedLivePartTextByMessageId.delete(infoMessageId);
      }
      let admittedLiveAssistant = false;
      if (infoMessageId && (projection.kind === 'compaction_internal' || projection.kind === 'ignored_internal')) {
        suppressLiveMessageProjection(infoSessionId, infoMessageId);
      } else if (infoMessageId && projection.kind === 'assistant_transcript') {
        const knownLiveAssistant = liveMessageProjectionByKey.get(buildLiveMessageKey(infoSessionId, infoMessageId)) === 'assistant';
        const infoParentId = readNonBlankOpaqueIdentifier(info.parentID);
        const parentedToCurrentTurnUser = Boolean(
          infoParentId
          && (infoParentId === turnUserMessageId || (!isPrePromptMessageId(infoParentId) && turnUserMessageIds.has(infoParentId)))
        );
        if (
          !isPrePromptMessageId(infoMessageId)
          || knownLiveAssistant
          || parentedToCurrentTurnUser
          || classifyOpenCodeAssistantCompletion(info).kind !== 'terminal_success'
        ) {
          enableDurableCommitsForLiveMessageProjection(infoSessionId, infoMessageId);
          admittedLiveAssistant = true;
        } else {
          pendingInlinePartSnapshotsByMessagePartKey.delete(`${infoSessionId}:${infoMessageId}:text`);
          pendingInlinePartSnapshotsByMessagePartKey.delete(`${infoSessionId}:${infoMessageId}:reasoning`);
        }
      }
      if (infoMessageId && (
        (projection.kind === 'assistant_transcript' && admittedLiveAssistant)
        || projection.kind === 'compaction_internal'
        || projection.kind === 'ignored_internal'
      )) {
        const terminalEvidenceSeen = observeAssistantCompletionInfoForActiveTurn(info);
        if (projection.kind === 'assistant_transcript') {
          if (flushPendingInlineSnapshotsForMessage({ remoteSessionId: infoSessionId, messageID: infoMessageId }) && idleSignalSeen) {
            void maybeResolveTurnOnIdleSignal();
          } else if (terminalEvidenceSeen && idleSignalSeen) {
            void maybeResolveTurnOnIdleSignal();
          }
        } else if (idleSignalSeen) {
          void maybeResolveTurnOnIdleSignal();
        }
      }

      publishUsageTelemetry(info, infoSessionId);
      return;
    }

    if (type === 'message.part.updated' || type === 'message.part.created') {
      const part = identity?.record;
      if (!part) return;
      const sessionID = identity?.sessionId ?? '';
      if (!sessionID) return;
      const sidechainId = sessionID === sessionId ? null : resolveSidechainIdForRemoteSession(sessionID);
      if (sessionID !== sessionId && !sidechainId) return;
      const partID = normalizeString(part.id);
      const projection = classifyOpenCodePartForProjection(part, { context: 'live_transcript' });
      const partType = projection.partType || normalizeString(part.type);
      if (partID && partType) partTypeByPartKey.set(`${sessionID}:${partID}`, partType);
      const maybeTool = parseOpenCodeToolPart(part);
      if (maybeTool) {
        if (!sidechainId && turnPromptActive && idleSignalSeen) {
          clearIdleSignalState();
          clearIdleWithoutTerminalAssistantTimer();
          syncInFlightSteerState();
        }
        return forwardLiveToolPart(maybeTool, sidechainId);
      }
      const messageID = normalizeString(part.messageID);
      if (projection.kind === 'ignored_internal' || (sessionID === sessionId && compactionInProgress && !sidechainId)) {
        suppressLivePartProjection(sessionID, partID, messageID);
        return;
      }
      const inlineText = (
        projection.kind === 'transcript_text' || projection.kind === 'reasoning_text'
          ? projection.text
          : ''
      );
      const liveMessageProjection = liveMessageProjectionByKey.get(buildLiveMessageKey(sessionID, messageID));
      const providerAssistant = liveMessageProjection === 'assistant';
      const providerUser = liveMessageProjection === 'user';
      if (
        !providerAssistant
        && turnPromptActive
        && inlineText
        && messageID
        && sessionID === sessionId
        && (providerUser || turnUserMessageIds.has(messageID) || inlineTextMatchesCurrentPromptForActiveTurn(inlineText))
      ) {
        if (providerUser || turnUserMessageIds.has(messageID)) {
          noteUserMessageIdForActiveTurn(messageID);
          if (providerUser && projection.kind === 'transcript_text') {
            liveConfirmedUserTextByMessageId.set(messageID, inlineText);
            reconcileLiveObservedUserMessagesAgainstPendingSteers();
          }
          return;
        }
        if (
          !liveMessageProjection
          && !isPrePromptMessageId(messageID)
          && inlineTextMatchesCurrentPromptForActiveTurn(inlineText)
        ) {
          // Retain speculative prompt-matching text as a pending snapshot until the provider
          // confirms the message role: `user_transcript` discards it and reconciles steers, while
          // `assistant_transcript` flushes it into the transcript before task_complete.
          queuePendingInlinePartSnapshot({
            text: inlineText,
            partType,
            remoteSessionId: sessionID,
            messageID,
            sidechainId,
          });
          if (projection.kind === 'transcript_text') {
            pendingUnconfirmedLivePartTextByMessageId.set(messageID, inlineText);
          }
          return;
        }
        return;
      }
      if (!turnPromptActive && inlineText && messageID && !providerAssistant) {
        if (!liveMessageProjectionByKey.has(buildLiveMessageKey(sessionID, messageID))) {
          queuePendingInlinePartSnapshot({ text: inlineText, partType, remoteSessionId: sessionID, messageID, sidechainId });
        }
        return;
      }
      if ((turnPromptActive || providerAssistant) && inlineText && messageID) {
        if (sessionID === sessionId) {
          if (!providerAssistant && !shouldTreatInlineSnapshotMessageIdAsTurnActivity(messageID)) {
            if (turnUserMessageId && messageID === turnUserMessageId) {
              queuePendingInlinePartSnapshot({
                text: inlineText,
                partType,
                remoteSessionId: sessionID,
                messageID,
                sidechainId,
              });
            }
            return;
          }
        } else if (!sidechainId) {
          return;
        }
        if (!sidechainId && idleSignalSeen) {
          clearIdleSignalState();
          clearIdleWithoutTerminalAssistantTimer();
          syncInFlightSteerState();
        }
        applyInlinePartTextSnapshot({
          text: inlineText,
          partType,
          remoteSessionId: sessionID,
          messageID,
          sidechainId,
        });
        return;
      }
      return;
    }

    if (type === 'message.part.delta') {
      const rec = asRecord(props);
      if (!rec) return;
      const sessionID = identity?.sessionId ?? '';
      if (!sessionID) return;
      const sidechainId = sessionID === sessionId ? null : resolveSidechainIdForRemoteSession(sessionID);
      if (sessionID !== sessionId && !sidechainId) return;
      const messageID = normalizeString(rec.messageID);
      const partID = normalizeString(rec.partID);
      const delta = normalizeString(rec.delta);
      if (!messageID || !partID || !delta) return;
      // A producer that already knows the part kind states it, so a live delta never has to wait
      // for the `*.started` frame that would otherwise register the kind.
      const partType = normalizeString(rec.partType) || partTypeByPartKey.get(`${sessionID}:${partID}`) || '';
      const providerAssistant = liveMessageProjectionByKey.get(buildLiveMessageKey(sessionID, messageID)) === 'assistant';
      if (!turnPromptActive && sessionID === sessionId && !providerAssistant) {
        if (!liveMessageProjectionByKey.has(buildLiveMessageKey(sessionID, messageID))) {
          const key = `${sessionID}:${messageID}:${partType === 'reasoning' ? 'reasoning' : 'text'}`;
          const pendingText = pendingInlinePartSnapshotsByMessagePartKey.get(key)?.text ?? '';
          queuePendingInlinePartSnapshot({ text: pendingText + delta, partType, remoteSessionId: sessionID, messageID, sidechainId });
        }
        return;
      }
      const accumulationKey = `${sessionID}:${messageID}:${partType === 'reasoning' ? 'reasoning' : 'text'}`;
      if (
        suppressedLivePartKeys.has(buildLivePartKey(sessionID, partID))
        || liveMessageProjectionByKey.get(buildLiveMessageKey(sessionID, messageID)) === 'suppressed'
        || (sessionID === sessionId && compactionInProgress && !sidechainId)
      ) {
        suppressLivePartProjection(sessionID, partID, messageID);
        return;
      }
      if (sessionID === sessionId) {
        if (!providerAssistant && !shouldTreatMessageIdAsTurnActivity(messageID)) return;
      }
      const pendingSnapshot = pendingInlinePartSnapshotsByMessagePartKey.get(accumulationKey);
      if (pendingSnapshot) {
        pendingInlinePartSnapshotsByMessagePartKey.delete(accumulationKey);
        if (partType !== 'reasoning' && sessionID === sessionId) {
          pendingUnconfirmedLivePartTextByMessageId.delete(messageID);
        }
        applyInlinePartTextSnapshot(pendingSnapshot);
      }
      const accumulated = accumulatedTextByPartKey.get(accumulationKey) ?? '';
      const nextAccumulated = delta.startsWith(accumulated) ? delta : accumulated + delta;
      accumulatedTextByPartKey.set(accumulationKey, nextAccumulated);
      if (!sidechainId && turnPromptActive && idleSignalSeen) {
        clearIdleSignalState();
        clearIdleWithoutTerminalAssistantTimer();
        syncInFlightSteerState();
      }
      const deltaOut = delta.startsWith(accumulated) ? delta.slice(accumulated.length) : delta;
      if (!deltaOut) return;
      if (partType === 'reasoning') {
        sendThinkingDelta(deltaOut, sessionID, messageID, sidechainId);
      } else {
        sendDelta(deltaOut, sessionID, messageID, sidechainId);
      }
      return;
    }

    if (type === 'question.asked') {
      const req = parseQuestionRequest(props);
      if (!req) return;
      handleQuestionAskedBestEffort(req);
      return;
    }

    if (type === 'permission.asked') {
      const req = parsePermissionRequest(props);
      if (req) {
        handlePermissionAskedBestEffort(req);
        return;
      }

      const rec = asRecord(props);
      const requestId = normalizeString(rec?.id);
      const rawSessionId = normalizeString(rec?.sessionID);
      const belongsToThisRuntime = rawSessionId && (rawSessionId === sessionId || sidechainIdByRemoteSessionId.has(rawSessionId));
      if (belongsToThisRuntime && requestId) {
        void (async () => {
          params.session.sendAgentMessage(provider, {
            type: 'message',
            message: 'OpenCode emitted a malformed permission request. For safety, it was rejected.',
          });
          const c = await ensureClient();
          await c.permissionReply({ requestId, reply: 'reject' });
        })().catch((error) => {
          logger.debug('[OpenCodeServer] failed to reject malformed permission request (non-fatal)', {
            requestId,
            sessionId: rawSessionId,
          }, error);
          abortTurnFailClosedDueToPermissionProtocolError(error);
        });
        return;
      }

      if (belongsToThisRuntime) {
        const failure = new Error('OpenCode emitted a malformed permission request (missing id)');
        abortTurnFailClosedDueToPermissionProtocolError(failure);
      }
      return;
    }

    if (type === 'session.status') {
      const rec = asRecord(props);
      if (!rec) return;
      const sessionID = identity?.sessionId ?? '';
      if (!sessionID || sessionID !== sessionId) return;
      const statusRec = asRecord(rec.status);
      const statusType = normalizeString(statusRec?.type);
      if (statusType === 'busy') {
        providerObservedBusy = true;
        if (turnPromptActive) {
          statusPollBusySeen = true;
          turnControlPlanePollEpoch += 1;
        }
        currentTurnInstanceToken ??= {};
        idleSignalSeen = false;
        idleSignalSeenViaControlPlane = false;
        turnInterruptedByProviderOutcome = false;
        clearIdleWithoutTerminalAssistantTimer();
        setThinking(true);
        markOpenCodeSessionActive();
        syncInFlightSteerState();
      }
      if (statusType === 'retry' && statusRec) {
        failActiveTurnOnRetryStatus(statusRec);
        return;
      }
      if (statusType === 'idle') {
        providerObservedBusy = false;
        if (!turnInFlight) {
          currentTurnInstanceToken = null;
          uncertainExternalSteerTurnToken = null;
        }
        if (turnPromptActive) {
          idleSignalSeen = true;
          idleSignalSeenViaControlPlane = false;
          syncInFlightSteerState();
          void maybeResolveTurnOnIdleSignal();
        } else {
          syncInFlightSteerState();
          settleThinkingOnOpenCodeIdleSignal();
          return flushAndClearStreamWriters({ reason: 'turn-end' }).then(() => scheduleExternalSessionTranscriptProjection());
        }
        settleThinkingOnOpenCodeIdleSignal();
      }
      return;
    }

    if (type === 'session.idle') {
      const rec = asRecord(props);
      if (!rec) return;
      const sessionID = identity?.sessionId ?? '';
      if (!sessionID || sessionID !== sessionId) return;
      providerObservedBusy = false;
      if (!turnInFlight) {
        currentTurnInstanceToken = null;
        uncertainExternalSteerTurnToken = null;
      }
      if (turnPromptActive) {
        idleSignalSeen = true;
        idleSignalSeenViaControlPlane = false;
        const isInterruptedOutcome = normalizeString(rec.executionOutcome) === 'interrupted';
        if (isInterruptedOutcome && (promptDispatchedForActiveTurn || statusPollBusySeen || turnActivitySeen)) {
          turnInterruptedByProviderOutcome = true;
          clearIdleWithoutTerminalAssistantTimer();
        } else if (!isInterruptedOutcome) {
          turnInterruptedByProviderOutcome = false;
        }
        syncInFlightSteerState();
        void maybeResolveTurnOnIdleSignal();
      } else {
        syncInFlightSteerState();
        settleThinkingOnOpenCodeIdleSignal();
        return flushAndClearStreamWriters({ reason: 'turn-end' }).then(() => scheduleExternalSessionTranscriptProjection());
      }
      settleThinkingOnOpenCodeIdleSignal();
      return;
    }

    if (type === 'session.error') {
      const rec = asRecord(props);
      if (!rec) return;
      const sessionID = identity?.sessionId ?? '';
      if (!sessionID || sessionID !== sessionId) return;
      const isExpectedExplicitCancelError = suppressSessionErrorAbortNotificationForSessionId === sessionID;
      const detail = extractOpenCodeErrorText(rec.error);
      if (!isExpectedExplicitCancelError && openCodeErrorLooksLikeContextOverflow(rec.error ?? rec)) {
        compactionInProgress = true;
        syncInFlightSteerState();
        setThinking(false);
        void flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'context_overflow_compaction' }).catch(() => {});
        const sanitizedErrorPreview = formatErrorForUi(rec.error ?? rec, { maxChars: 1_000 }).trim();
        sendContextCompactionEvent({
          type: 'context-compaction',
          phase: 'started',
          provider: 'opencode',
          source: 'provider-status',
          trigger: 'overflow',
          lifecycleId: `opencode:context-compaction:${sessionID}:context-overflow`,
          providerSessionId: sessionID,
          ...(sanitizedErrorPreview ? { sanitizedErrorPreview } : {}),
        });
        return;
      }
      if (confirmedInterruptInFlightForSessionId === sessionID) {
        // An active Pending `interrupt_and_send` is awaiting provider abort confirmation:
        // do not eagerly reject the local turn or emit duplicate abort markers until
        // `cancelActiveTurnForInterrupt` confirms the abort and owns teardown.
        return;
      }
      if (turnPromptActive && !isExpectedExplicitCancelError) {
        // OpenCode publishes session.error before it marks the assistant message terminal and then
        // publishes idle. Treat this live frame as a nonterminal hint: the exact-parent authoritative
        // message inventory in maybeResolveTurnOnIdleSignal owns success/error adjudication. This
        // also prevents an unrelated same-session error from failing the current Happier turn.
        return;
      }
      const failureError = detail ? new Error(detail) : rec.error ?? new Error('OpenCode session error');
      const isAbortLikeSessionError = isAbortLikeError(failureError);
      const terminalMarkerId = ensureActiveLifecycleMarkerId();
      setThinking(false);
      const surfaceSessionError = (): void => {
        if (!isExpectedExplicitCancelError) {
          if (isAbortLikeSessionError) {
            params.session.sendAgentMessage(provider, { type: 'turn_aborted', id: terminalMarkerId });
          } else {
            surfaceOpenCodeRuntimeFailure('session_error', rec.error ?? failureError, terminalMarkerId);
          }
        }
      };
      const flushPromise = flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'session_error' });
      if (turnPromptActive) {
        void flushPromise.finally(surfaceSessionError);
      } else {
        void flushPromise.catch(() => {});
        surfaceSessionError();
      }
      rejectTurn(failureError);
      return;
    }

    return;
  };

  const resetRuntimeState = () => {
    providerObservedBusy = false;
    activeManualCompaction = null;
    turnDeferred = null;
    turnInFlight = false;
    resetTurnEventState();
    syncInFlightSteerState();
  };

  const invalidateMcpServersForCurrentDirectory = (): void => {
    ensuredMcpServersForDirectory = false;
    if (!requiredMcpServerName) return;
    requiredMcpServerReadiness.deferred.resolve({ status: 'superseded' });
    requiredMcpServerReadiness = {
      deferred: createDeferred<RequiredMcpServerReadinessOutcome>(),
    };
    if (!mcpProjection.requiredHappierServerName) {
      requiredMcpServerReadiness.deferred.resolve({
        status: 'failed',
        error: new Error('required Happier MCP server configuration is missing'),
      });
    }
  };

  const registerMcpServersForCurrentDirectoryBestEffort = async (): Promise<void> => {
    if (ensuredMcpServersForDirectory) return;
    if (mcpProjection.registrations.length === 0) return;
    const requiredReadinessForRegistration = requiredMcpServerReadiness;
    let c: OpenCodeServerRuntimeClient;
    try {
      c = await ensureClient();
    } catch (error) {
      if (
        requiredMcpServerName
        && requiredMcpServerReadiness === requiredReadinessForRegistration
      ) {
        requiredReadinessForRegistration.deferred.resolve({ status: 'failed', error });
      }
      throw error;
    }
    let hadFailures = false;
    const registrationDirectory = currentMcpDirectory;
    for (const registration of mcpProjection.registrations) {
      const serverName = registration.projectedName;
      const cfg = registration.config;
      const cmd = typeof cfg?.command === 'string' ? cfg.command.trim() : '';
      if (!cmd) {
        if (
          serverName === requiredMcpServerName
          && requiredMcpServerReadiness === requiredReadinessForRegistration
        ) {
          requiredReadinessForRegistration.deferred.resolve({
            status: 'failed',
            error: new Error('required Happier MCP server command is missing'),
          });
        }
        hadFailures = true;
        continue;
      }
      const args = Array.isArray(cfg.args) ? cfg.args.filter((v) => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim()) : [];
      const env = cfg.env && typeof cfg.env === 'object' && !Array.isArray(cfg.env)
        ? Object.fromEntries(
            Object.entries(cfg.env).filter(([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'string'),
          )
        : undefined;

      try {
        const registrationStatus = await c.mcpAdd({
          directory: registrationDirectory,
          name: serverName,
          config: {
            type: 'local',
            enabled: true,
            command: [cmd, ...args],
            ...(env && Object.keys(env).length > 0 ? { environment: env } : {}),
          },
        });
        if (registrationStatus.status !== 'connected') {
          const detail = 'error' in registrationStatus ? `: ${registrationStatus.error}` : '';
          throw new Error(
            `OpenCode MCP server "${serverName}" returned status "${registrationStatus.status}"${detail}`,
          );
        }
        if (!registeredMcpServers.some((entry) => (
          entry.directory === registrationDirectory && entry.name === serverName
        ))) {
          registeredMcpServers.push({ directory: registrationDirectory, name: serverName });
        }
        if (
          serverName === requiredMcpServerName
          && requiredMcpServerReadiness === requiredReadinessForRegistration
        ) {
          requiredReadinessForRegistration.deferred.resolve({ status: 'ready' });
        }
      } catch (error) {
        hadFailures = true;
        if (
          serverName === requiredMcpServerName
          && requiredMcpServerReadiness === requiredReadinessForRegistration
        ) {
          requiredReadinessForRegistration.deferred.resolve({ status: 'failed', error });
        }
        logger.debug(
          serverName === requiredMcpServerName
            ? '[OpenCodeServer] Required Happier MCP server registration failed; prompt admission will fail closed'
            : '[OpenCodeServer] Failed to register MCP server (non-fatal)',
          { serverName, error },
        );
      }
    }
    ensuredMcpServersForDirectory = hadFailures !== true;
  };

  const scheduleMcpServersForCurrentDirectoryBestEffort = (): void => {
    if (ensuredMcpServersForDirectory) return;
    if (mcpServerRegistrationInFlight) {
      mcpServerRegistrationRerunRequested = true;
      return;
    }
    mcpServerRegistrationRerunRequested = false;
    mcpServerRegistrationInFlight = registerMcpServersForCurrentDirectoryBestEffort()
      .catch((error) => {
        logger.debug('[OpenCodeServer] MCP server registration failed (non-fatal)', error);
      })
      .finally(() => {
        mcpServerRegistrationInFlight = null;
        if (!mcpServerRegistrationRerunRequested) return;
        mcpServerRegistrationRerunRequested = false;
        ensuredMcpServersForDirectory = false;
        scheduleMcpServersForCurrentDirectoryBestEffort();
      });
  };

  const waitForRequiredMcpServerBeforePrompt = async (
    turn: Deferred<void>,
    targetSessionId: string,
  ): Promise<RequiredMcpServerReadinessOutcome | null> => {
    if (!requiresHappierMcpServer) return { status: 'ready' };
    for (;;) {
      if (!isActiveSubmission(turn, targetSessionId)) return null;
      const readiness = requiredMcpServerReadiness;
      const outcome = await Promise.race([
        readiness.deferred.promise.then((result) => ({ type: 'readiness' as const, result })),
        turn.promise.then(
          () => ({ type: 'turn_resolved' as const }),
          (error: unknown) => ({ type: 'turn_rejected' as const, error }),
        ),
      ]);

      if (outcome.type === 'turn_rejected') throw outcome.error;
      if (outcome.type === 'turn_resolved') return null;
      if (!isActiveSubmission(turn, targetSessionId)) return null;
      if (readiness !== requiredMcpServerReadiness || outcome.result.status === 'superseded') {
        continue;
      }
      return outcome.result;
    }
  };

  const drainPendingAfterStartOrLoad = async (): Promise<void> => {
    const pendingQueue = params.pendingQueue;
    if (pendingQueue?.drainAfterStartOrLoad !== true) return;

    const drainOptions: DrainPendingOptions = {
      logPrefix: '[OpenCodeServer]',
      reason: 'opencode_server_start_or_load',
    };
    if (pendingQueue.shouldDrainPendingMessages) {
      drainOptions.shouldContinue = pendingQueue.shouldDrainPendingMessages;
    }

    await pendingQueue.drainPending(drainOptions);
  };

  const preferredOpenCodeChangeTitleToolName = resolvePreferredChangeTitleToolNameForProvider('opencode', {
    openCodeMcpClientName: mcpProjection.requiredHappierServerName,
  });
  return {
    getSessionId: () => sessionId,
    getManagedServerIdentity: () => client?.getManagedServerIdentity() ?? null,
    shouldResumeAfterPermissionModeChange: () => true,
    supportsInFlightSteer,
    canSteerPrompt,
    getActiveTurnToken: () => currentTurnInstanceToken,
    invalidatePublishedInFlightSteerState: () => {
      lastPublishedInFlightSteerState = null;
    },
    isProviderNativeCommand: async (prompt: string) => (await resolveNativeCommand(prompt)) !== null,
    supportsNativeCommandInFlightSteer: () => false,
    isTurnInFlight: () => turnInFlight || providerObservedBusy,
    probeTurnLiveness: probeFinalTurnLivenessBeforeDeadlockAbort,

    beginTurn(): void {
      abortSuppressionGeneration += 1;
      suppressSessionErrorAbortNotificationForSessionId = null;
      confirmedInterruptSuppressionGeneration += 1;
      confirmedInterruptInFlightForSessionId = null;
      turnInFlight = true;
      currentTurnInstanceToken = {};
      promptDispatchedForActiveTurn = false;
      pendingTurnToolForwardingWork = new Set<Promise<void>>();
      turnPromptActive = false;
      turnActivitySeen = false;
      idleSignalSeen = false;
      idleSignalSeenViaControlPlane = false;
      turnInterruptedByProviderOutcome = false;
      statusPollBusySeen = false;
      beginFreshTurnChangeCollection();
      activeLifecycleMarkerId = randomUUID();
      params.session.sendAgentMessage(provider, { type: 'task_started', id: activeLifecycleMarkerId });
      setThinking(true);
      syncInFlightSteerState();
    },

    async listSkills(): Promise<unknown> {
      const c = await ensureClient();
      return {
        supported: true,
        skills: normalizeOpenCodeAppSkills(await c.appSkills()),
      };
    },

    async startOrLoad(opts: { resumeId?: string | null; importHistory?: boolean } = {}): Promise<string> {
      invalidateMcpServersForCurrentDirectory();
      const c = await ensureClient();
      const assertCurrentClient = (): void => {
        if (resetInFlight || client !== c) throw new Error('OpenCode runtime reset');
      };
      assertCurrentClient();

      scheduleMcpServersForCurrentDirectoryBestEffort();

      const resumeId = typeof opts.resumeId === 'string' ? opts.resumeId.trim() : '';
      if (resumeId) {
        const existing = await c.sessionGet({ sessionId: resumeId });
        assertCurrentClient();
        sessionId = existing.id ?? resumeId;
        foregroundToolTracker.resetForProviderSession(sessionId);
        omitCustomMessageIdForResumedSession = true;
        const sessionDirectory = normalizeString(existing.directory).trim();
        if (sessionDirectory) {
          try {
            if (c.setDirectoryOverride(sessionDirectory)) {
              resetServerConnectedReadiness();
            }
            currentMcpDirectory = sessionDirectory;
            params.session.setRuntimeWorkingDirectory(sessionDirectory);
          } catch {
            // non-fatal
          }
          invalidateMcpServersForCurrentDirectory();
          scheduleMcpServersForCurrentDirectoryBestEffort();
        }
        await c.sessionUpdate({ sessionId: sessionId!, permission: [...resolveSessionPermissionRuleset()] as unknown[] });
        assertCurrentClient();
        attachSubscriptionIfNeeded(c);
        publishDynamicSessionOptionsBestEffort();
        publishNativeTodosWorkStateBestEffort();
        syncInFlightSteerState();
        const snapshot = params.session.getMetadataSnapshot();
        const existingVendorSessionId = readOpenCodeSessionRuntimeHandleFromMetadata(snapshot).vendorSessionId ?? '';
        const marker = snapshot && typeof snapshot === 'object' ? (snapshot as any).opencodeResumeHistoryImportV1 : null;
        const shouldSkipHistoryImport =
          // Normal resume already has a canonical Happier transcript. Honor the
          // prompt loop's policy even when old runtime identity hints are absent.
          opts.importHistory === false ||
          (existingVendorSessionId && existingVendorSessionId === resumeId) ||
          Boolean(marker && typeof marker === 'object' && (marker as any).v === 1 && String((marker as any).remoteSessionId ?? '') === resumeId);
        if (shouldSkipHistoryImport) {
          externalHistoryReconciliationPending = true;
          await projectExternalSessionMessagesBestEffort();
        }

        // Best-effort: import remote history into a fresh Happier session when resuming. This powers
        // the provider contract scenario `acp_resume_fresh_session_imports_history`.
        void (async () => {
          try {
            // Existing Happier sessions reconcile through the settled passive owner above. Fresh
            // Happier sessions retain the explicit full native-history import contract.
            if (shouldSkipHistoryImport) {
              return;
            }
            const raw = await c.sessionMessagesList({ sessionId: resumeId });
            const items = extractOpenCodeTextHistoryItems(raw);
            if (items.length === 0) return;
            await importOpenCodeTextHistoryCommitted({
              session: params.session,
              provider,
              remoteSessionId: resumeId,
              items,
              importedFrom: 'acp-history',
            });
            markObservedTextHistoryItems(items);
            await params.session.updateMetadata((prev) => ({
              ...(prev as any),
              opencodeResumeHistoryImportV1: { v: 1, remoteSessionId: resumeId, importedAtMs: Date.now() },
            }));
          } catch (error) {
            logger.debug('[OpenCodeServer] Failed to import resume history (non-fatal)', error);
          }
        })();

        await drainPendingAfterStartOrLoad();
        return sessionId!;
      }

      const created: OpenCodeSession = await c.sessionCreate({ permission: [...resolveSessionPermissionRuleset()] as unknown[] });
      assertCurrentClient();
      sessionId = created.id;
      foregroundToolTracker.resetForProviderSession(sessionId);
      omitCustomMessageIdForResumedSession = false;
      const createdDirectory = normalizeString(created.directory).trim();
      if (createdDirectory) {
        try {
          if (c.setDirectoryOverride(createdDirectory)) {
            resetServerConnectedReadiness();
          }
          currentMcpDirectory = createdDirectory;
          params.session.setRuntimeWorkingDirectory(createdDirectory);
        } catch {
          // non-fatal
        }
        invalidateMcpServersForCurrentDirectory();
        scheduleMcpServersForCurrentDirectoryBestEffort();
      }
      attachSubscriptionIfNeeded(c);
      publishDynamicSessionOptionsBestEffort();
      publishNativeTodosWorkStateBestEffort();
      syncInFlightSteerState();
      await drainPendingAfterStartOrLoad();
      return sessionId!;
    },

    async sendPrompt(prompt: string): Promise<void> {
      const resumeBackfillLocalId = omitCustomMessageIdForResumedSession
        ? `opencode-resume-local-${randomUUID()}`
        : null;
      await this.sendPromptWithMeta?.({ text: prompt, localId: resumeBackfillLocalId });
    },

    async steerPrompt(
      prompt: string,
      identity?: InFlightSteerPromptOptions & Readonly<{
        onProviderPromptAccepted?: () => void;
        onProviderPromptRejected?: () => void;
      }>,
    ): Promise<void> {
      const promptSessionId = sessionId;
      const activeTurn = turnDeferred;
      const expectedTurnToken = identity?.expectedTurnToken;
      const isExpectedTurnTokenMatchingCurrent = (): boolean => (
        expectedTurnToken === undefined
        || (
          expectedTurnToken !== null
          && currentTurnInstanceToken !== null
          && expectedTurnToken === currentTurnInstanceToken
        )
      );
      const invalidatePublishedStateIfCurrentTurn = (): void => {
        if (isExpectedTurnTokenMatchingCurrent() && lastPublishedInFlightSteerState?.available !== false) {
          lastPublishedInFlightSteerState = null;
        }
      };
      const rejectBeforeEffect = (message: string, cause?: unknown): never => {
        invalidatePublishedStateIfCurrentTurn();
        identity?.onProviderPromptRejected?.();
        throw new ProviderPromptSubmissionRejectedBeforeEffectError(
          'provider_unavailable_before_acceptance',
          cause ?? new Error(message),
        );
      };
      if (!promptSessionId || (!turnInFlight && !providerObservedBusy)) {
        return rejectBeforeEffect('OpenCode in-flight steer requires an active turn');
      }
      if (!isExpectedTurnTokenMatchingCurrent()) {
        return rejectBeforeEffect('OpenCode target turn ended before in-flight steer delivery');
      }
      const previousSteerSubmission = steerPromptSubmissionChain;
      let releaseSteerSubmission!: () => void;
      const currentSteerSubmission = new Promise<void>((resolve) => {
        releaseSteerSubmission = resolve;
      });
      steerPromptSubmissionChain = previousSteerSubmission.then(() => currentSteerSubmission);
      try {
      await previousSteerSubmission;
      if (
        turnDeferred !== activeTurn
        || sessionId !== promptSessionId
        || !isExpectedTurnTokenMatchingCurrent()
        || (!turnInFlight && !providerObservedBusy)
      ) {
        return rejectBeforeEffect('OpenCode active turn ended before in-flight steer delivery');
      }
      let c: OpenCodeServerRuntimeClient;
      let nativeCommand: Awaited<ReturnType<typeof resolveNativeCommand>> = null;
      let messageId: string | undefined;
      let parts: Awaited<ReturnType<typeof buildOpenCodePromptParts>>;
      try {
        c = await ensureClient();
        if (!c.supportsInFlightSteer()) {
          return rejectBeforeEffect('OpenCode server dialect does not support in-flight steer');
        }
        if (!canSteerPrompt() || !isExpectedTurnTokenMatchingCurrent()) {
          return rejectBeforeEffect('OpenCode active turn is not currently steerable');
        }
        nativeCommand = await resolveNativeCommand(prompt);
        const localIds = [...new Set([
          ...(identity?.localId === undefined ? [] : [identity.localId]),
          ...(identity?.localIds ?? []),
        ].map(readNonBlankOpaqueIdentifier).filter((value): value is string => value !== null))];
        messageId = !nativeCommand && !omitCustomMessageIdForResumedSession && localIds.length === 1
          ? (await resolveOrCreateUserMessageId(localIds[0] ?? null)) ?? undefined
          : undefined;
        parts = await buildOpenCodePromptParts({
          cwd: params.directory,
          text: nativeCommand ? '' : (typeof prompt === 'string' ? prompt : ''),
          metadata: identity?.metadata,
        });
      } catch (error) {
        if (error instanceof ProviderPromptSubmissionRejectedBeforeEffectError) {
          throw error;
        }
        return rejectBeforeEffect('OpenCode in-flight steer preparation failed before POST dispatch', error);
      }

      const assertStillSteerableBeforePost = (): void => {
        if (
          turnDeferred !== activeTurn
          || sessionId !== promptSessionId
          || !isExpectedTurnTokenMatchingCurrent()
          || !canSteerPrompt()
        ) {
          throw new ProviderPromptSubmissionRejectedBeforeEffectError(
            'provider_unavailable_before_acceptance',
            new Error('OpenCode active turn is no longer steerable before POST dispatch'),
          );
        }
      };
      try {
        assertStillSteerableBeforePost();
      } catch (error) {
        return rejectBeforeEffect('OpenCode active turn ended before in-flight steer delivery', error);
      }

      if (nativeCommand) {
        if (identity?.allowNativeCommandSteer === false) {
          return rejectBeforeEffect('OpenCode native commands must wait for a turn boundary rather than steering in-flight');
        }
        // Managed Pending/queue delivery routes OpenCode native commands to turn boundaries via
        // `supportsNativeCommandInFlightSteer() === false`. Keep direct `steerPrompt('/cmd')`
        // forwarding without altering the parent turn's completion guards because V2 `/command`
        // callbacks carry no caller-minted messageId and may spawn child sessions or no inference.
        try {
          await c.sessionCommand({
            sessionId: promptSessionId,
            ...nativeCommand,
            parts: [...parts],
            delivery: 'steer',
            beforePostCheck: assertStillSteerableBeforePost,
          });
        } catch (error) {
          if (isOpenCodePreAcceptanceSteerRejection(error)) {
            invalidatePublishedStateIfCurrentTurn();
            identity?.onProviderPromptRejected?.();
            throw new ProviderPromptSubmissionRejectedBeforeEffectError('provider_rejected_before_acceptance', error);
          }
          invalidatePublishedStateIfCurrentTurn();
          throw new ProviderPromptSubmissionUnconfirmedError(error);
        }
        identity?.onProviderPromptAccepted?.();
        return;
      }

      const normalizedSteerText = typeof prompt === 'string' ? prompt.trim() : '';
      const cloneConfirmedSteerFloor = (floor: ConfirmedSteerFloor | null): ConfirmedSteerFloor | null => (
        floor
          ? {
              armedEpoch: floor.armedEpoch,
              userMessageId: floor.userMessageId,
              pendingTextEntry: floor.pendingTextEntry,
              preSteerUserMessageIds: new Set(floor.preSteerUserMessageIds),
              terminalAssistantIdsBeforeSteer: new Set(floor.terminalAssistantIdsBeforeSteer),
            }
          : null
      );
      type SteerSnapshot = Readonly<{
        latestSteeredUserMessageId: string | null;
        latestSteerPendingTextEntry: PendingSteeredPromptTextEntry | null;
        latestSteerHadCallerMessageId: boolean;
        turnTerminalAssistantIdsBeforeLatestSteer: Set<string>;
        turnPreSteerUserMessageIds: Set<string>;
        turnSteerAwaitingResponse: boolean;
        turnSteerOutcomeUncertain: boolean;
        idleSignalSeen: boolean;
        idleSignalSeenViaControlPlane: boolean;
        turnInterruptedByProviderOutcome: boolean;
        turnTerminalAssistantEvidenceSeen: boolean;
        turnRequiresPostToolAssistantCompletion: boolean;
      }>;
      const steerPostState: {
        hadObservedMessageId: boolean;
        hadTurnUserMessageId: boolean;
        hadTurnSteeredUserMessageId: boolean;
        armedForPost: boolean;
        armedEpoch: number;
        countedSubmissionInFlight: boolean;
        steerTurnToken: object | null;
        armedFloor: ConfirmedSteerFloor | null;
        pushedPendingTextEntry: PendingSteeredPromptTextEntry | null;
        previousSteerSnapshot: SteerSnapshot | null;
      } = {
        hadObservedMessageId: false,
        hadTurnUserMessageId: false,
        hadTurnSteeredUserMessageId: false,
        armedForPost: false,
        armedEpoch: 0,
        countedSubmissionInFlight: false,
        steerTurnToken: null,
        armedFloor: null,
        pushedPendingTextEntry: null,
        previousSteerSnapshot: null,
      };

      const armSteerForPost = (countSubmissionInFlight: boolean): void => {
        if (steerPostState.armedForPost) return;
        steerPostState.armedForPost = true;
        steerPostState.steerTurnToken = currentTurnInstanceToken;
        steerPostState.hadObservedMessageId = messageId ? observedRemoteTextMessageIds.has(messageId) : false;
        steerPostState.hadTurnUserMessageId = messageId ? turnUserMessageIds.has(messageId) : false;
        steerPostState.hadTurnSteeredUserMessageId = messageId ? turnSteeredUserMessageIds.has(messageId) : false;
        if (turnDeferred === activeTurn && turnPromptActive) {
          steerPostState.armedEpoch = ++latestArmedSteerEpoch;
          const snapshot: SteerSnapshot = {
            latestSteeredUserMessageId,
            latestSteerPendingTextEntry,
            latestSteerHadCallerMessageId,
            turnTerminalAssistantIdsBeforeLatestSteer: new Set(turnTerminalAssistantIdsBeforeLatestSteer),
            turnPreSteerUserMessageIds: new Set(turnPreSteerUserMessageIds),
            turnSteerAwaitingResponse,
            turnSteerOutcomeUncertain,
            idleSignalSeen,
            idleSignalSeenViaControlPlane,
            turnInterruptedByProviderOutcome,
            turnTerminalAssistantEvidenceSeen,
            turnRequiresPostToolAssistantCompletion,
          };
          steerPostState.previousSteerSnapshot = snapshot;
          const preSteerUsers = new Set<string>(turnUserMessageIds);
          if (turnUserMessageId) preSteerUsers.add(turnUserMessageId);
          if (messageId) preSteerUsers.delete(messageId);
          const preSteerAssistants = new Set(turnAssistantMessageIds);
          let pushedEntry: PendingSteeredPromptTextEntry | null = null;
          if (!messageId && normalizedSteerText) {
            pushedEntry = {
              text: normalizedSteerText,
              state: 'in_flight',
              preSteerUserMessageIds: new Set(preSteerUsers),
              matchedUserMessageId: null,
            };
            turnPendingSteeredPromptTexts.push(pushedEntry);
            steerPostState.pushedPendingTextEntry = pushedEntry;
          }
          steerPostState.armedFloor = {
            armedEpoch: steerPostState.armedEpoch,
            userMessageId: messageId ?? null,
            pendingTextEntry: pushedEntry,
            preSteerUserMessageIds: new Set(preSteerUsers),
            terminalAssistantIdsBeforeSteer: new Set(preSteerAssistants),
          };
          latestSteeredUserMessageId = messageId ?? null;
          latestSteerPendingTextEntry = pushedEntry;
          latestSteerHadCallerMessageId = Boolean(messageId);
          turnTerminalAssistantIdsBeforeLatestSteer = preSteerAssistants;
          turnPreSteerUserMessageIds = preSteerUsers;
          deferredPreSteerTerminalAssistantInfos.clear();
          turnSteerAwaitingResponse = true;
          turnSteerOutcomeUncertain = false;
          idleSignalSeen = false;
          idleSignalSeenViaControlPlane = false;
          turnInterruptedByProviderOutcome = false;
          clearIdleWithoutTerminalAssistantTimer();
          turnTerminalAssistantEvidenceSeen = false;
          turnRequiresPostToolAssistantCompletion = false;
          markTurnActivity();
          if (countSubmissionInFlight) {
            if (steerSubmissionInFlightCount === 0) {
              steerSubmissionPendingSinceMs = Date.now();
            }
            steerSubmissionInFlightCount += 1;
            steerPostState.countedSubmissionInFlight = true;
          }
          syncInFlightSteerState();
        }
        if (messageId) {
          observedRemoteTextMessageIds.add(messageId);
          if (turnDeferred === activeTurn && turnPromptActive) {
            turnUserMessageIds.add(messageId);
            turnSteeredUserMessageIds.add(messageId);
          }
        }
      };

      try {
        await c.sessionPromptAsync({
          sessionId: promptSessionId,
          ...(messageId ? { messageId } : {}),
          parts: [...parts],
          delivery: 'steer',
          beforePostCheck: assertStillSteerableBeforePost,
          onBeforePost: () => armSteerForPost(true),
        });
      } catch (error) {
        if (isOpenCodePreAcceptanceSteerRejection(error)) {
          if (steerPostState.armedForPost) {
            if (messageId) {
              if (!steerPostState.hadObservedMessageId) observedRemoteTextMessageIds.delete(messageId);
              if (turnDeferred === activeTurn && turnPromptActive) {
                if (!steerPostState.hadTurnUserMessageId) turnUserMessageIds.delete(messageId);
                if (!steerPostState.hadTurnSteeredUserMessageId) turnSteeredUserMessageIds.delete(messageId);
              }
            }
            const snapshot = steerPostState.previousSteerSnapshot;
            if (
              snapshot
              && turnDeferred === activeTurn
              && turnPromptActive
              && steerPostState.armedEpoch === latestArmedSteerEpoch
            ) {
              if (steerPostState.pushedPendingTextEntry) {
                const pushedIdx = turnPendingSteeredPromptTexts.indexOf(steerPostState.pushedPendingTextEntry);
                if (pushedIdx >= 0) {
                  turnPendingSteeredPromptTexts.splice(pushedIdx, 1);
                }
                if (steerPostState.pushedPendingTextEntry.matchedUserMessageId) {
                  turnSteeredUserMessageIds.delete(steerPostState.pushedPendingTextEntry.matchedUserMessageId);
                }
              }
              const hadNewIdleDuringPost = idleSignalSeen;
              const completedDuringPost = turnTerminalAssistantEvidenceSeen && !turnRequiresPostToolAssistantCompletion;
              if (!completedDuringPost) {
                const previousEntry = snapshot.latestSteerPendingTextEntry;
                const previousEntryStillPending = (
                  previousEntry !== null
                  && turnPendingSteeredPromptTexts.includes(previousEntry)
                );
                const previousEntryMatchedId = previousEntry?.matchedUserMessageId ?? null;
                latestSteerPendingTextEntry = previousEntryStillPending ? previousEntry : null;
                latestSteeredUserMessageId = (
                  previousEntry !== null && !previousEntryStillPending
                    ? (previousEntryMatchedId ?? confirmedSteerFloor?.userMessageId ?? snapshot.latestSteeredUserMessageId)
                    : snapshot.latestSteeredUserMessageId
                );
                latestSteerHadCallerMessageId = snapshot.latestSteerHadCallerMessageId;
                turnTerminalAssistantIdsBeforeLatestSteer = snapshot.turnTerminalAssistantIdsBeforeLatestSteer;
                turnPreSteerUserMessageIds = snapshot.turnPreSteerUserMessageIds;
                turnSteerAwaitingResponse = snapshot.turnSteerAwaitingResponse;
                turnSteerOutcomeUncertain = (
                  previousEntry !== null && previousEntryMatchedId !== null
                    ? false
                    : snapshot.turnSteerOutcomeUncertain
                );
                turnRequiresPostToolAssistantCompletion = (
                  turnRequiresPostToolAssistantCompletion || snapshot.turnRequiresPostToolAssistantCompletion
                );
              }
              idleSignalSeen = hadNewIdleDuringPost || snapshot.idleSignalSeen;
              idleSignalSeenViaControlPlane = hadNewIdleDuringPost
                ? idleSignalSeenViaControlPlane
                : snapshot.idleSignalSeenViaControlPlane;
              turnInterruptedByProviderOutcome = hadNewIdleDuringPost
                ? turnInterruptedByProviderOutcome
                : snapshot.turnInterruptedByProviderOutcome;
              turnTerminalAssistantEvidenceSeen = (
                turnTerminalAssistantEvidenceSeen || snapshot.turnTerminalAssistantEvidenceSeen
              );
              reconcileLiveObservedUserMessagesAgainstPendingSteers();
              const deferredPreSteerEntries = [...deferredPreSteerTerminalAssistantInfos.values()];
              deferredPreSteerTerminalAssistantInfos.clear();
              for (const deferredInfo of deferredPreSteerEntries) {
                observeAssistantCompletionInfoForActiveTurn(deferredInfo);
              }
              syncInFlightSteerState();
            }
          }
          invalidatePublishedStateIfCurrentTurn();
          identity?.onProviderPromptRejected?.();
          throw new ProviderPromptSubmissionRejectedBeforeEffectError('provider_rejected_before_acceptance', error);
        }
        if (!steerPostState.armedForPost) {
          armSteerForPost(false);
        }
        if (steerPostState.pushedPendingTextEntry) {
          steerPostState.pushedPendingTextEntry.state = 'uncertain';
        }
        if (
          turnDeferred === activeTurn
          && turnPromptActive
          && steerPostState.armedEpoch === latestArmedSteerEpoch
        ) {
          turnSteerOutcomeUncertain = true;
        }
        if (turnDeferred === activeTurn && turnPromptActive) {
          reconcileLiveObservedUserMessagesAgainstPendingSteers();
          syncInFlightSteerState();
        } else if (
          turnDeferred === activeTurn
          && !turnPromptActive
          && sessionId === promptSessionId
          && steerPostState.steerTurnToken !== null
          && currentTurnInstanceToken === steerPostState.steerTurnToken
        ) {
          uncertainExternalSteerTurnToken = steerPostState.steerTurnToken;
          syncInFlightSteerState();
        }
        invalidatePublishedStateIfCurrentTurn();
        throw new ProviderPromptSubmissionUnconfirmedError(error);
      } finally {
        const isSameTurnForSubmissionCount = Boolean(
          turnDeferred === activeTurn
          && sessionId === promptSessionId
          && steerPostState.steerTurnToken !== null
          && currentTurnInstanceToken === steerPostState.steerTurnToken,
        );
        if (steerPostState.countedSubmissionInFlight && isSameTurnForSubmissionCount) {
          steerSubmissionInFlightCount = Math.max(0, steerSubmissionInFlightCount - 1);
          if (steerSubmissionInFlightCount === 0) {
            steerSubmissionPendingSinceMs = null;
            clearSteerSubmissionIdlePauseTimer();
          }
        }
        if (idleSignalSeen && turnPromptActive && turnDeferred === activeTurn && turnCancelInFlightCount === 0) {
          void maybeResolveTurnOnIdleSignal();
        }
      }
      if (!steerPostState.armedForPost) {
        if (messageId && turnDeferred === activeTurn && turnPromptActive && turnCompletedAssistantParentIds.has(messageId)) {
          observedRemoteTextMessageIds.add(messageId);
          turnUserMessageIds.add(messageId);
          turnSteeredUserMessageIds.add(messageId);
        } else {
          armSteerForPost(false);
        }
      }
      if (steerPostState.pushedPendingTextEntry) {
        steerPostState.pushedPendingTextEntry.state = 'confirmed';
      }
      if (turnDeferred === activeTurn && turnPromptActive) {
        reconcileLiveObservedUserMessagesAgainstPendingSteers();
      }
      if (
        turnDeferred === activeTurn
        && turnPromptActive
        && turnSteerAwaitingResponse
        && steerPostState.armedFloor
        && steerPostState.armedFloor.armedEpoch >= (confirmedSteerFloor?.armedEpoch ?? 0)
      ) {
        const nextFloor = cloneConfirmedSteerFloor(steerPostState.armedFloor);
        if (nextFloor) {
          if (turnUserMessageId && turnUserMessageId !== nextFloor.userMessageId) {
            nextFloor.preSteerUserMessageIds.add(turnUserMessageId);
          }
          if (nextFloor.userMessageId === null && nextFloor.pendingTextEntry !== null) {
            const matchedId = nextFloor.pendingTextEntry.matchedUserMessageId;
            if (matchedId !== null) {
              nextFloor.userMessageId = matchedId;
              nextFloor.pendingTextEntry = null;
            } else if (!turnPendingSteeredPromptTexts.includes(nextFloor.pendingTextEntry)) {
              nextFloor.userMessageId = latestSteeredUserMessageId;
              nextFloor.pendingTextEntry = null;
            }
          }
          confirmedSteerFloor = nextFloor;
        }
      }
      identity?.onProviderPromptAccepted?.();
      } finally {
        releaseSteerSubmission();
      }
    },

    async sendPromptWithMeta(paramsWithMeta: ProviderPromptWithMeta): Promise<void> {
      const promptSessionId = sessionId;
      if (!promptSessionId) throw new Error('OpenCode server session was not started');
      const c = await ensureClient();
      const effectiveText = typeof paramsWithMeta.text === 'string' ? paramsWithMeta.text : '';

      const nativeCommand = await resolveNativeCommand(effectiveText);
      const shouldOmitCustomMessageId = nativeCommand !== null || omitCustomMessageIdForResumedSession === true;
      const messageID = shouldOmitCustomMessageId
        ? undefined
        : (await resolveOrCreateUserMessageId(paramsWithMeta.localId ?? null)) ?? undefined;
      if (messageID) observedRemoteTextMessageIds.add(messageID);
      const agent = selectedAgent ?? undefined;
      const promptOptions = buildOpenCodePromptOptionPayload(configOverrides);
      turnDeferred = createDeferred<void>();
      // A turn can be aborted from a background poll/SSE callback before sendPromptWithMeta reaches its await.
      // Attach a handler immediately so Node does not treat the rejection as unhandled.
      void turnDeferred.promise.catch(() => undefined);
      const thisTurnDeferred = turnDeferred;
      if (!turnInFlight) {
        currentTurnInstanceToken = {};
      } else {
        currentTurnInstanceToken ??= {};
      }
      turnPromptActive = nativeCommand === null;
      promptDispatchedForActiveTurn = false;
      turnActivitySeen = false;
      turnLastActivityAtMs = Date.now();
      managedServerTurnSupervisor?.captureTurnStartGeneration();
      watchdogFired = false;
      idleSignalSeen = false;
      idleSignalSeenViaControlPlane = false;
      turnInterruptedByProviderOutcome = false;
      statusPollBusySeen = false;
      turnUserMessageId = messageID ?? null;
      turnUserMessageIds.clear();
      turnSteeredUserMessageIds.clear();
      turnCompletedAssistantParentIds.clear();
      turnPendingSteeredPromptTexts = [];
      liveConfirmedUserTextByMessageId.clear();
      pendingUnconfirmedLivePartTextByMessageId.clear();
      confirmedSteerFloor = null;
      latestSteerPendingTextEntry = null;
      turnTerminalAssistantIdsBeforeLatestSteer.clear();
      turnPreSteerUserMessageIds.clear();
      deferredPreSteerTerminalAssistantInfos.clear();
      turnSteerAwaitingResponse = false;
      turnSteerOutcomeUncertain = false;
      uncertainExternalSteerTurnToken = null;
      latestSteerHadCallerMessageId = false;
      latestSteeredUserMessageId = null;
      steerSubmissionInFlightCount = 0;
      steerSubmissionPendingSinceMs = null;
      clearSteerSubmissionIdlePauseTimer();
      steerPromptSubmissionChain = Promise.resolve();
      turnControlPlanePollEpoch += 1;
      turnPromptLocalId = readNonBlankOpaqueIdentifier(paramsWithMeta.localId);
      turnPromptTextForBackfill = paramsWithMeta.text;
      turnPromptEffectiveTextForBackfill = effectiveText;
      turnPrePromptMessageIdsAll = null;
      turnPreexistingMessageIds = null;
      handledPermissionIds = new Set<string>();
      handledQuestionIds = new Set<string>();
      inFlightPermissionIds = new Set<string>();
      inFlightQuestionIds = new Set<string>();
      unconfirmedPermissionBlockerIds = new Set<string>();
      unconfirmedQuestionBlockerIds = new Set<string>();
      turnAwaitingUserResponseCount = 0;
      turnAwaitingUserResponseEpoch += 1;
      parentRequestEpoch += 1;
      if (!hasPendingRequestReplyRecovery()) {
        clearRequestReplyRecoveryTimer();
        authoritativeRequestInventoryRefreshInFlight = null;
        authoritativeRequestInventoryRefreshRerunRequested = false;
      }
      pendingPermissionRepliesByKey = retainActiveNativeChildEntries(pendingPermissionRepliesByKey) ?? new Map<string, PendingPermissionReply>();
      approvedPermissionRequestMetaByKey = retainActiveNativeChildEntries(approvedPermissionRequestMetaByKey) ?? new Map<string, ApprovedPermissionRequestMeta>();
      pendingQuestionRepliesByKey = retainActiveNativeChildEntries(pendingQuestionRepliesByKey) ?? new Map<string, PendingQuestionReply>();
      for (const map of [unconfirmedPermissionAttemptGenByKey, unconfirmedQuestionAttemptGenByKey]) {
        for (const key of Array.from(map.keys())) {
          if (![...sidechainIdByRemoteSessionId.keys()].some((id) => key.startsWith(`${id}\u0000`))) {
            map.delete(key);
          }
        }
      }
      syncInFlightSteerState();

      const serverReadyForPrompt = await waitForServerConnectedBeforePrompt(thisTurnDeferred, promptSessionId);
      if (!serverReadyForPrompt) {
        throwPromptNotDispatched('server readiness ended before prompt_async');
      }

      // Fail-closed connected-service broker preflight after the server has reported connected but
      // before any prompt reaches OpenCode. No-op for native + direct-API-key sessions (the preflight
      // returns ready). For a connected brokered session whose broker is not materialized/reachable,
      // fail the turn closed instead of letting the prompt fall through to unmanaged OpenCode auth.
      const brokerReadiness = await waitForConnectedBrokerPreflightBeforePrompt(thisTurnDeferred, promptSessionId);
      if (brokerReadiness === null) {
        throwPromptNotDispatched('connected broker preflight ended before prompt_async');
      } else if (brokerReadiness.ready === false) {
        failTurnDueToConnectedBrokerNotReady(brokerReadiness.reason);
        await thisTurnDeferred.promise;
        return;
      }

      const requiredMcpReadiness = await waitForRequiredMcpServerBeforePrompt(thisTurnDeferred, promptSessionId);
      if (requiredMcpReadiness === null) {
        throwPromptNotDispatched('required Happier MCP readiness ended before prompt_async');
      } else if (requiredMcpReadiness.status === 'failed') {
        const detail = requiredMcpReadiness.error instanceof Error
          ? requiredMcpReadiness.error.message
          : formatErrorForUi(requiredMcpReadiness.error, { maxChars: 1_000 }).trim();
        throwPromptNotDispatched(
          `required Happier MCP registration failed${detail ? `: ${detail}` : ''}`,
        );
      }

      let model: OpenCodeModelRef | undefined;
      try {
        model = await resolvePromptModelOverride(paramsWithMeta.meta);
      } catch (error) {
        setThinking(false);
        await flushAndClearStreamWriters({
          reason: 'abort',
          interruptedReason: 'provider_session_error',
        });
        surfaceOpenCodeRuntimeFailure('session_error', error);
        rejectTurn(error);
        throw error;
      }

      if (nativeCommand) {
        try {
          if (promptOptions.config) {
            throw new ProviderPromptSubmissionRejectedBeforeEffectError('provider_rejected_before_acceptance', new Error('OpenCode native commands do not support legacy prompt config fields'));
          }
          const parts = await buildOpenCodePromptParts({ cwd: params.directory, text: '', metadata: paramsWithMeta.meta });
          await Promise.race([
            c.sessionCommand({ sessionId: promptSessionId, ...nativeCommand, agent, model, ...(promptOptions.variant ? { variant: promptOptions.variant } : {}), parts: [...parts] }),
            thisTurnDeferred.promise,
          ]);
          await paramsWithMeta.onProviderPromptSubmitted?.();
          paramsWithMeta.onProviderPromptAccepted?.();
          // V2 acknowledges callback completion, which can start a child session or no prompt.
          // Any generated inference is observed by the existing native session status/transcript owner.
          if (turnDeferred === thisTurnDeferred) {
            params.session.sendAgentMessage(provider, { type: 'task_complete', id: ensureActiveLifecycleMarkerId() });
            resolveTurn({ preserveProviderWork: true });
          }
          if (!providerObservedBusy) setThinking(false);
          return;
        } catch (error) {
          const failure = error instanceof OpenCodeServerCommandUnsupportedError
            ? new ProviderPromptSubmissionRejectedBeforeEffectError('provider_rejected_before_acceptance', error)
            : error;
          if (!turnDeferred) throw failure;
          setThinking(false);
          await flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'native_command_error' });
          if (isAbortLikeError(failure)) {
            params.session.sendAgentMessage(provider, { type: 'turn_aborted', id: ensureActiveLifecycleMarkerId() });
          } else {
            surfaceOpenCodeRuntimeFailure('stream_error', failure);
          }
          rejectTurn(failure);
          throw failure;
        }
      }

      const controlAbort = new AbortController();
      turnControlAbort = controlAbort;
      const deadlockGuardLoop = runTurnDeadlockGuard(controlAbort.signal).catch((error) => {
        logger.debug('[OpenCodeServer] turn deadlock guard failed (non-fatal)', error);
      });
      let prePromptMessageIdsForBackfill: Set<string> | null = null;

      if (controlAbort.signal.aborted) {
        // Abort handling (runtime.cancel) will reject the turn; do not attempt to send another prompt.
        await awaitPreDispatchTurnSettlement(thisTurnDeferred, 'control abort fired before prompt_async');
      }
      if (!isActiveSubmission(thisTurnDeferred, promptSessionId)) {
        await awaitPreDispatchTurnSettlement(thisTurnDeferred, 'active prompt turn ended before prompt_async');
      }

      try {
        const raw = c.sessionMessagesListRaw
          ? await c.sessionMessagesListRaw({ sessionId: promptSessionId })
          : await c.sessionMessagesList({ sessionId: promptSessionId });
        if (!Array.isArray(raw)) throw new Error('OpenCode session message inventory was malformed');
        const items = raw;
        const ids: string[] = [];
        for (const row of items) {
          const id = extractOpenCodeSessionMessageId(row);
          if (id) ids.push(id);
        }
        prePromptMessageIdsForBackfill = new Set<string>(ids);
        turnPrePromptMessageIdsAll = prePromptMessageIdsForBackfill;
        const tail = ids.length > turnPreexistingSnapshotLimit ? ids.slice(ids.length - turnPreexistingSnapshotLimit) : ids;
        turnPreexistingMessageIds = new Set<string>(tail);
      } catch {
        // Best-effort: fall back to turnPromptActive-only gating.
        turnPreexistingMessageIds = null;
        turnPrePromptMessageIdsAll = null;
      }

      if (!isActiveSubmission(thisTurnDeferred, promptSessionId)) {
        await awaitPreDispatchTurnSettlement(thisTurnDeferred, 'active prompt turn ended before prompt_async');
      }

      try {
        const promptProjection = buildOpenCodePromptParts({
          cwd: params.directory,
          text: effectiveText,
          metadata: paramsWithMeta.meta,
        });
        const promptParts = Array.isArray(promptProjection)
          ? promptProjection
          : await promptProjection;
        const promptAsyncPromise = c.sessionPromptAsync({
          sessionId: promptSessionId,
          messageId: messageID,
          agent,
          model,
          ...promptOptions,
          parts: [...promptParts],
        });
        const promptAsyncOutcome = await Promise.race([
          promptAsyncPromise.then(
            () => ({ type: 'prompt_resolved' as const }),
            (error: unknown) => ({ type: 'prompt_rejected' as const, error }),
          ),
          thisTurnDeferred.promise.then(
            () => ({ type: 'turn_resolved' as const }),
            (error: unknown) => ({ type: 'turn_rejected' as const, error }),
          ),
        ]);
        if (promptAsyncOutcome.type === 'turn_rejected') {
          await deadlockGuardLoop.catch(() => {});
          throw promptAsyncOutcome.error;
        }
        if (promptAsyncOutcome.type === 'turn_resolved') {
          await deadlockGuardLoop.catch(() => {});
          if (paramsWithMeta.onProviderPromptSubmitted) {
            throw new ProviderPromptSubmissionUnconfirmedError();
          }
          return;
        }
        if (promptAsyncOutcome.type === 'prompt_rejected') {
          throw promptAsyncOutcome.error;
        }
      } catch (error) {
        if (!turnDeferred) {
          throw error;
        }
        setThinking(false);
        await flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'prompt_async_error' });
        if (isAbortLikeError(error)) {
          params.session.sendAgentMessage(provider, { type: 'turn_aborted', id: ensureActiveLifecycleMarkerId() });
        } else {
          surfaceOpenCodeRuntimeFailure('stream_error', error);
        }
        rejectTurn(error);
        throw error;
      }
      void publishDynamicSessionOptionsBestEffort();
      await paramsWithMeta.onProviderPromptSubmitted?.();
      paramsWithMeta.onProviderPromptAccepted?.();
      if (isActiveSubmission(thisTurnDeferred, promptSessionId)) {
        promptDispatchedForActiveTurn = true;
        syncInFlightSteerState();
      }
      if (shouldOmitCustomMessageId && !turnUserMessageId) {
        const vendorAssignedUserMessageId = await backfillVendorAssignedUserMessageIdBestEffort({
          localIdRaw: paramsWithMeta.localId ?? null,
          promptText: paramsWithMeta.text,
          promptTextAlternates: [effectiveText],
          prePromptMessageIds: prePromptMessageIdsForBackfill,
        });
        if (
          vendorAssignedUserMessageId
          && isActiveSubmission(thisTurnDeferred, promptSessionId)
        ) {
          turnUserMessageId = vendorAssignedUserMessageId;
          noteUserMessageIdForActiveTurn(vendorAssignedUserMessageId);
          if (turnSteerAwaitingResponse && vendorAssignedUserMessageId !== latestSteeredUserMessageId) {
            turnPreSteerUserMessageIds.add(vendorAssignedUserMessageId);
          }
          const activeConfirmedFloor = confirmedSteerFloor as ConfirmedSteerFloor | null;
          if (activeConfirmedFloor && vendorAssignedUserMessageId !== activeConfirmedFloor.userMessageId) {
            activeConfirmedFloor.preSteerUserMessageIds.add(vendorAssignedUserMessageId);
          }
        }
      }

      const pollControlPlaneOnce = async () => {
        if (controlAbort.signal.aborted) return;
        try {
          await pollIdleStatusFromControlPlaneBestEffort(controlAbort.signal);
        } catch (error) {
          logger.debug('[OpenCodeServer] status polling step failed (non-fatal)', {
            sessionId,
            error,
          });
        }
        void maybeResolveTurnOnIdleSignal();
      };

      const pollLoop = (async () => {
        await pollControlPlaneOnce();
        while (!controlAbort.signal.aborted) {
          await new Promise<void>((resolve) => {
            const onAbort = () => {
              cleanup();
              clearTimeout(timer);
              resolve();
            };
            const cleanup = () => {
              controlAbort.signal.removeEventListener('abort', onAbort);
            };

            const timer = setTimeout(() => {
              cleanup();
              resolve();
            }, turnPromptActive && !idleSignalSeen ? turnActivePollSleepMs : pollSleepMs);
            timer.unref?.();

            controlAbort.signal.addEventListener('abort', onAbort, { once: true });
            if (controlAbort.signal.aborted) {
              cleanup();
              clearTimeout(timer);
              resolve();
            }
          });
          await pollControlPlaneOnce();
        }
      })().catch((error) => {
        logger.debug('[OpenCodeServer] control-plane polling loop failed (non-fatal)', error);
      });

      try {
        await thisTurnDeferred.promise;
        if (shouldOmitCustomMessageId) {
          await backfillVendorAssignedUserMessageIdBestEffort({
            localIdRaw: paramsWithMeta.localId ?? null,
            promptText: paramsWithMeta.text,
            promptTextAlternates: [effectiveText],
            prePromptMessageIds: prePromptMessageIdsForBackfill,
          });
        }
      } finally {
        try {
          controlAbort.abort();
        } catch {
          // ignore
        }
        await pollLoop.catch(() => {});
        await deadlockGuardLoop.catch(() => {});
      }
    },

    async compactContext(command: string): Promise<void> {
      if (!sessionId) throw new Error('OpenCode server session was not started');
      const c = await ensureClient();
      const model = await resolveCompactionModel(c);
      manualCompactionSequence += 1;
      const manualCompaction = {
        lifecycleId: `opencode:context-compaction:${sessionId}:manual:${manualCompactionSequence}`,
        terminalObserved: false,
      };
      activeManualCompaction = manualCompaction;
      compactionInProgress = true;
      syncInFlightSteerState();
      turnPromptActive = true;
      turnActivitySeen = false;
      managedServerTurnSupervisor?.captureTurnStartGeneration();
      clearIdleSignalState();
      statusPollBusySeen = false;
      turnUserMessageId = null;
      turnPromptLocalId = null;
      turnPromptTextForBackfill = command;
      turnPromptEffectiveTextForBackfill = command;
      turnPrePromptMessageIdsAll = null;
      turnPreexistingMessageIds = null;

      sendContextCompactionEvent({
        type: 'context-compaction',
        phase: 'started',
        provider: 'opencode',
        source: 'user-command',
        trigger: 'manual',
        lifecycleId: manualCompaction.lifecycleId,
        providerSessionId: sessionId,
      });

      let retainManualCompactionForDelayedEvent = false;
      try {
        await c.sessionSummarize({ sessionId, model, auto: false });
        // Released V2 `POST /api/session/:id/compact` durably admits a `SessionInbox.Compaction`
        // request (`protocol session.ts session.compact`) and runs it at the next step boundary;
        // the HTTP return is admission, not completion. The real lifecycle is
        // `session.compaction.started|ended|failed`. Emitting completed here would falsely
        // complete before the provider runs, so the manual lifecycle stays open for the delayed
        // event. V1 `summarize` is synchronous, so its HTTP return stays the completion signal.
        const v2AsyncAdmission = c.supportsInFlightSteer();
        if (!v2AsyncAdmission && !manualCompaction.terminalObserved) {
          sendContextCompactionEvent({
            type: 'context-compaction',
            phase: 'completed',
            provider: 'opencode',
            source: 'runtime',
            trigger: 'manual',
            lifecycleId: manualCompaction.lifecycleId,
            providerSessionId: sessionId,
          });
        }
        if (v2AsyncAdmission && !manualCompaction.terminalObserved) {
          retainManualCompactionForDelayedEvent = true;
        }
      } catch (error) {
        if (!manualCompaction.terminalObserved) {
          const sanitizedErrorPreview = formatErrorForUi(error, { maxChars: 1_000 }).trim();
          sendContextCompactionEvent({
            type: 'context-compaction',
            phase: 'failed',
            provider: 'opencode',
            source: 'runtime',
            trigger: 'manual',
            lifecycleId: manualCompaction.lifecycleId,
            providerSessionId: sessionId,
            ...(sanitizedErrorPreview ? { sanitizedErrorPreview } : {}),
          });
        }
        setThinking(false);
        await flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'compact_context_error' });
        rejectTurn(error);
        throw error;
      } finally {
        // V2 async admission keeps the manual lifecycle open for the delayed ended/failed
        // event; clearing here would orphan the real completion and falsely idle the turn.
        if (
          retainManualCompactionForDelayedEvent &&
          !manualCompaction.terminalObserved &&
          activeManualCompaction === manualCompaction
        ) {
          // Keep activeManualCompaction and compactionInProgress for the event owner.
        } else {
          if (activeManualCompaction === manualCompaction) {
            activeManualCompaction = null;
          }
          compactionInProgress = false;
        }
        syncInFlightSteerState();
      }
    },

    flushTurn(): void {
      turnInFlight = false;
      promptDispatchedForActiveTurn = false;
      if (!providerObservedBusy) {
        currentTurnInstanceToken = null;
        uncertainExternalSteerTurnToken = null;
      }
      syncInFlightSteerState();
      if (!providerObservedBusy) setThinking(false);
    },

    async cancel(): Promise<void> {
      if (!sessionId) return;
      const cancelledSessionId = sessionId;
      const cancelledProviderTurnId =
        turnInFlight || turnDeferred || turnPromptActive || activeLifecycleMarkerId
          ? ensureActiveLifecycleMarkerId()
          : null;
      turnCancelInFlightCount += 1;
      syncInFlightSteerState();
      try {
        const c = await ensureClient();
        const suppressionGeneration = armSessionAbortErrorSuppression(cancelledSessionId);
        const abortPromise = c.sessionAbort({ sessionId: cancelledSessionId });

        try {
          const outcome = await Promise.race([
            abortPromise.then(() => 'done' as const),
            new Promise<'timeout'>((resolve) => {
              const timer = setTimeout(() => resolve('timeout'), abortTimeoutMs);
              timer.unref?.();
            }),
          ]).catch(() => 'done' as const);

          if (outcome === 'timeout') {
            void abortPromise.catch(() => {});
          }
        } finally {
          clearSessionAbortErrorSuppression(cancelledSessionId, suppressionGeneration);
        }

        if (sessionId === cancelledSessionId) {
          setThinking(false);
          await flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'cancelled' });
        }
        if (cancelledProviderTurnId) {
          await surfacePrimarySessionRuntimeIssue({
            cause: 'cancelled',
            provider,
            providerTurnId: cancelledProviderTurnId,
            session: params.session,
          }).catch((error) => {
            logger.debug('[opencode] Failed to persist explicit turn cancellation (non-fatal)', error);
          });
        }
        if (sessionId === cancelledSessionId) {
          rejectTurn(new Error('OpenCode session aborted'));
          resetRuntimeState();
          foregroundToolTracker.resetForProviderSession(cancelledSessionId);
        }
      } finally {
        turnCancelInFlightCount = Math.max(0, turnCancelInFlightCount - 1);
        syncInFlightSteerState();
      }
    },

    async cancelActiveTurnForInterrupt(opts?: Readonly<{ expectedTurnToken?: unknown }>): Promise<void> {
      if (!sessionId) {
        throw new Error('OpenCode session is not active');
      }
      const expectedTurnToken = opts?.expectedTurnToken;
      const checkTurnTokenStillTarget = (): 'proceed' | 'already_idle' => {
        if (expectedTurnToken === undefined) return 'proceed';
        if (currentTurnInstanceToken === null) return 'already_idle';
        if (expectedTurnToken === null || currentTurnInstanceToken !== expectedTurnToken) {
          throw new Error('OpenCode active turn changed before interrupt');
        }
        return 'proceed';
      };
      if (checkTurnTokenStillTarget() === 'already_idle') return;
      const cancelledSessionId = sessionId;
      const targetTurnToken = currentTurnInstanceToken;
      const targetTurnDeferred = turnDeferred;
      const isStillTargetTurn = (): boolean => (
        sessionId === cancelledSessionId
        && turnDeferred === targetTurnDeferred
        && currentTurnInstanceToken === targetTurnToken
      );
      const cancelledProviderTurnId =
        turnInFlight || turnDeferred || turnPromptActive || activeLifecycleMarkerId
          ? ensureActiveLifecycleMarkerId()
          : null;
      const checkStillTargetAfterAbort = (): 'proceed' | 'already_idle' => {
        if (sessionId !== cancelledSessionId) {
          throw new Error('OpenCode session changed during interrupt');
        }
        if (isStillTargetTurn()) return 'proceed';
        if (currentTurnInstanceToken === null && turnDeferred === null) return 'already_idle';
        throw new Error('OpenCode active turn changed during interrupt');
      };
      let interruptSuppressionGeneration: number | null = null;
      turnCancelInFlightCount += 1;
      syncInFlightSteerState();
      try {
        const c = await ensureClient();
        if (sessionId !== cancelledSessionId) {
          throw new Error('OpenCode session changed before interrupt');
        }
        if (checkTurnTokenStillTarget() === 'already_idle') return;
        if (!isStillTargetTurn()) {
          throw new Error('OpenCode active turn changed before interrupt');
        }

        interruptSuppressionGeneration = armConfirmedInterruptErrorSuppression(cancelledSessionId);
        const abortController = new AbortController();
        let abortTimer: ReturnType<typeof setTimeout> | null = null;
        let abortError: unknown = null;
        let abortTimedOut = false;
        try {
          abortTimer = setTimeout(() => {
            abortController.abort(new Error(`OpenCode interrupt timed out after ${abortTimeoutMs}ms`));
          }, abortTimeoutMs);
          abortTimer.unref?.();
          // OpenCode's V2 `/api/session/:id/interrupt` endpoint is session-scoped (no execution ID
          // in the wire contract): local `expectedTurnToken` guards prevent Happier-initiated turn
          // rollovers from being aborted, while an external same-session prompt race during the HTTP
          // round trip remains an inherent provider contract limit.
          const abortPromise = c.sessionAbort({ sessionId: cancelledSessionId, signal: abortController.signal });
          // Prevent late rejection from becoming an unhandledRejection if the local timeout race wins.
          void abortPromise.catch(() => {});
          await Promise.race([
            abortPromise,
            new Promise<never>((_resolve, reject) => {
              abortController.signal.addEventListener('abort', () => {
                abortTimedOut = true;
                reject(new Error(`OpenCode interrupt did not confirm within ${abortTimeoutMs}ms`));
              }, { once: true });
            }),
          ]);
        } catch (error) {
          abortError = error;
        } finally {
          if (abortTimer) clearTimeout(abortTimer);
        }

        if (abortError !== null) {
          logger.warnFile('[OpenCodeServer] Pending interrupt_and_send abort did not confirm; refusing to release replacement send', {
            sessionId: cancelledSessionId,
            timedOut: abortTimedOut,
            error: abortError instanceof Error ? abortError.message : String(abortError),
          });
          throw abortError;
        }

        if (checkStillTargetAfterAbort() === 'already_idle') return;

        setThinking(false);
        await flushAndClearStreamWriters({ reason: 'abort', interruptedReason: 'cancelled' });
        if (checkStillTargetAfterAbort() === 'already_idle') return;
        if (cancelledProviderTurnId) {
          await surfacePrimarySessionRuntimeIssue({
            cause: 'cancelled',
            provider,
            providerTurnId: cancelledProviderTurnId,
            session: params.session,
          }).catch((error) => {
            logger.warnFile('[opencode] Failed to persist explicit turn cancellation (non-fatal)', error);
          });
        }
        if (checkStillTargetAfterAbort() === 'already_idle') return;
        rejectTurn(new Error('OpenCode session aborted'));
        resetRuntimeState();
        foregroundToolTracker.resetForProviderSession(cancelledSessionId);
      } finally {
        if (interruptSuppressionGeneration !== null) {
          clearConfirmedInterruptErrorSuppression(cancelledSessionId, interruptSuppressionGeneration);
        }
        turnCancelInFlightCount = Math.max(0, turnCancelInFlightCount - 1);
        syncInFlightSteerState();
        if (turnCancelInFlightCount === 0 && idleSignalSeen && turnPromptActive && turnDeferred) {
          void maybeResolveTurnOnIdleSignal();
        }
      }
    },

    async reset(): Promise<void> {
      if (resetInFlight) return resetInFlight;
      const acquisition = clientAcquisition;
      if (acquisition) acquisition.cancelled = true;
      const operation = Promise.resolve().then(async () => {
        rejectTurn(new Error('OpenCode runtime reset'));
        resetRuntimeState();
        connectedBrokerPreflight = null;
        resetServerConnectedReadiness();
        setThinking(false);
        sessionId = null;
        const childSessionIds = Array.from(sidechainIdByRemoteSessionId.keys());
        sidechainIdByRemoteSessionId.clear();
        for (const childSessionId of childSessionIds) retireNativeChildAttention(childSessionId);
        inFlightChildPermissionReplyKeys.clear();
        inFlightChildQuestionReplyKeys.clear();
        unconfirmedChildPermissionReplyKeys.clear();
        unconfirmedChildQuestionReplyKeys.clear();
        unconfirmedPermissionAttemptGenByKey.clear();
        unconfirmedQuestionAttemptGenByKey.clear();
        handledChildPermissionReplyKeys.clear();
        handledChildQuestionReplyKeys.clear();
        clearRequestReplyRecoveryTimer();
        pendingPermissionRepliesByKey = null;
        approvedPermissionRequestMetaByKey = null;
        pendingQuestionRepliesByKey = null;
        backgroundTaskByRemoteSessionId.clear();
        completedBackgroundTaskCallKeys.clear();
        sidechainStreamSeenBySidechainId.clear();
        pendingTaskSidechainImportsBySidechainId.clear();
        externalHistoryReconciliationPending = false;
        parentRequestEpoch += 1;
        authoritativeRequestInventoryRefreshInFlight = null;
        authoritativeRequestInventoryRefreshRerunRequested = false;
        foregroundToolTracker.resetForProviderSession(null);
        selectedAgent = null;
        selectedModel = null;
        selectedModelWasQualifiedOverride = false;
        currentContextModelId = null;
        contextWindowTokensByModelId.clear();
        currentStep = null;
        pendingStepUsageRecovery?.abort();
        pendingStepUsageRecovery = null;
        omitCustomMessageIdForResumedSession = false;
        suppressSessionErrorAbortNotificationForSessionId = null;
        confirmedInterruptSuppressionGeneration += 1;
        confirmedInterruptInFlightForSessionId = null;
        for (const key of Object.keys(configOverrides)) delete configOverrides[key];
        // Acquisition owns disposal when reset overtakes it, before any caller can use its client.
        await acquisition?.promise.catch(() => {});
        // OpenCode owns MCP registrations per directory and server name. Because another Happier
        // session cannot replace this session's projected names, teardown removes only registrations
        // that this runtime successfully established.
        invalidateMcpServersForCurrentDirectory();
        mcpServerRegistrationRerunRequested = false;
        const registrationInFlight = mcpServerRegistrationInFlight;
        if (registrationInFlight) await registrationInFlight;
        if (client) {
          for (const registration of registeredMcpServers.splice(0)) {
            try {
              await client.mcpDisconnect(registration);
            } catch (error) {
              logger.debug('[OpenCodeServer] Failed to disconnect session-scoped MCP server (non-fatal)', {
                ...registration,
                error,
              });
            }
          }
        }
        if (subscriptionAbort) {
          try {
            subscriptionAbort.abort();
          } catch {
            // ignore
          }
          subscriptionAbort = null;
        }
        if (client) {
          try {
            await client.dispose();
          } catch (e) {
            logger.debug('[OpenCodeServer] Failed to dispose client (non-fatal)', e);
          }
          client = null;
        }
        lastPublishedInFlightSteerState = null;
      });
      resetInFlight = operation;
      try {
        await operation;
      } finally {
        if (resetInFlight === operation) resetInFlight = null;
      }
    },

    async setSessionMode(modeId: string): Promise<void> {
      const trimmed = typeof modeId === 'string' ? modeId.trim() : '';
      if (sessionId && trimmed) {
        const c = await ensureClient();
        await c.sessionSetAgent({ sessionId, agent: trimmed });
      }
      selectedAgent = trimmed.length > 0 ? trimmed : null;
      publishDynamicSessionOptionsBestEffort();
    },

    async setSessionConfigOption(configId: string, value: string | number | boolean | null): Promise<void> {
      const normalizedId = typeof configId === 'string' ? configId.trim() : '';
      if (!normalizedId) return;
      if (normalizedId === 'reasoning_effort') {
        const variant = value === null ? '' : typeof value === 'string' ? value.trim() : String(value).trim();
        if (sessionId) {
          const c = await ensureClient();
          await c.sessionSetModel({
            sessionId,
            ...(selectedModel ? { model: selectedModel } : {}),
            ...(variant ? { variant } : {}),
          });
        }
        if (!variant) {
          delete configOverrides.variant;
          return;
        }
        configOverrides.variant = variant;
        return;
      }
      if (value === null) {
        delete configOverrides[normalizedId];
        return;
      }
      configOverrides[normalizedId] = value;
    },

    async setSessionModel(modelId: string): Promise<void> {
      const trimmed = typeof modelId === 'string' ? modelId.trim() : '';
      if (!trimmed) {
        selectedModel = null;
        selectedModelWasQualifiedOverride = false;
        publishDynamicSessionOptionsBestEffort();
        return;
      }
      const nextModel = await resolveModelOverride(trimmed);
      if (sessionId && nextModel) {
        const c = await ensureClient();
        const variant = typeof configOverrides.variant === 'string' ? configOverrides.variant.trim() : '';
        await c.sessionSetModel({ sessionId, model: nextModel, ...(variant ? { variant } : {}) });
      }
      selectedModel = nextModel;
      selectedModelWasQualifiedOverride = parseOpenCodeModelId(trimmed) !== null;
      publishDynamicSessionOptionsBestEffort();
    },
  };
}
