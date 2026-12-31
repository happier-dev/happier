/**
 * AcpBackend - Agent Client Protocol backend using official SDK
 *
 * This module provides a universal backend implementation using the official
 * @agentclientprotocol/sdk. Agent-specific behavior (timeouts, filtering,
 * error handling) is delegated to TransportHandler implementations.
 */

import type { ChildProcess } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import spawn from 'cross-spawn';
import type {
  SessionNotification,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ReadTextFileRequest,
  WriteTextFileRequest,
  InitializeRequest,
  InitializeResponse,
  NewSessionRequest,
  ForkSessionRequest,
  ListSessionsRequest,
  LoadSessionRequest,
  PromptRequest,
  PromptResponse,
  SetSessionModeRequest,
  SetSessionConfigOptionRequest,
  ContentBlock,
} from '@agentclientprotocol/sdk';
import { redactBugReportSensitiveText } from '@happier-dev/protocol';
import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type {
  AgentBackend,
  AgentCancelOptions,
  AgentMessage,
  AgentMessageHandler,
  SessionId,
  StartSessionResult,
  McpServerConfig,
  AgentPromptPayload,
} from '../core';
import { logger } from '@/ui/logger';
import { managedMcpDirectEndpoint } from '@/mcp/servers/managedMcpDirectEndpoint';
import { normalizeAcpMcpCapabilities, type AcpMcpCapabilities } from './normalizeAcpMcpCapabilities';
import { delay } from '@/utils/time';
import { createSubprocessStderrAppender, type BoundedTextFileAppender } from '@/agent/runtime/subprocessArtifacts';
import { createAcpStderrLogSummarizer } from './diagnostics/summarizeAcpStderrForLogs';
import {
  resolveAcpAuthenticationSelection,
  type AcpAuthentication,
} from './AcpAuthentication';
import { isAcpModeConfigOptionLike, normalizeAcpConfigOptionChoices } from './configOptionChoiceNormalization';
import { reconcileAcpCatalogRows } from './reconcileAcpCatalogRows';
import {
  readNonBlankSessionControlIdentifier,
  readSessionControlValueId,
} from '@/agent/runtime/sessionControlIdentifiers';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';
import { resolvePathForComparison } from '@/utils/path/normalizePathForComparison';
import packageJson from '../../../package.json';
import {
  type TransportHandler,
  type StderrContext,
  type ToolNameContext,
  DefaultTransport,
} from '../transport';
import { classifyProviderOutputFailure } from '@/agent/runtime/classifyProviderOutputFailure';
import { buildSafeProviderRejectionPreview } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import {
  type SessionUpdate,
  type HandlerContext,
  DEFAULT_IDLE_TIMEOUT_MS,
  handleAgentMessageChunk,
  handleUserMessageChunk,
  handleAgentThoughtChunk,
  handleToolCallUpdate,
  handleToolCall,
  handleLegacyMessageChunk,
  handlePlanUpdate,
  handleThinkingUpdate,
  handleAvailableCommandsUpdate,
  handleCurrentModeUpdate,
  readCurrentModeId,
  handleSessionInfoUpdate,
  markToolCallRunningAfterPermission,
  markToolCallWaitingForPermission,
} from './sessionUpdateHandlers';
import { createAcpRequestFailureLogRecord, withRetry } from './withRetry';
import { nodeToWebStreams } from './nodeToWebStreams';
import { buildAcpSpawnSpec } from './acpSpawn';
import { applyEnvVarOverrides, buildEffectiveProcessEnv, deleteEnvVarKeys } from '@/runtime/isolation/effectiveProcessEnv';
import { killProcessTree } from '@/agent/runtime/process/killProcessTree';
import {
  pickPermissionOutcome,
} from './permissions/permissionMapping';
import {
  extractPermissionInputWithFallback,
  extractPermissionToolNameHint,
  refinePermissionToolNameWithInput,
  resolvePermissionToolName,
  shouldReplaceCachedPermissionToolName,
  type PermissionRequestLike,
} from './permissions/permissionRequest';
import { AcpReplayCapture, type AcpReplayEvent } from './history/acpReplayCapture';
import { createAcpFilteredStdoutReadable, type DroppedStdoutLine } from './createAcpFilteredStdoutReadable';
import { createAcpNdJsonStream } from './createAcpNdJsonStream';
import {
  buildStructuredAgentMessageChunkMirrorSet,
  shouldSkipLegacyMessageChunkMirror,
} from './updates/legacyMessageChunkMirrorDedup';
import { type AcpToolCallTracker } from './updates/toolCalls/AcpToolCallTracker';
import { createAcpToolCallLifecycle } from './updates/toolCalls/createAcpToolCallLifecycle';
import { readPositiveIntEnv } from '@/utils/readPositiveIntEnv';
import { createEventShapeLoggerForLog } from '@/diagnostics/eventShapeForLog';
import type { AcpFailedTurnContinuationDecider, AcpTurnOutcome } from './backend/turn/_types';
import type { AcpProviderTurnSource, AcpProviderTurnSourceFactory, AcpProviderTurnSink } from './backend/turn/providerTurns';
import { mapStopReasonToAcpTurnOutcome, readPromptStopReason } from './backend/turn/acpTurnCompletion';
import { abortPendingAcpPermissionRequests, type AcpPendingPermissionAbortOptions } from './backend/permissions/acpPermissionFinalization';
import { SessionControlApplyError } from '@/agent/runtime/sessionControlApplyError';
import { buildAcpPromptContentBlocks } from './prompt/buildAcpPromptContentBlocks';
import { buildAcpFormElicitationRegistration } from './elicitation/acpFormElicitation';
import type {
  InFlightSteerDeliveryIdentity,
  InFlightSteerPromptOptions,
} from '@/agent/runtime/permission/bindPermissionModeQueue';
import {
  createAcpClientConnection,
  type AcpClientConnection,
} from './connection/createAcpClientConnection';
import { isAcpRequestError, loadAcpSdk, requireLoadedAcpSdk } from './connection/acpSdk';
import { resolveFilesystemTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import type {
  AcpClientConnectionHandlers,
  AcpExtensionHandlerContext,
  AcpExtensionRegistration,
} from './connection/types';
import {
  buildUnknownAcpSessionUpdateDiagnostic,
  classifyAcpSessionUpdateDisposition,
} from './connection/sdkContractDisposition';
import type { PermissionResult } from '@/agent/permissions/permissionResult';
import type { PermissionMode } from '@/api/types';
import { ProviderProcessExitError } from '@/agent/runtime/session/errors/ProviderProcessExitError';
import { markAgentNativeSessionMissing } from '@/session/agentTransition/agentNativeSessionMissing';
import { AcpPlanProjection, type NormalizedAcpPlanSnapshot } from './plans';

function makeAbortError(message: string): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAcpJsonRpcRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object' || Array.isArray(error)) return false;
  const record = error as Record<string, unknown>;
  return typeof record.code === 'number' && Number.isFinite(record.code) && typeof record.message === 'string';
}

async function applyAcpSessionControl<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isAcpJsonRpcRejection(error)) throw SessionControlApplyError.definitive(error);
    throw error;
  }
}

export type AcpPromptSubmissionPhase =
  | 'rejected_before_effect'
  | 'effect_may_have_occurred';

export class AcpPromptSubmissionPhaseError extends Error {
  readonly phase: AcpPromptSubmissionPhase;
  override readonly cause: unknown;

  constructor(phase: AcpPromptSubmissionPhase, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'AcpPromptSubmissionPhaseError';
    this.phase = phase;
    this.cause = cause;
  }
}

type AcpPromptExactFinalResponseEvidence = Readonly<{
  kind: 'exact_final_response';
  response: PromptResponse;
}>;

export type AcpPromptFinalResponseEvidence =
  | AcpPromptExactFinalResponseEvidence
  | Readonly<{
      kind: 'accepted_without_exact_final_response';
    }>;

export type AcpPromptSubmissionOptions = Readonly<{
  metadata?: unknown;
  /** Identifies an input in Happier Pending. This is separate from provider-visible metadata. */
  hostInputLocalId?: string;
}>;

export type AcpPromptSubmissionEvidence =
  | AcpPromptFinalResponseEvidence
  | Readonly<{ kind: 'terminal_handoff' }>
  | Readonly<{
      kind: 'effect_may_have_occurred';
      finalResponseEvidence: Promise<AcpPromptFinalResponseEvidence>;
    }>;

function toAcpPromptSubmissionPhaseError(
  phase: AcpPromptSubmissionPhase,
  error: unknown,
): AcpPromptSubmissionPhaseError {
  if (error instanceof AcpPromptSubmissionPhaseError) return error;
  return new AcpPromptSubmissionPhaseError(phase, error);
}

function resolveAcpPlanTurnId(turnGeneration: unknown): string {
  return `turn:${typeof turnGeneration === 'number' && Number.isInteger(turnGeneration) && turnGeneration >= 0
    ? turnGeneration
    : 0}`;
}

const DEFAULT_POST_PROMPT_NO_UPDATES_TIMEOUT_MS: number | null = null;
const DEFAULT_PROMPT_LIVENESS_TIMEOUT_MS: number | null = null;
const PROMPT_CANCEL_SETTLEMENT_TIMEOUT_MS = 5_000;

// Reuse the established disposal budget for every graceful native teardown.
const GRACEFUL_TEARDOWN_BOUND_MS = 2_000;

