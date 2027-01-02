import type { ConnectedAccountServiceKey } from '@happier-dev/plugin-sdk/connected-accounts';
import { projectSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import { buildAgentResumeStateMissingDiagnostic, parseMcpToolWireNameV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { createMcpCatalogPermissionChoiceV1, type InteractionTransientApprovalAuthorRequestV1 } from '@happier-dev/plugin-sdk/interactions';
import { PI_PROVIDER_ID } from '../../providerBinding.js';
import { randomUUID } from 'node:crypto';
import { basename, isAbsolute, join } from 'node:path';
import { stat } from 'node:fs/promises';
import { createPiTerminalBridge, PI_TERMINAL_OBSERVATION_LOST, PiTerminalWriterOpenError } from '../terminal/bridge.js';
import { piTerminalPresentation } from '../terminal/attachDescriptor.js';
import { disposeFailedPiOpenResource } from '../failedOpenCleanup.js';
import { isPluginError, PluginError, redactBugReportSensitiveText } from '@happier-dev/plugin-sdk';
import { PI_PROVIDER_SECRET_ENV_KEY } from '../../launchEnvironment.js';
import { createSecureTempDirectorySync, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';
import { buildPiModelDiscoveryExtensionSource, parsePiModelDiscoveryRecord } from '../../models/discoveryExtension.js';
import { parsePiModelId } from '../../models/catalog.js';

import type {
  AgentExecutionRunConversationSendOptionsV1,
  AgentModelImageInput,
  AgentSessionActiveInputService,
  AgentSessionCancelResult,
  AgentSessionCompactRequest,
  AgentSessionConfigurationSnapshot,
  AgentSessionInputFilesService,
  AgentSessionRuntime,
  AgentSessionRuntimeEvent,
  AgentSessionSendRequest,
  AgentSessionModelsService,
  AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema, canPublishSessionResumeIdentity, readDistinctNativeForkChildSessionId, resolvePromptCacheLastUseAtMs } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type {
  ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import type {
  LoggerService as PluginLoggerService,
  PluginServices,
} from '@happier-dev/plugin-sdk';
import { raceWithTimeout } from '@happier-dev/plugin-sdk/async';
import {
  normalizeSlashCommandName,
  readSessionStartupFailurePreview,
  SessionCapabilityNoticeV1Schema,
  type SessionCapabilityNoticeV1,
} from '@happier-dev/plugin-sdk/sessions';
import {
  AgentInputImageUnavailableError,
  createAgentSessionPreAdmissionBuffer,
  createAgentSessionPreAdmissionOutput,
  publishAgentSessionInputCustody,
  type AgentSessionPreAdmissionBuffer,
  readAgentInputImageReferences,
  resolveVerifiedAgentInputImages,
  STEER_REQUIRES_OWN_TURN,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { PI_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '../../auth/services/requestAuth/index.js';
import { describeOpenedPiTranscriptSource } from '../../externalSessions/source.js';
import { normalizePiThinkingLevel, PI_THINKING_LEVEL_ENV, resolvePiThinkingLevelFromEnv } from '../../../protocol/thinking.js';
import { buildPiRpcLaunch, readPiConnectedServiceIdFromEnv, readPiSessionStoreEnvironment, resolvePiRpcSessionDirectory, supportsPiRegularTuiMode } from './args.js';
import {
  createPiJsonStreamRpcClient,
  PiRpcNegativeAcknowledgementError,
  PiRpcProcessExitError,
  type PiJsonStreamRpcClient,
} from './client.js';
import {
  createPiRuntimeEventProjector,
  extractAssistantText,
  readPiProviderTurnId,
  readPiRuntimeRecordType,
  type PiRuntimeEvent,
} from './events.js';
import {
  classifyPiAgentEndBoundary, readLeadingPiExtensionCommandName, readPiAgentEndStopReason, supportsPiAgentSettled,
  supportsPiExtensionCommandStartHook, supportsPiUserMessageTemplateExpansion,
} from './lifecycle.js';
import {
  forkPiNativeTurn,
  PI_TURN_CHECKPOINT_RECORD_TYPE,
  PI_TURN_FORK_RESULT_TYPE,
  readPiTurnEntryCheckpoint,
  readPiTurnForkResult,
  type PiNativeTurnFork,
  type PiTurnEntryCheckpoint,
} from './turnFork.js';
import {
  createPiTurnRollbackControl,
  PI_TURN_ROLLBACK_COMMAND,
  PI_TURN_ROLLBACK_RESULT_TYPE,
  readPiTurnRollbackResult,
} from './turnRollback.js';
import {
  buildPiProviderFailureLogEvidence,
  projectSettledPiProviderFailure,
  readPiProviderFailureDiagnostic,
  readPiPromptRejectionDiagnostic,
  type PiProviderFailureDiagnostic,
  type PiProviderFailureLogEvidence,
} from './providerFailureDiagnostic.js';
import {
  PiRequestAuthCompatibilityError,
  resolvePiRequestAuthCompatibility,
} from './requestAuthCompatibility.js';
import type { PiPermissionMode, PiRpcImage, PiRpcStateData } from './types.js';
import { buildPiToolsForPermissionMode, readPiToolListRefusal, resolvePiConfiguredPermissionMode, resolvePiEffectiveLaunchPermissionPolicy } from './permissions.js';
import { createPiSessionModelsSource } from '../modelsSource.js';
import { createPiSessionStatsUsageProjector, projectPiAssistantUsage } from './usage.js';
import { AGENT_DEFINITION } from '../../definition.js';
import {
  buildPiExtensionUiQuestionRequest,
  buildPiExtensionUiResponse,
  parsePiBlockingExtensionUiRequest,
  parsePiExtensionUserInput,
  type PiBlockingExtensionUiRequest,
  type PiExtensionUiResponse,
} from './extensionUi.js';
import { PI_ASSISTANT_USAGE_RECORD_TYPE, PI_MCP_APPROVAL_CALL_PREFIX, PI_MCP_CAPABILITY_NOTICE_RECORD_TYPE, PI_MCP_DELIVERY_RECORD_TYPE } from '../../tools/extensionSource.js';
import { preparePiHappierToolsExtension, type PreparedPiHappierToolsExtension } from '../../tools/assets.js';

const PI_VERSION_PROBE_TIMEOUT_MS = 30_000;
// Session opening is one provider-lifecycle operation. Keep every RPC in that
// sequence under the same budget so an inner acknowledgement cannot abandon a
// valid cold start before the owning open operation is allowed to settle.
const PI_SESSION_OPEN_TIMEOUT_MS = 5 * 60_000;

class PiSessionOpenTimeoutError extends Error {
  readonly code = 'pi_session_open_timeout';

  constructor(readonly phase: string) {
    super(`Pi session open timed out during ${phase} after ${PI_SESSION_OPEN_TIMEOUT_MS}ms`);
    this.name = 'PiSessionOpenTimeoutError';
  }
}

export type PiSessionOpenLifecycle = Readonly<{
  signal: AbortSignal;
  isOpening(): boolean;
  remainingMs(phase: string, maximumMs?: number): number;
  waitFor<T>(
    operation: Promise<T>,
    phase?: string,
    disposeLateResult?: (value: T) => void | Promise<void>,
  ): Promise<T>;
  dispose(): void;
}>;

export function createPiSessionOpenLifecycle(params: Readonly<{
  signal?: AbortSignal;
  onLateCleanupError?: (error: unknown) => void;
}> = {}): PiSessionOpenLifecycle {
  const startedAtMs = Date.now();
  const controller = new AbortController();
  let currentPhase = 'session open';
  let disposed = false;
  const abortFromParent = () => controller.abort(params.signal?.reason);
  if (params.signal?.aborted) abortFromParent();
  else params.signal?.addEventListener('abort', abortFromParent, { once: true });
  const timeout = setTimeout(() => {
    controller.abort(new PiSessionOpenTimeoutError(currentPhase));
  }, PI_SESSION_OPEN_TIMEOUT_MS);
  timeout.unref?.();

  const readAbortError = (): Error => {
    return controller.signal.reason instanceof Error
      ? controller.signal.reason
      : new Error(`Pi session open was cancelled during ${currentPhase}`);
  };
  const remainingMs = (phase: string, maximumMs?: number): number => {
    currentPhase = phase;
    if (controller.signal.aborted) throw readAbortError();
    const remaining = PI_SESSION_OPEN_TIMEOUT_MS - (Date.now() - startedAtMs);
    if (remaining <= 0) throw new PiSessionOpenTimeoutError(phase);
    return maximumMs === undefined ? remaining : Math.min(remaining, maximumMs);
  };
  return Object.freeze({
    signal: controller.signal,
    isOpening: () => !disposed && !controller.signal.aborted,
    remainingMs,
    async waitFor<T>(operation: Promise<T>, phase = currentPhase, disposeLateResult?: (value: T) => void | Promise<void>) {
      remainingMs(phase);
      return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const settle = (callback: () => void) => {
          if (settled) return false;
          settled = true;
          controller.signal.removeEventListener('abort', onAbort);
          callback();
          return true;
        };
        const onAbort = () => settle(() => reject(readAbortError()));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        if (controller.signal.aborted) onAbort();
        void operation.then(
          (value) => {
            if (settle(() => resolve(value))) return;
            if (!disposeLateResult) return;
            void Promise.resolve(disposeLateResult(value)).catch((error) => {
              params.onLateCleanupError?.(error);
            });
          },
          (error: unknown) => {
            settle(() => reject(error));
          },
        );
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timeout);
      params.signal?.removeEventListener('abort', abortFromParent);
    },
  });
}

type PiRuntimeOperationsParams = Readonly<{
  skills?: AgentSessionOpenRequest['skills'];
  services: Pick<PluginServices, 'exec'> & Readonly<{
    interactions: Pick<PluginServices['interactions'], 'askQuestions' | 'requestApproval'>;
  }>;
  models?: AgentSessionModelsService;
  activeInput?: AgentSessionActiveInputService;
  inputFiles?: AgentSessionInputFilesService;
  logger: PluginLoggerService;
  cwd: string;
  env: Readonly<Record<string, string>>;
  providerModelId?: string;
  nativeModelServices?: ReadonlyMap<string, ConnectedAccountServiceKey>;
  providerConnectionId?: string;
  providerModelImageInput?: AgentModelImageInput;
  unsetEnvKeys?: readonly string[];
  permissionMode?: PiPermissionMode;
  workspaceWrites?: NonNullable<AgentSessionOpenRequest['configuration']>['workspaceWrites'];
  initialSessionId?: string | null;
  /** The host's `adoptsHeldAgent`: this runner adopts a held Pi that may be mid-turn. */
  adoptsHeldAgent?: boolean;
  /**
   * The host's native Agent launch qualifier: Pi runs in the Session holder and roots the Session's
   * Agent tree, so the Session MCP endpoint admits its Happier tools bridge by kernel peer proof.
   */
  nativeLaunch?: NonNullable<Parameters<PluginServices['exec']['clients']['spawn']>[1]>['nativeLaunch'];
  resumeSessionSelector?: string | null;
  resumeProviderSessionId?: string | null;
  forkSourceProviderSessionId?: string;
  nativeTurnFork?: PiNativeTurnFork;
  sessionId: string;
  eagerStart?: boolean;
  nativeTerminal?: boolean;
  terminalWriterNotice?: string;
  publishTerminalWriterNotice?(message: string): Promise<void>;
  sessionOpenLifecycle?: PiSessionOpenLifecycle;
  happierToolsExtension?: Pick<PreparedPiHappierToolsExtension,
    'extensionPath' | 'configPath' | 'setNativeToolSelection' | 'confirmNativeToolSelection'>
    & Partial<Pick<PreparedPiHappierToolsExtension, 'nativeToolSelection' | 'nativeToolSelectionAwaitsStart'>>;
  mcpServersStrictMode?: boolean;
  mcpServerNames?: readonly string[];
  publishCapabilityNotice?: (notice: SessionCapabilityNoticeV1) => Promise<void>;
}>;

type PiAvailableCommand = Readonly<{
  name: string;
  description?: string;
}>;

type PiConversationEventHandler = (event: PiRuntimeEvent) => void;
type RuntimeEventPublisher = (event: PiRuntimeEvent) => void;

type ActiveTurnState = Readonly<{
  turnId: string;
  agentTurnId: string | null;
  confirmNativeTools?: () => void;
}>;

type PendingCompletion = Readonly<{
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}>;

type PendingPromptAdmission = {
  turnId: string;
  turnStartedAtMs: number;
  onAccepted: () => void;
  bufferedRecords: AgentSessionPreAdmissionBuffer<Readonly<{
    record: Readonly<Record<string, unknown>>;
    observedAtMs: number;
  }>>;
  /**
   * Cancellation reason once an abort for this exact admission has been
   * acknowledged while the admission was still awaiting its own prompt
   * acknowledgement. A late prompt ACK then begins the turn only to settle it
   * cancelled; `null` leaves the ordinary admission flow untouched.
   */
  cancelledReason: PendingCancellation['reason'] | null;
};

type PendingCancellation = {
  turnId: string;
  reason: 'user' | 'hostShutdown' | 'sessionDispose' | 'runtimeRecovery';
  finalBoundaryObserved: boolean;
  finalBoundaryAgentTurnId: string | null;
};

type PiNativeToolUpdate = Readonly<{
  narrows: boolean;
  apply?: () => Promise<void>;
  confirm?: () => void;
}>;

type PiRuntimeTurnOperations = Readonly<{
  beginTurnLifecycle(turnId?: string): void;
  openSession(
    resume?: Readonly<{
      selector: string;
      providerSessionId: string;
    }>,
    lifecycle?: PiSessionOpenLifecycle,
  ): Promise<string | null>;
  sendTurnPrompt(
    prompt: string,
    turnId: string,
    delivery?: 'followUp',
    onAccepted?: () => void,
    images?: PiRpcImage[],
    signal?: AbortSignal,
    prepareNativeTools?: () => PiNativeToolUpdate | undefined,
  ): Promise<ReturnType<typeof diagnostic> | void>;
  steerInFlightTurn(request: AgentSessionSendRequest, message: string, images?: PiRpcImage[]): Promise<void>;
  waitForTurnCompletion(opts?: Readonly<Record<string, unknown>>): Promise<void>;
  subscribeRuntimeEvents(handler: PiConversationEventHandler, replayStartupEvents?: boolean): () => void;
  /**
   * Cancel the exact tracked Pi turn (active or in-flight admission).
   * A stale or replayed request reports `notRunning` without aborting Pi.
   */
  cancelTurn(
    turnId: string,
    reason: PendingCancellation['reason'],
  ): Promise<AgentSessionCancelResult>;
  readSessionIdentity(): PiOpenedSessionIdentity;
  updateSessionRuntimeConfig(update: AgentSessionConfigurationSnapshot): Promise<readonly string[]>;
  compactContext(request: AgentSessionCompactRequest): Promise<void>;
  abortCompaction(): Promise<void>;
  publishRuntimeEvent(event: PiRuntimeEvent): void;
  resetOrDisposeRuntime(): Promise<void>;
}>;

type PiRuntimeFailureEvent = Extract<PiRuntimeEvent, { kind: 'runtime-ended' }> & Readonly<{
  diagnostic: PluginDiagnosticData;
}>;

type RuntimeOperationsWithRecordHandler = PiRuntimeTurnOperations & Readonly<{
  recordToolRefusal(turnId: string | undefined): void;
  adoptTerminalIdentity(identity: PiOpenedSessionIdentity): boolean;
  verifyTerminalHandoffIdle(): void;
  hasActiveInput(): boolean;
  handleRuntimeRecord(record: Readonly<Record<string, unknown>>): void;
  handleProcessExit(result: Parameters<Parameters<PiJsonStreamRpcClient['onExit']>[0]>[0]): void;
  handleRuntimeFailure(event: PiRuntimeFailureEvent, failure?: Error): void;
}>;

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

class PiRpcSubmissionOutcomeUnknownError extends Error {
  readonly kind = 'possible_write';
  readonly failureCause: ReturnType<typeof projectSessionRuntimeFailureCause>;

  constructor(error: Error) {
    super('Pi did not confirm whether it accepted this message.', { cause: error });
    this.failureCause = projectSessionRuntimeFailureCause(error, 'turn_start', 'agent.turn');
    this.name = 'PiRpcSubmissionOutcomeUnknownError';
  }
}

function classifyPiRpcSubmissionFailure(error: Error): Error {
  return error instanceof PiRpcNegativeAcknowledgementError || error instanceof PiTerminalWriterOpenError
    ? error
    : new PiRpcSubmissionOutcomeUnknownError(error);
}

function readPiMissingResumeDiagnostic(error: unknown, selector: string | null | undefined): PluginDiagnosticData | undefined {
  if (!selector || !(error instanceof PiRpcProcessExitError)) return undefined;
  const startup = error.readStartupStderr();
  const refusal = redactBugReportSensitiveText(`No session found matching '${selector}'`);
  if (!startup || !startup.stderrTail.split(/\r?\n/).some(line => line.trim() === refusal)) return undefined;
  const missing = buildAgentResumeStateMissingDiagnostic({ providerErrorCode: error.code });
  return { ...missing, message: readSessionStartupFailurePreview(missing.code) ?? missing.code };
}

/** `reason` is the model provider's own redacted sentence; the text of any other error stays out. */
function diagnostic(code: string, message: string, error?: unknown, reason?: string) {
  const failureCause = projectSessionRuntimeFailureCause(error, 'turn_start', 'agent.turn');
  const { providerErrorMessage: _privateMessage, ...safeCause } = failureCause ?? {};
  return { code, severity: 'error' as const, message, ...(failureCause ? { details: {
    failureCause: { ...safeCause, ...(reason ? { providerErrorMessage: reason } : {}) } } } : {}) };
}

function projectPiRuntimeFailureDiagnostic(failure: PiProviderFailureDiagnostic) {
  const base = diagnostic(failure.code, failure.sanitizedPreview, failure, failure.failureCause?.providerErrorMessage);
  const limit = failure.usageLimit;
  return limit ? { ...base, details: {
    ...base.details,
    v: 1,
    source: limit.limitCategory === 'usage_limit' ? 'usage_limit' : 'agent_status_error',
    usageLimit: limit,
    ...(failure.usageLimitEvidence ? { usageLimitEvidence: failure.usageLimitEvidence } : {}),
  } } : base;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizePiAvailableCommands(value: unknown): readonly PiAvailableCommand[] {
  const commands = isRecord(value) && Array.isArray(value.commands) ? value.commands : [];
  const byName = new Map<string, PiAvailableCommand>();
  for (const command of commands) {
    if (!isRecord(command)) continue;
    const name = normalizeSlashCommandName(command.name);
    if (!name || name === PI_TURN_ROLLBACK_COMMAND || byName.has(name)) continue;
    const description = readString(command.description) ?? undefined;
    byName.set(name, Object.freeze({ name, ...(description ? { description } : {}) }));
  }
  return Object.freeze([...byName.values()].sort((left, right) => left.name.localeCompare(right.name)));
}

function readPiExtensionCommandNames(value: unknown): ReadonlySet<string> {
  const commands = isRecord(value) && Array.isArray(value.commands) ? value.commands : [];
  const names = new Set<string>();
  for (const command of commands) {
    if (!isRecord(command) || command.source !== 'extension') continue;
    const advertisedName = readString(command.name);
    if (!advertisedName) continue;
    const invocationName = advertisedName.startsWith('/') ? advertisedName.slice(1) : advertisedName;
    if (invocationName.length > 0) names.add(invocationName);
  }
  return names;
}

function normalizeEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

/**
 * Request-auth is in play exactly when the host projected a child capability
 * for it.
 *
 * A connected-service SELECTION is not that signal. Pi takes an OpenAI or
 * Anthropic API key and a Claude setup-token DIRECTLY — the materializer writes
 * those into `auth.<provider>` and deliberately projects no capability — so
 * deriving the mode from the selection refused every direct-token connected
 * account before spawn. The materializer already fails closed when a purpose
 * that DOES require request-auth has no capability, so this reads the one fact
 * the runtime can see.
 */
function hasPiRequestAuthProvider(env: Readonly<Record<string, string | undefined>>): boolean {
  return readString(env[PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]) !== null;
}

function assertPiRequestAuthRuntimeConfigured(env: Readonly<Record<string, string | undefined>>): void {
  if (readString(env.PI_CODING_AGENT_DIR) === null) {
    throw new Error('Pi request-auth runtime requires the agent dir and child endpoint capability');
  }
}

async function readPiVersionOutput(
  exec: PluginServices['exec'],
  executable: ManagedExecutableRef,
  phase: string,
  lifecycle?: PiSessionOpenLifecycle,
): Promise<string> {
  const request = {
    executable,
    args: ['--version'],
    cwd: { root: 'workspace', relativePath: '' },
    timeoutMs: lifecycle?.remainingMs(phase, PI_VERSION_PROBE_TIMEOUT_MS)
      ?? PI_VERSION_PROBE_TIMEOUT_MS,
    maxStdoutBytes: 8 * 1024,
    maxStderrBytes: 8 * 1024,
  } as const;
  const operation = exec.run(request, lifecycle ? { signal: lifecycle.signal } : undefined);
  const result = lifecycle ? await lifecycle.waitFor(operation, phase) : await operation;
  if (result.termination.observed.kind !== 'exit' || result.termination.observed.exitCode !== 0) return '';
  const decode = new TextDecoder();
  return `${decode.decode(result.stdout)}\n${decode.decode(result.stderr)}`;
}

async function requireSupportedPiRequestAuthVersion(
  params: PiExecutionRunConversationParams,
  executable: ManagedExecutableRef,
  lifecycle?: PiSessionOpenLifecycle,
): Promise<string> {
  const phase = 'request-auth version probe';
  const output = await readPiVersionOutput(params.services.exec, executable, phase, lifecycle).catch(() => {
    lifecycle?.remainingMs(phase);
    return '';
  });
  const compatibility = resolvePiRequestAuthCompatibility(output);
  if (!compatibility.supported) {
    throw new PiRequestAuthCompatibilityError(compatibility);
  }
  return compatibility.version;
}

type PiOpenedSessionIdentity = Readonly<{ sessionId: string | null; sessionFile: string | null }>;

function readSessionIdentityFromState(value: unknown): PiOpenedSessionIdentity {
  if (!isRecord(value)) return { sessionId: null, sessionFile: null };
  const sessionId = readString(value.sessionId);
  const sessionFile = readString(value.sessionFile);
  return { sessionId, sessionFile: sessionId && sessionFile && isAbsolute(sessionFile) ? sessionFile : null };
}

function readTimeoutMs(opts: Readonly<Record<string, unknown>> | undefined): number | null {
  const value = opts?.timeoutMs ?? opts?.timeout;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function createCompletion(): PendingCompletion {
  let resolveCompletion: (() => void) | undefined;
  let rejectCompletion: ((error: Error) => void) | undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  promise.catch(() => undefined);
  return {
    promise,
    resolve() {
      resolveCompletion?.();
    },
    reject(error: Error) {
      rejectCompletion?.(error);
    },
  };
}

async function withTimeout(promise: Promise<void>, opts: Readonly<Record<string, unknown>> | undefined): Promise<void> {
  const timeoutMs = readTimeoutMs(opts);
  if (timeoutMs === null) {
    await promise;
    return;
  }
  const result = await raceWithTimeout(promise, timeoutMs);
  switch (result.type) {
    case 'resolved':
      return;
    case 'rejected':
      throw result.error;
    case 'timeout':
      throw new Error(`Pi turn completion timed out after ${timeoutMs}ms`);
  }
}

function createPiExecSpec(
  params: PiExecutionRunConversationParams,
  executable: ManagedExecutableRef,
  launchOptions: Readonly<{
    modelDiscoveryExtensionPath?: string;
    nativeVersion?: string;
    sessionDirectory?: string;
    resumeSessionId?: string | null;
  }>,
) {
  const thinkingLevel = resolvePiThinkingLevelFromEnv(params.env);
  return {
    kind: 'jsonStream' as const,
    launch: {
      executable,
      ...buildPiRpcLaunch({
        ...launchOptions,
        skillsRoot: params.skills?.skillsRoot,
        permissionMode: params.permissionMode,
        thinkingLevel,
        connectedServiceId: readPiConnectedServiceIdFromEnv(params.env),
        providerModelId: params.providerModelId,
        env: params.env,
        happierToolsExtension: params.happierToolsExtension,
      }),
      cwd: { root: 'workspace' as const, relativePath: '' },
      env: {
        ...params.env,
        ...(thinkingLevel ? { [PI_THINKING_LEVEL_ENV]: thinkingLevel } : {}),
        NODE_ENV: 'production',
        DEBUG: '',
        CI: '1',
      },
      ...(params.unsetEnvKeys && params.unsetEnvKeys.length > 0
        ? { unsetEnvKeys: params.unsetEnvKeys }
        : {}),
    },
    maxFrameBytes: 16 * 1024 * 1024,
    // A held Agent mid-turn surfaces as a provider-started turn (see `joinHeldTurn`).
    adoptsHeldAgentTurns: 'commandResponse' as const,
  };
}

/** Records that only occur inside a Pi agent turn. */
const PI_TURN_OUTPUT_RECORD_TYPES: ReadonlySet<string | null> = new Set([
  'message_start', 'message_update', 'message_end',
  'tool_execution_start', 'tool_execution_update', 'tool_execution_end',
  PI_ASSISTANT_USAGE_RECORD_TYPE, 'turn_end', 'agent_end',
]);

function createRuntimeOperations(params: Readonly<{
  rpc: PiJsonStreamRpcClient;
  logger: PluginLoggerService;
  initialSessionId: string | null;
  supportsAgentSettled: boolean | Promise<boolean>;
  forkSourceProviderSessionId?: string;
  nativeTurnFork?: Readonly<{
    extensionPath: string;
    readResult(): ReturnType<typeof readPiTurnForkResult>;
  }>;
  providerModelId?: string;
  nativeModelServices?: ReadonlyMap<string, ConnectedAccountServiceKey>;
  subscribeRuntimeEvents: (handler: PiConversationEventHandler, replayStartupEvents?: boolean) => () => void;
  publishRuntimeEvent: RuntimeEventPublisher;
  resolveProviderNativeCommand: (prompt: string) => Promise<boolean | undefined>;
  supportsExtensionCommandStartHook: Promise<boolean>;
  refreshCommands?: () => void;
  refreshModels?: () => void;
  observeUsage?: (promptCacheLastUseAtMs?: number) => void;
  observeAssistantUsage?: (record: Readonly<Record<string, unknown>>, turnId: string, observedAtMs: number) => void;
  mcpServerNames?: readonly string[];
  cancelBlockingExtensionUiRequests: () => Promise<void>;
  adoptsHeldAgent?: boolean;
  isTerminalConnected?: () => boolean;
  prepareRemoteInput?: () => Promise<void>;
}>): RuntimeOperationsWithRecordHandler {
  const runtimeEventProjector = createPiRuntimeEventProjector(
    type => params.logger.debug('Unread Pi RPC event', { type }),
  );
  const admissionOutput = createAgentSessionPreAdmissionOutput((event, emittedAtMs = Date.now()) => {
    params.publishRuntimeEvent({ ...event, emittedAtMs });
  });
  let supportsAgentSettled = params.supportsAgentSettled;
  if (typeof supportsAgentSettled !== 'boolean') {
    void supportsAgentSettled.then(supported => { supportsAgentSettled = supported; });
  }
  const mcpServerNames = new Set(params.mcpServerNames);
  const nativeMcpCalls = new Map<string, string>();
  const nativeMcpToolAliases = new Map<string, string>();
  let nativeMcpInventory: Set<string> | null = null;
  let nativeMcpInventoryIncomplete = false;
  let sessionId = params.initialSessionId;
  let sessionFile: string | null = null;
  let activeTurn: ActiveTurnState | null = null;
  let activeTurnCheckpoint: PiTurnEntryCheckpoint | null = null;
  let activeTurnStartObserved = false;
  let activeTurnAssistantMessageObserved = false;
  let activeTurnHadToolRefusal = false;
  const terminatingToolCallIds = new Set<string>();
  let turnStartedAtMs: number | undefined;
  let lastNonModelItemCompletedAtMs: number | undefined;
  type ProviderFailureObservation = Readonly<{
    diagnostic: PiProviderFailureDiagnostic;
    evidence: PiProviderFailureLogEvidence;
    failureCause: ReturnType<typeof projectSessionRuntimeFailureCause>;
  }>;
  let activeTurnProviderFailure: ProviderFailureObservation | null = null;
  let retryingTurnProviderFailure: ProviderFailureObservation | 'length' | null = null;
  let replayingPromptAckFailureRecords = false;
  let settledTurnFailure: Error | null = null;
  let pendingCompletion: PendingCompletion | null = null;
  let disposalStarted = false;
  let runtimeFailurePublished = false;
  let publishedProviderSessionId: string | null = null;
  let pendingPromptAdmission: PendingPromptAdmission | null = null;
  let pendingCancellation: PendingCancellation | null = null;
  const pendingSteering: { request: AgentSessionSendRequest; message: string }[] = [];
  let piCompactionInProgress = false;
  // Adopting a held Agent (`adoptsHeldAgent`): turn output before this runtime began
  // any turn is the rest of the turn the crashed runner started (its `agent_start`
  // already went to that runner). It joins as one provider-started turn.
  let joinHeldTurn = params.adoptsHeldAgent === true;
  let activeTurnJoinedInProgress = false;

  function publishResumeIdentity(evidence: Parameters<typeof canPublishSessionResumeIdentity>[0]): void {
    if (!sessionId || publishedProviderSessionId === sessionId || !canPublishSessionResumeIdentity(evidence)) return;
    publishedProviderSessionId = sessionId;
    params.publishRuntimeEvent({
      kind: 'provider-session-id',
      emittedAtMs: Date.now(),
      providerSessionId: sessionId,
    });
  }

  function beginTurn(
    agentTurnId: string | null = null,
    turnId: string = randomUUID(),
    startedBy: 'host' | 'provider' = 'provider',
    startedAtMs: number = Date.now(),
    confirmNativeTools?: () => void,
  ): ActiveTurnState {
    runtimeEventProjector.resetTurn();
    nativeMcpCalls.clear();
    nativeMcpInventory = null;
    nativeMcpInventoryIncomplete = false;
    const turn = Object.freeze({
      turnId,
      agentTurnId,
      confirmNativeTools,
    });
    activeTurn = turn;
    joinHeldTurn = false;
    activeTurnJoinedInProgress = false;
    activeTurnStartObserved = false;
    activeTurnAssistantMessageObserved = false;
    activeTurnHadToolRefusal = false;
    turnStartedAtMs = startedAtMs;
    lastNonModelItemCompletedAtMs = undefined;
    activeTurnProviderFailure = null;
    retryingTurnProviderFailure = null;
    settledTurnFailure = null;
    pendingCompletion = createCompletion();
    params.publishRuntimeEvent({
        kind: 'turn-start',
        emittedAtMs: Date.now(),
        turnId: turn.turnId,
        ...(agentTurnId ? { agentTurnId } : {}),
        startedBy,
      });
    return turn;
  }

  function publishSteeringCustody(
    request: AgentSessionSendRequest,
    outcome: Parameters<typeof publishAgentSessionInputCustody>[1],
  ): void {
    publishAgentSessionInputCustody(request, outcome, (event) => {
      params.publishRuntimeEvent({ ...event, emittedAtMs: Date.now() });
    });
  }

  function publishUnconfirmedSteering(request: AgentSessionSendRequest): void {
    publishSteeringCustody(request, {
      kind: 'unknown',
      diagnostic: diagnostic('pi_input_outcome_unknown', 'Pi did not confirm delivery of this queued message'),
    });
  }

  function clearActiveTurn(): void {
    for (const { request } of pendingSteering.splice(0)) publishUnconfirmedSteering(request);
    nativeMcpCalls.clear();
    nativeMcpInventory = null;
    nativeMcpInventoryIncomplete = false;
    activeTurn = null;
    activeTurnCheckpoint = null;
    activeTurnJoinedInProgress = false;
    activeTurnStartObserved = false;
    activeTurnAssistantMessageObserved = false;
    activeTurnHadToolRefusal = false;
    terminatingToolCallIds.clear();
    turnStartedAtMs = undefined;
    lastNonModelItemCompletedAtMs = undefined;
    activeTurnProviderFailure = null;
    retryingTurnProviderFailure = null;
    pendingCompletion = null;
    runtimeEventProjector.resetTurn();
  }

  function rejectActiveTurn(error: Error): void {
    pendingCompletion?.reject(error);
    clearActiveTurn();
  }

  function readOrBeginTurn(
    agentTurnId: string | null = null,
    turnId?: string,
    startedBy: 'host' | 'provider' = 'provider',
    startedAtMs?: number,
    confirmNativeTools?: () => void,
  ): ActiveTurnState {
    if (!activeTurn) return beginTurn(agentTurnId, turnId, startedBy, startedAtMs, confirmNativeTools);
    if (agentTurnId && activeTurn.agentTurnId !== agentTurnId) {
      activeTurn = Object.freeze({
        ...activeTurn,
        agentTurnId,
      });
      params.publishRuntimeEvent({
          kind: 'turn-agent-id-observed',
          emittedAtMs: Date.now(),
          turnId: activeTurn.turnId,
          agentTurnId,
        });
    }
    return activeTurn;
  }

  function hasTerminatingToolBatch(messages: unknown): boolean {
    if (terminatingToolCallIds.size === 0 || !Array.isArray(messages)) return false;
    let assistantIndex = messages.length - 1;
    while (assistantIndex >= 0) {
      const message: unknown = messages[assistantIndex];
      if (isRecord(message) && message.role === 'assistant') {
        if (message.stopReason !== 'toolUse') return false;
        break;
      }
      assistantIndex -= 1;
    }
    if (assistantIndex < 0) return false;
    const results = messages.slice(assistantIndex + 1);
    return results.length > 0 && results.every(result => isRecord(result) && result.role === 'toolResult'
      && result.isError === false && typeof result.toolCallId === 'string' && terminatingToolCallIds.has(result.toolCallId));
  }

  function settleTurnFailedForEmptyResponse(
    turn: ActiveTurnState,
    agentTurnId: string | null,
    completion: PendingCompletion | null,
    terminatedAfterTools: boolean,
  ): boolean {
    const providerFailure = activeTurnProviderFailure;
    // A joined turn's earlier answer went to the runner that started it.
    if (!providerFailure && (terminatedAfterTools || activeTurnAssistantMessageObserved || activeTurnJoinedInProgress
      || activeTurnHadToolRefusal || admissionOutput.hasIncompleteOutput(turn.turnId))) return false;
    const emittedAtMs = Date.now();
    settledTurnFailure = new Error(providerFailure?.diagnostic.sanitizedPreview
      ?? 'The agent finished without returning an answer.');
    if (providerFailure?.failureCause) Object.assign(settledTurnFailure, { failureCause: providerFailure.failureCause });
    admissionOutput.emit({
      kind: 'turn-failed',
      turnId: turn.turnId,
      ...(agentTurnId ? { agentTurnId } : {}),
      diagnostic: providerFailure ? projectPiRuntimeFailureDiagnostic(projectSettledPiProviderFailure(providerFailure.diagnostic))
        : {
          ...diagnostic('pi_empty_provider_response', settledTurnFailure.message),
          details: { failureCause: {
            phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorMessage: settledTurnFailure.message,
          } },
        },
    }, emittedAtMs);
    if (providerFailure) {
      params.logger.warn('[PiRuntime] Provider turn failed', {
        classification: providerFailure.diagnostic.classification,
        providerCode: providerFailure.diagnostic.code,
        retryable: providerFailure.diagnostic.piRetryable,
        failureRecord: providerFailure.evidence,
      });
    }
    clearActiveTurn();
    completion?.resolve();
    return true;
  }

  function settleTurnComplete(agentTurnId: string | null = null, terminatedAfterTools = false, outputLimitReached = false): void {
    const turn = activeTurn;
    if (!turn) return;
    const terminalProviderTurnId = agentTurnId ?? turn.agentTurnId;
    const completion = pendingCompletion;
    if ((!outputLimitReached || activeTurnProviderFailure)
      && settleTurnFailedForEmptyResponse(turn, terminalProviderTurnId, completion, terminatedAfterTools)) {
      return;
    }
    if (nativeMcpInventory !== null || nativeMcpCalls.size > 0) {
      const counts = new Map<string, number>();
      for (const name of nativeMcpInventory ?? []) {
        const tool = parseMcpToolWireNameV1(name, mcpServerNames);
        if (tool) counts.set(tool.server, 0);
      }
      for (const server of nativeMcpCalls.values()) counts.set(server, (counts.get(server) ?? 0) + 1);
      const endMs = Date.now();
      params.publishRuntimeEvent({
        kind: 'mcp-tool-usage',
        emittedAtMs: endMs,
        turnId: turn.turnId,
        ...(terminalProviderTurnId ? { agentTurnId: terminalProviderTurnId } : {}),
        window: { startMs: turnStartedAtMs!, endMs },
        // Only native request evidence can establish delivered, unused bindings.
        coverage: nativeMcpInventory !== null && !nativeMcpInventoryIncomplete && !activeTurnJoinedInProgress
          && [...mcpServerNames].every(name => counts.has(name)) ? 'complete' : 'partial',
        servers: [...counts].map(([serverName, toolCallCount]) => ({ serverName, toolCallCount, schemaBytes: null })),
      });
    }
    if (activeTurnCheckpoint) {
      params.publishRuntimeEvent({
        kind: 'turn-rollback-boundary',
        emittedAtMs: Date.now(),
        turnId: turn.turnId,
        ...(terminalProviderTurnId ? { agentTurnId: terminalProviderTurnId } : {}),
        providerCheckpoint: activeTurnCheckpoint,
      });
    }
    admissionOutput.emit({
        kind: 'turn-complete',
        turnId: turn.turnId,
        ...(terminalProviderTurnId ? { agentTurnId: terminalProviderTurnId } : {}),
        ...(outputLimitReached ? { lengthStop: {
          code: 'pi_output_limit',
          severity: 'error',
          details: { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: 'length' } },
        } } : {}),
      }, Date.now());
    settledTurnFailure = null;
    clearActiveTurn();
    completion?.resolve();
  }

  function settleProviderNativeCommandWithoutAgentTurn(): void {
    const turn = activeTurn;
    if (!turn) return;
    const completion = pendingCompletion;
    admissionOutput.emit({
      kind: 'turn-complete',
      turnId: turn.turnId,
      ...(turn.agentTurnId ? { agentTurnId: turn.agentTurnId } : {}),
    }, Date.now());
    settledTurnFailure = null;
    clearActiveTurn();
    completion?.resolve();
  }

  function settleTurnCancelled(
    turnId: string,
    reason: PendingCancellation['reason'],
  ): boolean {
    const turn = activeTurn;
    if (!turn || turn.turnId !== turnId) return false;
    const completion = pendingCompletion;
    const providerFailure = activeTurnProviderFailure
      ?? (retryingTurnProviderFailure === 'length' ? null : retryingTurnProviderFailure);
    admissionOutput.emit({
      kind: 'turn-cancelled',
      turnId: turn.turnId,
      ...(turn.agentTurnId ? { agentTurnId: turn.agentTurnId } : {}),
      cause: reason,
      ...(providerFailure
        ? {
          diagnostic: diagnostic(
            providerFailure.diagnostic.code,
            providerFailure.diagnostic.sanitizedPreview,
            providerFailure,
          ),
        }
        : {}),
    }, Date.now());
    settledTurnFailure = null;
    clearActiveTurn();
    completion?.resolve();
    return true;
  }

  function handleRuntimeRecordNow(record: Readonly<Record<string, unknown>>, observedAtMs: number): void {
    const type = readPiRuntimeRecordType(record);
    if (type === PI_TERMINAL_OBSERVATION_LOST) {
      if (activeTurn) {
        const error = new PiTerminalWriterOpenError();
        const issue = diagnostic('pi_terminal_observation_lost', error.message);
        failActiveTurn(issue, error, observedAtMs);
      }
      return;
    }
    // The generated extension and this reader belong to one native launch.
    // Restore canonical identity before usage, transcript and approval consumers.
    if (type === PI_MCP_DELIVERY_RECORD_TYPE) {
      if (isRecord(record.aliases)) {
        for (const [alias, original] of Object.entries(record.aliases)) {
          if (typeof original === 'string') nativeMcpToolAliases.set(alias, original);
        }
      }
      if (Array.isArray(record.tools)) record = { ...record,
        tools: record.tools.map(name => typeof name === 'string' ? nativeMcpToolAliases.get(name) ?? name : name) };
    }
    if (typeof record.toolName === 'string' && nativeMcpToolAliases.has(record.toolName)) {
      record = { ...record, toolName: nativeMcpToolAliases.get(record.toolName)! };
    }
    const agentTurnId = readPiProviderTurnId(record);
    if (type === 'turn_start' || type === 'agent_start') {
      const typedInTerminal = !activeTurn && type === 'agent_start' && record.typedInTerminal === true && params.isTerminalConnected?.();
      const turn = readOrBeginTurn(agentTurnId, undefined, 'provider', observedAtMs);
      if (typedInTerminal) params.publishRuntimeEvent({
        kind: 'turn-progress', emittedAtMs: observedAtMs, turnId: turn.turnId, typedInTerminal: true,
      });
      if (!activeTurnStartObserved) activeTurn?.confirmNativeTools?.();
      activeTurnStartObserved = true;
      return;
    }
    if (joinHeldTurn && PI_TURN_OUTPUT_RECORD_TYPES.has(type)) {
      readOrBeginTurn(agentTurnId, undefined, 'provider', observedAtMs);
      activeTurnStartObserved = true;
      activeTurnJoinedInProgress = true;
    }
    const turn = activeTurn;
    if (type === PI_TURN_CHECKPOINT_RECORD_TYPE) {
      if (turn && !activeTurnJoinedInProgress) activeTurnCheckpoint = readPiTurnEntryCheckpoint(record, sessionId);
      return;
    }
    if (type === PI_ASSISTANT_USAGE_RECORD_TYPE) {
      if (turn) params.observeAssistantUsage?.(record, turn.turnId, observedAtMs);
      return;
    }
    if (type === PI_MCP_DELIVERY_RECORD_TYPE) {
      if (!turn) return;
      if (!Array.isArray(record.tools) || !record.tools.every((name): name is string => typeof name === 'string')) {
        nativeMcpInventoryIncomplete = true;
        return;
      }
      const next = new Set(record.tools);
      if (nativeMcpInventory !== null && (next.size !== nativeMcpInventory.size
        || [...next].some(name => !nativeMcpInventory!.has(name)))) nativeMcpInventoryIncomplete = true;
      nativeMcpInventory = next;
      return;
    }
    if (type === 'message_end' && pendingSteering.length && isRecord(record.message) && record.message.role === 'user') {
      const { content } = record.message;
      const message = typeof content === 'string' ? content : Array.isArray(content)
        ? content.flatMap(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('')
        : null;
      if (message === pendingSteering[0]?.message) {
        const [delivered] = pendingSteering.splice(0, 1);
        publishSteeringCustody(delivered.request, { kind: 'accepted' });
      }
    }
    const providerFailureDiagnostic = readPiProviderFailureDiagnostic(record, params.nativeModelServices);
    if (turn && type === 'message_start' && record.message && typeof record.message === 'object'
      && 'role' in record.message && record.message.role === 'assistant') {
      turnStartedAtMs ??= observedAtMs;
      terminatingToolCallIds.clear();
    }
    if (turn && type === 'tool_execution_start' && typeof record.toolCallId === 'string'
      && record.toolCallId && typeof record.toolName === 'string' && !nativeMcpCalls.has(record.toolCallId)) {
      const tool = parseMcpToolWireNameV1(record.toolName, mcpServerNames);
      if (tool) {
        nativeMcpCalls.set(record.toolCallId, tool.server);
        if (!nativeMcpInventory?.has(record.toolName)) nativeMcpInventoryIncomplete = true;
      }
    }
    if (turn && type === 'tool_execution_end') {
      lastNonModelItemCompletedAtMs = observedAtMs;
      if (typeof record.toolCallId === 'string' && record.isError === false
        && isRecord(record.result) && record.result.terminate === true) {
        terminatingToolCallIds.add(record.toolCallId);
      }
    }
    const providerFailure = providerFailureDiagnostic
      ? {
        diagnostic: providerFailureDiagnostic,
        evidence: buildPiProviderFailureLogEvidence(record),
        failureCause: providerFailureDiagnostic.failureCause
          ?? projectSessionRuntimeFailureCause(record, 'turn', 'agent.turn'),
      }
      : null;
    if (
      providerFailure
      && !activeTurnProviderFailure
      && (!replayingPromptAckFailureRecords || activeTurnStartObserved || activeTurnAssistantMessageObserved)
    ) {
      activeTurnProviderFailure = providerFailure;
      retryingTurnProviderFailure = null;
    }
    if (
      replayingPromptAckFailureRecords
      && !activeTurnStartObserved
      && !activeTurnAssistantMessageObserved
      && (type === 'turn_end' || type === 'agent_end' || type === 'agent_settled')
    ) {
      return;
    }
    if (type === 'turn_end') {
      // Pi appends the assistant message before emitting turn_end. The ID in
      // get_state alone is allocated before the native conversation is saved.
      if (isRecord(record.message) && record.message.role === 'assistant') {
        publishResumeIdentity({ isExistingResume: false, hasResumeEvidence: true });
      }
      if (agentTurnId) readOrBeginTurn(agentTurnId);
      return;
    }
    const nativeLengthStop = readPiAgentEndStopReason(record) === 'length';
    const agentEndBoundary = classifyPiAgentEndBoundary(record, {
      supportsAgentSettled: supportsAgentSettled === true,
      piRetryableProviderFailure: activeTurnProviderFailure?.diagnostic.piRetryable,
    });
    if (agentEndBoundary === 'retrying') {
      activeTurnCheckpoint = null;
      retryingTurnProviderFailure = activeTurnProviderFailure ?? (nativeLengthStop ? 'length' : null);
      activeTurnProviderFailure = null;
      return;
    }
    if (type === 'auto_retry_end' && agentEndBoundary !== 'final') return;
    if (agentEndBoundary === 'final') {
      // An earlier successful agent_end may already have settled this turn.
      if (type === 'agent_settled' && !retryingTurnProviderFailure) return;
      if (type !== 'agent_end' && retryingTurnProviderFailure !== 'length') {
        activeTurnProviderFailure ??= retryingTurnProviderFailure;
      }
      if (type !== 'auto_retry_end') {
        params.observeUsage?.(resolvePromptCacheLastUseAtMs({
          turnStartedAtMs,
          lastNonModelItemCompletedAtMs,
        }));
      }
      if (turn && pendingCancellation?.turnId === turn.turnId) {
        pendingCancellation.finalBoundaryObserved = true;
        pendingCancellation.finalBoundaryAgentTurnId = agentTurnId ?? turn.agentTurnId;
        return;
      }
      settleTurnComplete(activeTurn?.agentTurnId ?? null, hasTerminatingToolBatch(record.messages),
        type === 'agent_end' ? nativeLengthStop : retryingTurnProviderFailure === 'length');
      return;
    }
    const projectedEvents = runtimeEventProjector.project(record, {
      turnId: turn?.turnId ?? null,
      agentSessionId: sessionId,
      stopping: turn !== null && pendingCancellation?.turnId === turn.turnId,
      nowMs: () => Date.now(),
    });
    if (projectedEvents.some((event) => event.kind === 'message-delta' && event.channel === 'assistant')) {
      activeTurnAssistantMessageObserved = true;
    }
    for (const event of projectedEvents) {
      if (event.kind === 'context-compaction' && event.trigger === 'overflow'
        && event.phase === 'failed' && event.diagnostic?.message
        && retryingTurnProviderFailure && retryingTurnProviderFailure !== 'length') {
        const failureCause = {
          phase: 'turn',
          failureReason: 'unknown',
          providerErrorMessage: event.diagnostic.message,
        } as const;
        retryingTurnProviderFailure = {
          diagnostic: {
            classification: 'pi_provider_failure',
            code: event.diagnostic.code,
            sanitizedPreview: event.diagnostic.message,
            piRetryable: false,
            failureCause,
          },
          evidence: buildPiProviderFailureLogEvidence(record),
          failureCause,
        };
      }
      params.publishRuntimeEvent(event);
    }
    if (projectedEvents.some((event) => (
      event.kind === 'context-compaction' && event.phase === 'completed'
    ))) {
      params.observeUsage?.();
    }
  }

  function failActiveTurn(
    issue: PluginDiagnosticData,
    failure: Error,
    emittedAtMs: number | undefined,
    includeAgentTurnId = true,
  ): void {
    const turn = activeTurn;
    const completion = pendingCompletion;
    if (turn) {
      admissionOutput.emit({
        kind: 'turn-failed',
        turnId: turn.turnId,
        ...(includeAgentTurnId && turn.agentTurnId ? { agentTurnId: turn.agentTurnId } : {}),
        diagnostic: issue,
      }, emittedAtMs);
    }
    settledTurnFailure = failure;
    clearActiveTurn();
    completion?.reject(failure);
  }

  function handleRuntimeFailure(
    event: PiRuntimeFailureEvent,
    failure = new Error(event.diagnostic?.message ?? 'Pi runtime failed'),
  ): void {
    if (disposalStarted || runtimeFailurePublished) return;
    runtimeFailurePublished = true;
    failActiveTurn(event.diagnostic, failure, event.emittedAtMs, event.cause !== 'protocolError');
    params.publishRuntimeEvent(event);
  }

  function handleProcessExit(
    result: Parameters<Parameters<PiJsonStreamRpcClient['onExit']>[0]>[0],
  ): void {
    const failure = diagnostic(result.error.code, result.error.message, result.error);
    handleRuntimeFailure({
      kind: 'runtime-ended',
      emittedAtMs: Date.now(),
      cause: 'processExited',
      retryable: true,
      diagnostic: { ...failure, details: { ...failure.details, v: 1, source: 'agent_process_exit' } },
    }, result.error);
  }

  function verifyIdle() {
    if (activeTurn || pendingPromptAdmission || piCompactionInProgress) {
      throw new PluginError({ code: 'provider_temporarily_unavailable', message: 'Pi is still working. Try again when it finishes.', retryable: true });
    }
  }

  function verifyResumeIdentity(requestedId: string | null, observedId: string | null) {
    if (requestedId && requestedId !== observedId) {
      throw new PluginError({
        code: 'agent_startup_invalid_state',
        message: 'Pi did not confirm the requested native Session.',
        retryable: false,
      });
    }
  }

  const operations: RuntimeOperationsWithRecordHandler = {
    beginTurnLifecycle(turnId) {
      beginTurn(null, turnId);
    },
    recordToolRefusal(turnId) {
      if (activeTurn && activeTurn.turnId === turnId) activeTurnHadToolRefusal = true;
    },
    async openSession(resume, lifecycle): Promise<string | null> {
      const requestedResumeSelector = readString(resume?.selector);
      const requestedProviderSessionId = readString(resume?.providerSessionId);
      if (sessionId) {
        verifyResumeIdentity(requestedProviderSessionId, sessionId);
        if (params.initialSessionId) {
          publishResumeIdentity({ isExistingResume: true, hasResumeEvidence: false });
        }
        params.refreshCommands?.();
        params.refreshModels?.();
        return sessionId;
      }
      const ownedLifecycle = lifecycle ?? createPiSessionOpenLifecycle();
      try {
        const stateBefore = await ownedLifecycle.waitFor(params.rpc.send(
          { type: 'get_state' },
          ownedLifecycle.remainingMs('provider session state'),
        ), 'provider session state');
        let openedState = stateBefore.data;
        let observedIdentity = readSessionIdentityFromState(openedState);
        // A successful open of a path or prefix is not proof of the selected Session.
        verifyResumeIdentity(requestedProviderSessionId, observedIdentity.sessionId);
        sessionId = observedIdentity.sessionId;
        const forkSourceId = params.forkSourceProviderSessionId;
        if (forkSourceId) {
          // Pi also accepts prefixes on --session. Verify the opened native
          // identity before invoking the mutating clone command.
          if (sessionId !== forkSourceId) {
            throw new Error('Pi session mismatch: the native fork source could not be verified');
          }
          let selectedChildId: string | undefined;
          if (params.nativeTurnFork) {
            selectedChildId = await ownedLifecycle.waitFor(forkPiNativeTurn({
              ...params.nativeTurnFork,
              rpc: params.rpc,
              remainingMs: (phase) => ownedLifecycle.remainingMs(phase),
            }), 'native turn fork');
          } else {
            const fork = await ownedLifecycle.waitFor(params.rpc.send(
              { type: 'clone' },
              ownedLifecycle.remainingMs('native session fork'),
            ), 'native session fork');
            if (isRecord(fork.data) && fork.data.cancelled === true) {
              throw new Error('Pi cancelled the native fork');
            }
          }
          const stateAfter = await ownedLifecycle.waitFor(params.rpc.send(
            { type: 'get_state' },
            ownedLifecycle.remainingMs('provider session state'),
          ), 'provider session state');
          openedState = stateAfter.data;
          observedIdentity = readSessionIdentityFromState(openedState);
          sessionId = readDistinctNativeForkChildSessionId(observedIdentity.sessionId, forkSourceId);
          if (!sessionId) {
            throw new Error('Pi did not open a distinct native fork child');
          }
          if (selectedChildId && (sessionId !== selectedChildId || !observedIdentity.sessionFile)) {
            throw new Error('Pi did not reopen the native child at the selected turn');
          }
        } else if (!sessionId && !requestedResumeSelector) {
          await ownedLifecycle.waitFor(params.rpc.send(
            { type: 'new_session' },
            ownedLifecycle.remainingMs('provider session creation'),
          ), 'provider session creation');
          const stateAfter = await ownedLifecycle.waitFor(params.rpc.send(
            { type: 'get_state' },
            ownedLifecycle.remainingMs('provider session state'),
          ), 'provider session state');
          openedState = stateAfter.data;
          observedIdentity = readSessionIdentityFromState(openedState);
          sessionId = observedIdentity.sessionId;
        }
        if (!sessionId) {
          throw new Error('Pi did not return a session id');
        }
        sessionFile = observedIdentity.sessionId === sessionId ? observedIdentity.sessionFile : null;
        publishResumeIdentity({
          isExistingResume: requestedResumeSelector !== null || forkSourceId !== undefined,
          hasResumeEvidence: isRecord(openedState) && typeof openedState.messageCount === 'number' && openedState.messageCount > 0,
        });
        params.refreshCommands?.();
        params.refreshModels?.();
        return sessionId;
      } finally {
        if (!lifecycle) ownedLifecycle.dispose();
      }
    },
    async sendTurnPrompt(
      prompt: string,
      turnId: string,
      delivery?: 'followUp',
      onAccepted: () => void = () => undefined,
      images?: PiRpcImage[],
      signal?: AbortSignal,
      prepareNativeTools?: () => PiNativeToolUpdate | undefined,
    ): Promise<ReturnType<typeof diagnostic> | void> {
      // The version affects settlement as soon as Pi can answer the first prompt.
      if (typeof supportsAgentSettled !== 'boolean') await supportsAgentSettled;
      signal?.throwIfAborted();
      if (pendingPromptAdmission) {
        throw new Error('Pi prompt admission is already in progress');
      }
      const configureNativeTools = prepareNativeTools?.();
      if (configureNativeTools?.apply) verifyIdle();
      const admission: PendingPromptAdmission = {
        turnId,
        turnStartedAtMs: Date.now(),
        onAccepted,
        bufferedRecords: createAgentSessionPreAdmissionBuffer({
          turnId,
          readEvent: ({ record }) => {
            const kind = readPiRuntimeRecordType(record);
            if (kind === 'message_end' && extractAssistantText(record.message) !== null) {
              return { kind: 'transcript-message-committed', turnId };
            }
            if (classifyPiAgentEndBoundary(record, { supportsAgentSettled: supportsAgentSettled === true }) === 'final') {
              return { kind: 'turn-complete', turnId };
            }
            return { kind: kind ?? '' };
          },
        }),
        cancelledReason: null,
      };
      pendingPromptAdmission = admission;
      const providerNativeCommand = params.resolveProviderNativeCommand(prompt);
      if (configureNativeTools) {
        let prepared = false;
        try {
          if (configureNativeTools.narrows && !await params.supportsExtensionCommandStartHook
            && (await providerNativeCommand) !== false) {
            return diagnostic('pi_permission_change_requires_restart',
              'This Pi version cannot apply narrower tools before an extension command');
          }
          signal?.throwIfAborted();
          await configureNativeTools.apply?.();
          signal?.throwIfAborted();
          prepared = true;
        } finally {
          if (!prepared) {
            pendingPromptAdmission = null;
            admission.bufferedRecords.dispose();
          }
        }
      }
      let handledByExtension = false;
      try {
        // Pi answers after its extensions looked at the message, which can include asking the person,
        // and then runs it. Giving up earlier would report a failure for a message that still runs.
        const response = await params.rpc.send({
          type: 'prompt',
          message: prompt,
          ...(delivery ? { streamingBehavior: delivery } : {}),
          ...(images?.length ? { images } : {}),
        }, null);
        handledByExtension = isRecord(response.data) && response.data.disposition === 'handled';
      } catch (error) {
        const promptError = error instanceof Error ? error : new Error(String(error));
        if (admission.bufferedRecords.readFailure() !== null) {
          admission.bufferedRecords.dispose();
          pendingPromptAdmission = null;
          const submissionError = classifyPiRpcSubmissionFailure(promptError);
          rejectActiveTurn(submissionError);
          throw submissionError;
        }
        replayingPromptAckFailureRecords = true;
        try {
          // Pi stream events do not echo the prompt request ID, so replay them for output/lifecycle
          // visibility without treating unrelated activity as acceptance evidence for this prompt.
          const records = admission.bufferedRecords.drain();
          for (const { record, observedAtMs } of records) handleRuntimeRecordNow(record, observedAtMs);
        } finally {
          replayingPromptAckFailureRecords = false;
          admission.bufferedRecords.dispose();
        }
        pendingPromptAdmission = null;
        const submissionError = classifyPiRpcSubmissionFailure(promptError);
        if (activeTurn?.turnId === admission.turnId) rejectActiveTurn(submissionError);
        throw submissionError;
      }

      // A positive ACK admits the input. Lost output belongs to the exact turn's terminal.
      pendingPromptAdmission = null;
      admission.onAccepted();
      readOrBeginTurn(null, admission.turnId, 'host', admission.turnStartedAtMs, configureNativeTools?.confirm);
      if (admission.cancelledReason !== null && activeTurn?.turnId === admission.turnId) {
        admission.bufferedRecords.dispose();
        if (handledByExtension) {
          settleTurnCancelled(admission.turnId, admission.cancelledReason);
          return;
        }
        // The earlier abort found no run: Pi starts it with this answer, so it is stopped now.
        await operations.cancelTurn(admission.turnId, admission.cancelledReason).catch((error: unknown) => {
          params.logger.warn('[PiRuntime] Could not stop a run that started after Stop', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }
      const replay = admissionOutput.prepareReplay(admission.bufferedRecords, ({ record, observedAtMs }) => {
        handleRuntimeRecordNow(record, observedAtMs);
      });
      replay();
      const completion = pendingCompletion?.promise;
      const mayHaveStartedNoRun = handledByExtension || await Promise.race([
        providerNativeCommand,
        ...(completion
          ? [completion.then(
              () => false,
              () => false,
            )]
          : []),
      ]);
      if (mayHaveStartedNoRun && activeTurn && !activeTurnStartObserved) {
        const state = await params.rpc.send({ type: 'get_state' }, 30_000)
          .then((response) => isRecord(response.data) ? response.data as PiRpcStateData : null)
          .catch(() => null);
        if (
          activeTurn
          && !activeTurnStartObserved
          && state !== null
          && state.isStreaming === false
          && state.isCompacting === false
        ) {
          settleProviderNativeCommandWithoutAgentTurn();
        }
      }
    },
    async steerInFlightTurn(request: AgentSessionSendRequest, message: string, images?: PiRpcImage[]): Promise<void> {
      if (pendingPromptAdmission) {
        throw new Error('Pi prompt admission is already in progress');
      }
      if (pendingCancellation) throw new Error('Pi is already stopping this turn');
      try {
        const response = await params.rpc.send({
          type: 'prompt', message, streamingBehavior: 'steer',
          ...(images?.length ? { images } : {}),
        }, params.isTerminalConnected?.()
          ? { afterMs: 30_000, deferWhile: () => activeTurn?.turnId === request.delivery.turnId }
          : null);
        const disposition = isRecord(response.data) ? response.data.disposition : undefined;
        if (disposition === 'stoppedUnconfirmed') {
          publishSteeringCustody(request, {
            kind: 'unknown',
            diagnostic: diagnostic('input_stopped_delivery_uncertain', 'Pi stopped before confirming delivery of this message'),
          });
        } else if (disposition === 'queued') {
          if (activeTurn?.turnId === request.delivery.turnId) pendingSteering.push({ request, message });
          else publishUnconfirmedSteering(request);
        } else {
          publishSteeringCustody(request, { kind: 'accepted' });
        }
      } catch (error) {
        const promptError = error instanceof Error ? error : new Error(String(error));
        throw classifyPiRpcSubmissionFailure(promptError);
      }
    },
    async waitForTurnCompletion(opts?: Readonly<Record<string, unknown>>): Promise<void> {
      const completion = pendingCompletion;
      if (!completion) return;
      await withTimeout(completion.promise, opts);
    },
    subscribeRuntimeEvents(handler: PiConversationEventHandler, replayStartupEvents?: boolean): () => void {
      return params.subscribeRuntimeEvents(handler, replayStartupEvents);
    },
    async cancelTurn(turnId, reason): Promise<AgentSessionCancelResult> {
      if (pendingCancellation) {
        throw new Error('Pi cancellation is already in progress');
      }
      const cancellation: PendingCancellation | null = activeTurn?.turnId === turnId
        || pendingPromptAdmission?.turnId === turnId
        ? {
          turnId,
          reason,
          finalBoundaryObserved: false,
          finalBoundaryAgentTurnId: null,
        }
        : null;
      if (!cancellation) return { status: 'notRunning' };
      pendingCancellation = cancellation;
      try {
        // The native terminal's abort already clears its composer queue.
        const cleared = params.isTerminalConnected?.() ? undefined : await params.rpc.send({ type: 'clear_queue' }).catch((error: unknown) => {
          if (isPluginError(error) && error.code === 'PLUGIN_EXEC_CLIENT_DISPOSED') throw error;
          params.logger.warn('[PiRuntime] Could not clear queued input before Stop');
        });
        const dropped = cleared && isRecord(cleared.data) ? cleared.data.steering : undefined;
        // Pi returns text without request IDs. Match the entire remaining queue before settling exact inputs.
        if (Array.isArray(dropped) && dropped.length === pendingSteering.length
          && pendingSteering.every(({ message }, index) => message === dropped[index])) {
          for (const { request } of pendingSteering.splice(0)) {
            publishSteeringCustody(request, {
              kind: 'rejected',
              diagnostic: diagnostic('input_stopped_before_read', 'Stopped before Pi read this message'),
              retryable: false,
            });
          }
        }
        await params.cancelBlockingExtensionUiRequests();
        await params.rpc.send({ type: 'abort' }, 30_000);
      } catch (error) {
        if (pendingCancellation === cancellation) pendingCancellation = null;
        if (isPluginError(error) && error.code === 'PLUGIN_EXEC_CLIENT_DISPOSED') return { status: 'requested', turnId };
        if (
          cancellation.finalBoundaryObserved
          && activeTurn?.turnId === cancellation.turnId
        ) {
          settleTurnComplete(cancellation.finalBoundaryAgentTurnId);
        }
        throw error;
      }
      if (pendingCancellation === cancellation) pendingCancellation = null;
      const outcomeReportedByRuntime = settleTurnCancelled(turnId, reason);
      // An abort acknowledged while the exact prompt admission is still awaiting
      // its own acknowledgement fences that admission: its late prompt ACK may
      // still arrive, and it must settle the turn cancelled instead of running it.
      const pendingAdmission = pendingPromptAdmission;
      if (
        activeTurn === null
        && pendingAdmission?.turnId === cancellation.turnId
        && pendingAdmission.cancelledReason === null
      ) {
        pendingAdmission.cancelledReason = cancellation.reason;
      }
      // An emitted outcome can carry a refusal the host's fallback has never seen.
      return { status: 'requested', turnId, ...(outcomeReportedByRuntime ? { outcomeReportedByRuntime: true } : {}) };
    },
    readSessionIdentity() {
      return { sessionId, sessionFile };
    },
    adoptTerminalIdentity(identity) {
      if (publishedProviderSessionId && (identity.sessionId !== publishedProviderSessionId
        || identity.sessionFile !== sessionFile)) return false;
      sessionId = identity.sessionId;
      sessionFile = identity.sessionFile;
      return true;
    },
    verifyTerminalHandoffIdle: verifyIdle,
    hasActiveInput: () => activeTurn !== null || pendingPromptAdmission !== null,
    async updateSessionRuntimeConfig(update): Promise<readonly string[]> {
      const changed: string[] = [];
      const requestedModel = readString(update.model.value);
      // Without a choice Pi stays on the model it opened with: its own default, or the last one it was given.
      const modelId = requestedModel === 'default' ? null : requestedModel;
      if (modelId && params.providerModelId && modelId !== params.providerModelId) {
        throw new Error('Pi model selection does not match the Session Provider binding');
      }
      const reasoning = update.options.reasoning_effort ?? update.options.piThinkingLevel;
      const level = normalizePiThinkingLevel(reasoning?.value);
      if (modelId || level) await params.prepareRemoteInput?.();
      if (modelId) {
        const selection = modelId === params.providerModelId
          ? { provider: PI_PROVIDER_ID, modelId }
          : parsePiModelId(modelId);
        await params.rpc.send({
          type: 'set_model',
          ...selection,
        }, 30_000);
        changed.push('model');
      }
      if (level) {
        await params.rpc.send({ type: 'set_thinking_level', level }, 30_000);
        changed.push('options');
      }
      params.refreshModels?.();
      return changed;
    },
    async compactContext(request): Promise<void> {
      runtimeEventProjector.expectHostCompaction(request);
      try {
        // Pi answers only when the compaction has ended, so the limit covers its start alone.
        await params.rpc.send({
          type: 'compact',
          ...(request.instructions ? { customInstructions: request.instructions } : {}),
        }, { afterMs: 60_000, deferWhile: () => piCompactionInProgress });
      } catch (error) {
        runtimeEventProjector.clearExpectedHostCompaction(request.compactionId);
        throw error;
      }
    },
    async abortCompaction(): Promise<void> {
      // Pi ends a compaction on `abort` since 1.8.0. Older versions acknowledge it and go on.
      await params.rpc.send({ type: 'abort' }, 30_000).catch(() => {
        params.logger.warn('[PiRuntime] Could not stop the compaction');
      });
    },
    publishRuntimeEvent(event) {
      params.publishRuntimeEvent(event);
    },
    async resetOrDisposeRuntime(): Promise<void> {
      disposalStarted = true;
      await params.cancelBlockingExtensionUiRequests();
      pendingPromptAdmission?.bufferedRecords.dispose();
      pendingPromptAdmission = null;
      pendingCancellation = null;
      pendingCompletion?.reject(new Error('Pi runtime disposed'));
      clearActiveTurn();
      settledTurnFailure = null;
      await params.rpc.dispose();
    },
    handleRuntimeRecord(record) {
      // Capture arrival before prompt admission can defer lifecycle/tool
      // processing behind its acknowledgement; replay is not a request clock.
      const observedAtMs = Date.now();
      const recordType = readPiRuntimeRecordType(record);
      if (recordType === 'compaction_start') piCompactionInProgress = true;
      if (recordType === 'compaction_end') piCompactionInProgress = false;
      const admission = pendingPromptAdmission;
      if (!admission) {
        handleRuntimeRecordNow(record, observedAtMs);
        return;
      }
      admission.bufferedRecords.admit({ record, observedAtMs });
    },
    handleProcessExit,
    handleRuntimeFailure,
  };
  return operations;
}

export type PiSessionRuntime = AgentSessionRuntime;

export type PiExecutionRunConversationParams = Omit<PiRuntimeOperationsParams, 'sessionId' | 'models'>;

export type PiConversationRuntime<TEvent extends PiRuntimeEvent = PiRuntimeEvent> = Pick<
  AgentSessionRuntime,
  'cancel' | 'updateConfiguration' | 'compact' | 'dispose' | 'runtimeDescriptorV1' | 'conversationRollback' | 'describeExternalTranscriptSource' | 'prepareTerminalPresentation'
> & Readonly<{
  send(
    request: AgentSessionSendRequest,
    options?: AgentExecutionRunConversationSendOptionsV1 & NonNullable<Parameters<AgentSessionRuntime['send']>[1]>,
  ): ReturnType<AgentSessionRuntime['send']>;
  watch(listener: (event: TEvent) => void): Readonly<{ dispose(): void }>;
}>;

function createPiConversationRuntime(params: Readonly<{
  operations: PiRuntimeTurnOperations;
  inputFiles?: AgentSessionInputFilesService;
  readModelImageInput(): Promise<AgentModelImageInput>;
  prepareRemoteInput?(): Promise<void>;
  publishTerminalWriterNotice?: PiRuntimeOperationsParams['publishTerminalWriterNotice'];
  isTerminalConnected?: () => boolean;
  tools?: PiRuntimeOperationsParams['happierToolsExtension'];
  permissionMode?: PiPermissionMode;
  workspaceWrites?: PiRuntimeOperationsParams['workspaceWrites'];
  logger: PluginLoggerService;
  resumeSessionSelector: string | null;
  resumeProviderSessionId: string | null;
  clearSubscribers: () => void;
  reportStartupExit(error: unknown): Promise<void>;
  readNativeModelService(): Promise<ConnectedAccountServiceKey | undefined>;
}>): PiConversationRuntime {
  const launchPermissionPolicy = resolvePiEffectiveLaunchPermissionPolicy(params.permissionMode);
  const readPermissionChangeRefusal = (permissionMode?: PiPermissionMode) => {
    if (resolvePiEffectiveLaunchPermissionPolicy(permissionMode) === launchPermissionPolicy) {
      return undefined;
    }
    return diagnostic('pi_permission_change_requires_restart', 'Pi permission changes require restarting the native runtime');
  };
  let disposed = false;
  let activeCompaction: Pick<AgentSessionCompactRequest, 'compactionId' | 'trigger'> | null = null;
  function settleActiveCompaction(phase: 'cancelled' | 'failed'): void {
    if (!activeCompaction) return;
    const { compactionId, trigger } = activeCompaction;
    activeCompaction = null;
    const common = { kind: 'context-compaction' as const, emittedAtMs: Date.now(), compactionId, trigger };
    params.operations.publishRuntimeEvent(phase === 'failed'
      ? { ...common, phase, diagnostic: diagnostic('pi_compaction_failed', 'Pi compaction was interrupted') }
      : { ...common, phase });
  }
  const compactionSubscription = params.operations.subscribeRuntimeEvents((event) => {
    if (event.kind === 'runtime-ended') settleActiveCompaction('failed');
    if (
      event.kind === 'context-compaction'
      && event.compactionId === activeCompaction?.compactionId
      && ['completed', 'failed', 'cancelled', 'outcomeUnknown'].includes(event.phase)
    ) {
      activeCompaction = null;
    }
  }, false);

  const publishCustody: Parameters<typeof publishAgentSessionInputCustody>[2] = event => {
    params.operations.publishRuntimeEvent({ ...event, emittedAtMs: Date.now() });
  };

  return {
    async send(request, options) {
      const prompt = readString(request.input.text) ?? '';
      const references = readAgentInputImageReferences(request.input.structuredInput);
      if (!prompt && references?.length === 0) {
        const reason = diagnostic('pi_input_missing_text', 'Pi runtime input did not include text');
        publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: reason, retryable: false }, publishCustody);
        return { status: 'rejected', diagnostic: reason, retryable: false };
      }
      if (options?.signal?.aborted === true) {
        const reason = diagnostic('pi_input_aborted', 'Pi runtime input was aborted before delivery');
        publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: reason, retryable: false }, publishCustody);
        return { status: 'rejected', diagnostic: reason, retryable: false };
      }
      const requestedMode = options?.permissionIntent === undefined ? params.permissionMode
        : resolvePiConfiguredPermissionMode({
          permissionIntent: { value: options.permissionIntent, updatedAtMs: 0 },
          workspaceWrites: params.workspaceWrites,
        });
      const admittedCeiling = request.causalPermissionAuthority?.admittedPermissionCeiling;
      if (params.prepareRemoteInput && admittedCeiling !== undefined
        && resolvePiEffectiveLaunchPermissionPolicy(admittedCeiling) === 'read-only-tools') {
        const refusal = readPermissionChangeRefusal(admittedCeiling);
        if (refusal) {
          publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: refusal, retryable: false }, publishCustody);
          return { status: 'unsupported', diagnostic: refusal, retryable: false };
        }
      }
      const tools = params.tools;
      const selection = buildPiToolsForPermissionMode(requestedMode);
      const setNativeToolSelection = tools?.setNativeToolSelection;
      const changesRunTools = setNativeToolSelection && tools?.nativeToolSelection !== selection;
      if (changesRunTools && request.delivery.kind === 'steer') {
        const reason = diagnostic('pi_permission_change_requires_restart', 'Pi cannot change tools during an active turn');
        publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: reason, retryable: false }, publishCustody);
        return { status: 'unsupported', diagnostic: reason, retryable: false };
      }
      if (!setNativeToolSelection && requestedMode !== params.permissionMode) {
        const refusal = readPermissionChangeRefusal(requestedMode);
        if (refusal) {
          publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: refusal, retryable: false }, publishCustody);
          return { status: 'unsupported', diagnostic: refusal, retryable: false };
        }
      }
      let accepted = false;
      try {
        options?.signal?.throwIfAborted();
        await params.prepareRemoteInput?.();
        options?.signal?.throwIfAborted();
        if (request.delivery.kind === 'steer' && params.isTerminalConnected?.()
          && (options?.followsSessionPolicy !== true || references?.length)) {
          // A steer can become a fresh native turn during preflight, under the Session owner's permissions.
          // Pi can rewrite queued images before the event that would prove which message it delivered.
          return { status: 'rejected', diagnostic: diagnostic(STEER_REQUIRES_OWN_TURN, 'This input requires its own turn'), retryable: true };
        }
        const modelImageInput = references?.length && params.inputFiles ? await params.readModelImageInput() : undefined;
        const verified = await resolveVerifiedAgentInputImages(references, params.inputFiles, {
          signal: options?.signal,
          modelImageInput,
        });
        options?.signal?.throwIfAborted();
        const images = verified.map((image): PiRpcImage => ({ type: 'image', data: image.base64, mimeType: image.mimeType }));
        await params.operations.openSession(
          params.resumeSessionSelector && params.resumeProviderSessionId
            ? {
              selector: params.resumeSessionSelector,
              providerSessionId: params.resumeProviderSessionId,
            }
            : undefined,
        );
        if (request.delivery.kind === 'steer') {
          await params.operations.steerInFlightTurn(request, prompt, images);
        } else {
          const refusal = await params.operations.sendTurnPrompt(
            prompt,
            request.delivery.turnId,
            request.delivery.kind === 'followUp' ? 'followUp' : undefined,
            () => {
              publishAgentSessionInputCustody(request, { kind: 'accepted' }, publishCustody);
              accepted = true;
            },
            images,
            options?.signal,
            setNativeToolSelection ? () => {
              const changesTools = tools?.nativeToolSelection !== selection;
              if (!changesTools && !tools?.nativeToolSelectionAwaitsStart) return undefined;
              return {
                narrows: selection !== null,
                ...(changesTools ? { apply: () => setNativeToolSelection(selection) } : {}),
                ...(selection !== null ? { confirm: tools?.confirmNativeToolSelection } : {}),
              };
            } : undefined,
          );
          if (refusal) {
            publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: refusal, retryable: false }, publishCustody);
            return { status: 'unsupported', diagnostic: refusal, retryable: false };
          }
        }
        return { status: 'admitted' };
      } catch (error) {
        if (error instanceof PiTerminalWriterOpenError) {
          const reason = diagnostic(error.code, error.message, error);
          publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: reason, retryable: true }, publishCustody);
          if (!error.starting) await params.publishTerminalWriterNotice?.(error.message);
          return { status: 'rejected', diagnostic: reason, retryable: true };
        }
        if (error instanceof PiRpcNegativeAcknowledgementError && error.terminalDisposition === 'requiresOwnTurn') {
          return { status: 'rejected', diagnostic: diagnostic(STEER_REQUIRES_OWN_TURN, error.message), retryable: true };
        }
        if (error instanceof PiRpcNegativeAcknowledgementError && error.terminalDisposition === 'busy') {
          const reason = diagnostic('provider_temporarily_unavailable', error.message);
          publishAgentSessionInputCustody(request, { kind: 'rejected', diagnostic: reason, retryable: true }, publishCustody);
          return { status: 'rejected', diagnostic: reason, retryable: true };
        }
        if (error instanceof AgentInputImageUnavailableError) {
          const refusal = error.toSendResult();
          publishAgentSessionInputCustody(request, {
            kind: 'rejected', diagnostic: refusal.diagnostic, retryable: refusal.retryable,
          }, publishCustody);
          return refusal;
        }
        const outcomeUnknown = error instanceof PiRpcSubmissionOutcomeUnknownError;
        const providerFailure = error instanceof PiRpcNegativeAcknowledgementError
          ? readPiPromptRejectionDiagnostic(error)
          : null;
        if (providerFailure) {
          params.logger.warn('[PiRuntime] Provider prompt rejected', {
            classification: providerFailure.classification,
            providerCode: providerFailure.code,
            retryable: providerFailure.piRetryable,
          });
        }
        const usageLimit = providerFailure?.usageLimit;
        const serviceId = !accepted && usageLimit?.limitCategory === 'usage_limit' && usageLimit.quotaScope === 'account'
          ? await params.readNativeModelService()
          : undefined;
        const reason = providerFailure
          ? projectPiRuntimeFailureDiagnostic(serviceId && usageLimit ? {
            ...providerFailure,
            usageLimit: { ...usageLimit, connectedService: { serviceId, profileId: null, groupId: null } },
          } : providerFailure)
          : diagnostic(
            outcomeUnknown ? 'pi_input_outcome_unknown' : 'pi_input_rejected',
            error instanceof Error ? error.message : String(error),
            error,
          );
        publishAgentSessionInputCustody(request, accepted
          ? { kind: 'deliveryFailed', diagnostic: reason, duplicateRisk: 'unknown' }
          : outcomeUnknown
            ? { kind: 'unknown', diagnostic: reason }
            : { kind: 'rejected', diagnostic: reason, retryable: false }, publishCustody);
        // A non-admitted result is a definitive refusal to the host. A lost
        // reply after dispatch has to take its ambiguous-delivery path.
        if (outcomeUnknown) throw error;
        return {
          status: 'rejected',
          diagnostic: reason,
          retryable: providerFailure?.piRetryable ?? false,
        };
      }
    },
    async cancel(request, options) {
      if (options?.signal?.aborted) {
        return { status: 'unavailable', diagnostic: diagnostic('pi_cancel_aborted', 'Pi cancellation was aborted') };
      }
      try {
        return await params.operations.cancelTurn(request.turnId, request.reason);
      } catch (error) {
        return {
          status: 'unavailable',
          diagnostic: diagnostic('pi_cancel_failed', error instanceof Error ? error.message : String(error)),
        };
      }
    },
    async updateConfiguration(update, options) {
      if (options?.signal?.aborted) {
        return { status: 'unavailable', diagnostic: diagnostic('pi_configuration_aborted', 'Pi configuration update was aborted') };
      }
      if (update.mode.value) {
        return { status: 'unsupported', diagnostic: diagnostic('unsupported', 'Pi does not support session modes.') };
      }
      const toolFilterRefusal = readPiToolListRefusal(update);
      if (toolFilterRefusal) {
        return {
          status: 'unsupported',
          diagnostic: diagnostic(toolFilterRefusal.code, toolFilterRefusal.message),
        };
      }
      // Native tool restrictions are launch-only. Refuse the whole snapshot
      // before model/thinking effects so the host cannot retain unapplied intent.
      const permissionRefusal = readPermissionChangeRefusal(resolvePiConfiguredPermissionMode(update));
      if (permissionRefusal) return { status: 'unsupported', diagnostic: permissionRefusal };
      try {
        return { status: 'applied', changed: await params.operations.updateSessionRuntimeConfig(update) };
      } catch (error) {
        await params.reportStartupExit(error);
        return {
          status: 'rejected',
          // Native negative acknowledgements carry only refusal text. Keep that
          // diagnostic available to the initial configuration's startup classifier;
          // transport exceptions retain their independent canonical cause evidence.
          diagnostic: error instanceof PiRpcProcessExitError
            ? readPiMissingResumeDiagnostic(error, params.resumeSessionSelector) ?? diagnostic(error.code, error.message)
            : diagnostic('pi_configuration_failed', error instanceof Error ? error.message : String(error),
              error instanceof PiRpcNegativeAcknowledgementError ? undefined : error),
        };
      }
    },
    async compact(request, options) {
      if (options?.signal?.aborted) {
        return { status: 'rejected', diagnostic: diagnostic('pi_compaction_aborted', 'Pi compaction was aborted'), retryable: false };
      }
      if (activeCompaction) {
        return { status: 'rejected', diagnostic: diagnostic('pi_compaction_in_progress', 'Pi compaction is already running'), retryable: true };
      }
      activeCompaction = request;
      try {
        await params.prepareRemoteInput?.();
        options?.signal?.throwIfAborted();
        options?.signal?.addEventListener('abort', () => {
          if (activeCompaction === request) void params.operations.abortCompaction();
        }, { once: true });
        await params.operations.compactContext(request);
        return { status: 'admitted' };
      } catch (error) {
        settleActiveCompaction(options?.signal?.aborted ? 'cancelled' : 'failed');
        return {
          status: 'rejected',
          diagnostic: diagnostic('pi_compaction_failed', error instanceof Error ? error.message : String(error)),
          retryable: true,
        };
      }
    },
    watch(listener) {
      const unsubscribe = params.operations.subscribeRuntimeEvents(listener);
      return { dispose: unsubscribe };
    },
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      settleActiveCompaction('cancelled');
      compactionSubscription();
      params.clearSubscribers();
      await params.operations.resetOrDisposeRuntime();
    },
  };
}

