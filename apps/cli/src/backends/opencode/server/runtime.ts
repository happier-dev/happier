import { createSubAgentLaunchReceipt } from '@happier-dev/protocol/tools/v2';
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
  OpenCodeServerCommandUnsupportedError,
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
  readOpenCodeV2SessionModel,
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
import { buildOpenCodeThinkingModelOptionsFromVariants, openCodeThinkingOptionId } from '../modelOptions/openCodeThinkingModelOption';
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
  | { source: 'control-plane-history'; observeForeground?: boolean; partId?: string }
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
  const errorType = normalizeString(asRecord(error)?.type).trim().toLowerCase();
  if (errorType === 'output-limit') return false;
  const text = (extractOpenCodeErrorText(error) ?? '').trim().toLowerCase();
  if (!text) return false;
  if (/\boutput\s+token\s+limit\b/u.test(text)) return false;
  return (
    /\bcontext\s+(length|window|limit|overflow)\b/u.test(text)
    || /\b(maximum|max)\s+(context|token|tokens)\b/u.test(text)
    || /\btoken\s+(limit|budget|window)\b/u.test(text)
    || /\btoo\s+many\s+tokens\b/u.test(text)
  );
}

function buildOpenCodePromptOptionPayload(configOverrides: Readonly<Record<string, unknown>>, includeVariant: boolean): Readonly<{
  variant?: string;
  config?: Record<string, unknown>;
}> {
  const variant = includeVariant && typeof configOverrides.variant === 'string' ? configOverrides.variant.trim() : '';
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
  onInFlightSteerAvailabilityChange?: () => void;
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
  let executionRunV2SelectionApplied = false;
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
  let turnActivitySeen = false;
  let turnLastActivityAtMs = 0;
  let watchdogFired = false;
  let turnUserMessageId: string | null = null;
  let awaitingUnidentifiedPromptAdmission = false;
  let turnPromptLocalId: string | null = null;
  let turnPromptTextForBackfill = '';
  let turnPromptEffectiveTextForBackfill = '';
  let turnPrePromptMessageIds: ReadonlySet<string> | null = null;
  const turnUserMessageIds = new Set<string>();
  const turnAssistantMessageIds = new Set<string>();
  const turnStreamedAssistantMessageIds = new Set<string>();
  const turnLiveKnownAssistantMessageIds = new Set<string>();
  const turnLiveKnownToolCallKeys = new Set<string>();
  let turnAssistantTranscriptActivitySeen = false;
  type TerminalAssistantEvidence = 'length' | 'terminal';
  let turnTerminalAssistantEvidence: TerminalAssistantEvidence | null = null;
  let turnRequiresPostToolAssistantCompletion = false;
  let idleWithoutTerminalAssistantTimer: ReturnType<typeof setTimeout> | null = null;
  let idleSignal: Readonly<{ kind: 'idle' } | { kind: 'failed-execution'; observedIdle: boolean }> | null = null;
  let statusPollBusySeen = false;
  let resolvingIdleForTurn: Deferred<void> | null = null;
  let turnControlAbort: AbortController | null = null;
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
  let compactionInProgress = false;
  let retryBackoffUntilMs: number | null = null;
  let firstGenericRetryAtMs: number | null = null;
  let genericRetryNoticeSentForTurn = false;
  type ProviderRequestReply = (client: OpenCodeServerRuntimeClient) => Promise<boolean>;
  type SubmitProviderRequestReply = (send: ProviderRequestReply, onAccepted?: () => void) => Promise<void>;
  type ProviderRequest = {
    sessionId: string;
    state: 'processing' | 'reply_unconfirmed' | 'settled';
    reply?: () => Promise<void>;
  };
  const permissionRequests = new Map<string, ProviderRequest>();
  const questionRequests = new Map<string, ProviderRequest>();
  const providerRequestInventories = [permissionRequests, questionRequests];
  const hasUnconfirmedProviderRequests = (): boolean =>
    providerRequestInventories.some((requests) => [...requests.values()].some((request) => request.state === 'reply_unconfirmed'));
  let providerRequestRetry: ReturnType<typeof setTimeout> | undefined;
  let providerRequestDiscovery: {
    sessionId: string;
    includeForeground: boolean;
    retiredChildren?: Set<string>;
  } | null = null;
  const clearProviderRequestRetry = (): void => {
    clearTimeout(providerRequestRetry);
    providerRequestRetry = undefined;
  };
  const retireProviderRequests = (remoteSessionId: string | null): void => {
    for (const requests of providerRequestInventories) {
      for (const [id, request] of requests) {
        if (request.sessionId === remoteSessionId) requests.delete(id);
      }
    }
    if (providerRequestDiscovery && remoteSessionId) {
      if (providerRequestDiscovery.sessionId === remoteSessionId) {
        providerRequestDiscovery.includeForeground = false;
      } else {
        (providerRequestDiscovery.retiredChildren ??= new Set()).add(remoteSessionId);
      }
    }
    if (providerRequestDiscovery && !providerRequestDiscovery.includeForeground && activeNativeChildren.size === 0) {
      providerRequestDiscovery = null;
    }
    if (!providerRequestDiscovery && !hasUnconfirmedProviderRequests()) clearProviderRequestRetry();
  };
  let userMessageIdLastTimestampMs = 0;
  let userMessageIdCounter = 0;
  const observedRemoteTextMessageIds = new Set<string>();
  let suppressSessionErrorAbortNotificationForSessionId: string | null = null;
  let abortSuppressionGeneration = 0;
  const turnChangeCollector = new TurnChangeSetCollector({
    provider,
    snapshotUnifiedDiff: true,
  });
  let turnChangeCollectorEpoch = 0;
  let turnStartSeqInclusive = 0;

  let turnStreamKey: string | null = null;
  const accumulatedTextByPartKey = new Map<string, {
    remoteSessionId: string;
    messageId: string;
    type: 'text' | 'reasoning';
    text: string;
  }>();
  const getAccumulatedPart = (remoteSessionId: string, messageId: string, type: 'text' | 'reasoning') => {
    const key = buildTranscriptPartKey(remoteSessionId, messageId, type);
    let part = accumulatedTextByPartKey.get(key);
    if (!part) {
      part = { remoteSessionId, messageId, type, text: '' };
      accumulatedTextByPartKey.set(key, part);
    }
    return part;
  };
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
  const toolCallForwardingByCallKey = new Map<string, {
    publication: Promise<void>;
    historyResult?: 'pending' | 'retained';
  }>();
  const toolResultSentByCallId = new Map<string, 'turn' | 'runtime'>();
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
    if (isPrePromptMessageId(messageID) && messageID !== turnUserMessageId) return false;
    const parentId = readNonBlankOpaqueIdentifier(info.parentID);
    if (parentId && parentId !== turnUserMessageId && isPrePromptMessageId(parentId)) return false;

    noteAssistantMessageIdForActiveTurn(messageID);
    turnLiveKnownAssistantMessageIds.add(messageID);
    turnAssistantTranscriptActivitySeen = true;
    markTurnActivity();

    if (completion.kind === 'continuation') {
      turnRequiresPostToolAssistantCompletion = true;
      turnTerminalAssistantEvidence = null;
      return false;
    }

    if (completion.kind === 'terminal_success') {
      compactionInProgress = false;
      turnTerminalAssistantEvidence = completion.finish === 'length' ? 'length' : 'terminal';
      turnRequiresPostToolAssistantCompletion = false;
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
          await sendToolFromPart(parsed, null, turnChangeCollectorEpoch, { source: 'control-plane-history', observeForeground: true });
          if (isTerminalOpenCodeToolPartStatus(normalizeString(parsed.state.status))) clearedCount += 1;
        }
      }
    }

    if (clearedCount > 0) {
      logger.debug('[OpenCodeServer] refreshed terminal live-known OpenCode tool calls from session history', {
        clearedCount,
      });
    }
  };

  const refreshCurrentTurnForegroundToolStateFromHistory = async (
    rawMessages: readonly unknown[],
    targetSessionId: string,
    isCurrent: () => boolean,
  ): Promise<void> => {
    const epoch = turnChangeCollectorEpoch;
    for (const rawMessage of rawMessages) {
      const message = asRecord(rawMessage);
      if (!message) continue;
      const info = asRecord(message.info);
      const messageId = normalizeString(info?.id);
      if (messageId && turnPrePromptMessageIds?.has(messageId)) continue;
      const messageMatchesLiveTurn = messageId ? turnLiveKnownAssistantMessageIds.has(messageId) : false;
      const parts = Array.isArray(message.parts) ? message.parts : [];
      for (const rawPart of parts) {
        const parsed = parseOpenCodeToolPart(rawPart);
        if (!parsed) continue;
        if (parsed.sessionID !== targetSessionId) continue;
        const callKey = buildOpenCodeToolCallKey(parsed.sessionID, parsed.callID);
        if (!messageMatchesLiveTurn && !turnLiveKnownToolCallKeys.has(callKey)) continue;
        if (!isCurrent()) return;
        await sendToolFromPart(parsed, null, epoch, {
          source: 'control-plane-history', observeForeground: true, partId: normalizeString(asRecord(rawPart)?.id),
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
    if (executionRunV2SelectionApplied) return undefined;
    if (!selectedModel) return undefined;
    return selectedModelWasQualifiedOverride
      ? await validateQualifiedModelAgainstProviderInventory(selectedModel)
      : selectedModel;
  };

  const isPrePromptMessageId = (messageId: string): boolean => {
    if (!messageId) return false;
    return turnPrePromptMessageIds?.has(messageId) ?? false;
  };

  const isCurrentTurnObservationMessageId = (messageId: string): boolean => {
    if (!turnPromptActive || !messageId) return false;
    if (turnUserMessageId === messageId || turnUserMessageIds.has(messageId)) return false;
    if (isPrePromptMessageId(messageId)) return false;
    return turnLiveKnownAssistantMessageIds.has(messageId) || turnAssistantMessageIds.has(messageId);
  };

  const isExactCurrentTurnAssistantObservation = (info: Record<string, unknown>): boolean => {
    if (!turnPromptActive || !sessionId || !turnUserMessageId) return false;
    if (normalizeString(info.sessionID) !== sessionId) return false;
    const projection = classifyOpenCodeMessageForProjection(info);
    const messageId = projection.messageId || normalizeString(info.id);
    if (projection.kind !== 'assistant_transcript' || !messageId || isPrePromptMessageId(messageId)) return false;
    return readNonBlankOpaqueIdentifier(info.parentID) === turnUserMessageId;
  };

  let scheduleAuthoritativeRequestInventoryRefresh: (discover?: 'runtime' | 'children') => void = () => {};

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
        const identity = readOpenCodeEventIdentity(eventType, evt.payload.properties);
        if (delivery.provenance === 'accepted-live') {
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
        // Reconnect and events from the active session or its known children can change
        // settlement evidence. Other sessions share the stream but cannot supersede it.
        const affectsSettlement = eventType === 'server.connected' || (identity !== null && (
          identity.sessionId === sessionId || resolveSidechainIdForRemoteSession(identity.sessionId) !== null
        ));
        const eventSequence = affectsSettlement ? ++nextSettlementEventSequence : null;
        const processEvent = (): Promise<void> | void => {
          try {
            return handleEvent(evt, eventType, identity, !isInitialConnectionBoundary);
          } catch (error) {
            logger.debug('[OpenCodeServer] Failed handling event (non-fatal)', error);
          }
        };

        const finalizeEvent = (): void => {
          if (eventSequence === null) return;
          completedSettlementEventSequence = Math.max(completedSettlementEventSequence, eventSequence);
          if (idleSignal && turnPromptActive) {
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
  let promptAdmitted = false;
  let interruptInFlight = false;
  let activePendingPump: AbortController | null = null;
  let lastSteerAvailability = false;
  const supportsInFlightSteer = (): boolean => client?.supportsInFlightSteer() === true;
  const isTurnInFlight = (): boolean => turnInFlight || providerObservedBusy;
  const hasForegroundProviderRequest = (): boolean => providerRequestInventories.some((requests) => {
    for (const request of requests.values()) {
      if (request.sessionId === sessionId && (request.state === 'processing'
        || (request.state === 'reply_unconfirmed' && supportsInFlightSteer()))) return true;
    }
    return false;
  });
  const isSteerBlocked = (): boolean => Boolean(
    resetInFlight || interruptInFlight || compactionInProgress
    || hasForegroundProviderRequest(),
  );
  const canSteerPrompt = (): boolean => Boolean(
    sessionId && supportsInFlightSteer() && !isSteerBlocked()
    && (turnInFlight ? promptAdmitted : providerObservedBusy),
  );

  const syncPendingSteering = (): void => {
    const available = canSteerPrompt();
    // Explicit Pending interrupts must still be claimable while permission blocks steering.
    const shouldPump = Boolean(
      sessionId && supportsInFlightSteer() && !resetInFlight && (promptAdmitted || providerObservedBusy),
    );
    // Eligibility can change without a Pending event, for example after a permission reply.
    if (!shouldPump || (available && !lastSteerAvailability)) {
      activePendingPump?.abort();
      activePendingPump = null;
    }
    if (shouldPump && !activePendingPump && params.pendingQueue?.pumpPendingWhileActive) {
      const controller = new AbortController();
      activePendingPump = controller;
      void params.pendingQueue.pumpPendingWhileActive({
        abortSignal: controller.signal,
        reason: 'opencode-active-turn',
        logPrefix: '[OpenCodeServer]',
      }).catch((error) => {
        logger.warnFile('[OpenCodeServer] Active Pending pump failed', error);
      }).finally(() => {
        if (activePendingPump === controller) activePendingPump = null;
      });
    }

    if (available === lastSteerAvailability) return;
    lastSteerAvailability = available;
    params.onInFlightSteerAvailabilityChange?.();
  };

  const setProviderObservedBusy = (busy: boolean): void => {
    if (busy) {
      if (idleSignal?.kind === 'idle') idleSignal = null;
      else if (idleSignal?.kind === 'failed-execution' && idleSignal.observedIdle) {
        idleSignal = { kind: 'failed-execution', observedIdle: false };
      }
    }
    providerObservedBusy = busy;
    syncPendingSteering();
  };

  let pendingEventWork: Promise<void> | null = null;
  let nextSettlementEventSequence = 0;
  let completedSettlementEventSequence = 0;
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

  const isTerminalAssistantEvidence = (
    evidence: TerminalAssistantEvidence | null,
    apiGeneration?: 'v1' | 'v2',
  ): boolean => evidence === 'terminal' || (evidence === 'length' && apiGeneration === 'v1');

  const readSettlementApiGenerationBestEffort = (c: OpenCodeServerRuntimeClient | null | undefined, remoteSessionId: string) =>
    c?.getApiGeneration().catch((error: unknown) => {
      logger.debug('[OpenCodeServer] failed to confirm the provider generation for settlement (non-fatal)', {
        sessionId: remoteSessionId,
        error,
      });
      return undefined;
    });

  const settleThinkingOnOpenCodeIdleSignal = (): void => {
    if (
      openCodePrimarySessionHasActiveProviderWork()
      || (Boolean(turnDeferred) && (
        !isTerminalAssistantEvidence(turnTerminalAssistantEvidence) || turnRequiresPostToolAssistantCompletion
      ))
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
      if (idleSignal?.kind === 'idle' && isTerminalAssistantEvidence(turnTerminalAssistantEvidence) && !turnRequiresPostToolAssistantCompletion) {
        setThinking(false);
      }
      return;
    }
    setThinking(false);
  };

  const clearIdleWithoutTerminalAssistantTimer = (): void => {
    if (!idleWithoutTerminalAssistantTimer) return;
    clearTimeout(idleWithoutTerminalAssistantTimer);
    idleWithoutTerminalAssistantTimer = null;
  };

  const resetTurnEventState = (completed = false) => {
    clearIdleWithoutTerminalAssistantTimer();
    pendingTurnToolForwardingWork = new Set<Promise<void>>();
    turnStreamKey = null;
    turnPromptActive = false;
    turnActivitySeen = false;
    turnLastActivityAtMs = 0;
    watchdogFired = false;
    turnUserMessageId = null;
    awaitingUnidentifiedPromptAdmission = false;
    turnPromptLocalId = null;
    turnPromptTextForBackfill = '';
    turnPromptEffectiveTextForBackfill = '';
    turnPrePromptMessageIds = null;
    turnUserMessageIds.clear();
    turnAssistantMessageIds.clear();
    turnStreamedAssistantMessageIds.clear();
    turnLiveKnownAssistantMessageIds.clear();
    turnLiveKnownToolCallKeys.clear();
    turnAssistantTranscriptActivitySeen = false;
    turnTerminalAssistantEvidence = null;
    turnRequiresPostToolAssistantCompletion = false;
    idleSignal = null;
    statusPollBusySeen = false;
    turnAwaitingUserResponseCount = 0;
    compactionInProgress = false;
    retryBackoffUntilMs = null;
    firstGenericRetryAtMs = null;
    genericRetryNoticeSentForTurn = false;
    pendingTaskChildSessionDiscoveryCallKeys.clear();
    // Native child sessions belong to the runtime, not the parent foreground turn.
    // Preserve their projection/dedupe state across completion, cancellation and new turns.
    transcriptStreamBridge.clear((stream) => stream.sidechainId === null);
    const activeChildPrefixes = Array.from(activeNativeChildren, (child) => `${child.remoteSessionId}:`);
    const clearForegroundEntries = (entries: Map<string, unknown> | Set<string>, keep?: (key: string) => boolean): void => {
      for (const key of entries.keys()) {
        if (keep?.(key)) continue;
        if (!activeChildPrefixes.some((prefix) => key.startsWith(prefix))) entries.delete(key);
      }
    };
    for (const [key, part] of accumulatedTextByPartKey) {
      const child = nativeChildByRemoteSessionId.get(part.remoteSessionId);
      if (child && activeNativeChildren.has(child)) continue;
      // A retained child can be reused after its provider turn ends. Keep the streamed
      // prefix until settled history is committed, so recovery appends only unseen text.
      if (child?.background && part.type === 'text' && !observedRemoteTextMessageIds.has(part.messageId)
        && liveMessageProjectionByKey.get(buildLiveMessageKey(part.remoteSessionId, part.messageId)) !== 'suppressed') continue;
      accumulatedTextByPartKey.delete(key);
    }
    clearForegroundEntries(pendingInlinePartSnapshotsByMessagePartKey);
    clearForegroundEntries(partTypeByPartKey);
    clearForegroundEntries(suppressedLivePartKeys);
    clearForegroundEntries(liveMessageProjectionByKey);
    clearForegroundEntries(toolCallForwardingByCallKey, (key) => {
      if (nativeTaskChildByCallKey.has(key)) return true;
      const forwarding = toolCallForwardingByCallKey.get(key);
      if (completed && forwarding?.historyResult === 'pending') forwarding.historyResult = 'retained';
      return forwarding?.historyResult === 'retained';
    });
    clearForegroundEntries(toolResultSentByCallId, (key) => toolResultSentByCallId.get(key) === 'runtime');
    if (turnControlAbort) {
      try {
        turnControlAbort.abort();
      } catch {
        // ignore
      }
    }
    turnControlAbort = null;
    retireProviderRequests(sessionId);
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
    void flushForegroundStreamWriters({ reason: 'abort', interruptedReason });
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

  const projectSessionControlStatus = (map: Record<string, unknown> | null, targetSessionId: string) => {
    const raw = map?.[targetSessionId];
    const record = asRecord(raw);
    const type = normalizeString(record?.type);
    const missing = raw == null;
    return { type, record, missing, isIdle: type === 'idle' || (map !== null && missing) };
  };

  const readSessionControlStatus = async (
    c: OpenCodeServerRuntimeClient,
    targetSessionId: string,
    signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted();
    return projectSessionControlStatus(asRecord(await c.sessionStatusList(signal)), targetSessionId);
  };

  let nextProviderStatusReadSequence = 0;
  let appliedProviderStatusReadSequence = 0;

  // Check when the caller uses the read, since a provider frame or a newer status read
  // can take priority while either the ordinary poll or the watchdog awaits HTTP.
  const captureProviderStatusRead = (targetSessionId: string) => {
    const targetTurn = turnDeferred;
    const eventSequence = nextSettlementEventSequence;
    const observedIdleSignal = idleSignal;
    const readSequence = ++nextProviderStatusReadSequence;
    const isCurrent = () => sessionId === targetSessionId && turnDeferred === targetTurn
      && idleSignal === observedIdleSignal && eventSequence === nextSettlementEventSequence
      && completedSettlementEventSequence >= eventSequence && readSequence > appliedProviderStatusReadSequence;
    return {
      isCurrent,
      accept: () => {
        if (!isCurrent()) return false;
        appliedProviderStatusReadSequence = readSequence;
        return true;
      },
    };
  };

  const readProviderSessionStatus = async (targetSessionId: string, signal?: AbortSignal) => {
    const c = await ensureClient();
    return readSessionControlStatus(c, targetSessionId, signal);
  };

  const observeProviderStatusFromControlPlane = (
    status: Awaited<ReturnType<typeof readProviderSessionStatus>>,
    source: 'poll' | 'liveness',
  ): 'busy' | 'retry' | 'idle' | 'unknown' => {
    if (status.type === 'busy') {
      setProviderObservedBusy(true);
      statusPollBusySeen = true;
      if (source === 'liveness') markTurnActivity();
      else clearIdleWithoutTerminalAssistantTimer();
      markOpenCodeSessionActive();
      return 'busy';
    }
    if (status.type === 'retry' && status.record) {
      failActiveTurnOnRetryStatus(status.record);
      return 'retry';
    }
    // Released OpenCode omits idle sessions from a valid status map. Require
    // activity before using omission as evidence for this particular turn.
    if (status.isIdle && (!status.missing || statusPollBusySeen || turnActivitySeen)) {
      observeProviderIdle();
      return 'idle';
    }
    return 'unknown';
  };

  const probeFinalTurnLivenessBeforeDeadlockAbort = async (signal: AbortSignal | undefined): Promise<FinalTurnLivenessProbeResult> => {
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
    let active = false;
    if (sessionId && turnDeferred) {
      const targetSessionId = sessionId;
      const probedTurn = turnDeferred;
      const read = captureProviderStatusRead(targetSessionId);
      const superseded = () => ({
        active: Boolean(turnDeferred),
        diagnostics: 'final liveness probe: status=superseded',
      });
      if (!read.isCurrent()) return superseded();
      try {
        const response = await Promise.race([
          readProviderSessionStatus(targetSessionId, signal),
          probedTurn.promise.then(() => null, () => null),
        ]);
        if (!response || signal?.aborted || !read.accept()) return superseded();
        status = response.type || (response.missing ? 'missing' : 'unknown');
        const observation = observeProviderStatusFromControlPlane(response, 'liveness');
        if (observation === 'idle' && turnDeferred) {
          const settlingTurn = turnDeferred;
          const settledAgainstIdle = idleSignal;
          const observedEventSequence = nextSettlementEventSequence;
          await Promise.race([
            maybeResolveTurnOnIdleSignal(),
            settlingTurn.promise.catch(() => undefined),
          ]);
          // A frame received during reconciliation can supersede this idle.
          active = Boolean(turnDeferred && (
            turnDeferred !== settlingTurn || resolvingIdleForTurn === settlingTurn
            || idleSignal !== settledAgainstIdle || nextSettlementEventSequence !== observedEventSequence
          ));
        } else {
          active = Boolean(turnDeferred) && (observation === 'busy' || observation === 'retry');
        }
      } catch (error) {
        if (!read.isCurrent()) return superseded();
        status = 'error';
        statusError = extractOpenCodeErrorText(error) ?? String(error);
      }
    }

    return {
      active,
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
      if (!turnDeferred || !turnPromptActive || watchdogFired) continue;

      const nowMs = Date.now();
      // Generation-aware: only work backed by the current managed-server generation keeps the turn
      // alive. Orphaned work from a replaced server must not refresh the clock forever (F4 wedge).
      if (hasLiveProviderWorkForCurrentGeneration() || turnAwaitingUserResponseCount > 0 || compactionInProgress || activeManualCompaction) {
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
        if (signal.aborted) return;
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
    promptAdmitted = false;
    if (!options?.preserveProviderWork) {
      resetTurnEventState(true);
      beginFreshTurnChangeCollection();
    }
    syncPendingSteering();
    d.resolve();
  };

  const rejectTurn = (error: unknown) => {
    if (!turnDeferred) return;
    const d = turnDeferred;
    turnDeferred = null;
    turnInFlight = false;
    promptAdmitted = false;
    // Turns can be rejected from background callbacks; attach a handler to avoid unhandledRejection warnings.
    void d.promise.catch(() => undefined);
    resetTurnEventState();
    beginFreshTurnChangeCollection();
    syncPendingSteering();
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
    void flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'session_error' });
    surfaceOpenCodeRuntimeFailure('status_error', error);
    rejectTurn(error);
  };

  const collectNativeTurnDiffBestEffort = async (input: {
    client: OpenCodeServerRuntimeClient;
    sessionId: string;
    isStillOwnedTurn: () => boolean;
  }): Promise<void> => {
    const { client: c, sessionId, isStillOwnedTurn } = input;
    const messageId = turnUserMessageId;
    if (!messageId) return;
    const collectorEpoch = turnChangeCollectorEpoch;
    const diffOutcome = await raceWithTimeout(c.sessionDiff({ sessionId, messageId }), nativeSessionDiffTimeoutMs);
    if (!isStillOwnedTurn() || collectorEpoch !== turnChangeCollectorEpoch) return;
    if (diffOutcome.type === 'timeout') {
      logger.debug('[OpenCodeServer] Native session diff timed out (non-fatal)', {
        sessionId,
        messageId,
        timeoutMs: nativeSessionDiffTimeoutMs,
      });
      return;
    }
    if (diffOutcome.type === 'rejected') {
      logger.debug('[OpenCodeServer] Native session diff failed (non-fatal)', {
        sessionId,
        messageId,
        error: diffOutcome.error,
      });
      return;
    }
    const raw = diffOutcome.value;
    const payload = extractOpenCodeSessionDiffPayload(raw);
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

  const emitTurnDiffToolIfPresent = (): void => {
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
    turnUserMessageIds.add(messageID);
    observedRemoteTextMessageIds.add(messageID);
  };

  const inlineTextMatchesCurrentPromptForActiveTurn = (text: string): boolean => {
    if (!turnPromptActive) return false;
    if (turnUserMessageId) return false;
    const normalized = text.trim();
    if (!normalized) return false;
    const rawPrompt = turnPromptTextForBackfill.trim();
    const effectivePrompt = turnPromptEffectiveTextForBackfill.trim();
    return normalized === rawPrompt || (effectivePrompt.length > 0 && normalized === effectivePrompt);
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
    void flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'permission_protocol_error' }).finally(() => {
      surfaceOpenCodeRuntimeFailure('permission_blocked', error);
    });
    rejectTurn(error ?? new Error('OpenCode permission request could not be validated'));
  };

  const observeProviderIdle = (): void => {
    if (turnPromptActive && idleSignal?.kind !== 'idle') idleSignal = { kind: 'idle' };
    setProviderObservedBusy(false);
    settleThinkingOnOpenCodeIdleSignal();
  };

  const pollIdleStatusFromControlPlaneBestEffort = async (signal: AbortSignal): Promise<void> => {
    if (!statusPollEnabled) return;
    if (!sessionId || !turnDeferred || !turnPromptActive || idleSignal) return;
    const polledSessionId = sessionId;
    const read = captureProviderStatusRead(polledSessionId);
    if (!read.isCurrent()) return;
    let status: Awaited<ReturnType<typeof readProviderSessionStatus>>;
    try {
      status = await readProviderSessionStatus(polledSessionId, signal);
    } catch (error) {
      if (signal.aborted) return;
      logger.debug('[OpenCodeServer] best-effort status fallback failed; waiting for SSE or the inactivity guard', {
        sessionId: polledSessionId,
        error,
      });
      return;
    }
    if (signal.aborted || !turnPromptActive || !read.accept()) return;
    observeProviderStatusFromControlPlane(status, 'poll');
  };

  const maybeResolveTurnOnIdleSignal = async () => {
    if (!turnDeferred || !turnPromptActive || !sessionId || !idleSignal) return;
    if (idleSignal.kind === 'failed-execution' && awaitingUnidentifiedPromptAdmission) return;
    if (completedSettlementEventSequence < nextSettlementEventSequence) return;
    if (resolvingIdleForTurn === turnDeferred) return;
    if (turnAwaitingUserResponseCount > 0) return;
    if (hasForegroundProviderRequest()) return;
    const ownedTurn = turnDeferred;
    const ownedSessionId = sessionId;
    const isStillOwnedTurn = () => isActiveSubmission(ownedTurn, ownedSessionId) && turnPromptActive;
    const settlementSignal = idleSignal;
    // Received events can still be queued behind earlier asynchronous handlers.
    const isStillSettling = () => isStillOwnedTurn() && idleSignal === settlementSignal
      && completedSettlementEventSequence >= nextSettlementEventSequence;
    let observedEventSequence = completedSettlementEventSequence;
    resolvingIdleForTurn = ownedTurn;
    try {
      if (pendingTurnToolForwardingWork.size > 0) {
        const forwardingOutcome = await raceWithTimeout(
          Promise.allSettled(Array.from(pendingTurnToolForwardingWork)).then(() => undefined),
          idlePendingToolForwardingTimeoutMs,
        );
        if (!isStillSettling()) return;
        if (forwardingOutcome.type === 'timeout') {
          logger.debug('[OpenCodeServer] Pending tool forwarding timed out before idle turn completion (non-fatal)', {
            timeoutMs: idlePendingToolForwardingTimeoutMs,
            pendingCount: pendingTurnToolForwardingWork.size,
            sessionId,
            turnUserMessageId,
          });
        }
      }

      if (!isStillSettling()) return;
      observedEventSequence = completedSettlementEventSequence;

      let c: OpenCodeServerRuntimeClient | undefined;
      let inventory: readonly unknown[] | null = null;
      try {
        c = await ensureClient();
        if (!isStillSettling()) return;
        const rawMessages = c.sessionMessagesListRaw
          ? await c.sessionMessagesListRaw({ sessionId: ownedSessionId })
          : await c.sessionMessagesList({ sessionId: ownedSessionId });
        if (Array.isArray(rawMessages)) inventory = rawMessages;
      } catch (error) {
        logger.debug('[OpenCodeServer] failed to read current-turn settlement history (non-fatal)', {
          sessionId: ownedSessionId,
          error,
        });
      }
      if (!isStillSettling()) return;
      const executionFailed = settlementSignal.kind === 'failed-execution';
      // A missed read cannot disprove the failure wake. Let the existing control loop try again.
      if (executionFailed && inventory === null) return;
      const requiresSuccessfulExecution = settlementSignal.kind === 'failed-execution' && !settlementSignal.observedIdle;
      const settlementGeneration = executionFailed ? 'v2' : await readSettlementApiGenerationBestEffort(c, ownedSessionId);
      const history = inventory ?? [];
      if (!isStillSettling()) return;
      if (hasForegroundProviderRequest()) return;
      await refreshCurrentTurnForegroundToolStateFromHistory(history, ownedSessionId, isStillSettling);
      if (!isStillSettling()) return;
      if (foregroundToolTracker.hasActiveProviderWork()) {
        clearIdleWithoutTerminalAssistantTimer();
        return;
      }
      if (pendingTaskChildSessionDiscoveryCallKeys.size > 0) return;

      const hasTerminalAssistantEvidence = () => isTerminalAssistantEvidence(turnTerminalAssistantEvidence, settlementGeneration);
      const needsTerminalEvidence = (
        !hasTerminalAssistantEvidence()
        || turnRequiresPostToolAssistantCompletion
        || turnStreamedAssistantMessageIds.size === 0
      );
      const inventoryOutcome = settlementGeneration === 'v2' || needsTerminalEvidence
        ? await reconcileCurrentTurnTerminalAssistantFromAuthoritativeInventory({
            history,
            providerSessionId: ownedSessionId,
            apiGeneration: settlementGeneration,
            requiresSuccessfulExecution,
            needsTerminalEvidence,
            isStillSettling,
          })
        : 'unconfirmed';
      if (!isStillSettling()) return;
      if (requiresSuccessfulExecution && inventoryOutcome !== 'terminal-assistant') {
        // A session-scoped failure is a hint until its durable execution is identified.
        idleSignal = null;
        return;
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
        if (!isStillSettling()) return;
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

      if (!isStillSettling()) return;
      if (inventoryOutcome === 'ambiguous' || !hasTerminalAssistantEvidence() || turnRequiresPostToolAssistantCompletion) {
        scheduleIdleWithoutTerminalAssistantFallback();
        return;
      }

      const flushOutcome = await raceWithTimeout(
        flushStreamWritersForSidechainBoundary(null),
        idlePendingToolForwardingTimeoutMs,
      );
      if (!isStillSettling()) return;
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
      if (!isStillSettling()) return;
      if (!turnUserMessageId && turnPromptLocalId) {
        const backfillInput = {
          localIdRaw: turnPromptLocalId,
          promptText: turnPromptTextForBackfill,
          promptTextAlternates: [turnPromptEffectiveTextForBackfill],
          prePromptMessageIds: turnPrePromptMessageIds,
          targetSessionId: ownedSessionId,
          isCurrent: isStillSettling,
        };
        const messageId = await backfillVendorAssignedUserMessageIdBestEffort({ ...backfillInput, history });
        if (!isStillSettling()) return;
        turnUserMessageId ??= messageId;
        // A resumed OpenCode server assigns its own prompt id. If it was not
        // visible in the settlement snapshot, resolve it before publishing the diff.
        if (!turnUserMessageId) {
          const refreshedMessageId = await backfillVendorAssignedUserMessageIdBestEffort(backfillInput);
          if (!isStillSettling()) return;
          turnUserMessageId ??= refreshedMessageId;
        }
      }
      if (c) {
        await collectNativeTurnDiffBestEffort({ client: c, sessionId: ownedSessionId, isStillOwnedTurn: isStillSettling });
      }
      if (!isStillSettling()) return;
      emitTurnDiffToolIfPresent();
      setProviderObservedBusy(false);
      setThinking(false);
      params.session.sendAgentMessage(provider, { type: 'task_complete', id: ensureActiveLifecycleMarkerId() });
      resolveTurn();
    } finally {
      if (resolvingIdleForTurn === ownedTurn) {
        resolvingIdleForTurn = null;
        if (isStillOwnedTurn() && idleSignal && (
          idleSignal !== settlementSignal || completedSettlementEventSequence > observedEventSequence
        )) {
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

  type NativeChildCall = {
    readonly messageId: string;
    readonly toolName: string;
    readonly parentSidechainId: string | null;
  };
  type NativeChildOutcome = { error?: unknown };
  type LegacyChildAssistant =
    | { kind: 'processing'; messageId: string; error?: unknown; idleBeforeCleanup?: true }
    | { kind: 'finished'; outcome?: NativeChildOutcome };
  type NativeChildSession = {
    readonly remoteSessionId: string;
    readonly sidechainId: string;
    readonly parentSidechainId: string | null;
    background: boolean;
    readonly usesExecutionEvents: boolean;
    readonly description?: string;
    readonly calls: Map<string, NativeChildCall>;
    run?: { callId: string; observationLost: false } | { observationLost: true };
    legacyAssistant?: LegacyChildAssistant;
  };
  const nativeChildByRemoteSessionId = new Map<string, NativeChildSession>();
  const activeNativeChildren = new Set<NativeChildSession>();
  const nativeTaskChildByCallKey = new Map<string, NativeChildSession | null>();

  const getActiveNativeChild = (remoteSessionId: string): NativeChildSession | undefined => {
    const child = nativeChildByRemoteSessionId.get(remoteSessionId);
    return child && activeNativeChildren.has(child) ? child : undefined;
  };

  const observeNativeChildActivity = (remoteSessionId: string): NativeChildSession | undefined => {
    const child = nativeChildByRemoteSessionId.get(remoteSessionId);
    if (!child) return;
    if (child.usesExecutionEvents) activeNativeChildren.add(child);
    return activeNativeChildren.has(child) ? child : undefined;
  };

  const retireNativeChildAttention = (remoteSessionId: string): void => {
    retireProviderRequests(remoteSessionId);
    // The permission owner already persists the exact native session linkage in request input.
    const requests = params.session.getAgentStateSnapshot?.()?.requests ?? {};
    for (const [requestId, request] of Object.entries(requests)) {
      if (asRecord(request.arguments)?.sessionId !== remoteSessionId) continue;
      params.permissionHandler.cancelPendingRequest(requestId, 'OpenCode child ended');
    }
  };

  const startNativeChildRun = (child: NativeChildSession): void => {
    // V1 can repeat Busy after a final assistant message. Idle separates that
    // observation from fresh work, including after a lost stream.
    if (child.run && (!child.run.observationLost || !child.usesExecutionEvents)) return;
    if (child.legacyAssistant?.kind === 'finished') return;
    if (child.run) retireNativeChildAttention(child.remoteSessionId);
    if (child.legacyAssistant?.kind === 'processing' && child.legacyAssistant.idleBeforeCleanup) {
      child.legacyAssistant = undefined;
    }
    const callId = randomUUID();
    child.run = { callId, observationLost: false };
    params.session.sendAgentMessage(provider, {
      type: 'tool-call', callId, name: 'SubAgent', id: callId,
      input: { sidechainId: child.sidechainId, ...(child.description ? { description: child.description } : {}) },
      ...(child.parentSidechainId ? { sidechainId: child.parentSidechainId } : {}),
    });
  };

  const finishNativeChildRun = async (
    child: NativeChildSession,
    status: 'completed' | 'failed' | 'cancelled' | 'unknown',
    error?: unknown,
  ): Promise<void> => {
    const run = child.run?.observationLost ? undefined : child.run;
    child.run = undefined;
    // Flush the child transcript even when its execution start was missed.
    await flushStreamWritersForSidechainBoundary(child.sidechainId).catch((flushError) => {
      logger.infoFile('[OpenCodeServer] opencode_child_settlement_flush_failed');
      logger.debug('[OpenCodeServer] child settlement transcript flush failed', flushError);
    });
    if (!run || nativeChildByRemoteSessionId.get(child.remoteSessionId) !== child) return;
    params.session.sendAgentMessage(provider, {
      type: 'tool-result', callId: run.callId, id: randomUUID(), ...(error ? { isError: true } : {}),
      output: {
        sidechainId: child.sidechainId,
        status,
        ...(error ? { content: extractOpenCodeErrorText(error) || 'OpenCode child failed' } : {}),
      },
      ...(child.parentSidechainId ? { sidechainId: child.parentSidechainId } : {}),
    });
  };

  const settleNativeChild = async (remoteSessionId: string, outcome?: NativeChildOutcome): Promise<void> => {
    const child = getActiveNativeChild(remoteSessionId);
    if (!child) return;
    activeNativeChildren.delete(child);
    if (!child.background) nativeChildByRemoteSessionId.delete(remoteSessionId);
    child.legacyAssistant = undefined;
    retireNativeChildAttention(remoteSessionId);
    const error = outcome?.error;
    const status = !outcome ? 'unknown' : !error ? 'completed' : isAbortLikeError(error) ? 'cancelled' : 'failed';
    await finishNativeChildRun(child, status, error);
  };
  const observeNativeChildAssistant = async (
    remoteSessionId: string,
    info: Record<string, unknown>,
    projection: Pick<ReturnType<typeof classifyOpenCodeMessageForProjection>, 'kind' | 'messageId'>,
  ): Promise<void> => {
    const child = getActiveNativeChild(remoteSessionId);
    if (!child || child.usesExecutionEvents) return;
    const isCompaction = projection.kind === 'compaction_internal';
    const previous = child.legacyAssistant;
    const sameAssistant = previous?.kind === 'processing' && previous.messageId === projection.messageId;
    if (asRecord(info.time)?.completed == null) {
      // The active assistant may already be streaming when a foreground child
      // is promoted. Keep its identity at the child owner across the transition.
      if (projection.messageId && !sameAssistant) {
        child.legacyAssistant = { kind: 'processing', messageId: projection.messageId };
      }
      return;
    }

    if (!projection.messageId) return;
    if (sameAssistant && previous.idleBeforeCleanup) {
      return settleNativeChild(remoteSessionId, { error: info.error ?? previous.error });
    }
    // An assistant step can finish before OpenCode finishes the child or promotes it.
    const outcome = info.error ? { error: info.error }
      : !isCompaction && classifyOpenCodeAssistantCompletion(info).kind === 'terminal_success' ? {} : undefined;
    child.legacyAssistant = { kind: 'finished', outcome };
  };

  const closeLostNativeChildObservations = async (): Promise<void> => {
    const interruptedObservations: Array<Promise<void>> = [];
    for (const child of nativeChildByRemoteSessionId.values()) {
      if (child.legacyAssistant?.kind === 'finished') child.legacyAssistant = undefined;
      if (child.run?.observationLost) continue;
      if (child.run) {
        interruptedObservations.push(finishNativeChildRun(child, 'unknown'));
        child.run = { observationLost: true };
      } else if (!child.usesExecutionEvents) {
        // A registered child may have started or been reused while disconnected.
        child.run = { observationLost: true };
      }
    }
    await Promise.all(interruptedObservations);
  };

  const sidechainStreamSeenBySidechainId = new Set<string>();
  const pendingTaskSidechainImportsBySidechainId = new Map<string, Promise<void>>();
  const pendingTaskChildSessionDiscoveryCallKeys = new Set<string>();

  const resolveSidechainIdForRemoteSession = (remoteSessionId: string): string | null => {
    if (!remoteSessionId) return null;
    if (remoteSessionId === sessionId) return null;
    return getActiveNativeChild(remoteSessionId)?.sidechainId ?? null;
  };

  const markObservedTextHistoryItems = (items: ReadonlyArray<{ messageId: string }>): void => {
    for (const item of items) {
      const messageId = readNonBlankOpaqueIdentifier(item.messageId) ?? '';
      if (!messageId) continue;
      observedRemoteTextMessageIds.add(messageId);
    }
  };

  const buildTranscriptPartKey = (remoteSessionId: string, messageId: string, type: 'text' | 'reasoning'): string =>
    `${remoteSessionId}:${messageId}:${type}`;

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
        const ownedSessions: Array<Readonly<{ remoteSessionId: string; child: NativeChildSession | null }>> = [
          { remoteSessionId: projectionSessionId, child: null },
          ...Array.from(activeNativeChildren, (child) => ({ remoteSessionId: child.remoteSessionId, child })),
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
          // A completed background child still owns the history we already requested for it.
          if (owned.child && nativeChildByRemoteSessionId.get(owned.remoteSessionId) !== owned.child) continue;
          if (externalHistoryReconciliationPending && !owned.child) {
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
          // Reuse the history already fetched for projection to recover a missing launch acknowledgement.
          if (nativeTaskChildByCallKey.size > 0) {
            for (const entry of raw) {
              const parts = asRecord(entry)?.parts;
              if (!Array.isArray(parts)) continue;
              for (const rawPart of parts) {
                const part = parseOpenCodeToolPart(rawPart);
                if (part?.sessionID !== owned.remoteSessionId
                  || !nativeTaskChildByCallKey.get(buildOpenCodeToolCallKey(part.sessionID, part.callID))) continue;
                if (turnPromptActive || sessionId !== projectionSessionId) return;
                await sendToolFromPart(part, null, turnChangeCollectorEpoch, { source: 'control-plane-history' });
              }
            }
          }
          if (turnPromptActive || sessionId !== projectionSessionId) return;
          // A reused child can still show its previous execution at the history tail.
          // The live lifecycle owns outcomes; this pass mirrors transcript content.
          const items = buildSettledExternalTranscriptItems(raw);
          if (items.length === 0) continue;
          const child = owned.child;
          const streamedItems: typeof items = [];
          const imports = child ? items.filter((item) => {
            if (item.role !== 'assistant') return true;
            const observedText = accumulatedTextByPartKey.get(buildTranscriptPartKey(owned.remoteSessionId, item.messageId, 'text'))?.text;
            if (!observedText || !item.text.startsWith(observedText)) return true;
            // Keep the live writer's segmentation. With an equal snapshot, the same writer
            // may still own an unacknowledged segment from the previous history read.
            applyInlinePartTextSnapshot({ text: item.text, partType: 'text', remoteSessionId: owned.remoteSessionId,
              messageID: item.messageId, sidechainId: child.sidechainId });
            streamedItems.push(item);
            return false;
          }) : items;
          if (streamedItems.length > 0) {
            const messageIds = new Set(streamedItems.map((item) => item.messageId));
            const summaries = await transcriptStreamBridge.flushStreamsMatching({ reason: 'tool-call-boundary', matches: (stream) =>
              stream.remoteSessionId === owned.remoteSessionId && messageIds.has(stream.messageId) });
            if (turnPromptActive || sessionId !== projectionSessionId) return;
            if (summaries.every(({ assistant }) => !assistant.sawText || assistant.didDurablyFlush)) {
              markObservedTextHistoryItems(streamedItems);
            }
          }
          if (imports.length > 0) {
            await importOpenCodeTextHistoryCommitted({
              session: params.session,
              provider,
              remoteSessionId: owned.remoteSessionId,
              items: imports,
              importedFrom: child ? 'acp-sidechain' : 'acp-history',
              ...(child ? { sidechainId: child.sidechainId } : {}),
            });
            markObservedTextHistoryItems(imports);
          }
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

  const findUniqueUnseenProviderPromptId = (
    history: readonly unknown[],
    prePromptMessageIds: ReadonlySet<string>,
    promptTexts: readonly string[],
  ): string | null => {
    const expectedTexts = new Set(promptTexts.map(text => text.trim()).filter(text => text.length > 0));
    let match: string | null = null;
    for (const item of extractOpenCodeTextHistoryItems(history)) {
      if (item.role !== 'user' || prePromptMessageIds.has(item.messageId)
        || !expectedTexts.has(item.text.trim())) continue;
      if (match !== null && match !== item.messageId) return null;
      match = item.messageId;
    }
    return match;
  };

  const backfillVendorAssignedUserMessageIdBestEffort = async (paramsForBackfill: {
    targetSessionId: string;
    isCurrent: () => boolean;
    localIdRaw: string | null | undefined;
    promptText: string;
    promptTextAlternates?: readonly string[];
    prePromptMessageIds: ReadonlySet<string> | null;
    history?: readonly unknown[];
  }): Promise<string | null> => {
    const localId = readNonBlankOpaqueIdentifier(paramsForBackfill.localIdRaw) ?? '';
    if (!localId) return null;
    const { targetSessionId, isCurrent } = paramsForBackfill;
    if (!isCurrent()) return null;
    const existing = resolveOpenCodeUserMessageIdFromMetadata(params.session.getMetadataSnapshot(), localId);
    if (existing) return existing;

    if (!paramsForBackfill.prePromptMessageIds) return null;
    let raw = paramsForBackfill.history;
    if (!raw) {
      try {
        const c = await ensureClient();
        if (!isCurrent()) return null;
        raw = await c.sessionMessagesList({ sessionId: targetSessionId });
      } catch {
        return null;
      }
    }

    if (!isCurrent()) return null;
    const candidateMessageId = findUniqueUnseenProviderPromptId(raw, paramsForBackfill.prePromptMessageIds, [
      paramsForBackfill.promptText,
      ...(paramsForBackfill.promptTextAlternates ?? []),
    ]);
    if (!candidateMessageId) return null;

    await rememberVendorAssignedUserMessageIdBestEffort(localId, candidateMessageId, isCurrent);
    if (!isCurrent()) return null;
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

  const flushForegroundStreamWriters = async (opts: {
    reason: 'turn-end' | 'abort';
    interruptedReason?: string;
  }) => {
    await transcriptStreamBridge.flushStreamsMatching({ ...opts, matches: (stream) => stream.sidechainId === null });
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
    isCurrent?: () => boolean,
  ): Promise<boolean> => {
    try {
      await params.session.updateMetadata((prev) => {
        if (isCurrent?.() === false) return prev;
        const base = prev && typeof prev === 'object' ? (prev as Record<string, unknown>) : {};
        return upsertOpenCodeUserMessageIdInMetadata({ metadata: base, localId, messageId }) as Metadata;
      });
      return true;
    } catch {
      // Current-turn reconciliation still owns the in-memory exact identity.
      return false;
    }
  };

  const reconcileCurrentTurnTerminalAssistantFromAuthoritativeInventory = async (input: {
    history: readonly unknown[];
    providerSessionId: string;
    apiGeneration: 'v1' | 'v2' | undefined;
    requiresSuccessfulExecution: boolean;
    needsTerminalEvidence: boolean;
    isStillSettling: () => boolean;
  }): Promise<'terminal-assistant' | 'unconfirmed' | 'ambiguous'> => {
    const { history, providerSessionId, apiGeneration, requiresSuccessfulExecution, needsTerminalEvidence, isStillSettling } = input;
    const prePromptMessageIds = turnPrePromptMessageIds;
    if (history.length === 0 || (!prePromptMessageIds && apiGeneration !== 'v2')) return 'unconfirmed';

    let currentUserMessageId = readNonBlankOpaqueIdentifier(turnUserMessageId);
    if (!currentUserMessageId) {
      if (!prePromptMessageIds) return 'unconfirmed';
      currentUserMessageId = findUniqueUnseenProviderPromptId(history, prePromptMessageIds, [
        turnPromptTextForBackfill,
        turnPromptEffectiveTextForBackfill,
      ]);
      if (!currentUserMessageId) return 'unconfirmed';
      turnUserMessageId = currentUserMessageId;
      turnUserMessageIds.add(currentUserMessageId);
      observedRemoteTextMessageIds.add(currentUserMessageId);
      const localId = readNonBlankOpaqueIdentifier(turnPromptLocalId);
      if (localId) {
        await rememberVendorAssignedUserMessageIdBestEffort(localId, currentUserMessageId, isStillSettling);
        if (!isStillSettling()) return 'unconfirmed';
      }
    }

    const candidatesByMessageId = new Map<string, Readonly<{
      info: Record<string, unknown>;
      providerError: unknown | null;
      providerErrorFingerprint: string | null;
      finish: string | null;
      text: string;
      createdAtMs: number;
    }>>();
    // V2 lists messages in chronological order. Steered user messages and synthetic continuations
    // are part of the same execution until its persisted idle record. V1 keeps explicit parents.
    const currentUserMessageIds = new Set([currentUserMessageId]);
    let inCurrentExecution = false;
    let idleOutcome: string | null = null;
    let idleError: unknown = null;
    let ambiguousCandidates = false;
    for (const rawMessage of history) {
      const message = asRecord(rawMessage);
      if (!message) continue;
      const info = asRecord(message.info);
      if (!info || normalizeString(info.sessionID) !== providerSessionId) continue;
      if (apiGeneration === 'v2') {
        if (info.role === 'user') {
          const userMessageId = readNonBlankOpaqueIdentifier(info.id);
          if (userMessageId === currentUserMessageId) inCurrentExecution = true;
          if (inCurrentExecution && userMessageId) currentUserMessageIds.add(userMessageId);
          continue;
        }
        if (inCurrentExecution && info.role === 'idle') {
          idleOutcome = normalizeString(info.outcome);
          idleError = info.error;
          break;
        }
        if (!inCurrentExecution) continue;
      }
      if (!needsTerminalEvidence && apiGeneration !== 'v2') continue;
      const projection = classifyOpenCodeMessageForProjection(info);
      const messageId = readNonBlankOpaqueIdentifier(projection.messageId);
      if (projection.kind !== 'assistant_transcript' || !messageId) continue;
      if (prePromptMessageIds?.has(messageId)) continue;
      const parentMessageId = readNonBlankOpaqueIdentifier(info.parentID);
      if (!parentMessageId || !currentUserMessageIds.has(parentMessageId)) continue;
      const providerError = info.error ?? null;
      const providerErrorCompletedAtMs = providerError === null
        ? null
        : readOpenCodeTimestampMs(
          readOpenCodeNestedRecord(info, 'time')?.completed,
          { allowSecondsNumber: false },
        );
      const completion = classifyOpenCodeAssistantCompletion(info);
      if (
        providerErrorCompletedAtMs === null
        && completion.kind !== 'terminal_success'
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
        ambiguousCandidates = true;
      }
      candidatesByMessageId.set(messageId, {
        info,
        providerError,
        providerErrorFingerprint,
        finish: completion.finish,
        text,
        createdAtMs: projection.createdAtMs,
      });
    }

    const rejectTurnWithProviderError = async (providerError: unknown): Promise<'unconfirmed'> => {
      const failureText = extractOpenCodeErrorText(providerError);
      const failureError = failureText
        ? new Error(failureText)
        : providerError instanceof Error
          ? providerError
          : new Error('OpenCode provider session error');
      const terminalMarkerId = ensureActiveLifecycleMarkerId();
      setThinking(false);
      await flushForegroundStreamWriters({
        reason: 'abort',
        interruptedReason: 'provider_session_error',
      });
      if (!isStillSettling()) return 'unconfirmed';
      setProviderObservedBusy(false);
      if (isAbortLikeError(failureError)) {
        params.session.sendAgentMessage(provider, { type: 'turn_aborted', id: terminalMarkerId });
      } else {
        surfaceOpenCodeRuntimeFailure('session_error', providerError, terminalMarkerId);
      }
      rejectTurn(failureError);
      return 'unconfirmed';
    };

    if (idleOutcome === 'failed') {
      return await rejectTurnWithProviderError(idleError);
    }
    // A session-scoped failure event has no execution id. A success needs the idle record for
    // this execution, even if assistant evidence was already seen before the failure event.
    if (requiresSuccessfulExecution && idleOutcome !== 'succeeded') return 'unconfirmed';
    if (ambiguousCandidates) return 'ambiguous';

    // A recovered provider attempt records a completed assistant message carrying `error` before the
    // retry produces the terminal completion. Order the candidates by provider creation time (the sort
    // is stable, so equal timestamps keep authoritative inventory order) and decide from the last
    // completed attempt: a terminal completion after recovered errors is a success, while an error
    // after the only terminal completion means the turn did not actually finish.
    const orderedCandidates = [...candidatesByMessageId.entries()]
      .sort((left, right) => left[1].createdAtMs - right[1].createdAtMs);
    const terminalCandidates = orderedCandidates.filter(([, candidate]) => candidate.providerError === null);
    // OpenCode V2 automatically continues after `finish: "length"` (and may compact) until a final
    // non-`length` completion finishes the turn. Earlier `length` truncations are superseded by a
    // unique later non-`length` completion, while multiple non-`length` completions remain ambiguous.
    const nonLengthTerminalCandidates = terminalCandidates.filter(([, candidate]) => candidate.finish !== 'length');
    const hasUniquePostLengthTerminal =
      apiGeneration === 'v2'
      && terminalCandidates.length > 1
      && nonLengthTerminalCandidates.length === 1
      && nonLengthTerminalCandidates[0] === terminalCandidates[terminalCandidates.length - 1];
    if (terminalCandidates.length > 1 && !hasUniquePostLengthTerminal) return 'ambiguous';
    if (!needsTerminalEvidence && !requiresSuccessfulExecution) return 'unconfirmed';
    let chosenCandidate: (typeof orderedCandidates)[number] | null = null;
    if (terminalCandidates.length === 0) {
      // Ambiguous provider-error history is not a completion; keep failing closed through the
      // stuck-idle fallback instead of picking one error.
      const onlyCandidate = orderedCandidates.length === 1 ? orderedCandidates[0] : undefined;
      if (onlyCandidate) chosenCandidate = onlyCandidate;
    } else {
      // The last qualifying attempt decides between success and fail-closed: with exactly one
      // terminal completion, a newer provider error means the turn did not actually finish.
      const latest = orderedCandidates[orderedCandidates.length - 1];
      if (latest) chosenCandidate = latest;
    }
    if (!chosenCandidate) return 'unconfirmed';

    const [messageId, candidate] = chosenCandidate;
    if (!messageId || !candidate) return 'unconfirmed';
    if (candidate.providerError !== null) {
      return await rejectTurnWithProviderError(candidate.providerError);
    }
    const evidence = candidate.finish === 'length' ? 'length' : 'terminal';
    if (!isTerminalAssistantEvidence(evidence, apiGeneration)) return 'unconfirmed';
    if (candidate.text) {
      enableDurableCommitsForLiveMessageProjection(providerSessionId, messageId);
      applyInlinePartTextSnapshot({
        text: candidate.text,
        partType: 'text',
        remoteSessionId: providerSessionId,
        messageID: messageId,
        sidechainId: null,
      });
    }
    observedRemoteTextMessageIds.add(messageId);
    return observeAssistantCompletionInfoForActiveTurn(candidate.info) ? 'terminal-assistant' : 'unconfirmed';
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
    void flushForegroundStreamWriters({ reason: 'abort', interruptedReason: code }).finally(() => {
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
    if (!turnDeferred || !turnPromptActive) return;
    idleWithoutTerminalAssistantTimer = null;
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
    getActiveSidechainSessionIds: () => Array.from(activeNativeChildren, (child) => child.remoteSessionId),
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
    const part = getAccumulatedPart(remoteSessionId, messageID, normalizedPartType);
    const accumulated = part.text;
    if (accumulated === text) return;
    part.text = text;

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
      buildTranscriptPartKey(paramsForSnapshot.remoteSessionId, paramsForSnapshot.messageID, normalizedPartType),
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
      buildTranscriptPartKey(paramsForMessage.remoteSessionId, paramsForMessage.messageID, 'reasoning'),
      buildTranscriptPartKey(paramsForMessage.remoteSessionId, paramsForMessage.messageID, 'text'),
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

    const toolRaw = normalizeString(part.tool).trim();
    const toolLower = toolRaw.toLowerCase();
    const isNativeTask = toolLower === 'task' || toolLower === 'subagent';
    const messageID = part.messageID;
    const metadata = asRecord(part.state.metadata);
    const childRemoteSessionId = isNativeTask ? extractOpenCodeTaskChildSessionId({
      output: normalizeString(part.state.output),
      metadata,
    }) : null;
    const isBackground = metadata?.background === true || metadata?.status === 'running'
      || (!isTerminalStatus && toolLower === 'task' && asRecord(part.state.input)?.background === true);
    const isBackgroundLaunch = isNativeTask && status === 'completed' && isBackground
      && childRemoteSessionId !== null && childRemoteSessionId !== sessionId;
    let child = nativeTaskChildByCallKey.get(callKey);
    let childCall = child?.calls.get(callKey);
    if (child && childRemoteSessionId && child.remoteSessionId !== childRemoteSessionId) return;
    if (provenance.source === 'control-plane-history') {
      const knownPart = observedToolPartByCallKey.get(callKey);
      if (knownPart && (knownPart.messageID !== messageID || normalizeString(knownPart.tool).toLowerCase() !== toolLower)) return;
      if (provenance.observeForeground) {
        observedToolPartByCallKey.set(callKey, part);
        foregroundToolTracker.observeToolPart({ part, source: 'history', partId: provenance.partId });
      }
      if (!isTerminalStatus) return;
      if (isNativeTask) {
        // History can acknowledge a known child. Live evidence owns activation and outcomes.
        if (!child || !childCall || childCall.messageId !== messageID || childCall.toolName !== toolLower
          || (status === 'completed' && !isBackgroundLaunch)) return;
        sidechainId = childCall.parentSidechainId;
      } else if (!provenance.observeForeground || !turnLiveKnownToolCallKeys.has(callKey)
        || !toolCallForwardingByCallKey.has(callKey)) return;
    } else {
      if (toolResultSentByCallId.get(callKey) === 'runtime') return;
      if (!sidechainId) markTurnActivity();
      if (sidechainId) sidechainStreamSeenBySidechainId.add(sidechainId);
      if (!sidechainId && turnPromptActive) turnLiveKnownToolCallKeys.add(callKey);
      if (!sidechainId) foregroundToolTracker.observeToolPart({ part, source: 'live' });
      if (!sidechainId && !isTerminalStatus) markOpenCodeSessionActive();
      observedToolPartByCallKey.set(callKey, part);
      const isChangeTitleTool =
        toolLower === preferredOpenCodeChangeTitleToolName.toLowerCase() || isChangeTitleToolNameAlias(toolLower);
      if (isChangeTitleTool) {
        if (!sidechainId && isTerminalStatus) settleThinkingAfterProviderWorkUpdate();
        return;
      }

      // Progress identifies a live child. Only tool success acknowledges submission to it.
      if (isNativeTask) {
        if (childRemoteSessionId && childRemoteSessionId !== sessionId && (!isTerminalStatus || status === 'completed')) {
          const retainedChild = child ?? nativeChildByRemoteSessionId.get(childRemoteSessionId);
          child = retainedChild;
          if (!child) {
            const description = normalizeString(asRecord(part.state.input)?.description).trim();
            child = {
              remoteSessionId: childRemoteSessionId, sidechainId: isBackground ? childRemoteSessionId : callId, parentSidechainId: sidechainId,
              background: isBackground, usesExecutionEvents: metadata?.status === 'running',
              ...(description ? { description } : {}), calls: new Map(),
            };
            nativeChildByRemoteSessionId.set(childRemoteSessionId, child);
          }
          childCall ??= child.calls.get(callKey);
          if (!childCall) {
            // A new background call can reuse a finished child. An acknowledgement for an
            // already registered call cannot reactivate it, and ownership never proves a run started.
            if (!retainedChild || isBackground) activeNativeChildren.add(child);
            childCall = { messageId: messageID, toolName: toolLower, parentSidechainId: sidechainId };
            child.calls.set(callKey, childCall);
          }
          pendingTaskChildSessionDiscoveryCallKeys.delete(callKey);
        } else if (isTerminalStatus) {
          pendingTaskChildSessionDiscoveryCallKeys.delete(callKey);
        } else {
          pendingTaskChildSessionDiscoveryCallKeys.add(callKey);
        }
        nativeTaskChildByCallKey.set(callKey, child ?? null);
      }
    }
    if (child && childCall && isBackground) {
      const wasBackground = child.background;
      child.background = true;
      if (!child.usesExecutionEvents) {
        const live = provenance.source === 'provider-live-subscription';
        const registeredChild = nativeChildByRemoteSessionId.get(child.remoteSessionId);
        const identifiesJob = metadata?.background === true && metadata.jobId === child.remoteSessionId
          && childCall.messageId === messageID && childCall.toolName === toolLower;
        if (!registeredChild && identifiesJob && (isBackgroundLaunch || (live && status === 'running'))) {
          // The promotion receipt can outlive the foreground route. Restore the
          // known child binding so the next live activity can reuse its sidechain.
          nativeChildByRemoteSessionId.set(child.remoteSessionId, child);
          if (live) activeNativeChildren.add(child);
        } else if (live && registeredChild === child && !isTerminalStatus) {
          activeNativeChildren.add(child);
          // This live promotion still has the original execution's child route.
          if (!wasBackground && identifiesJob) startNativeChildRun(child);
        }
      }
    }

    const toolNameForAcp = resolveOpenCodeToolNameForAcp(toolRaw);
    const meta = buildSidechainMeta(
      { opencodeMessageId: messageID, opencodeRemoteSessionId: part.sessionID },
      part.sessionID,
      sidechainId,
    );
    const rawInput = part.state.input ?? {};
    const hasMeaningfulInput = hasAnyMeaningfulInputFields(rawInput);
    const isBashLike = part.tool === 'bash' || part.tool === 'Bash' || part.tool === 'execute' || part.tool === 'Terminal';
    const commandHint = isBashLike ? extractBashCommandHint(rawInput) : '';
    let callForwarding = toolCallForwardingByCallKey.get(callKey);
    const forwardingIsCurrent = () => toolCallForwardingByCallKey.get(callKey) === callForwarding;
    if (!callForwarding && ((provenance.source === 'provider-live-subscription' && provenance.inputComplete)
      || hasMeaningfulInput || commandHint || isTerminalStatus)) {
      // SSE handlers can overlap. Register the call before awaiting the stream flush so
      // further observations share its publication and a terminal result follows it.
      const publication = flushStreamWritersForSidechainBoundary(sidechainId)
        .catch((error) => {
          logger.debug('[OpenCodeServer] tool-call boundary transcript flush failed (non-fatal)', {
            error,
            sessionId: part.sessionID,
            messageId: messageID,
            callId,
          });
        })
        .then(() => {
          if (!forwardingIsCurrent()) return;
          params.session.sendAgentMessage(
            provider,
            { type: 'tool-call', callId, name: toolNameForAcp, input: rawInput, id: randomUUID(), ...(sidechainId ? { sidechainId } : null) },
            { meta },
          );
        });
      callForwarding = { publication };
      toolCallForwardingByCallKey.set(callKey, callForwarding);
    }
    const publishToolResult = (output: unknown, isError = false): void => {
      if (toolResultSentByCallId.has(callKey)) return;
      // A result recovered across a turn reset can still be replayed by the live stream.
      const survivesTurn = isNativeTask || callForwarding?.historyResult === 'retained';
      toolResultSentByCallId.set(callKey, survivesTurn ? 'runtime' : 'turn');
      if (isNativeTask) {
        child?.calls.delete(callKey);
        nativeTaskChildByCallKey.delete(callKey);
        toolCallForwardingByCallKey.delete(callKey);
      }
      params.session.sendAgentMessage(
        provider,
        { type: 'tool-result', callId, output, id: randomUUID(), ...(isError ? { isError } : {}), ...(sidechainId ? { sidechainId } : {}) },
        { meta },
      );
    };
    const publishTerminalPart = (): void => {
      if (!forwardingIsCurrent() || toolResultSentByCallId.has(callKey)) return;
      if (isBackgroundLaunch && child && childCall) {
        const registeredChild = nativeChildByRemoteSessionId.get(child.remoteSessionId);
        publishToolResult(createSubAgentLaunchReceipt((registeredChild ?? child).sidechainId));
        return;
      }
      if (status === 'completed') {
        const output = {
          output: normalizeString(part.state.output),
          title: normalizeString(part.state.title),
          metadata: asRecord(part.state.metadata) ?? {},
          attachments: Array.isArray(part.state.attachments) ? part.state.attachments : undefined,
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
        publishToolResult(output);
        if (childRemoteSessionId) {
          const remoteSessionId = childRemoteSessionId;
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
      } else {
        publishToolResult({
          status: 'failed',
          error: extractOpenCodeErrorText(part.state.error) || `${status || 'tool'} failed`,
          ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
        }, true);
      }
    };
    if (provenance.source === 'control-plane-history' && callForwarding) {
      // Reconciliation can clear foreground work before a pending tool card is published.
      // Queue its result behind the same card publication, without holding the history read.
      const forwarding = callForwarding;
      if (forwarding.historyResult || toolResultSentByCallId.has(callKey)) return;
      forwarding.historyResult = 'pending';
      void forwarding.publication.then(publishTerminalPart).catch((error) => {
        logger.warnFile('[OpenCodeServer] Failed to publish recovered tool result', { callId, sessionId: part.sessionID, error });
      }).finally(() => {
        if (forwarding.historyResult === 'retained' && forwardingIsCurrent()) toolCallForwardingByCallKey.delete(callKey);
        delete forwarding.historyResult;
      });
      return;
    }
    await callForwarding?.publication;
    if (isTerminalStatus) publishTerminalPart();
    if (provenance.source === 'provider-live-subscription' && !sidechainId && isTerminalStatus) settleThinkingAfterProviderWorkUpdate();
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
      if (observedEpoch === turnChangeCollectorEpoch && idleSignal && turnPromptActive) {
        void maybeResolveTurnOnIdleSignal();
      }
    });
    return work;
  };

  const handleQuestionAsked = async (
    req: OpenCodeQuestionRequest, reply: SubmitProviderRequestReply, isCurrent: () => boolean,
  ) => {

    const isParentRequest = req.sessionID === sessionId;
    if (isParentRequest) {
      setThinking(false);
      idleSignal = null;
      if (turnPromptActive) markTurnActivity();
    }

    const questions = req.questions
      .map((q) => (asRecord(q) ?? null))
      .filter(Boolean) as Array<Record<string, unknown>>;

    if (questions.length > 0 && questions.every(openCodeQuestionRecordLooksLikeInternalTitleUpdate)) {
      await reply((c) => c.questionReply({ requestId: req.id, answers: questions.map(() => ['OK']) }));
      return;
    }

    if (isParentRequest) params.session.sendAgentMessage(provider, { type: 'task_started', id: ensureActiveLifecycleMarkerId() });

    const askUserQuestionInput = {
      ...(!isParentRequest ? { sessionId: req.sessionID } : {}),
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

    if (isParentRequest) turnAwaitingUserResponseCount += 1;
    let decision: Awaited<ReturnType<typeof params.permissionHandler.handleToolCall>>;
    try {
      decision = await params.permissionHandler.handleToolCall(req.id, 'AskUserQuestion', askUserQuestionInput);
    } catch (error) {
      if (!isCurrent()) return;
      logger.debug('[OpenCodeServer] question handler threw; rejecting question request (fail-closed)', {
        requestId: req.id,
        sessionId: req.sessionID,
      }, error);
      params.session.sendAgentMessage(provider, {
        type: 'message',
        message: 'Question request handling failed. For safety, the request was rejected.',
      });
      await reply((c) => c.questionReject({ requestId: req.id }));
      return;
    } finally {
      if (isParentRequest) turnAwaitingUserResponseCount = Math.max(0, turnAwaitingUserResponseCount - 1);
    }
    if (!isCurrent()) return;
    if (decision.decision === 'approved' || decision.decision === 'approved_for_session' || decision.decision === 'approved_execpolicy_amendment') {
      const answersByKey = decision.answers;
      const answers = answersByKey && typeof answersByKey === 'object' && !Array.isArray(answersByKey) ? answersByKey : {};
      const answerArray = buildQuestionAnswersArray({ questions, answersByQuestionKey: answers });
      await reply((c) => c.questionReply({ requestId: req.id, answers: answerArray }), () => params.session.sendAgentMessage(provider, {
        type: 'tool-result',
        callId: req.id,
        output: { answers },
        id: randomUUID(),
      }));
      return;
    }

    await reply((c) => c.questionReject({ requestId: req.id }));
  };

  const handlePermissionAsked = async (
    req: OpenCodePermissionRequest, reply: SubmitProviderRequestReply, isCurrent: () => boolean,
  ) => {
    const isParentRequest = req.sessionID === sessionId;
    if (isParentRequest) {
      setThinking(false);
      idleSignal = null;
      if (turnPromptActive) markTurnActivity();
    }

    const readMode = () => params.getPermissionMode?.() ?? 'default';
    const canApproveByMode = (mode: ReturnType<typeof readMode>) =>
      mode === 'yolo' || mode === 'acceptEdits' || mode === 'bypassPermissions';
    const replyWithCurrentMode: ProviderRequestReply = (c) =>
      c.permissionReply({ requestId: req.id, reply: canApproveByMode(readMode()) ? 'once' : 'reject' });
    const mode = readMode();
    // Mirror Happier permission mode semantics for provider-native permission prompts.
    if (mode === 'read-only' || mode === 'plan') {
      await reply((c) => c.permissionReply({ requestId: req.id, reply: 'reject' }));
      return;
    }
    if (canApproveByMode(mode)) {
      await reply(replyWithCurrentMode);
      return;
    }

    let decision: Awaited<ReturnType<typeof params.permissionHandler.handleToolCall>>;
    try {
      const resolved = await resolvePermissionAskedToolBridge(req);
      if (!isCurrent()) return;
      if (isParentRequest) turnAwaitingUserResponseCount += 1;
      try {
        decision = await params.permissionHandler.handleToolCall(
          resolved.localRequestId,
          resolved.toolName,
          resolved.toolInput,
        );
      } finally {
        if (isParentRequest) turnAwaitingUserResponseCount = Math.max(0, turnAwaitingUserResponseCount - 1);
      }
    } catch (error) {
      if (!isCurrent()) return;
      logger.debug('[OpenCodeServer] permission handler threw; rejecting permission request (fail-closed)', {
        requestId: req.id,
        permission: req.permission,
        sessionId: req.sessionID,
      }, error);
      params.session.sendAgentMessage(provider, {
        type: 'message',
        message: 'Permission request handling failed. For safety, the request was rejected.',
      });
      await reply((c) => c.permissionReply({ requestId: req.id, reply: 'reject' }));
      return;
    }

    if (!isCurrent()) return;

    if (decision.permissionModeApproval) {
      await reply(replyWithCurrentMode);
      return;
    }

    // Happier owns always-allow scope. Never store that approval on a shared OpenCode server.
    const approved = decision.decision === 'approved' || decision.decision === 'approved_for_session'
      || decision.decision === 'approved_execpolicy_amendment';
    await reply((c) => c.permissionReply({ requestId: req.id, reply: approved ? 'once' : 'reject' }));
  };

  const settleProviderRequest = (request: ProviderRequest): void => {
    request.state = 'settled';
    delete request.reply;
  };

  const scheduleProviderRequestRetry = (): void => {
    if (providerRequestRetry || (!providerRequestDiscovery && !hasUnconfirmedProviderRequests())) return;
    // The event stream can stay connected while a request or inventory read fails.
    providerRequestRetry = setTimeout(() => {
      providerRequestRetry = undefined;
      if (providerRequestDiscovery || hasUnconfirmedProviderRequests()) scheduleAuthoritativeRequestInventoryRefresh();
    }, pollSleepMs);
    providerRequestRetry.unref();
  };

  const runProviderRequest = (
    requests: Map<string, ProviderRequest>, id: string, request: ProviderRequest,
    work: () => Promise<void>, refreshOnFailure: boolean,
  ): void => {
    const isCurrent = () => !resetInFlight && requests.get(id) === request;
    if (!isCurrent()) return;
    request.state = 'processing';
    syncPendingSteering();
    void work().then(() => {
      if (isCurrent()) settleProviderRequest(request);
    }, (error) => {
      if (!isCurrent()) return;
      if (request.reply) {
        request.state = 'reply_unconfirmed';
        if (supportsInFlightSteer()) {
          if (refreshOnFailure) scheduleAuthoritativeRequestInventoryRefresh();
          else scheduleProviderRequestRetry();
        }
      } else {
        requests.delete(id);
      }
      logger.warnFile('[OpenCodeServer] Failed to handle provider request', { requestId: id, error });
    }).finally(() => {
      syncPendingSteering();
      void maybeResolveTurnOnIdleSignal();
    });
  };

  const handleProviderRequestBestEffort = (
    req: OpenCodePermissionRequest | OpenCodeQuestionRequest,
    requests: Map<string, ProviderRequest>,
    handle: (reply: SubmitProviderRequestReply, isCurrent: () => boolean) => Promise<void>,
    fromInventory: boolean,
  ): void => {
    if (req.sessionID !== sessionId && !getActiveNativeChild(req.sessionID)) {
      if (!nativeChildByRemoteSessionId.get(req.sessionID)?.usesExecutionEvents) return;
      // A late push could belong to the ended run. The existing inventory proves the
      // request is still open without inferring which execution received the submission.
      if (!fromInventory) {
        scheduleAuthoritativeRequestInventoryRefresh('children');
        return;
      }
      observeNativeChildActivity(req.sessionID);
    }
    const existing = requests.get(req.id);
    if (existing) {
      if (existing.sessionId === req.sessionID && existing.state === 'reply_unconfirmed' && existing.reply) {
        if (supportsInFlightSteer()) scheduleAuthoritativeRequestInventoryRefresh();
        else runProviderRequest(requests, req.id, existing, existing.reply, false);
      }
      return;
    }
    const request: ProviderRequest = { sessionId: req.sessionID, state: 'processing' };
    requests.set(req.id, request);
    const isCurrent = () => !resetInFlight && requests.get(req.id) === request;
    runProviderRequest(requests, req.id, request, () => handle(async (send, onAccepted) => {
      // Retain the answer without reopening the prompt. A mode-derived approval must still
      // be authorized by the current mode when it is sent.
      request.reply = async () => {
        const c = await ensureClient();
        if (!isCurrent()) return;
        if (!await send(c)) throw new Error('OpenCode did not acknowledge the request reply');
        if (isCurrent()) {
          delete request.reply;
          onAccepted?.();
        }
      };
      await request.reply();
    }, isCurrent), true);
  };

  const handleQuestionAskedBestEffort = (req: OpenCodeQuestionRequest, fromInventory = false): void => {
    handleProviderRequestBestEffort(req, questionRequests, (reply, isCurrent) => handleQuestionAsked(req, reply, isCurrent), fromInventory);
  };

  const handlePermissionAskedBestEffort = (req: OpenCodePermissionRequest, fromInventory = false): void => {
    handleProviderRequestBestEffort(req, permissionRequests, (reply, isCurrent) => handlePermissionAsked(req, reply, isCurrent), fromInventory);
  };

  const reconcileProviderRequestInventory = async <Request extends { id: string; sessionID: string }>(
    requests: Map<string, ProviderRequest>,
    readProviderRequests: (c: OpenCodeServerRuntimeClient) => Promise<unknown[]>,
    parse: (raw: unknown) => Request | null,
    handle: (request: Request, fromInventory: true) => void,
    discovery: typeof providerRequestDiscovery,
  ): Promise<boolean> => {
    const unconfirmed = [...requests].filter(([, request]) => request.state === 'reply_unconfirmed');
    if (!discovery && unconfirmed.length === 0) return true;
    const owningSessionId = sessionId;
    try {
      const c = await ensureClient();
      const inventory = await readProviderRequests(c);
      if (c !== client || resetInFlight || sessionId !== owningSessionId) return true;
      const current = new Map<string, string>();
      for (const raw of inventory) {
        const request = asRecord(raw);
        if (typeof request?.id === 'string' && typeof request.sessionID === 'string') {
          current.set(request.id, request.sessionID);
        }
      }
      for (const [id, request] of unconfirmed) {
        if (requests.get(id) !== request || request.state !== 'reply_unconfirmed' || !request.reply) continue;
        if (current.get(id) === request.sessionId) {
          runProviderRequest(requests, id, request, request.reply, false);
        } else {
          settleProviderRequest(request);
        }
      }
      if (discovery && providerRequestDiscovery === discovery) {
        for (const raw of inventory) {
          const request = parse(raw);
          if (!request || requests.has(request.id)) continue;
          if (!discovery.includeForeground && request.sessionID === discovery.sessionId) continue;
          if (discovery.retiredChildren?.has(request.sessionID)) continue;
          handle(request, true);
        }
      }
      syncPendingSteering();
      void maybeResolveTurnOnIdleSignal();
      return true;
    } catch (error) {
      logger.warnFile('[OpenCodeServer] Failed to reconcile provider request inventory', { sessionId, error });
      return false;
    }
  };

  const isProviderRequestDiscoveryIdle = async (targetSessionId: string): Promise<boolean> => {
    const hasLocalWork = () => turnInFlight || activeNativeChildren.size > 0;
    if (hasLocalWork() || resetInFlight || sessionId !== targetSessionId) return false;
    try {
      const c = await ensureClient();
      const { isIdle } = await readSessionControlStatus(c, targetSessionId);
      return isIdle && c === client && !resetInFlight && sessionId === targetSessionId && !hasLocalWork();
    } catch (error) {
      logger.warnFile('[OpenCodeServer] Failed to check provider activity after request inventory failure', {
        sessionId: targetSessionId,
        error,
      });
      return false;
    }
  };

  let authoritativeRequestInventoryRefreshInFlight = false;
  let authoritativeRequestInventoryRefreshRequested = false;
  scheduleAuthoritativeRequestInventoryRefresh = (discover) => {
    clearProviderRequestRetry();
    authoritativeRequestInventoryRefreshRequested = true;
    if (discover === 'runtime' && sessionId) {
      providerRequestDiscovery = { sessionId, includeForeground: supportsInFlightSteer() };
    } else if (discover === 'children' && sessionId && !providerRequestDiscovery) {
      providerRequestDiscovery = { sessionId, includeForeground: false };
    }
    if (authoritativeRequestInventoryRefreshInFlight) return;
    authoritativeRequestInventoryRefreshInFlight = true;
    void (async () => {
      try {
        while (authoritativeRequestInventoryRefreshRequested) {
          const discovery = providerRequestDiscovery;
          authoritativeRequestInventoryRefreshRequested = false;
          // A live retirement invalidates only this inventory's rows for that child.
          if (discovery) delete discovery.retiredChildren;
          const results = await Promise.all([
            reconcileProviderRequestInventory(permissionRequests, (c) => c.permissionList(), parsePermissionRequest, handlePermissionAskedBestEffort, discovery),
            reconcileProviderRequestInventory(questionRequests, (c) => c.questionList(), parseQuestionRequest, handleQuestionAskedBestEffort, discovery),
          ]);
          const inventoriesRead = results.every(Boolean);
          if (discovery && providerRequestDiscovery === discovery) {
            // After reconnect, local turn state can miss work started by another OpenCode client.
            const discoveryComplete = inventoriesRead || await isProviderRequestDiscoveryIdle(discovery.sessionId);
            if (discoveryComplete && providerRequestDiscovery === discovery && !authoritativeRequestInventoryRefreshRequested) {
              providerRequestDiscovery = null;
            }
          }
          if (!inventoriesRead) scheduleProviderRequestRetry();
        }
      } finally {
        authoritativeRequestInventoryRefreshInFlight = false;
      }
    })();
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
    if (!eventSessionId) return true;

    if (type === 'session.next.retried') {
      if (eventSessionId !== sessionId) return true;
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
          const sidechainId = eventSessionId === sessionId ? null : observeNativeChildActivity(eventSessionId)?.sidechainId;
          if (eventSessionId === sessionId || sidechainId) {
            void forwardLiveToolPart(part, sidechainId ?? null, phase === 'called' && asRecord(rec.input) !== null);
          }
          return true;
        }
      }
      // Older or incomplete frames can still establish foreground activity by call ID.
      // Their missing tool identity prevents transcript publication.
      if (eventSessionId !== sessionId || !turnPromptActive) return true;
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

    if (eventSessionId !== sessionId) return true;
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
    type: string,
    identity: OpenCodeEventIdentity | null,
    reconcileTranscriptOnConnect: boolean,
  ): Promise<void> | void => {
    const payload = evt.payload;
    const props = payload.properties;
    shapeLogger.log(`event:${type || 'unknown'}`, payload);

    if (type === 'server.connected') {
      markServerConnected();
      if (supportsInFlightSteer() || activeNativeChildren.size > 0) scheduleAuthoritativeRequestInventoryRefresh('runtime');
      if (reconcileTranscriptOnConnect) {
        // Origin-agnostic catch-up after reconnect: mirror external (e.g. TUI-authored) turns that
        // landed while disconnected. The initial owned-session attach is already anchored at the
        // durable tail and resume import has its own owner, so it must not launch a second import.
        scheduleExternalSessionTranscriptProjection();
      }
      // Inventory snapshots can precede V2 plugin settlement; reconnect also catches missed
      // invalidations. Return the publication work to the existing event sequencing owner.
      // A reconnect can skip a terminal and a subsequent start for the same child. Keep
      // its sidechain and attention, and close only the observation whose continuity was lost.
      return Promise.all([
        ...(reconcileTranscriptOnConnect ? [closeLostNativeChildObservations()] : []),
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
        return;
      }
      sendContextCompactionEvent(compactionEvent);
      return;
    }

    const eventRecord = asRecord(props);
    const childSessionId = identity?.sessionId ?? '';
    const child = childSessionId && childSessionId !== sessionId ? nativeChildByRemoteSessionId.get(childSessionId) : undefined;
    if (child) {
      const outcome = eventRecord?.executionOutcome;
      if (outcome === 'succeeded') return settleNativeChild(childSessionId, {});
      if (outcome === 'failed') return settleNativeChild(childSessionId, { error: eventRecord?.error ?? new Error('OpenCode child failed') });
      if (outcome === 'interrupted' && eventRecord?.interruptionReason !== 'shutdown') {
        const error = new Error('OpenCode child interrupted');
        error.name = 'AbortError';
        return settleNativeChild(childSessionId, { error });
      }
      const legacyChild = !child.usesExecutionEvents;
      const legacyBackground = legacyChild && child.background;
      const legacyStatus = legacyChild && type === 'session.status' ? asRecord(eventRecord?.status)?.type : undefined;
      const legacyAssistant = child.legacyAssistant;
      if (legacyChild && activeNativeChildren.has(child) && type === 'session.error' && eventRecord?.error) {
        const error = eventRecord.error;
        if (legacyAssistant?.kind === 'processing') legacyAssistant.error = error;
        else child.legacyAssistant = { kind: 'finished', outcome: { error } };
        return;
      }
      if (legacyChild && (legacyStatus === 'idle' || type === 'session.idle')) {
        // V1's processor can publish idle on error before its final transcript
        // writes. Keep the child active until that assistant update arrives.
        if (legacyAssistant?.kind === 'processing' && legacyAssistant.error) {
          legacyAssistant.idleBeforeCleanup = true;
          // Idle ends the ambiguity from a stream gap. Keep routing any final
          // writes, even when the outcome already closed as Unknown.
          if (child.run?.observationLost) child.run = undefined;
          return;
        }
        const outcome = legacyAssistant?.kind === 'finished' ? legacyAssistant.outcome : undefined;
        if (activeNativeChildren.has(child)) return settleNativeChild(childSessionId, outcome);
        child.run = undefined;
        return;
      }
      if (child.background && (eventRecord?.executionStarted === true || (legacyBackground && legacyStatus === 'busy'))) {
        activeNativeChildren.add(child);
        startNativeChildRun(child);
        return;
      }
      if (legacyBackground && activeNativeChildren.has(child) && (type === 'question.asked' || type === 'permission.asked')) {
        // Attention can precede the acknowledgement. It belongs to this same child run.
        startNativeChildRun(child);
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
        const projection = classifyOpenCodeMessageForProjection(info);
        if (projection.kind === 'compaction_internal') {
          return observeNativeChildAssistant(infoSessionId, info, projection);
        }
        if (projection.kind !== 'assistant_transcript') return;
        const child = asRecord(info.time)?.completed == null
          ? observeNativeChildActivity(infoSessionId) : getActiveNativeChild(infoSessionId);
        if (!child) return;
        const childMessageId = normalizeString(info.id);
        if (childMessageId) {
          enableDurableCommitsForLiveMessageProjection(infoSessionId, childMessageId);
          flushPendingInlineSnapshotsForMessage({ remoteSessionId: infoSessionId, messageID: childMessageId });
        }
        return observeNativeChildAssistant(infoSessionId, info, projection);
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
        pendingInlinePartSnapshotsByMessagePartKey.delete(buildTranscriptPartKey(infoSessionId, infoMessageId, 'text'));
        pendingInlinePartSnapshotsByMessagePartKey.delete(buildTranscriptPartKey(infoSessionId, infoMessageId, 'reasoning'));
        noteUserMessageIdForActiveTurn(infoMessageId);
      }
      if (infoMessageId && (projection.kind === 'compaction_internal' || projection.kind === 'ignored_internal')) {
        suppressLiveMessageProjection(infoSessionId, infoMessageId);
      } else if (infoMessageId && projection.kind === 'assistant_transcript') {
        const knownLiveAssistant = liveMessageProjectionByKey.get(buildLiveMessageKey(infoSessionId, infoMessageId)) === 'assistant';
        if (!isPrePromptMessageId(infoMessageId) || knownLiveAssistant || classifyOpenCodeAssistantCompletion(info).kind !== 'terminal_success') {
          enableDurableCommitsForLiveMessageProjection(infoSessionId, infoMessageId);
        }
      }
      if (infoMessageId && (
        projection.kind === 'assistant_transcript'
        || projection.kind === 'compaction_internal'
        || projection.kind === 'ignored_internal'
      )) {
        const terminalEvidenceSeen = observeAssistantCompletionInfoForActiveTurn(info);
        if (projection.kind === 'assistant_transcript') {
          if (flushPendingInlineSnapshotsForMessage({ remoteSessionId: infoSessionId, messageID: infoMessageId }) && idleSignal) {
            void maybeResolveTurnOnIdleSignal();
          } else if (terminalEvidenceSeen && idleSignal) {
            void maybeResolveTurnOnIdleSignal();
          }
        } else if (idleSignal) {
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
        if (!sidechainId && turnPromptActive) {
          idleSignal = null;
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
      if (
        turnPromptActive
        && inlineText
        && messageID
        && sessionID === sessionId
        && (turnUserMessageIds.has(messageID) || inlineTextMatchesCurrentPromptForActiveTurn(inlineText))
      ) {
        noteUserMessageIdForActiveTurn(messageID);
        return;
      }
      const providerAssistant = liveMessageProjectionByKey.get(buildLiveMessageKey(sessionID, messageID)) === 'assistant';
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
        if (!sidechainId) {
          idleSignal = null;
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
      const messageID = normalizeString(rec.messageID);
      const partID = normalizeString(rec.partID);
      const delta = normalizeString(rec.delta);
      if (!messageID || !partID || !delta) return;
      const sidechainId = sessionID === sessionId ? null : observeNativeChildActivity(sessionID)?.sidechainId ?? null;
      if (sessionID !== sessionId && !sidechainId) return;
      // A producer that already knows the part kind states it, so a live delta never has to wait
      // for the `*.started` frame that would otherwise register the kind.
      const partType = normalizeString(rec.partType) || partTypeByPartKey.get(`${sessionID}:${partID}`) || '';
      const providerAssistant = liveMessageProjectionByKey.get(buildLiveMessageKey(sessionID, messageID)) === 'assistant';
      if (!turnPromptActive && sessionID === sessionId && !providerAssistant) {
        if (!liveMessageProjectionByKey.has(buildLiveMessageKey(sessionID, messageID))) {
          const key = buildTranscriptPartKey(sessionID, messageID, partType === 'reasoning' ? 'reasoning' : 'text');
          const pendingText = pendingInlinePartSnapshotsByMessagePartKey.get(key)?.text ?? '';
          queuePendingInlinePartSnapshot({ text: pendingText + delta, partType, remoteSessionId: sessionID, messageID, sidechainId });
        }
        return;
      }
      const normalizedPartType = partType === 'reasoning' ? 'reasoning' : 'text';
      const part = getAccumulatedPart(sessionID, messageID, normalizedPartType);
      const accumulated = part.text;
      part.text = delta.startsWith(accumulated) ? delta : accumulated + delta;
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
      if (!sidechainId && turnPromptActive) {
        idleSignal = null;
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
      const belongsToThisRuntime = rawSessionId && (rawSessionId === sessionId || getActiveNativeChild(rawSessionId));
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

    if (type === 'session.status' || type === 'session.idle') {
      const rec = asRecord(props);
      if (!rec) return;
      const sessionID = identity?.sessionId ?? '';
      if (!sessionID || sessionID !== sessionId) return;
      const statusRec = asRecord(rec.status);
      const statusType = type === 'session.idle' ? 'idle' : normalizeString(statusRec?.type);
      if (statusType === 'busy') {
        setProviderObservedBusy(true);
        clearIdleWithoutTerminalAssistantTimer();
        setThinking(true);
        markOpenCodeSessionActive();
      }
      if (statusType === 'retry' && statusRec) {
        failActiveTurnOnRetryStatus(statusRec);
        return;
      }
      if (statusType === 'idle') {
        observeProviderIdle();
        if (!turnPromptActive) {
          return flushForegroundStreamWriters({ reason: 'turn-end' }).then(() => scheduleExternalSessionTranscriptProjection());
        }
        void maybeResolveTurnOnIdleSignal();
      }
      return;
    }

    if (type === 'session.error') {
      const rec = asRecord(props);
      if (!rec) return;
      const sessionID = identity?.sessionId ?? '';
      if (!sessionID || sessionID !== sessionId) return;
      const isExpectedExplicitCancelError = suppressSessionErrorAbortNotificationForSessionId === sessionID;
      const detail = extractOpenCodeErrorText(rec.error);
      if (
        !isExpectedExplicitCancelError
        && rec.executionOutcome !== 'failed'
        && openCodeErrorLooksLikeContextOverflow(rec.error ?? rec)
      ) {
        compactionInProgress = true;
        setThinking(false);
        void flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'context_overflow_compaction' }).catch(() => {});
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
      if (turnPromptActive && !isExpectedExplicitCancelError) {
        if (rec.executionOutcome === 'failed') {
          // OpenCode V2 emits `session.execution.failed` (normalized to `session.error` with
          // `executionOutcome: 'failed'`) as the terminal execution-settled frame without a
          // subsequent `session.idle`. Let the active turn read its authoritative idle record.
          if (idleSignal?.kind !== 'failed-execution') {
            idleSignal = { kind: 'failed-execution', observedIdle: idleSignal?.kind === 'idle' };
          }
          void maybeResolveTurnOnIdleSignal();
          return;
        }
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
      const flushPromise = flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'session_error' });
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
    turnDeferred = null;
    turnInFlight = false;
    promptAdmitted = false;
    resetTurnEventState();
    syncPendingSteering();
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

  const cancelOpenCodeSession = async (requireConfirmation: boolean): Promise<void> => {
    if (!sessionId) {
      if (requireConfirmation) throw new Error('OpenCode session is unavailable for interruption');
      return;
    }
    if (requireConfirmation && !isTurnInFlight()) return;
    const cancelledSessionId = sessionId;
    const cancelledProviderTurnId =
      turnInFlight || turnDeferred || turnPromptActive || activeLifecycleMarkerId
        ? ensureActiveLifecycleMarkerId()
        : null;
    const cancelledTurn = turnDeferred;
    const c = await ensureClient();
    const isCurrentTarget = (): boolean => c === client && sessionId === cancelledSessionId
      && (!turnDeferred || turnDeferred === cancelledTurn);
    if (!isCurrentTarget()) {
      if (requireConfirmation) throw new Error('OpenCode turn changed before interruption');
      return;
    }
    if (requireConfirmation && !isTurnInFlight()) return;
    interruptInFlight = true;
    syncPendingSteering();
    try {
      const suppressionGeneration = armSessionAbortErrorSuppression(cancelledSessionId);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const outcome = await Promise.race([
          c.sessionAbort({ sessionId: cancelledSessionId }).then(() => 'done' as const),
          new Promise<'timeout'>((resolve) => {
            timer = setTimeout(() => resolve('timeout'), abortTimeoutMs);
            timer.unref?.();
          }),
        ]);
        if (outcome === 'timeout' && requireConfirmation) {
          throw new Error('OpenCode did not confirm the requested interruption');
        }
      } catch (error) {
        if (requireConfirmation) throw error;
      } finally {
        if (timer) clearTimeout(timer);
        clearSessionAbortErrorSuppression(cancelledSessionId, suppressionGeneration);
      }
      if (!isCurrentTarget()) {
        if (requireConfirmation) throw new Error('OpenCode turn changed during interruption');
        return;
      }

      setThinking(false);
      await flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'cancelled' });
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
      if (!isCurrentTarget()) {
        if (requireConfirmation) throw new Error('OpenCode turn changed during interruption');
        return;
      }
      rejectTurn(new Error('OpenCode session aborted'));
      resetRuntimeState();
      foregroundToolTracker.resetForProviderSession(cancelledSessionId);
    } finally {
      interruptInFlight = false;
      syncPendingSteering();
    }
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
    isProviderNativeCommand: async (prompt: string) => (await resolveNativeCommand(prompt)) !== null,
    isTurnInFlight,
    probeTurnLiveness: () => probeFinalTurnLivenessBeforeDeadlockAbort(turnControlAbort?.signal),

    beginTurn(): void {
      abortSuppressionGeneration += 1;
      suppressSessionErrorAbortNotificationForSessionId = null;
      turnInFlight = true;
      promptAdmitted = false;
      syncPendingSteering();
      pendingTurnToolForwardingWork = new Set<Promise<void>>();
      turnPromptActive = false;
      turnActivitySeen = false;
      idleSignal = null;
      beginFreshTurnChangeCollection();
      activeLifecycleMarkerId = randomUUID();
      params.session.sendAgentMessage(provider, { type: 'task_started', id: activeLifecycleMarkerId });
      setThinking(true);
    },

    async listSkills(): Promise<unknown> {
      const c = await ensureClient();
      return {
        supported: true,
        skills: normalizeOpenCodeAppSkills(await c.appSkills()),
      };
    },

    async startOrLoad(opts: {
      resumeId?: string | null;
      importHistory?: boolean;
      executionRunSelection?: Readonly<{ modelId?: string; variant?: string }>;
    } = {}): Promise<string> {
      invalidateMcpServersForCurrentDirectory();
      const c = await ensureClient();
      const assertCurrentClient = (): void => {
        if (resetInFlight || client !== c) throw new Error('OpenCode runtime reset');
      };
      assertCurrentClient();

      const { executionRunSelection } = opts;
      const { modelId, variant } = executionRunSelection ?? {};
      const useNativeSelection = executionRunSelection !== undefined && await c.getApiGeneration() === 'v2';
      assertCurrentClient();

      const setClientDirectory = (directory: string): boolean => {
        const changed = c.setDirectoryOverride(directory);
        if (changed) resetServerConnectedReadiness();
        return changed;
      };

      const resolveExecutionRunModel = async (): Promise<OpenCodeModelRef | null> => {
        if (!modelId) return null;
        const resolved = await resolveModelOverride(modelId);
        if (!resolved) throw new Error(`Invalid OpenCode model id: ${modelId}`);
        return validateQualifiedModelAgainstProviderInventory(resolved);
      };

      const updateSessionPermissions = (id: string): Promise<OpenCodeSession> =>
        c.sessionUpdate({ sessionId: id, permission: [...resolveSessionPermissionRuleset()] as unknown[] });

      const prepareExecutionRunSession = async (
        targetSession: OpenCodeSession,
        directory: string,
        { fresh, prevalidatedModel }: { fresh: boolean; prevalidatedModel?: OpenCodeModelRef | null },
      ): Promise<void> => {
        const targetId = targetSession.id;
        let model: OpenCodeModelRef | null;
        let directoryChanged = false;
        try {
          if (directory) directoryChanged = setClientDirectory(directory);
          model = prevalidatedModel === undefined ? await resolveExecutionRunModel() : prevalidatedModel;
          assertCurrentClient();
          const preparedSession = fresh ? targetSession : await updateSessionPermissions(targetId);
          assertCurrentClient();
          if (useNativeSelection) {
            model ??= readOpenCodeV2SessionModel(preparedSession);
            if (model) await c.sessionSetModel({ sessionId: targetId, model, variant });
          }
          assertCurrentClient();
        } catch (error) {
          if (fresh && useNativeSelection) {
            await c.sessionDelete({ sessionId: targetId }).catch((cleanupError) => {
              logger.debug('[OpenCodeServer] Failed to delete unused session after model selection failed', cleanupError);
            });
          }
          if (directoryChanged && !resetInFlight && client === c) {
            try {
              setClientDirectory(currentMcpDirectory);
            } catch (cleanupError) {
              logger.debug('[OpenCodeServer] Failed to restore directory after model selection failed', cleanupError);
            }
          }
          throw error;
        }
        selectedModel = model;
        selectedModelWasQualifiedOverride = !!modelId && parseOpenCodeModelId(modelId) !== null;
        if (variant && (!useNativeSelection || model)) configOverrides.variant = variant;
        else delete configOverrides.variant;
        executionRunV2SelectionApplied = useNativeSelection && model !== null;
        if (useNativeSelection && variant && !model) {
          params.session.sendSessionEvent({
            type: 'runtime-config-outcome',
            provider,
            runtime: 'opencode-server',
            status: 'unsupported',
            reason: 'opencode_reasoning_model_not_selected',
            message: 'OpenCode did not apply the requested reasoning effort because no model was selected.',
          });
        }
      };

      const bindSession = (id: string, directory: string, resumed: boolean): void => {
        assertCurrentClient();
        sessionId = id;
        foregroundToolTracker.resetForProviderSession(id);
        omitCustomMessageIdForResumedSession = resumed;
        if (!directory) return;
        try {
          if (!executionRunSelection) setClientDirectory(directory);
          currentMcpDirectory = directory;
          params.session.setRuntimeWorkingDirectory(directory);
        } catch {
          // non-fatal
        }
        invalidateMcpServersForCurrentDirectory();
        scheduleMcpServersForCurrentDirectoryBestEffort();
      };

      scheduleMcpServersForCurrentDirectoryBestEffort();

      const resumeId = typeof opts.resumeId === 'string' ? opts.resumeId.trim() : '';
      if (resumeId) {
        const existing = await c.sessionGet({ sessionId: resumeId });
        assertCurrentClient();
        const loadedId = existing.id ?? resumeId;
        const sessionDirectory = normalizeString(existing.directory).trim();
        if (executionRunSelection) {
          await prepareExecutionRunSession({ ...existing, id: loadedId }, sessionDirectory, { fresh: false });
          bindSession(loadedId, sessionDirectory, true);
        } else {
          bindSession(loadedId, sessionDirectory, true);
          await updateSessionPermissions(loadedId);
        }
        assertCurrentClient();
        attachSubscriptionIfNeeded(c);
        publishDynamicSessionOptionsBestEffort();
        publishNativeTodosWorkStateBestEffort();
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

      const prevalidatedModel = executionRunSelection && !useNativeSelection ? await resolveExecutionRunModel() : undefined;
      assertCurrentClient();
      const created: OpenCodeSession = await c.sessionCreate({ permission: [...resolveSessionPermissionRuleset()] as unknown[] });
      assertCurrentClient();
      const createdDirectory = normalizeString(created.directory).trim();
      if (executionRunSelection) await prepareExecutionRunSession(created, createdDirectory, { fresh: true, prevalidatedModel });
      bindSession(created.id, createdDirectory, false);
      attachSubscriptionIfNeeded(c);
      publishDynamicSessionOptionsBestEffort();
      publishNativeTodosWorkStateBestEffort();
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
      identity?: InFlightSteerPromptOptions & Readonly<{ onProviderPromptAccepted?: () => void }>,
    ): Promise<void> {
      const promptSessionId = sessionId;
      if (!promptSessionId || !canSteerPrompt()) {
        throw new ProviderPromptSubmissionRejectedBeforeEffectError(
          'provider_unavailable_before_acceptance', 'OpenCode is unavailable for steering',
        );
      }
      let postStarted = false;
      try {
        const c = await ensureClient();
        const nativeCommand = await resolveNativeCommand(prompt);
        const localIds = [...new Set([
          ...(identity?.localId === undefined ? [] : [identity.localId]),
          ...(identity?.localIds ?? []),
        ].map(readNonBlankOpaqueIdentifier).filter((value): value is string => value !== null))];
        const messageId = !nativeCommand && localIds.length === 1
          ? (await resolveOrCreateUserMessageId(localIds[0])) ?? undefined
          : undefined;
        const parts = await buildOpenCodePromptParts({
          cwd: params.directory,
          text: nativeCommand ? '' : prompt,
          metadata: identity?.metadata,
        });
        const beforePost = (): void => {
          // OpenCode owns the turn boundary. Delivery can become a normal follow-up if it is now idle.
          if (c !== client || sessionId !== promptSessionId || isSteerBlocked()) {
            throw new ProviderPromptSubmissionRejectedBeforeEffectError(
              'provider_unavailable_before_acceptance', 'OpenCode session changed or cannot accept steering',
            );
          }
          if (messageId) observedRemoteTextMessageIds.add(messageId);
          postStarted = true;
        };
        if (nativeCommand) {
          await c.sessionCommand({ sessionId: promptSessionId, ...nativeCommand, parts: [...parts], delivery: 'steer', beforePost });
        } else {
          await c.sessionPromptAsync({
            sessionId: promptSessionId,
            ...(messageId ? { messageId } : {}),
            parts: [...parts],
            delivery: 'steer',
            beforePost,
          });
        }
      } catch (error) {
        if (error instanceof ProviderPromptSubmissionRejectedBeforeEffectError) throw error;
        if (!postStarted) {
          throw new ProviderPromptSubmissionRejectedBeforeEffectError('provider_unavailable_before_acceptance', error);
        }
        throw new ProviderPromptSubmissionUnconfirmedError(error);
      }
      identity?.onProviderPromptAccepted?.();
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
      const promptOptions = buildOpenCodePromptOptionPayload(configOverrides, !executionRunV2SelectionApplied);
      turnDeferred = createDeferred<void>();
      // A turn can be aborted from a background poll/SSE callback before sendPromptWithMeta reaches its await.
      // Attach a handler immediately so Node does not treat the rejection as unhandled.
      void turnDeferred.promise.catch(() => undefined);
      const thisTurnDeferred = turnDeferred;
      turnPromptActive = nativeCommand === null;
      turnActivitySeen = false;
      turnLastActivityAtMs = Date.now();
      managedServerTurnSupervisor?.captureTurnStartGeneration();
      watchdogFired = false;
      idleSignal = null;
      turnUserMessageId = messageID ?? null;
      awaitingUnidentifiedPromptAdmission = turnPromptActive && !messageID;
      turnPromptLocalId = readNonBlankOpaqueIdentifier(paramsWithMeta.localId);
      turnPromptTextForBackfill = paramsWithMeta.text;
      turnPromptEffectiveTextForBackfill = effectiveText;
      turnPrePromptMessageIds = null;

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
        await flushForegroundStreamWriters({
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
          await flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'native_command_error' });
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
      void runTurnDeadlockGuard(controlAbort.signal).catch((error) => {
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
        prePromptMessageIdsForBackfill = new Set<string>();
        for (const row of items) {
          const id = extractOpenCodeSessionMessageId(row);
          if (id) prePromptMessageIdsForBackfill.add(id);
        }
        turnPrePromptMessageIds = prePromptMessageIdsForBackfill;
      } catch {
        // Best-effort: fall back to turnPromptActive-only gating.
        turnPrePromptMessageIds = null;
      }

      if (!isActiveSubmission(thisTurnDeferred, promptSessionId)) {
        await awaitPreDispatchTurnSettlement(thisTurnDeferred, 'active prompt turn ended before prompt_async');
      }

      let acknowledgedUserMessageId: string | null = null;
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
            (providerUserMessageId) => ({ type: 'prompt_resolved' as const, providerUserMessageId }),
            (error: unknown) => ({ type: 'prompt_rejected' as const, error }),
          ),
          thisTurnDeferred.promise.then(
            () => ({ type: 'turn_resolved' as const }),
            (error: unknown) => ({ type: 'turn_rejected' as const, error }),
          ),
        ]);
        if (promptAsyncOutcome.type === 'turn_rejected') {
          throw promptAsyncOutcome.error;
        }
        if (promptAsyncOutcome.type === 'turn_resolved') {
          if (paramsWithMeta.onProviderPromptSubmitted) {
            throw new ProviderPromptSubmissionUnconfirmedError();
          }
          return;
        }
        if (promptAsyncOutcome.type === 'prompt_rejected') {
          throw promptAsyncOutcome.error;
        }
        if (!messageID && isActiveSubmission(thisTurnDeferred, promptSessionId)) {
          acknowledgedUserMessageId = readNonBlankOpaqueIdentifier(promptAsyncOutcome.providerUserMessageId);
          if (acknowledgedUserMessageId) {
            turnUserMessageId = acknowledgedUserMessageId;
            noteUserMessageIdForActiveTurn(acknowledgedUserMessageId);
          }
        }
      } catch (error) {
        if (!turnDeferred) {
          throw error;
        }
        setThinking(false);
        await flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'prompt_async_error' });
        if (isAbortLikeError(error)) {
          params.session.sendAgentMessage(provider, { type: 'turn_aborted', id: ensureActiveLifecycleMarkerId() });
        } else {
          surfaceOpenCodeRuntimeFailure('stream_error', error);
        }
        rejectTurn(error);
        throw error;
      }
      if (isActiveSubmission(thisTurnDeferred, promptSessionId)) {
        promptAdmitted = true;
        syncPendingSteering();
      }
      void publishDynamicSessionOptionsBestEffort();
      await paramsWithMeta.onProviderPromptSubmitted?.();
      paramsWithMeta.onProviderPromptAccepted?.();
      if (isActiveSubmission(thisTurnDeferred, promptSessionId) && awaitingUnidentifiedPromptAdmission) {
        awaitingUnidentifiedPromptAdmission = false;
        // OpenCode can persist and publish terminal failure before returning admission.
        void maybeResolveTurnOnIdleSignal();
      }
      const acknowledgedLocalId = readNonBlankOpaqueIdentifier(paramsWithMeta.localId);
      const admittedUserMessageId = acknowledgedUserMessageId;
      if (admittedUserMessageId && acknowledgedLocalId) {
        const persistIdentity = () => rememberVendorAssignedUserMessageIdBestEffort(acknowledgedLocalId, admittedUserMessageId);
        // Metadata can wait for reconnect. The admitted turn can still settle or cancel.
        void Promise.all([persistIdentity(), thisTurnDeferred.promise]).then(async ([saved]) => {
          if (!saved && !await persistIdentity()) {
            logger.warn('[OpenCodeServer] Failed to save the admitted prompt identity for transcript recovery');
          }
        }, () => undefined);
      }
      if (shouldOmitCustomMessageId && !turnUserMessageId) {
        const vendorAssignedUserMessageId = await backfillVendorAssignedUserMessageIdBestEffort({
          targetSessionId: promptSessionId,
          isCurrent: () => isActiveSubmission(thisTurnDeferred, promptSessionId),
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
        if (!controlAbort.signal.aborted) void maybeResolveTurnOnIdleSignal();
      };

      void (async () => {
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
            }, turnPromptActive && !idleSignal ? turnActivePollSleepMs : pollSleepMs);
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
        if (shouldOmitCustomMessageId && !acknowledgedUserMessageId) {
          const completedTurnEpoch = turnChangeCollectorEpoch;
          await backfillVendorAssignedUserMessageIdBestEffort({
            targetSessionId: promptSessionId,
            isCurrent: () => sessionId === promptSessionId && !turnDeferred && turnChangeCollectorEpoch === completedTurnEpoch,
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
      turnPromptActive = true;
      turnActivitySeen = false;
      managedServerTurnSupervisor?.captureTurnStartGeneration();
      idleSignal = null;
      turnUserMessageId = null;
      turnPromptLocalId = null;
      turnPromptTextForBackfill = command;
      turnPromptEffectiveTextForBackfill = command;
      turnPrePromptMessageIds = null;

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
        await flushForegroundStreamWriters({ reason: 'abort', interruptedReason: 'compact_context_error' });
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
      }
    },

    flushTurn(): void {
      turnInFlight = false;
      promptAdmitted = false;
      syncPendingSteering();
      if (!providerObservedBusy) setThinking(false);
    },

    cancel: () => cancelOpenCodeSession(false),
    cancelActiveTurnForInterrupt: () => cancelOpenCodeSession(true),

    async reset(): Promise<void> {
      if (resetInFlight) return resetInFlight;
      const acquisition = clientAcquisition;
      if (acquisition) acquisition.cancelled = true;
      const operation = Promise.resolve().then(async () => {
        transcriptStreamBridge.clear(() => true);
        rejectTurn(new Error('OpenCode runtime reset'));
        resetRuntimeState();
        connectedBrokerPreflight = null;
        resetServerConnectedReadiness();
        setThinking(false);
        sessionId = null;
        const childSessionIds = Array.from(activeNativeChildren, (child) => child.remoteSessionId);
        activeNativeChildren.clear();
        nativeChildByRemoteSessionId.clear();
        accumulatedTextByPartKey.clear();
        for (const childSessionId of childSessionIds) retireNativeChildAttention(childSessionId);
        nativeTaskChildByCallKey.clear();
        toolCallForwardingByCallKey.clear();
        toolResultSentByCallId.clear();
        sidechainStreamSeenBySidechainId.clear();
        pendingTaskSidechainImportsBySidechainId.clear();
        externalHistoryReconciliationPending = false;
        foregroundToolTracker.resetForProviderSession(null);
        selectedAgent = null;
        selectedModel = null;
        selectedModelWasQualifiedOverride = false;
        executionRunV2SelectionApplied = false;
        currentContextModelId = null;
        contextWindowTokensByModelId.clear();
        currentStep = null;
        pendingStepUsageRecovery?.abort();
        pendingStepUsageRecovery = null;
        omitCustomMessageIdForResumedSession = false;
        suppressSessionErrorAbortNotificationForSessionId = null;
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
      if (normalizedId === openCodeThinkingOptionId) {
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