/** Apply the native teardown budget, preserve operation failures, and clear the losing deadline timer. */
async function withGracefulTeardownBound(call: Promise<unknown>): Promise<'settled' | 'timed_out'> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      call.then(() => 'settled' as const),
      new Promise<'timed_out'>(resolve => {
        timer = setTimeout(() => resolve('timed_out'), GRACEFUL_TEARDOWN_BOUND_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const DEFAULT_POST_TOOL_CALL_IDLE_TIMEOUT_MS = 1_000;
const DEFAULT_IDLE_WITHOUT_ASSISTANT_MESSAGE_TIMEOUT_MS = 0;

function resolvePostPromptNoUpdatesTimeoutMs(transport: TransportHandler): number | null {
  const transportValue = transport.getPostPromptNoUpdatesTimeoutMs?.();
  if (transportValue === null) return null;
  if (typeof transportValue === 'number' && Number.isFinite(transportValue) && transportValue > 0) {
    return Math.trunc(transportValue);
  }

  const envValue =
    readPositiveIntEnv('HAPPIER_ACP_POST_PROMPT_NO_UPDATES_TIMEOUT_MS') ??
    readPositiveIntEnv('HAPPY_ACP_POST_PROMPT_NO_UPDATES_TIMEOUT_MS');
  if (envValue != null) return envValue;

  return DEFAULT_POST_PROMPT_NO_UPDATES_TIMEOUT_MS;
}

function resolvePromptLivenessTimeoutMs(transport: TransportHandler): number | null {
  const transportValue = transport.getPromptLivenessTimeoutMs?.();
  if (transportValue === null) return null;
  if (typeof transportValue === 'number' && Number.isFinite(transportValue) && transportValue > 0) {
    return Math.trunc(transportValue);
  }

  const envValue =
    readPositiveIntEnv('HAPPIER_ACP_PROMPT_LIVENESS_TIMEOUT_MS') ??
    readPositiveIntEnv('HAPPY_ACP_PROMPT_LIVENESS_TIMEOUT_MS');
  if (envValue != null) return envValue;

  return DEFAULT_PROMPT_LIVENESS_TIMEOUT_MS;
}

function resolvePostToolCallIdleTimeoutMs(transport: TransportHandler): number {
  const transportValue = transport.getPostToolCallIdleTimeoutMs?.();
  if (typeof transportValue === 'number' && Number.isFinite(transportValue) && transportValue > 0) {
    return Math.trunc(transportValue);
  }

  const envValue =
    readPositiveIntEnv('HAPPIER_ACP_POST_TOOL_IDLE_TIMEOUT_MS') ??
    readPositiveIntEnv('HAPPY_ACP_POST_TOOL_IDLE_TIMEOUT_MS');
  if (envValue != null) return envValue;

  return DEFAULT_POST_TOOL_CALL_IDLE_TIMEOUT_MS;
}

function resolveIdleWithoutAssistantMessageTimeoutMs(transport: TransportHandler): number {
  const transportValue = transport.getIdleWithoutAssistantMessageTimeoutMs?.();
  if (typeof transportValue === 'number' && Number.isFinite(transportValue) && transportValue > 0) {
    return Math.trunc(transportValue);
  }

  const envValue =
    readPositiveIntEnv('HAPPIER_ACP_IDLE_WITHOUT_ASSISTANT_MESSAGE_TIMEOUT_MS') ??
    readPositiveIntEnv('HAPPY_ACP_IDLE_WITHOUT_ASSISTANT_MESSAGE_TIMEOUT_MS');
  if (envValue != null) return envValue;

  return DEFAULT_IDLE_WITHOUT_ASSISTANT_MESSAGE_TIMEOUT_MS;
}

/**
 * Retry configuration for ACP operations
 */
const RETRY_CONFIG = {
  /** Maximum number of retry attempts for init/newSession */
  maxAttempts: 3,
  /** Base delay between retries in ms */
  baseDelayMs: 1000,
  /** Maximum delay between retries in ms */
  maxDelayMs: 5000,
} as const;

class AcpStartupTimeoutError extends Error {
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'AcpStartupTimeoutError';
  }
}

/**
 * Extended RequestPermissionRequest with additional fields that may be present
 */
type ExtendedRequestPermissionRequest = RequestPermissionRequest & {
  toolCall?: {
    toolCallId?: string;
    id?: string;
    kind?: string;
    toolName?: string;
    rawInput?: Record<string, unknown>;
    input?: Record<string, unknown>;
    arguments?: Record<string, unknown>;
    content?: Record<string, unknown>;
  };
  kind?: string;
  rawInput?: Record<string, unknown>;
  input?: Record<string, unknown>;
  arguments?: Record<string, unknown>;
  content?: Record<string, unknown>;
  options?: Array<{
    optionId?: string;
    name?: string;
    kind?: string;
  }>;
};

// SessionNotification payload shape differs across ACP SDK versions (some use `update`, some use `updates[]`).
// We normalize dynamically in `handleSessionUpdate` and avoid relying on the SDK type here.

export type SessionConfigOptionValueId = string | number | boolean | null;

export type SessionConfigOption = Readonly<{
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: string;
  currentValue: SessionConfigOptionValueId;
  options?: ReadonlyArray<Readonly<{ value: SessionConfigOptionValueId; name: string; description?: string }>>;
}>;

const EXPLICIT_PROVIDER_PERMISSION_CONTEXT = { permissionMode: 'default', requiresExplicitDecision: true } as const;

export type AcpPermissionCallContext = Readonly<{
  permissionMode?: PermissionMode;
  requiresExplicitDecision?: boolean;
  /**
   * The user's own prompt turn: its requests, pending ones included, answer to the session's permission mode as the
   * user changes it. Work that outlives the turn keeps the policy it was admitted under instead.
   */
  followsSessionPolicy?: boolean;
}>;

/** Policies that may own the same provider request: identical admitted policies stand, anything else needs an explicit decision. */
function mergeAdmittedPermissionContexts(
  first: AcpPermissionCallContext | undefined,
  second: AcpPermissionCallContext | undefined,
): AcpPermissionCallContext {
  if (!first || !second || first.requiresExplicitDecision || second.requiresExplicitDecision) return EXPLICIT_PROVIDER_PERMISSION_CONTEXT;
  return first.permissionMode === second.permissionMode ? first : EXPLICIT_PROVIDER_PERMISSION_CONTEXT;
}

/**
 * Permission handler interface for ACP backends
 */
export interface AcpPermissionHandler {
  /**
   * Best-effort synchronous preview used to suppress UI/mobile permission prompts for
   * requests the handler can auto-approve immediately.
   */
  getImmediateDecision?(
    toolCallId: string,
    toolName: string,
    input: unknown,
    context?: AcpPermissionCallContext,
  ): Pick<PermissionResult, 'decision'> | null;

  /**
   * Handle a tool permission request
   * @param toolCallId - The unique ID of the tool call
   * @param toolName - The name of the tool being called
   * @param input - The input parameters for the tool
   * @returns Promise resolving to permission result with decision
   */
  handleToolCall(
    toolCallId: string,
    toolName: string,
    input: unknown,
    context?: AcpPermissionCallContext,
  ): Promise<PermissionResult>;

  /**
   * Finalize one provider-owned prompt that can no longer accept a response.
   * Neighboring permission requests remain pending.
   */
  cancelPendingRequest?(requestId: string, reason: string): boolean;

  /**
   * Abort any ACP permission requests still waiting on user/provider state.
   *
   * This is intentionally event-driven from turn finalization/cancellation, not timer-based.
   */
  abortPendingRequestsAndFlush?(reason: string, options?: AcpPendingPermissionAbortOptions): Promise<void>;

  /** Keep one pending request through the end of its turn because the provider keeps waiting on it. */
  retainPendingRequestPastTurn?(requestId: string): boolean;
}

export type SessionMode = {
  id: string;
  name: string;
  description?: string;
};

export type AcpExtensionHandlers = ReadonlyArray<AcpExtensionRegistration>;
export type { AcpExtensionHandlerContext } from './connection/types';

export type SessionModeState = {
  currentModeId: string;
  availableModes: SessionMode[];
};

export type SessionModel = {
  id: string;
  name: string;
  description?: string;
  contextWindowTokens?: number;
  modelOptions?: SessionConfigOption[];
};

export type SessionModelState = {
  currentModelId: string;
  availableModels: SessionModel[];
};

export type AcpSessionModelAdapter = Readonly<{
  projectModelId?: (params: Readonly<{
    modelId: string;
    modelState: Readonly<SessionModelState> | null;
  }>) => string;
  projectModel?: (params: Readonly<{
    rawModel: Readonly<Record<string, unknown>>;
    normalizedModel: Readonly<SessionModel>;
  }>) => Readonly<SessionModel>;
  projectModelOptions?: (params: Readonly<{
    rawModel: Readonly<Record<string, unknown>>;
    normalizedModelOptions: ReadonlyArray<SessionConfigOption>;
  }>) => ReadonlyArray<SessionConfigOption>;
  projectModelState?: (params: Readonly<{
    normalizedModelState: Readonly<SessionModelState>;
  }>) => Readonly<SessionModelState>;
  deriveModelStateFromConfigOptions?: (params: Readonly<{
    configOptions: ReadonlyArray<SessionConfigOption>;
  }>) => Readonly<SessionModelState> | null;
  resolveModelUpdate?: (params: Readonly<{
    modelId: string;
    modelState: Readonly<SessionModelState> | null;
  }>) => Readonly<{
    modelId: string;
    requestMeta?: Readonly<Record<string, unknown>>;
  }> | undefined;
  resolveConfigOptionModelUpdate?: (params: Readonly<{
    configId: string;
    value: SessionConfigOptionValueId;
    modelState: Readonly<SessionModelState> | null;
  }>) => Readonly<{
    modelId: string;
    requestMeta?: Readonly<Record<string, unknown>>;
  }> | undefined;
}>;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isPromptTurnSessionUpdateType(sessionUpdateType: string | undefined): boolean {
  return sessionUpdateType === 'user_message_chunk'
    || sessionUpdateType === 'agent_message_chunk'
    || sessionUpdateType === 'agent_thought_chunk'
    || sessionUpdateType === 'tool_call'
    || sessionUpdateType === 'tool_call_update'
    || sessionUpdateType === 'plan';
}

function getString(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  return typeof value === 'string' ? value : null;
}

function normalizeConfigOptionValueId(value: unknown): string | boolean | null {
  return readSessionControlValueId(value);
}

function readNonNegativeFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readAcpUsageTokens(record: Record<string, unknown>): Record<string, number> | undefined {
  const camelInput = readNonNegativeFiniteNumber(record.inputTokens);
  const camelOutput = readNonNegativeFiniteNumber(record.outputTokens);
  const input = readNonNegativeFiniteNumber(record.input_tokens) ?? camelInput
    ?? readNonNegativeFiniteNumber(record.prompt_tokens) ?? readNonNegativeFiniteNumber(record.promptTokens);
  const output = readNonNegativeFiniteNumber(record.output_tokens) ?? camelOutput
    ?? readNonNegativeFiniteNumber(record.completion_tokens) ?? readNonNegativeFiniteNumber(record.completionTokens);
  const thought = readNonNegativeFiniteNumber(record.thought_tokens)
    ?? readNonNegativeFiniteNumber(record.thoughtTokens) ?? readNonNegativeFiniteNumber(record.reasoningTokens);
  const cacheRead = readNonNegativeFiniteNumber(record.cached_read_tokens)
    ?? readNonNegativeFiniteNumber(record.cachedReadTokens)
    ?? readNonNegativeFiniteNumber(record.cache_read_input_tokens)
    ?? readNonNegativeFiniteNumber(record.cache_read_tokens) ?? readNonNegativeFiniteNumber(record.cacheReadTokens);
  const cacheWrite = readNonNegativeFiniteNumber(record.cached_write_tokens)
    ?? readNonNegativeFiniteNumber(record.cachedWriteTokens)
    ?? readNonNegativeFiniteNumber(record.cache_creation_input_tokens)
    ?? readNonNegativeFiniteNumber(record.cache_creation_tokens)
    ?? readNonNegativeFiniteNumber(record.cacheCreationTokens) ?? readNonNegativeFiniteNumber(record.cacheWriteTokens);
  const reportedTotal = readNonNegativeFiniteNumber(record.total_tokens) ?? readNonNegativeFiniteNumber(record.totalTokens);
  if (reportedTotal === null && input === null && output === null
    && thought === null && cacheRead === null && cacheWrite === null) return undefined;

  // CamelCase input/output counters include cache/reasoning details (fx 0.0.14,
  // responses_protocol.zig); preserve the legacy snake_case additive fallback.
  const details = camelInput !== null || camelOutput !== null
    ? 0
    : (cacheRead ?? 0) + (cacheWrite ?? 0) + (thought ?? 0);
  const tokens: Record<string, number> = { total: reportedTotal ?? (input ?? 0) + (output ?? 0) + details };
  if (input !== null) tokens.input = input;
  if (output !== null) tokens.output = output;
  if (cacheRead !== null) tokens.cache_read = cacheRead;
  if (cacheWrite !== null) tokens.cache_creation = cacheWrite;
  if (thought !== null) tokens.thought = thought;
  return tokens;
}

function readAcpUsageCost(record: Record<string, unknown>): Record<string, number> | undefined {
  const nested = record.cost && typeof record.cost === 'object' && !Array.isArray(record.cost)
    ? record.cost as Record<string, unknown>
    : null;
  const nestedCurrency = typeof nested?.currency === 'string' ? nested.currency.trim().toLowerCase() : null;
  const nestedAmount =
    !nested || (nestedCurrency !== null && nestedCurrency !== 'usd')
      ? null
      : readNonNegativeFiniteNumber(nested.amount);
  const total =
    readNonNegativeFiniteNumber(record.cost_usd) ??
    readNonNegativeFiniteNumber(record.costUsd) ??
    readNonNegativeFiniteNumber(record.total_cost_usd) ??
    readNonNegativeFiniteNumber(record.totalCostUsd) ??
    readNonNegativeFiniteNumber(record.total_cost) ??
    readNonNegativeFiniteNumber(record.totalCost) ??
    (nested
      ? readNonNegativeFiniteNumber(nested.total) ??
        readNonNegativeFiniteNumber(nested.usd) ??
        readNonNegativeFiniteNumber(nested.total_usd) ??
        readNonNegativeFiniteNumber(nested.totalUsd) ??
        nestedAmount
      : null) ??
    (typeof record.cost === 'number' ? readNonNegativeFiniteNumber(record.cost) : null);
  return total === null ? undefined : { total };
}

function normalizeSessionConfigOptions(raw: ReadonlyArray<unknown>): SessionConfigOption[] {
  const out: SessionConfigOption[] = [];

  for (const entryRaw of raw) {
    const entry = asRecord(entryRaw);
    if (!entry) continue;

    const id = readNonBlankSessionControlIdentifier(entry.id);
    const name = getString(entry, 'name');
    const type = getString(entry, 'type');
    if (!id || !name || !type) continue;

    const currentValue = normalizeConfigOptionValueId((entry as any).currentValue);
    if (currentValue === null) continue;

    const description = getString(entry, 'description');
    const category = getString(entry, 'category');
    const optionsCandidate = (entry as any).options;
    const optionsRaw = Array.isArray(optionsCandidate) ? optionsCandidate : null;

    const options = normalizeAcpConfigOptionChoices(optionsRaw, normalizeConfigOptionValueId);

    out.push({
      id,
      name,
      type,
      currentValue,
      ...(description ? { description } : {}),
      ...(category ? { category } : {}),
      ...(options.length > 0 || optionsRaw?.length === 0 ? { options } : {}),
    });
  }

  return out;
}

function isTruthyEnv(value: string | undefined): boolean {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

export function isAcpFsEnabled(): boolean {
  // Default ON: ACP agents that support the `fs` capability route text reads/writes through
  // Happier, so writes pass through the session permission policy with their path visible.
  // This is not a sandbox: the agent keeps its own shell and local I/O as the same OS user.
  const raw = process.env.HAPPIER_ACP_FS;
  if (raw === undefined) return true;
  return isTruthyEnv(raw);
}

export function buildInitializeRequest(params: {
  clientName: string;
  clientVersion: string;
  planUpdates?: boolean;
  initializeMeta?: Record<string, unknown>;
  initializeClientCapabilitiesMeta?: Record<string, unknown>;
  formElicitation?: boolean;
}): InitializeRequest {
  const fsEnabled = isAcpFsEnabled();
  const initializeMeta =
    params.initializeMeta && Object.keys(params.initializeMeta).length > 0
      ? params.initializeMeta
      : null;
  const initializeClientCapabilitiesMeta =
    params.initializeClientCapabilitiesMeta && Object.keys(params.initializeClientCapabilitiesMeta).length > 0
      ? params.initializeClientCapabilitiesMeta
      : null;
  return {
    protocolVersion: 1,
    ...(initializeMeta ? { _meta: initializeMeta } : {}),
    clientCapabilities: {
      ...(initializeClientCapabilitiesMeta ? { _meta: initializeClientCapabilitiesMeta } : {}),
      ...(params.planUpdates ? { plan: {} } : {}),
      ...(params.formElicitation ? { elicitation: { form: {} } } : {}),
      fs: {
        readTextFile: fsEnabled,
        writeTextFile: fsEnabled,
      },
    },
    clientInfo: {
      name: params.clientName,
      version: params.clientVersion,
    },
  };
}

/**
 * ACP has no permission-denied code; implementation-specific codes must sit outside the
 * JSON-RPC/ACP reserved ranges, so a denied write uses this one with a readable message.
 */
export const ACP_FS_WRITE_DENIED_ERROR_CODE = 403;

/**
 * Serve ACP client filesystem calls as the session's OS user — the same reach the agent's own
 * tools have — gating writes through the session permission policy and rechecking captured
 * turn authority after I/O. Failures carry the path and cause in the JSON-RPC message.
 */
export function createAcpClientFsMethods(params: {
  cwd: string;
  permissionHandler?: AcpPermissionHandler;
  getPermissionContext?: () => AcpPermissionCallContext | undefined;
  captureRequestGuard?: (sessionId: string) => (() => void) | undefined;
}): Required<Pick<AcpClientConnectionHandlers, 'readTextFile' | 'writeTextFile'>> {
  const resolveRequestPath = (path: unknown): string => {
    const resolved = resolveFilesystemTargetPath({ targetPath: path, defaultDirectory: resolve(params.cwd) });
    if (!resolved.valid) throw requireLoadedAcpSdk().RequestError.invalidParams({ path }, resolved.error);
    return resolved.resolvedPath;
  };

  const toAcpFsError = (error: unknown, path: string): unknown => {
    const sdk = requireLoadedAcpSdk();
    if (error instanceof sdk.RequestError) return error;
    const errno = (error as NodeJS.ErrnoException | undefined)?.code;
    if (errno === 'ENOENT') return sdk.RequestError.resourceNotFound(path);
    const message = error instanceof Error ? error.message : String(error);
    return sdk.RequestError.internalError({ path, ...(errno ? { errno } : {}) }, message);
  };

  const readTextFile: NonNullable<AcpClientConnectionHandlers['readTextFile']> = async (req) => {
    const assertRequestCurrent = params.captureRequestGuard?.(req.sessionId);
    const targetPath = resolveRequestPath(req.path);
    assertRequestCurrent?.();
    const full = await fs.readFile(targetPath, 'utf8').catch((error: unknown) => {
      throw toAcpFsError(error, targetPath);
    });
    assertRequestCurrent?.();
    const line = typeof req.line === 'number' ? req.line : null;
    const limit = typeof req.limit === 'number' ? req.limit : null;

    if (line === null && limit === null) {
      return { content: full };
    }

    const lines = full.split('\n');
    const startIdx = Math.max(0, (line ?? 1) - 1);
    const endIdx = limit === null ? lines.length : startIdx + Math.max(0, limit);
    const slice = lines.slice(startIdx, endIdx);
    // Preserve behavior similar to "read lines": remove trailing empty line if caused by final newline.
    if (slice.length > 0 && slice[slice.length - 1] === '') slice.pop();
    return { content: slice.join('\n') };
  };

  const writeTextFile: NonNullable<AcpClientConnectionHandlers['writeTextFile']> = async (req) => {
    const assertRequestCurrent = params.captureRequestGuard?.(req.sessionId);
    const permissionContext = params.getPermissionContext?.();
    const targetPath = resolveRequestPath(req.path);
    assertRequestCurrent?.();
    const reqRecord = asRecord(req) ?? {};
    const meta = asRecord(reqRecord._meta) ?? {};
    const toolCallId = typeof meta.toolCallId === 'string' ? meta.toolCallId : `acp-fs-write:${randomUUID()}`;

    if (permissionContext?.requiresExplicitDecision && !params.permissionHandler) {
      throw new (requireLoadedAcpSdk().RequestError)(
        ACP_FS_WRITE_DENIED_ERROR_CODE,
        `Permission denied: writing ${targetPath} requires approval`,
        { path: targetPath, toolCallId },
      );
    }

    if (params.permissionHandler) {
      const result = await params.permissionHandler.handleToolCall(toolCallId, 'writeTextFile', {
        path: targetPath,
        bytes: Buffer.byteLength(req.content, 'utf8'),
      }, permissionContext);

      const approved =
        result.decision === 'approved' ||
        result.decision === 'approved_for_session' ||
        result.decision === 'approved_execpolicy_amendment';

      if (!approved) {
        throw new (requireLoadedAcpSdk().RequestError)(
          ACP_FS_WRITE_DENIED_ERROR_CODE,
          `Permission denied: writing ${targetPath} was not approved`,
          { path: targetPath, toolCallId },
        );
      }
    }

    assertRequestCurrent?.();
    const rethrowAsAcpFsError = (error: unknown): never => {
      throw toAcpFsError(error, targetPath);
    };
    await fs.mkdir(dirname(targetPath), { recursive: true }).catch(rethrowAsAcpFsError);
    assertRequestCurrent?.();
    await fs.writeFile(targetPath, req.content, 'utf8').catch(rethrowAsAcpFsError);
    return {};
  };

  return { readTextFile, writeTextFile };
}

/**
 * Configuration for AcpBackend
 */
export interface AcpBackendOptions {
  /** Agent name for identification */
  agentName: string;

  /** Working directory for the agent */
  cwd: string;

  /** Command to spawn when the provider does not supply one at launch. */
  command?: string;

  /** Arguments for the agent command */
  args?: string[];

  /** Environment variables to pass to the agent */
  env?: NodeJS.ProcessEnv;

  /**
   * Provider-owned, process-scoped launch materialization performed immediately before spawn.
   * `loadSessionId` names the provider session the process is spawned to load, if any.
   */
  prepareProcessLaunch?: (context: Readonly<{ loadSessionId: string | null }>) => Promise<Readonly<{
    command?: string;
    args?: readonly string[];
    env?: NodeJS.ProcessEnv;
    unsetEnv?: readonly string[];
    providerTurnSource?: AcpProviderTurnSourceFactory;
    /** Some providers accept unknown ids in session/load and silently open empty history. */
    requireListedSessionOnLoad?: boolean;
    /**
     * Reopen with `session/resume` (no history replay) when the agent advertises it. Opt-in per provider:
     * an agent may advertise resume yet set up the reopened session differently from `session/load`.
     */
    preferSessionResume?: boolean;
    /** Provider-owned admission of the initialized agent; throwing stops startup before any session request. */
    admitInitializedAgent?: (agent: Readonly<{ version: string | null }>) => void;
    cleanup?: () => void | Promise<void>;
  }>>;

  /** Provider-owned exclusion for native spawn and initialization, never session activity. */
  withProcessStartup?: <TResult>(initialize: () => Promise<TResult>, signal: AbortSignal) => Promise<TResult>;

  /** Inherited process environment variables to remove before provider env overrides are applied */
  unsetEnv?: readonly string[];

  /** MCP servers to make available to the agent */
  mcpServers?: Record<string, McpServerConfig>;

  /** Optional permission handler for tool approval */
  permissionHandler?: AcpPermissionHandler;

  /**
   * Cancel the in-flight prompt turn when the permission handler returns `'denied'`.
   * Defaults to `true` so interactive user denials immediately stop the turn.
   * Set to `false` only for headless policy-enforced execution runs so policy denials
   * return the rejection outcome without aborting the turn. Explicit `'abort'` decisions
   * always cancel regardless of this setting.
   */
  cancelTurnOnPermissionDenied?: boolean;

  /** Transport handler for agent-specific behavior (timeouts, filtering, etc.) */
  transportHandler?: TransportHandler;

  /** Optional callback to check if prompt has change_title instruction */
  hasChangeTitleInstruction?: (prompt: string) => boolean;

  /** Optional authentication selected only after a successful ACP initialize response. */
  authentication?: AcpAuthentication;

  /** Provider-owned fixed category extracted before the shared peer strips error data. */
  isAuthenticationSetupFailure?: import('./connection/types').AcpClientConnectionOptions['isAuthenticationSetupFailure'];

  /** Optional ACP initialize _meta payload for provider-specific extension negotiation. */
  initializeMeta?: Record<string, unknown>;

  /** Optional ACP clientCapabilities._meta payload for provider-specific extension negotiation. */
  initializeClientCapabilitiesMeta?: Record<string, unknown>;

  /** Provider-owned handlers for non-standard ACP extension requests/notifications. */
  extensionHandlers?: AcpExtensionHandlers;

  /**
   * Advertise ACP form elicitation and answer `elicitation/create` through the session's structured
   * question owner. Takes effect only with a `permissionHandler`, which owns those questions.
   */
  formElicitation?: boolean;

  /** Provider-owned request metadata for an exactly correlated secondary prompt-completion signal. */
  promptCompletion?: Readonly<{
    buildRequestMeta: (params: Readonly<{ correlationId: string }>) => Readonly<Record<string, unknown>>;
  }>;

  /** Provider-owned projection/application for model metadata not standardized by ACP. */
  sessionModelAdapter?: AcpSessionModelAdapter;

  /** False hides and rejects mode controls when the provider's semantics are not supported. */
  sessionModesEnabled?: boolean;
  /** Config option that repeats the approval mode. It is neither offered nor sent; the permission alone decides. */
  permissionModeConfigOptionId?: string;

  /** Restrict native modes to the negotiated workflow and permission modes supported by the adapter. */
  isSessionModeAllowed?: (modeId: string, agentVersion: string | undefined) => boolean;
  isWorkflowSessionMode?: (modeId: string) => boolean;
  resolveBuildSessionModeId?: (advertisedModes: ReadonlyArray<{ id: string }>) => string | null;

  projectPlanReview?: (request: RequestPermissionRequest) => Readonly<{
    plan?: string;
    choices: ReadonlyArray<Readonly<{ id: string; label: string; approved: boolean }>>;
  }> | null;

  /** Provider-required native mode, applied before a new, resumed, or forked session becomes usable. */
  initialSessionModeId?: string;

  /** Supplemental native evidence; ACP remains the execution and filesystem owner. */
  providerTurnSource?: AcpProviderTurnSourceFactory;
  permissionMode?: PermissionMode;
  getPermissionMode?: () => PermissionMode | null | undefined;

  /** Provider-owned in-flight steer extension. Omit to retain the ACP session/prompt contract. */
  inFlightSteer?: AcpInFlightSteerAdapter;

  /** Provider-owned projection for non-standard prompt usage fields and accounting semantics. */
  promptUsageAdapter?: AcpPromptUsageAdapter;

  /** Configured-catalog policy for session/load. Undefined retains built-in provider behavior. */
  declaredSessionLoadSupport?: boolean;
}

export type AcpSteerDeliveryIdentity = InFlightSteerDeliveryIdentity;

export type AcpInFlightSteerAdapter = Readonly<{
  method: string;
  buildParams(input: Readonly<{
    sessionId: string;
    prompt: string;
    content: readonly ContentBlock[];
    deliveryIdentity?: AcpSteerDeliveryIdentity;
  }>): unknown;
  isAccepted(response: unknown): boolean;
}>;

export type AcpPromptUsageProjection = Readonly<{
  tokens: Readonly<Record<string, number>>;
  cost?: Readonly<Record<string, number>>;
  modelId?: string;
}>;

export type AcpPromptUsageAdapter = Readonly<{
  project(input: Readonly<{
    usage: unknown;
    promptResponse: Readonly<Record<string, unknown>>;
  }>): AcpPromptUsageProjection | null;
}>;

/**
 * Session lifecycle methods the live agent advertised during `initialize`. The catalog declaration
 * only permits Happier to offer a surface; this handshake result is the runtime authority and every
 * optional session method is checked against it before dispatch.
 */
export type NegotiatedAcpSessionCapabilities = Readonly<{
  list: boolean;
  close: boolean;
  delete: boolean;
  fork: boolean;
  resume: boolean;
}>;

const NO_NEGOTIATED_ACP_SESSION_CAPABILITIES: NegotiatedAcpSessionCapabilities = Object.freeze({
  list: false,
  close: false,
  delete: false,
  fork: false,
  resume: false,
});

/** A session method the agent's own handshake did not advertise; never retried against the agent. */
export class AcpSessionCapabilityNotNegotiatedError extends Error {
  constructor(readonly agentName: string, readonly acpMethod: string) {
    super(
      `ACP agent '${agentName}' is declared to support ${acpMethod} but did not negotiate it during ACP initialize.`,
    );
    this.name = 'AcpSessionCapabilityNotNegotiatedError';
  }
}

export type AcpListedSession = Readonly<{
  /** Provider-owned opaque identifier, preserved byte-for-byte after nonblank validation. */
  sessionId: string;
  cwd: string | null;
  title: string | null;
  updatedAtMs: number | null;
}>;

export type AcpSessionListPage = Readonly<{
  sessions: readonly AcpListedSession[];
  nextCursor: string | null;
  canDelete: boolean;
}>;

function readAcpNegotiatedSessionCapabilities(agentCapabilities: unknown): NegotiatedAcpSessionCapabilities {
  const sessionCapabilities = asRecord(asRecord(agentCapabilities)?.sessionCapabilities);
  if (!sessionCapabilities) return NO_NEGOTIATED_ACP_SESSION_CAPABILITIES;
  // ACP advertises each session method as an object; omitted and null both mean unsupported.
  const advertises = (key: string): boolean => asRecord(sessionCapabilities[key]) !== null;
  return Object.freeze({
    list: advertises('list'),
    close: advertises('close'),
    delete: advertises('delete'),
    fork: advertises('fork'),
    resume: advertises('resume'),
  });
}

function readAcpListedSessionUpdatedAtMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * ACP backend using the official @agentclientprotocol/sdk
 */
/** ACP's JSON-RPC "Resource not found"; on `session/load` it means the native conversation is gone. */
const ACP_RESOURCE_NOT_FOUND_ERROR_CODE = -32002;

export class AcpBackend implements AgentBackend {
  private listeners: AgentMessageHandler[] = [];
  private readonly providerTurnEventListeners = new Set<() => void>();
  private process: ChildProcess | null = null;
  private spawnedProcessEnv: NodeJS.ProcessEnv = {};
  private spawnedProviderTurnSource?: AcpProviderTurnSourceFactory;
  private requireListedSessionOnLoad = false;
  private preferSessionResume = false;
  /** A caller is capturing the replayed history, so the session must be reopened with `session/load`. */
  private historyReplayRequested = false;
  private admitInitializedAgent: ((agent: Readonly<{ version: string | null }>) => void) | null = null;
  private processLaunchCleanup: (() => void | Promise<void>) | null = null;
  private stderrAppender: BoundedTextFileAppender | null = null;
  private readonly summarizeStderrForLogs = createAcpStderrLogSummarizer();
  private readonly recentStderrSummaries: string[] = [];
  private lastProcessExitDetail: string | null = null;
  private readonly sessionUpdateShapeLogger = createEventShapeLoggerForLog({ logger, scope: 'acp-backend' });
  private connection: AcpClientConnection | null = null;
  private acpSessionId: string | null = null;
  private negotiatedSessionCapabilities: NegotiatedAcpSessionCapabilities = NO_NEGOTIATED_ACP_SESSION_CAPABILITIES;
  private negotiatedSessionLoadSupport: boolean | null = null;
  private negotiatedAgentVersion: string | undefined;
  private negotiatedMcpCapabilities: AcpMcpCapabilities | null = null;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private replayCapture: AcpReplayCapture | null = null;
  /** Sole tool lifecycle/merge/timeout/finalization owner. */
  private readonly toolCalls: AcpToolCallTracker;
  /** Sole standard/proprietary plan replace/merge/fingerprint owner. */
  private readonly plans: AcpPlanProjection;
  private planStatePublisher: ((snapshot: NormalizedAcpPlanSnapshot) => Promise<void>) | null = null;
  private failedTurnContinuation: AcpFailedTurnContinuationDecider | null = null;
  /** Pending permission requests that need response */
  private pendingPermissions = new Map<string, (response: RequestPermissionResponse) => void>();

  /** Map from permission request ID to real tool call ID for tracking */
  private permissionToToolCallMap = new Map<string, string>();

  /** Cache last selected permission option per tool call id (handles duplicate permission prompts) */
  private lastSelectedPermissionOptionIdByToolCallId = new Map<string, string>();

  /** Track if we just sent a prompt with change_title instruction */
  private recentPromptHadChangeTitle = false;

  private sessionModeState: SessionModeState | null = null;
  private sessionModelState: SessionModelState | null = null;
  private sessionConfigOptionsState: ReadonlyArray<SessionConfigOption> | null = null;
  private sessionConfigOptionsAwaitingReadback = false;

  getSessionModeState(): SessionModeState | null {
    return this.sessionModeState;
  }

  getSessionModelState(): SessionModelState | null {
    return this.sessionModelState;
  }

  getSessionConfigOptionsState(): ReadonlyArray<SessionConfigOption> | null {
    return this.sessionConfigOptionsState;
  }

  getNegotiatedSessionLoadSupport(): boolean | null {
    return this.negotiatedSessionLoadSupport;
  }

  getLastTurnOutcome(): AcpTurnOutcome | null {
    return this.lastTurnOutcome;
  }

  async requestExtension<Response = unknown, Params = unknown>(
    method: string,
    params?: Params,
    options?: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
  ): Promise<Response> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }
    if (!this.connection) {
      throw new Error('ACP connection is not initialized');
    }
    return await this.connection.peer.requestExtension<Response, Params>(method, params, options);
  }

  /** Track tool calls count since last prompt (to identify first tool call) */
  private toolCallCountSincePrompt = 0;
  /** Timeout for emitting 'idle' status after last message chunk */
  private idleTimeout: NodeJS.Timeout | null = null;
  private providerSource: AcpProviderTurnSource | null = null;
  private sessionCancellation: Promise<void> | null = null;
  private providerSourceLifetime: AbortController | null = null;
  private readonly providerToolContexts = new Map<string, AcpPermissionCallContext>();
  /** Provider permission requests for tracked tool calls that wait on the permission handler. */
  private readonly unansweredProviderPermissions = new Map<string, { withdrawn: boolean }>();
  private readonly providerContinuations = new Map<string, AcpPermissionCallContext | null>();
  /**
   * The one policy every background command of this provider source was admitted under (since the last in-place
   * permission change), or the explicit-decision policy when they differ.
   */
  private providerBackgroundPermissionContext: AcpPermissionCallContext | null = null;
  private providerTurn: Readonly<{ generation: number; turnId: string; lifetime: AbortController }> | null = null;
  /** Whether the host has begun a turn whose prompt has not reached the agent yet. */
  private isHostTurnStartPending: () => boolean = () => false;
  private activePermissionContext: AcpPermissionCallContext | undefined;
  private turnGeneration = 0;
  private closedTurnGeneration: number | null = null;
  private pendingTurnOutcome: AcpTurnOutcome | null = null;
  private lastTurnOutcome: AcpTurnOutcome | null = null;
  private permissionFlushTurnGeneration: number | null = null;
  private extensionAbortController = new AbortController();
  /**
   * The generation whose session/prompt request has been handed to the ACP peer.
   * Prompt-turn notifications are attributable to a generation only after this boundary.
   */
  private dispatchedPromptTurnGeneration: number | null = null;
  private promptCompletionSettlement: Readonly<{
    generation: number;
    correlationId: string;
    resolve: (response: PromptResponse) => void;
    reject: (error: Error) => void;
  }> | null = null;
  /** The raw session/prompt RPC remains the ownership boundary until it settles. */
  private activePromptRpc: Readonly<{
    generation: number;
    settled: Promise<void>;
  }> | null = null;

  /** Transport handler for agent-specific behavior */
  private readonly transport: TransportHandler;

  constructor(private options: AcpBackendOptions) {
    this.transport = options.transportHandler ?? new DefaultTransport(options.agentName);
    this.plans = new AcpPlanProjection({
      publish: async (snapshot) => {
        if (!this.planStatePublisher) {
          throw new Error('ACP plan state publisher is unavailable');
        }
        await this.planStatePublisher(snapshot);
      },
    });
    this.toolCalls = createAcpToolCallLifecycle({
      transport: this.transport,
      emit: (message) => this.emit(message),
      getToolNameContext: () => ({
        recentPromptHadChangeTitle: this.recentPromptHadChangeTitle,
        toolCallCountSincePrompt: this.toolCallCountSincePrompt,
      }),
      onCallClosed: ({ callId, reason, activeSize }) => {
        logger.debug(`[AcpBackend] Tool call closed: ${callId} (${reason}); active=${activeSize}`);
        if (reason === 'terminal') this.withdrawProviderAbandonedPermission(callId);
        if ((reason === 'terminal' || reason === 'timeout') && activeSize === 0 && !this.disposed) {
          if (this.idleTimeout) {
            clearTimeout(this.idleTimeout);
            this.idleTimeout = null;
          }
          this.scheduleIdleStatusAfterToolCompletion();
        }
      },
    });
  }

  /** Revoke admission synchronously; bounded observer cleanup cannot prevent native teardown. */
  private async stopProviderTurnSource(): Promise<void> {
    const source = this.providerSource;
    this.providerSource = null;
    this.providerSourceLifetime?.abort(makeAbortError('Provider turn source closed'));
    this.providerSourceLifetime = null;
    this.providerTurn = null;
    this.activePermissionContext = undefined;
    this.providerToolContexts.clear();
    this.providerContinuations.clear();
    this.providerBackgroundPermissionContext = null;
    try {
      const outcome = await withGracefulTeardownBound(Promise.resolve().then(() => source?.dispose()));
      if (outcome === 'timed_out') {
        logger.debug('[AcpBackend] Provider source cleanup exceeded the graceful teardown bound');
      }
    } catch (error) {
      logger.debug('[AcpBackend] Provider source cleanup failed (non-fatal)', error);
    }
  }

  /** Admit only evidence read under the same source lifetime that initiated the catch-up. */
  private async catchUpProviderTurns(permissionToolCallId?: string): Promise<void> {
    const source = this.providerSource;
    const lifetime = this.providerSourceLifetime;
    if (!source) return;
    await source.catchUp({
      ...(permissionToolCallId ? { permissionToolCallId } : {}),
      foregroundActive: this.isForegroundPromptTurnActive(),
      signal: lifetime?.signal,
    });
    if (source !== this.providerSource || lifetime !== this.providerSourceLifetime || lifetime?.signal.aborted) {
      throw makeAbortError('Provider source changed during journal catch-up');
    }
  }

  private isForegroundPromptTurnActive(): boolean {
    return this.dispatchedPromptTurnGeneration === this.turnGeneration
      && this.waitingForResponse && !this.isCurrentTurnGenerationClosed();
  }

  /** Hand live updates the provider source claims to that source; replayed history and foreign sessions stay generic. */
  private withholdProviderClaimedUpdates(sessionId: unknown, updateCandidates: unknown[]): unknown[] {
    const source = this.providerSource;
    if (!source?.claimLiveUpdate || this.replayCapture || this.disposed || sessionId !== this.acpSessionId) {
      return updateCandidates;
    }
    const foregroundActive = this.isForegroundPromptTurnActive();
    const claimed: SessionUpdate[] = [];
    const unclaimed = updateCandidates.filter((candidate) => {
      if (typeof asRecord(candidate)?.sessionUpdate !== 'string'
        || !source.claimLiveUpdate?.(candidate as SessionUpdate, { foregroundActive })) return true;
      claimed.push(candidate as SessionUpdate);
      return false;
    });
    if (claimed.length === 0) return unclaimed;
    const mirrors = buildStructuredAgentMessageChunkMirrorSet(claimed);
    return mirrors.size === 0 ? unclaimed : unclaimed.filter((candidate) => {
      const update = asRecord(candidate);
      return !update || !shouldSkipLegacyMessageChunkMirror(update as SessionUpdate, mirrors);
    });
  }

  /** Reject filesystem requests outside the active admitted turn, including the cancellation/reload interval. */
  private assertClientFsRequestOwnership(sessionId: string): void {
    if (!this.spawnedProviderTurnSource) return;
    if (
      this.disposed || sessionId !== this.acpSessionId || this.sessionCancellation
      || !this.providerSource || !this.activePermissionContext
      || !this.waitingForResponse || this.isCurrentTurnGenerationClosed()
    ) {
      throw new Error('ACP filesystem request has no active turn ownership');
    }
  }

  /** Recheck originating turn authority after filesystem awaits, including cancellation and successor turns. */
  private captureClientFsRequestOwnership(sessionId: string): (() => void) | undefined {
    if (!this.spawnedProviderTurnSource) return;
    this.assertClientFsRequestOwnership(sessionId);
    const generation = this.turnGeneration;
    const lifetime = this.providerSourceLifetime;
    return () => {
      if (generation !== this.turnGeneration || lifetime !== this.providerSourceLifetime) {
        throw makeAbortError('ACP filesystem request lost its originating turn');
      }
      this.assertClientFsRequestOwnership(sessionId);
    };
  }

  /** Retain the admitted permission policy only for tool calls witnessed in the current live turn. */
  private captureProviderToolContext(toolCallId: string): void {
    if (!this.providerSourceLifetime || !this.waitingForResponse || this.isCurrentTurnGenerationClosed()
      || !this.activePermissionContext || !this.toolCalls.get(toolCallId) || this.providerToolContexts.has(toolCallId)) return;
    this.providerToolContexts.set(toolCallId, this.admittedPolicyOf(this.activePermissionContext));
  }

  /** The concrete policy a context stands for now: the user's turn answers to the session's current mode. */
  private admittedPolicyOf(context: AcpPermissionCallContext): AcpPermissionCallContext {
    return context.followsSessionPolicy ? this.currentSessionPermissionContext() : context;
  }

  /**
   * Unattributed provider work may belong to the foreground turn or to resumed background work, so it keeps
   * a policy only when both were admitted under it; any difference requires an explicit decision.
   */
  private getLivePermissionContext(): AcpPermissionCallContext | undefined {
    const background = this.providerBackgroundPermissionContext;
    const active = this.activePermissionContext?.followsSessionPolicy ? this.userTurnPermissionContext() : this.activePermissionContext;
    if (this.providerSource?.hasUnattributedWork?.() !== true || !background) return active;
    return mergeAdmittedPermissionContexts(active && this.admittedPolicyOf(active), background);
  }

  /**
   * A permission mode the user changes in the running session is a new policy boundary, as a restart was: unattributed
   * work then answers only to the background tasks still registered, under the policy each was admitted with.
   */
  rebasePermissionPolicyOnLiveWork(): void {
    let live: AcpPermissionCallContext | null = null;
    for (const context of this.providerContinuations.values()) {
      if (context) live = live ? mergeAdmittedPermissionContexts(live, context) : context;
    }
    this.providerBackgroundPermissionContext = live;
  }

  /**
   * A provider can finish a tool call without waiting for its permission answer (agents give up on an unanswered
   * subagent request). The request is withdrawn with it so its prompt, notifications and steering hold end too.
   */
  private withdrawProviderAbandonedPermission(toolCallId: string): void {
    const pending = this.unansweredProviderPermissions.get(toolCallId);
    if (!pending || pending.withdrawn) return;
    pending.withdrawn = this.options.permissionHandler?.cancelPendingRequest?.(
      toolCallId, 'The agent closed the tool call without waiting for an answer',
    ) === true;
    if (pending.withdrawn) logger.debug(`[AcpBackend] Withdrew the permission request the agent abandoned: ${toolCallId}`);
  }

  /** The user's own prompt turn follows the session's permission mode as it changes. */
  private userTurnPermissionContext(): AcpPermissionCallContext {
    return Object.freeze({ ...this.currentSessionPermissionContext(), followsSessionPolicy: true });
  }

  /** The policy the session admits new foreground work under right now. */
  private currentSessionPermissionContext(): AcpPermissionCallContext {
    return Object.freeze({
      permissionMode: this.options.getPermissionMode?.() ?? this.options.permissionMode ?? 'default',
    });
  }

  /**
   * Attach one source to the native session. Only witnessed descendants can inherit an originating policy.
   * Every callback is bound to this lifetime; source failure retires the native connection.
   */
  private async startProviderTurnSource(): Promise<void> {
    if (!this.spawnedProviderTurnSource || !this.acpSessionId) return;
    await this.stopProviderTurnSource();
    const lifetime = new AbortController();
    this.providerSourceLifetime = lifetime;
    const sessionId = this.acpSessionId;
    const current = () => !this.disposed && !lifetime.signal.aborted
      && this.providerSourceLifetime === lifetime && this.acpSessionId === sessionId;
    const source = await this.spawnedProviderTurnSource({
      sessionId, cwd: this.options.cwd, env: { ...this.spawnedProcessEnv }, signal: lifetime.signal,
      agentVersion: this.negotiatedAgentVersion,
      registerContinuation: ({ id, parentToolCallId, keepToolCallOpen }) => {
        const context = this.providerToolContexts.get(parentToolCallId);
        if (!current() || !readNonBlankOpaqueIdentifier(id) || !context || this.providerContinuations.has(id)) return false;
        // A call still waiting for its permission answer outlives the turn only together with that request.
        if (this.toolCalls.get(parentToolCallId)?.snapshot.status === 'pending' && !(
          this.unansweredProviderPermissions.has(parentToolCallId)
          && this.options.permissionHandler?.retainPendingRequestPastTurn?.(parentToolCallId) === true
        )) return false;
        this.providerContinuations.set(id, context);
        this.providerBackgroundPermissionContext = mergeAdmittedPermissionContexts(
          this.providerBackgroundPermissionContext ?? context, context,
        );
        if (keepToolCallOpen) this.toolCalls.detachFromTurn(parentToolCallId);
        return true;
      },
      releaseToolCalls: (ids) => {
        if (current()) for (const id of ids) this.providerToolContexts.delete(id);
      },
      releaseClaimedUpdates: (updates) => {
        if (!current()) return;
        for (const update of updates) {
          void this.handleSessionUpdate({ sessionId, update } as SessionNotification, undefined, { releasedByProvider: true })
            .catch((error: unknown) => logger.debug('[AcpBackend] Failed to handle a released provider update:', error));
        }
      },
      beginContinuation: ({ id, turnId }): AcpProviderTurnSink | null => {
        // Provider work resumed with no attributable task descends from this source's background work: it keeps the one
        // policy that work and the session's current policy share, and needs an explicit decision otherwise.
        const background = this.providerBackgroundPermissionContext;
        const context = id === undefined
          ? (background ? mergeAdmittedPermissionContexts(background, this.currentSessionPermissionContext()) : this.currentSessionPermissionContext())
          : this.providerContinuations.get(id);
        if (!current() || !context || !readNonBlankOpaqueIdentifier(turnId)
          || this.waitingForResponse || this.activePromptRpc || this.providerTurn || this.isHostTurnStartPending()) return null;
        if (id !== undefined) this.providerContinuations.set(id, null);
        this.beginResponseTurn(context);
        const turn = { generation: this.turnGeneration, turnId, lifetime };
        this.providerTurn = turn;
        this.emit({ type: 'status', status: 'running' });
        let pending = Promise.resolve();
        let finishing = false;
        const ownsTurn = () => current() && this.providerTurn === turn
          && this.turnGeneration === turn.generation && !this.isCurrentTurnGenerationClosed();
        const enqueue = (operation: () => Promise<void>): Promise<void> => {
          const next = pending.then(async () => { if (ownsTurn()) await operation(); });
          pending = next.catch((error: unknown) => {
            if (ownsTurn()) this.failPendingResponseWait(error instanceof Error ? error : new Error('Provider turn update failed'));
          });
          return next;
        };
        return {
          update: (update) => finishing ? Promise.resolve() : enqueue(async () => {
            await this.handleSessionUpdate({ sessionId, update } as SessionNotification, turn.generation);
          }),
          finish: (outcome) => {
            if (finishing) return pending;
            finishing = true;
            return enqueue(async () => {
              this.providerTurn = null;
              if (outcome.kind === 'failed') {
                this.failPendingResponseWait(outcome.error);
                this.emit({ type: 'status', status: 'error', detail: outcome.error.message, error: outcome.error });
              } else {
                this.finalizeTurnOutcome(outcome);
              }
            });
          },
        };
      },
      fail: (error) => {
        if (!current()) return;
        this.failPendingResponseWait(error);
        this.emit({ type: 'status', status: 'error', detail: error.message, error });
        void this.cleanupInitializedProcessConnection({ graceMs: 250 });
      },
    });
    if (!current()) { await source.dispose(); return; }
    this.providerSource = source;
  }

  /** The provider source's own record of the model that ran; a failed read leaves usage without a model. */
  private readProviderExecutedModelId(): string | null {
    try {
      return readNonBlankOpaqueIdentifier(this.providerSource?.readExecutedModelId?.()) ?? null;
    } catch (error) {
      logger.debug('[AcpBackend] Provider could not name the executed model', error);
      return null;
    }
  }

  /** Start a new response generation with its admitted policy, retiring timers and settlement state from the prior turn. */
  private beginResponseTurn(permissionContext?: AcpPermissionCallContext): void {
    this.turnGeneration++;
    this.closedTurnGeneration = null;
    this.deferredPromptTurnOutcome = null;
    this.promptCompletionSettlement = null;
    this.dispatchedPromptTurnGeneration = null;
    this.pendingTurnOutcome = null;
    this.lastTurnOutcome = null;
    this.pendingPromptResponseTurnGeneration = null;
    this.idleStatusDeferredUntilPromptResponse = false;
    this.permissionFlushTurnGeneration = null;
    this.waitingForResponse = true;
    this.responseCompletionError = null;
    this.sawSessionUpdateSincePrompt = false;
    this.sawAssistantMessageSincePrompt = false;
    this.firstSessionUpdateSincePromptResolver = null;
    this.toolCallCountSincePrompt = 0;
    this.activePermissionContext = permissionContext;
    this.clearResponseCompletionTimeout();
    this.resetExtensionAbortControllerForTurn();
    if (this.idleTimeout) { clearTimeout(this.idleTimeout); this.idleTimeout = null; }
    if (this.postPromptCompletionIdleTimeout) {
      clearTimeout(this.postPromptCompletionIdleTimeout);
      this.postPromptCompletionIdleTimeout = null;
    }
    if (this.postIdleWithoutAssistantMessageTimeout) {
      clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
      this.postIdleWithoutAssistantMessageTimeout = null;
    }
  }

  /**
   * A host turn owns the session from the moment it begins, before its prompt is sent: work the agent
   * resumes on its own meanwhile waits for that prompt (which absorbs it) instead of taking its place.
   */
  setHostTurnStartPending(isPending: () => boolean): void {
    this.isHostTurnStartPending = isPending;
  }

  /**
   * The runtime decides whether a turn the provider answered continues with one more prompt to the
   * same session (a transient provider failure after the model had already answered). The turn stays
   * open while the decision runs and while the continuation is answered, like an outstanding steer;
   * the continuation's own answer is decided again, so the decider owns the budget.
   */
  setFailedTurnContinuation(decide: AcpFailedTurnContinuationDecider): void {
    this.failedTurnContinuation = decide;
  }

  setPlanStatePublisher(
    publisher: (snapshot: NormalizedAcpPlanSnapshot) => Promise<void>,
  ): void {
    this.planStatePublisher = publisher;
  }

  onMessage(handler: AgentMessageHandler): void {
    this.listeners.push(handler);
  } 

  onProviderTurnEvent(handler: () => void): () => void {
    this.providerTurnEventListeners.add(handler);
    return () => { this.providerTurnEventListeners.delete(handler); };
  }

  /** Report activity only for the live session and admitted generation; replay and foreign events cannot wake the runtime. */
  private observeProviderTurnEvent(sessionId: unknown): void {
    if (
      this.disposed || this.replayCapture || this.acpSessionId === null || sessionId !== this.acpSessionId
      || (this.dispatchedPromptTurnGeneration !== this.turnGeneration && this.providerTurn?.generation !== this.turnGeneration)
      || this.isCurrentTurnGenerationClosed()
    ) return;
    for (const listener of this.providerTurnEventListeners) {
      try {
        listener();
      } catch (error) {
        logger.warnFile('[AcpBackend] Provider activity handler failed', error);
      }
    }
  }

  offMessage(handler: AgentMessageHandler): void {
    const index = this.listeners.indexOf(handler);
    if (index !== -1) {
      this.listeners.splice(index, 1);
    }
  }

  private emit(msg: AgentMessage): void {
    if (this.disposed) return;
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch (error) {
        logger.warn('[AcpBackend] Error in message handler:', error);
      }
    }
  }

  private recordStderrDiagnostic(summary: string): void {
    const trimmed = summary.trim();
    if (!trimmed) return;
    this.recentStderrSummaries.push(trimmed);
    while (this.recentStderrSummaries.length > 3) {
      this.recentStderrSummaries.shift();
    }
  }

  private buildStartupFailureDiagnosticSuffix(): string {
    const parts: string[] = [];
    if (this.lastProcessExitDetail) {
      parts.push(`Process exit: ${this.lastProcessExitDetail}`);
    }
    if (this.recentStderrSummaries.length > 0) {
      parts.push(`Recent ACP stderr: ${this.recentStderrSummaries.join(' | ')}`);
    }
    if (this.stderrAppender?.path) {
      parts.push(`ACP stderr artifact: ${this.stderrAppender.path}`);
    }
    return parts.length > 0 ? `. ${parts.join('. ')}` : '';
  }

  private createStartupTimeoutError(operationName: string, timeoutMs: number): Error {
    return new AcpStartupTimeoutError(
      `${operationName} timeout after ${timeoutMs}ms - ${this.transport.agentName} did not respond${this.buildStartupFailureDiagnosticSuffix()}`,
    );
  }

  private buildAcpMcpServersForSessionRequest(): NewSessionRequest['mcpServers'] {
    return Object.entries(this.options.mcpServers ?? {}).map(([name, config]): NewSessionRequest['mcpServers'][number] => {
      const remote = config[managedMcpDirectEndpoint];
      if (remote && this.negotiatedMcpCapabilities?.[remote.transport]) {
        return { name, type: remote.transport, url: remote.url, headers: [] };
      }
      return {
        name,
        command: config.command,
        args: config.args ?? [],
        env: config.env
          ? Object.entries(config.env).map(([envName, envValue]) => ({ name: envName, value: envValue }))
          : [],
      };
    });
  }

  private readMcpStartupFailure(request: NewSessionRequest, error: unknown): Readonly<{
    server: NewSessionRequest['mcpServers'][number];
    preview: string;
  }> | null {
    const preview = buildSafeProviderRejectionPreview(error);
    const errorRecord = asRecord(error);
    const message = error instanceof Error ? error.message : (errorRecord ? getString(errorRecord, 'message') : undefined) ?? '';
    if (!preview || !/\bmcp\b/iu.test(message)) return null;
    const namedServers = request.mcpServers.filter((server) => {
      const escapedName = server.name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      return new RegExp(`(?:^|[^\\p{L}\\p{N}_.-])${escapedName}(?=$|[^\\p{L}\\p{N}_.-])`, 'u').test(message);
    });
    return namedServers.length === 1 ? { server: namedServers[0], preview } : null;
  }

  private async requestSessionWithMcpRecovery<T extends NewSessionRequest | LoadSessionRequest, R>(
    request: T,
    operation: (request: T, maxAttempts: number) => Promise<R>,
  ): Promise<R> {
    try {
      return await operation(request, RETRY_CONFIG.maxAttempts);
    } catch (error) {
      const failure = this.readMcpStartupFailure(request, error);
      if (!failure) throw error;
      const { server: failedServer, preview } = failure;
      const result = await operation({
        ...request,
        mcpServers: request.mcpServers.filter((server) => server !== failedServer),
      }, 1);
      const notice = `Continued without MCP server "${redactBugReportSensitiveText(failedServer.name)}": ${preview}`;
      logger.infoFile('[AcpBackend] ' + notice);
      this.emit({ type: 'event', name: 'message', payload: { message: notice } });
      return result;
    }
  }

  /** Detach native resources before killing the child, while revoked observer cleanup proceeds independently. */
  private async cleanupInitializedProcessConnection(params: { graceMs: number }): Promise<void> {
    const sourceStopped = this.stopProviderTurnSource();
    const proc = this.process;
    const connection = this.connection;
    this.process = null;
    this.connection = null;
    this.activePromptRpc = null;
    this.outstandingSteerPrompts.clear();
    this.acpSessionId = null;
    this.negotiatedSessionCapabilities = NO_NEGOTIATED_ACP_SESSION_CAPABILITIES;
    this.negotiatedSessionLoadSupport = null;
    this.negotiatedAgentVersion = undefined;
    this.negotiatedMcpCapabilities = null;

    connection?.close();

    try {
      await this.stderrAppender?.close();
    } catch {
      // best-effort cleanup
    } finally {
      this.stderrAppender = null;
    }

    if (proc) {
      try {
        await killProcessTree(proc, { graceMs: params.graceMs });
      } catch {
        // best-effort cleanup
      }
    }

    await connection?.closed.catch(() => undefined);
    await this.cleanupPreparedProcessLaunch();
    await sourceStopped;
  }

  /** Release launch-owned resources once and forget the process environment even if their cleanup fails. */
  private async cleanupPreparedProcessLaunch(): Promise<void> {
    const cleanup = this.processLaunchCleanup;
    this.processLaunchCleanup = null;
    this.spawnedProcessEnv = {};
    this.spawnedProviderTurnSource = undefined;
    this.requireListedSessionOnLoad = false;
    this.preferSessionResume = false;
    this.admitInitializedAgent = null;
    if (!cleanup) return;
    try {
      await cleanup();
    } catch (error) {
      logger.debug('[AcpBackend] Failed to clean up prepared process launch state (non-fatal)', error);
    }
  }

  private buildSpawnEnv(launchUnsetEnv: readonly string[] = []): NodeJS.ProcessEnv {
    const env = buildEffectiveProcessEnv(process.env, this.options.env, this.options.unsetEnv);
    deleteEnvVarKeys(env, launchUnsetEnv);
    return env;
  }

  private resetExtensionAbortControllerForTurn(): void {
    if (this.extensionAbortController.signal.aborted) {
      this.extensionAbortController = new AbortController();
    }
  }

  private abortPendingExtensionHandlers(reason: string): void {
    if (!this.extensionAbortController.signal.aborted) {
      this.extensionAbortController.abort(makeAbortError(reason));
    }
  }

  private createExtensionHandlerContext(
    method: string,
    sdkSignal: AbortSignal,
    sessionId?: string | null,
  ): AcpExtensionHandlerContext {
    // Sessionless native extensions use this dedicated backend connection's
    // single bound session. Explicit foreign/malformed identities never fall back.
    this.observeProviderTurnEvent(sessionId === undefined ? this.acpSessionId : sessionId);
    return {
      method,
      sessionId: this.acpSessionId,
      signal: AbortSignal.any([sdkSignal, this.extensionAbortController.signal]),
      agentName: this.options.agentName,
      turnId: resolveAcpPlanTurnId(this.turnGeneration),
      plans: this.plans,
      toolCalls: this.toolCalls,
      ...(this.options.promptCompletion
        ? {
            promptCompletion: {
              settle: (params: Readonly<{
                correlationId: string;
                outcome:
                  | Readonly<{ kind: 'completed'; response: PromptResponse }>
                  | Readonly<{ kind: 'failed'; error: Error }>;
              }>) => this.settlePromptFromExtension(params),
            },
          }
        : {}),
    };
  }

  private async createConnectionAndInitialize(params: { operationId: string; loadSessionId?: string }): Promise<{
    initTimeout: number;
    negotiatedSessionLoadSupport: boolean;
    negotiatedSessionCapabilities: NegotiatedAcpSessionCapabilities;
  }> {
    this.resetExtensionAbortControllerForTurn();
    const initialize = async () => await this.createUnlockedConnectionAndInitialize(params);
    return this.options.withProcessStartup
      ? await this.options.withProcessStartup(initialize, this.extensionAbortController.signal)
      : await initialize();
  }

  /** Finalize the launch environment before ACP setup so the process and its journal observer share one configuration. */
  private async createUnlockedConnectionAndInitialize(params: { operationId: string; loadSessionId?: string }): Promise<{
    initTimeout: number;
    negotiatedSessionLoadSupport: boolean;
    negotiatedSessionCapabilities: NegotiatedAcpSessionCapabilities;
  }> {
    logger.debug(`[AcpBackend] Starting process + initializing connection (op=${params.operationId})`);

    if (this.process || this.connection) {
      throw new Error('ACP backend is already initialized');
    }

    this.negotiatedSessionLoadSupport = null;

    this.recentStderrSummaries.length = 0;
    this.lastProcessExitDetail = null;

    try {
      // Load before spawning so the child's startup is not raced against SDK module I/O.
      await loadAcpSdk();
      if (this.disposed) {
        throw new Error('Backend has been disposed');
      }
      const preparedLaunch = await this.options.prepareProcessLaunch?.({ loadSessionId: params.loadSessionId ?? null });
      this.processLaunchCleanup = preparedLaunch?.cleanup ?? null;
      // dispose() may have finished during the awaits above; it found no child to stop.
      if (this.disposed) {
        throw new Error('Backend has been disposed');
      }

      const command = preparedLaunch?.command ?? this.options.command;
      if (!command) throw new Error('ACP process launch did not provide a command');
      this.spawnedProviderTurnSource = preparedLaunch?.providerTurnSource ?? this.options.providerTurnSource;
      this.requireListedSessionOnLoad = preparedLaunch?.requireListedSessionOnLoad === true;
      this.preferSessionResume = preparedLaunch?.preferSessionResume === true;
      this.admitInitializedAgent = preparedLaunch?.admitInitializedAgent ?? null;
      this.spawnedProcessEnv = applyEnvVarOverrides(
        this.buildSpawnEnv(preparedLaunch?.unsetEnv),
        preparedLaunch?.env,
      );

      // Spawn the ACP agent process.
      // Use cross-spawn so Windows quoting/.cmd resolution is handled safely without joining args.
      const spec = buildAcpSpawnSpec({
        command,
        args: preparedLaunch?.args ? [...preparedLaunch.args] : (this.options.args || []),
        cwd: this.options.cwd,
        env: this.spawnedProcessEnv,
      });

	    this.process = spawn(spec.command, spec.args, spec.options);
	    const spawnedProcess = this.process;

	    if (!this.process.stdin || !this.process.stdout || !this.process.stderr) {
	      throw new Error('Failed to create stdio pipes');
	    }

	    // Best-effort stderr artifact capture for diagnostics.
	    try {
	      this.stderrAppender?.close().catch(() => {});
	      this.stderrAppender = await createSubprocessStderrAppender({
	        agentName: this.options.agentName,
	        pid: typeof this.process.pid === 'number' ? this.process.pid : null,
	        label: 'acp',
	      });
	    } catch (error) {
	      logger.debug('[AcpBackend] Failed to create stderr artifact appender (non-fatal)', error);
	      this.stderrAppender = null;
	    }

	    // Handle stderr output via transport handler
	    this.process.stderr.on('data', (data: Buffer) => {
	      const text = data.toString();
	      if (!text.trim()) return;

	      this.stderrAppender?.append(text);

	      // Build context for transport handler
	      const hasActiveInvestigation = this.transport.isInvestigationTool
	        ? this.toolCalls.activeCallIds().some(id => this.transport.isInvestigationTool!(id))
	        : false;

      const context: StderrContext = {
        activeToolCalls: new Set(this.toolCalls.activeCallIds()),
        hasActiveInvestigation,
      };

      const stderrResult = this.transport.handleStderr?.(text, context) ?? null;
      const stderrSummary = stderrResult?.suppress ? null : this.summarizeStderrForLogs(text);
      if (stderrSummary) {
        this.recordStderrDiagnostic(stderrSummary);
        logger.debug(
          hasActiveInvestigation
            ? `[AcpBackend] 🔍 Agent stderr (during investigation): ${stderrSummary}`
            : `[AcpBackend] Agent stderr: ${stderrSummary}`,
        );
      }

      // Let transport handler process stderr and optionally emit messages
      if (stderrResult?.message) {
        this.emit(stderrResult.message);
        // If the transport surfaces a fatal error via a status message, fail any pending
        // `waitForResponseComplete()` caller so we don't degrade into a generic timeout.
        if (
          stderrResult.message.type === 'status' &&
          stderrResult.message.status === 'error' &&
          this.shouldAcceptTransportCompletionFailure()
        ) {
          const detail =
            typeof stderrResult.message.detail === 'string' && stderrResult.message.detail.trim()
              ? stderrResult.message.detail
              : 'ACP transport reported an error';
          this.failPendingResponseWait(new Error(detail));
        }
      }
    });

    this.process.on('error', (err) => {
      if (this.process !== spawnedProcess) return;
      // Log to file only, not console
      logger.debug(`[AcpBackend] Process error:`, err);
      this.abortPendingExtensionHandlers('ACP process error');
      this.failPendingResponseWait(err instanceof Error ? err : new Error(String(err)));
      this.emit({ type: 'status', status: 'error', detail: err.message, error: err });
    });

	    this.process.on('exit', (code, signal) => {
	      // Cleanup detaches this process before killing it; that exit is not another provider failure.
	      if (this.process !== spawnedProcess) return;
	      this.abortPendingExtensionHandlers('ACP process exited');
	      const hasSignal = typeof signal === 'string' && signal.trim().length > 0;
	      const hasNonZeroCode = typeof code === 'number' && Number.isFinite(code) && code !== 0;
	      const hasUnknownExit = code === null && !hasSignal;

	      if (!this.disposed && (hasSignal || hasNonZeroCode || hasUnknownExit)) {
	        logger.debug(`[AcpBackend] Process exited with code ${code}, signal ${signal}`);
	        const exitError = new ProviderProcessExitError({
	          exitCode: typeof code === 'number' ? code : null,
	          signal: hasSignal ? signal : null,
	        });
	        const detail = exitError.message;
	        this.lastProcessExitDetail = detail;
	        this.failPendingResponseWait(exitError);
	        this.emit({ type: 'status', status: 'error', detail, error: exitError });
	      }

	      void this.stderrAppender?.close().catch(() => {});
	      this.stderrAppender = null;
	    });

    // Create Web Streams from Node streams
    const streams = nodeToWebStreams(
      this.process.stdin,
      this.process.stdout
    );
    const writable = streams.writable;
    const readable = streams.readable;

    const transport = this.transport;

    const droppedStdoutCapture = (() => {
      if (!isTruthyEnv(process.env.HAPPIER_ACP_CAPTURE_IO)) return null;
      const traceFile = (process.env.HAPPIER_STACK_TOOL_TRACE_FILE ?? '').toString().trim();
      const baseDir = traceFile ? dirname(traceFile) : null;
      if (!baseDir) return null;

      const maxBytesRaw = (process.env.HAPPIER_ACP_CAPTURE_DROPPED_MAX_BYTES ?? '').toString().trim();
      const maxBytes = (() => {
        const n = Number(maxBytesRaw);
        return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 2_000_000;
      })();

      try {
        const stream = createWriteStream(join(baseDir, 'acp.stdout.dropped.jsonl'), { flags: 'a' });
        let written = 0;
        stream.on('error', (error) => {
          logger.debug('[AcpBackend] Ignoring dropped-stdout capture stream error', error);
        });
        return {
          write: (entry: DroppedStdoutLine) => {
            if (written >= maxBytes) return;
            const payload = JSON.stringify({ ts: Date.now(), ...entry });
            const next = payload + '\n';
            written += Buffer.byteLength(next, 'utf8');
            try {
              stream.write(next);
            } catch {
              // ignore capture failures
            }
          },
          close: () => {
            try {
              stream.end();
            } catch {
              // ignore
            }
          },
        } as const;
      } catch (error) {
        logger.debug('[AcpBackend] Failed to set up dropped-stdout capture', error);
        return null;
      }
    })();

    const maxMultilineBytesRaw = (process.env.HAPPIER_ACP_MULTILINE_JSON_MAX_BYTES ?? '').toString().trim();
    const maxMultilineBytes = (() => {
      const n = Number(maxMultilineBytesRaw);
      return Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined;
    })();

    let filteredCount = 0;
    const filteredReadable = createAcpFilteredStdoutReadable({
      readable,
      transport,
      onDroppedLine: (entry) => {
        filteredCount++;
        droppedStdoutCapture?.write(entry);

        // Some ACP agents incorrectly emit error output to stdout (instead of stderr), which gets
        // filtered out as non-JSON and can otherwise leave the UI "stuck" with no visible failure.
        // Best-effort: classify error-like dropped stdout lines during an in-flight prompt turn and
        // surface them as status:error + a rejected waitForResponseComplete().
        if (
          this.shouldAcceptTransportCompletionFailure() &&
          (!this.responseCompletionError || this.isUserCancellationCompletionError(this.responseCompletionError)) &&
          entry.reason === 'transport_filter_null'
        ) {
          const raw = entry.line;
          const trimmed = raw.trim();
          if (trimmed) {
            const context: StderrContext = {
              activeToolCalls: new Set(this.toolCalls.activeCallIds()),
              hasActiveInvestigation: this.transport.isInvestigationTool
                ? this.toolCalls.activeCallIds().some((id) => this.transport.isInvestigationTool!(id))
                : false,
            };

            const transportResult = this.transport.handleStderr?.(raw, context);
            const transportMessage = transportResult?.message ?? null;
            if (transportMessage) {
              this.emit(transportMessage);
              if (transportMessage.type === 'status' && transportMessage.status === 'error') {
                const detailRaw =
                  typeof transportMessage.detail === 'string' && transportMessage.detail.trim()
                    ? transportMessage.detail
                    : trimmed;
                const detail = redactBugReportSensitiveText(detailRaw);
                this.failPendingResponseWait(new Error(detail));
              }
              return;
            }

            const analysisText = trimmed.length > 5000 ? trimmed.slice(0, 5000) : trimmed;
            const lower = analysisText.toLowerCase();
            const outputFailure = classifyProviderOutputFailure(analysisText);
            const looksLikeError =
              lower.startsWith('error:') ||
              lower.includes('error:') ||
              lower.includes('exception') ||
              lower.includes('traceback') ||
              lower.includes('invalid_request') ||
              lower.includes('invalid request') ||
              lower.includes('forbidden') ||
              lower.includes('permission denied') ||
              outputFailure.authenticationError ||
              outputFailure.providerStatusFailure ||
              (lower.includes('exceeds') && lower.includes('bytes') && trimmed.includes('>'));
            if (!looksLikeError) return;

            const redacted = redactBugReportSensitiveText(trimmed);
            const detail = redacted.length > 500 ? `${redacted.slice(0, 500)}…` : redacted;
            this.emit({ type: 'status', status: 'error', detail });
            this.failPendingResponseWait(new Error(detail));
          }
        }
      },
      onDone: () => {
        if (filteredCount > 0) {
          logger.debug(
            `[AcpBackend] Filtered out ${filteredCount} non-JSON/malformed lines from ${transport.agentName} stdout`,
          );
        }
        droppedStdoutCapture?.close();
      },
      maxMultilineBytes,
    });

    // Keep the response boundary at ingress. SDK notification handlers and
    // prompt settlement can both await work after these frames arrive.
    let foregroundPrompt: { id: string | number; generation: number; responded: boolean } | undefined;
    const stream = createAcpNdJsonStream(writable, filteredReadable, {
      onMessageWriting: (message) => {
        if (!this.providerSource?.foregroundUpdatesEndAtPromptResponse
          || !('method' in message) || message.method !== 'session/prompt' || !('id' in message)
          || (typeof message.id !== 'string' && typeof message.id !== 'number')
          || asRecord(message.params)?.sessionId !== this.acpSessionId
          || this.dispatchedPromptTurnGeneration !== this.turnGeneration
          || foregroundPrompt?.generation === this.turnGeneration) return;
        foregroundPrompt = { id: message.id, generation: this.turnGeneration, responded: false };
      },
      shouldReadMessage: (message) => {
        if (!foregroundPrompt || foregroundPrompt.generation !== this.turnGeneration || !asRecord(message)) return true;
        if (!('method' in message)) {
          if ('id' in message && message.id === foregroundPrompt.id) foregroundPrompt.responded = true;
          return true;
        }
        if (!foregroundPrompt.responded || !this.providerSource?.foregroundUpdatesEndAtPromptResponse
          || this.replayCapture || message.method !== 'session/update') return true;
        const params = asRecord(message.params);
        const update = asRecord(params?.update);
        const updateType = typeof update?.sessionUpdate === 'string' ? update.sessionUpdate : undefined;
        return params?.sessionId !== this.acpSessionId || !isPromptTurnSessionUpdateType(updateType);
      },
      onMessageWritten: (message) => {
        this.observeAcpTransportMessageWritten(message);
      },
    });

    // Create client handlers. The generic connection owner registers these on the public SDK app API.
    const providerClientHandlers: AcpClientConnectionHandlers = {
      sessionUpdate: async (params: SessionNotification) => {
        await this.handleSessionUpdate(params);
      },
      requestPermission: async (params: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
        const extendedParams = params as ExtendedRequestPermissionRequest;
        const requestSessionId = typeof params.sessionId === 'string' ? params.sessionId : (this.acpSessionId ?? '');
        const toolCall = extendedParams.toolCall;
        const options = extendedParams.options || [];
        const planReview = this.options.projectPlanReview?.(params);
        // ACP spec: toolCall.toolCallId is the correlation ID. Fall back to legacy fields when needed.
        const toolCallId =
          (typeof toolCall?.toolCallId === 'string' && toolCall.toolCallId.trim().length > 0)
            ? toolCall.toolCallId
            : (typeof toolCall?.id === 'string' && toolCall.id.trim().length > 0)
              ? toolCall.id
              : randomUUID();
        const permissionId = toolCallId;
        if (requestSessionId === this.acpSessionId) {
          try {
            await this.catchUpProviderTurns(toolCallId);
          } catch (error) {
            logger.warnFile('[AcpBackend] Withdrew permission without native turn evidence', error);
            return { outcome: { outcome: 'cancelled' } };
          }
        }
        const modeState = this.sessionModeState;
        const selectedBuildMode = modeState && this.options.resolveBuildSessionModeId?.(modeState.availableModes);
        // A provider with delegated approvals can still require a decision under one of its own rules.
        // Keep that reverse request explicit. Client-side effects such as fs/write_text_file keep their host policy.
        const permissionContext = planReview || (selectedBuildMode && selectedBuildMode !== this.options.initialSessionModeId)
          ? EXPLICIT_PROVIDER_PERMISSION_CONTEXT
          : this.getLivePermissionContext();
        const permissionTurnGeneration = this.turnGeneration;
        const tracksForeground = this.transport.getPermissionRequestScope?.() !== 'session';
        const hasSessionPolicy = !tracksForeground && this.options.permissionHandler !== undefined;
        const admitted = requestSessionId === this.acpSessionId && !this.disposed
          && (hasSessionPolicy || (this.waitingForResponse && !this.isCurrentTurnGenerationClosed()));
        const permissionSourceLifetime = this.providerSourceLifetime;
        const ownsCurrentTurn = () => permissionTurnGeneration === this.turnGeneration
          && this.waitingForResponse && !this.isCurrentTurnGenerationClosed();
        // A request for a call the provider source kept running past its turn stays owned by that source.
        const outlivedItsTurn = () => permissionSourceLifetime !== null
          && permissionSourceLifetime === this.providerSourceLifetime && this.providerContinuations.has(toolCallId);
        const isCurrentPermissionRequest = () => admitted && requestSessionId === this.acpSessionId
          && !this.disposed && (hasSessionPolicy || ownsCurrentTurn() || outlivedItsTurn());
        const withdrawPermissionRequest = (): RequestPermissionResponse => {
          logger.warn('[AcpBackend] Withdrew permission request without current ownership', {
            reason: requestSessionId !== this.acpSessionId ? 'session_mismatch'
              : tracksForeground ? 'inactive_turn' : 'missing_permission_handler',
          });
          return { outcome: { outcome: 'cancelled' } };
        };
        if (!isCurrentPermissionRequest() || (permissionContext?.requiresExplicitDecision && !this.options.permissionHandler)) {
          return withdrawPermissionRequest();
        }
        if (tracksForeground) {
          this.observeProviderTurnEvent(requestSessionId);
        }

        let toolNameHint = extractPermissionToolNameHint(extendedParams as PermissionRequestLike);
        const resolvedToolNameHint = resolvePermissionToolName({
          toolNameHint,
          toolCallId,
          toolCallIdToNameMap: { get: (id) => tracksForeground ? this.toolCalls.get(id)?.toolName : undefined },
        });
        const input = planReview ?? extractPermissionInputWithFallback(
          extendedParams as PermissionRequestLike,
          toolCallId,
          {
            get: (id) => {
              const rawInput = tracksForeground ? this.toolCalls.get(id)?.snapshot.rawInput : undefined;
              return rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
                ? rawInput as Record<string, unknown>
                : undefined;
            },
          },
          { toolNameHint: resolvedToolNameHint },
        );
        toolNameHint = refinePermissionToolNameWithInput(toolNameHint, input);
        let toolName = resolvePermissionToolName({
          toolNameHint,
          toolCallId,
          toolCallIdToNameMap: { get: (id) => tracksForeground ? this.toolCalls.get(id)?.toolName : undefined },
        });

        // If the agent re-prompts with the same toolCallId, reuse the previous selection when possible.
        const cachedOptionId = tracksForeground && !planReview ? this.lastSelectedPermissionOptionIdByToolCallId.get(toolCallId) : undefined;
        if (cachedOptionId && options.some((opt) => opt.optionId === cachedOptionId)) {
          logger.debug(`[AcpBackend] Duplicate permission prompt for ${toolCallId}, reusing cached optionId=${cachedOptionId}`);
          return { outcome: { outcome: 'selected', optionId: cachedOptionId } };
        }

        // If toolName is "other" or "Unknown tool", try to determine real tool name
        const context: ToolNameContext = {
          recentPromptHadChangeTitle: tracksForeground && this.recentPromptHadChangeTitle,
          toolCallCountSincePrompt: tracksForeground ? this.toolCallCountSincePrompt : 0,
        };
        toolName = planReview ? 'ExitPlanMode' : this.transport.determineToolName?.(toolName, toolCallId, input, context) ?? toolName;

        if (toolName !== (toolCall?.kind || toolCall?.toolName || extendedParams.kind || 'Unknown tool')) {
          logger.debug(`[AcpBackend] Detected tool name: ${toolName} from toolCallId: ${toolCallId}`);
        }

        // Seed tool-call identity for later tool_call_update events.
        // Some providers emit a permission prompt before (or instead of) an initial tool_call update.
        // When the subsequent tool_call_update omits kind/title, we still want stable tool names and
        // the correct renderer in the UI.
        if (tracksForeground) {
          const existingToolCall = this.toolCalls.get(toolCallId);
          const seededToolName = !planReview && existingToolCall
            && !shouldReplaceCachedPermissionToolName(existingToolCall.toolName, toolName)
            ? existingToolCall.toolName
            : toolName;
          // The agent may attach its auto-review verdict to the request itself (params `_meta`).
          const requestMeta = asRecord((params as { _meta?: unknown })._meta);
          const autoReview = requestMeta ? this.transport.readToolCallAutoReview?.(requestMeta) ?? null : null;
          this.toolCalls.observe({
            toolCallId,
            kind: seededToolName,
            status: 'pending',
            ...(typeof toolCall?.title === 'string' ? { title: toolCall.title } : {}),
            ...(Object.keys(input).length > 0 ? { rawInput: input } : {}),
            ...(autoReview ? { autoReview } : {}),
          });
          markToolCallWaitingForPermission(toolCallId, this.createHandlerContext());
          this.captureProviderToolContext(toolCallId);

          // Increment tool call counter for context tracking
          this.toolCallCountSincePrompt++;
        }

        const inputKeys = input && typeof input === 'object' && !Array.isArray(input)
          ? Object.keys(input as Record<string, unknown>)
          : [];
        logger.debug(`[AcpBackend] Permission request: tool=${toolName}, toolCallId=${toolCallId}, inputKeys=${inputKeys.join(',')}`);
        logger.debug(`[AcpBackend] Permission request params structure:`, JSON.stringify({
          hasToolCall: !!toolCall,
          toolCallToolCallId: toolCall?.toolCallId,
          toolCallKind: toolCall?.kind,
          toolCallToolName: toolCall?.toolName,
          toolCallId: toolCall?.id,
          paramsKind: extendedParams.kind,
          options: options.map((opt) => ({ optionId: opt.optionId, kind: opt.kind, name: opt.name })),
          paramsKeys: Object.keys(params),
        }, null, 2));

        const immediateDecision = planReview ? null : this.options.permissionHandler?.getImmediateDecision?.(
          toolCallId,
          toolName,
          input,
          permissionContext,
        ) ?? null;

        if (!immediateDecision) {
          // Emit permission request event for UI/mobile handling only when the handler cannot
          // auto-approve synchronously. This avoids noisy prompt flashes for shell-bridge tools.
          this.emit({
            type: 'permission-request',
            id: permissionId,
            reason: toolName,
            payload: {
              ...params,
              permissionId,
              toolCallId,
              toolName,
              input,
              options: options.map((opt) => ({
                id: opt.optionId,
                name: opt.name,
                kind: opt.kind,
              })),
            },
          });
        }

        // Use permission handler if provided, otherwise auto-approve
        if (this.options.permissionHandler) {
          const unanswered = { withdrawn: false };
          if (tracksForeground) this.unansweredProviderPermissions.set(toolCallId, unanswered);
          try {
            const result = await this.options.permissionHandler.handleToolCall(
              toolCallId,
              toolName,
              input,
              permissionContext,
            );

            if (unanswered.withdrawn) return { outcome: { outcome: 'cancelled' } };
            if (!isCurrentPermissionRequest()) return withdrawPermissionRequest();
            const isApproved = result.decision === 'approved'
              || result.decision === 'approved_for_session'
              || result.decision === 'approved_execpolicy_amendment';

            const resolvedDecision = String(result.decision);
            const outcome = (() => {
              if (planReview) {
                const choice = planReview.choices.find((candidate) => candidate.id === result.optionId && candidate.approved === isApproved);
                return choice && result.decision !== 'abort'
                  ? { outcome: 'selected' as const, optionId: choice.id }
                  : { outcome: 'cancelled' as const };
              }
              const overrideOptionId = this.transport.pickPermissionOptionId?.(
                options,
                resolvedDecision,
                { toolCallId, toolName, input },
              );
              if (overrideOptionId === null) return { outcome: 'cancelled' as const };
              if (typeof overrideOptionId === 'string' && overrideOptionId.trim().length > 0) {
                if (options.some((opt) => opt.optionId === overrideOptionId)) {
                  return { outcome: 'selected' as const, optionId: overrideOptionId };
                }
                logger.debug('[AcpBackend] Transport returned unknown permission optionId override; falling back to default mapping', {
                  toolCallId,
                  toolName,
                  optionId: overrideOptionId,
                });
              }
              return pickPermissionOutcome(options, resolvedDecision);
            })();
            if (tracksForeground && !planReview && outcome.outcome === 'selected') {
              this.lastSelectedPermissionOptionIdByToolCallId.set(toolCallId, outcome.optionId);
            } else if (tracksForeground) {
              this.lastSelectedPermissionOptionIdByToolCallId.delete(toolCallId);
            }

            await this.respondToPermission(permissionId, isApproved);
            if (!isCurrentPermissionRequest()) return withdrawPermissionRequest();

            if (!planReview && (result.decision === 'denied' || result.decision === 'abort')) {
              // When the user declines a permission prompt, abort the in-flight prompt turn so the
              // agent doesn't continue and retry tool calls. This matches our non-ACP behavior.
              //
              // Important: still return the actual permission outcome (e.g. "deny") so ACP agents
              // can distinguish an explicit rejection from a transport cancellation.
              const shouldCancelTurn = result.decision === 'abort'
                || this.options.cancelTurnOnPermissionDenied !== false;
              if (shouldCancelTurn) {
                if (tracksForeground && ownsCurrentTurn()) {
                  void this.cancel(requestSessionId).catch((error: unknown) => {
                    this.emit({ type: 'status', status: 'error', detail: error instanceof Error ? error.message : 'ACP cancellation failed', error });
                  });
                }
                return { outcome };
              }
            }

            if (tracksForeground && (planReview ? outcome.outcome === 'selected' : isApproved)) {
              markToolCallRunningAfterPermission(toolCallId, this.createHandlerContext());
            } else if (tracksForeground) {
              this.clearTrackedToolCall(toolCallId, `permission decision=${result.decision}`, {
                deferIdle: !planReview && result.decision === 'denied' && this.options.cancelTurnOnPermissionDenied === false,
              });
            }
            return { outcome };
          } catch (error) {
            if (unanswered.withdrawn) return { outcome: { outcome: 'cancelled' } };
            if (!isCurrentPermissionRequest()) return withdrawPermissionRequest();
            logger.warn('[AcpBackend] Permission handler failed', {
              errorType: error instanceof Error ? 'Error' : typeof error,
            });
            if (tracksForeground) this.clearTrackedToolCall(toolCallId, 'permission handler error');
            // Fallback to deny on error
            return { outcome: { outcome: 'cancelled' } };
          } finally {
            if (this.unansweredProviderPermissions.get(toolCallId) === unanswered) this.unansweredProviderPermissions.delete(toolCallId);
          }
        }

        // Auto-approve once if no permission handler.
        if (!isCurrentPermissionRequest()) return withdrawPermissionRequest();
        const outcome = pickPermissionOutcome(options, 'approved');
        if (tracksForeground && outcome.outcome === 'selected') {
          this.lastSelectedPermissionOptionIdByToolCallId.set(toolCallId, outcome.optionId);
        } else if (tracksForeground) {
          this.lastSelectedPermissionOptionIdByToolCallId.delete(toolCallId);
        }
        if (tracksForeground) markToolCallRunningAfterPermission(toolCallId, this.createHandlerContext());
        return { outcome };
      },
    };

    const clientHandlers: AcpClientConnectionHandlers = {
      ...providerClientHandlers,
      requestPermission: (params: RequestPermissionRequest): Promise<RequestPermissionResponse> => (
        this.awaitProviderInputAnswer(async () => await providerClientHandlers.requestPermission(params))
      ),
    };

    if (isAcpFsEnabled()) {
      const clientFs = createAcpClientFsMethods({
        cwd: this.options.cwd,
        permissionHandler: this.options.permissionHandler,
        getPermissionContext: () => this.getLivePermissionContext(),
        captureRequestGuard: sessionId => this.captureClientFsRequestOwnership(sessionId),
      });
      Object.assign(clientHandlers, {
        readTextFile: async (request: ReadTextFileRequest) => {
          if (request.sessionId === this.acpSessionId) await this.catchUpProviderTurns();
          const result = clientFs.readTextFile(request);
          this.observeProviderTurnEvent(request.sessionId);
          return result;
        },
        writeTextFile: async (request: WriteTextFileRequest) => {
          if (request.sessionId === this.acpSessionId) await this.catchUpProviderTurns();
          const result = clientFs.writeTextFile(request);
          this.observeProviderTurnEvent(request.sessionId);
          return result;
        },
      } satisfies Pick<AcpClientConnectionHandlers, 'readTextFile' | 'writeTextFile'>);
    }
    const questionHandler = this.options.formElicitation === true ? this.options.permissionHandler ?? null : null;
    const formElicitationHandler: Pick<AcpPermissionHandler, 'handleToolCall'> | null = questionHandler && {
      handleToolCall: (...args) => this.awaitProviderInputAnswer(() => questionHandler.handleToolCall(...args)),
    };
    this.connection = await createAcpClientConnection({
      name: 'happier-cli',
      transport: stream,
      isAuthenticationSetupFailure: this.options.isAuthenticationSetupFailure,
      handlers: clientHandlers,
      extensions: formElicitationHandler
        ? [...(this.options.extensionHandlers ?? []), buildAcpFormElicitationRegistration(formElicitationHandler)]
        : this.options.extensionHandlers,
      createExtensionContext: (method, sdkSignal, sessionId) => (
        this.createExtensionHandlerContext(method, sdkSignal, sessionId)
      ),
    });

    // Initialize the connection with timeout and retry
    const initRequest = buildInitializeRequest({
      clientName: 'happier-cli',
      clientVersion: packageJson.version,
      planUpdates: this.planStatePublisher !== null,
      initializeMeta: this.options.initializeMeta,
      initializeClientCapabilitiesMeta: this.options.initializeClientCapabilitiesMeta,
      formElicitation: formElicitationHandler !== null,
    });

    // Some ACP agents (notably Gemini CLI) can swallow early stdin before their ACP
    // stdio bridge is ready. Waiting briefly avoids poisoning the channel.
    const initDelay = (() => {
      const raw = this.transport.getInitDelayMs?.();
      return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
    })();
    if (initDelay > 0) {
      logger.debug(`[AcpBackend] Waiting ${initDelay}ms before initialize (${this.transport.agentName})...`);
      await delay(initDelay);
    }

    const initTimeout = this.transport.getInitTimeout();
    logger.debug(`[AcpBackend] Initializing connection (timeout: ${initTimeout}ms)...`);

    const initResponse = await withRetry(
      async () => {
        let timeoutHandle: NodeJS.Timeout | null = null;
        try {
          const result = await Promise.race([
            this.connection!.peer.initialize(initRequest).then((res) => {
              if (timeoutHandle) {
                clearTimeout(timeoutHandle);
                timeoutHandle = null;
              }
              return res;
            }),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => {
                reject(this.createStartupTimeoutError('Initialize', initTimeout));
              }, initTimeout);
            }),
          ]);
          return result;
        } finally {
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
          }
        }
      },
      {
        operationName: 'Initialize',
        maxAttempts: RETRY_CONFIG.maxAttempts,
        baseDelayMs: RETRY_CONFIG.baseDelayMs,
        maxDelayMs: RETRY_CONFIG.maxDelayMs,
      }
    );

    logger.debug(`[AcpBackend] Initialize completed`);
    const initResponseRecord = asRecord(initResponse);
    const agentInfo = asRecord(initResponseRecord?.agentInfo);
    this.negotiatedAgentVersion = agentInfo ? getString(agentInfo, 'version') ?? undefined : undefined;
    this.admitInitializedAgent?.({ version: this.negotiatedAgentVersion ?? null });
    const agentCapabilities = asRecord(initResponseRecord?.agentCapabilities);
    const negotiatedSessionLoadSupport = agentCapabilities?.loadSession === true;
    const negotiatedSessionCapabilities = readAcpNegotiatedSessionCapabilities(agentCapabilities);
    this.negotiatedSessionCapabilities = negotiatedSessionCapabilities;
    this.negotiatedSessionLoadSupport = negotiatedSessionLoadSupport;
    this.negotiatedMcpCapabilities = normalizeAcpMcpCapabilities(agentCapabilities?.mcpCapabilities);

    if (this.options.authentication) {
      const advertisedMethodIds = new Set<string>();
      const methods = (initResponse as InitializeResponse | null)?.authMethods ?? [];
      if (Array.isArray(methods)) {
        for (const method of methods) {
          const methodRecord = asRecord(method);
          const methodId = methodRecord ? getString(methodRecord, 'id')?.trim() ?? '' : '';
          if (methodId) advertisedMethodIds.add(methodId);
        }
      }
      const initRecord = asRecord(initResponse);
      const rawInitializeMeta = asRecord(initRecord?._meta);
      const selection = resolveAcpAuthenticationSelection({
        authentication: this.options.authentication,
        advertisedMethodIds,
        initializeMeta: rawInitializeMeta ? Object.freeze({ ...rawInitializeMeta }) : null,
      });
      const authenticateRequest = selection.meta
        ? { methodId: selection.methodId, _meta: selection.meta }
        : { methodId: selection.methodId };

      logger.debug(`[AcpBackend] Authenticating with methodId=${selection.methodId}...`);
      await withRetry(
        async () => {
          let timeoutHandle: NodeJS.Timeout | null = null;
          try {
            const result = await Promise.race([
              this.connection!.peer.authenticate(authenticateRequest).then((res) => {
                if (timeoutHandle) {
                  clearTimeout(timeoutHandle);
                  timeoutHandle = null;
                }
                return res;
              }),
              new Promise<never>((_, reject) => {
                timeoutHandle = setTimeout(() => {
                  reject(this.createStartupTimeoutError('Authenticate', initTimeout));
                }, initTimeout);
              }),
            ]);
            return result;
          } finally {
            if (timeoutHandle) {
              clearTimeout(timeoutHandle);
            }
          }
        },
        {
          operationName: 'Authenticate',
          maxAttempts: RETRY_CONFIG.maxAttempts,
          baseDelayMs: RETRY_CONFIG.baseDelayMs,
          maxDelayMs: RETRY_CONFIG.maxDelayMs,
        },
      );
      logger.debug(`[AcpBackend] Authenticate completed`);
    }

    return { initTimeout, negotiatedSessionLoadSupport, negotiatedSessionCapabilities };
  } catch (error) {
    logger.debug(
      '[AcpBackend] Initialization failed; cleaning up process/connection',
      createAcpRequestFailureLogRecord({ operation: 'Initialize', error }),
    );
    await this.cleanupInitializedProcessConnection({ graceMs: 250 });
    throw error;
  }
}

  /** Return a native session only after required mode and journal ownership are established; tear down partial startup on failure. */
  async startSession(initialPrompt?: string, openOptions?: Parameters<AgentBackend['startSession']>[1]): Promise<StartSessionResult> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }

    this.emit({ type: 'status', status: 'starting' });
    // Reset per-session caches
    this.lastSelectedPermissionOptionIdByToolCallId.clear();
    await this.plans.reset();
    this.toolCalls.reset();

    try {
      const { initTimeout } = await this.createConnectionAndInitialize({ operationId: randomUUID() });

      // Create a new session with retry
      const newSessionRequest: NewSessionRequest = {
        cwd: this.options.cwd,
        mcpServers: this.buildAcpMcpServersForSessionRequest(),
      };

      logger.debug(`[AcpBackend] Creating new session...`);

      const sessionResponse = await this.requestSessionWithMcpRecovery(newSessionRequest, (request, maxAttempts) => withRetry(
        async () => {
          let timeoutHandle: NodeJS.Timeout | null = null;
          try {
            const result = await Promise.race([
              this.connection!.peer.newSession(request).then((res) => {
                if (timeoutHandle) {
                  clearTimeout(timeoutHandle);
                  timeoutHandle = null;
                }
                return res;
              }),
              new Promise<never>((_, reject) => {
                timeoutHandle = setTimeout(() => {
                  reject(this.createStartupTimeoutError('New session', initTimeout));
                }, initTimeout);
              }),
            ]);
            return result;
          } finally {
            if (timeoutHandle) {
              clearTimeout(timeoutHandle);
            }
          }
        },
        {
          operationName: 'NewSession',
          maxAttempts,
          shouldRetry: (error) => this.readMcpStartupFailure(request, error) === null,
          baseDelayMs: RETRY_CONFIG.baseDelayMs,
          maxDelayMs: RETRY_CONFIG.maxDelayMs,
        }
      ));
      const sessionId = readNonBlankOpaqueIdentifier(sessionResponse.sessionId);
      if (!sessionId) {
        throw new Error('New session response did not include a session id');
      }
      this.acpSessionId = sessionId;
      logger.debug(`[AcpBackend] Session created: ${sessionId}`);

      await this.initializeSessionControls(sessionId, sessionResponse);
      await openOptions?.beforeReady?.(sessionId);

      await this.startProviderTurnSource();
      this.emitIdleStatus();

      // Send initial prompt if provided
      if (initialPrompt && !openOptions?.signal?.aborted) {
        this.sendPrompt(sessionId, initialPrompt).catch((error) => {
          // Log to file only, not console
          logger.debug('[AcpBackend] Error sending initial prompt:', error);
          this.emit({ type: 'status', status: 'error', detail: String(error), error });
        });
      }

      return { sessionId };

    } catch (error) {
      // Log to file only, not console
      logger.debug(
        '[AcpBackend] Error starting session:',
        createAcpRequestFailureLogRecord({ operation: 'StartSession', error }),
      );
      this.emit({ 
        type: 'status', 
        status: 'error', 
        detail: error instanceof Error ? error.message : String(error),
        error,
      });
      await this.cleanupInitializedProcessConnection({ graceMs: 250 });
      throw error;
    }
  }

  /** Resume the requested native session with replay capture, required mode and source ownership; never substitute a new session. */
  async loadSession(sessionId: SessionId): Promise<StartSessionResult> {
    return this.loadAcpSession(sessionId);
  }

  protected async loadAcpSession(
    sessionId: SessionId,
    finalizeLoad?: (sessionId: SessionId) => Promise<void>,
  ): Promise<StartSessionResult> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }

    const normalized = readNonBlankOpaqueIdentifier(sessionId) ?? '';
    if (!normalized) {
      throw new Error('Session ID is required');
    }
    if (this.options.declaredSessionLoadSupport === false) {
      throw new Error(`Configured ACP backend '${this.options.agentName}' does not support session/load.`);
    }

    this.emit({ type: 'status', status: 'starting' });
    // Reset per-session caches
    this.lastSelectedPermissionOptionIdByToolCallId.clear();
    await this.plans.reset();
    this.toolCalls.reset();

    try {
      const { initTimeout, negotiatedSessionLoadSupport } = await this.createConnectionAndInitialize({
        operationId: randomUUID(),
        loadSessionId: normalized,
      });
      if (this.options.declaredSessionLoadSupport === true && !negotiatedSessionLoadSupport) {
        throw new Error(
          `Configured ACP backend '${this.options.agentName}' advertises session/load in its catalog but did not negotiate loadSession during ACP initialize.`,
        );
      }

      if (this.requireListedSessionOnLoad) {
        await this.assertSessionIsListed(normalized, initTimeout);
      }

      const loadSessionRequest: LoadSessionRequest = {
        sessionId: normalized,
        cwd: this.options.cwd,
        mcpServers: this.buildAcpMcpServersForSessionRequest(),
      };

      logger.debug(`[AcpBackend] Loading session: ${normalized}`);

      const sessionResponse = await this.requestSessionWithMcpRecovery(loadSessionRequest, (request, maxAttempts) => withRetry(
        () => this.reopenSessionOnCurrentConnection(request, initTimeout),
        {
          operationName: 'LoadSession',
          maxAttempts,
          shouldRetry: (error) => this.readMcpStartupFailure(request, error) === null,
          baseDelayMs: RETRY_CONFIG.baseDelayMs,
          maxDelayMs: RETRY_CONFIG.maxDelayMs,
        }
      ));

      this.acpSessionId = normalized;
      logger.debug(`[AcpBackend] Session loaded: ${normalized}`);

      await this.initializeSessionControls(normalized, sessionResponse);

      await this.startProviderTurnSource();
      if (finalizeLoad) await finalizeLoad(normalized);
      this.emitIdleStatus();
      return { sessionId: normalized };
    } catch (error) {
      if (isAcpRequestError(error) && error.code === ACP_RESOURCE_NOT_FOUND_ERROR_CODE) markAgentNativeSessionMissing(error);
      logger.debug(
        '[AcpBackend] Error loading session:',
        createAcpRequestFailureLogRecord({ operation: 'LoadSession', error }),
      );
      this.emit({
        type: 'status',
        status: 'error',
        detail: error instanceof Error ? error.message : String(error),
        error,
      });
      await this.cleanupInitializedProcessConnection({ graceMs: 250 });
      throw error;
    }
  }

  private async assertSessionIsListed(sessionId: string, timeoutMs: number): Promise<void> {
    const connection = this.connection;
    const scan = async () => {
      let cursor: string | null = null;
      const visitedCursors = new Set<string>();
      for (;;) {
        // Do not reopen a connection if the startup deadline or disposal closed this one.
        if (!connection || connection !== this.connection) throw new Error('ACP connection closed while finding the session');
        const page = await this.listSessions({ cursor });
        if (page.sessions.some((entry) => entry.sessionId === sessionId)) return;
        cursor = page.nextCursor;
        if (!cursor) break;
        if (visitedCursors.has(cursor)) throw new Error('ACP session/list returned a repeated cursor');
        visitedCursors.add(cursor);
      }
      throw markAgentNativeSessionMissing(new Error(`Could not find the requested session in the ${this.options.agentName} runtime`));
    };
    let timeoutHandle: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        scan(),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => reject(this.createStartupTimeoutError('Find existing session', timeoutMs)), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  /**
   * Reopen an existing native session on the current connection, within the provider's startup
   * deadline (initial open and post-cancellation reopen). Happier keeps its own transcript, so a
   * provider that opts in (`preferSessionResume`) reopens with `session/resume` (no history replay)
   * when the agent advertises it; `session/load` is used otherwise and whenever a caller is capturing
   * the replayed history.
   */
  private async reopenSessionOnCurrentConnection(request: LoadSessionRequest, timeoutMs: number) {
    const connection = this.connection;
    if (!connection) throw new Error('ACP session/load requires an initialized provider connection');
    const resume = this.preferSessionResume && this.negotiatedSessionCapabilities.resume && !this.historyReplayRequested;
    let timeoutHandle: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        resume ? connection.peer.resumeSession(request) : connection.peer.loadSession(request),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => reject(this.createStartupTimeoutError('Load session', timeoutMs)), timeoutMs);
        }),
      ]);
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    }
  }

  /**
   * Open an existing session while capturing and suppressing whatever history the agent replays.
   * `historyRequired: false` lets a provider that prefers `session/resume` skip the replay entirely.
   */
  async loadSessionWithReplayCapture(
    sessionId: SessionId,
    options?: Readonly<{ historyRequired?: boolean }>,
  ): Promise<StartSessionResult & { replay: AcpReplayEvent[] }> {
    this.replayCapture = new AcpReplayCapture();
    this.historyReplayRequested = options?.historyRequired !== false;
    try {
      const result = await this.loadSession(sessionId);
      const replay = this.replayCapture.finalize();
      return { ...result, replay };
    } finally {
      this.replayCapture = null;
      this.historyReplayRequested = false;
    }
  }

  /**
   * Fork an existing session using ACP `session/fork`.
   *
   * The live handshake is the authority: an agent that did not advertise `sessionCapabilities.fork`
   * (for example a release older than the one that added it) fails with
   * `AcpSessionCapabilityNotNegotiatedError` before anything is dispatched, so callers may still
   * choose another fork route without having mutated provider state.
   */
  async forkSession(params: Readonly<{ sessionId: SessionId; cwd?: string }>): Promise<StartSessionResult> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }

    const normalized = readNonBlankOpaqueIdentifier(params.sessionId) ?? '';
    if (!normalized) {
      throw new Error('Session ID is required');
    }

    this.emit({ type: 'status', status: 'starting' });

    try {
      if (!this.connection) {
        await this.createConnectionAndInitialize({ operationId: randomUUID() });
      }
      const connection = this.connection;
      if (!connection) {
        throw new Error(`${this.transport.agentName} does not support ACP session/fork`);
      }
      if (!this.negotiatedSessionCapabilities.fork) {
        throw new AcpSessionCapabilityNotNegotiatedError(this.transport.agentName, 'session/fork');
      }

      const request: ForkSessionRequest = {
        sessionId: normalized,
        cwd: typeof params.cwd === 'string' && params.cwd.trim().length > 0 ? params.cwd.trim() : this.options.cwd,
        mcpServers: this.buildAcpMcpServersForSessionRequest(),
      };

      const response = await connection.peer.forkSession(request).catch((error) => {
        if (isAcpRequestError(error) && error.code === -32601) {
          throw new Error(`${this.transport.agentName} does not support ACP session/fork`);
        }
        throw error;
      });
      const forkedSessionId = readNonBlankOpaqueIdentifier(response?.sessionId) ?? '';
      if (!forkedSessionId) {
        throw new Error('Fork response did not include a session id');
      }

      this.acpSessionId = forkedSessionId;
      await this.initializeSessionControls(forkedSessionId, response);
      await this.startProviderTurnSource();
      this.emitIdleStatus();

      return { sessionId: forkedSessionId };
    } catch (error) {
      logger.debug(
        '[AcpBackend] Error forking session:',
        createAcpRequestFailureLogRecord({ operation: 'ForkSession', error }),
      );
      this.emit({
        type: 'status',
        status: 'error',
        detail: error instanceof Error ? error.message : String(error),
        error,
      });
      await this.cleanupInitializedProcessConnection({ graceMs: 250 });
      throw error;
    }
  }

  /**
   * List the agent's own sessions through ACP `session/list`.
   *
   * The returned identifiers are opaque provider bytes and are only valid as resume input for a new
   * Happier-owned ACP session. Listing implies nothing about takeover, following, writer safety,
   * terminal attachment, or transcript availability.
   */
  async listSessions(params: Readonly<{ cwd?: string | null; cursor?: string | null }> = {}): Promise<AcpSessionListPage> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }

    const negotiated = this.connection
      ? this.negotiatedSessionCapabilities
      : (await this.createConnectionAndInitialize({ operationId: randomUUID() })).negotiatedSessionCapabilities;
    if (!negotiated.list) {
      throw new AcpSessionCapabilityNotNegotiatedError(this.transport.agentName, 'session/list');
    }

    const cwd = typeof params.cwd === 'string' && params.cwd.trim().length > 0 ? params.cwd : null;
    const cursor = readNonBlankOpaqueIdentifier(params.cursor);
    const request: ListSessionsRequest = {
      ...(cwd ? { cwd } : {}),
      ...(cursor ? { cursor } : {}),
    };

    const response = await this.connection!.peer.listSessions(request);
    const listed = Array.isArray(response?.sessions) ? response.sessions : [];
    // `cwd` is a filter the agent may ignore (agy 1.5.25 answers every session of every folder), so
    // a session that reports another folder is dropped here. One without a folder is kept. Folders are
    // compared resolved (symlinks, home, separators, Windows case), so one folder named two ways stays.
    const requestedFolder = cwd ? await resolvePathForComparison(cwd) : null;
    const resolvedFolders = new Map<string, Promise<string | null>>();
    const isRequestedFolder = async (folder: string): Promise<boolean> => {
      let resolved = resolvedFolders.get(folder);
      if (!resolved) {
        resolved = resolvePathForComparison(folder);
        resolvedFolders.set(folder, resolved);
      }
      return await resolved === requestedFolder;
    };
    const sessions: AcpListedSession[] = [];
    for (const entry of listed) {
      const record = asRecord(entry);
      // A blank identifier cannot be resumed; surfacing it would offer a broken candidate.
      const sessionId = readNonBlankOpaqueIdentifier(record?.sessionId);
      if (!sessionId) continue;
      const title = typeof record?.title === 'string' && record.title.trim().length > 0 ? record.title : null;
      const listedCwd = typeof record?.cwd === 'string' && record.cwd.trim().length > 0 ? record.cwd : null;
      if (requestedFolder && listedCwd && !await isRequestedFolder(listedCwd)) continue;
      sessions.push({
        sessionId,
        cwd: listedCwd,
        title,
        updatedAtMs: readAcpListedSessionUpdatedAtMs(record?.updatedAt),
      });
    }

    return {
      sessions,
      nextCursor: readNonBlankOpaqueIdentifier(response?.nextCursor),
      canDelete: negotiated.delete,
    };
  }

  /** Delete one provider-owned session through ACP `session/delete`. */
  async deleteSession(params: Readonly<{ sessionId: SessionId }>): Promise<void> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }

    const sessionId = readNonBlankOpaqueIdentifier(params.sessionId);
    if (!sessionId) {
      throw new Error('Session ID is required');
    }

    const negotiated = this.connection
      ? this.negotiatedSessionCapabilities
      : (await this.createConnectionAndInitialize({ operationId: randomUUID() })).negotiatedSessionCapabilities;
    if (!negotiated.delete) {
      throw new AcpSessionCapabilityNotNegotiatedError(this.transport.agentName, 'session/delete');
    }

    await this.connection!.peer.deleteSession({ sessionId });
  }

  /**
   * Create handler context for session update processing
   */
  private createHandlerContext(): HandlerContext {
    return {
      transport: this.transport,
      toolCalls: this.toolCalls,
      turnId: resolveAcpPlanTurnId(this.turnGeneration),
      plans: this.plans,
      idleTimeout: this.idleTimeout,
      recentPromptHadChangeTitle: this.recentPromptHadChangeTitle,
      toolCallCountSincePrompt: this.toolCallCountSincePrompt,
      emit: (msg) => this.emit(msg),
      emitIdleStatus: () => this.emitIdleStatus(),
      scheduleIdleStatusAfterToolCompletion: () => this.scheduleIdleStatusAfterToolCompletion(),
      clearIdleTimeout: () => {
        if (this.idleTimeout) {
          clearTimeout(this.idleTimeout);
          this.idleTimeout = null;
        }
      },
      setIdleTimeout: (callback, ms) => this.scheduleResponseIdleTimeout(callback, ms),
    };
  }

  /** Normalize updates through the shared publishers, admitting journal output only for its captured provider generation. */
  private async handleSessionUpdate(
    params: SessionNotification,
    providerGeneration?: number,
    options?: Readonly<{ releasedByProvider?: boolean }>,
  ): Promise<void> {
    const raw = asRecord(params) ?? {};
    const updateCandidates: unknown[] = [];

    const maxUpdatesPerNotification = (() => {
      const rawMax =
        process.env.HAPPIER_ACP_MAX_UPDATES_PER_NOTIFICATION ??
        process.env.HAPPY_ACP_MAX_UPDATES_PER_NOTIFICATION ??
        '';
      const parsed = Number.parseInt(String(rawMax).trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) return Math.min(parsed, 10_000);
      return 1000;
    })();

    const pushUpdateCandidate = (value: unknown): boolean => {
      if (updateCandidates.length >= maxUpdatesPerNotification) return false;
      updateCandidates.push(value);
      return true;
    };

    if (raw.update !== undefined) {
      const updateField = raw.update;
      if (Array.isArray(updateField)) {
        for (const item of updateField) {
          if (!pushUpdateCandidate(item)) {
            logger.warn(
              `[AcpBackend] Received ${updateField.length} updates in a single notification; truncating to ${maxUpdatesPerNotification}`
            );
            break;
          }
        }
      } else {
        pushUpdateCandidate(updateField);
      }
    } else if (Array.isArray(raw.updates)) {
      for (const item of raw.updates) {
        if (!pushUpdateCandidate(item)) {
          logger.warn(
            `[AcpBackend] Received ${raw.updates.length} updates in a single notification; truncating to ${maxUpdatesPerNotification}`
          );
          break;
        }
      }
    }

    if (updateCandidates.length === 0) {
      logger.debug('[AcpBackend] Received session update without update field:', params);
      return;
    }

    const unclaimedUpdateCandidates = providerGeneration === undefined && !options?.releasedByProvider
      ? this.withholdProviderClaimedUpdates(raw.sessionId, updateCandidates)
      : updateCandidates;
    if (unclaimedUpdateCandidates.length === 0) return;

    if (
      unclaimedUpdateCandidates.some((candidate) => typeof asRecord(candidate)?.sessionUpdate === 'string')
    ) {
      this.observeProviderTurnEvent(raw.sessionId);
    }

    if (this.replayCapture) {
      for (const update of unclaimedUpdateCandidates) {
        try {
          this.replayCapture.handleUpdate(update as SessionUpdate);
        } catch (error) {
          logger.debug('[AcpBackend] Replay capture failed (non-fatal)', { error });
        }
      }
    }

    const ownsProviderTurn = providerGeneration !== undefined
      && this.providerTurn?.generation === providerGeneration && providerGeneration === this.turnGeneration
      && !this.isCurrentTurnGenerationClosed() && raw.sessionId === this.acpSessionId;
    const processableUpdateCandidates = ownsProviderTurn
      ? unclaimedUpdateCandidates
      : this.filterPromptTurnUpdatesByDispatch(unclaimedUpdateCandidates);

    if (processableUpdateCandidates.length === 0) {
      logger.debug('[AcpBackend] Dropping prompt-turn session/update outside an active dispatched generation');
      return;
    }
    // The provider moved on after the answer or rejection that held steering.
    this.inFlightSteerHeldTurnGeneration = null;

    if (this.waitingForResponse) {
      this.sawSessionUpdateSincePrompt = true;
      if (this.postPromptCompletionIdleTimeout) {
        clearTimeout(this.postPromptCompletionIdleTimeout);
        this.postPromptCompletionIdleTimeout = null;
      }
      if (this.postIdleWithoutAssistantMessageTimeout) {
        clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
        this.postIdleWithoutAssistantMessageTimeout = null;
      }
      if (this.firstSessionUpdateSincePromptResolver) {
        const resolve = this.firstSessionUpdateSincePromptResolver;
        this.firstSessionUpdateSincePromptResolver = null;
        resolve();
      }
      // Treat response-completion timeouts as a stall budget: as long as ACP session/update
      // traffic keeps arriving, continue waiting.
      this.bumpResponseCompletionTimeout();
    }

    const isGeminiAcpDebugEnabled = (() => {
      const flag = process.env.HAPPIER_STACK_GEMINI_ACP_DEBUG;
      return flag === '1' || flag === 'true';
    })();

    const sanitizeForLogs = (value: unknown, depth = 0): unknown => {
      if (depth > 4) return '[truncated depth]';
      if (typeof value === 'string') {
        const max = 400;
        if (value.length <= max) return value;
        return `${value.slice(0, max)}… [truncated ${value.length - max} chars]`;
      }
      if (Array.isArray(value)) {
        if (value.length > 50) {
          return [...value.slice(0, 50).map((v) => sanitizeForLogs(v, depth + 1)), `… [truncated ${value.length - 50} items]`];
        }
        return value.map((v) => sanitizeForLogs(v, depth + 1));
      }
      if (value && typeof value === 'object') {
        const obj = value as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (/(token|secret|authorization|cookie|api[_-]?key|password)/i.test(k)) {
            out[k] = '[redacted]';
            continue;
          }
          out[k] = sanitizeForLogs(v, depth + 1);
        }
        return out;
      }
      return value;
    };

    const handleOneUpdate = async (update: SessionUpdate): Promise<void> => {
      const sessionUpdateType = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : undefined;
      this.sessionUpdateShapeLogger.log(
        `inbound:${this.options.agentName}:${sessionUpdateType ?? 'unknown'}`,
        update,
      );
      if (
        sessionUpdateType === 'agent_message_chunk'
        || (update.messageChunk && typeof update.messageChunk.textDelta === 'string' && update.messageChunk.textDelta.length > 0)
      ) {
        this.sawAssistantMessageSincePrompt = true;
      }

      if (this.replayCapture) {
        // Suppress transcript-affecting updates during loadSession replay.
        const suppress = sessionUpdateType === 'user_message_chunk'
          || sessionUpdateType === 'agent_message_chunk'
          || sessionUpdateType === 'agent_thought_chunk'
          || sessionUpdateType === 'tool_call'
          || sessionUpdateType === 'tool_call_update'
          || sessionUpdateType === 'plan';
        if (suppress) {
          return;
        }
      }

      // Log session updates for debugging (but not every chunk to avoid log spam)
      if (sessionUpdateType !== 'agent_message_chunk') {
        logger.debug(`[AcpBackend] Received session update: ${sessionUpdateType}`, JSON.stringify({
          sessionUpdate: sessionUpdateType,
          toolCallId: update.toolCallId,
          status: update.status,
          kind: update.kind,
          hasContent: !!update.content,
          hasLocations: !!update.locations,
        }, null, 2));
      }

      // Gemini ACP deep debug: dump raw terminal tool updates to verify where tool outputs live.
      if (
        isGeminiAcpDebugEnabled &&
        this.transport.agentName === 'gemini' &&
        (sessionUpdateType === 'tool_call_update' || sessionUpdateType === 'tool_call') &&
        (update.status === 'completed' || update.status === 'failed' || update.status === 'cancelled')
      ) {
        const keys = Object.keys(update);
        logger.debug('[AcpBackend] [GeminiACP] Terminal tool update keys:', keys);
        logger.debug('[AcpBackend] [GeminiACP] Terminal tool update payload:', JSON.stringify(sanitizeForLogs(update), null, 2));
      }

      const ctx = this.createHandlerContext();

      // Dispatch to appropriate handler based on update type
      if (sessionUpdateType === 'agent_message_chunk') {
        handleAgentMessageChunk(update, ctx);
        return;
      }

      if (sessionUpdateType === 'user_message_chunk') {
        handleUserMessageChunk(update, ctx);
        return;
      }

      if (sessionUpdateType === 'tool_call_update') {
        const result = handleToolCallUpdate(update, ctx);
        if (typeof update.toolCallId === 'string') this.captureProviderToolContext(update.toolCallId);
        if (result.toolCallCountSincePrompt !== undefined) {
          this.toolCallCountSincePrompt = result.toolCallCountSincePrompt;
        }
        return;
      }

      if (sessionUpdateType === 'agent_thought_chunk') {
        handleAgentThoughtChunk(update, ctx);
        return;
      }

      if (sessionUpdateType === 'tool_call') {
        handleToolCall(update, ctx);
        if (typeof update.toolCallId === 'string') this.captureProviderToolContext(update.toolCallId);
        return;
      }

      if (sessionUpdateType === 'available_commands_update') {
        handleAvailableCommandsUpdate(update, ctx);
        return;
      }

      if (sessionUpdateType === 'current_mode_update') {
        if (this.options.sessionModesEnabled === false) return;
        const modeId = readCurrentModeId(update);
        if (this.options.isSessionModeAllowed) {
          if (modeId) this.publishRestrictedSessionMode(modeId, true);
          return;
        }
        if (modeId && this.sessionModeState) {
          this.sessionModeState = {
            ...this.sessionModeState,
            currentModeId: modeId,
          };
        }
        handleCurrentModeUpdate(update, ctx);
        return;
      }

      if (sessionUpdateType === 'session_info_update') {
        handleSessionInfoUpdate(update, ctx);
        return;
      }

      if (sessionUpdateType === 'current_model_update') {
        const modelId =
          typeof (update as any).currentModelId === 'string'
            ? (update as any).currentModelId
            : (typeof (update as any).currentModel === 'string' ? (update as any).currentModel : null);
        const projectedModelId = modelId
          ? this.options.sessionModelAdapter?.projectModelId?.({
              modelId,
              modelState: this.sessionModelState,
            }) ?? modelId
          : '';
        if (projectedModelId && this.sessionModelState) {
          this.sessionModelState = { ...this.sessionModelState, currentModelId: projectedModelId };
        }
        this.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: projectedModelId } });
        return;
      }

      if (sessionUpdateType === 'config_option_update') {
        const configOptionsCandidate = (update as any).configOptions;
        const configOptionsRaw = Array.isArray(configOptionsCandidate) ? configOptionsCandidate : null;
        if (configOptionsRaw && this.options.isSessionModeAllowed) {
          const currentMode = normalizeSessionConfigOptions(configOptionsRaw).find(isAcpModeConfigOptionLike)?.currentValue;
          if (typeof currentMode === 'string') this.publishRestrictedSessionMode(currentMode, true);
        }
        if (!configOptionsRaw || !this.reconcileSessionConfigOptions(configOptionsRaw)) return;
        this.emit({
          type: 'event',
          name: 'config_options_update',
          payload: { configOptions: this.sessionConfigOptionsState ?? [] },
        });
        return;
      }

      if (
        sessionUpdateType === 'plan'
        || sessionUpdateType === 'plan_update'
        || sessionUpdateType === 'plan_removed'
      ) {
        await handlePlanUpdate(update, ctx);
        return;
      }

      if (sessionUpdateType === 'usage_update') {
        // Explicit keys identify independent usage snapshots; unkeyed providers retain their session snapshot.
        const usageKey = readNonBlankOpaqueIdentifier(update.key) ?? 'acp-usage-update';
        const used = readNonNegativeFiniteNumber((update as any).used);
        const size = readNonNegativeFiniteNumber((update as any).size);
        let tokens: Record<string, number> | undefined;
        if (used != null || size != null) {
          tokens = {};
          if (used != null) {
            tokens.total = used;
            tokens.used = used;
          }
          if (size != null) tokens.size = size;
        } else {
          // Some ACP providers report per-turn usage via usage_update with OpenAI-like fields.
          // Accept these best-effort and convert them into token-count telemetry.
          tokens = readAcpUsageTokens(update as Record<string, unknown>);
        }
        if (tokens) {
          const usageCost = readAcpUsageCost(update as Record<string, unknown>);
          // Read only for a report that is published: a provider may answer from its own records on disk.
          const usageModelId = this.readProviderExecutedModelId();
          this.emit({
            type: 'token-count',
            key: usageKey,
            tokens,
            source: 'acp-usage-update',
            ...(usageCost ? { cost: usageCost } : {}),
            ...(usageModelId ? { modelId: usageModelId } : {}),
          });
        }
        return;
      }

      // Best-effort: some ACP providers attach usage to non-usage session updates (e.g. task_complete).
      const usageCandidate = (update as any).usage;
      if (usageCandidate && typeof usageCandidate === 'object' && !Array.isArray(usageCandidate)) {
        const record = usageCandidate as Record<string, unknown>;
        const usageCost = readAcpUsageCost(record);
        const tokens = readAcpUsageTokens(record);
        if (tokens) {
          this.emit({
            type: 'token-count',
            key: 'acp-session-update-usage',
            tokens,
            source: 'acp-session-update-usage',
            ...(usageCost ? { cost: usageCost } : {}),
          });
        }
      }

      // Handle legacy and auxiliary update types
      handleLegacyMessageChunk(update, ctx);
      await handlePlanUpdate(update, ctx);
      handleThinkingUpdate(update, ctx);

      // Log unhandled session update types for debugging
      // Cast to string to avoid TypeScript errors (SDK types don't include all Gemini-specific update types)
      const updateTypeStr = sessionUpdateType as string;
      const handledTypes = [
        'agent_message_chunk',
        'user_message_chunk',
        'tool_call_update',
        'agent_thought_chunk',
        'tool_call',
        'available_commands_update',
        'current_mode_update',
        'session_info_update',
        'current_model_update',
        'config_option_update',
        'plan',
        'usage_update',
      ];
      if (updateTypeStr && !handledTypes.includes(updateTypeStr)) {
        const disposition = classifyAcpSessionUpdateDisposition(updateTypeStr);
        const diagnostic = buildUnknownAcpSessionUpdateDiagnostic(update);
        logger.debug(
          disposition.kind === 'stable'
            ? `[AcpBackend] Stable session update reached no runtime owner: ${diagnostic.sessionUpdate} (${disposition.disposition})`
            : `[AcpBackend] Unknown ACP extension session update: ${diagnostic.sessionUpdate}`,
          diagnostic,
        );
      }
    };

    const normalizedUpdates: SessionUpdate[] = [];
    for (const candidate of processableUpdateCandidates) {
      const update = (asRecord(candidate) ?? {}) as SessionUpdate;
      if (Object.keys(update).length === 0) continue;
      normalizedUpdates.push(update);
    }

    const mirroredStructuredChunkTexts = buildStructuredAgentMessageChunkMirrorSet(normalizedUpdates);

    for (const update of normalizedUpdates) {
      if (shouldSkipLegacyMessageChunkMirror(update, mirroredStructuredChunkTexts)) {
        continue;
      }
      await handleOneUpdate(update);
    }
  }

  protected async initializeSessionControls(_sessionId: SessionId, sessionResponse: unknown): Promise<void> {
    await this.initializeSessionMode(sessionResponse);
    this.seedSessionModelsFromSessionResponse(sessionResponse);
    this.seedSessionConfigOptionsFromSessionResponse(sessionResponse);
  }

  private publishRestrictedSessionMode(modeId: string, observedFromProvider = false): void {
    const state = this.sessionModeState;
    if (!state?.availableModes.some((mode) => mode.id === modeId) || state.currentModeId === modeId) return;
    this.sessionModeState = { ...state, currentModeId: modeId };
    const isWorkflow = this.options.isWorkflowSessionMode;
    const completedWorkflow = observedFromProvider && isWorkflow?.(state.currentModeId) && !isWorkflow(modeId);
    this.emit({ type: 'event', name: 'current_mode_update', payload: {
      currentModeId: modeId,
      ...(completedWorkflow ? { completedModeId: state.currentModeId } : {}),
    } });
  }

  private async initializeSessionMode(sessionResponse: unknown): Promise<void> {
    const modesRaw = asRecord(asRecord(sessionResponse)?.modes) ?? {};
    const availableModesRaw = Array.isArray(modesRaw.availableModes) ? modesRaw.availableModes : [];
    const availableModes: SessionMode[] = availableModesRaw
      .map((mode) => asRecord(mode))
      .filter((mode): mode is Record<string, unknown> => Boolean(mode))
      .map((mode) => {
        const id = getString(mode, 'id');
        const name = getString(mode, 'name');
        if (!id || !name) return null;
        const description = getString(mode, 'description');
        return { id, name, ...(description ? { description } : {}) };
      })
      .filter((mode): mode is SessionMode => mode !== null
        && (this.options.isSessionModeAllowed?.(mode.id, this.negotiatedAgentVersion) ?? true));

    let currentModeId = getString(modesRaw, 'currentModeId');
    const requiredModeId = this.options.initialSessionModeId;
    if (requiredModeId !== undefined) {
      if (!availableModes.some(({ id }) => id === requiredModeId)) {
        throw new Error('The provider-required initial session mode was not advertised');
      }
      const modeId = this.options.resolveBuildSessionModeId?.(availableModes) ?? requiredModeId;
      if (!availableModes.some(({ id }) => id === modeId)) {
        throw new Error('The selected initial session mode was not advertised');
      }
      // Explicitly set the admitted approval mode even when the provider reports it on open.
      await applyAcpSessionControl(() => this.connection!.peer.setSessionMode({ sessionId: this.acpSessionId!, modeId }));
      currentModeId = modeId;
    }

    if (this.options.sessionModesEnabled === false || !currentModeId || availableModes.length === 0
      || (this.options.isSessionModeAllowed && !availableModes.some((mode) => mode.id === currentModeId))) return;

    this.sessionModeState = { currentModeId, availableModes };
    this.emit({ type: 'event', name: 'session_modes_state', payload: this.sessionModeState });
  }

  private seedSessionModelsFromSessionResponse(sessionResponse: unknown): void {
    const response = asRecord(sessionResponse);
    if (!response) return;
    const modelsRaw = asRecord(response.models);
    if (!modelsRaw) return;

    const currentModelId = getString(modelsRaw, 'currentModelId');
    const availableModelsCandidate = (modelsRaw as { availableModels?: unknown }).availableModels;
    const availableModelsRaw: unknown[] | null = Array.isArray(availableModelsCandidate) ? availableModelsCandidate : null;
    if (!currentModelId || !availableModelsRaw) return;

    const availableModels: SessionModel[] = availableModelsRaw
      .map((model: unknown) => asRecord(model))
      .filter((model): model is Record<string, unknown> => Boolean(model))
      .map((model) => {
        const id = getString(model, 'id') ?? getString(model, 'modelId');
        const name = getString(model, 'name');
        if (!id || !name) return null;
        const description = getString(model, 'description');
        const modelOptionsCandidate = model['modelOptions'] ?? model['model_options'];
        const modelOptionsRaw: unknown[] | null = Array.isArray(modelOptionsCandidate) ? modelOptionsCandidate : null;
        const normalizedModelOptions = modelOptionsRaw ? normalizeSessionConfigOptions(modelOptionsRaw) : [];
        const modelOptions = this.options.sessionModelAdapter?.projectModelOptions?.({
          rawModel: model,
          normalizedModelOptions,
        }) ?? normalizedModelOptions;
        const normalizedModel: SessionModel = {
          id,
          name,
          ...(description ? { description } : {}),
          ...(modelOptions.length > 0 ? { modelOptions: [...modelOptions] } : {}),
        };
        return this.options.sessionModelAdapter?.projectModel?.({
          rawModel: model,
          normalizedModel,
        }) ?? normalizedModel;
      })
      .filter((model): model is SessionModel => Boolean(model));

    if (availableModelsRaw.length > 0 && availableModels.length === 0) return;

    const normalizedModelState: SessionModelState = { currentModelId, availableModels };
    this.sessionModelState = this.options.sessionModelAdapter?.projectModelState?.({ normalizedModelState })
      ?? normalizedModelState;
    this.emit({ type: 'event', name: 'session_models_state', payload: this.sessionModelState });
  }

  private normalizeSupportedSessionConfigOptions(raw: ReadonlyArray<unknown>): SessionConfigOption[] {
    const options = normalizeSessionConfigOptions(raw)
      .filter((option) => option.id !== this.options.permissionModeConfigOptionId);
    return this.options.sessionModesEnabled === false || this.options.isSessionModeAllowed
      ? options.filter((option) => !isAcpModeConfigOptionLike(option))
      : options;
  }

  private reconcileSessionConfigOptions(raw: ReadonlyArray<unknown>, fromProvider = true): boolean {
    const normalized = this.normalizeSupportedSessionConfigOptions(raw);
    const confirmedFallback = fromProvider && this.sessionConfigOptionsAwaitingReadback;
    if (isDeepStrictEqual(this.sessionConfigOptionsState, normalized)) {
      if (confirmedFallback) this.sessionConfigOptionsAwaitingReadback = false;
      return confirmedFallback;
    }
    this.sessionConfigOptionsAwaitingReadback = !fromProvider;
    this.sessionConfigOptionsState = reconcileAcpCatalogRows(this.sessionConfigOptionsState, normalized);
    const modelState = this.options.sessionModelAdapter?.deriveModelStateFromConfigOptions?.({
      configOptions: this.sessionConfigOptionsState,
    });
    if (modelState && !isDeepStrictEqual(this.sessionModelState, modelState)) {
      this.sessionModelState = {
        ...modelState,
        availableModels: reconcileAcpCatalogRows(this.sessionModelState?.availableModels, modelState.availableModels),
      };
    }
    return true;
  }

  private seedSessionConfigOptionsFromSessionResponse(sessionResponse: unknown): void {
    const response = asRecord(sessionResponse);
    if (!response) return;

    const configOptionsCandidate = (response as { configOptions?: unknown }).configOptions;
    const configOptionsRaw: unknown[] | null = Array.isArray(configOptionsCandidate) ? configOptionsCandidate : null;
    if (!configOptionsRaw) return;

    const previousModelState = this.sessionModelState;
    if (!this.reconcileSessionConfigOptions(configOptionsRaw)) return;
    if (this.sessionModelState && this.sessionModelState !== previousModelState) {
      this.emit({ type: 'event', name: 'session_models_state', payload: this.sessionModelState });
    }
    this.emit({ type: 'event', name: 'config_options_state', payload: { configOptions: this.sessionConfigOptionsState } });
  }

  async setSessionConfigOption(
    sessionId: SessionId,
    configId: string,
    valueId: string | number | boolean | null,
  ): Promise<void> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }
    if (!this.connection || !this.acpSessionId) {
      throw new Error('Session not started');
    }

    const normalizedSessionId = readNonBlankOpaqueIdentifier(sessionId) ?? '';
    if (!normalizedSessionId) {
      throw new Error('Session ID is required');
    }
    if (normalizedSessionId !== this.acpSessionId) {
      throw new Error('Session ID does not match the active ACP session');
    }

    const normalizedConfigId = readNonBlankSessionControlIdentifier(configId) ?? '';
    if (!normalizedConfigId) {
      throw new Error('Config ID is required');
    }
    if (normalizedConfigId === this.options.permissionModeConfigOptionId) {
      logger.debug('[AcpBackend] Ignored a saved approval option; the permission decides', { configId: normalizedConfigId });
      return;
    }
    if ((this.options.sessionModesEnabled === false || this.options.isSessionModeAllowed)
      && !(this.options.isSessionModeAllowed && normalizedConfigId === 'mode')
      && !this.sessionConfigOptionsState?.some((option) => option.id === normalizedConfigId)) {
      throw SessionControlApplyError.definitive(new Error('Config option is unavailable or disabled by provider policy'));
    }

    const normalizedValueId = normalizeConfigOptionValueId(valueId);
    if (normalizedValueId === null) {
      throw new Error('Config value is required');
    }
    if (this.options.isSessionModeAllowed && normalizedConfigId === 'mode') {
      if (typeof normalizedValueId !== 'string') throw new Error('Mode ID is required');
      await this.setSessionMode(normalizedSessionId, normalizedValueId);
      return;
    }

    let modelUpdate: ReturnType<NonNullable<AcpSessionModelAdapter['resolveConfigOptionModelUpdate']>>;
    try {
      modelUpdate = this.options.sessionModelAdapter?.resolveConfigOptionModelUpdate?.({
        configId: normalizedConfigId,
        value: normalizedValueId,
        modelState: this.sessionModelState,
      });
    } catch (error) {
      throw SessionControlApplyError.definitive(error);
    }
    if (modelUpdate) {
      await this.setSessionModel(normalizedSessionId, modelUpdate.modelId, modelUpdate.requestMeta);
      if (this.sessionModelState) {
        const next = {
          ...this.sessionModelState,
          availableModels: reconcileAcpCatalogRows(this.sessionModelState.availableModels, this.sessionModelState.availableModels.map((model) =>
            model.id === this.sessionModelState?.currentModelId && model.modelOptions
              ? {
                  ...model,
                  modelOptions: reconcileAcpCatalogRows(model.modelOptions, model.modelOptions.map((option) =>
                    option.id === normalizedConfigId
                      ? { ...option, currentValue: normalizedValueId }
                      : option)),
                }
              : model)),
        };
        if (isDeepStrictEqual(this.sessionModelState, next)) return;
        this.sessionModelState = next;
        this.emit({
          type: 'event',
          name: 'session_models_state',
          payload: { ...this.sessionModelState, modelEvidence: 'options_ack' },
        });
      }
      return;
    }

    const request: SetSessionConfigOptionRequest = typeof normalizedValueId === 'boolean'
      ? {
          sessionId: normalizedSessionId,
          configId: normalizedConfigId,
          type: 'boolean',
          value: normalizedValueId,
        }
      : {
          sessionId: normalizedSessionId,
          configId: normalizedConfigId,
          value: normalizedValueId,
        };

    const response = await applyAcpSessionControl(() => this.connection!.peer.setSessionConfigOption(request));

    const configOptionsCandidate = response?.configOptions;
    const configOptionsRaw = Array.isArray(configOptionsCandidate) ? configOptionsCandidate : null;
    const next = configOptionsRaw ?? this.sessionConfigOptionsState?.map((option) =>
      option.id === normalizedConfigId
        ? { ...option, currentValue: normalizedValueId }
        : option
    );
    if (!next || !this.reconcileSessionConfigOptions(next, configOptionsRaw !== null)) return;
    this.emit({
      type: 'event',
      name: 'config_options_update',
      payload: {
        configOptions: this.sessionConfigOptionsState,
        ...(configOptionsRaw === null ? { modelEvidence: 'request_ack', acknowledgedConfigId: normalizedConfigId } : {}),
      },
    });
  }

  // Promise resolver for waitForIdle - set when waiting for response to complete
  private idleResolver: ((outcome?: AcpTurnOutcome) => void) | null = null;
  private idleRejecter: ((error: Error) => void) | null = null;
  private waitingForResponse = false;
  private responseCompletionError: Error | null = null;
  private postPromptCompletionIdleTimeout: NodeJS.Timeout | null = null;
  private postIdleWithoutAssistantMessageTimeout: NodeJS.Timeout | null = null;
  private sawSessionUpdateSincePrompt = false;
  private sawAssistantMessageSincePrompt = false;
  private firstSessionUpdateSincePromptResolver: (() => void) | null = null;
  private promptTransportWriteWaiters: Array<{
    sessionId: string;
    resolve: () => void;
  }> = [];
  private responseCompletionTimeoutMs: number | null = null;
  private responseCompletionTimeout: NodeJS.Timeout | null = null;
  private responseCompletionTimeoutRejecter: (() => void) | null = null;
  private pendingPromptResponseTurnGeneration: number | null = null;
  // Cancellation owns every pending RPC on this connection, including after a turn fails.
  private readonly outstandingSteerPrompts = new Map<Promise<PromptResponse>, number>();
  private deferredPromptTurnOutcome: { outcome: AcpTurnOutcome; source: 'primary' | 'steer' } | null = null;
  /** Provider permission/question requests Happier has not answered yet. */
  private unansweredProviderInputRequestCount = 0;
  /**
   * Turn generation whose steering waits for the provider's next session update: after Happier answers
   * a provider permission/question, or after the provider rejected a steer, the running prompt may
   * still be blocked on that answer and agents such as agy refuse a steer prompt meanwhile.
   */
  private inFlightSteerHeldTurnGeneration: number | null = null;
  private idleStatusDeferredUntilPromptResponse = false;

  private observeAcpTransportMessageWritten(message: unknown): void {
    const record = asRecord(message);
    if (record?.method !== 'session/prompt') return;
    const params = asRecord(record.params);
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : null;
    if (!sessionId) return;
    const waiterIndex = this.promptTransportWriteWaiters.findIndex(
      (waiter) => waiter.sessionId === sessionId,
    );
    if (waiterIndex < 0) return;
    const [waiter] = this.promptTransportWriteWaiters.splice(waiterIndex, 1);
    waiter?.resolve();
  }

  private createAcpPromptTransportWriteReceipt(sessionId: string): Readonly<{
    written: Promise<void>;
    cancel: () => void;
  }> {
    let waiter!: { sessionId: string; resolve: () => void };
    const written = new Promise<void>((resolve) => {
      waiter = { sessionId, resolve };
      this.promptTransportWriteWaiters.push(waiter);
    });
    return {
      written,
      cancel: () => {
        const index = this.promptTransportWriteWaiters.indexOf(waiter);
        if (index >= 0) this.promptTransportWriteWaiters.splice(index, 1);
      },
    };
  }

  private clearResponseCompletionTimeout(): void {
    if (this.responseCompletionTimeout) {
      clearTimeout(this.responseCompletionTimeout);
      this.responseCompletionTimeout = null;
    }
    this.responseCompletionTimeoutMs = null;
    this.responseCompletionTimeoutRejecter = null;
  }

  private closeCurrentTurnGeneration(): void {
    this.closedTurnGeneration = this.turnGeneration;
    this.deferredPromptTurnOutcome = null;
    if (this.dispatchedPromptTurnGeneration === this.turnGeneration) {
      this.dispatchedPromptTurnGeneration = null;
    }
  }

  private hasOutstandingSteerPrompts(turnGeneration: number): boolean {
    for (const generation of this.outstandingSteerPrompts.values()) {
      if (generation === turnGeneration) return true;
    }
    return false;
  }

  private isCurrentTurnGenerationClosed(): boolean {
    return this.closedTurnGeneration === this.turnGeneration;
  }

  private isTurnGenerationClosed(turnGeneration: number): boolean {
    return this.closedTurnGeneration === turnGeneration;
  }

  private clearActiveToolCallStateForTerminalTurn(reason: string): void {
    const activeToolCallCount = this.toolCalls.activeSize;
    if (activeToolCallCount === 0) return;
    this.toolCalls.abandonTurn();

    logger.debug(
      `[AcpBackend] Abandoned ${activeToolCallCount} unresolved tool call(s) after ${reason}`,
    );
  }

  /** Close the current generation before resolving waiters, then let the journal retry continuations waiting on that foreground owner. */
  private finalizeTurnOutcome(outcome: AcpTurnOutcome): void {
    this.clearResponseCompletionTimeout();
    if (this.postPromptCompletionIdleTimeout) {
      clearTimeout(this.postPromptCompletionIdleTimeout);
      this.postPromptCompletionIdleTimeout = null;
    }
    if (this.postIdleWithoutAssistantMessageTimeout) {
      clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
      this.postIdleWithoutAssistantMessageTimeout = null;
    }
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }

    this.lastTurnOutcome = outcome;
    this.pendingTurnOutcome = outcome;
    if (this.promptCompletionSettlement?.generation === this.turnGeneration) {
      this.promptCompletionSettlement = null;
    }
    this.dispatchedPromptTurnGeneration = null;
    this.pendingPromptResponseTurnGeneration = null;
    this.idleStatusDeferredUntilPromptResponse = false;
    // The provider source first keeps the work that outlives this turn, with the permission requests it still waits on.
    this.providerSource?.onTurnFinished?.(outcome);
    this.abortPendingPermissionsForCurrentTurn(
      this.resolvePermissionFlushReasonForOutcome(outcome), { keepRetainedPastTurn: outcome.kind === 'completed' },
    );
    this.clearActiveToolCallStateForTerminalTurn(this.resolvePermissionFlushReasonForOutcome(outcome));
    this.plans.finalizeTurn(resolveAcpPlanTurnId(this.turnGeneration));
    this.closeCurrentTurnGeneration();
    this.waitingForResponse = false;
    this.providerTurn = null;

    this.emit({ type: 'status', status: 'idle', turnFinished: true });

    if (this.idleResolver) {
      const resolve = this.idleResolver;
      this.idleResolver = null;
      this.idleRejecter = null;
      this.pendingTurnOutcome = null;
      resolve(outcome);
    }
    this.retryProviderTurnAdmission();
  }

  /** Let the provider source admit continuations it was refused while another turn or prompt RPC owned the session. */
  private retryProviderTurnAdmission(): void {
    if (!this.providerSource) return;
    const lifetime = this.providerSourceLifetime;
    void this.catchUpProviderTurns().catch((error: unknown) => {
      if (lifetime?.signal.aborted && error instanceof Error && error.name === 'AbortError') {
        logger.warnFile('[AcpBackend] Provider observation stopped with its source', error);
        return;
      }
      this.emit({ type: 'status', status: 'error', detail: error instanceof Error ? error.message : 'Provider observation failed', error });
    });
  }

  private handlePromptResponseForTurn(
    promptResponse: PromptResponse | unknown,
    turnGeneration: number,
    emitPromptUsage: (promptResponse: PromptResponse | unknown) => void,
    source: 'primary' | 'steer' = 'primary',
  ): boolean {
    if (!this.isTurnGenerationAwaitingAnswer(turnGeneration)) return true;

    if (source === 'primary') {
      this.pendingPromptResponseTurnGeneration = null;
    }
    emitPromptUsage(promptResponse);
    const stopReason = readPromptStopReason(promptResponse);
    this.settlePromptTurnOutcome(stopReason ? { outcome: mapStopReasonToAcpTurnOutcome(stopReason), source } : null,
      turnGeneration);
    return stopReason !== null;
  }

  private settlePromptTurnOutcome(answer: typeof this.deferredPromptTurnOutcome, turnGeneration: number): void {
    if (!this.isTurnGenerationAwaitingAnswer(turnGeneration)) return;
    // The superseded primary can report cancellation after the accepted steer has finished.
    if (answer && (answer.source === 'steer' || this.deferredPromptTurnOutcome?.source !== 'steer')) {
      this.deferredPromptTurnOutcome = answer;
    }
    if (this.pendingPromptResponseTurnGeneration === turnGeneration || this.hasOutstandingSteerPrompts(turnGeneration)) {
      return;
    }
    const finalOutcome = this.deferredPromptTurnOutcome?.outcome;
    this.deferredPromptTurnOutcome = null;
    if (!finalOutcome) {
      const shouldReplayDeferredIdle = this.idleStatusDeferredUntilPromptResponse && this.toolCalls.activeSize === 0;
      this.idleStatusDeferredUntilPromptResponse = false;
      if (shouldReplayDeferredIdle) this.emitIdleStatus();
      return;
    }
    if (this.failedTurnContinuation && finalOutcome.kind !== 'aborted' && !this.providerTurn && !this.options.inFlightSteer) {
      void this.continueAnsweredTurn(finalOutcome, turnGeneration, this.failedTurnContinuation);
      return;
    }
    this.finalizeTurnOutcome(finalOutcome);
  }

  /** Whether this turn generation still waits on its answer, with nothing else having settled it. */
  private isTurnGenerationAwaitingAnswer(turnGeneration: number): boolean {
    return !this.disposed
      && turnGeneration === this.turnGeneration
      && !this.isTurnGenerationClosed(turnGeneration)
      && this.waitingForResponse;
  }

  /**
   * Ask the runtime whether an answered turn continues; send its continuation within the same turn
   * generation (the in-flight steer path) or settle the turn on the answer it already has. A
   * continuation the provider refuses settles the turn on that answer, so the failure still surfaces.
   */
  private async continueAnsweredTurn(
    outcome: AcpTurnOutcome,
    turnGeneration: number,
    decide: AcpFailedTurnContinuationDecider,
  ): Promise<void> {
    let prompt: string | null = null;
    try {
      prompt = await decide({ outcome });
    } catch (error) {
      logger.warn('[AcpBackend] Failed-turn continuation decision failed; settling the turn', error);
    }
    if (!this.isTurnGenerationAwaitingAnswer(turnGeneration)) return;
    if (!prompt || !this.acpSessionId) {
      this.finalizeTurnOutcome(outcome);
      return;
    }
    try {
      const evidence = await this.sendSteerPromptWithEvidence(this.acpSessionId, prompt, undefined, 'continuation');
      if (evidence.kind === 'effect_may_have_occurred') await evidence.finalResponseEvidence;
    } catch (error) {
      if (!this.hasOutstandingSteerPrompts(turnGeneration) && this.isTurnGenerationAwaitingAnswer(turnGeneration)) {
        logger.warn('[AcpBackend] Failed-turn continuation did not complete; settling the original turn', error);
        this.finalizeTurnOutcome(outcome);
      }
    }
  }

  /** A running prompt waiting on a permission or question answer cannot take a steer; hold steering until it moves on. */
  private async awaitProviderInputAnswer<T>(answer: () => Promise<T>): Promise<T> {
    const turnGeneration = this.turnGeneration;
    this.unansweredProviderInputRequestCount += 1;
    try {
      return await answer();
    } finally {
      this.unansweredProviderInputRequestCount -= 1;
      this.inFlightSteerHeldTurnGeneration = turnGeneration;
    }
  }

  /** Whether a steer prompt can reach the running turn now, rather than waiting on a provider input request. */
  isInFlightSteerWindowOpen(): boolean {
    return this.unansweredProviderInputRequestCount === 0
      && this.inFlightSteerHeldTurnGeneration !== this.turnGeneration;
  }

  /** Whether a provider-initiated background continuation currently owns the active turn. */
  hasActiveProviderTurn(): boolean {
    return this.providerTurn !== null
      && !this.disposed
      && this.providerTurn.generation === this.turnGeneration
      && this.waitingForResponse
      && !this.isCurrentTurnGenerationClosed();
  }

  private abortPendingPermissionsForCurrentTurn(reason: string, options?: AcpPendingPermissionAbortOptions): void {
    if (this.permissionFlushTurnGeneration === this.turnGeneration) return;
    this.permissionFlushTurnGeneration = this.turnGeneration;
    void abortPendingAcpPermissionRequests(this.options.permissionHandler, reason, (error) => {
      logger.debug('[AcpBackend] Failed to abort pending permission requests:', error);
    }, options);
  }

  private filterPromptTurnUpdatesByDispatch(updateCandidates: unknown[]): unknown[] {
    const acceptsPromptTurnUpdates =
      this.dispatchedPromptTurnGeneration === this.turnGeneration &&
      !this.isCurrentTurnGenerationClosed();

    if (acceptsPromptTurnUpdates) return updateCandidates;

    return updateCandidates.filter((update) => {
      const record = asRecord(update);
      const sessionUpdateType = typeof record?.sessionUpdate === 'string' ? record.sessionUpdate : undefined;
      return !isPromptTurnSessionUpdateType(sessionUpdateType);
    });
  }

  private resolvePermissionFlushReasonForOutcome(outcome: AcpTurnOutcome): string {
    switch (outcome.kind) {
      case 'completed':
        return 'ACP turn ended';
      case 'aborted':
        return 'ACP turn cancelled';
      case 'failed':
        return 'ACP turn failed';
      case 'refused':
        return 'ACP turn refused';
      case 'timed_out':
        return 'ACP turn timed out';
    }
  }

  private isUserCancellationCompletionError(error: Error): boolean {
    if (error.name === 'AbortError') return true;
    return error.message === 'Cancelled by user';
  }

  private shouldAcceptTransportCompletionFailure(): boolean {
    if (this.waitingForResponse) return true;
    return Boolean(
      this.responseCompletionError &&
      this.isUserCancellationCompletionError(this.responseCompletionError),
    );
  }

  private bumpResponseCompletionTimeout(): void {
    if (!this.waitingForResponse) return;

    const timeoutMs = this.responseCompletionTimeoutMs;
    const rejecter = this.responseCompletionTimeoutRejecter;
    if (timeoutMs == null || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return;
    if (!rejecter) return;

    if (this.responseCompletionTimeout) {
      clearTimeout(this.responseCompletionTimeout);
      this.responseCompletionTimeout = null;
    }

    this.responseCompletionTimeout = setTimeout(() => {
      this.responseCompletionTimeout = null;
      // Avoid stale timeouts firing after the waiter has already been cleared.
      if (this.responseCompletionTimeoutRejecter === rejecter) {
        rejecter();
      }
    }, Math.trunc(timeoutMs));
    this.responseCompletionTimeout.unref?.();
  }

  private failPendingResponseWait(error: Error): void {
    // Multiple sources can surface the same underlying failure (stderr parsing, transport errors, process exit).
    // Preserve the first error to keep `waitForResponseComplete()` deterministic and avoid churn.
    if (this.responseCompletionError) {
      if (this.isUserCancellationCompletionError(this.responseCompletionError) && !this.isUserCancellationCompletionError(error)) {
        logger.debug('[AcpBackend] Replacing cancellation completion error with transport/process failure', {
          from: this.responseCompletionError.message,
          to: error.message,
        });
        this.responseCompletionError = error;
        return;
      }
      logger.debug('[AcpBackend] Additional response completion error observed (ignored)', error);
      return;
    }
    if (!this.waitingForResponse || this.isCurrentTurnGenerationClosed()) {
      logger.debug('[AcpBackend] Backend failure observed without an active prompt turn', error);
      return;
    }
    this.responseCompletionError = error;
    this.waitingForResponse = false;
    this.providerTurn = null;
    if (this.promptCompletionSettlement?.generation === this.turnGeneration) {
      this.promptCompletionSettlement = null;
    }
    this.dispatchedPromptTurnGeneration = null;
    this.pendingPromptResponseTurnGeneration = null;
    this.idleStatusDeferredUntilPromptResponse = false;
    this.lastTurnOutcome = { kind: 'failed', error };
    this.plans.finalizeTurn(resolveAcpPlanTurnId(this.turnGeneration));
    this.closeCurrentTurnGeneration();
    const reason = this.isUserCancellationCompletionError(error) ? 'Cancelled by user' : 'ACP turn failed';
    this.abortPendingPermissionsForCurrentTurn(reason);
    this.abortPendingExtensionHandlers(reason);
    this.clearActiveToolCallStateForTerminalTurn(reason);
    this.clearResponseCompletionTimeout();
    if (this.postPromptCompletionIdleTimeout) {
      clearTimeout(this.postPromptCompletionIdleTimeout);
      this.postPromptCompletionIdleTimeout = null;
    }
    if (this.postIdleWithoutAssistantMessageTimeout) {
      clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
      this.postIdleWithoutAssistantMessageTimeout = null;
    }
    if (this.idleRejecter) {
      this.idleRejecter(error);
    }
    this.idleResolver = null;
    this.idleRejecter = null;
  }

  async sendPrompt(sessionId: SessionId, prompt: string): Promise<void> {
    await this.sendPromptWithEvidence(sessionId, prompt);
  }

  async sendPromptPayload(sessionId: SessionId, payload: AgentPromptPayload): Promise<void> {
    await this.sendPromptPayloadWithEvidence(sessionId, payload);
  }

  async sendPromptPayloadWithEvidence(
    sessionId: SessionId,
    payload: AgentPromptPayload,
  ): Promise<AcpPromptSubmissionEvidence> {
    return this.sendPromptWithEvidence(sessionId, payload.text, { metadata: payload.meta });
  }

  /** Reject overlapping prompt, continuation or cancellation ownership before dispatch, then preserve evidence of provider acceptance. */
  async sendPromptWithEvidence(
    sessionId: SessionId,
    prompt: string,
    options?: AcpPromptSubmissionOptions,
  ): Promise<AcpPromptSubmissionEvidence> {
    if (this.disposed) {
      throw new AcpPromptSubmissionPhaseError(
        'rejected_before_effect',
        new Error('Backend has been disposed'),
      );
    }

    if (!this.connection || !this.acpSessionId) {
      throw new AcpPromptSubmissionPhaseError(
        'rejected_before_effect',
        new Error('Session not started'),
      );
    }
    if (this.activePromptRpc || this.providerTurn || this.sessionCancellation) {
      throw new AcpPromptSubmissionPhaseError(
        'rejected_before_effect',
        new Error(this.sessionCancellation
          ? 'ACP session cancellation is still settling'
          : 'Previous ACP prompt RPC is still settling'),
      );
    }

    // Check if prompt contains change_title instruction (via optional callback)
    const promptHasChangeTitle = this.options.hasChangeTitleInstruction?.(prompt) ?? false;

    // Reset tool call counter and set flag
    this.toolCallCountSincePrompt = 0;
    this.recentPromptHadChangeTitle = promptHasChangeTitle;

    if (promptHasChangeTitle) {
      logger.debug('[AcpBackend] Prompt contains change_title instruction - will auto-approve first "other" tool call if it matches pattern');
    }

    this.emit({ type: 'status', status: 'running' });
    this.beginResponseTurn(this.spawnedProviderTurnSource ? this.userTurnPermissionContext() : undefined);
    const turnGeneration = this.turnGeneration;

    type PromptErrorDisposition =
      | 'failed'
      | 'ignored_after_closed_turn';
    let promptErrorHandled = false;
    const handlePromptError = (error: unknown): PromptErrorDisposition => {
      if (turnGeneration !== this.turnGeneration || this.isTurnGenerationClosed(turnGeneration)) {
        logger.debug('[AcpBackend] Ignoring prompt error after turn generation closed:', error);
        return 'ignored_after_closed_turn';
      }
      logger.debug('[AcpBackend] Error sending prompt:', error);

      this.failPendingResponseWait(error instanceof Error ? error : new Error(String(error)));

      // Extract error details for better error handling
      let errorDetail: string;
      if (error instanceof Error) {
        errorDetail = error.message;
      } else if (typeof error === 'object' && error !== null) {
        const errObj = error as Record<string, unknown>;
        // Try to extract structured error information
        const fallbackMessage = (typeof errObj.message === 'string' ? errObj.message : undefined) || String(error);
        if (errObj.code !== undefined) {
          errorDetail = JSON.stringify({ code: errObj.code, message: fallbackMessage });
        } else if (typeof errObj.message === 'string') {
          errorDetail = errObj.message;
        } else {
          errorDetail = String(error);
        }
      } else {
        errorDetail = String(error);
      }

      this.emit({
        type: 'status',
        status: 'error',
        detail: errorDetail,
        error,
      });

      return 'failed';
    };

    try {
      // Never log prompt contents (can include secrets).
      logger.debug(`[AcpBackend] Sending prompt (length: ${prompt.length})`);

      const promptCompletionCorrelationId = this.options.promptCompletion ? randomUUID() : null;
      const promptCompletionMeta = promptCompletionCorrelationId
        ? this.options.promptCompletion?.buildRequestMeta({ correlationId: promptCompletionCorrelationId })
        : undefined;
      const promptRequest: PromptRequest = {
        sessionId: this.acpSessionId,
        prompt: await buildAcpPromptContentBlocks({
          cwd: this.options.cwd,
          text: prompt,
          metadata: options?.metadata,
        }),
        ...(promptCompletionMeta && Object.keys(promptCompletionMeta).length > 0
          ? { _meta: { ...promptCompletionMeta } }
          : {}),
      };

      const emitPromptUsage = (promptResponse: PromptResponse | unknown): void => {
        const promptResponseRecord =
          promptResponse && typeof promptResponse === 'object'
            ? promptResponse as Record<string, unknown>
            : null;
        if (!promptResponseRecord) return;
        const metadata = promptResponseRecord._meta;
        const metadataRecord = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
          ? metadata as Record<string, unknown>
          : null;
        const usage = promptResponseRecord.usage ?? metadataRecord?.usage;
        if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return;

        const projected = this.options.promptUsageAdapter?.project({
          usage,
          promptResponse: promptResponseRecord,
        });
        if (this.options.promptUsageAdapter) {
          if (!projected) return;
          this.emit({
            type: 'token-count',
            key: 'acp-prompt-usage',
            tokens: projected.tokens,
            ...(projected.cost ? { cost: projected.cost } : {}),
            ...(projected.modelId ? { modelId: projected.modelId } : {}),
            source: 'acp-prompt-usage',
          });
          return;
        }

        const tokens = readAcpUsageTokens(usage as Record<string, unknown>);
        if (!tokens) return;

        const modelId =
          typeof promptResponseRecord.modelId === 'string'
            ? promptResponseRecord.modelId
            : typeof promptResponseRecord.model === 'string'
              ? promptResponseRecord.model
              : this.readProviderExecutedModelId() ?? undefined;

        this.emit({
          type: 'token-count',
          key: 'acp-prompt-usage',
          tokens,
          ...(modelId ? { modelId } : null),
          source: 'acp-prompt-usage',
        });
      };

      const firstUpdateSentinel = Symbol('acp-first-session-update');
      const promptTransportWriteSentinel = Symbol('acp-prompt-transport-write');
      const promptLivenessTimeoutSentinel = Symbol('acp-prompt-liveness-timeout');
      const firstSessionUpdateSincePrompt = new Promise<typeof firstUpdateSentinel>((resolve) => {
        this.firstSessionUpdateSincePromptResolver = () => resolve(firstUpdateSentinel);
      });
      const promptTransportWriteReceipt = this.createAcpPromptTransportWriteReceipt(this.acpSessionId);
      const promptTransportWrite = promptTransportWriteReceipt.written.then(
        () => promptTransportWriteSentinel,
      );
      const promptLivenessTimeoutMs = resolvePromptLivenessTimeoutMs(this.transport);
      let promptLivenessTimeout: ReturnType<typeof setTimeout> | null = null;
      const promptLivenessRaceItems: Array<Promise<unknown>> = [
        promptTransportWrite,
        firstSessionUpdateSincePrompt,
      ];
      if (promptLivenessTimeoutMs !== null) {
        promptLivenessRaceItems.push(new Promise<typeof promptLivenessTimeoutSentinel>((resolve) => {
          promptLivenessTimeout = setTimeout(() => {
            promptLivenessTimeout = null;
            resolve(promptLivenessTimeoutSentinel);
          }, promptLivenessTimeoutMs);
          promptLivenessTimeout.unref?.();
        }));
      }

      const privateCompletionResponse = promptCompletionCorrelationId
        ? new Promise<PromptResponse>((resolve, reject) => {
            this.promptCompletionSettlement = {
              generation: turnGeneration,
              correlationId: promptCompletionCorrelationId,
              resolve,
              reject,
            };
          })
        : null;

      // Establish both dispatch and secondary-completion ownership before invoking the peer: a
      // conforming ACP agent may emit updates and notifications before its prompt RPC resolves.
      this.dispatchedPromptTurnGeneration = turnGeneration;
      this.pendingPromptResponseTurnGeneration = turnGeneration;
      const promptPromise = this.connection.peer.prompt(promptRequest).then(async (response) => {
        await this.catchUpProviderTurns();
        return response;
      });
      const activePromptRpc = {
        generation: turnGeneration,
        settled: promptPromise.then(() => undefined, () => undefined),
      };
      this.activePromptRpc = activePromptRpc;
      void activePromptRpc.settled.then(() => {
        if (this.activePromptRpc === activePromptRpc) {
          this.activePromptRpc = null;
          this.retryProviderTurnAdmission();
        }
      });
      const finalResponseEvidence: Promise<AcpPromptExactFinalResponseEvidence> = Promise.race([
        promptPromise,
        ...(privateCompletionResponse ? [privateCompletionResponse] : []),
      ]).then((response): AcpPromptExactFinalResponseEvidence => ({
        kind: 'exact_final_response',
        response,
      })).catch((error: unknown) => {
        promptTransportWriteReceipt.cancel();
        promptErrorHandled = true;
        handlePromptError(error);
        throw toAcpPromptSubmissionPhaseError('effect_may_have_occurred', error);
      });
      // Direct AgentBackend callers intentionally consume only liveness. Keep the exact
      // evidence promise safe until createAcpRuntime opts into awaiting it.
      void finalResponseEvidence.catch(() => {});
      promptLivenessRaceItems.unshift(finalResponseEvidence);
      void promptPromise.then(() => {
        if (this.promptCompletionSettlement?.generation === turnGeneration) {
          this.promptCompletionSettlement = null;
        }
      }, () => {});

      let promptResponseOrFirstUpdate: any;
      try {
        promptResponseOrFirstUpdate = await Promise.race(promptLivenessRaceItems);
      } finally {
        if (promptLivenessTimeout) {
          clearTimeout(promptLivenessTimeout);
          promptLivenessTimeout = null;
        }
      }
      logger.debug('[AcpBackend] Prompt request sent to ACP connection');

      const scheduleNoUpdateCompletionIfNeeded = (): void => {
        if (
          !this.waitingForResponse
          || this.toolCalls.activeSize > 0
          || this.sawSessionUpdateSincePrompt
        ) return;
        const noUpdatesTimeoutMs = resolvePostPromptNoUpdatesTimeoutMs(this.transport);
        if (noUpdatesTimeoutMs === null) return;
        const graceMs = Math.max(100, noUpdatesTimeoutMs);
        this.postPromptCompletionIdleTimeout = setTimeout(() => {
          this.postPromptCompletionIdleTimeout = null;
          if (turnGeneration !== this.turnGeneration) return;
          if (this.responseCompletionError) return;
          if (!this.waitingForResponse) return;
          if (this.sawSessionUpdateSincePrompt) return;
          if (this.toolCalls.activeSize > 0) return;
          const exitCode = this.process?.exitCode;
          if (typeof exitCode === 'number' && Number.isFinite(exitCode) && exitCode !== 0) {
            this.failPendingResponseWait(new ProviderProcessExitError({ exitCode, signal: null }));
            return;
          }
          const signalCode = this.process?.signalCode;
          if (typeof signalCode === 'string' && signalCode.trim().length > 0) {
            this.failPendingResponseWait(new ProviderProcessExitError({ exitCode: null, signal: signalCode }));
            return;
          }
          this.emitIdleStatus();
        }, graceMs);
      };

      if (promptResponseOrFirstUpdate === promptLivenessTimeoutSentinel) {
        this.firstSessionUpdateSincePromptResolver = null;
        promptTransportWriteReceipt.cancel();
        throw new AcpPromptSubmissionPhaseError(
          'effect_may_have_occurred',
          new Error(`Timeout waiting for prompt ACK or first session/update after ${promptLivenessTimeoutMs ?? 'disabled'}ms`),
        );
      }

      const observePendingPromptResponse = (): void => {
        void promptPromise
          .then((res) => {
            const completedTurn = this.handlePromptResponseForTurn(res, turnGeneration, emitPromptUsage);
            if (!completedTurn) scheduleNoUpdateCompletionIfNeeded();
          })
          .catch(() => {
            if (this.pendingPromptResponseTurnGeneration === turnGeneration) {
              this.pendingPromptResponseTurnGeneration = null;
              this.idleStatusDeferredUntilPromptResponse = false;
            }
            // finalResponseEvidence is the sole prompt-error disposition owner. This
            // branch only clears prompt-response bookkeeping after the raw RPC rejects.
          });
      };

      if (promptResponseOrFirstUpdate === promptTransportWriteSentinel) {
        this.firstSessionUpdateSincePromptResolver = null;
        observePendingPromptResponse();
        return { kind: 'accepted_without_exact_final_response' };
      }

      if (promptResponseOrFirstUpdate === firstUpdateSentinel) {
        if (!this.waitingForResponse || this.isTurnGenerationClosed(turnGeneration)) {
          return await finalResponseEvidence;
        }
        // ACP agents commonly ACK `session/prompt` immediately, but some will start sending
        // `session/update` traffic before the prompt RPC resolves. Treat the first update as
        // proof of liveness so higher-level runtimes can proceed to waitForResponseComplete().
        observePendingPromptResponse();
        return {
          kind: 'effect_may_have_occurred',
          finalResponseEvidence,
        };
      }

      // Prompt ACK won the race; clear the first-update resolver to avoid leaking it into later turns.
      if (this.firstSessionUpdateSincePromptResolver) {
        this.firstSessionUpdateSincePromptResolver = null;
      }
      promptTransportWriteReceipt.cancel();

      const promptFinalEvidence = promptResponseOrFirstUpdate as AcpPromptExactFinalResponseEvidence;
      const promptResponse = promptFinalEvidence.response;

      // Best-effort: emit token usage when the ACP agent reports it in the PromptResponse.
      // ACP standardizes per-turn usage under `usage` (RFC: session-usage).
      if (this.handlePromptResponseForTurn(promptResponse, turnGeneration, emitPromptUsage)) {
        return {
          kind: 'exact_final_response',
          response: promptResponse as PromptResponse,
        };
      }
      
      // Don't emit 'idle' here - it will be emitted after all message chunks are received
      // The idle timeout in handleSessionUpdate will emit 'idle' after the last chunk
      //
      // Some ACP agents complete the prompt turn without emitting any session/update events
      // (no message chunks, no tool calls). Only transports that explicitly opt into a
      // no-update fallback should unblock `waitForResponseComplete()` here; otherwise, avoid
      // inventing a turn boundary while a provider may still be working silently.
      //
      // Guard: only emit when we are still waiting (i.e. no idle was already observed), there are
      // no active tool calls, and we have *not yet observed any session/update traffic* for this prompt.
      scheduleNoUpdateCompletionIfNeeded();

      return {
        kind: 'exact_final_response',
        response: promptResponse as PromptResponse,
      };

    } catch (error) {
      if (!promptErrorHandled) handlePromptError(error);
      throw toAcpPromptSubmissionPhaseError('effect_may_have_occurred', error);
    }
  }

  async sendSteerPrompt(
    sessionId: SessionId,
    prompt: string,
    options?: InFlightSteerPromptOptions,
  ): Promise<void> {
    await this.sendSteerPromptWithEvidence(sessionId, prompt, options);
  }

  async sendSteerPromptWithEvidence(
    sessionId: SessionId,
    prompt: string,
    options?: InFlightSteerPromptOptions,
    purpose: 'steer' | 'continuation' = 'steer',
  ): Promise<AcpPromptSubmissionEvidence> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }
    if (!this.connection || !this.acpSessionId) {
      throw new Error('Session not started');
    }

    const normalizedSessionId = readNonBlankOpaqueIdentifier(sessionId) ?? '';
    if (!normalizedSessionId) {
      throw new Error('Session ID is required');
    }
    if (normalizedSessionId !== this.acpSessionId) {
      throw new Error('Session ID does not match the active ACP session');
    }

    const connection = this.connection;
    const turnGeneration = this.turnGeneration;
    const cancellationAtAdmission = this.sessionCancellation;
    // Native extensions may queue input between turns; projection must not outlive a turn that was open.
    const turnWasClosed = this.isTurnGenerationClosed(turnGeneration);
    const { metadata, ...deliveryIdentity } = options ?? {};
    const content = await buildAcpPromptContentBlocks({
      cwd: this.options.cwd,
      text: prompt,
      metadata,
    });
    if (
      this.disposed
      || cancellationAtAdmission
      || this.sessionCancellation
      || this.connection !== connection
      || this.acpSessionId !== normalizedSessionId
      || this.turnGeneration !== turnGeneration
      || (!turnWasClosed && this.isTurnGenerationClosed(turnGeneration))
    ) {
      throw toAcpPromptSubmissionPhaseError(
        'rejected_before_effect',
        new Error('ACP steer is no longer current'),
      );
    }
    if (this.options.inFlightSteer) {
      const response = await connection.peer.requestExtension(
        this.options.inFlightSteer.method,
        this.options.inFlightSteer.buildParams({
          sessionId: normalizedSessionId,
          prompt,
          content,
          ...(options === undefined ? {} : { deliveryIdentity }),
        }),
      );
      if (!this.options.inFlightSteer.isAccepted(response)) {
        throw new Error(`${this.options.agentName} in-flight steer extension did not accept input`);
      }
      return { kind: 'accepted_without_exact_final_response' };
    }

    const promptRequest: PromptRequest = {
      sessionId: this.acpSessionId,
      prompt: content,
    };

    // Intentionally do not toggle `waitingForResponse` or tool-call counters here.
    // This method is used for in-flight steering while a primary prompt is already running.
    const transportWriteReceipt = this.createAcpPromptTransportWriteReceipt(this.acpSessionId);
    const transportWriteSentinel = Symbol('acp-steer-transport-write');
    const promptPromise = connection.peer.prompt(promptRequest);
    this.outstandingSteerPrompts.set(promptPromise, turnGeneration);
    const finalResponseEvidence = promptPromise.then(
      (response): AcpPromptExactFinalResponseEvidence => {
        this.outstandingSteerPrompts.delete(promptPromise);
        const stopReason = readPromptStopReason(response);
        const accepted = stopReason !== null
          && (purpose === 'continuation' || (stopReason !== 'refusal' && stopReason !== 'cancelled'));
        // A provider continuation owns its own turn completion.
        if (this.providerTurn?.generation !== turnGeneration) {
          if (accepted) {
            this.handlePromptResponseForTurn(response, turnGeneration, () => {}, 'steer');
          } else {
            this.settlePromptTurnOutcome(null, turnGeneration);
          }
        }
        if (!accepted) {
          throw toAcpPromptSubmissionPhaseError(
            'effect_may_have_occurred',
            new Error(`ACP steer did not confirm delivery (${stopReason ?? 'missing stop reason'})`),
          );
        }
        return { kind: 'exact_final_response', response };
      },
      (error: unknown) => {
        this.outstandingSteerPrompts.delete(promptPromise);
        if (isAcpRequestError(error)) {
          if (this.providerTurn?.generation !== turnGeneration) {
            this.settlePromptTurnOutcome(null, turnGeneration);
          }
          if (this.isTurnGenerationAwaitingAnswer(turnGeneration)) this.inFlightSteerHeldTurnGeneration = turnGeneration;
          // JSON-RPC request validation establishes that the provider never ran the steer.
          const phase = error.code === -32600 || error.code === -32601 || error.code === -32602
            ? 'rejected_before_effect'
            : 'effect_may_have_occurred';
          throw toAcpPromptSubmissionPhaseError(phase, error);
        }
        if (this.isTurnGenerationAwaitingAnswer(turnGeneration)) {
          const normalizedError = error instanceof Error ? error : new Error(String(error));
          this.failPendingResponseWait(normalizedError);
          this.emit({ type: 'status', status: 'error', detail: normalizedError.message, error: normalizedError });
        }
        throw toAcpPromptSubmissionPhaseError('effect_may_have_occurred', error);
      },
    );
    // The compatibility method can return after transport custody before an observer uses this evidence.
    void finalResponseEvidence.catch(() => {});
    let outcome: AcpPromptExactFinalResponseEvidence | typeof transportWriteSentinel;
    try {
      outcome = await Promise.race([
        finalResponseEvidence,
        transportWriteReceipt.written.then(
          (): typeof transportWriteSentinel => transportWriteSentinel,
        ),
      ]);
    } catch (error) {
      transportWriteReceipt.cancel();
      throw error;
    }
    if (outcome !== transportWriteSentinel) {
      transportWriteReceipt.cancel();
      return outcome;
    }
    return { kind: 'effect_may_have_occurred', finalResponseEvidence };
  }

  async setSessionMode(sessionId: SessionId, modeId: string): Promise<void> {
    if (this.options.sessionModesEnabled === false) {
      throw SessionControlApplyError.definitive(new Error('Session modes are disabled by provider policy'));
    }
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }
    if (!this.connection || !this.acpSessionId) {
      throw new Error('Session not started');
    }

    const normalizedSessionId = readNonBlankOpaqueIdentifier(sessionId) ?? '';
    if (!normalizedSessionId) {
      throw new Error('Session ID is required');
    }
    if (normalizedSessionId !== this.acpSessionId) {
      throw new Error('Session ID does not match the active ACP session');
    }
    const normalizedModeId = readNonBlankSessionControlIdentifier(modeId) ?? '';
    if (!normalizedModeId) {
      throw new Error('Mode ID is required');
    }
    if (this.options.isSessionModeAllowed) {
      if (!this.sessionModeState?.availableModes.some((mode) => mode.id === normalizedModeId)) {
        throw SessionControlApplyError.definitive(new Error('Session mode is unavailable or disabled by provider policy'));
      }
      if (this.sessionModeState.currentModeId === normalizedModeId) return;
    }

    const request: SetSessionModeRequest = { sessionId: normalizedSessionId, modeId: normalizedModeId };
    await applyAcpSessionControl(() => this.connection!.peer.setSessionMode(request));

    if (this.options.isSessionModeAllowed) {
      this.publishRestrictedSessionMode(normalizedModeId);
      return;
    }

    if (this.sessionModeState) {
      this.sessionModeState = { ...this.sessionModeState, currentModeId: normalizedModeId };
    }

    this.emit({ type: 'event', name: 'current_mode_update', payload: { currentModeId: normalizedModeId } });
  }

  async clearSessionModeOverride(sessionId: SessionId): Promise<void> {
    const initialModeId = this.options.initialSessionModeId;
    if (this.options.isSessionModeAllowed && initialModeId && this.sessionModeState) {
      await this.setSessionMode(sessionId, initialModeId);
    }
  }

  async setSessionModel(
    sessionId: SessionId,
    modelId: string,
    requestMeta?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }
    if (!this.connection || !this.acpSessionId) {
      throw new Error('Session not started');
    }

    const normalizedSessionId = readNonBlankOpaqueIdentifier(sessionId) ?? '';
    if (!normalizedSessionId) {
      throw new Error('Session ID is required');
    }
    if (normalizedSessionId !== this.acpSessionId) {
      throw new Error('Session ID does not match the active ACP session');
    }

    const normalizedModelId = readNonBlankSessionControlIdentifier(modelId) ?? '';
    if (!normalizedModelId) {
      throw new Error('Model ID is required');
    }

    let modelUpdate: ReturnType<NonNullable<AcpSessionModelAdapter['resolveModelUpdate']>>;
    try {
      modelUpdate = this.options.sessionModelAdapter?.resolveModelUpdate?.({
        modelId: normalizedModelId,
        modelState: this.sessionModelState,
      });
    } catch (error) {
      throw SessionControlApplyError.definitive(error);
    }
    const providerModelId = modelUpdate?.modelId ?? normalizedModelId;
    const providerRequestMeta = modelUpdate?.requestMeta ?? requestMeta;

    await applyAcpSessionControl(() => this.connection!.peer.setSessionModelLegacy({
      sessionId: normalizedSessionId,
      modelId: providerModelId,
      ...(providerRequestMeta && Object.keys(providerRequestMeta).length > 0 ? { _meta: providerRequestMeta } : {}),
    }));

    const projectedModelId = this.options.sessionModelAdapter?.projectModelId?.({
      modelId: providerModelId,
      modelState: this.sessionModelState,
    })
      ?? normalizedModelId;
    if (this.sessionModelState?.currentModelId === projectedModelId) return;
    if (this.sessionModelState) {
      this.sessionModelState = { ...this.sessionModelState, currentModelId: projectedModelId };
    }

    this.emit({
      type: 'event',
      name: 'current_model_update',
      payload: { currentModelId: projectedModelId, modelEvidence: 'request_ack' },
    });
  }

  /**
   * Wait for the response to complete (idle status after all chunks received)
   * Call this after sendPrompt to wait for Gemini to finish responding
   */
  private clearTrackedToolCall(
    toolCallId: string,
    reason: string,
    options?: Readonly<{ deferIdle?: boolean }>,
  ): void {
    const wasActive = this.toolCalls.cancel(toolCallId);
    if (wasActive) {
      logger.debug(
        `[AcpBackend] Cancelled tracked tool call ${toolCallId} after ${reason}. Active tool calls: ${this.toolCalls.activeSize}`,
      );
    }
    if (this.toolCalls.activeSize === 0) {
      if (options?.deferIdle) {
        this.scheduleIdleStatusAfterToolCompletion();
      } else {
        this.emitIdleStatus();
      }
    }
  }

  async waitForResponseComplete(timeoutMs?: number | null): Promise<AcpTurnOutcome | void>;
  async waitForResponseComplete(timeoutMs?: number | null): Promise<AcpTurnOutcome | void> {
    if (this.responseCompletionError) {
      throw this.responseCompletionError;
    }
    if (this.pendingTurnOutcome) {
      const outcome = this.pendingTurnOutcome;
      this.pendingTurnOutcome = null;
      return outcome;
    }
    if (!this.waitingForResponse) {
      return; // Already completed or no prompt sent
    }

    return new Promise<AcpTurnOutcome | void>((resolve, reject) => {
      const rejectTimeout = () => {
        const error = new Error('Timeout waiting for response to complete');
        this.idleResolver = null;
        this.idleRejecter = null;
        this.waitingForResponse = false;
        this.providerTurn = null;
        if (this.promptCompletionSettlement?.generation === this.turnGeneration) {
          this.promptCompletionSettlement = null;
        }
        this.dispatchedPromptTurnGeneration = null;
        this.pendingPromptResponseTurnGeneration = null;
        this.idleStatusDeferredUntilPromptResponse = false;
        this.closeCurrentTurnGeneration();
        this.lastTurnOutcome = { kind: 'failed', error };
        this.abortPendingPermissionsForCurrentTurn('ACP response wait timeout');
        this.abortPendingExtensionHandlers('ACP response wait timeout');
        this.clearActiveToolCallStateForTerminalTurn('response wait timeout');
        this.clearResponseCompletionTimeout();
        reject(error);
      };

      // Treat the timeout as a stall budget. While the agent continues emitting session/update
      // traffic, `handleSessionUpdate()` will keep bumping this timeout forward.
      const stallTimeoutMs =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? Math.trunc(timeoutMs)
          : null;
      if (typeof stallTimeoutMs === 'number') {
        this.responseCompletionTimeoutMs = stallTimeoutMs;
        this.responseCompletionTimeoutRejecter = rejectTimeout;
        this.bumpResponseCompletionTimeout();
      } else {
        this.clearResponseCompletionTimeout();
        this.responseCompletionTimeoutMs = null;
        this.responseCompletionTimeoutRejecter = null;
      }

      this.idleResolver = (outcome?: AcpTurnOutcome) => {
        this.clearResponseCompletionTimeout();
        this.idleResolver = null;
        this.idleRejecter = null;
        this.waitingForResponse = false;
        this.providerTurn = null;
        resolve(outcome);
      };
      this.idleRejecter = (error: Error) => {
        this.clearResponseCompletionTimeout();
        this.idleResolver = null;
        this.idleRejecter = null;
        this.waitingForResponse = false;
        this.providerTurn = null;
        reject(error);
      };
    });
  }

  /**
   * Helper to emit idle status and resolve any waiting promises
   */
  private finalizeIdleStatus(): void {
    if (this.postPromptCompletionIdleTimeout) {
      clearTimeout(this.postPromptCompletionIdleTimeout);
      this.postPromptCompletionIdleTimeout = null;
    }
    if (this.postIdleWithoutAssistantMessageTimeout) {
      clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
      this.postIdleWithoutAssistantMessageTimeout = null;
    }
    this.clearResponseCompletionTimeout();
    this.emit({ type: 'status', status: 'idle', turnFinished: this.waitingForResponse ? true : undefined });
    this.clearActiveToolCallStateForTerminalTurn('idle finalization');
    this.closeCurrentTurnGeneration();
    // Avoid races where the idle signal arrives before `waitForResponseComplete()` starts waiting.
    // In that case, `idleResolver` is still null, so we must also clear `waitingForResponse` here.
    this.waitingForResponse = false;
    // Resolve any waiting promises
    if (this.idleResolver) {
      logger.debug('[AcpBackend] Resolving idle waiter');
      this.idleResolver();
    }
  }

  /**
   * Apply foreground idle heuristics only when no provider continuation owns completion and every
   * session/prompt of the turn (primary and steers) has answered. A superseding agent answers the
   * primary prompt as soon as a steer arrives, so the steer's own response is the turn's end.
   */
  private emitIdleStatus(): void {
    if (this.providerTurn) return;
    if (
      this.waitingForResponse &&
      (this.pendingPromptResponseTurnGeneration === this.turnGeneration
        || this.hasOutstandingSteerPrompts(this.turnGeneration))
    ) {
      this.idleStatusDeferredUntilPromptResponse = true;
      logger.debug('[AcpBackend] Deferring idle status until prompt response arrives');
      return;
    }

    const idleWithoutAssistantMessageTimeoutMs = resolveIdleWithoutAssistantMessageTimeoutMs(this.transport);
    const shouldDelayIdleResolution =
      this.waitingForResponse
      && !this.sawAssistantMessageSincePrompt
      && idleWithoutAssistantMessageTimeoutMs > 0;

    if (shouldDelayIdleResolution) {
      if (this.postIdleWithoutAssistantMessageTimeout) {
        clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
      }
      logger.debug(
        `[AcpBackend] Delaying idle resolution for ${idleWithoutAssistantMessageTimeoutMs}ms because no assistant message chunk has arrived yet`,
      );
      this.postIdleWithoutAssistantMessageTimeout = setTimeout(() => {
        this.postIdleWithoutAssistantMessageTimeout = null;
        if (this.responseCompletionError) return;
        if (!this.waitingForResponse) return;
        if (this.toolCalls.activeSize > 0) return;
        if (this.sawAssistantMessageSincePrompt) return;
        logger.debug('[AcpBackend] Assistant message still absent after idle grace; finalizing idle status');
        this.finalizeIdleStatus();
      }, idleWithoutAssistantMessageTimeoutMs);
      this.postIdleWithoutAssistantMessageTimeout.unref?.();
      return;
    }

    this.finalizeIdleStatus();
  }

  /** Schedule foreground quiet-period completion without allowing tool inactivity to end a journal-owned continuation. */
  private scheduleIdleStatusAfterToolCompletion(): void {
    if (this.providerTurn) return;
    if (this.toolCalls.activeSize > 0) return;

    if (!this.waitingForResponse) {
      this.emitIdleStatus();
      return;
    }

    this.scheduleResponseIdleTimeout(() => {
      if (this.toolCalls.activeSize > 0) {
        logger.debug('[AcpBackend] Skipping post-tool idle emission because a tool call became active again');
        return;
      }
      logger.debug('[AcpBackend] Post-tool quiet period elapsed, emitting idle status');
      this.emitIdleStatus();
    }, resolvePostToolCallIdleTimeoutMs(this.transport));
  }

  private scheduleResponseIdleTimeout(callback: () => void, ms: number): void {
    if (this.idleTimeout) clearTimeout(this.idleTimeout);
    this.idleStatusDeferredUntilPromptResponse = false;
    const turnGeneration = this.turnGeneration;
    this.idleTimeout = setTimeout(() => {
      if (turnGeneration !== this.turnGeneration) return;
      this.idleTimeout = null;
      callback();
    }, ms);
    this.idleTimeout.unref?.();
  }

  private settlePromptFromExtension(params: Readonly<{
    correlationId: string;
    outcome:
      | Readonly<{ kind: 'completed'; response: PromptResponse }>
      | Readonly<{ kind: 'failed'; error: Error }>;
  }>): boolean {
    const correlationId = readNonBlankOpaqueIdentifier(params.correlationId);
    const settlement = this.promptCompletionSettlement;
    if (
      !correlationId
      || !settlement
      || settlement.correlationId !== correlationId
      || settlement.generation !== this.turnGeneration
      || !this.waitingForResponse
      || this.dispatchedPromptTurnGeneration !== settlement.generation
      || this.isTurnGenerationClosed(settlement.generation)
    ) {
      return false;
    }

    if (params.outcome.kind === 'failed') {
      this.promptCompletionSettlement = null;
      this.failPendingResponseWait(params.outcome.error);
      settlement.reject(params.outcome.error);
      return true;
    }
    if (
      !this.sawSessionUpdateSincePrompt
      || this.toolCalls.activeSize > 0
      || !readPromptStopReason(params.outcome.response)
    ) {
      return false;
    }

    this.promptCompletionSettlement = null;
    if (!this.handlePromptResponseForTurn(params.outcome.response, settlement.generation, () => {})) {
      return false;
    }
    settlement.resolve(params.outcome.response);
    return true;
  }

  /**
   * Stop native work before draining revoked observers. Successor readiness still waits for
   * the plan publication barrier because an in-flight metadata write cannot be undone.
   */
  private async cancelProviderSession(sessionId: string, sessionEnding: boolean): Promise<void> {
    const activePromptRpc = this.activePromptRpc;
    const foregroundCancellation = activePromptRpc && this.connection
      ? this.connection.peer.cancel({ sessionId })
        .catch((error) => logger.debug('[AcpBackend] Error cancelling foreground before session close:', error))
      : undefined;
    this.failPendingResponseWait(makeAbortError('Cancelled by user'));
    // Revoke observation immediately, but never put native Stop behind its pending publications.
    const sourceStopped = this.stopProviderTurnSource();
    this.toolCalls.cancelAll();
    if (!this.connection) { await sourceStopped; return; }
    if (sessionEnding) {
      // dispose() closes the native session and kills the process tree next. Reopening it here
      // replays the whole provider history and re-seeds modes/commands, which only delays Stop.
      await withGracefulTeardownBound(foregroundCancellation ?? Promise.resolve());
      await sourceStopped;
      this.finalizeTurnOutcome({ kind: 'aborted', stopReason: 'cancelled' });
      this.emit({ type: 'status', status: 'stopped', detail: 'Cancelled by user' });
      return;
    }
    if (!this.negotiatedSessionCapabilities.close) {
      await this.cleanupInitializedProcessConnection({ graceMs: 250 });
      await sourceStopped;
      await this.loadSession(sessionId);
    } else {
      try {
        const outcome = await withGracefulTeardownBound(Promise.all([
          this.connection.peer.closeSession({ sessionId }),
          foregroundCancellation,
          // Close acknowledges the session, while the old prompt can still hold admission.
          activePromptRpc?.settled,
        ]));
        if (outcome === 'timed_out') {
          logger.warnFile('[AcpBackend] Native session close or foreground prompt did not settle; restarting connection');
          await this.cleanupInitializedProcessConnection({ graceMs: 250 });
          await sourceStopped;
          await this.loadSession(sessionId);
          this.finalizeTurnOutcome({ kind: 'aborted', stopReason: 'cancelled' });
          this.emit({ type: 'status', status: 'stopped', detail: 'Cancelled by user' });
          return;
        }
        await sourceStopped;
        this.replayCapture = new AcpReplayCapture();
        const response = await this.reopenSessionOnCurrentConnection({
          sessionId, cwd: this.options.cwd, mcpServers: this.buildAcpMcpServersForSessionRequest(),
        }, this.transport.getInitTimeout());
        this.lastSelectedPermissionOptionIdByToolCallId.clear();
        await this.plans.reset();
        this.toolCalls.reset();
        await this.initializeSessionControls(sessionId, response);
        this.replayCapture = null;
        await this.startProviderTurnSource();
      } catch (error) {
        this.replayCapture = null;
        await this.cleanupInitializedProcessConnection({ graceMs: 250 });
        throw error;
      }
    }
    this.finalizeTurnOutcome({ kind: 'aborted', stopReason: 'cancelled' });
    this.emit({ type: 'status', status: 'stopped', detail: 'Cancelled by user' });
  }

  /** Wait for the same cancellation settlement before another prompt can start. */
  async cancel(sessionId: SessionId, options?: AgentCancelOptions): Promise<void> {
    if (this.sessionCancellation) return this.sessionCancellation;
    const cancellation = Promise.resolve().then(() => (
      this.acpSessionId === sessionId && this.providerSource
        ? this.cancelProviderSession(sessionId, options?.sessionEnding === true)
        : this.cancelPromptTurn()
    ));
    this.sessionCancellation = cancellation;
    try {
      await cancellation;
    } finally {
      if (this.sessionCancellation === cancellation) this.sessionCancellation = null;
    }
  }

  private async cancelPromptTurn(): Promise<void> {
    const outstandingSteerPrompts = [...this.outstandingSteerPrompts.keys()];
    this.promptCompletionSettlement = null;
    if (this.waitingForResponse) {
      this.failPendingResponseWait(makeAbortError('Cancelled by user'));
    } else {
      this.abortPendingPermissionsForCurrentTurn('Cancelled by user');
      this.abortPendingExtensionHandlers('Cancelled by user');
    }
    this.plans.finalizeTurn(resolveAcpPlanTurnId(this.turnGeneration));

    if (this.postPromptCompletionIdleTimeout) {
      clearTimeout(this.postPromptCompletionIdleTimeout);
      this.postPromptCompletionIdleTimeout = null;
    }
    if (this.postIdleWithoutAssistantMessageTimeout) {
      clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
      this.postIdleWithoutAssistantMessageTimeout = null;
    }

    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }

    this.toolCalls.cancelAll();

    if (!this.connection || !this.acpSessionId) return;

    const activePromptRpc = this.activePromptRpc;
    const cancelResult = this.connection.peer
      .cancel({ sessionId: this.acpSessionId })
      .catch((error) => logger.debug('[AcpBackend] Error cancelling:', error));
    let settlementTimer: NodeJS.Timeout | null = null;
    const settledInTime = await Promise.race([
      Promise.all([
        cancelResult,
        activePromptRpc?.settled ?? Promise.resolve(),
        Promise.allSettled(outstandingSteerPrompts),
      ]).then(() => true),
      new Promise<false>((resolve) => {
        settlementTimer = setTimeout(() => resolve(false), PROMPT_CANCEL_SETTLEMENT_TIMEOUT_MS);
        settlementTimer.unref?.();
      }),
    ]);
    if (settlementTimer) clearTimeout(settlementTimer);
    if (!settledInTime) {
      logger.debug('[AcpBackend] Cancellation acknowledgement or prompt RPC did not settle; closing the ACP connection');
      await this.cleanupInitializedProcessConnection({ graceMs: 250 });
    }

    this.emit({ type: 'status', status: 'stopped', detail: 'Cancelled by user' });
  }

  /**
   * Emit permission response event for UI/logging purposes.
   *
   * **IMPORTANT:** For ACP backends, this method does NOT send the actual permission
   * response to the agent. The ACP protocol requires synchronous permission handling,
   * which is done inside the `requestPermission` RPC handler via `this.options.permissionHandler`.
   *
   * This method only emits a `permission-response` event for:
   * - UI updates (e.g., closing permission dialogs)
   * - Logging and debugging
   * - Other parts of the CLI that need to react to permission decisions
   *
   * @param requestId - The ID of the permission request
   * @param approved - Whether the permission was granted
   */
  async respondToPermission(requestId: string, approved: boolean): Promise<void> {
    logger.debug(`[AcpBackend] Permission response event (UI only): ${requestId} = ${approved}`);
    this.emit({ type: 'permission-response', id: requestId, approved });
  }

  async dispose(options?: Readonly<{ preserveProviderSession: boolean }>): Promise<void> {
    if (this.disposePromise) return await this.disposePromise;
    this.disposed = true;
    this.disposePromise = Promise.resolve().then(() => this.disposeResources(options?.preserveProviderSession === true));
    return await this.disposePromise;
  }

  /** Revoke observation and release native resources even if observer cleanup fails; optionally preserve the provider session for handoff. */
  private async disposeResources(preserveProviderSession: boolean): Promise<void> {
    logger.debug('[AcpBackend] Disposing backend');
    const sourceStopped = this.stopProviderTurnSource();

    if (this.waitingForResponse || this.responseCompletionTimeout) {
      this.failPendingResponseWait(makeAbortError('Backend disposed'));
      this.clearResponseCompletionTimeout();
    } else {
      this.abortPendingExtensionHandlers('Backend disposed');
    }

    try {
      await this.stderrAppender?.close();
    } catch {
      // ignore
    } finally {
      this.stderrAppender = null;
    }

    // Try graceful shutdown first
    if (!preserveProviderSession && this.connection && this.acpSessionId) {
      try {
        // Send cancel to stop any ongoing work
        await withGracefulTeardownBound(this.connection.peer.cancel({ sessionId: this.acpSessionId }));
      } catch (error) {
        logger.debug('[AcpBackend] Error during graceful shutdown:', error);
      }
      // Killing the local process only releases local resources. An agent that advertises
      // `session/close` owns session resources beyond this process (a remote/cloud session, a
      // shared worker), so release them explicitly before the transport goes away.
      if (this.negotiatedSessionCapabilities.close) {
        try {
          await withGracefulTeardownBound(this.connection.peer.closeSession({ sessionId: this.acpSessionId }));
        } catch (error) {
          logger.debug('[AcpBackend] Error closing ACP session during shutdown:', error);
        }
      }
    }

    const connection = this.connection;
    connection?.close();

    // Kill the whole process tree (some ACP CLIs spawn child processes).
    if (this.process) {
      try {
        await killProcessTree(this.process, { graceMs: 1000 });
      } catch (error) {
        logger.debug('[AcpBackend] Failed to kill process tree (non-fatal):', error);
      } finally {
        this.process = null;
      }
    }
    await connection?.closed.catch(() => undefined);
    await this.cleanupPreparedProcessLaunch();
    await sourceStopped;

    // Clear timeouts
    if (this.postPromptCompletionIdleTimeout) {
      clearTimeout(this.postPromptCompletionIdleTimeout);
      this.postPromptCompletionIdleTimeout = null;
    }
    if (this.postIdleWithoutAssistantMessageTimeout) {
      clearTimeout(this.postIdleWithoutAssistantMessageTimeout);
      this.postIdleWithoutAssistantMessageTimeout = null;
    }
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }
    // Clear state
    this.listeners = [];
    this.providerTurnEventListeners.clear();
    this.connection = null;
    this.acpSessionId = null;
    this.negotiatedSessionCapabilities = NO_NEGOTIATED_ACP_SESSION_CAPABILITIES;
    this.negotiatedMcpCapabilities = null;
    this.toolCalls.dispose();
    await this.plans.reset();
    this.planStatePublisher = null;
    this.pendingPermissions.clear();
    this.permissionToToolCallMap.clear();
    this.lastSelectedPermissionOptionIdByToolCallId.clear();
    this.pendingTurnOutcome = null;
    this.lastTurnOutcome = null;
    this.closedTurnGeneration = null;
    this.outstandingSteerPrompts.clear();
    this.deferredPromptTurnOutcome = null;
    this.promptCompletionSettlement = null;
    this.activePromptRpc = null;
    this.dispatchedPromptTurnGeneration = null;
    this.pendingPromptResponseTurnGeneration = null;
    this.idleStatusDeferredUntilPromptResponse = false;
  }
}