function createPiConversationRuntimeOperations(
  params: Omit<PiRuntimeOperationsParams, 'sessionId'>,
  happierSessionId: string,
): Promise<PiConversationRuntime<AgentSessionRuntimeEvent>>;
function createPiConversationRuntimeOperations(
  params: Omit<PiRuntimeOperationsParams, 'sessionId'>,
): Promise<PiConversationRuntime>;
async function createPiConversationRuntimeOperations(
  params: Omit<PiRuntimeOperationsParams, 'sessionId'>,
  happierSessionId?: string,
): Promise<PiConversationRuntime | PiConversationRuntime<AgentSessionRuntimeEvent>> {
  const ownedSessionOpenLifecycle = params.eagerStart === true && !params.sessionOpenLifecycle
    ? createPiSessionOpenLifecycle({
      onLateCleanupError: (error) => {
        params.logger.warn('[PiRuntime] Late session-open resource cleanup failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    })
    : null;
  const sessionOpenLifecycle = params.sessionOpenLifecycle ?? ownedSessionOpenLifecycle;
  let modelDiscoveryDirectory: ReturnType<typeof createSecureTempDirectorySync> | null = null;
  let runtimeOwnsResources = false;
  let ownedToolsExtension: PreparedPiHappierToolsExtension | null = null;
  try {
  const normalizedEnv = normalizeEnv(params.env);
  const requestAuthEnabled = hasPiRequestAuthProvider(normalizedEnv);
  if (requestAuthEnabled) {
    assertPiRequestAuthRuntimeConfigured(normalizedEnv);
  }
  let requestAuthProducerVersion: string | null = null;
  const systemToolResolution = params.services.exec.systemTools.resolve({
    toolId: 'pi-cli',
    purpose: 'Run the Pi RPC runtime',
    cwd: params.cwd,
    ...(sessionOpenLifecycle ? { signal: sessionOpenLifecycle.signal } : {}),
  });
  const resolved = sessionOpenLifecycle
    ? await sessionOpenLifecycle.waitFor(systemToolResolution, 'system-tool resolution')
    : await systemToolResolution;
  const executable = resolved.executable;
  const resolutionClass = resolved.diagnostics
    ?.find(diagnostic => diagnostic.code === 'agent_cli_resolved')?.detail?.source;
  if (requestAuthEnabled) {
    requestAuthProducerVersion = await requireSupportedPiRequestAuthVersion(
      params,
      executable,
      sessionOpenLifecycle ?? undefined,
    );
  }
  const launchVersionPhase = 'Pi launch version probe';
  const nativeVersionProbe = requestAuthProducerVersion !== null ? Promise.resolve(requestAuthProducerVersion)
    : readPiVersionOutput(params.services.exec, executable, launchVersionPhase, sessionOpenLifecycle ?? undefined)
      .catch(() => {
        try { params.logger.warn('[PiRuntime] Could not read the Pi launch version'); }
        catch { /* A retired logger cannot change the probe result. */ }
        return undefined;
      });
  // Managed launch arguments and an already-running held turn can need the version from the first record.
  const requiresLaunchVersion = resolutionClass === 'managed' || params.adoptsHeldAgent === true;
  const launchVersion = requiresLaunchVersion ? await nativeVersionProbe : requestAuthProducerVersion ?? undefined;
  if (requiresLaunchVersion && launchVersion === undefined) sessionOpenLifecycle?.remainingMs(launchVersionPhase);
  const managedVersion = resolutionClass === 'managed' ? launchVersion : undefined;
  let happierToolsExtension = params.happierToolsExtension;
  if (!happierToolsExtension) {
    // The bridge observes extension input even when no host tools or MCP servers are configured.
    const preparation = preparePiHappierToolsExtension({
      directory: params.cwd,
      permissionMode: params.permissionMode,
      perTurnNativeTools: !happierSessionId,
      ...(params.nativeTurnFork ? { nativeTurnFork: params.nativeTurnFork } : {}),
    });
    ownedToolsExtension = sessionOpenLifecycle
      ? await sessionOpenLifecycle.waitFor(preparation, 'Happier input bridge preparation', async lateTools => await lateTools.dispose())
      : await preparation;
    happierToolsExtension = ownedToolsExtension;
  }
  let modelDiscoveryExtensionPath: string | undefined;
  if (params.models) {
    modelDiscoveryDirectory = createSecureTempDirectorySync({ prefix: 'happier-pi-models-' });
    modelDiscoveryExtensionPath = join(modelDiscoveryDirectory.path, 'model-discovery.mjs');
    await writeAtomicTextFile({
      path: modelDiscoveryExtensionPath,
      contents: buildPiModelDiscoveryExtensionSource({ background: true, output: 'stdout' }),
      mode: 0o600,
    });
  }
  const preserveManagedDefaults = supportsPiRegularTuiMode(managedVersion);
  const resumeSessionId = preserveManagedDefaults
    ? params.resumeSessionSelector ?? params.forkSourceProviderSessionId
    : params.forkSourceProviderSessionId ?? params.resumeSessionSelector;
  const sessionDirectory = await resolvePiRpcSessionDirectory({
    cwd: params.cwd,
    env: normalizedEnv,
    resumeSessionId: preserveManagedDefaults ? resumeSessionId : undefined,
    unsetEnvKeys: params.unsetEnvKeys,
    readEnvironment: params.services.exec.readEnvironment,
  });
  const launchOptions = { modelDiscoveryExtensionPath, nativeVersion: managedVersion, sessionDirectory };
  const createSpec = (selector: string | null | undefined) => createPiExecSpec({
    ...params,
    happierToolsExtension,
    env: normalizedEnv,
  }, executable, { ...launchOptions, resumeSessionId: selector });
  const spec = createSpec(resumeSessionId);
  // The Session opener supplies Pi's admitted launch overlay. The broker
  // substitutes the credential in that same environment slot.
  const environmentVariablePresent = Object.hasOwn(spec.launch.env, PI_PROVIDER_SECRET_ENV_KEY);
  const spawnRpc = (request: typeof spec, opening?: PiSessionOpenLifecycle) => params.services.exec.clients.spawn(request, opening || params.nativeLaunch ? {
    ...(opening ? { signal: opening.signal } : {}),
    ...(params.nativeLaunch ? { nativeLaunch: params.nativeLaunch } : {}),
  } : undefined);
  const processSpawn = spawnRpc(spec, sessionOpenLifecycle ?? undefined);
  let handle = sessionOpenLifecycle
    ? await sessionOpenLifecycle.waitFor(
      processSpawn,
      'process startup',
      async (lateHandle) => await lateHandle.dispose(),
    )
    : await processSpawn;
  const reportStartupExit = async (error: unknown): Promise<void> => {
    if (!happierSessionId || !(error instanceof PiRpcProcessExitError)) return;
    const stderr = error.readStartupStderr();
    if (!stderr) return;
    const nativeVersion = await nativeVersionProbe;
    const launchCompatibility = nativeVersion === undefined ? null : resolvePiRequestAuthCompatibility(nativeVersion);
    const observedVersion = launchCompatibility && 'version' in launchCompatibility ? launchCompatibility.version : null;
    const version = requestAuthProducerVersion ?? observedVersion ?? await readPiVersionOutput(
      params.services.exec, executable, 'startup exit version probe', sessionOpenLifecycle ?? undefined,
    ).then(output => {
      const compatibility = resolvePiRequestAuthCompatibility(output);
      return 'version' in compatibility ? compatibility.version : null;
    }, () => null);
    try {
      params.logger.diagnostic({
        code: error.code,
        severity: 'error',
        message: 'Pi RPC exited during Session startup',
        details: {
          executableBasename: redactBugReportSensitiveText(basename(resolved.executablePath)),
          resolutionClass: typeof resolutionClass === 'string' ? resolutionClass : null,
          executableVersion: version === null ? null : redactBugReportSensitiveText(version),
          environmentVariable: PI_PROVIDER_SECRET_ENV_KEY,
          environmentVariablePresent,
          ...stderr,
        },
      });
    } catch {
      // A retired diagnostic service cannot replace the startup failure.
    }
  };
  const subscribers = new Set<PiConversationEventHandler>();
  // Eager startup can emit conversation output before the host can attach its watcher.
  // Internal observers still receive events immediately; only the first consumer drains this history.
  let pendingStartupEvents: PiRuntimeEvent[] | null = [];
  let replayingStartupSubscriber: PiConversationEventHandler | null = null;
  let retainedRuntimeEvents: PiRuntimeEvent[] = [];
  let malformedRuntimeEventPublished = false;
  let terminalRuntimeEventPublished = false;
  let sequence = 0;
  const activeMcpCalls = new Map<string, Extract<PiRuntimeEvent, { kind: 'tool-call' }> | null>();
  const publishParsedRuntimeEvent = (event: PiRuntimeEvent): void => {
    if (terminalRuntimeEventPublished) return;
    if (event.kind === 'available-commands' || event.kind === 'provider-session-id') {
      retainedRuntimeEvents = retainedRuntimeEvents.filter((retained) => retained.kind !== event.kind);
      retainedRuntimeEvents.push(event);
    }
    if (event.kind === 'tool-call') {
      activeMcpCalls.set(event.toolCallId,
        activeMcpCalls.has(event.toolCallId) || !event.toolName.startsWith('mcp__') ? null : event);
    }
    if (event.kind === 'tool-result') activeMcpCalls.delete(event.toolCallId);
    if (event.kind === 'turn-complete' || event.kind === 'runtime-ended') activeMcpCalls.clear();
    pendingStartupEvents?.push(event);
    for (const subscriber of [...subscribers]) {
      if (subscribers.has(subscriber) && subscriber !== replayingStartupSubscriber) subscriber(event);
    }
    if (event.kind === 'runtime-ended') terminalRuntimeEventPublished = true;
  };
  const publishMalformedRuntimeEventDiagnostic = (): void => {
    params.logger.warn('[PiRuntime] rejected malformed AgentSessionRuntimeEvent payload');
    if (malformedRuntimeEventPublished) return;
    malformedRuntimeEventPublished = true;
    const diagnosticEvent: PiRuntimeFailureEvent = {
      kind: 'runtime-ended',
      emittedAtMs: Math.max(0, Math.trunc(Date.now())),
      cause: 'protocolError',
      retryable: true,
      diagnostic: {
        code: 'malformed_runtime_event',
        severity: 'error',
        message: 'Pi emitted a malformed native runtime event',
      },
    };
    if (operations) {
      operations.handleRuntimeFailure(diagnosticEvent);
    } else {
      publishRuntimeEvent(diagnosticEvent);
    }
  };
  const publishRuntimeEvent = (event: PiRuntimeEvent): void => {
    let observedEvent: PiRuntimeEvent = { ...event, emittedAtMs: event.emittedAtMs ?? Date.now() };
    if (happierSessionId) {
      const evidence = observedEvent.kind === 'turn-complete' ? observedEvent.lengthStop : undefined;
      const eventForValidation = {
        ...observedEvent,
        sequence: sequence + 1,
        sessionId: happierSessionId,
      };
      if (eventForValidation.kind === 'turn-complete') delete eventForValidation.lengthStop;
      const parsed = AgentSessionRuntimeEventSchema.safeParse(eventForValidation);
      if (!parsed.success) {
        publishMalformedRuntimeEventDiagnostic();
        return;
      }
      observedEvent = evidence && parsed.data.kind === 'turn-complete'
        ? { ...parsed.data, lengthStop: evidence }
        : parsed.data;
    }
    sequence += 1;
    publishParsedRuntimeEvent(observedEvent);
  };
  let operations: RuntimeOperationsWithRecordHandler | null = null;
  let usageObservationChain = Promise.resolve();
  const usageProjector = createPiSessionStatsUsageProjector();
  const blockingExtensionUiRequests = new Map<string, Readonly<{
    controller: AbortController;
    task: Promise<void>;
  }>>();
  let terminalBridge: Awaited<ReturnType<typeof createPiTerminalBridge>> | null = null;
  let rpc: PiJsonStreamRpcClient;
  let activeRpc: PiJsonStreamRpcClient | null;
  let unsubscribeProcessExit = () => {};
  let transition: Promise<unknown> | null = null;
  let disposing = false;
  const cancelBlockingExtensionUiRequests = async (): Promise<void> => {
    const active = [...blockingExtensionUiRequests.values()];
    for (const request of active) request.controller.abort();
    await Promise.allSettled(active.map((request) => request.task));
  };
  const handleBlockingExtensionUiRequest = (request: PiBlockingExtensionUiRequest): void => {
    if (blockingExtensionUiRequests.has(request.id)) return;
    const controller = new AbortController();
    // Pi expires the native dialog without sending a dismissal over RPC.
    const deadline = request.timeoutMs === null ? null : setTimeout(() => controller.abort(), request.timeoutMs);
    const task = (async (): Promise<void> => {
      let response: PiExtensionUiResponse | undefined;
      let stoppedTurnId: string | undefined;
      try {
        if (request.method === 'confirm' && request.title.startsWith(PI_MCP_APPROVAL_CALL_PREFIX)) {
          // The dialog carries only a native correlation id. Tool authority and
          // input come from the preceding structured Pi execution event.
          const call = activeMcpCalls.get(request.title.slice(PI_MCP_APPROVAL_CALL_PREFIX.length));
          if (call) {
            const nativeChoices: NonNullable<InteractionTransientApprovalAuthorRequestV1['nativeChoices']> = {
              requirementId: request.id,
              source: 'pi',
              choices: [
                { id: 'allow', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
                { id: 'allow_session', label: 'Allow for this session', decision: 'approved_for_session', scope: 'session',
                  response: { approved: true, decision: 'approved_for_session', allowedTools: [call.toolName] } },
                { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
                { id: 'stop', label: 'Stop', decision: 'abort', scope: 'once', response: { approved: false, decision: 'abort' } },
              ],
            };
            const approval = await params.services.interactions.requestApproval({
              kind: 'approval', title: 'Allow Pi to use an MCP tool?',
              subject: { kind: 'tool', name: call.toolName, input: call.input },
              allowSessionPersistence: true,
              nativeChoices,
            }, { signal: controller.signal, toolCallId: call.toolCallId, buildNativeChoices: ({ mcpTool }) => {
              const grant = nativeChoices.choices.find(choice => choice.id === 'allow_session')!;
              const catalogChoice = createMcpCatalogPermissionChoiceV1({ mcpTool, grant, existingChoices: nativeChoices.choices });
              return catalogChoice ? { ...nativeChoices, choices: [...nativeChoices.choices, catalogChoice] } : nativeChoices;
            } });
            response = { type: 'extension_ui_response', id: request.id,
              confirmed: approval.status === 'approved' && activeMcpCalls.get(call.toolCallId) === call };
            if (approval.status === 'declined' && activeMcpCalls.get(call.toolCallId) === call) {
              operations?.recordToolRefusal(call.turnId);
            }
            // A Session's host ends its own turn on Stop; in a Run only this conversation can.
            if (approval.status === 'userCancelled' && !happierSessionId) stoppedTurnId = call.turnId;
          } else {
            response = { type: 'extension_ui_response', id: request.id, confirmed: false };
          }
        } else {
          // A timed dialog ends with its requester, including when Pi continues the turn.
          response = buildPiExtensionUiResponse(request, await params.services.interactions.askQuestions(
            buildPiExtensionUiQuestionRequest(request),
            { signal: controller.signal, ...(deadline !== null ? { lifetime: 'occurrence' } : {}) },
          ));
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          params.logger.warn('[PiRuntime] Extension dialog interaction failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        if (deadline !== null) clearTimeout(deadline);
      }
      try {
        await rpc.write(response ?? { type: 'extension_ui_response', id: request.id, cancelled: true });
      } catch (error) {
        params.logger.warn('[PiRuntime] Extension dialog response failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        blockingExtensionUiRequests.delete(request.id);
      }
      if (stoppedTurnId === undefined) return;
      try {
        await operations?.cancelTurn(stoppedTurnId, 'user');
      } catch (error) {
        params.logger.warn('[PiRuntime] Could not stop the turn', { error: error instanceof Error ? error.message : String(error) });
      }
    })();
    blockingExtensionUiRequests.set(request.id, { controller, task });
  };
  const modelsSource = params.models
    ? createPiSessionModelsSource({
        providerModelId: params.providerModelId,
        providerConnectionId: params.providerConnectionId,
        readState: async () => (await rpc.send({ type: 'get_state' }, 30_000)).data,
        onError: (error) => {
          params.logger.warn('[PiRuntime] Model catalog refresh failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        },
      })
    : null;
  let mcpStartupFailure: Error | null = null;
  let capabilityNoticePublication = Promise.resolve();
  let nativeTurnForkResult: ReturnType<typeof readPiTurnForkResult> = null;
  let nativeTurnRollbackResult: ReturnType<typeof readPiTurnRollbackResult> = null;
  function onRecord(record: Readonly<Record<string, unknown>>) {
      if (record.type === PI_TURN_FORK_RESULT_TYPE) {
        if (params.nativeTurnFork) nativeTurnForkResult = readPiTurnForkResult(record);
        return;
      }
      if (record.type === PI_TURN_ROLLBACK_RESULT_TYPE) {
        nativeTurnRollbackResult = readPiTurnRollbackResult(record);
        return;
      }
      usageProjector.observeRecord(record);
      const extensionUserInput = parsePiExtensionUserInput(record);
      if (extensionUserInput !== null) {
        if (extensionUserInput.text === null) return;
        // Submission provenance is supplied by Pi's input hook, never inferred from user echoes.
        publishRuntimeEvent({
          kind: 'transcript-message-committed',
          messageId: `provider-user-prompt:${randomUUID()}`,
          role: 'user',
          text: extensionUserInput.text,
        });
        return;
      }
      if (record.type === PI_MCP_CAPABILITY_NOTICE_RECORD_TYPE) {
        const parsed = SessionCapabilityNoticeV1Schema.safeParse(record.notice);
        if (!parsed.success) {
          mcpStartupFailure = new Error('Pi emitted an invalid MCP capability notice');
          return;
        }
        const notice = parsed.data;
        if (params.mcpServersStrictMode === true) {
          mcpStartupFailure = new Error(`Pi MCP startup failed (${notice.items.map(item => item.code).join(', ')})`);
        }
        capabilityNoticePublication = capabilityNoticePublication.then(async () => {
          if (params.publishCapabilityNotice) await params.publishCapabilityNotice(notice);
          else params.logger.warn('[PiRuntime] MCP servers could not start', {
            items: notice.items.map(({ name, code }) => ({ name, code })),
          });
        }).catch((error: unknown) => {
          mcpStartupFailure = error instanceof Error ? error : new Error('Pi MCP capability notice publication failed');
        });
        return;
      }
      const catalog = parsePiModelDiscoveryRecord(record);
      if (catalog) {
        modelsSource?.observeCatalog(catalog);
        return;
      }
      if (record.type === 'runtime_event') {
        if (!happierSessionId || !isRecord(record.event) || 'lengthStop' in record.event) {
          publishMalformedRuntimeEventDiagnostic();
          return;
        }
        const { sequence: _sequence, sessionId: _sessionId, ...event } = record.event;
        publishRuntimeEvent(event as PiRuntimeEvent);
        return;
      }
      const blockingExtensionUiRequest = parsePiBlockingExtensionUiRequest(record);
      if (blockingExtensionUiRequest) {
        handleBlockingExtensionUiRequest(blockingExtensionUiRequest);
        return;
      }
      operations?.handleRuntimeRecord(record);
  }
  activeRpc = createPiJsonStreamRpcClient({
    handle, onEvent: onRecord,
    ...(sessionOpenLifecycle ? { isOpeningSession: sessionOpenLifecycle.isOpening } : {}),
  });
  const requireRpc = () => {
    const client = activeRpc ?? terminalBridge?.readRpc();
    if (!client) throw new PiTerminalWriterOpenError(params.terminalWriterNotice);
    return client;
  };
  rpc = params.nativeTerminal ? {
    async send(...args) { return await requireRpc().send(...args); },
    async write(record) { await requireRpc().write(record); },
    onExit(listener) { return requireRpc().onExit(listener); },
    async dispose() {
      disposing = true;
      await transition?.catch(() => undefined);
      try { await activeRpc?.dispose(); }
      finally { terminalBridge?.dispose(); }
    },
  } : activeRpc;
  let availableCommandsKnown = false;
  let availableCommandsRefresh: Promise<void> | null = null;
  let availableExtensionCommandNames: ReadonlySet<string> = new Set();
  const refreshAvailableCommands = (): Promise<void> => {
    if (availableCommandsKnown) return Promise.resolve();
    if (availableCommandsRefresh) return availableCommandsRefresh;
    availableCommandsKnown = false;
    const refresh = rpc.send({ type: 'get_commands' }, 30_000).then((response) => {
      const availableCommands = normalizePiAvailableCommands(response.data);
      availableExtensionCommandNames = readPiExtensionCommandNames(response.data);
      availableCommandsKnown = true;
      publishRuntimeEvent({
        kind: 'available-commands',
        emittedAtMs: Date.now(),
        commands: [...availableCommands],
      });
    }).catch((error: unknown) => {
      params.logger.warn('[PiRuntime] Command catalog refresh failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    availableCommandsRefresh = refresh;
    void refresh.finally(() => {
      if (availableCommandsRefresh === refresh) availableCommandsRefresh = null;
    });
    return refresh;
  };
  const isTerminalConnected = () => terminalBridge?.readRpc() != null;
  operations = createRuntimeOperations({
    rpc,
    isTerminalConnected,
    logger: params.logger,
    initialSessionId: params.initialSessionId ?? null,
    supportsAgentSettled: requiresLaunchVersion || launchVersion !== undefined
      ? supportsPiAgentSettled(launchVersion ?? '')
      : nativeVersionProbe.then(version => supportsPiAgentSettled(version ?? '')),
    supportsExtensionCommandStartHook: nativeVersionProbe.then(version => supportsPiExtensionCommandStartHook(version ?? '')),
    forkSourceProviderSessionId: params.forkSourceProviderSessionId,
    ...(params.nativeTurnFork ? { nativeTurnFork: {
      extensionPath: happierToolsExtension.extensionPath,
      readResult: () => nativeTurnForkResult,
    } } : {}),
    adoptsHeldAgent: params.adoptsHeldAgent === true,
    ...(params.nativeTerminal ? { prepareRemoteInput } : {}),
    providerModelId: params.providerModelId,
    nativeModelServices: params.nativeModelServices,
    mcpServerNames: params.mcpServerNames,
    subscribeRuntimeEvents(handler, replayStartupEvents = true) {
      subscribers.add(handler);
      if (replayStartupEvents && pendingStartupEvents !== null && replayingStartupSubscriber === null) {
        replayingStartupSubscriber = handler;
        try {
          // Reentrant publication appends to this same startup history instead of overtaking it.
          for (let index = 0; pendingStartupEvents !== null && index < pendingStartupEvents.length; index += 1) {
            handler(pendingStartupEvents[index]!);
          }
          pendingStartupEvents = null;
        } catch (error) {
          subscribers.delete(handler);
          throw error;
        } finally {
          replayingStartupSubscriber = null;
        }
      } else {
        for (const event of retainedRuntimeEvents) handler(event);
      }
      return () => {
        subscribers.delete(handler);
      };
    },
    publishRuntimeEvent,
    async resolveProviderNativeCommand(prompt) {
      const name = readLeadingPiExtensionCommandName(prompt);
      if (name === null) return false;
      await refreshAvailableCommands();
      return availableCommandsKnown ? availableExtensionCommandNames.has(name) : undefined;
    },
    refreshCommands: () => { void refreshAvailableCommands(); },
    observeAssistantUsage(record, turnId, observedAtMs) {
      const event = projectPiAssistantUsage({ record, turnId, observedAtMs });
      // A Run can't prove which history is its own, so Pi's saved history counts this answer for the Account.
      if (event) publishRuntimeEvent(happierSessionId ? event
        : { ...event, accounting: { ...event.accounting, replayObservationId: event.observationId } });
    },
    ...(happierSessionId ? { observeUsage(promptCacheLastUseAtMs?: number) {
      usageObservationChain = usageObservationChain.then(async () => {
        const response = await rpc.send({ type: 'get_session_stats' }, 30_000);
        const observedAtMs = Date.now();
        const event = usageProjector.project({
          stats: response.data,
          sessionId: happierSessionId,
          observationId: `pi-usage-${randomUUID()}`,
          observedAtMs,
          ...(promptCacheLastUseAtMs !== undefined ? { promptCache: { lastUseAtMs: promptCacheLastUseAtMs } } : {}),
        });
        if (event) {
          const { sessionId: _sessionId, ...conversationEvent } = event;
          publishRuntimeEvent(conversationEvent);
        }
      }).catch((error) => {
        params.logger.warn('[PiRuntime] Session usage refresh failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } } : {}),
    cancelBlockingExtensionUiRequests,
    ...(modelsSource ? { refreshModels: () => { void modelsSource.refresh(); } } : {}),
  });
  let modelsBinding: ReturnType<AgentSessionModelsService['bind']> | null = null;
  try {
    modelsBinding = modelsSource && params.models ? params.models.bind(modelsSource) : null;
  } catch (error) {
    modelsSource?.dispose();
    await rpc.dispose();
    throw error;
  }
  const bindRpcExit = (client: PiJsonStreamRpcClient) => client.onExit(result => {
    operations?.handleProcessExit(result);
  });
  unsubscribeProcessExit = bindRpcExit(activeRpc);

  async function persistedSessionFile(identity: PiOpenedSessionIdentity): Promise<string | null> {
    if (!identity.sessionFile) return null;
    try {
      return (await stat(identity.sessionFile)).isFile() ? identity.sessionFile : null;
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function prepareRemoteInput(): Promise<void> {
    if (transition) await transition;
    if (activeRpc || terminalBridge?.readRpc() || disposing) return;
    const reopen = async () => {
      const identity = operations!.readSessionIdentity();
      const sessionFile = await persistedSessionFile(identity);

      // A transport close is not writer retirement. This is the only re-spawn boundary.
      terminalBridge?.assertWriterRetired(params.terminalWriterNotice);
      terminalBridge?.dispose();
      terminalBridge = null;
      const nextHandle = await spawnRpc(createSpec(sessionFile));
      const nextRpc = createPiJsonStreamRpcClient({ handle: nextHandle, onEvent: onRecord });
      try {
        const state = readSessionIdentityFromState((await nextRpc.send({ type: 'get_state' })).data);
        if (!state.sessionId || (sessionFile && (state.sessionId !== identity.sessionId || state.sessionFile !== sessionFile))
          || !operations!.adoptTerminalIdentity(state)) {
          throw new Error('Pi did not reopen the same session.');
        }
      } catch (error) {
        await nextRpc.dispose();
        await nextHandle.wait();
        throw error;
      }
      activeRpc = nextRpc;
      handle = nextHandle;
      unsubscribeProcessExit = bindRpcExit(nextRpc);
      availableCommandsKnown = false;
    };
    const pending = reopen();
    transition = pending;
    try { await pending; }
    finally { transition = null; }
  }

  async function publishTerminalWriterNotice(message: string, bridge = terminalBridge): Promise<void> {
    if (bridge?.claimWriterOpenNotice() === false) return;
    try {
      await params.publishTerminalWriterNotice?.(message);
    } catch {
      params.logger.warn('[PiRuntime] Could not publish terminal writer notice');
    }
  }

  async function prepareTerminalPresentation(request?: Parameters<NonNullable<PiSessionRuntime['prepareTerminalPresentation']>>[0]) {
    const lifetime = request?.providerAttachLifetime;
    if (!lifetime) throw new PiTerminalWriterOpenError(params.terminalWriterNotice);
    if (transition) await transition;
    if (terminalBridge?.readRpc()) throw new PiTerminalWriterOpenError(params.terminalWriterNotice);
    await prepareRemoteInput();
    lifetime.throwIfAborted();
    const prepare = async () => {
      const previous = activeRpc;
      if (!previous) throw new PiTerminalWriterOpenError(params.terminalWriterNotice);
      const state = (await previous.send({ type: 'get_state' })).data;
      const identity = operations!.readSessionIdentity();
      const sessionFile = await persistedSessionFile(identity);
      const model = isRecord(state) && isRecord(state.model)
        && typeof state.model.provider === 'string' && typeof state.model.id === 'string'
        ? { provider: state.model.provider, id: state.model.id } : undefined;
      const bridge = await createPiTerminalBridge({
        lifetime,
        expandPromptTemplates: supportsPiUserMessageTemplateExpansion(await nativeVersionProbe ?? ''),
        onRecord,
        onHello: next => operations!.adoptTerminalIdentity(next),
      });
      try {
        operations!.verifyTerminalHandoffIdle();
        unsubscribeProcessExit();
        activeRpc = null;
        terminalBridge = bridge;
        await previous.dispose();
        await handle.wait();
      } catch (error) {
        bridge.dispose();
        throw error;
      }
      const providerAttach = params.providerModelId !== undefined;
      const { args, requiredFiles } = buildPiRpcLaunch({
        terminal: { extensionPath: bridge.extensionPath, model },
        ...(providerAttach ? { providerModelId: params.providerModelId, env: normalizedEnv } : {}),
        nativeVersion: managedVersion,
        sessionDirectory,
        resumeSessionId: sessionFile,
        thinkingLevel: isRecord(state) && typeof state.thinkingLevel === 'string' ? state.thinkingLevel : undefined,
        skillsRoot: params.skills?.skillsRoot,
        permissionMode: params.permissionMode,
        happierToolsExtension,
      });
      return {
        ...piTerminalPresentation(params.cwd, args),
        ...(providerAttach ? {
          launchInputs: { requiredFiles, environment: { values: normalizedEnv, unset: params.unsetEnvKeys ?? [] } },
        } : {}),
        async checkRemoteHandoff(reason?: 'runtime_replacement') {
          if (reason === 'runtime_replacement') {
            try {
              bridge.assertWriterRetired(params.terminalWriterNotice);
              return null;
            } catch (error) {
              if (!(error instanceof PiTerminalWriterOpenError)) throw error;
              if (!error.starting) await publishTerminalWriterNotice(error.message, bridge);
              return { code: error.code, message: error.message };
            }
          }
          if (!bridge.hasLostWriterConnection()) return null;
          const { code, message } = new PiTerminalWriterOpenError(params.terminalWriterNotice);
          await publishTerminalWriterNotice(message, bridge);
          return { code, message };
        },
      };
    };
    const pending = prepare();
    transition = pending;
    try { return await pending; }
    finally { transition = null; }
  }
  async function readNativeModel() {
    const state = await rpc.send({ type: 'get_state' }).then(response => response.data, () => undefined);
    return isRecord(state) && isRecord(state.model) ? state.model : undefined;
  }
  const activeInput = params.nativeTerminal ? params.activeInput : undefined;
  const canSteer = () => terminalBridge === null || isTerminalConnected();
  const activeInputBinding = activeInput?.bind({
    isTurnInFlight: operations.hasActiveInput,
    async waitForInputReady() {
      if (transition) await transition;
      const bridge = terminalBridge;
      if (!bridge) return;
      await bridge.startup;
      if (!bridge.hasLostWriterConnection()) {
        // The native turn can fail and still release the next input.
        await operations!.waitForTurnCompletion().catch(() => undefined);
        await bridge.waitForCompaction();
      }
      if (bridge.hasLostWriterConnection()) {
        await publishTerminalWriterNotice(new PiTerminalWriterOpenError(params.terminalWriterNotice).message, bridge);
        await bridge.retirement;
      }
    },
    canSteer,
    canInterruptForPendingInput: () => terminalBridge === null,
    onPromptQueued() {},
    applyPermissionIntentDuringTurn: () => ({ status: 'unsupported', reason: 'pi_permission_change_requires_restart' }),
    clearTerminalComposer: () => ({ ok: false, status: 'unsupported' }),
    interruptPendingInputAndRun: () => ({ ok: false, status: 'unsupported' }),
  });
  let publishedSteerAvailable: boolean | undefined;
  const publishSteerAvailability = (turnInFlight: boolean): void => {
    if (!activeInput) return;
    const steerAvailable = turnInFlight && canSteer();
    if (publishedSteerAvailable === steerAvailable) return;
    try {
      activeInput.publishStatus({
        steerAvailable,
        steerUnavailableReason: steerAvailable ? null : 'turn_settling',
        stateUpdatedAtMs: Date.now(),
        terminalComposerDraftPresent: false,
        terminalComposerClearSupported: false,
        inFlightConfigurationApplySupported: false,
        pendingInputInterruptAndRunLocalId: null,
        pendingInputInterruptAndRunStateAt: null,
      });
      publishedSteerAvailable = steerAvailable;
    } catch {
      // The session host can retire this publication scope before Pi finishes.
      params.logger.debug('Pi active-input status publication unavailable');
    }
  };
  publishSteerAvailability(operations.hasActiveInput());
  const unsubscribeSteerAvailability = activeInput && operations.subscribeRuntimeEvents(event => {
    switch (event.kind) {
      case 'turn-start':
        publishSteerAvailability(true);
        break;
      case 'turn-complete':
      case 'turn-cancelled':
      case 'turn-failed':
      case 'runtime-ended':
        publishSteerAvailability(false);
        break;
    }
  }, false);
  const runtime = createPiConversationRuntime({
    operations,
    ...(params.nativeTerminal ? { prepareRemoteInput, publishTerminalWriterNotice, isTerminalConnected } : {}),
    ...(!happierSessionId ? { tools: happierToolsExtension } : {}),
    inputFiles: params.inputFiles,
    async readModelImageInput() {
      if (params.providerModelId !== undefined) return params.providerModelImageInput;
      const input = (await readNativeModel())?.input;
      if (!Array.isArray(input)) return undefined;
      if (input.includes('image')) return 'supported';
      return input.length === 1 && input[0] === 'text' ? 'unsupported' : undefined;
    },
    permissionMode: params.permissionMode,
    workspaceWrites: params.workspaceWrites,
    logger: params.logger,
    reportStartupExit,
    async readNativeModelService() {
      if (!params.nativeModelServices?.size) return undefined;
      const provider = readString((await readNativeModel())?.provider);
      return provider ? params.nativeModelServices.get(provider) : undefined;
    },
    resumeSessionSelector: readString(params.resumeSessionSelector),
    resumeProviderSessionId: readString(params.resumeProviderSessionId),
    clearSubscribers: () => {
      activeMcpCalls.clear();
      unsubscribeSteerAvailability?.();
      activeInputBinding?.dispose();
      modelsBinding?.dispose();
      modelsBinding = null;
      modelsSource?.dispose();
      unsubscribeProcessExit();
      subscribers.clear();
      pendingStartupEvents = null;
    },
  });
  if (params.eagerStart === true) {
    try {
      await operations.openSession(
        params.resumeSessionSelector && params.resumeProviderSessionId
          ? {
            selector: params.resumeSessionSelector,
            providerSessionId: params.resumeProviderSessionId,
          }
          : undefined,
        sessionOpenLifecycle ?? undefined,
      );
      await capabilityNoticePublication;
      if (mcpStartupFailure) throw mcpStartupFailure;
    } catch (error) {
      await reportStartupExit(error);
      await disposeFailedPiOpenResource(params.logger, 'native_process', () => runtime.dispose());
      const missing = readPiMissingResumeDiagnostic(error, params.resumeSessionSelector);
      if (missing) throw new PluginError({ ...missing, retryable: false });
      throw error;
    }
  }
  runtimeOwnsResources = true;
  const sourceEnvironment = readPiSessionStoreEnvironment({
    env: spec.launch.env,
    unsetEnvKeys: spec.launch.unsetEnvKeys,
    readEnvironment: params.services.exec.readEnvironment,
  });
  return {
    ...runtime,
    ...(params.nativeTerminal ? { prepareTerminalPresentation } : {}),
    ...(happierSessionId ? {
      describeExternalTranscriptSource({ providerSessionId, nativeSessionLogPath }) {
        const opened = operations.readSessionIdentity();
        const file = nativeSessionLogPath ?? (opened.sessionId === providerSessionId ? opened.sessionFile : null);
        return file ? describeOpenedPiTranscriptSource(sourceEnvironment, params.cwd, file) : undefined;
      },
    } : {}),
    ...(happierSessionId ? { conversationRollback: createPiTurnRollbackControl({
      rpc,
      configPath: happierToolsExtension.configPath,
      extensionPath: happierToolsExtension.extensionPath,
      readSessionId: () => operations?.readSessionIdentity().sessionId ?? null,
      takeResult() {
        const result = nativeTurnRollbackResult;
        nativeTurnRollbackResult = null;
        return result;
      },
      onCleanupError(error) {
        params.logger.warn('[PiRuntime] Could not retire the native rollback request', {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    }) } : {}),
    async dispose() {
      try { await runtime.dispose(); }
      finally {
        try { await ownedToolsExtension?.dispose(); }
        finally { modelDiscoveryDirectory?.cleanup(); }
      }
    },
  };
  } finally {
    if (!runtimeOwnsResources) {
      await disposeFailedPiOpenResource(params.logger, 'tool_bridge', () => ownedToolsExtension?.dispose());
      await disposeFailedPiOpenResource(params.logger, 'model_discovery', () => modelDiscoveryDirectory?.cleanup());
    }
    ownedSessionOpenLifecycle?.dispose();
  }
}

/** Opens Pi without manufacturing a Happier Session envelope. */
export async function createPiExecutionRunConversation(
  params: PiExecutionRunConversationParams,
): Promise<PiConversationRuntime> {
  return await createPiConversationRuntimeOperations(params);
}

export async function createPiRuntimeOperations(params: PiRuntimeOperationsParams): Promise<PiSessionRuntime> {
  const { sessionId, ...conversationParams } = params;
  const conversation = await createPiConversationRuntimeOperations(conversationParams, sessionId);
  return {
    ...conversation,
    inFlightSteerSupported: true,
    runtimeCapabilities: {
      sessionCapabilities: AGENT_DEFINITION.core.sessionCapabilities,
      ...(conversation.prepareTerminalPresentation ? {
        localControl: { supported: true, topology: 'shared', attachStrategy: 'provider_attach', remoteWritable: true },
      } : {}),
      backend: { session: { media: { acceptsImageInput: {
        supported: params.inputFiles !== undefined && params.providerModelImageInput !== 'unsupported',
      } } } },
    },
    dispose: async () => await conversation.dispose(),
  };
}
