import { isDeepStrictEqual } from 'node:util';
import { createMcpCatalogPermissionChoiceV1 } from '@happier-dev/plugin-sdk/interactions';
import { createOpenCodeChildTranscriptText } from './childTranscriptText.js';
import { readOpenCodeNativeChildOutcome, type OpenCodeNativeChildStatus } from './nativeChildOutcome.js';
import { isSessionModeSelectionUnavailable, readDistinctNativeForkChildSessionId, resolvePromptCacheLastUseAtMs, resolveUsageTokenCategories } from '@happier-dev/plugin-sdk/agents/runtime';
import { parseTimestampMs, PluginError } from '@happier-dev/plugin-sdk';
import { randomUUID } from 'node:crypto';
import { normalizeOpenCodePaidUsage } from '../../usage/paidUsage.js';
import { isOpenCodeModelSelectable } from '../../models/eligibility.js';
import { buildOpenCodeModelCatalogFromProviders } from '../../preflight/models.js';
import { buildOpenCodeModesFromAgents } from '../../preflight/modes.js';
import type { OpenCodeModelCatalogSnapshot, OpenCodeModeCatalogSnapshot, OpenCodePromptSendMeta } from './operations.js';
import { publishOpenCodeNativeTodosWorkState } from '../workState.js';
import type { ManagedServiceHandle, ManagedServiceSnapshot } from '@happier-dev/plugin-sdk/managed-services';
import type { OpenCodeBackgroundShellToolResult, OpenCodeRuntimeTurnOperations } from './operations.js';
import { readOpenCodeTurnCheckpoint } from './turnCheckpoint.js';
import {
  buildOpenCodeRuntimeIssue,
  buildOpenCodeProviderErrorIssue,
  createOpenCodeCompactionDiagnostic,
  publishOpenCodeTurnCancelled,
  publishOpenCodeRuntimeEvent,
  publishOpenCodeTurnFailed,
  projectOpenCodeRuntimeScope,
} from './openCodeRuntimeEvents.js';
import type { OpenCodeServerClient, OpenCodeServerPermissionReply } from './openCodeServerClient.js';
import { OpenCodeServerAbortTimeoutError, OpenCodeServerHttpError, OpenCodeServerUnsupportedOperationError } from './openCodeServerClient.js';
import {
  OpenCodeSkillIdentityError,
  openCodeV2SelectionEvents,
  readOpenCodeV2BackgroundShellInboxResult,
  readOpenCodeV2BackgroundShellResult,
  readOpenCodeV2ModelRef,
  type OpenCodeV2BackgroundShellResult,
} from './openCodeV2Wire.js';
import { openCodeThinkingOptionId } from '../../config/thinking.js';
import type { OpenCodeMcpRegistrationResult, OpenCodeSessionMcpProjection } from './mcpRegistration.js';
import { OpenCodeMcpRegistrationError, resolveOpenCodeProjectedMcpToolName } from './mcpRegistration.js';
import { asRecord, canOpenCodeAssistantFinishSettleExecution, isOpenCodeNativeAbortError, normalizeString, readNonBlankOpaqueIdentifier, readOpenCodeV2IdleMessage } from './openCodeParsing.js';
import { formatOpenCodeServerPromptErrorMessage } from './formatOpenCodeServerPromptErrorMessage.js';
import type { OpenCodeToolPart } from './foregroundToolTracker.js';
import { isOpenCodeBackgroundLaunchAcknowledgement, isTerminalOpenCodeToolPartStatus, createOpenCodeForegroundToolTracker } from './foregroundToolTracker.js';
import {
  OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE,
  createOpenCodeManagedServerTurnInterruptionSupervisor,
  type OpenCodeManagedServerTurnInterruptionDeps,
  type OpenCodeManagedServerTurnInterruptionSupervisor,
} from './managedServerTurnInterruptionSupervisor.js';
import { hasOpenCodeManagedProcessExited } from './managedServerState.js';
import { attachOpenCodeProviderEventSubscriptionIfNeeded } from './providerEvents.js';
import {
  buildOpenCodePermissionApprovalRequest,
  mapOpenCodeApprovalResultToReply,
  readOpenCodePermissionAsk,
  readOpenCodeApprovalReplyMessage,
  isOpenCodePermissionOfTool,
  readOpenCodePermissionRequestId,
} from './permissionBridge.js';
import type { OpenCodePromptModel } from './promptConfig.js';
import { isOpenCodeInputRefusal, OpenCodePromptIdentityUnresolvedError, OpenCodePromptTurnRetiredBeforeDispatchError } from './promptSubmissionError.js';
import { normalizeOpenCodePromptConfigUpdate } from './promptConfig.js';
import { isOpenCodeProviderBindingKey } from '../../providerBinding/adapter.js';
import { maybeFailOnOpenCodeRetryStatus } from './retryFailure.js';
import { createOpenCodeRetryProgress } from './retryProgress.js';
import { publishOpenCodeProviderSessionId } from './sessionIdentity.js';
import {
  createOpenCodeServerRuntimeState,
  claimOpenCodeActiveTurnForTerminalEvent,
  readEventSessionId,
  readOpenCodeNativeChildSessionId,
  readOpenCodeToolCallKey,
  readOpenCodeToolPart,
  readProviderEvent,
  readStatusType,
} from './state.js';
import {
  classifyOpenCodeAssistantCompletion,
  classifyOpenCodeMessageForProjection,
  classifyOpenCodePartForProjection,
  extractOpenCodeProjectedText,
} from './transcript/projection/index.js';
import { OPEN_CODE_TRANSCRIPT_PART_BREAK, readOpenCodeTranscriptPartBreak } from './transcript/projection/text.js';
import { publishOpenCodeToolPartRuntimeEvents } from './toolEvents.js';
import { buildOpenCodeHostQuestions } from './openCodeQuestions.js';
import {
  buildOpenCodeProviderSessionMessageKey,
  buildOpenCodeRuntimeTranscriptLocalId,
} from './transcript/identity.js';
import { completeOpenCodeTurnIfReady } from './turnCompletion.js';
import { readOpenCodeV1CompactionHistory } from './v1CompactionHistory.js';
import { createOpenCodeHappierAuthoredProviderUserMessageIds } from './happierAuthoredProviderUserMessages.js';
import type { OpenCodeRuntimeContext } from './runtimeContext.js';
import { buildOpenCodeSessionScopedPermissionRuleset, type OpenCodeToolPolicy, readOpenCodePermissionIntentChangeRefusal } from '../../permissions/policy.js';
import type { OpenCodeRuntimeActivitySnapshot, OpenCodeRuntimeEvent, OpenCodeRuntimeScope } from './runtimeEvents.js';
import type { OpenCodeServerDialect } from './dialect.js';
import { normalizeSlashCommandName, readLeadingSlashCommandName, type SessionRuntimeIssueV1 } from '@happier-dev/plugin-sdk/sessions';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';

type OpenCodeCompactionOutcome =
  | { phase: 'completed' | 'cancelled' }
  | { phase: 'failed'; diagnostic: ReturnType<typeof createOpenCodeCompactionDiagnostic> };

function isPromptRejectedBeforeProviderEffect(error: unknown): boolean {
  // OpenCode can persist the input before a server error interrupts the response.
  return (error instanceof OpenCodeServerHttpError && error.status >= 400 && error.status < 500)
    || isOpenCodeInputRefusal(error)
    || error instanceof OpenCodeMcpRegistrationError
    || error instanceof OpenCodeSkillIdentityError
    || error instanceof OpenCodeServerUnsupportedOperationError;
}

/** Somebody answered first, or OpenCode withdrew the request: 404, and 409 for a settled OpenCode 2 form. */
function isOpenCodeRequestAlreadySettled(error: unknown): boolean {
  return error instanceof OpenCodeServerHttpError && (error.status === 404 || error.status === 409);
}

function projectOpenCodeNativeChildStatus(
  part: OpenCodeToolPart,
): 'running' | 'completed' | 'failed' | 'aborted' {
  if (part.state.status === 'completed') {
    return isOpenCodeBackgroundLaunchAcknowledgement(part) ? 'running' : 'completed';
  }
  if (part.state.status === 'error' || part.state.status === 'failed') return 'failed';
  if (
    part.state.status === 'cancelled'
    || part.state.status === 'canceled'
    || part.state.status === 'aborted'
  ) return 'aborted';
  return 'running';
}

function normalizeOpenCodePromptResponseMessages(response: unknown): readonly unknown[] {
  if (Array.isArray(response)) return response;
  const record = asRecord(response);
  if (!record) return [];
  const messages = record.messages;
  if (Array.isArray(messages)) return messages;
  const message = record.message;
  if (message !== undefined && message !== null) {
    const nested = normalizeOpenCodePromptResponseMessages(message);
    if (nested.length > 0) return nested;
  }
  const projection = classifyOpenCodeMessageForProjection(response);
  return projection.kind === 'unknown' ? [] : [response];
}

type Deferred<T> = Readonly<{
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}>;

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// A dispatched prompt without conclusive native evidence keeps unknown custody on managed exit.
type PendingPromptAcceptance = Readonly<{
  turnId: string;
  inputIds: Extract<OpenCodeRuntimeEvent, { kind: 'turn-failed' }>['unresolvedInputIds'];
}> & (
  | Readonly<{ kind: 'awaiting_response'; observe(): Promise<void> }>
  | Readonly<{ kind: 'resolving_identity'; acceptCompletedReply(): boolean }>
);

type NativeChildLaunchApproval = Readonly<{
  turnId: string;
  requestDecision: OpenCodeRuntimeContext['sessions']['current']['permissions']['requestDecision'];
  abortController: AbortController;
}>;

type NativeToolPart = OpenCodeToolPart & Readonly<{
  pendingChildLaunch?: Readonly<{ approval: NativeChildLaunchApproval | undefined }>;
}>;

export function createOpenCodeServerRuntimeController(params: Readonly<{
  ctx: OpenCodeRuntimeContext;
  directory: string;
  scope: OpenCodeRuntimeScope;
  client: OpenCodeServerClient;
  env?: Readonly<Record<string, string>>;
  permissionMode?: string | null;
  toolPolicy?: OpenCodeToolPolicy;
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  dialect?: OpenCodeServerDialect;
  providerModelId?: string;
  pinNativeAgent?: boolean;
  /** Happier's own instructions for a Session, or null when it has none. A Run leaves them out. */
  startupInstructions?: string | null;
  readManagedServiceSnapshot?: () => ManagedServiceSnapshot | null | undefined;
  stopManagedProcess?: ManagedServiceHandle['stop'];
  restartManagedProcess?: () => Promise<{ mcpRegistration: Promise<OpenCodeMcpRegistrationResult> } | null>;
  mcpRegistration: Promise<OpenCodeMcpRegistrationResult>;
  mcpProjection: OpenCodeSessionMcpProjection;
}>): OpenCodeRuntimeTurnOperations & Pick<OpenCodeManagedServerTurnInterruptionSupervisor, 'observeManagedServiceSnapshot'> {
  const client = params.client;
  let mcpRegistration = params.mcpRegistration;
  const sessionPermissions = buildOpenCodeSessionScopedPermissionRuleset(params.permissionMode, params.mcpProjection, params.mcpToolPolicy, params.toolPolicy);
  const state = createOpenCodeServerRuntimeState();
  const foregroundToolTracker = createOpenCodeForegroundToolTracker();
  const messageHandlers = new Set<(message: OpenCodeRuntimeEvent) => void>();
  const handledPermissionRequestKeys = new Set<string>();
  const handledQuestionRequestKeys = new Set<string>();
  const pendingQuestionRequestKeys = new Set<string>();
  const pendingPermissionRequestKeys = new Set<string>();
  /** Requests a person still sees here, by native Session and request. OpenCode names the one that somebody answered elsewhere. */
  const presentedNativeRequests = new Map<string, (reply: unknown) => void>();
  let retryTurnRequestInventory = false;
  const pendingPermissionDecisionAbortControllers = new Set<AbortController>();
  const observedV1CompactionPhases = new Map<string, 'started' | 'terminal'>();
  let activeV2Compaction: { compactionId: string; trigger: 'automatic' | 'manual' } | null = null;
  let activeHostCompaction: (Parameters<OpenCodeRuntimeTurnOperations['compactContext']>[0] & { terminal: boolean }) | null = null;
  let currentTurnPermissionRejected = false;
  // Lane H/S2: in-memory dedupe gate for externally-authored (e.g. OpenCode TUI) user messages
  // mirrored into the Happier transcript while no Happier turn is active. Assistant dedupe reuses the
  // existing `state.emittedAssistantMessageIds`. Both pair with deterministic provider-session/message
  // localIds so a re-mirror after reconnect/resume cannot duplicate (server-side localId dedupe).
  const observedExternalUserMessageIds = new Set<string>();
  const pendingV1NativeUserMessageIds = new Set<string>();
  const happierAuthoredProviderUserMessageIds = createOpenCodeHappierAuthoredProviderUserMessageIds({
    ctx: params.ctx,
    readProviderSessionId: () => state.providerSessionId,
  });
  let passiveTranscriptProjectionInFlight: Promise<readonly unknown[] | null> | null = null;
  let passiveTranscriptProjectionRerunRequested = false;
  let historicalIdentityReconciliationPending = false;
  let promptModel: OpenCodePromptModel | null = null;
  // V1 takes the model with each message only; this one replaces a Provider's model that the Session still names.
  let ownModelAfterProvider: OpenCodePromptModel | null = null;
  let promptAgent: string | null = null;
  let modelCatalog: OpenCodeModelCatalogSnapshot = { observedAt: 0, models: null, currentModelId: null };
  let modeCatalog: OpenCodeModeCatalogSnapshot = { observedAt: 0, modes: null, currentModeId: null };
  let selectedNativeVariant: string | null | undefined;
  let appliedPromptVariant: Readonly<{ modelId: string; variant: string }> | null = null;
  const followsNativeSelection = params.dialect === 'v2' && params.scope.kind === 'session' && !params.providerModelId;
  let commandCatalog: Array<Readonly<{ name: string; description?: string }>> | null = null;
  const dialect = params.dialect ?? 'v1';
  const supportsNativeChildControl = dialect === 'v2' && params.scope.kind === 'session';
  // Only a locally owned process supplies an exit observation if the event stream never returns.
  const observesNativeChildActivity = dialect === 'v2' && params.stopManagedProcess !== undefined;
  type ProviderStatusObservation = {
    type: 'busy' | 'idle' | 'unknown';
    failedExecution?: true;
    idleAtMs?: number;
    settleAfterPromptAcceptance?: true;
  };
  let providerStatus: ProviderStatusObservation | null = null;
  /** What OpenCode V1 last reported against the current turn. It proves nothing until the turn is idle without an answer. */
  let currentTurnSessionError: Readonly<{ error: unknown }> | null = null;
  let nextStatusObservationSequence = 0;
  let acceptedStatusObservationSequence = 0;
  let turnCompletionReadAbort: AbortController | null = null;
  const cancelledTurnCompletion = Symbol('OpenCode turn cancelled');
  const readTurnCompletionSignal = () => (turnCompletionReadAbort ??= new AbortController()).signal;
  const forgetTurnIdle = (): void => {
    if (providerStatus?.type === 'idle') providerStatus = null;
  };
  let pendingCancellation: Readonly<{ turnId: string; reason: Parameters<OpenCodeRuntimeTurnOperations['cancelTurn']>[0]; completion: Promise<void> }> | null = null;
  let nativeCommandTurnId: string | null = null;
  let nativeCommandResponsePending = false;
  let deliveredNativePromptProjected = false;
  let pendingV2WakeInboxId: string | null = null;
  let nativeLiveTranscriptReady = true;
  let pendingPromptAcceptance: PendingPromptAcceptance | null = null;
  const liveMessageProjectionById = new Map<string, 'assistant' | 'suppressed'>();
  const livePartTypes = new Map<string, string>();
  const liveMessagesWithText = new Set<string>();
  const openV1StepBySession = new Map<string, string>();
  const v1RetryPublications = new Map<string, number>();
  const transcriptPublicationId = (sessionId: string, messageId: string): string =>
    buildOpenCodeRuntimeTranscriptLocalId(sessionId, messageId, v1RetryPublications.get(messageId));

  const observeV1Step = (sessionId: string, part: Record<string, unknown> | null): void => {
    const messageId = readNonBlankOpaqueIdentifier(part?.messageID);
    if (!messageId) return;
    if (part?.type === 'step-start') openV1StepBySession.set(sessionId, messageId);
    if (part?.type === 'step-finish' && openV1StepBySession.get(sessionId) === messageId) openV1StepBySession.delete(sessionId);
  };

  const takeOpenV1Step = (sessionId: string): string | undefined => {
    const messageId = openV1StepBySession.get(sessionId);
    openV1StepBySession.delete(sessionId);
    return messageId;
  };
  const livePartTexts = new Map<string, { text: string; finished: boolean }>();
  let lastLiveReasoningPartId: string | null = null;
  let nextAssistantHistoryRefreshAtMs = 0;
  let serverConnectedDeferred = createDeferred<void>();
  let serverConnected = false;

  const markProviderUserMessageAsHappierAuthored = async (messageId: string): Promise<void> => {
    await happierAuthoredProviderUserMessageIds.add(messageId);
  };

  const wakeServerConnectedWaiters = (): void => {
    const deferred = serverConnectedDeferred;
    serverConnectedDeferred = createDeferred<void>();
    deferred.resolve();
  };

  const resetServerConnectedReadiness = (): void => {
    serverConnected = false;
    state.currentV2PromptStep = null;
    pendingV2WakeInboxId = null;
    wakeServerConnectedWaiters();
  };

  const retireProviderEventSubscription = (): void => {
    state.subscriptionAbort?.abort();
    state.subscriptionAbort = null;
    if (state.subscriptionReconnectTimer) {
      clearTimeout(state.subscriptionReconnectTimer);
      state.subscriptionReconnectTimer = null;
    }
    resetServerConnectedReadiness();
  };

  const markServerConnected = (): void => {
    serverConnected = true;
    wakeServerConnectedWaiters();
  };

  const markServerReadinessUnavailableFallback = (error: unknown): void => {
    if (!params.readManagedServiceSnapshot) return;
    params.ctx.logger.debug('[OpenCodeServer] provider event subscription unavailable before server.connected; falling back to managed-server health readiness', {
      error,
    });
    if (observesNativeChildActivity && nativeChildActivity.state === 'active') {
      publishNativeChildActivity({ kind: 'runtime-activity-snapshot', state: 'unknown', activeCount: 0 });
    }
    // Preserve the subscription outcome even if managed health has yet to recover.
    markServerConnected();
  };

  const waitForServerConnectedBeforePrompt = async (turnId: string): Promise<boolean> => {
    for (;;) {
      const snapshot = params.readManagedServiceSnapshot?.();
      if (!snapshot) return true;
      if (serverConnected && snapshot.state === 'healthy') {
        return true;
      }
      if (snapshot.state === 'stopped' || snapshot.state === 'failed' || hasOpenCodeManagedProcessExited(snapshot)) return false;
      if (state.disposed || !state.turnInFlight || state.activeTurnId !== turnId) return false;
      await serverConnectedDeferred.promise;
    }
  };

  const publishMessage = (message: OpenCodeRuntimeEvent): void => {
    for (const handler of messageHandlers) handler(message);
  };

  const refreshCommandCatalog = async () => {
    const raw = await client.appCommands({ directory: params.directory });
    commandCatalog = (Array.isArray(raw) ? raw : []).flatMap((item) => {
      const record = asRecord(item);
      const name = normalizeString(record?.name);
      if (!name) return [];
      const description = normalizeString(record?.description);
      return [{ name, ...(description ? { description } : {}) }];
    });
    publishRuntimeEvent({ kind: 'available-commands', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: Date.now(), commands: commandCatalog });
    return commandCatalog;
  };

  const resolveNativeCommand = async (prompt: string) => {
    const name = readLeadingSlashCommandName(prompt);
    if (!name) return null;
    const commands = await refreshCommandCatalog();
    const known = commands.find((command) => normalizeSlashCommandName(command.name) === name);
    if (!known) return null;
    const match = /^\s*\/[^\s]+(?:\s([\s\S]*))?$/u.exec(prompt);
    return match ? { command: known.name, arguments: match[1] ?? '' } : null;
  };

  const findModelForProvider = (
    providers: Awaited<ReturnType<OpenCodeServerClient['providersList']>>,
    providerID: string,
    modelID: string,
  ): OpenCodePromptModel | null => {
    const normalizedProviderId = normalizeString(providerID);
    const normalizedModelId = normalizeString(modelID);
    if (!normalizedProviderId || !normalizedModelId) return null;
    const provider = providers.find((entry) => normalizeString(entry.id) === normalizedProviderId);
    if (!provider) return null;
    const models = asRecord(provider?.models);
    if (!models) return null;
    const modelRecord = models[normalizedModelId]
      ?? Object.values(models).find((candidate) => normalizeString(asRecord(candidate)?.id) === normalizedModelId);
    if (!modelRecord) return null;
    const resolvedModelId = normalizeString(asRecord(modelRecord)?.id) || normalizedModelId;
    return isOpenCodeModelSelectable({ providerID: normalizedProviderId, modelID: resolvedModelId, modelRecord })
      ? { providerID: normalizedProviderId, modelID: resolvedModelId }
      : null;
  };

  const readDefaultProviderIdFromModelId = (modelId: unknown): string => {
    const trimmed = normalizeString(modelId);
    const separatorIndex = trimmed.indexOf('/');
    if (separatorIndex <= 0) return '';
    return trimmed.slice(0, separatorIndex);
  };

  const resolvePromptModel = async (
    modelId: string,
    onUnavailableSavedModel?: (model: OpenCodePromptModel) => void,
  ): Promise<OpenCodePromptModel | null> => {
    const parsed = normalizeOpenCodePromptConfigUpdate({ modelId });
    if (!parsed.hasModel) return null;
    const trimmed = normalizeString(modelId);
    if (!trimmed || trimmed === 'default') return null;
    if (params.providerModelId) {
      const boundModel = normalizeOpenCodePromptConfigUpdate({ modelId: params.providerModelId }).model;
      return boundModel && (trimmed === params.providerModelId || trimmed === boundModel.modelID)
        ? boundModel : null;
    }
    let providers: Awaited<ReturnType<OpenCodeServerClient['providersList']>>;
    try {
      providers = await client.providersList();
    } catch (error) {
      params.ctx.logger.warn('[OpenCodeServer] Failed to observe model inventory', { error });
      if (parsed.model) return parsed.model;
      throw error;
    }
    if (parsed.model) {
      const selected = findModelForProvider(providers, parsed.model.providerID, parsed.model.modelID);
      if (selected) return selected;
      // When the provider itself is missing, its models have not been observed.
      if (!providers.some(provider => provider.id === parsed.model?.providerID && provider.models)) return null;
    } else {
      const config = await client.globalConfigGet().catch(() => ({}));
      const defaultProviderId = readDefaultProviderIdFromModelId(asRecord(config)?.model);
      const defaultProviderMatch = defaultProviderId
        ? findModelForProvider(providers, defaultProviderId, trimmed)
        : null;
      if (defaultProviderMatch) return defaultProviderMatch;
      const matches = providers
        .map((provider) => findModelForProvider(providers, provider.id, trimmed))
        .filter((candidate): candidate is OpenCodePromptModel => candidate !== null);
      if (matches.length > 0) return matches.length === 1 ? matches[0] : null;
    }
    if (!onUnavailableSavedModel) return null;
    const current = normalizeOpenCodePromptConfigUpdate({ modelId: modelCatalog.currentModelId }).model;
    let active = current && findModelForProvider(providers, current.providerID, current.modelID);
    if (!active) {
      const configured = await client.defaultModelGet(providers);
      active = configured && findModelForProvider(providers, configured.providerID, configured.modelID);
    }
    if (active) onUnavailableSavedModel(active);
    return active;
  };

  const resolveRequiredPromptModel = async (
    modelId: string,
    onUnavailableSavedModel?: (model: OpenCodePromptModel) => void,
  ): Promise<OpenCodePromptModel> => {
    const resolvedModel = await resolvePromptModel(modelId, onUnavailableSavedModel);
    if (!resolvedModel) {
      const failureCause = {
        code: 'provider_model_not_found',
        phase: 'turn_start',
        failureReason: 'model_selection_invalid',
        retryable: false,
      } satisfies NonNullable<SessionRuntimeIssueV1['failureCause']>;
      throw new PluginError({
        code: failureCause.code,
        message: 'The selected model is not selectable.',
        retryable: failureCause.retryable,
        effectAttempted: false,
        details: { failureCause },
      });
    }
    return resolvedModel;
  };

  const resolveEffectivePromptModel = async (): Promise<OpenCodePromptModel | null> => {
    if (promptModel ?? ownModelAfterProvider) return promptModel ?? ownModelAfterProvider;
    if (params.providerModelId) return normalizeOpenCodePromptConfigUpdate({ modelId: params.providerModelId }).model;
    // Without a pick, the model this Session runs; the configured default only before its first answer.
    if (modelCatalog.currentModelId) return normalizeOpenCodePromptConfigUpdate({ modelId: modelCatalog.currentModelId }).model;
    const config = await client.globalConfigGet().catch(() => ({}));
    const configuredDefault = normalizeString(asRecord(config)?.model);
    if (!configuredDefault || configuredDefault === 'default') return null;
    return await resolvePromptModel(configuredDefault);
  };

  const publishRuntimeEvent = (event: OpenCodeRuntimeEvent): void => {
    if (event.kind === 'tool-call' && !event.sidechainId) lastLiveReasoningPartId = null;
    retryProgress.observePublishedEvent(event);
    publishMessage(event);
  };
  const retryProgress = createOpenCodeRetryProgress({ state, scope: params.scope, publish: publishRuntimeEvent });
  const publishToolPart = (part: OpenCodeToolPart, awaitingApproval = false): void | Promise<void> => {
    if (readBackgroundShellLaunchId(part)) {
      const key = readOpenCodeToolCallKey(part);
      // The launch might first be seen in current-turn history after a stream gap.
      if (state.publishedLaunchAcknowledgementKeys.has(key)) return;
      state.publishedLaunchAcknowledgementKeys.add(key);
      nativeToolParts.set(key, part);
    }
    const nativeChildControlToolId = supportsNativeChildControl && readRunningBackgroundChild(part)
      ? readOpenCodeToolCallKey(part) : undefined;
    return publishOpenCodeToolPartRuntimeEvents({
      part, state, scope: params.scope, nativeChildControlToolId,
      publishRuntimeEvent, awaitingApproval,
      mcpProjection: params.mcpProjection, mcpToolPolicy: params.mcpToolPolicy,
      ...(part.nativeChildLaunch && part.sessionID !== state.providerSessionId ? { sidechainId: part.sessionID } : {}),
    });
  };

  const providerNativeChildSessions = new Map<string, Readonly<{
    info: Record<string, unknown>;
    status: OpenCodeNativeChildStatus;
    attentionAbortController: AbortController;
    launchApproval: NativeChildLaunchApproval | undefined;
  }>>();
  const readRunningBackgroundChildren = () => {
    const children = new Map<string, Record<string, unknown>>();
    for (const part of nativeToolParts.values()) {
      const child = readRunningBackgroundChild(part);
      if (child) children.set(child.id, child.info);
    }
    return children;
  };
  const projectNativeChildActivity = (): OpenCodeRuntimeActivitySnapshot => {
    const activeCount = readRunningBackgroundChildren().size;
    return { kind: 'runtime-activity-snapshot', state: activeCount > 0 ? 'active' : 'idle', activeCount };
  };
  let nativeChildActivity: OpenCodeRuntimeActivitySnapshot = { kind: 'runtime-activity-snapshot', state: 'idle', activeCount: 0 };
  const publishNativeChildActivity = (activity?: OpenCodeRuntimeActivitySnapshot): void => {
    if (!observesNativeChildActivity) return;
    // Keep the published snapshot authoritative for re-watches. During a stream gap,
    // individual child events or reads cannot refresh the entire inventory.
    if (!activity && nativeChildActivity.state === 'unknown') return;
    nativeChildActivity = activity ?? projectNativeChildActivity();
    publishRuntimeEvent({ ...nativeChildActivity, ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: Date.now() });
  };
  const retireProviderNativeChildSessions = (confirmedStopped = false): void => {
    const hadActiveChildren = nativeChildActivity.state !== 'idle';
    for (const child of providerNativeChildSessions.values()) child.attentionAbortController.abort('OpenCode child scope closed');
    for (const { pendingChildLaunch } of nativeToolParts.values()) {
      pendingChildLaunch?.approval?.abortController.abort('OpenCode child scope closed');
    }
    providerNativeChildSessions.clear();
    if (hadActiveChildren && (!state.disposed || confirmedStopped)) publishNativeChildActivity(projectNativeChildActivity());
  };
  const ownsNativeSession = (nativeSessionId: string): boolean =>
    nativeSessionId === state.providerSessionId || providerNativeChildSessions.has(nativeSessionId);
  const readNativeModelId = (info: Readonly<Record<string, unknown>>): string | null => {
    const providerId = readNonBlankOpaqueIdentifier(info.providerID);
    const modelId = readNonBlankOpaqueIdentifier(info.modelID);
    return providerId && modelId ? `${providerId}/${modelId}` : null;
  };
  const observeAppliedProviderVariant = (model: OpenCodePromptModel | null, variant: string | null): void => {
    if (followsNativeSelection) return;
    const modelId = model ? readNativeModelId(model) : params.providerModelId;
    const next = modelId && variant ? { modelId, variant } : null;
    if (appliedPromptVariant?.modelId === next?.modelId && appliedPromptVariant?.variant === next?.variant) return;
    appliedPromptVariant = next;
    publishRuntimeEvent({ kind: 'model-catalog-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: Date.now() });
  };
  const observeNativeSelection = (model: NonNullable<ReturnType<typeof readOpenCodeV2ModelRef>>, committed: boolean): void => {
    const currentModelId = `${model.providerID}/${model.modelID}`;
    if (modelCatalog.currentModelId === currentModelId && selectedNativeVariant === model.variant) return;
    selectedNativeVariant = model.variant;
    const observedAt = Date.now();
    modelCatalog = { ...modelCatalog, currentModelId, observedAt,
      currentModelEvidence: committed ? 'provider_selection_committed' : undefined };
    publishRuntimeEvent({ kind: 'model-catalog-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: observedAt });
  };
  const observeNativeModel = (info: Readonly<Record<string, unknown>> | null, fromHistory = false): boolean => {
    if (!info || info.role !== 'assistant' || info.summary === true
      || readNonBlankOpaqueIdentifier(info.sessionID) !== state.providerSessionId) return false;
    // An earlier answer can still receive a cancellation update after a new turn starts.
    if (state.turnInFlight && !state.currentTurnProviderUserMessageIds.has(readNonBlankOpaqueIdentifier(info.parentID) ?? '')) return false;
    const currentModelId = readNativeModelId(info);
    if (!currentModelId) return false;
    // Without its Provider this model can't be the running one, only what an earlier start used.
    if (!params.providerModelId && isOpenCodeProviderBindingKey(String(info.providerID))) return fromHistory;
    // A turn's model is execution history once the live Session exposes its own selection.
    if (selectedNativeVariant !== undefined) return true;
    // A rebound server resumes the transcript with a new private model. Its
    // prior turns cannot prove drift in the replacement runtime. Stop at this
    // newest assistant; an older matching turn is not current evidence either.
    // Live events and the current turn still expose contradictory native models.
    if (fromHistory && !state.turnInFlight && params.providerModelId
      && currentModelId !== params.providerModelId) return true;
    // V1 sends the chosen model with the prompt. Catch-up from before the
    // choice took effect cannot replace it with an earlier answer's model.
    if (dialect === 'v1' && fromHistory && !state.turnInFlight && promptModel
      && modelCatalog.currentModelId === readNativeModelId(promptModel)
      && currentModelId !== modelCatalog.currentModelId) return true;
    if (currentModelId !== modelCatalog.currentModelId) {
      const observedAt = Date.now();
      modelCatalog = { ...modelCatalog, currentModelId, observedAt };
      publishRuntimeEvent({ kind: 'model-catalog-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: observedAt });
    }
    return true;
  };
  const observeNativeModelFromHistory = (messages: readonly unknown[]): void => {
    // Native history is chronological. Observe only its newest exact-session assistant,
    // so rereading several model selections cannot replay older selections into the host.
    for (let index = messages.length - 1; index >= 0; index--) {
      const info = asRecord(asRecord(messages[index])?.info);
      if (observeNativeModel(info, true)) return;
    }
  };
  const paidUsageFingerprints = new Map<string, Readonly<{ fingerprint: string; turnId?: string }>>();
  let turnStartedAtMs: number | undefined;
  let lastNonModelItemCompletedAtMs: number | undefined;
  const currentTurnCacheMessageIds = new Set<string>();
  const publishPaidUsage = (info: Readonly<Record<string, unknown>> | null): void => {
    if (!info || info.role !== 'assistant') return;
    const nativeSessionId = readNonBlankOpaqueIdentifier(info.sessionID);
    const inferenceId = readNonBlankOpaqueIdentifier(info.id);
    const time = asRecord(info.time);
    const createdAtMs = typeof time?.created === 'number' && Number.isFinite(time.created) && time.created >= 0
      ? time.created : undefined;
    const ownsCurrentInference = state.turnInFlight && nativeSessionId === state.providerSessionId
      && info.summary !== true && state.currentTurnProviderUserMessageIds.has(readNonBlankOpaqueIdentifier(info.parentID) ?? '');
    if (ownsCurrentInference && inferenceId && createdAtMs !== undefined) {
      turnStartedAtMs ??= createdAtMs;
      currentTurnCacheMessageIds.add(inferenceId);
    }
    const lastUseAtMs = ownsCurrentInference ? resolvePromptCacheLastUseAtMs({
      turnStartedAtMs,
      ...(lastNonModelItemCompletedAtMs !== undefined && createdAtMs !== undefined && lastNonModelItemCompletedAtMs <= createdAtMs
        ? { lastNonModelItemCompletedAtMs } : {}),
    }) : undefined;
    const promptCache = lastUseAtMs !== undefined ? { lastUseAtMs } : undefined;
    if (!nativeSessionId || !inferenceId || (!time?.completed && !info.finish && !info.error && info.nativeAccountingComplete !== true)) return;
    const usage = normalizeOpenCodePaidUsage(info, params.dialect ?? 'v1'); if (!usage) return;
    const categories = resolveUsageTokenCategories(usage.tokens, usage);
    const contextTokens = usage.tokens.total ?? (categories
      ? categories.input + categories.output + categories.reasoning + categories.cacheRead + categories.cacheWrite
      : null);
    const modelId = readNonBlankOpaqueIdentifier(info.modelID);
    const key = JSON.stringify([nativeSessionId, inferenceId]);
    // Inventory reconciliation and live frames describe the same native inference.
    // Keep a proven owner across later accounting revisions; never borrow a newer turn.
    const turnId = paidUsageFingerprints.get(key)?.turnId
      ?? (ownsCurrentInference ? state.activeTurnId ?? undefined : undefined);
    const fingerprint = JSON.stringify([modelId, usage, promptCache, turnId]);
    if (paidUsageFingerprints.get(key)?.fingerprint === fingerprint) return;
    paidUsageFingerprints.set(key, { fingerprint, ...(turnId ? { turnId } : {}) });
    const observedAtMs = parseTimestampMs(time?.completed) ?? Date.now();
    const contextModelId = ownsCurrentInference && contextTokens !== null ? readNativeModelId(info) : null;
    const contextWindowTokens = contextModelId
      ? modelCatalog.models?.find((model) => model.id === contextModelId)?.contextWindowTokens ?? null
      : null;
    publishRuntimeEvent({ kind: 'usage-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: observedAtMs,
      observationId: key, source: 'opencode-native-accounting', scope: 'turn_delta', ...(modelId ? { modelId } : {}),
      ...(turnId ? { turnId } : {}),
      ...(promptCache ? { promptCache } : {}),
      // Native compaction sizes the latest assistant aggregate, not the paid
      // Session ledger. Canonical categories resolve the native dialect overlap.
      ...(ownsCurrentInference && contextTokens !== null ? { context: {
        v: 1,
        modelId: contextModelId,
        usedTokens: contextTokens,
        windowTokens: contextWindowTokens,
        totalProcessedTokens: null,
        baselineTokens: null,
        isAutoCompactEnabled: null,
        categories: null,
        observedAtMs,
        source: 'provider_live',
      } } : {}),
      accounting: { nativeSessionId, inferenceId, replayObservationId: key,
        inputIncludesCache: usage.inputIncludesCache, outputIncludesReasoning: usage.outputIncludesReasoning, historyComplete: false },
      tokens: usage.tokens, ...(usage.cost ? { cost: usage.cost } : {}) });
  };
  const refreshSettledNativeAccounting = async (nativeSessionId: string): Promise<void> => {
    if (state.disposed || !ownsNativeSession(nativeSessionId)) return;
    try {
      const messages = await client.sessionMessages({ sessionId: nativeSessionId });
      if (state.disposed || !ownsNativeSession(nativeSessionId)) return;
      observeNativeModelFromHistory(messages);
      for (const message of messages) {
        publishPaidUsage(asRecord(asRecord(message)?.info));
      }
    } catch (error) {
      params.ctx.logger.debug('[OpenCodeServer] settled native accounting read failed (non-fatal)', { error });
    }
  };
  const refreshModelCatalog = async (): Promise<void> => {
    if (params.providerModelId) return;
    try {
      const providers = await client.providersList();
      const observedAt = Date.now();
      const catalog = buildOpenCodeModelCatalogFromProviders(providers, observedAt);
      modelCatalog = { ...modelCatalog, observedAt, models: catalog.models, catalogConfidence: catalog.catalogConfidence };
      if (catalog.unavailableReason) {
        params.ctx.logger.warn('[OpenCodeServer] native model catalog is incomplete', { operation: 'model_inventory', reason: catalog.unavailableReason });
      }
      publishRuntimeEvent({ kind: 'model-catalog-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: observedAt });
    } catch {
      // A failed observation is not an authoritative withdrawal of the last usable inventory.
      params.ctx.logger.warn('[OpenCodeServer] model inventory observation failed', { operation: 'model_inventory' });
    }
  };
  const refreshModeCatalog = async (seedInitialNativeDefault = false): Promise<void> => {
    try {
      const agents = await client.agentsList();
      const modes = buildOpenCodeModesFromAgents(agents);
      const observedAt = Date.now();
      // Released V1 Agent.list orders the configured default first; its TUI initializes
      // the first visible non-subagent. This is only a fresh-session startup fact,
      // never a substitute for a resumed session or later local TUI selection.
      const initialDefault = seedInitialNativeDefault && (params.dialect ?? 'v1') === 'v1'
        ? agents.find((agent) => agent.mode !== 'subagent' && agent.hidden !== true)?.id
        : null;
      modeCatalog = { ...modeCatalog, modes, observedAt, currentModeId: modeCatalog.currentModeId ?? initialDefault ?? null };
      publishRuntimeEvent({ kind: 'mode-catalog-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: observedAt });
    } catch {
      params.ctx.logger.warn('[OpenCodeServer] mode inventory observation failed', { operation: 'mode_inventory' });
    }
  };
  const observeNativeMode = (modeId: string | null, observedAt = Date.now()): void => {
    if (!modeId || modeId === modeCatalog.currentModeId) return;
    modeCatalog = { ...modeCatalog, currentModeId: modeId, observedAt };
    publishRuntimeEvent({ kind: 'mode-catalog-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: observedAt });
  };
  const refreshNativeSelection = async (): Promise<void> => {
    if (!state.providerSessionId) return;
    try {
      const { agent, model } = await client.sessionReadSelection({ sessionId: state.providerSessionId });
      observeNativeMode(agent);
      if (followsNativeSelection && model) observeNativeSelection(model, selectedNativeVariant !== undefined);
    } catch {
      params.ctx.logger.warn('[OpenCodeServer] current selection observation failed', { operation: 'current_selection' });
    }
  };

  /** OpenCode keeps a Session's last model and can't unset it. Without its Provider that model refuses every message. */
  const leaveProviderModel = async (sessionId: string): Promise<void> => {
    if (params.providerModelId) return;
    const saved = await client.sessionReadSelection({ sessionId }).then(selection => selection.model, () => null);
    if (!saved || !isOpenCodeProviderBindingKey(saved.providerID)) return;
    const own = await client.defaultModelGet();
    if (!own) {
      throw new PluginError({ code: 'agent_own_model_unavailable', retryable: false, effectAttempted: false,
        message: 'OpenCode has no model it can use without a sign-in or a Provider.',
        details: { failureCause: { code: 'agent_own_model_unavailable', phase: 'client_start', failureReason: 'model_selection_required', retryable: false } } });
    }
    const { providerID, modelID } = own;
    await client.sessionSetModel({ sessionId, model: { providerID, modelID } });
    if (params.dialect !== 'v2') ownModelAfterProvider = { providerID, modelID };
  };

  const abortPendingPermissionDecisions = (reason: string): void => {
    if (pendingPermissionDecisionAbortControllers.size === 0) return;
    const abortReason = new Error(reason);
    for (const controller of pendingPermissionDecisionAbortControllers) {
      if (!controller.signal.aborted) controller.abort(abortReason);
    }
    pendingPermissionDecisionAbortControllers.clear();
  };

  const retirePendingQuestions = (): void => {
    // The question belongs to this turn; its card must not outlive the call that could take the answer.
    for (const requestKey of [...pendingQuestionRequestKeys]) presentedNativeRequests.get(requestKey)?.(undefined);
    pendingQuestionRequestKeys.clear();
  };

  const createTurnScopedPermissionDecisionSignal = (): Readonly<{
    signal: AbortSignal;
    isAborted(): boolean;
    dispose(): void;
  }> => {
    const controller = new AbortController();
    pendingPermissionDecisionAbortControllers.add(controller);
    const signal = params.ctx.abort.compose([params.ctx.abort.signal, controller.signal]);
    return {
      signal,
      isAborted: () => signal.aborted || controller.signal.aborted,
      dispose() {
        pendingPermissionDecisionAbortControllers.delete(controller);
      },
    };
  };

  const restartCurrentTurnAssistantHistoryGrace = (): void => {
    if (!state.turnInFlight || !state.activeTurnId) return;
    state.currentTurnPromptAcceptedAtMs = Date.now();
  };

  const resetCurrentTurnObservations = (): void => {
    lastLiveReasoningPartId = null;
    nativeLiveTranscriptReady = true;
    turnCompletionReadAbort?.abort();
    turnCompletionReadAbort = null;
    activeInventorySettlement?.abortController.abort();
    activeInventorySettlement = null;
    turnStartedAtMs = undefined;
    lastNonModelItemCompletedAtMs = undefined;
    currentTurnCacheMessageIds.clear();
    retryProgress.reset();
    abortPendingPermissionDecisions('OpenCode turn no longer owns pending permission decisions');
    retirePendingQuestions();
    state.currentTurnObservedMessageIds.clear();
    state.currentTurnObservedToolCallKeys.clear();
    for (const keys of [state.publishedToolCalls, state.currentTurnPublishedToolResultKeys]) {
      for (const key of keys.keys()) if (!nativeToolParts.get(key)?.nativeChildLaunch) keys.delete(key);
    }
    state.currentTurnProviderUserMessageId = null;
    state.currentV2PromptStep = null;
    state.currentTurnProviderUserMessageIds.clear();
    state.currentTurnProviderPromptTexts.clear();
    state.currentTurnPromptSubmittedAtMs = null;
    state.currentTurnPromptAcceptedAtMs = null;
    forgetTurnIdle();
    currentTurnSessionError = null;
    state.currentTurnTerminalAssistantMessageIds.clear();
    state.currentTurnOutputLimitReached = false;
    state.currentTurnPublishedAssistantMessageIds.clear();
    pendingPermissionRequestKeys.clear();
    retryTurnRequestInventory = false;
    currentTurnPermissionRejected = false;
    nextAssistantHistoryRefreshAtMs = 0;
  };

  const ownsActiveHostTurn = (turnId: string | null): boolean => (
    turnId !== null && state.turnInFlight && state.activeTurnId === turnId
  );

  const observeCurrentTurnMessageId = (messageId: string): void => {
    if (!state.turnInFlight || !messageId) return;
    state.currentTurnObservedMessageIds.add(messageId);
  };

  const observeCurrentTurnToolPart = (part: OpenCodeToolPart): void => {
    if (!state.turnInFlight) return;
    if (part.messageID) state.currentTurnObservedMessageIds.add(part.messageID);
    state.currentTurnObservedToolCallKeys.add(readOpenCodeToolCallKey(part));
  };

  const publishNativeTodosWorkState = async (): Promise<void> => {
    await publishOpenCodeNativeTodosWorkState({
      ctx: params.ctx,
      client,
      providerSessionId: state.providerSessionId,
    });
  };

  const readProjectedTranscriptText = (message: unknown): string => {
    const record = asRecord(message);
    if (!record) return '';
    const contentText = normalizeString(record.content);
    return contentText || extractOpenCodeProjectedText(
      Array.isArray(record.parts) ? record.parts : [],
      { context: 'direct_transcript' },
    );
  };

  const providerUserMessageMatchesCurrentPrompt = (message: unknown): boolean => {
    if (state.currentTurnProviderPromptTexts.size === 0) return false;
    const text = readProjectedTranscriptText(message);
    if (!text) return false;
    for (const promptText of state.currentTurnProviderPromptTexts) {
      if (promptText && text.includes(promptText)) return true;
    }
    return false;
  };

  const providerUserMessageHasCurrentTurnPromptTimestamp = (
    projection: ReturnType<typeof classifyOpenCodeMessageForProjection>,
  ): boolean => {
    const submittedAtMs = state.currentTurnPromptSubmittedAtMs;
    return submittedAtMs !== null
      && projection.createdAtMs > 0
      && projection.createdAtMs >= submittedAtMs;
  };

  type CurrentProviderUserMessageAnchorResolution =
    | Readonly<{
        status: 'resolved';
        index: number;
      }>
    | Readonly<{ status: 'missing' | 'ambiguous' }>;

  const readV1Compactions = (messages: readonly unknown[]) => dialect === 'v1'
    ? readOpenCodeV1CompactionHistory(messages, state.providerSessionId) : null;

  const resolveCurrentProviderUserMessageAnchor = (
    messages: readonly unknown[],
    pendingSteer = false,
    compactions = readV1Compactions(messages),
  ): CurrentProviderUserMessageAnchorResolution => {
    const messageIdMatches: number[] = [];
    const promptFallbackMatches: number[] = [];
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      publishPaidUsage(asRecord(asRecord(message)?.info));
      if (readNonBlankOpaqueIdentifier(asRecord(asRecord(message)?.info)?.sessionID) !== state.providerSessionId) continue;
      const projection = classifyOpenCodeMessageForProjection(message);
      if (projection.kind !== 'user_transcript' || compactions?.continuations.has(projection.messageId)) continue;
      const messageIdMatchesCurrentTurn = Boolean(
        projection.messageId && state.currentTurnProviderUserMessageIds.has(projection.messageId),
      );
      if (messageIdMatchesCurrentTurn) {
        if (!pendingSteer) messageIdMatches.push(index);
        continue;
      }
      if (
        providerUserMessageMatchesCurrentPrompt(message)
        && providerUserMessageHasCurrentTurnPromptTimestamp(projection)
      ) {
        promptFallbackMatches.push(index);
      }
    }
    const matches = messageIdMatches.length > 0 ? messageIdMatches : promptFallbackMatches;
    if (matches.length === 0) return { status: 'missing' };
    if (matches.length > 1) return { status: 'ambiguous' };
    return {
      status: 'resolved',
      index: matches[0]!,
    };
  };

  const adoptCurrentProviderUserMessageFromAuthoritativeInventory = async (
    messages: readonly unknown[],
    hostTurnId: string,
    pendingSteer = false,
    onIdentified?: (providerUserMessageId: string) => void,
    compactions = readV1Compactions(messages),
  ): Promise<
    | Readonly<{ status: 'resolved'; providerUserMessageId: string }>
    | Readonly<{ status: 'missing' | 'ambiguous' }>
  > => {
    if (!ownsActiveHostTurn(hostTurnId)) return { status: 'missing' };
    const resolution = resolveCurrentProviderUserMessageAnchor(messages, pendingSteer, compactions);
    if (resolution.status !== 'resolved') return resolution;
    const projection = classifyOpenCodeMessageForProjection(messages[resolution.index]);
    if (projection.kind !== 'user_transcript' || !projection.messageId) {
      return { status: 'missing' };
    }
    state.currentTurnProviderUserMessageId = projection.messageId;
    state.currentTurnProviderUserMessageIds.add(projection.messageId);
    // Share the provider's committed identity before waiting for transcript indexing.
    onIdentified?.(projection.messageId);
    await markProviderUserMessageAsHappierAuthored(projection.messageId);
    if (!ownsActiveHostTurn(hostTurnId)) return { status: 'missing' };
    observeCurrentTurnMessageId(projection.messageId);
    return {
      status: 'resolved',
      providerUserMessageId: projection.messageId,
    };
  };

  const markCurrentProviderUserMessageFromHistoryBestEffort = async (
    reason: string,
    hostTurnId: string,
  ): Promise<void> => {
    if (!ownsActiveHostTurn(hostTurnId) || !state.providerSessionId) return;
    let messages: readonly unknown[];
    try {
      messages = await client.sessionMessages({ sessionId: state.providerSessionId });
    } catch (error) {
      params.ctx.logger.debug('[OpenCodeServer] failed to mark current provider user message before terminal turn', {
        error,
        reason,
      });
      return;
    }
    await adoptCurrentProviderUserMessageFromAuthoritativeInventory(messages, hostTurnId);
  };

  type TerminalAssistantCandidate = Readonly<{
    message: unknown;
    messageId: string;
    createdAtMs: number;
    finish: string | null;
    providerError: unknown | null;
    providerErrorFingerprint: string | null;
    providerId: string | null;
    text: string;
  }>;

  const selectTerminalAssistantFromHistory = (
    messages: readonly unknown[],
    source: 'inventory' | 'prompt-response',
    executionSucceeded = false,
  ): TerminalAssistantCandidate | null => {
    const candidatesById = new Map<string, TerminalAssistantCandidate>();
    for (const message of messages) {
      const projection = classifyOpenCodeMessageForProjection(message);
      if (projection.kind !== 'assistant_transcript' || !projection.messageId) continue;
      const completion = classifyOpenCodeAssistantCompletion(message);
      const providerError = projection.info?.error ?? null;
      // A synchronous V1 prompt response can carry a final error without a completion timestamp.
      if (completion.kind !== 'terminal_success' && completion.kind !== 'terminal_failure'
        && !(source === 'prompt-response' && providerError !== null)) continue;

      const text = readProjectedTranscriptText(message);
      let providerErrorFingerprint: string | null = null;
      if (providerError !== null) {
        try {
          providerErrorFingerprint = JSON.stringify(providerError) ?? 'unserializable-provider-error';
        } catch {
          providerErrorFingerprint = 'unserializable-provider-error';
        }
      }
      const existing = candidatesById.get(projection.messageId);
      if (existing && (existing.text !== text || existing.providerErrorFingerprint !== providerErrorFingerprint)) {
        return null;
      }
      candidatesById.set(projection.messageId, {
        message,
        messageId: projection.messageId,
        createdAtMs: projection.createdAtMs,
        finish: completion.finish,
        providerError,
        providerErrorFingerprint,
        providerId: readNonBlankOpaqueIdentifier(projection.info?.providerID),
        text,
      });
    }

    // OpenCode can persist a failed attempt before retrying. Creation time decides which
    // attempt settled the turn, with chronological inventory order breaking timestamp ties.
    const candidates = [...candidatesById.values()].sort((left, right) => left.createdAtMs - right.createdAtMs);
    const latest = candidates.at(-1);
    const effectiveCandidates = source === 'inventory'
      ? candidates.filter(candidate => candidate.providerError !== null || canOpenCodeAssistantFinishSettleExecution(candidate.finish, dialect))
      : candidates;
    if (!latest || latest !== effectiveCandidates.at(-1)) return null;
    // One V2 execution can answer more than once; its recorded success settles on the last answer.
    if (effectiveCandidates.length === 1 || executionSucceeded) return latest;
    return effectiveCandidates.filter(candidate => candidate.providerError === null).length === 1 ? latest : null;
  };

  type AssistantHistoryProjectionResult = Readonly<{
    emptyTerminalAssistantMessageCount: number;
    currentTurnAssistantWithPartsCount: number;
    terminalAssistantMessageCount: number;
    v1CompletedToolBeforeStop: boolean;
    publishedAssistantMessageCount: number;
    providerSessionError: unknown | null;
    providerSessionErrorProviderId: string | null;
    executionSucceeded?: true;
    v1PromptConsumedByCompaction?: true;
  }>;

  const EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT: AssistantHistoryProjectionResult = {
    emptyTerminalAssistantMessageCount: 0,
    currentTurnAssistantWithPartsCount: 0,
    terminalAssistantMessageCount: 0,
    v1CompletedToolBeforeStop: false,
    publishedAssistantMessageCount: 0,
    providerSessionError: null,
    providerSessionErrorProviderId: null,
  };

  const publishObservedAssistantMessagesFromHistory = async (
    messages: readonly unknown[],
    hostTurnId: string,
    terminalAssistant: TerminalAssistantCandidate | null,
    source: 'anchored-inventory' | 'prompt-response',
    isCurrent = () => ownsActiveHostTurn(hostTurnId),
  ): Promise<AssistantHistoryProjectionResult> => {
    if (!isCurrent() || !state.providerSessionId) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
    observeNativeModelFromHistory(messages);
    const currentProviderUserMessageAnchor = source === 'prompt-response'
      ? resolveCurrentProviderUserMessageAnchor(messages) : null;
    const currentProviderUserMessageAnchorIndex = currentProviderUserMessageAnchor?.status === 'resolved'
      ? currentProviderUserMessageAnchor.index
      : -1;
    let emptyTerminalAssistantMessageCount = 0;
    let currentTurnAssistantWithPartsCount = 0;
    let terminalAssistantMessageCount = 0;
    let completedTool = false;
    let publishedAssistantMessageCount = 0;
    for (let index = 0; index < messages.length; index += 1) {
      if (!isCurrent()) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
      const message = messages[index];
      const projection = classifyOpenCodeMessageForProjection(message);
      observeBackgroundShellResult(readHistoryBackgroundShellResult(projection.info));
      if (projection.kind === 'user_transcript') {
        if (index === currentProviderUserMessageAnchorIndex && projection.messageId) {
          state.currentTurnProviderUserMessageIds.add(projection.messageId);
          await markProviderUserMessageAsHappierAuthored(projection.messageId);
          if (!isCurrent()) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
          observeCurrentTurnMessageId(projection.messageId);
        }
        continue;
      }
      if (projection.kind !== 'assistant_transcript') continue;
      const messageId = projection.messageId;
      if (!messageId) continue;
      const parentId = readNonBlankOpaqueIdentifier(projection.info?.parentID);
      const acceptedParent = parentId !== null && state.currentTurnProviderUserMessageIds.has(parentId);
      const latestParent = parentId !== null && parentId === state.currentTurnProviderUserMessageId;
      if (!state.currentTurnObservedMessageIds.has(messageId) && !acceptedParent && !latestParent) continue;
      // Earlier V1 inputs own their transcript, but cannot settle the latest input.
      const countsForFinality = dialect !== 'v1' || !acceptedParent || latestParent;
      const record = asRecord(message);
      const parts = Array.isArray(record?.parts) ? record.parts : [];
      const text = readProjectedTranscriptText(message);
      for (const rawPart of parts) {
        if (!isCurrent()) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
        const toolPart = readOpenCodeToolPart(rawPart);
        if (!toolPart) continue;
        if (countsForFinality && toolPart.state.status === 'completed') completedTool = true;
        foregroundToolTracker.observeToolPart({ part: toolPart });
        observeCurrentTurnToolPart(toolPart);
        await publishToolPart(toolPart);
      }
      if (!isCurrent()) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
      if (countsForFinality && parts.length > 0) currentTurnAssistantWithPartsCount += 1;
      if (terminalAssistant && terminalAssistant.message === message && terminalAssistant.providerError === null) {
        state.currentTurnOutputLimitReached = terminalAssistant.finish === 'length';
        if (text) {
          terminalAssistantMessageCount += 1;
          state.currentTurnTerminalAssistantMessageIds.add(messageId);
        } else if (parts.length === 0) {
          emptyTerminalAssistantMessageCount += 1;
        }
      }
      const providerMessageKey = buildOpenCodeProviderSessionMessageKey(state.providerSessionId, messageId);
      if (state.emittedAssistantMessageIds.has(providerMessageKey)) continue;
      if (!text) continue;
      await publishOpenCodeRuntimeEvent(publishRuntimeEvent, {
        kind: 'transcript-agent-message-committed',
        ...projectOpenCodeRuntimeScope(params.scope),
        ...(source === 'anchored-inventory' || acceptedParent ? { turnId: hostTurnId } : {}),
        emittedAtMs: Date.now(),
        agentId: 'opencode',
        localId: transcriptPublicationId(state.providerSessionId, messageId),
        body: {
          type: 'message',
          message: text,
        },
        meta: {
          source: 'opencode-server-history',
          providerSessionId: state.providerSessionId,
        },
      });
      state.emittedAssistantMessageIds.add(providerMessageKey);
      if (!isCurrent()) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
      state.currentTurnPublishedAssistantMessageIds.add(providerMessageKey);
      publishedAssistantMessageCount += 1;
    }
    return {
      emptyTerminalAssistantMessageCount,
      currentTurnAssistantWithPartsCount,
      terminalAssistantMessageCount,
      v1CompletedToolBeforeStop: dialect === 'v1' && source === 'anchored-inventory'
        && completedTool && terminalAssistant?.finish === 'stop' && terminalAssistant.providerError === null,
      publishedAssistantMessageCount,
      providerSessionError: terminalAssistant?.providerError ?? null,
      providerSessionErrorProviderId: terminalAssistant?.providerError != null ? terminalAssistant.providerId : null,
    };
  };

  const reconcileExactCurrentTurnTerminalAssistantFromAuthoritativeInventoryBestEffort = async (
    isCurrent: () => boolean,
    forceHistoryRefresh: boolean,
    signal: AbortSignal,
    executionFailure?: Readonly<{ error: unknown }>,
  ): Promise<
    AssistantHistoryProjectionResult
  > => {
    const hostTurnId = state.activeTurnId;
    const providerSessionId = state.providerSessionId;
    let providerUserMessageId = state.currentTurnProviderUserMessageId;
    if (!hostTurnId || !state.turnInFlight || !providerSessionId || !providerUserMessageId) {
      return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
    }
    const isV2 = params.dialect === 'v2';
    if (!isV2 && !executionFailure && state.currentTurnTerminalAssistantMessageIds.size > 0) {
      return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
    }
    const now = Date.now();
    if (!forceHistoryRefresh && now < nextAssistantHistoryRefreshAtMs) {
      return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
    }
    nextAssistantHistoryRefreshAtMs = now + 1_000;

    let messages: readonly unknown[];
    try {
      messages = await client.sessionMessages({ sessionId: providerSessionId, signal });
    } catch (error) {
      if (signal.aborted) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
      params.ctx.logger.debug('[OpenCodeServer] exact-parent terminal assistant inventory reconciliation failed (non-fatal)', {
        error,
      });
      return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
    }
    if (!isCurrent()) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;

    const compactions = readV1Compactions(messages);
    const providerUserMessageResolution = await adoptCurrentProviderUserMessageFromAuthoritativeInventory(
      messages, hostTurnId, false, undefined, compactions,
    );
    if (!isCurrent()) return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
    if (providerUserMessageResolution.status === 'resolved') {
      providerUserMessageId = providerUserMessageResolution.providerUserMessageId;
    }

    const currentTurnAssistantMessages: unknown[] = [];
    const v1LatestInputAssistantMessages: unknown[] = [];
    let idle: ReturnType<typeof readOpenCodeV2IdleMessage> = null;
    // The first admitted user anchors the V2 execution, even after a steer updates the latest id.
    const firstProviderUserMessageId = state.currentTurnProviderUserMessageIds.values().next().value ?? providerUserMessageId;
    let inExecution = false;
    let v1ContinuationParentId: string | null = null;
    let terminalAttemptStart = 0;
    for (const message of messages) {
      const projection = classifyOpenCodeMessageForProjection(message);
      const info = projection.info;
      if (!info || readNonBlankOpaqueIdentifier(info.sessionID) !== providerSessionId) continue;
      if (isV2) {
        if (projection.kind === 'user_transcript' && projection.messageId === firstProviderUserMessageId) {
          inExecution = true;
        }
        if (!inExecution) continue;
        idle = readOpenCodeV2IdleMessage(info);
        if (idle) break;
      } else if (projection.kind === 'user_transcript') {
        if (projection.messageId === providerUserMessageId) {
          inExecution = true;
        } else if (inExecution) {
          if (compactions?.requests.has(projection.messageId)) continue;
          if (compactions?.continuations.get(projection.messageId) === providerUserMessageId) {
            v1ContinuationParentId = projection.messageId;
            // The interrupted attempt can have a completion timestamp without an answer.
            terminalAttemptStart = v1LatestInputAssistantMessages.length;
          } else {
            inExecution = false;
            v1ContinuationParentId = null;
          }
        }
      }
      if (projection.kind !== 'assistant_transcript') continue;
      const parentId = readNonBlankOpaqueIdentifier(info.parentID);
      const v1LatestInput = !isV2 && (parentId === providerUserMessageId
        || (v1ContinuationParentId !== null && parentId === v1ContinuationParentId));
      if (v1LatestInput) v1LatestInputAssistantMessages.push(message);
      if (isV2 || v1LatestInput || (parentId !== null && state.currentTurnProviderUserMessageIds.has(parentId))) {
        currentTurnAssistantMessages.push(message);
      }
    }
    const executionFailed = idle?.outcome === 'failed';
    const executionSucceeded = idle?.outcome === 'succeeded';
    const terminalMessages = isV2 ? currentTurnAssistantMessages : v1LatestInputAssistantMessages;
    const terminalAssistant = executionFailed ? null : selectTerminalAssistantFromHistory(
      terminalAttemptStart === 0 ? terminalMessages : terminalMessages.slice(terminalAttemptStart),
      'inventory', executionSucceeded,
    );
    if (!isV2 && providerUserMessageResolution.status === 'resolved' && providerStatus?.type === 'idle') {
      const error = compactions?.summaryErrors.get(providerUserMessageId) ?? currentTurnSessionError?.error;
      // An overflow can leave a completed, empty assistant row even though its execution failed.
      if (error != null && !terminalAssistant?.text && (v1LatestInputAssistantMessages.length === 0
        || compactions?.summaryErrors.has(providerUserMessageId) || asRecord(error)?.name === 'ContextOverflowError')) {
        return { ...EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT, providerSessionError: error };
      }
      if (!terminalAssistant && compactions?.directlyCompletedPrompts.has(providerUserMessageId)) {
        // After interrupted compaction the new user message can parent the summary instead of an answer.
        return { ...EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT, v1PromptConsumedByCompaction: true };
      }
    }
    if (!executionFailed && !terminalAssistant) {
      return { ...EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT, ...(executionSucceeded ? { executionSucceeded: true } : {}) };
    }
    if (isV2) {
      for (const message of currentTurnAssistantMessages) {
        observeCurrentTurnMessageId(classifyOpenCodeMessageForProjection(message).messageId ?? '');
      }
    } else if (terminalAssistant) {
      const providerMessageKey = buildOpenCodeProviderSessionMessageKey(providerSessionId, terminalAssistant.messageId);
      if (terminalAssistant.providerError === null && state.emittedAssistantMessageIds.has(providerMessageKey)) {
        return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
      }
      observeCurrentTurnMessageId(terminalAssistant.messageId);
    }
    // Earlier assistant rows still own their tools and transcript even when a later attempt settles the turn.
    const projection = await publishObservedAssistantMessagesFromHistory(
      currentTurnAssistantMessages, hostTurnId, terminalAssistant, 'anchored-inventory', isCurrent,
    );
    if (idle?.outcome === 'failed') {
      const error = idle.error ?? executionFailure?.error;
      const lastAssistant = classifyOpenCodeMessageForProjection(currentTurnAssistantMessages.at(-1)).info;
      // V2 records the same terminal error on the failed assistant and the execution's idle row.
      return {
        ...projection,
        providerSessionError: error ?? new Error('OpenCode execution failed'),
        providerSessionErrorProviderId: error != null && isDeepStrictEqual(lastAssistant?.error, error)
          ? readNonBlankOpaqueIdentifier(lastAssistant?.providerID) : null,
      };
    }
    return executionSucceeded ? { ...projection, executionSucceeded: true } : projection;
  };

  const markPromptResponseMessagesAsCurrentTurnEvidence = (
    messages: readonly unknown[],
    providerUserMessageId: string,
  ): readonly unknown[] => {
    if (!state.turnInFlight) return [];
    const currentTurnMessages: unknown[] = [];
    for (const message of messages) {
      const projection = classifyOpenCodeMessageForProjection(message);
      if (!projection.messageId) continue;
      const belongsToCurrentTurn = projection.kind === 'user_transcript'
        ? projection.messageId === providerUserMessageId
        : (
          projection.kind === 'assistant_transcript'
          && readNonBlankOpaqueIdentifier(projection.info?.parentID) === providerUserMessageId
        );
      if (!belongsToCurrentTurn) continue;
      currentTurnMessages.push(message);
      observeCurrentTurnMessageId(projection.messageId);
    }
    return currentTurnMessages;
  };

  // Live delivery and history recovery share authorship and transcript identity.
  const projectExternalUserMessage = async (input: Readonly<{
    sessionId: string;
    messageId: string;
    text: string;
    createdAtMs: number | null;
    isCurrent: () => boolean;
  }>): Promise<'happier_authored' | 'external' | null> => {
    const { sessionId, messageId, text, createdAtMs, isCurrent } = input;
    const hostAuthored = await happierAuthoredProviderUserMessageIds.markIfHappierAuthoredProviderUserMessage({
      messageId, text, createdAtMs,
    });
    if (!isCurrent()) return null;
    if (hostAuthored) return 'happier_authored';
    const key = buildOpenCodeProviderSessionMessageKey(sessionId, messageId);
    if (observedExternalUserMessageIds.has(key)) return 'external';
    observedExternalUserMessageIds.add(key);
    await publishOpenCodeRuntimeEvent(publishRuntimeEvent, {
      kind: 'transcript-user-text',
      ...projectOpenCodeRuntimeScope(params.scope),
      emittedAtMs: Date.now(),
      text,
      localId: buildOpenCodeRuntimeTranscriptLocalId(sessionId, messageId),
      meta: { source: 'opencode-server-external', providerSessionId: sessionId },
    });
    return 'external';
  };

  const projectDeliveredUserMessageBestEffort = async (sessionId: string, messageId: string): Promise<void> => {
    if (happierAuthoredProviderUserMessageIds.has(messageId)) return;
    const messageKey = buildOpenCodeProviderSessionMessageKey(sessionId, messageId);
    if (observedExternalUserMessageIds.has(messageKey)) {
      if (!state.turnInFlight) deliveredNativePromptProjected = true;
      return;
    }
    const isCurrent = () => !state.disposed && state.providerSessionId === sessionId;
    if (nativeCommandTurnId !== null && nativeCommandTurnId === state.activeTurnId) {
      // The provider can accept its next input while Happier still follows the
      // previous turn. Persist the earlier answer before the newly accepted input.
      const turnId = nativeCommandTurnId;
      const messages = await projectExternalSessionMessagesBestEffort(turnId);
      if (isCurrent() && state.activeTurnId === turnId && !observedExternalUserMessageIds.has(messageKey)
        && !happierAuthoredProviderUserMessageIds.has(messageId)) {
        const delivered = messages?.find(message => asRecord(asRecord(message)?.info)?.id === messageId);
        if (classifyOpenCodeMessageForProjection(delivered).kind !== 'ignored_internal') nativeLiveTranscriptReady = false;
      }
      return;
    }
    try {
      const message = await client.sessionMessage({
        directory: params.directory, sessionId, messageId, signal: params.ctx.abort.signal,
      });
      if (!isCurrent()) return;
      const projection = classifyOpenCodeMessageForProjection(message);
      const text = projection.kind === 'user_transcript' && projection.messageId === messageId
        ? readProjectedTranscriptText(message) : '';
      if (!text) return;
      const origin = await projectExternalUserMessage({ sessionId, messageId, text, createdAtMs: projection.createdAtMs, isCurrent });
      if (origin === 'external' && isCurrent() && !state.turnInFlight) deliveredNativePromptProjected = true;
    } catch (error) {
      params.ctx.logger.warn('opencode_native_prompt_projection_failed', { sessionId, messageId });
      params.ctx.logger.debug('[OpenCodeServer] native prompt projection failed (non-fatal)', { error });
    }
  };

  // Recover committed user messages and successfully settled answers in provider order.
  const projectExternalSessionMessagesBestEffort = async (followingTurnId: string | null = null): Promise<readonly unknown[] | null> => {
    const canProject = () => !state.disposed && (!state.turnInFlight
      || (followingTurnId !== null && state.activeTurnId === followingTurnId && nativeCommandTurnId === followingTurnId));
    if (!canProject() || !state.providerSessionId) return null;
    if (passiveTranscriptProjectionInFlight) {
      passiveTranscriptProjectionRerunRequested = true;
      return passiveTranscriptProjectionInFlight;
    }
    const projection = (async (): Promise<readonly unknown[] | null> => {
      let messages: readonly unknown[];
      do {
        passiveTranscriptProjectionRerunRequested = false;
        if (!canProject() || !state.providerSessionId) return null;
        const projectionSessionId = state.providerSessionId;
        const scopeCurrent = (): boolean => canProject() && state.providerSessionId === projectionSessionId;
        try {
          messages = await client.sessionMessages({ sessionId: projectionSessionId });
        } catch (error) {
          params.ctx.logger.warn('opencode_passive_transcript_projection_failed', { phase: 'history_read' });
          params.ctx.logger.debug('[OpenCodeServer] passive transcript projection: history read failed (non-fatal)', { error });
          return null;
        }
        if (!scopeCurrent()) return null;
        // A fork creates new vendor IDs but preserves the parent's original message times.
        const copiedBeforeMs = params.ctx.sessions.current.transcripts?.readNativeForkCopiedHistoryBeforeMs?.() ?? null;
        const isCopiedHistory = (createdAtMs: number): boolean =>
          copiedBeforeMs !== null && createdAtMs > 0 && createdAtMs < copiedBeforeMs;
        const compactions = readV1Compactions(messages);
        observeNativeModelFromHistory(messages);
        for (const message of messages) publishPaidUsage(asRecord(asRecord(message)?.info));
        if (historicalIdentityReconciliationPending) {
          try {
            const transcripts = params.ctx.sessions.current.transcripts;
            if (!transcripts) throw new Error('Bound transcript identity reconciliation is unavailable');
            const facts: Parameters<typeof transcripts.reconcileSourceIdentities>[0]['facts'][number][] = [];
            for (const message of messages) {
              const projection = classifyOpenCodeMessageForProjection(message);
              if (isCopiedHistory(projection.createdAtMs)) continue;
              if (!projection.messageId || (projection.kind !== 'user_transcript' && projection.kind !== 'assistant_transcript')) continue;
              if (compactions?.continuations.has(projection.messageId)) continue;
              if (projection.kind === 'assistant_transcript' && classifyOpenCodeAssistantCompletion(message).kind !== 'terminal_success') continue;
              const hostAuthored = projection.kind === 'user_transcript'
                && await happierAuthoredProviderUserMessageIds.markIfHappierAuthoredProviderUserMessage({
                  messageId: projection.messageId, text: readProjectedTranscriptText(message), createdAtMs: projection.createdAtMs,
                });
              facts.push({ sourceMessageId: projection.messageId, role: projection.kind === 'user_transcript' ? 'user' : 'assistant',
                localId: buildOpenCodeRuntimeTranscriptLocalId(projectionSessionId, projection.messageId),
                ...(hostAuthored ? { hostAuthored } : {}) });
            }
            if (!scopeCurrent()) return null;
            const reconciliation = await transcripts.reconcileSourceIdentities({ providerSessionId: projectionSessionId, facts });
            if (!scopeCurrent()) return null;
            happierAuthoredProviderUserMessageIds.hydrateCommittedIdentities(reconciliation.hostAuthoredUserMessageIds);
            const committed = new Set(reconciliation.committedSourceMessageIds);
            for (const fact of facts) {
              if (!committed.has(fact.sourceMessageId) && reconciliation.coverage.complete) continue;
              const key = buildOpenCodeProviderSessionMessageKey(projectionSessionId, fact.sourceMessageId);
              if (fact.role === 'user') observedExternalUserMessageIds.add(key);
              else state.emittedAssistantMessageIds.add(key);
            }
            if (!reconciliation.coverage.complete) {
              params.ctx.logger.warn('opencode_history_reconciliation_incomplete', { phase: 'committed_identity_baseline',
                unmappedUsers: reconciliation.coverage.unmappedUsers, unmappedAgents: reconciliation.coverage.unmappedAgents });
              await transcripts.publishSessionEvent({ type: 'message', message: 'Some earlier OpenCode messages could not be reconciled safely because their saved message identities are incomplete. New messages will continue to sync.' });
              if (!scopeCurrent()) return null;
            }
            historicalIdentityReconciliationPending = false;
          } catch (error) {
            if (!scopeCurrent()) return null;
            params.ctx.logger.warn('opencode_history_reconciliation_incomplete', { phase: 'baseline_read' });
            params.ctx.logger.debug('[OpenCodeServer] committed transcript identities unavailable (non-fatal)', { error });
            return null;
          }
        }
        let latestUserMessageOrigin: 'external' | 'happier_authored' | null = null;
        for (const message of messages) {
          if (!scopeCurrent()) return null;
          const projection = classifyOpenCodeMessageForProjection(message);
          if (isCopiedHistory(projection.createdAtMs)) continue;
          const shellResult = readHistoryBackgroundShellResult(projection.info);
          if (shellResult) {
            observeBackgroundShellResult(shellResult);
            // The following answer belongs to OpenCode's wake, not the last Happier prompt.
            latestUserMessageOrigin = null;
            continue;
          }
          const messageId = projection.messageId;
          if (!messageId || compactions?.continuations.has(messageId)) continue;
          if (projection.kind === 'assistant_transcript' && nativeToolParts.size > 0) {
            const parts = asRecord(message)?.parts;
            if (Array.isArray(parts)) {
              for (const rawPart of parts) {
                if (!scopeCurrent()) return null;
                const part = readOpenCodeToolPart(rawPart);
                if (!part?.nativeChildLaunch || part.sessionID !== projectionSessionId || part.messageID !== messageId
                  || !isTerminalOpenCodeToolPartStatus(part.state.status)) continue;
                const key = readOpenCodeToolCallKey(part);
                const known = nativeToolParts.get(key);
                if (!known?.nativeChildLaunch || known.messageID !== messageId || known.tool !== part.tool
                  || state.currentTurnPublishedToolResultKeys.has(key)) continue;
                const knownChild = readOpenCodeNativeChildSessionId(known);
                const recoveredChild = readOpenCodeNativeChildSessionId(part);
                if (knownChild && recoveredChild && knownChild !== recoveredChild) continue;
                await publishToolPart(part);
              }
            }
          }
          if (!scopeCurrent()) return null;
          const text = readProjectedTranscriptText(message);
          if (!text) continue;
          if (projection.kind === 'user_transcript') {
            latestUserMessageOrigin = await projectExternalUserMessage({
              sessionId: projectionSessionId, messageId, text, createdAtMs: projection.createdAtMs, isCurrent: scopeCurrent,
            });
            continue;
          }
          if (projection.kind !== 'assistant_transcript') continue;
          if (classifyOpenCodeAssistantCompletion(message).kind !== 'terminal_success') continue;
          const providerMessageKey = buildOpenCodeProviderSessionMessageKey(projectionSessionId, messageId);
          if (latestUserMessageOrigin === 'happier_authored') {
            state.emittedAssistantMessageIds.add(providerMessageKey);
            continue;
          }
          if (state.emittedAssistantMessageIds.has(providerMessageKey)) continue;
          state.emittedAssistantMessageIds.add(providerMessageKey);
          await publishOpenCodeRuntimeEvent(publishRuntimeEvent, {
            kind: 'transcript-agent-message-committed',
            ...projectOpenCodeRuntimeScope(params.scope),
            emittedAtMs: Date.now(),
            agentId: 'opencode',
            localId: transcriptPublicationId(projectionSessionId, messageId),
            body: {
              type: 'message',
              message: text,
            },
            meta: {
              source: 'opencode-server-external',
              providerSessionId: projectionSessionId,
            },
          });
        }
      } while (passiveTranscriptProjectionRerunRequested);
      return messages;
    })().catch((error: unknown) => {
      params.ctx.logger.warn('opencode_passive_transcript_projection_failed', { phase: 'history_commit' });
      params.ctx.logger.debug('[OpenCodeServer] passive transcript projection failed (non-fatal)', { error });
      return null;
    });
    passiveTranscriptProjectionInFlight = projection;
    try {
      return await projection;
    } finally {
      passiveTranscriptProjectionInFlight = null;
    }
  };

  const completeTurnIfReady = async (
    status: unknown,
    historyProjection: AssistantHistoryProjectionResult = EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT,
  ): Promise<void> => {
    // Native idle can arrive while the accepted user identity is being persisted.
    // Admission still owns that identity until sendTurnPrompt can return it.
    if (state.currentTurnPromptAcceptedAtMs === null) return;
    if (readStatusType(status) === 'busy'
      || providerStatus?.type === 'busy') return;
    const hasTerminalAssistantHistory = state.currentTurnOutputLimitReached
      || historyProjection.terminalAssistantMessageCount > 0
      || state.currentTurnTerminalAssistantMessageIds.size > 0
      || (historyProjection.v1CompletedToolBeforeStop && providerStatus?.type === 'idle'
        && !currentTurnSessionError && !currentTurnPermissionRejected && pendingCancellation?.turnId !== state.activeTurnId);
    if (!hasTerminalAssistantHistory) {
      const statusType = readStatusType(status);
      const providerIsIdle = statusType !== 'busy';
      const noLiveProviderWork = !turnHasLiveForegroundWork();
      // V1 can report the failure and idle before it saves the assistant's error.
      const graceStartedAtMs = dialect === 'v1' && currentTurnSessionError
        ? providerStatus?.idleAtMs : state.currentTurnPromptAcceptedAtMs;
      const assistantGraceExpired = graceStartedAtMs != null
        && Date.now() - graceStartedAtMs >= 60_000;
      const consumedByCompaction = historyProjection.v1PromptConsumedByCompaction === true;
      const terminalWithoutText = historyProjection.emptyTerminalAssistantMessageCount > 0
        || historyProjection.currentTurnAssistantWithPartsCount > 0;
      if (
        providerIsIdle
        && noLiveProviderWork
        && (consumedByCompaction || terminalWithoutText || currentTurnPermissionRejected || assistantGraceExpired)
      ) {
        if (currentTurnPermissionRejected) {
          if (state.activeTurnId) await settleCancelledTurn(state.activeTurnId, 'providerInterrupted');
          return;
        }
        // Native abort can publish idle before its reply. The abort still owns settlement of this turn.
        if (pendingCancellation?.turnId === state.activeTurnId) return;
        const turnId = claimOpenCodeActiveTurnForTerminalEvent(state);
        if (!turnId) return;
        const emittedAtMs = Date.now();
        const message = consumedByCompaction
          ? 'OpenCode finished compacting instead of answering. Send the message again.'
          : terminalWithoutText
            ? 'OpenCode finished without writing an answer.'
            : 'OpenCode stopped without writing an answer.';
        const issue = buildOpenCodeRuntimeIssue({
          code: 'opencode_empty_provider_response',
          source: 'agent_session_error',
          message,
          occurredAt: emittedAtMs,
          failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorMessage: message },
        });
        resetCurrentTurnObservations();
        await publishOpenCodeTurnFailed({
          publishRuntimeEvent,
          scope: params.scope,
          turnId,
          emittedAtMs,
          issue,
        });
      }
      return;
    }
    await completeOpenCodeTurnIfReady({
      publishRuntimeEvent,
      state,
      foregroundToolTracker,
      scope: params.scope,
      resetCurrentTurnObservations,
      status,
      hasTerminalAssistantHistory,
      hasLiveProviderWork: turnHasLiveForegroundWork,
    });
  };

  const inspectPromptSubmissionResponseForFinality = async (
    response: unknown,
    providerUserMessageId: string,
    hostTurnId: string,
  ): Promise<void> => {
    if (!ownsActiveHostTurn(hostTurnId)) return;
    const messages = normalizeOpenCodePromptResponseMessages(response);
    if (messages.length === 0) return;
    const currentTurnMessages = markPromptResponseMessagesAsCurrentTurnEvidence(
      messages,
      providerUserMessageId,
    );
    if (currentTurnMessages.length === 0) return;
    if ((params.dialect ?? 'v1') === 'v1' && state.currentTurnProviderUserMessageIds.size > 1) {
      // A single prompt response cannot order the other replies in this shared turn.
      if (providerUserMessageId === state.currentTurnProviderUserMessageId) {
        await settleCurrentTurnFromAuthoritativeInventory({}, true);
      }
      return;
    }
    const terminalAssistant = selectTerminalAssistantFromHistory(currentTurnMessages, 'prompt-response');
    const historyProjection = await publishObservedAssistantMessagesFromHistory(currentTurnMessages, hostTurnId, terminalAssistant, 'prompt-response').catch((error: unknown) => {
      params.ctx.logger.debug('[OpenCodeServer] prompt response assistant transcript projection failed', { error });
      return EMPTY_ASSISTANT_HISTORY_PROJECTION_RESULT;
    });
    if (!ownsActiveHostTurn(hostTurnId)) return;
    if (await settleCurrentTurnForProjectedAssistantError(historyProjection)) return;
    if (!ownsActiveHostTurn(hostTurnId)) return;
    await completeTurnIfReady({}, historyProjection);
  };

  const settleHostCompaction = (outcome: OpenCodeCompactionOutcome): boolean => {
    if (!activeHostCompaction) return false;
    if (!activeHostCompaction.terminal) {
      const { compactionId, trigger } = activeHostCompaction;
      activeHostCompaction.terminal = true;
      publishRuntimeEvent({ kind: 'context-compaction', ...projectOpenCodeRuntimeScope(params.scope),
        emittedAtMs: Date.now(), compactionId, trigger, ...outcome });
    }
    return true;
  };

  const cancelOpenProviderCompactions = (): void => {
    settleHostCompaction({ phase: 'cancelled' });
    const cancel = (compactionId: string, trigger: 'automatic' | 'manual'): void => {
      publishRuntimeEvent({ kind: 'context-compaction', ...projectOpenCodeRuntimeScope(params.scope),
        emittedAtMs: Date.now(), compactionId, trigger, phase: 'cancelled' });
    };
    for (const [compactionId, phase] of observedV1CompactionPhases) {
      if (phase !== 'started') continue;
      observedV1CompactionPhases.set(compactionId, 'terminal');
      cancel(compactionId, 'automatic');
    }
    const v2Compaction = activeV2Compaction;
    activeV2Compaction = null;
    if (v2Compaction) cancel(v2Compaction.compactionId, v2Compaction.trigger);
  };

  const failTurnForTerminalService: OpenCodeManagedServerTurnInterruptionDeps['failTurnForTerminalService'] = async (snapshot, source, occurrenceEnded) => {
    if (observesNativeChildActivity && hasOpenCodeManagedProcessExited(snapshot)) retireProviderNativeChildSessions();
    cancelOpenProviderCompactions();
    const acceptance = pendingPromptAcceptance;
    const acceptedCompletedReply = acceptance?.kind === 'resolving_identity' && ownsActiveHostTurn(acceptance.turnId)
      && acceptance.acceptCompletedReply();
    const turnId = acceptedCompletedReply ? null : claimOpenCodeActiveTurnForTerminalEvent(state);
    if (!turnId && !occurrenceEnded) return;
    const emittedAtMs = Date.now();
    const details = snapshot.diagnostics.map(({ code, message }) => message || code);
    const issue = buildOpenCodeRuntimeIssue({
      code: 'opencode_managed_server_unhealthy',
      source,
      message: formatOpenCodeServerPromptErrorMessage(
        details.length > 0 ? details.join('\n') : `OpenCode managed server became ${snapshot.state}`,
      ),
      occurredAt: emittedAtMs,
    });
    if (turnId) {
      const unresolvedInputIds = pendingPromptAcceptance?.turnId === turnId ? pendingPromptAcceptance.inputIds : undefined;
      foregroundToolTracker.reset();
      resetCurrentTurnObservations();
      await publishOpenCodeTurnFailed({ publishRuntimeEvent, scope: params.scope, turnId, emittedAtMs, unresolvedInputIds, issue });
    }
    if (occurrenceEnded) {
      publishRuntimeEvent({ kind: 'runtime-ended', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs, issue });
    }
  };

  // If the exact managed-service handle is lost mid-turn, reconcile once and fail unresolved work
  // without completion, aborting the already-lost process, or replaying the prompt.
  const failActiveTurnDueToManagedServiceLoss = async (input: Readonly<{
    sanitizedPreview: string;
  }>): Promise<void> => {
    const turnId = claimOpenCodeActiveTurnForTerminalEvent(state);
    if (!turnId) return;
    const emittedAtMs = Date.now();
    resetCurrentTurnObservations();
    await publishOpenCodeTurnFailed({
      publishRuntimeEvent,
      scope: params.scope,
      turnId,
      emittedAtMs,
      issue: buildOpenCodeRuntimeIssue({
        code: OPENCODE_SERVER_RESTARTED_DURING_TURN_ISSUE_CODE,
        source: 'stream_error',
        message: input.sanitizedPreview,
        occurredAt: emittedAtMs,
      }),
    });
  };

  const hasUnreconciledActiveLiveKnownToolWork = (): boolean =>
    foregroundToolTracker.hasActiveToolCalls() || pendingPermissionRequestKeys.size > 0;

  const managedServerTurnInterruptionSupervisor = createOpenCodeManagedServerTurnInterruptionSupervisor({
    logger: params.ctx.logger,
    readActiveTurnSignal: () => state.turnInFlight && state.activeTurnId !== null ? readTurnCompletionSignal() : null,
    readManagedServiceSnapshot: () => params.readManagedServiceSnapshot?.() ?? null,
    failTurnForTerminalService,
    reconcileLiveKnownToolStateFromHistory: async (signal) => {
      const providerSessionId = state.providerSessionId;
      if (!providerSessionId) return;
      const messages = await client.sessionMessages({ sessionId: providerSessionId, signal });
      if (signal.aborted) return;
      for (const message of messages) {
        const record = asRecord(message);
        const parts = Array.isArray(record?.parts) ? record.parts : [];
        for (const rawPart of parts) {
          const part = readOpenCodeToolPart(rawPart);
          if (part) foregroundToolTracker.observeToolPart({ part });
        }
      }
    },
    hasUnreconciledActiveLiveKnownToolWork,
    failActiveTurnDueToManagedServiceLoss,
    resetProviderWorkForInterruptedTurn: () => {
      foregroundToolTracker.reset();
      abortPendingPermissionDecisions('OpenCode managed server interrupted the active turn');
      pendingPermissionRequestKeys.clear();
    },
    clearOrphanedProviderWork: () => {
      foregroundToolTracker.reset();
      abortPendingPermissionDecisions('OpenCode managed service lost active work');
      pendingPermissionRequestKeys.clear();
    },
    describeActiveProviderWorkForLog: () => {
      const work = foregroundToolTracker.describe();
      const pendingPermissionRequestCount = pendingPermissionRequestKeys.size;
      if (!work.active && pendingPermissionRequestCount === 0) return { active: false };
      if (!work.active) {
        return {
          active: true,
          pendingPermissionRequestCount,
        };
      }
      return {
        active: true,
        activeToolCallCount: work.activeToolCallCount,
        pendingPermissionRequestCount,
      };
    },
    getProviderSessionId: () => state.providerSessionId,
  });

  const turnHasLiveForegroundWork = (): boolean => {
    if (pendingPermissionRequestKeys.size > 0 || pendingQuestionRequestKeys.size > 0) return true;
    return foregroundToolTracker.hasActiveToolCalls();
  };

  const settleCancelledTurn = async (turnId: string, reason: Parameters<OpenCodeRuntimeTurnOperations['cancelTurn']>[0] | 'providerInterrupted' = undefined): Promise<boolean> => {
    if (!ownsActiveHostTurn(turnId)) return false;
    abortNativeChildLaunches(turnId);
    turnCompletionReadAbort?.abort(cancelledTurnCompletion);
    claimOpenCodeActiveTurnForTerminalEvent(state);
    foregroundToolTracker.reset();
    resetCurrentTurnObservations();
    providerStatus = null;
    nativeCommandTurnId = null;
    nativeCommandResponsePending = false;
    wakeServerConnectedWaiters();
    await publishOpenCodeTurnCancelled({
      publishRuntimeEvent,
      scope: params.scope,
      turnId,
      reason,
      emittedAtMs: Date.now(),
    });
    return true;
  };

  const settleCurrentTurnForProviderSessionError = async (
    error: unknown,
    options: Readonly<{ reconcileInputIdentity?: false; providerId?: string | null }> = {},
  ): Promise<boolean> => {
    const hostTurnId = state.activeTurnId;
    if (!hostTurnId || !ownsActiveHostTurn(hostTurnId)) return false;
    if (options.reconcileInputIdentity !== false) {
      await markCurrentProviderUserMessageFromHistoryBestEffort('agent_session_error', hostTurnId);
    }
    if (!ownsActiveHostTurn(hostTurnId)) return false;
    if (dialect === 'v2' && asRecord(error)?.type === 'output-limit') {
      // V2 reports exhausted output-limit continuations at execution level.
      // Settle them through the same length result as a length-finished assistant.
      state.currentTurnOutputLimitReached = true;
      foregroundToolTracker.reset();
      await completeOpenCodeTurnIfReady({
        publishRuntimeEvent,
        state,
        foregroundToolTracker,
        scope: params.scope,
        resetCurrentTurnObservations,
        status: { type: 'idle' },
      });
      return true;
    }
    // Terminal history may arrive before the interrupt request responds.
    // A transport exception alone does not identify a native turn abort.
    if (!(error instanceof Error) && isOpenCodeNativeAbortError(error)) {
      if (currentTurnPermissionRejected) return await settleCancelledTurn(hostTurnId, 'providerInterrupted');
      if (pendingCancellation?.turnId === hostTurnId) return await settleCancelledTurn(hostTurnId, pendingCancellation.reason);
    }
    const turnId = claimOpenCodeActiveTurnForTerminalEvent(state);
    if (!turnId) return false;
    const emittedAtMs = Date.now();
    const providerUserMessageId = state.currentTurnProviderUserMessageId;
    foregroundToolTracker.reset();
    resetCurrentTurnObservations();
    await publishOpenCodeTurnFailed({
      publishRuntimeEvent,
      scope: params.scope,
      turnId,
      emittedAtMs,
      providerUserMessageId,
      issue: buildOpenCodeProviderErrorIssue({
        code: 'opencode_provider_session_error',
        error,
        occurredAt: emittedAtMs,
        providerId: options.providerId,
      }),
    });
    return true;
  };

  const settleCurrentTurnForProjectedAssistantError = async (
    historyProjection: AssistantHistoryProjectionResult,
  ): Promise<boolean> => {
    if (historyProjection.providerSessionError === null) return false;
    if (dialect === 'v1' && asRecord(historyProjection.providerSessionError)?.name === 'ContextOverflowError'
      && providerStatus?.type !== 'idle') {
      currentTurnSessionError ??= { error: historyProjection.providerSessionError };
      return false;
    }
    return await settleCurrentTurnForProviderSessionError(
      historyProjection.providerSessionError,
      { reconcileInputIdentity: false, providerId: historyProjection.providerSessionErrorProviderId },
    );
  };

  const settleCurrentTurnForProviderErrorStatus = async (status: unknown): Promise<boolean> => {
    if (readStatusType(status) !== 'error') return false;
    return await settleCurrentTurnForProviderSessionError(asRecord(status)?.error ?? status);
  };

  const buildPermissionRequestKey = (requestId: string): string => (
    `${state.providerSessionId ?? ''}:${requestId}`
  );

  const rememberPermissionRequest = (requestId: string): boolean => {
    const key = buildPermissionRequestKey(requestId);
    if (handledPermissionRequestKeys.has(key)) return false;
    handledPermissionRequestKeys.add(key);
    if (handledPermissionRequestKeys.size > 512) {
      const oldest = handledPermissionRequestKeys.values().next().value;
      if (typeof oldest === 'string') handledPermissionRequestKeys.delete(oldest);
    }
    return true;
  };

  const handleQuestionAsked = async (
    properties: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    const requestId = readNonBlankOpaqueIdentifier(properties.id) ?? '';
    const providerSessionId = readNonBlankOpaqueIdentifier(properties.sessionID) ?? '';
    if (
      !requestId
      || !providerSessionId
      || !ownsNativeSession(providerSessionId)
    ) return;
    const requestKey = `${providerSessionId}:${requestId}`;
    if (handledQuestionRequestKeys.has(requestKey)) return;
    handledQuestionRequestKeys.add(requestKey);
    if (handledQuestionRequestKeys.size > 512) {
      const oldest = handledQuestionRequestKeys.values().next().value;
      if (typeof oldest === 'string') handledQuestionRequestKeys.delete(oldest);
    }
    const questions = Array.isArray(properties.questions)
      ? properties.questions.map(asRecord).filter(
          (question): question is Readonly<Record<string, unknown>> => question !== null,
        )
      : [];
    const questionTrace = { ...projectOpenCodeRuntimeScope(params.scope), providerSessionId, requestId };
    params.ctx.logger.debug('[OpenCodeServer] native Question', { ...questionTrace, action: 'asked', questionCount: questions.length });
    const replyToQuestion = async (answers: string[][]): Promise<void> => {
      params.ctx.logger.debug('[OpenCodeServer] native Question', { ...questionTrace, action: 'reply' });
      await client.questionReply({ sessionId: providerSessionId, requestId, answers });
    };
    const rejectQuestion = async (reason: 'invalid' | 'userCancelled'): Promise<void> => {
      params.ctx.logger.debug('[OpenCodeServer] native Question', { ...questionTrace, action: 'reject', reason });
      await client.questionReject({ sessionId: providerSessionId, requestId });
    };
    if (questions.length === 0) {
      await rejectQuestion('invalid');
      return;
    }
    const internalTitleQuestions = questions.every((question) => {
      const header = normalizeString(question.header).toLowerCase();
      const prompt = normalizeString(question.question).toLowerCase();
      const options = Array.isArray(question.options)
        ? question.options.map(asRecord).filter(
            (option): option is Readonly<Record<string, unknown>> => option !== null,
          )
        : [];
      return (header === 'title' || header === 'title update')
        && prompt.startsWith('(internal)')
        && question.multiple !== true
        && options.length === 1
        && normalizeString(options[0]?.label).toLowerCase() === 'ok';
    });
    if (internalTitleQuestions) {
      await replyToQuestion(questions.map(() => ['OK']));
      return;
    }

    const toolCallId = readNonBlankOpaqueIdentifier(asRecord(properties.tool)?.callID);
    const hostQuestions = buildOpenCodeHostQuestions(toolCallId ?? requestId, questions);
    if (
      hostQuestions.some((question) => !question.prompt)
      || hostQuestions.length === 0
    ) {
      await rejectQuestion('invalid');
      return;
    }

    const childAttention = providerNativeChildSessions.get(providerSessionId)?.attentionAbortController;
    if (!childAttention) pendingQuestionRequestKeys.add(requestKey);
    const questionProviderSessionId = state.providerSessionId;
    const questionTurnId = state.activeTurnId;
    const answeredElsewhere = new AbortController();
    const questionIsStillCurrent = (): boolean => (
      !answeredElsewhere.signal.aborted
      && (childAttention
        ? !childAttention.signal.aborted
          && providerNativeChildSessions.get(providerSessionId)?.attentionAbortController === childAttention
        : pendingQuestionRequestKeys.has(requestKey))
      && !state.disposed
      && state.providerSessionId === questionProviderSessionId
      && !params.ctx.abort.signal.aborted
    );
    const failQuestionInteraction = async (reason: string): Promise<void> => {
      // Stop withdraws the foreground request while cancelTurn still owns the outcome.
      if (!questionIsStillCurrent() || (!childAttention && pendingCancellation?.turnId === questionTurnId)) return;
      params.ctx.logger.debug('[OpenCodeServer] native Question', { ...questionTrace, action: 'failed', reason });
      // Rejection is a person's answer. If the presenter cannot settle the request,
      // stop the owning native work instead and retain a distinct Happier failure.
      const turnId = !childAttention && ownsActiveHostTurn(questionTurnId)
        ? claimOpenCodeActiveTurnForTerminalEvent(state)
        : null;
      const abort = client.sessionAbort({ sessionId: providerSessionId }).catch(() => {
        params.ctx.logger.debug('[OpenCodeServer] native Question abort failed', questionTrace);
      });
      if (!turnId) {
        await abort;
        return;
      }
      const emittedAtMs = Date.now();
      const unresolvedInputIds = pendingPromptAcceptance?.turnId === turnId ? pendingPromptAcceptance.inputIds : undefined;
      foregroundToolTracker.reset();
      resetCurrentTurnObservations();
      await publishOpenCodeTurnFailed({
        publishRuntimeEvent, scope: params.scope, turnId, emittedAtMs, unresolvedInputIds,
        issue: buildOpenCodeRuntimeIssue({ code: 'opencode_question_unavailable', source: 'agent_session_error',
          message: 'OpenCode could not complete its question through Happier.', occurredAt: emittedAtMs }),
      });
      await abort;
    };
    const settleQuestion = (reply: Promise<void>, failure: string): Promise<void> => reply.catch(error => (
      isOpenCodeRequestAlreadySettled(error) ? undefined : failQuestionInteraction(failure)
    ));
    presentedNativeRequests.set(requestKey, () => {
      pendingQuestionRequestKeys.delete(requestKey);
      answeredElsewhere.abort(new Error('OpenCode question was answered elsewhere'));
    });
    try {
      const result = await params.ctx.ui.askQuestions({
        kind: 'questions',
        questions: hostQuestions as [typeof hostQuestions[number], ...typeof hostQuestions[number][]],
      }, { ...(toolCallId ? { toolCallId } : {}), ...(childAttention ? { sidechainId: providerSessionId } : {}),
        lifetime: 'occurrence' as const,
        signal: params.ctx.abort.compose([params.ctx.abort.signal, answeredElsewhere.signal, ...(childAttention ? [childAttention.signal] : [])]) })
        .catch(() => undefined)
        .finally(() => presentedNativeRequests.delete(requestKey));
      if (!questionIsStillCurrent()) return;
      if (result?.status === 'userCancelled') {
        await settleQuestion(rejectQuestion(result.status), 'native_reject_failed');
        return;
      }
      if (result?.status !== 'answered') {
        await failQuestionInteraction(result?.status ?? 'presentation_failed');
        return;
      }
      const answers = hostQuestions.map((hostQuestion) => {
        const answer = result.answers[hostQuestion.id];
        if (!answer) return [];
        if (answer.kind === 'text') return [answer.value];
        if (hostQuestion.type === 'text') return [];
        const renderChoice = (
          choice: Readonly<{ kind: 'choice'; choiceId: string }>
            | Readonly<{ kind: 'custom'; value: string }>,
        ): string => {
          if (choice.kind === 'custom') return choice.value;
          return hostQuestion.choices.find(({ id }) => id === choice.choiceId)?.label ?? '';
        };
        if (answer.kind === 'singleChoice') return [renderChoice(answer.answer)].filter(Boolean);
        return answer.answers.map(renderChoice).filter(Boolean);
      });
      await settleQuestion(replyToQuestion(answers), 'native_reply_failed');
    } finally {
      pendingQuestionRequestKeys.delete(requestKey);
    }
  };

  const handlePermissionAsked = async (properties: Readonly<Record<string, unknown>>): Promise<void> => {
    const childRequestSessionId = readEventSessionId(properties);
    let child = providerNativeChildSessions.get(childRequestSessionId);
    if (childRequestSessionId && childRequestSessionId !== state.providerSessionId) {
      if (!child && dialect === 'v2') {
        const launch = findPendingNativeChildLaunch(childRequestSessionId);
        if (launch) {
          // A permission can arrive before creation. Require the exact child and its parent from inventory.
          await refreshProviderNativeChildSessions(childRequestSessionId, 'running', launch.sessionID).catch((error: unknown) => {
            params.ctx.logger.debug('[OpenCodeServer] failed to confirm a child for a pending permission (non-fatal)', { error });
          });
          child = providerNativeChildSessions.get(childRequestSessionId);
        }
      }
      if (child?.status !== 'running') return;
    }
    const childAttention = child?.attentionAbortController;
    const isChildRequest = childAttention !== undefined;
    const launchApproval = dialect === 'v2' ? child?.launchApproval : undefined;
    const parsedAsk = readOpenCodePermissionAsk(properties, isChildRequest ? childRequestSessionId : state.providerSessionId);
    const askSessionId = parsedAsk?.providerSessionId ?? state.providerSessionId;
    const sourcePart = parsedAsk?.toolCallId && askSessionId
      ? nativeToolParts.get(readOpenCodeToolCallKey({ sessionID: askSessionId, callID: parsedAsk.toolCallId }))
      : undefined;
    // OpenCode names the enclosing call as the source of nested asks (a Code Mode program, or a shell command's
    // directory access); only a call of the requested tool itself is what the person is approving.
    const ownCall = parsedAsk && sourcePart && isOpenCodePermissionOfTool(parsedAsk.permission, sourcePart.tool) ? sourcePart : null;
    const toolInput = asRecord(ownCall?.state.input);
    const ask = parsedAsk && ownCall
      ? { ...parsedAsk, asksForCall: true as const, ...(toolInput ? { toolInput } : {}) }
      : parsedAsk && sourcePart ? { ...parsedAsk, neededBy: { tool: sourcePart.tool, input: asRecord(sourcePart.state.input) ?? undefined } } : parsedAsk;
    if (!ask) {
      const requestId = readOpenCodePermissionRequestId(properties);
      if (!requestId || !rememberPermissionRequest(requestId)) return;
      await client.permissionReply({
        // The request was unparseable, so its own `sessionID` is not
        // trustworthy; the session this runtime owns is.
        sessionId: isChildRequest ? childRequestSessionId : state.providerSessionId,
        requestId,
        reply: 'reject',
        message: 'OpenCode permission request was malformed or ambiguous.',
      }).catch((error: unknown) => {
        params.ctx.logger.debug('[OpenCodeServer] malformed permission rejection failed', {
          requestId,
          error,
        });
      });
      return;
    }
    if (!rememberPermissionRequest(ask.requestId)) return;

    let reply: OpenCodeServerPermissionReply = 'reject';
    // OpenCode 1 also refuses the other calls that wait in the same conversation, and then ends the turn itself.
    let decisionMayEndTurn = false;
    let message: string | null = null;
    const requestKey = buildPermissionRequestKey(ask.requestId);
    const requestTurnId = state.activeTurnId;
    const requestProviderSessionId = state.providerSessionId;
    const requestIsTurnScoped = !isChildRequest && requestTurnId !== null;
    const answeredElsewhere = new AbortController();
    const permissionRequestIsStillCurrent = (): boolean => {
      return !state.disposed
        && !answeredElsewhere.signal.aborted
        && !params.ctx.abort.signal.aborted
        && (!requestIsTurnScoped || pendingPermissionRequestKeys.has(requestKey))
        && (!requestIsTurnScoped || state.activeTurnId === requestTurnId)
        && state.providerSessionId === requestProviderSessionId
        && (!childAttention || (!childAttention.signal.aborted
          && providerNativeChildSessions.get(childRequestSessionId)?.attentionAbortController === childAttention));
    };
    const permissionRequestMatchesTurnAndSession = (): boolean => (
      requestIsTurnScoped
      && pendingPermissionRequestKeys.has(requestKey)
      && state.activeTurnId === requestTurnId
      && state.providerSessionId === requestProviderSessionId
    );
    const prepareCurrentPermissionReply = async (): Promise<boolean> => {
      if (permissionRequestIsStillCurrent()) return true;
      if (permissionRequestMatchesTurnAndSession()) {
        await managedServerTurnInterruptionSupervisor.observeManagedServiceSnapshot();
      }
      return false;
    };
    if (requestIsTurnScoped) pendingPermissionRequestKeys.add(requestKey);
    const permissionDecisionSignal = requestIsTurnScoped
      ? createTurnScopedPermissionDecisionSignal()
      : null;
    const presentedRequestKey = `${askSessionId ?? ''}:${ask.requestId}`;
    presentedNativeRequests.set(presentedRequestKey, (elsewhereReply) => {
      if (requestIsTurnScoped && permissionRequestIsStillCurrent()) {
        if (elsewhereReply === 'reject') currentTurnPermissionRejected = true;
        restartCurrentTurnAssistantHistoryGrace();
        pendingPermissionRequestKeys.delete(requestKey);
      }
      answeredElsewhere.abort(new Error('OpenCode permission was answered elsewhere'));
    });
    try {
      try {
        const request = buildOpenCodePermissionApprovalRequest(ask, params.directory, params.mcpProjection, params.mcpToolPolicy,
          await resolveOpenCodeProjectedMcpToolName(ask.permission, params.mcpProjection, params.mcpToolPolicy), dialect, params.toolPolicy);
        const subagentLabel = normalizeString(child?.info.title);
        const approvalRequest = child && request.nativeChoices ? {
          ...request,
          nativeChoices: {
            ...request.nativeChoices,
            origin: { sessionId: childRequestSessionId, ...(subagentLabel ? { subagentLabel } : {}) },
          },
        } : request;
        if (!isChildRequest && ownCall?.nativeChildLaunch) await publishToolPart(ownCall, true);
        const requestDecision = dialect === 'v2' && isChildRequest
          ? launchApproval?.requestDecision
          : params.ctx.sessions.current.permissions.requestDecision;
        const decision = requestDecision
          ? await requestDecision(approvalRequest, {
              signal: params.ctx.abort.compose([permissionDecisionSignal?.signal ?? params.ctx.abort.signal, answeredElsewhere.signal,
                ...(childAttention ? [childAttention.signal] : []),
                ...(launchApproval ? [launchApproval.abortController.signal] : [])]),
              ...(childAttention ? { lifetime: 'occurrence' as const } : {}),
              buildNativeChoices: ({ mcpTool }) => {
                const nativeChoices = approvalRequest.nativeChoices!;
                const grant = nativeChoices.choices.find(choice => choice.id === 'allow_session')!;
                const catalogChoice = createMcpCatalogPermissionChoiceV1({ mcpTool, grant, existingChoices: nativeChoices.choices });
                return catalogChoice ? { ...nativeChoices, choices: [...nativeChoices.choices, catalogChoice] } : nativeChoices;
              },
            })
          // A restored or externally launched V2 child may have a stricter starting limit.
          : { kind: 'approval', requestId: ask.requestId, status: 'declined', reasonCode: 'causal_permission_authority_invalid' } as const;
        reply = mapOpenCodeApprovalResultToReply(decision);
        decisionMayEndTurn = decision.status === 'declined' || decision.status === 'userCancelled';
        message = readOpenCodeApprovalReplyMessage(decision);
      } catch (error) {
        if (permissionDecisionSignal?.isAborted() || !permissionRequestIsStillCurrent()) return;
        params.ctx.logger.debug('[OpenCodeServer] permission request failed closed', { error });
        message = 'OpenCode permission request failed closed.';
      } finally {
        presentedNativeRequests.delete(presentedRequestKey);
      }

      if (requestIsTurnScoped && pendingCancellation?.turnId === requestTurnId) {
        // If abort fails, the still-current request needs its ordinary reply.
        await pendingCancellation.completion.catch(() => undefined);
      }
      if (!await prepareCurrentPermissionReply()) return;

      try {
        await client.permissionReply({
          sessionId: ask.providerSessionId ?? requestProviderSessionId,
          requestId: ask.requestId,
          reply: launchApproval?.abortController.signal.aborted ? 'reject' : reply,
          ...(message ? { message } : {}),
        });
        if (requestIsTurnScoped && await prepareCurrentPermissionReply()) {
          if (decisionMayEndTurn) currentTurnPermissionRejected = true;
          restartCurrentTurnAssistantHistoryGrace();
        }
      } catch (error) {
        if (!await prepareCurrentPermissionReply()) return;
        params.ctx.logger.debug('[OpenCodeServer] permission reply failed', { error });
        if (isOpenCodeRequestAlreadySettled(error)) {
          if (requestIsTurnScoped) restartCurrentTurnAssistantHistoryGrace();
          return;
        }
        if (isChildRequest) {
          params.ctx.logger.warn('opencode_child_permission_reply_failed', { childSessionId: childRequestSessionId });
          return;
        }
        if (!requestIsTurnScoped && state.activeTurnId !== null) return;
        if (state.providerSessionId) {
          await client.sessionAbort({ sessionId: state.providerSessionId }).catch((abortError: unknown) => {
            params.ctx.logger.debug('[OpenCodeServer] session abort failed after permission reply failure', {
              error: abortError,
            });
          });
        }
        await settleCurrentTurnForProviderSessionError(error);
      }
    } finally {
      permissionDecisionSignal?.dispose();
      if (requestIsTurnScoped) pendingPermissionRequestKeys.delete(requestKey);
    }
  };

  const childToolEventKeys = new Set<string>();
  // Released V2 separates tool name, input and result across native frames.
  const nativeToolParts = new Map<string, NativeToolPart>();
  const findPendingNativeChildLaunch = (childSessionId: string, parentSessionId?: string): NativeToolPart | undefined => {
    for (const part of nativeToolParts.values()) {
      if (part.pendingChildLaunch && readOpenCodeNativeChildSessionId(part) === childSessionId
        && (parentSessionId === undefined || part.sessionID === parentSessionId)) return part;
    }
    return undefined;
  };
  const takeNativeChildLaunchApproval = (part: NativeToolPart): NativeChildLaunchApproval | undefined => {
    const { pendingChildLaunch, ...toolPart } = part;
    nativeToolParts.set(readOpenCodeToolCallKey(part), toolPart);
    return pendingChildLaunch?.approval;
  };
  const readRunningBackgroundChild = (part: OpenCodeToolPart | undefined) => {
    if (!part || !isOpenCodeBackgroundLaunchAcknowledgement(part)) return undefined;
    const id = readOpenCodeNativeChildSessionId(part);
    if (!id) return undefined;
    const child = providerNativeChildSessions.get(id);
    return child?.status === 'running' ? { id, info: child.info } : undefined;
  };
  const controlNativeSubagent: NonNullable<OpenCodeRuntimeTurnOperations['controlNativeSubagent']> = async (request, options) => {
    if (request.command.kind !== 'stop') return { status: 'unsupported' };
    if (state.disposed) return { status: 'unavailable' };
    const launch = nativeToolParts.get(request.toolId);
    const child = readRunningBackgroundChild(launch);
    if (!launch || !child) return { status: 'not_running' };
    const { id: childSessionId } = child;
    const signal = options?.signal ? AbortSignal.any([params.ctx.abort.signal, options.signal]) : params.ctx.abort.signal;
    try {
      const interrupted = await client.sessionAbort({ sessionId: childSessionId, waitForSettlement: true, signal });
      if (!interrupted) return { status: 'unavailable' };
      // The HTTP wait observes idleness. The stream and native inventory own the child's outcome.
      if (providerNativeChildSessions.get(childSessionId)?.status === 'running') {
        await refreshProviderNativeChildSessions(childSessionId, undefined, launch.sessionID);
      }
      const status = providerNativeChildSessions.get(childSessionId)?.status;
      return { status: status && status !== 'running' ? 'requested' : 'unavailable' };
    } catch (error) {
      options?.signal?.throwIfAborted();
      return { status: error instanceof OpenCodeServerHttpError && error.status >= 400 && error.status < 500
        ? 'rejected' : 'unavailable' };
    }
  };
  const retireNativeChildren = (): void => {
    retireProviderNativeChildSessions();
    childTranscriptText.clear();
    childToolEventKeys.clear();
    nativeToolParts.clear();
    state.publishedToolCalls.clear();
    state.currentTurnPublishedToolResultKeys.clear();
  };

  const childTranscriptText = createOpenCodeChildTranscriptText({
    isSuppressed: part => liveMessageProjectionById.get(part.messageId) === 'suppressed' || livePartTypes.get(part.partId) === 'suppressed',
    publish: (childSessionId, part) => publishRuntimeEvent({
      kind: 'transcript-agent-message-committed', ...projectOpenCodeRuntimeScope(params.scope),
      emittedAtMs: Date.now(), agentId: 'opencode',
      localId: `opencode:child:${JSON.stringify([childSessionId, part.messageId, part.partId])}`,
      body: { type: part.partType === 'reasoning' ? 'thinking' : 'message', message: part.text, sidechainId: childSessionId },
      meta: { importedFrom: 'acp-sidechain', remoteSessionId: childSessionId, sidechainId: childSessionId },
    }),
  });

  const handleProviderNativeChildEvent = async (type: string, properties: Record<string, unknown>, childSessionId: string): Promise<void> => {
    const child = providerNativeChildSessions.get(childSessionId);
    if (!child) return;
    if (type === 'session.status' && readStatusType(properties.status) === 'busy') {
      await observeProviderNativeChildSession(child.info, 'running', { resume: true });
      return;
    }
    if (child.status !== 'running') return;
    if (dialect === 'v1' && type === 'session.status' && readStatusType(properties.status) === 'retry') {
      const messageId = takeOpenV1Step(childSessionId);
      if (messageId) childTranscriptText.discardPendingText(childSessionId, messageId);
      return;
    }
    if (type === 'question.asked') { await handleQuestionAsked(properties); return; }
    const outcome = properties.executionOutcome;
    if (outcome === 'succeeded' || outcome === 'failed' || (outcome === 'interrupted' && properties.interruptionReason !== 'shutdown')) {
      childTranscriptText.flush(childSessionId, { kind: 'child-end' });
      await observeProviderNativeChildSession(child.info, outcome === 'succeeded' ? 'completed' : outcome === 'failed' ? 'failed' : 'aborted');
      return;
    }
    if (type === 'session.idle' || (type === 'session.status' && readStatusType(properties.status) === 'idle')) {
      const messages = await client.sessionMessages({ sessionId: childSessionId });
      if (providerNativeChildSessions.get(childSessionId) !== child) return;
      const status = readOpenCodeNativeChildOutcome(messages, dialect);
      if (status) { childTranscriptText.flush(childSessionId, { kind: 'child-end' }); await observeProviderNativeChildSession(child.info, status); }
      // V2 reports the outcome in its own event; on V1 idle is the last word about this run.
      else if (dialect === 'v1') await endNativeChildWithoutOutcome(childSessionId, child.info);
      else params.ctx.logger.warn('opencode_child_outcome_unproven', { childSessionId });
      return;
    }
    if (type === 'message.updated') {
      const info = asRecord(properties.info);
      publishPaidUsage(info);
      const projection = classifyOpenCodeMessageForProjection({ info });
      if (projection.messageId) {
        liveMessageProjectionById.set(projection.messageId, projection.kind === 'assistant_transcript' ? 'assistant' : 'suppressed');
      }
      const status = readOpenCodeNativeChildOutcome([{ info }], dialect);
      if (status) { childTranscriptText.flush(childSessionId, { kind: 'child-end' }); await observeProviderNativeChildSession(child.info, status); }
      return;
    }
    if (type === 'message.part.updated' || type === 'message.part.created') {
      const part = asRecord(properties.part);
      if (dialect === 'v1') observeV1Step(childSessionId, part);
      const tool = readOpenCodeToolPart(part);
      if (tool) {
        // Pending tool parts precede the input and title of the permanent transcript call.
        if (tool.state.status === 'pending') return;
        if (dialect === 'v2' && tool.nativeChildLaunch) {
          if (!state.publishedToolCalls.has(readOpenCodeToolCallKey(tool))) {
            childTranscriptText.flush(childSessionId, { kind: 'tool' });
          }
          await recordNativeChildLaunch(tool);
          await publishToolPart(tool);
          return;
        }
        const input = asRecord(tool.state.input);
        const toolInput = tool.state.title && !normalizeString(input?.description)
          ? { ...input, description: tool.state.title }
          : tool.state.input ?? {};
        for (const phase of ['call', ...(isTerminalOpenCodeToolPartStatus(tool.state.status) ? ['result'] : [])]) {
          const key = JSON.stringify([childSessionId, tool.callID, phase]);
          if (childToolEventKeys.has(key)) continue;
          childToolEventKeys.add(key);
          if (phase === 'call') childTranscriptText.flush(childSessionId, { kind: 'tool' });
          publishRuntimeEvent({ kind: 'transcript-agent-message-committed', ...projectOpenCodeRuntimeScope(params.scope),
            emittedAtMs: Date.now(), agentId: 'opencode', localId: `opencode:child-tool:${key}`,
            body: phase === 'call'
              ? { type: 'tool-call', callId: tool.callID, name: tool.tool, input: toolInput, sidechainId: childSessionId }
              : { type: 'tool-result', callId: tool.callID, output: tool.state.output ?? {}, sidechainId: childSessionId,
                ...(tool.state.status === 'completed' ? {} : { isError: true }) },
            meta: { importedFrom: 'acp-sidechain', remoteSessionId: childSessionId, sidechainId: childSessionId },
          });
        }
        return;
      }
      const projection = classifyOpenCodePartForProjection(part, { context: 'live_transcript' });
      const partId = readNonBlankOpaqueIdentifier(part?.id);
      const messageId = readNonBlankOpaqueIdentifier(part?.messageID);
      if (partId) livePartTypes.set(partId, projection.kind === 'ignored_internal' ? 'suppressed' : projection.partType);
      if (!partId || !messageId || (projection.kind !== 'transcript_text' && projection.kind !== 'reasoning_text')) return;
      childTranscriptText.record(childSessionId, { messageId, partId, partType: projection.partType, text: projection.text });
      return;
    }
    if (type === 'message.part.delta' || type.startsWith('session.next.text.') || type.startsWith('session.next.reasoning.')) {
      const partId = readNonBlankOpaqueIdentifier(properties.partID) ?? readNonBlankOpaqueIdentifier(properties.textID) ?? readNonBlankOpaqueIdentifier(properties.reasoningID);
      const messageId = readNonBlankOpaqueIdentifier(properties.messageID) ?? readNonBlankOpaqueIdentifier(properties.assistantMessageID);
      if (!partId || !messageId || livePartTypes.get(partId) === 'suppressed') return;
      const partType = normalizeString(properties.partType) || livePartTypes.get(partId)
        || (type.startsWith('session.next.reasoning.') ? 'reasoning' : type.startsWith('session.next.text.') ? 'text' : '');
      const previous = childTranscriptText.textForPart(childSessionId, partId);
      const delta = typeof properties.delta === 'string' ? properties.delta : '';
      const snapshot = typeof properties.text === 'string' ? properties.text : null;
      const projection = classifyOpenCodePartForProjection({ ...properties, type: partType, text: snapshot ?? previous + delta }, { context: 'live_transcript' });
      if (projection.kind !== 'transcript_text' && projection.kind !== 'reasoning_text') return;
      const ended = type.endsWith('.ended');
      childTranscriptText.record(childSessionId, { messageId, partId, partType, text: projection.text, ended });
      if (ended && partType === 'text') childTranscriptText.flush(childSessionId, { kind: 'text', messageId });
      return;
    }
    params.ctx.logger.debug('Unread OpenCode server event', { type });
  };

  /** The child stopped running and its record names no outcome: end it as stopped, never as a success. */
  const endNativeChildWithoutOutcome = async (childSessionId: string, info: unknown): Promise<void> => {
    params.ctx.logger.warn('opencode_child_outcome_unproven', { childSessionId });
    childTranscriptText.flush(childSessionId, { kind: 'child-end' });
    await observeProviderNativeChildSession(info, 'aborted', { outcomeMissing: true });
  };

  const observeProviderNativeChildSession = async (
    rawInfo: unknown,
    status: OpenCodeNativeChildStatus,
    options?: Readonly<{ resume?: boolean; outcomeMissing?: boolean; inventory?: boolean }>,
  ): Promise<void> => {
    const info = asRecord(rawInfo);
    const childSessionId = readNonBlankOpaqueIdentifier(info?.id);
    const parentSessionId = readNonBlankOpaqueIdentifier(info?.parentID);
    if (
      !info
      || !childSessionId
      || !parentSessionId
      || childSessionId === state.providerSessionId
      || childSessionId === parentSessionId
      || (parentSessionId !== state.providerSessionId
        && (dialect !== 'v2' || (!options?.inventory && !providerNativeChildSessions.has(parentSessionId))))
    ) return;
    const previous = providerNativeChildSessions.get(childSessionId);
    const launch = dialect === 'v2' && !previous ? findPendingNativeChildLaunch(childSessionId, parentSessionId) : undefined;
    const launchApproval = launch ? takeNativeChildLaunchApproval(launch) : previous?.launchApproval;
    if (previous && previous.status !== 'running' && !options?.resume) {
      // A quick child can end before OpenCode confirms its launch; that call still gets its result.
      if (status !== 'running') await publishBackgroundLaunchOutcome(childSessionId, previous.status);
      return;
    }
    const attentionAbortController = !previous || (options?.resume && previous.status !== 'running')
      ? new AbortController()
      : previous.attentionAbortController;
    if (status !== 'running') {
      openV1StepBySession.delete(childSessionId);
      attentionAbortController.abort('OpenCode child ended');
    }
    providerNativeChildSessions.set(childSessionId, {
      info, status, attentionAbortController,
      launchApproval: status === 'running' ? launchApproval : undefined,
    });
    if (observesNativeChildActivity && (previous?.status === 'running') !== (status === 'running')) {
      publishNativeChildActivity();
    }
    const title = normalizeString(info.title);
    const agentKind = readNonBlankOpaqueIdentifier(info?.agent);
    void params.ctx.sessions.current.subagents?.observe({
      observationId: childSessionId,
      status,
      nativeChild: {
        vendorSessionId: childSessionId,
        ...(agentKind ? { agentKind } : {}),
        ...(title ? { label: title } : {}),
        ...(params.scope.kind === 'session' ? { sidechainId: childSessionId } : {}),
      },
      detail: { parentProviderSessionId: parentSessionId },
    }, { signal: params.ctx.abort.signal }).catch(() => {
      params.ctx.logger.warn('[OpenCodeServer] Could not record native child activity', { status });
    });
    if (status !== 'running') await publishBackgroundLaunchOutcome(childSessionId, status, options?.outcomeMissing);
  };

  /** The calls that launched or wrote to a background child already completed; its child's record holds their real result. */
  const publishBackgroundLaunchOutcome = async (
    childSessionId: string,
    status: Exclude<OpenCodeNativeChildStatus, 'running'>,
    outcomeMissing = false,
  ): Promise<void> => {
    const launches = [...nativeToolParts.values()].filter((part) => (
      isOpenCodeBackgroundLaunchAcknowledgement(part) && readOpenCodeNativeChildSessionId(part) === childSessionId
      && !state.currentTurnPublishedToolResultKeys.has(readOpenCodeToolCallKey(part))
    ));
    if (launches.length === 0) return;
    const messages = await client.sessionMessages({ sessionId: childSessionId }).catch((error: unknown) => {
      params.ctx.logger.debug('[OpenCodeServer] failed to read the background child result (non-fatal)', { error });
      return [];
    });
    const error = messages.map(message => asRecord(asRecord(message)?.info)?.error).filter(value => value !== undefined).at(-1);
    const text = messages.filter(message => classifyOpenCodeMessageForProjection(message).kind === 'assistant_transcript')
      .map(readProjectedTranscriptText).filter(value => value.length > 0).at(-1);
    const output = [outcomeMissing ? 'This Agent is no longer running, and OpenCode recorded no result for it.' : '', text ?? '']
      .filter(value => value.length > 0).join('\n\n');
    for (const launch of launches) {
      const part: OpenCodeToolPart = { ...launch, state: {
        status: status === 'failed' ? 'error' : status,
        input: launch.state.input,
        output: { ...(status === 'failed' && error !== undefined ? { error } : { output }), status },
        title: launch.state.title,
      } };
      nativeToolParts.set(readOpenCodeToolCallKey(launch), part);
      await publishToolPart(part);
    }
  };

  function readBackgroundShellLaunchId(part: OpenCodeToolPart): string | null {
    if (part.tool !== 'shell' || part.state.status !== 'completed') return null;
    const metadata = asRecord(part.state.metadata);
    return metadata?.status === 'running' ? readNonBlankOpaqueIdentifier(metadata.shellID) : null;
  }

  function readHistoryBackgroundShellResult(info: Readonly<Record<string, unknown>> | null): OpenCodeV2BackgroundShellResult | null {
    return info?.synthetic === true
      ? readOpenCodeV2BackgroundShellResult(info.metadata, info.backgroundShellText, info.backgroundShellDescription)
      : null;
  }

  // Shared initial resume snapshot for recovering background commands and native children.
  let earlierLaunchesHistory: readonly unknown[] | undefined;
  const recoveredBackgroundShellResults: OpenCodeBackgroundShellToolResult[] = [];
  const restartNoticeId = (shellId: string): string => `msg_happier_background_shell_${shellId}`;

  function settleBackgroundShell(
    part: OpenCodeToolPart,
    native: OpenCodeV2BackgroundShellResult | null,
    recovering = false,
  ): void {
    nativeToolParts.delete(readOpenCodeToolCallKey(part));
    const result: OpenCodeBackgroundShellToolResult = {
      kind: 'tool-result',
      toolCallId: part.callID,
      isError: native === null || native.state !== 'completed' || (native.exit !== undefined && native.exit !== 0),
      output: native ? {
        status: native.state,
        aggregated_output: native.output ?? '',
        metadata: { shellID: native.shellId, status: native.state, ...(native.exit === undefined ? {} : { exit: native.exit }) },
      } : { errorCode: 'opencode_background_shell_restarted' },
    };
    if (recovering) recoveredBackgroundShellResults.push(result);
    else publishRuntimeEvent({ ...result, ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: Date.now() });
  }

  function observeBackgroundShellResult(result: OpenCodeV2BackgroundShellResult | null): boolean {
    if (!result) return false;
    for (const part of nativeToolParts.values()) {
      if (part.sessionID !== state.providerSessionId || readBackgroundShellLaunchId(part) !== result.shellId) continue;
      settleBackgroundShell(part, result);
      return true;
    }
    return false;
  }

  const recoverBackgroundShells = async (sessionId: string): Promise<void> => {
    const shells = client.v2BackgroundShells;
    if (!shells) return;
    const snapshot = params.readManagedServiceSnapshot?.();
    const startedAtMs = params.scope.kind === 'session' && snapshot?.mode === 'spawn' ? snapshot.startedAtMs : null;

    const history = await client.sessionMessages({ sessionId, directory: params.directory });
    if (state.disposed || state.providerSessionId !== sessionId) return;
    earlierLaunchesHistory = history;
    const notices = new Set<string>();
    const earlierShells = new Map<string, { part: OpenCodeToolPart; createdAtMs: number }>();
    const settleNative = (result: OpenCodeV2BackgroundShellResult | null): void => {
      if (!result) return;
      const launch = earlierShells.get(result.shellId);
      if (!launch) return;
      earlierShells.delete(result.shellId);
      settleBackgroundShell(launch.part, result, true);
    };
    for (const message of history) {
      const { info, createdAtMs } = classifyOpenCodeMessageForProjection(message);
      if (info?.synthetic === true && typeof info.id === 'string') notices.add(info.id);
      settleNative(readHistoryBackgroundShellResult(info));
      const parts = asRecord(message)?.parts;
      for (const rawPart of Array.isArray(parts) ? parts : []) {
        const part = readOpenCodeToolPart(rawPart);
        if (!part || part.sessionID !== sessionId) continue;
        const shellId = readBackgroundShellLaunchId(part);
        if (!shellId) continue;
        state.publishedLaunchAcknowledgementKeys.add(readOpenCodeToolCallKey(part));
        earlierShells.set(shellId, { part, createdAtMs });
      }
    }

    const missing: [string, OpenCodeToolPart][] = [];
    for (const [shellId, { part, createdAtMs }] of earlierShells) {
      if (state.disposed || state.providerSessionId !== sessionId) return;
      nativeToolParts.set(readOpenCodeToolCallKey(part), part);
      // Only a replaced managed Session service can prove a command was lost.
      if (!startedAtMs || createdAtMs <= 0 || createdAtMs >= startedAtMs) continue;
      if (notices.has(restartNoticeId(shellId))) {
        settleBackgroundShell(part, null, true);
      } else if (await shells.isMissing(shellId)) {
        missing.push([shellId, part]);
      }
    }
    if (!missing.length || state.disposed || state.providerSessionId !== sessionId) return;
    // OpenCode admits the native result before releasing a settled shell.
    const inbox = await shells.readInbox(sessionId);
    if (state.disposed || state.providerSessionId !== sessionId) return;
    for (const rawItem of inbox) {
      const item = asRecord(rawItem);
      if (item?.type === 'synthetic' && typeof item.id === 'string') notices.add(item.id);
      settleNative(readOpenCodeV2BackgroundShellInboxResult(rawItem));
    }
    for (const [shellId, part] of missing) {
      if (state.disposed || state.providerSessionId !== sessionId) return;
      if (!earlierShells.has(shellId)) continue;
      settleBackgroundShell(part, null, true);
      const noticeId = restartNoticeId(shellId);
      if (!notices.has(noticeId)) {
        await shells.queueRestartNotice(sessionId, noticeId).catch(error => {
          params.ctx.logger.debug('[OpenCodeServer] failed to notify model of a background shell lost on restart', { error });
        });
      }
    }
  };

  /** When this process resumed the Session, until it has read what an earlier one launched. */
  let earlierLaunchesBeforeMs: number | null = null;
  /** A resumed Session's process knows nothing of the children its predecessor launched; their calls are in the history. */
  const restoreEarlierLaunches = async (parentSessionId: string): Promise<void> => {
    const resumedAtMs = earlierLaunchesBeforeMs;
    if (resumedAtMs === null) return;
    const history = earlierLaunchesHistory ?? await client.sessionMessages({ sessionId: parentSessionId });
    if (state.disposed || state.providerSessionId !== parentSessionId) return;
    earlierLaunchesBeforeMs = null;
    earlierLaunchesHistory = undefined;
    // The message that resumed the Session can already be here: its turn is this process's own.
    const messages = history.filter(message => classifyOpenCodeMessageForProjection(message).createdAtMs < resumedAtMs);
    const lastTurnStart = messages.map(message => classifyOpenCodeMessageForProjection(message).kind).lastIndexOf('user_transcript');
    for (const [index, message] of messages.entries()) {
      const parts = asRecord(message)?.parts;
      for (const rawPart of Array.isArray(parts) ? parts : []) {
        const part = readOpenCodeToolPart(rawPart);
        const childSessionId = part && readOpenCodeNativeChildSessionId(part);
        if (!part?.nativeChildLaunch || !childSessionId) continue;
        const key = readOpenCodeToolCallKey(part);
        const isAcknowledgement = isOpenCodeBackgroundLaunchAcknowledgement(part);
        // Only the last turn can hold a foreground call that its process left unanswered.
        if (nativeToolParts.has(key) || (!isAcknowledgement && index < lastTurnStart)) continue;
        state.publishedToolCalls.set(key, childSessionId);
        if (!isAcknowledgement && isTerminalOpenCodeToolPartStatus(part.state.status)) {
          nativeToolParts.set(key, part);
          await publishToolPart(part);
          continue;
        }
        // The turn that waited for a foreground call is gone, so only the child can answer it, as for a background one.
        state.publishedLaunchAcknowledgementKeys.add(key);
        nativeToolParts.set(key, isAcknowledgement ? part : { ...part, state: { ...part.state, status: 'completed',
          metadata: { ...asRecord(part.state.metadata), background: true } } });
        if (!providerNativeChildSessions.has(childSessionId)) {
          providerNativeChildSessions.set(childSessionId, { info: { id: childSessionId, parentID: parentSessionId },
            status: 'running', attentionAbortController: new AbortController(), launchApproval: undefined });
        }
      }
    }
  };

  /** V1 has no inventory of children: ask for each one this Session still shows as running. */
  const readRunningNativeChildren = async (children: typeof providerNativeChildSessions) => (await Promise.all(
    [...children].filter(([, child]) => child.status === 'running').map(async ([childSessionId, child]) => {
      try {
        const activity = readStatusType(await client.sessionStatus({ sessionId: childSessionId }));
        return [{ info: child.info, status: activity === 'busy' || activity === 'retry'
          ? 'running' as const
          : readOpenCodeNativeChildOutcome(await client.sessionMessages({ sessionId: childSessionId }), dialect) }];
      } catch (error) {
        // One child that can't be read must not keep the others on "running".
        params.ctx.logger.warn('opencode_child_read_failed', { childSessionId });
        params.ctx.logger.debug('[OpenCodeServer] child Session read failed (non-fatal)', { error });
        return [];
      }
    }),
  )).flat();

  const refreshProviderNativeChildSessions = async (
    expectedChildSessionId?: string,
    expectedStatus?: 'running' | 'completed' | 'failed' | 'aborted',
    launchParentSessionId?: string,
  ): Promise<void> => {
    const parentSessionId = state.providerSessionId;
    if (!parentSessionId) return;
    if (!expectedChildSessionId) await restoreEarlierLaunches(parentSessionId);
    const requestedChild = expectedChildSessionId ? providerNativeChildSessions.get(expectedChildSessionId) : undefined;
    const reconnectChildren = expectedChildSessionId ? undefined : new Map(providerNativeChildSessions);
    const inventory = await client.sessionChildInventory({
      parentSessionId: launchParentSessionId ?? parentSessionId,
      ...(expectedChildSessionId ? { childSessionId: expectedChildSessionId }
        : observesNativeChildActivity ? { previouslyRunningChildren: readRunningBackgroundChildren() } : {}),
    }) ?? (reconnectChildren ? await readRunningNativeChildren(reconnectChildren) : null);
    if (!inventory) return;
    for (const child of inventory) {
      if (state.disposed || state.providerSessionId !== parentSessionId) return;
      const childSessionId = readNonBlankOpaqueIdentifier(asRecord(child.info)?.id);
      if (!childSessionId || (expectedChildSessionId && childSessionId !== expectedChildSessionId)) continue;
      const previousChild = expectedChildSessionId ? requestedChild : reconnectChildren?.get(childSessionId);
      if (providerNativeChildSessions.get(childSessionId) !== previousChild) continue;
      const status = child.status ?? expectedStatus;
      if (status) {
        if (status !== 'running') childTranscriptText.flush(childSessionId, { kind: 'child-end' });
        // The inventory has already followed provider parent IDs to this conversation.
        await observeProviderNativeChildSession(child.info, status, {
          inventory: true,
          resume: dialect === 'v2' && reconnectChildren !== undefined && child.status === 'running',
        });
      } else if (reconnectChildren && previousChild?.status === 'running') await endNativeChildWithoutOutcome(childSessionId, child.info);
      else params.ctx.logger.warn('opencode_child_outcome_unproven', { childSessionId });
    }
  };

  /** The newest launch of a child decides who answers for it, also while the child itself is still unknown. */
  const retireNativeChildLaunches = (childSessionId: string): void => {
    for (const part of [...nativeToolParts.values()]) {
      if (!part.pendingChildLaunch || readOpenCodeNativeChildSessionId(part) !== childSessionId) continue;
      takeNativeChildLaunchApproval(part)?.abortController.abort('OpenCode child launched again');
    }
  };

  const recordNativeChildLaunch = async (part: OpenCodeToolPart): Promise<void> => {
    const key = readOpenCodeToolCallKey(part);
    const previous = nativeToolParts.get(key);
    const childSessionId = readOpenCodeNativeChildSessionId(part);
    if (!childSessionId) {
      nativeToolParts.set(key, part);
      return;
    }
    const child = providerNativeChildSessions.get(childSessionId);
    const newLaunch = !previous || previous.messageID !== part.messageID
      || readOpenCodeNativeChildSessionId(previous) !== childSessionId;
    const turnId = state.activeTurnId;
    const step = state.currentV2PromptStep;
    // V2 names the launch assistant in the tool frame and the admitted user message in the inbox delivery.
    const requestDecision = dialect === 'v2' && newLaunch && turnId && pendingCancellation?.turnId !== turnId
      && part.sessionID === state.providerSessionId
      && step && step.inboxId === state.currentTurnProviderUserMessageId && step.assistantMessageId === part.messageID
      ? params.ctx.sessions.current.permissions.bindNativeChildApproval?.(turnId)
      : undefined;
    // A helper started by another helper belongs to the turn that started the first one.
    const parentApproval = part.sessionID === state.providerSessionId
      ? undefined : providerNativeChildSessions.get(part.sessionID)?.launchApproval;
    const launchedBy = requestDecision && turnId ? { turnId, requestDecision }
      : parentApproval && !parentApproval.abortController.signal.aborted ? parentApproval : undefined;
    const pendingChildLaunch = dialect === 'v2' && newLaunch
      ? { approval: launchedBy && { ...launchedBy, abortController: new AbortController() } }
      : previous?.pendingChildLaunch;
    if (newLaunch) retireNativeChildLaunches(childSessionId);
    const trackedPart = { ...part, pendingChildLaunch };
    nativeToolParts.set(key, trackedPart);
    if (child && pendingChildLaunch) {
      const launchApproval = takeNativeChildLaunchApproval(trackedPart);
      child.launchApproval?.abortController.abort('OpenCode child launched again');
      providerNativeChildSessions.set(childSessionId, { ...child, launchApproval });
    } else if (child && (newLaunch || previous?.state.status !== part.state.status)) {
      // Changing the launch state invalidates an older inventory read.
      providerNativeChildSessions.set(childSessionId, { ...child });
    }
    await refreshProviderNativeChildSessions(childSessionId, projectOpenCodeNativeChildStatus(part), part.sessionID)
      .catch((error: unknown) => {
        params.ctx.logger.debug('[OpenCodeServer] failed to refresh provider-native child session after tool update (non-fatal)', { error });
      });
    if (observesNativeChildActivity && !state.disposed && readRunningBackgroundChild(part)) publishNativeChildActivity();
  };

  const abortNativeChildLaunches = (turnId: string): void => {
    for (const { launchApproval } of providerNativeChildSessions.values()) {
      if (launchApproval?.turnId === turnId) launchApproval.abortController.abort('OpenCode launching turn cancelled');
    }
    for (const { pendingChildLaunch } of nativeToolParts.values()) {
      const approval = pendingChildLaunch?.approval;
      if (approval?.turnId === turnId) approval.abortController.abort('OpenCode launching turn cancelled');
    }
  };

  const retractAssistantText = (sessionId: string, messageId: string, turnId: string): void => {
    publishRuntimeEvent({
      kind: 'transcript-message-retracted', ...projectOpenCodeRuntimeScope(params.scope),
      emittedAtMs: Date.now(), turnId, messageIds: [transcriptPublicationId(sessionId, messageId)],
    });
  };

  const handleProviderEvent = async (event: unknown, initialConnection = false): Promise<void> => {
    const { type, properties, directory: eventDirectory, sessionId: eventSessionId } = readProviderEvent(event);
    if (!type || (eventDirectory && eventDirectory !== params.directory)) return;

    if (type === 'permission.replied' || type === 'question.replied' || type === 'question.rejected') {
      const requestId = readNonBlankOpaqueIdentifier(properties.requestID);
      if (eventSessionId && requestId) presentedNativeRequests.get(`${eventSessionId}:${requestId}`)?.(properties.reply);
      return;
    }

    if (type.startsWith('session.next.tool.')) {
      if (!eventSessionId || !ownsNativeSession(eventSessionId)) return;
      const callID = readNonBlankOpaqueIdentifier(properties.id);
      if (!callID) return;
      const key = readOpenCodeToolCallKey({ sessionID: eventSessionId, callID });
      const previous = nativeToolParts.get(key);
      const content = Array.isArray(properties.content) ? properties.content : [];
      const output = type.endsWith('.success')
        ? content.flatMap((rawPart) => {
          const part = asRecord(rawPart);
          return part?.type === 'text' && typeof part.text === 'string' ? [part.text] : [];
        }).join('\n')
        : type.endsWith('.failed') ? { error: properties.error } : previous?.state.output;
      const part = readOpenCodeToolPart({
        type: 'tool', sessionID: eventSessionId, callID,
        messageID: properties.assistantMessageID ?? previous?.messageID,
        tool: properties.name ?? previous?.tool,
        state: {
          status: type.endsWith('.success') ? 'completed' : type.endsWith('.failed') ? 'error' : 'running',
          input: properties.input ?? previous?.state.input,
          output,
          metadata: { ...asRecord(previous?.state.metadata), ...asRecord(properties.metadata) },
        },
      });
      if (!part) return;
      const inputFrame = type.endsWith('.input.started') || type.endsWith('.input.delta') || type.endsWith('.input.ended');
      if (inputFrame || (!part.nativeChildLaunch && !readBackgroundShellLaunchId(part))) {
        nativeToolParts.set(key, { ...part, ...(previous?.pendingChildLaunch && previous.messageID === part.messageID
          ? { pendingChildLaunch: previous.pendingChildLaunch } : {}) });
      }
      if (inputFrame) return;
      await handleProviderEvent({ payload: { type: 'message.part.updated', properties: { part: { type: 'tool', ...part } } } });
      return;
    }

    if (eventSessionId && (type === 'session.next.step.ended' || type === 'session.next.step.failed'
      || type === 'session.next.compaction.ended')) await refreshSettledNativeAccounting(eventSessionId);

    if (type === 'session.created') {
      await observeProviderNativeChildSession(properties.info, 'running');
      return;
    }
    if (type === 'permission.asked') {
      await handlePermissionAsked(properties);
      return;
    }
    if (eventSessionId && state.providerSessionId && eventSessionId !== state.providerSessionId) {
      await handleProviderNativeChildEvent(type, properties, eventSessionId);
      return;
    }

    if (type === 'session.inbox.enqueued' && dialect === 'v2' && eventSessionId === state.providerSessionId) {
      const observedCompletion = observeBackgroundShellResult(readOpenCodeV2BackgroundShellInboxResult(properties.item));
      pendingV2WakeInboxId = observedCompletion && params.scope.kind === 'session'
        ? readNonBlankOpaqueIdentifier(properties.inboxID) : null;
      return;
    }
    if (type === 'session.inbox.delivered' && eventSessionId && eventSessionId === state.providerSessionId) {
      const messageId = readNonBlankOpaqueIdentifier(properties.inboxID);
      if (dialect === 'v2') {
        state.currentV2PromptStep = messageId ? { inboxId: messageId, assistantMessageId: null } : null;
        if (state.turnInFlight || messageId !== pendingV2WakeInboxId) pendingV2WakeInboxId = null;
      }
      if (messageId) await projectDeliveredUserMessageBestEffort(eventSessionId, messageId);
      return;
    }

    // V1 commits the user and its parts before entering the long prompt loop.
    // The live event is a wake to read that committed identity, never an ack by itself.
    if (eventSessionId === state.providerSessionId && pendingPromptAcceptance?.kind === 'awaiting_response'
      && (type === 'message.updated' || type === 'message.part.updated' || type === 'message.part.created')) {
      await pendingPromptAcceptance.observe();
    }

    if (type.startsWith('session.next.')) {
      if (type === 'session.next.retried') {
        if (!eventSessionId || eventSessionId !== state.providerSessionId) return;
        const messageId = readNonBlankOpaqueIdentifier(properties.assistantMessageID);
        if (dialect === 'v2' && messageId && state.activeTurnId && state.turnInFlight && state.currentTurnObservedMessageIds.has(messageId)) {
          const providerMessageKey = buildOpenCodeProviderSessionMessageKey(eventSessionId, messageId);
          if (liveMessagesWithText.has(messageId) || state.currentTurnPublishedAssistantMessageIds.has(providerMessageKey)) {
            // The failed row stays in provider history even after its live text is retracted.
            state.emittedAssistantMessageIds.add(providerMessageKey);
            retractAssistantText(eventSessionId, messageId, state.activeTurnId);
          }
        }
        const retryStatus = asRecord(properties.status);
        await maybeFailOnOpenCodeRetryStatus({
          readTurnProviderId: () => readTurnProviderId(messageId),
          publishRuntimeEvent,
          status: retryStatus,
          state,
          scope: params.scope,
          stopNativeRetry,
        });
        retryProgress.observeRetry(retryStatus ?? undefined);
        return;
      }
      const messageId = readNonBlankOpaqueIdentifier(properties.messageID)
        ?? readNonBlankOpaqueIdentifier(properties.assistantMessageID)
        ?? '';
      if (type === 'session.next.step.started' && eventSessionId === state.providerSessionId && state.currentV2PromptStep) {
        state.currentV2PromptStep.assistantMessageId = messageId || null;
      }
      observeCurrentTurnMessageId(messageId);
      if (messageId && (type.startsWith('session.next.text.') || type.startsWith('session.next.reasoning.'))) {
        if (!liveMessageProjectionById.has(messageId)) liveMessageProjectionById.set(messageId, 'assistant');
        if (liveMessageProjectionById.get(messageId) === 'assistant' && !state.turnInFlight) await beginProviderTurnIfNeeded();
      }
      if (
        type === 'session.next.compaction.started'
        || type === 'session.next.compaction.ended'
      ) {
        if (!eventSessionId || eventSessionId !== state.providerSessionId) return;
        const started = type === 'session.next.compaction.started';
        const error = asRecord(properties.error);
        const terminal: OpenCodeCompactionOutcome = error?.type === 'compaction.interrupted' ? { phase: 'cancelled' }
          : error ? { phase: 'failed', diagnostic: createOpenCodeCompactionDiagnostic(error) } : { phase: 'completed' };
        if (activeHostCompaction) {
          if (!started) settleHostCompaction(terminal);
          return;
        }
        // OpenCode 2 reports this lifecycle at session scope, without a message ID.
        const compactionId = messageId || (started ? randomUUID() : activeV2Compaction?.compactionId ?? randomUUID());
        const reason = normalizeString(properties.reason).toLowerCase();
        const trigger = reason === 'auto' || reason === 'threshold' || reason === 'overflow'
          ? 'automatic'
          : 'manual';
        activeV2Compaction = started ? { compactionId, trigger } : null;
        publishRuntimeEvent({
          kind: 'context-compaction',
          ...projectOpenCodeRuntimeScope(params.scope),
          emittedAtMs: Date.now(),
          compactionId,
          trigger,
          ...(started ? { phase: 'started' as const } : terminal),
        });
      }
      return;
    }

    if (type === 'todo.updated') {
      await publishNativeTodosWorkState().catch((error: unknown) => {
        params.ctx.logger.debug('[OpenCodeServer] failed to publish todo work-state update', { error });
      });
      return;
    }

    if (type === 'server.connected') {
      state.currentV2PromptStep = null;
      pendingV2WakeInboxId = null;
      markServerConnected();
      if (pendingPromptAcceptance?.kind === 'awaiting_response') await pendingPromptAcceptance.observe();
      // The first V1 stream follows openSession's inventory read. Reconnects
      // still refresh since a provider update could have fallen in the gap.
      if (dialect !== 'v1' || !initialConnection || modelCatalog.models === null) await refreshModelCatalog();
      await refreshModeCatalog();
      await refreshNativeSelection();
      await refreshCommandCatalog().catch((error: unknown) => params.ctx.logger.warn('opencode_command_catalog_read_failed', { error }));
      try {
        await refreshProviderNativeChildSessions();
        publishNativeChildActivity(projectNativeChildActivity());
      } catch (error) {
        params.ctx.logger.debug('[OpenCodeServer] failed to refresh provider-native child sessions (non-fatal)', { error });
      }
      await refreshAuthoritativeRequestInventories();
      // Lane H/S2: catch up on externally-authored (e.g. TUI) turns when no Happier turn is active.
      // Self-gates on `turnInFlight`, so it is a no-op during an active turn (live path owns it).
      await projectExternalSessionMessagesBestEffort();
      // The stream replays nothing, so an end that fell into the gap is read once here. A Run has no poll of its own.
      await operations.waitForTurnCompletion();
      return;
    }
    if (type === 'provider.updated' || type === 'model.updated') {
      await refreshModelCatalog();
      return;
    }
    if (type === 'agent.updated') {
      await refreshModeCatalog();
      return;
    }
    if (type === 'session.updated') {
      await refreshNativeSelection();
      return;
    }
    if (params.dialect === 'v2' && eventSessionId && eventSessionId === state.providerSessionId) {
      if (type === openCodeV2SelectionEvents.agent) {
        observeNativeMode(readNonBlankOpaqueIdentifier(properties.agent));
        return;
      }
      if (type === openCodeV2SelectionEvents.model) {
        const model = readOpenCodeV2ModelRef(properties.model);
        if (followsNativeSelection && model) observeNativeSelection(model, true);
        return;
      }
    }

    if (type === 'session.error') {
      // An OpenCode V1 abort can arrive after the next prompt. Only an abort in the
      // current assistant's history or prompt response can settle that turn.
      if (state.turnInFlight && eventSessionId === state.providerSessionId
        && (dialect !== 'v1' || !isOpenCodeNativeAbortError(properties.error))) {
        currentTurnSessionError = { error: properties.error };
      }
      return;
    }

    if (type === 'question.asked') {
      await handleQuestionAsked(properties);
      return;
    }

    if (type === 'session.status') {
      if (dialect === 'v1' && eventSessionId && eventSessionId === state.providerSessionId
        && readStatusType(properties.status) === 'retry') {
        const messageId = takeOpenV1Step(eventSessionId);
        if (messageId && state.activeTurnId && state.turnInFlight && state.currentTurnObservedMessageIds.has(messageId)) {
          const providerMessageKey = buildOpenCodeProviderSessionMessageKey(eventSessionId, messageId);
          const hadLiveText = liveMessagesWithText.delete(messageId);
          const hadCommittedText = state.currentTurnPublishedAssistantMessageIds.delete(providerMessageKey);
          if (hadLiveText || hadCommittedText) {
            retractAssistantText(eventSessionId, messageId, state.activeTurnId);
            // V1 retries the step on the same native message; only the App row changes identity.
            v1RetryPublications.set(messageId, (v1RetryPublications.get(messageId) ?? 0) + 1);
            state.emittedAssistantMessageIds.delete(providerMessageKey);
          }
        }
      }
      // V1 persists every user part before reporting busy. The earlier message.updated
      // announces the identity, but the row may still be missing its later parts.
      if (eventSessionId && eventSessionId === state.providerSessionId && readStatusType(properties.status) === 'busy') {
        for (const messageId of pendingV1NativeUserMessageIds) {
          pendingV1NativeUserMessageIds.delete(messageId);
          await projectDeliveredUserMessageBestEffort(eventSessionId, messageId);
        }
      }
      await handleStatus(
        asRecord(properties.status) ?? properties.status,
        { observePromptAcceptance: eventSessionId === state.providerSessionId, forceHistoryRefresh: true,
          allowRetryProgress: eventSessionId === state.providerSessionId },
      );
      return;
    }

    if (type === 'session.idle') {
      if (eventSessionId) openV1StepBySession.delete(eventSessionId);
      if (eventSessionId === state.providerSessionId) state.currentV2PromptStep = null;
      await handleStatus({ type: 'idle' }, {
        observePromptAcceptance: eventSessionId === state.providerSessionId,
        forceHistoryRefresh: true,
        ...(properties.executionOutcome === 'failed' && eventSessionId === state.providerSessionId
          ? { executionFailure: { error: properties.error } } : {}),
      });
      return;
    }

    if (type === 'message.part.updated' || type === 'message.part.created') {
      const rawPart = asRecord(properties.part);
      if (dialect === 'v1' && eventSessionId && eventSessionId === state.providerSessionId) observeV1Step(eventSessionId, rawPart);
      const partId = readNonBlankOpaqueIdentifier(rawPart?.id);
      if (partId) livePartTypes.set(partId, normalizeString(rawPart?.type));
      const messageId = readNonBlankOpaqueIdentifier(rawPart?.messageID) ?? '';
      const textProjection = classifyOpenCodePartForProjection(rawPart, { context: 'live_transcript' });
      if (partId && textProjection.kind === 'ignored_internal') livePartTypes.set(partId, 'suppressed');
      if (partId && liveMessageProjectionById.get(messageId) === 'assistant' && state.turnInFlight
        && (textProjection.kind === 'transcript_text' || textProjection.kind === 'reasoning_text')) {
        const previous = livePartTexts.get(partId);
        const previousText = previous?.text ?? '';
        const finished = previous?.finished === true || typeof asRecord(rawPart?.time)?.end === 'number';
        if (textProjection.text.startsWith(previousText)) {
          publishLiveText(messageId, partId, textProjection.partType, textProjection.text.slice(previousText.length),
            type, textProjection.text.length, finished);
        } else {
          params.ctx.logger.warn('opencode_live_text_snapshot_replaced', { messageId, partId });
        }
        livePartTexts.set(partId, { text: textProjection.text, finished });
      }
      observeCurrentTurnMessageId(readNonBlankOpaqueIdentifier(rawPart?.messageID) ?? '');
      const part = readOpenCodeToolPart(rawPart);
      if (!part) return;
      const completedAtMs = asRecord(asRecord(rawPart?.state)?.time)?.end;
      if (state.turnInFlight && !part.nativeChildLaunch && part.sessionID === state.providerSessionId
        && currentTurnCacheMessageIds.has(messageId) && isTerminalOpenCodeToolPartStatus(part.state.status)
        && typeof completedAtMs === 'number' && Number.isFinite(completedAtMs) && completedAtMs >= 0) {
        lastNonModelItemCompletedAtMs = completedAtMs;
      }
      if (part.nativeChildLaunch) await recordNativeChildLaunch(part);
      else if (!isTerminalOpenCodeToolPartStatus(part.state.status)) {
        // A permission request names this call; its input is what the person approves.
        nativeToolParts.set(readOpenCodeToolCallKey(part), part);
      }
      if (!state.turnInFlight && !part.nativeChildLaunch) return;
      if (state.turnInFlight) {
        foregroundToolTracker.observeToolPart({ part });
        observeCurrentTurnToolPart(part);
      }
      await publishToolPart(part);
      return;
    }

    if (type === 'message.updated') {
      const info = asRecord(properties.info);
      publishPaidUsage(info);
      const messageId = readNonBlankOpaqueIdentifier(info?.id) ?? '';
      const messageProjection = classifyOpenCodeMessageForProjection({ info });
      const followsNativeTurn = !state.turnInFlight || state.activeTurnId === nativeCommandTurnId;
      if (dialect === 'v1' && followsNativeTurn && eventSessionId === state.providerSessionId
        && messageId && messageProjection.kind === 'user_transcript') {
        pendingV1NativeUserMessageIds.add(messageId);
      }
      observeNativeModel(info);
      if (messageId && messageProjection.kind === 'assistant_transcript'
        && (!asRecord(info?.time)?.completed || liveMessageProjectionById.get(messageId) === 'assistant'
          || (state.currentTurnProviderUserMessageId !== null
            && readNonBlankOpaqueIdentifier(info?.parentID) === state.currentTurnProviderUserMessageId))) {
        liveMessageProjectionById.set(messageId, 'assistant');
      } else if (messageId && messageProjection.kind !== 'unknown') {
        liveMessageProjectionById.set(messageId, 'suppressed');
      }
      observeCurrentTurnMessageId(messageId);
      if (messageId && info?.summary === true && normalizeString(info.role) === 'assistant') {
        const phase = observedV1CompactionPhases.get(messageId);
        if (phase === 'terminal') return;
        const error = info.error;
        const terminal: OpenCodeCompactionOutcome | null = asRecord(error)?.name === 'MessageAbortedError' ? { phase: 'cancelled' }
          : error != null ? { phase: 'failed', diagnostic: createOpenCodeCompactionDiagnostic(error) }
          : asRecord(info.time)?.completed ? { phase: 'completed' } : null;
        if (activeHostCompaction && !phase) {
          // V1 HTTP 200 confirms admission. The summary assistant carries the result.
          if (terminal) {
            observedV1CompactionPhases.set(messageId, 'terminal');
            settleHostCompaction(terminal);
          }
          return;
        }
        const emittedAtMs = Date.now();
        if (!phase) {
          observedV1CompactionPhases.set(messageId, 'started');
          publishRuntimeEvent({
            kind: 'context-compaction',
            ...projectOpenCodeRuntimeScope(params.scope),
            emittedAtMs,
            compactionId: messageId,
            phase: 'started',
            trigger: 'automatic',
          });
        }
        if (terminal) {
          observedV1CompactionPhases.set(messageId, 'terminal');
          publishRuntimeEvent({
            kind: 'context-compaction',
            ...projectOpenCodeRuntimeScope(params.scope),
            emittedAtMs,
            compactionId: messageId,
            trigger: 'automatic',
            ...terminal,
          });
        }
      }
      if (state.turnInFlight) await settleObservedIdleAfterPromptAcceptance();
      return;
    }

    if (type === 'message.part.delta') {
      const messageId = readNonBlankOpaqueIdentifier(properties.messageID) ?? '';
      const partId = readNonBlankOpaqueIdentifier(properties.partID) ?? '';
      const nativePartType = normalizeString(properties.partType);
      if (livePartTypes.get(partId) === 'suppressed') return;
      const partType = nativePartType || livePartTypes.get(partId);
      if ((nativePartType === 'text' || nativePartType === 'reasoning') && !liveMessageProjectionById.has(messageId)) {
        liveMessageProjectionById.set(messageId, 'assistant');
      }
      if (!messageId || liveMessageProjectionById.get(messageId) !== 'assistant' || (partType !== 'text' && partType !== 'reasoning')) return;
      const text = typeof properties.delta === 'string' ? properties.delta : '';
      const previous = livePartTexts.get(partId);
      if (previous?.finished) {
        // The native final snapshot has already published the full part. A
        // trailing delta for this part has no new text to publish.
        publishLiveText(messageId, partId, partType, '', type, text.length, true);
        return;
      }
      if (!state.turnInFlight) await beginProviderTurnIfNeeded();
      observeCurrentTurnMessageId(messageId);
      publishLiveText(messageId, partId, partType, text, type, text.length, false);
      if (partId) livePartTexts.set(partId, { text: (previous?.text ?? '') + text, finished: false });
      return;
    }
    params.ctx.logger.debug('Unread OpenCode server event', { type });
  };

  let authoritativeRequestInventoryRefreshInFlight: Readonly<{
    sessionId: string;
    turnId: string | null;
    completion: Promise<void>;
  }> | null = null;
  const refreshAuthoritativeRequestInventories = async (): Promise<void> => {
    const sessionId = state.providerSessionId;
    if (!sessionId) return;
    const turnId = state.activeTurnId;
    const pending = authoritativeRequestInventoryRefreshInFlight;
    if (pending?.sessionId === sessionId && pending.turnId === turnId) {
      await pending.completion;
      return;
    }
    const completion = (async () => {
      const [permissions, questions] = await Promise.allSettled([client.permissionList(), client.questionList()]);
      if (state.disposed || params.ctx.abort.signal.aborted || state.providerSessionId !== sessionId) return;
      // A request found between turns still waits when the next turn has begun.
      const foregroundIsCurrent = turnId === null || state.activeTurnId === turnId;
      // Retry an active turn's failed discovery on the existing completion loop.
      if (foregroundIsCurrent && state.activeTurnId) {
        retryTurnRequestInventory = permissions.status === 'rejected' || questions.status === 'rejected';
      }
      for (const { name, result, handle } of [
        { name: 'permission', result: permissions, handle: handlePermissionAsked },
        { name: 'question', result: questions, handle: handleQuestionAsked },
      ]) {
        if (result.status === 'rejected') {
          params.ctx.logger.debug(`[OpenCodeServer] active ${name} inventory refresh failed (non-fatal)`, {
            error: result.reason,
          });
          continue;
        }
        for (const rawRequest of result.value) {
          const request = asRecord(rawRequest);
          if (!request) continue;
          // Child requests keep the authority of their own live native session.
          if (!foregroundIsCurrent && (readEventSessionId(request) || sessionId) === sessionId) continue;
          void handle(request).catch((error: unknown) => {
            params.ctx.logger.debug(`[OpenCodeServer] active ${name} handling failed (non-fatal)`, { error });
          });
        }
      }
    })();
    const refresh = { sessionId, turnId, completion };
    authoritativeRequestInventoryRefreshInFlight = refresh;
    try {
      await completion;
    } finally {
      if (authoritativeRequestInventoryRefreshInFlight === refresh) {
        authoritativeRequestInventoryRefreshInFlight = null;
      }
    }
  };

  const handleProviderObservation = async (event: unknown): Promise<void> => {
    const { type, properties, sessionId: eventSessionId } = readProviderEvent(event);
    if (!type) return;
    if (eventSessionId && state.providerSessionId && eventSessionId !== state.providerSessionId) return;

    if (type === 'message.updated') {
      const info = asRecord(properties.info);
      const messageId = readNonBlankOpaqueIdentifier(info?.id) ?? '';
      if (!state.turnInFlight) {
        if (
          state.providerSessionId
          && readNonBlankOpaqueIdentifier(info?.sessionID) === state.providerSessionId
        ) {
          // Replayable events are content-free invalidations outside a Happier turn. The
          // authoritative message inventory remains the sole transcript owner.
          await projectExternalSessionMessagesBestEffort();
        }
        return;
      }
      if (
        !messageId
        || normalizeString(info?.role) !== 'assistant'
        || readNonBlankOpaqueIdentifier(info?.sessionID) !== state.providerSessionId
        || readNonBlankOpaqueIdentifier(info?.parentID) !== state.currentTurnProviderUserMessageId
      ) {
        return;
      }
      await handleProviderEvent(event);
      return;
    }

    if (type === 'message.part.updated' || type === 'message.part.created' || type === 'message.part.delta') {
      if (!state.turnInFlight || !state.providerSessionId) return;
      const part = type === 'message.part.delta' ? properties : asRecord(properties.part);
      const messageId = readNonBlankOpaqueIdentifier(part?.messageID) ?? '';
      if (
        !messageId
        || readNonBlankOpaqueIdentifier(part?.sessionID) !== state.providerSessionId
        || state.currentTurnProviderUserMessageIds.has(messageId)
        || !state.currentTurnObservedMessageIds.has(messageId)
      ) {
        return;
      }
      await handleProviderEvent(event);
      return;
    }

    if (type === 'todo.updated') {
      await publishNativeTodosWorkState().catch((error: unknown) => {
        params.ctx.logger.debug('[OpenCodeServer] failed to refresh todos after provider observation', { error });
      });
      return;
    }

    if (type === 'permission.asked' || type === 'question.asked') {
      await refreshAuthoritativeRequestInventories();
    }
  };

  const readTurnProviderId = async (retryAssistantMessageId?: string | null): Promise<string | null> => {
    const { providerSessionId: sessionId, currentTurnProviderUserMessageId } = state;
    // V2 records the model on the assistant named by the retry. V1's user row
    // records the model and its retry status has no assistant message ID.
    const messageId = dialect === 'v2' ? retryAssistantMessageId : currentTurnProviderUserMessageId;
    if (!sessionId || !messageId) return null;
    const message = await client.sessionMessage({
      directory: params.directory, sessionId, messageId, signal: params.ctx.abort.signal,
    }).catch(() => null);
    const info = asRecord(asRecord(message)?.info);
    if (info?.id !== messageId || info.sessionID !== sessionId) return null;
    const providerId = dialect === 'v2' && info.role === 'assistant' ? info.providerID
      : dialect === 'v1' && info.role === 'user' ? asRecord(info.model)?.providerID
        : null;
    return readNonBlankOpaqueIdentifier(providerId);
  };

  const stopNativeRetry = async (): Promise<void> => {
    if (!state.providerSessionId) return;
    await client.sessionAbort({ sessionId: state.providerSessionId }).catch((error: unknown) => {
      params.ctx.logger.debug('[OpenCodeServer] session abort failed while stopping a native retry', {
        error,
      });
    });
  };

  let activeInventorySettlement: Readonly<{
    hostTurnId: string;
    observedStatus: ProviderStatusObservation | null;
    forceHistoryRefresh: boolean;
    checksExecutionFailure: boolean;
    abortController: AbortController;
    completion: Promise<void>;
  }> | null = null;

  const settleCurrentTurnFromAuthoritativeInventory = async (
    status: unknown,
    forceHistoryRefresh: boolean,
    executionFailure?: Readonly<{ error: unknown }>,
  ): Promise<void> => {
    const hostTurnId = state.activeTurnId;
    if (!hostTurnId || !ownsActiveHostTurn(hostTurnId)) return;
    const observedStatus = providerStatus;
    const pending = activeInventorySettlement;
    if (pending?.hostTurnId === hostTurnId && pending.observedStatus === observedStatus
      && (!forceHistoryRefresh || pending.forceHistoryRefresh)
      && (!executionFailure || pending.checksExecutionFailure)) {
      return await pending.completion;
    }
    // A provider completion can replace a pending poll. They share the same
    // settlement owner, but a slower observation cannot block stronger evidence.
    const ownsHistoryRead = () => activeInventorySettlement === settlement && ownsActiveHostTurn(hostTurnId)
      && (providerStatus === observedStatus || executionFailure !== undefined);
    const abortController = new AbortController();
    const reconcile = async (): Promise<void> => {
      if (!ownsHistoryRead()) return;
      const historyProjection = await reconcileExactCurrentTurnTerminalAssistantFromAuthoritativeInventoryBestEffort(
        ownsHistoryRead,
        forceHistoryRefresh,
        abortController.signal,
        executionFailure,
      );
      if (!ownsHistoryRead()) return;
      if (await settleCurrentTurnForProjectedAssistantError(historyProjection)) return;
      if (!ownsActiveHostTurn(hostTurnId) || providerStatus !== observedStatus
        || (executionFailure && !historyProjection.executionSucceeded)) return;
      await completeTurnIfReady(status, historyProjection);
    };
    const settlement = {
      hostTurnId,
      observedStatus,
      forceHistoryRefresh,
      checksExecutionFailure: executionFailure !== undefined,
      abortController,
      completion: Promise.resolve().then(reconcile),
    };
    activeInventorySettlement = settlement;
    pending?.abortController.abort();
    try {
      await settlement.completion;
    } finally {
      if (activeInventorySettlement === settlement) activeInventorySettlement = null;
    }
  };

  const settleObservedIdleAfterPromptAcceptance = async (): Promise<void> => {
    if (providerStatus?.settleAfterPromptAcceptance) {
      await settleCurrentTurnFromAuthoritativeInventory({ type: 'idle' }, true);
    }
  };

  const handleStatus = async (
    status: unknown,
    options: Readonly<{
      observePromptAcceptance?: boolean;
      pollReadSequence?: number;
      forceHistoryRefresh?: boolean;
      allowRetryProgress?: boolean;
      executionFailure?: Readonly<{ error: unknown }>;
    }> = {},
  ): Promise<void> => {
    if (activeHostCompaction && !state.turnInFlight) return;
    const isPoll = options.pollReadSequence !== undefined;
    const observationSequence = options.pollReadSequence ?? ++nextStatusObservationSequence;
    if (observationSequence < acceptedStatusObservationSequence) return;
    acceptedStatusObservationSequence = observationSequence;
    const hostTurnId = state.activeTurnId;
    const statusType = readStatusType(status);
    if (statusType === 'busy') {
      providerStatus = { type: 'busy' };
    } else if (statusType === 'idle' && (providerStatus?.type !== 'idle'
      || (options.executionFailure && !providerStatus.failedExecution))) {
      providerStatus = {
        type: 'idle',
        idleAtMs: providerStatus?.idleAtMs ?? Date.now(),
        ...(options.executionFailure ? { failedExecution: true } : {}),
      };
    } else if (statusType === 'retry' || statusType === 'error') {
      providerStatus = { type: providerStatus?.type === 'busy' ? 'busy' : 'unknown' };
    }
    const observedStatus = providerStatus;
    const isCurrent = () => !state.disposed && state.activeTurnId === hostTurnId && providerStatus === observedStatus;
    if (options.observePromptAcceptance && pendingPromptAcceptance?.kind === 'awaiting_response') {
      await pendingPromptAcceptance.observe();
    }
    if (!isPoll) await managedServerTurnInterruptionSupervisor.observeManagedServiceSnapshot();
    // A failed execution may still be provable in this turn's durable interval after a
    // newer status. It cannot grant an older idle signal authority to complete the turn.
    if (!isCurrent()) {
      if (options.executionFailure && ownsActiveHostTurn(hostTurnId)) {
        await settleCurrentTurnFromAuthoritativeInventory(status, true, options.executionFailure);
      }
      return;
    }
    await maybeFailOnOpenCodeRetryStatus({
      readTurnProviderId,
      publishRuntimeEvent,
      status,
      state,
      scope: params.scope,
      stopNativeRetry,
    });
    if (!isCurrent() || await settleCurrentTurnForProviderErrorStatus(status)) return;
    if (!isCurrent()) return;
    const isNativeCommandTurn = nativeCommandTurnId !== null && state.activeTurnId === nativeCommandTurnId;
    if (statusType === 'retry' && options.allowRetryProgress !== false && (!isPoll || dialect === 'v1' || isNativeCommandTurn)) {
      retryProgress.observeRetry(status, isPoll ? 'status-read' : 'event');
    }
    if (statusType === 'busy') {
      if (!isPoll) {
        if (!state.turnInFlight) await beginProviderTurnIfNeeded();
        retryProgress.observeProgress();
      }
      return;
    }
    if (isNativeCommandTurn) {
      if (statusType !== 'idle') return;
      if (options.executionFailure) {
        // The native callback has no authored provider user message to reconcile.
        await settleCurrentTurnForProviderSessionError(options.executionFailure.error, { reconcileInputIdentity: false });
        return;
      }
      if (nativeCommandResponsePending) return;
      await completeOpenCodeTurnIfReady({ publishRuntimeEvent, state, foregroundToolTracker, scope: params.scope,
        resetCurrentTurnObservations, status, hasLiveProviderWork: turnHasLiveForegroundWork });
      nativeCommandTurnId = null;
      await projectExternalSessionMessagesBestEffort();
      return;
    }
    // A settled OpenCode-authored turn is mirrored by the passive transcript owner.
    if (statusType === 'idle' && !state.turnInFlight) {
      await projectExternalSessionMessagesBestEffort();
      return;
    }
    if (statusType === 'idle' || isPoll) {
      if (!isPoll && observedStatus?.type === 'idle') {
        observedStatus.settleAfterPromptAcceptance = true;
      }
      await settleCurrentTurnFromAuthoritativeInventory(status, options.forceHistoryRefresh === true, options.executionFailure);
    }
  };

  const beginProviderTurnIfNeeded = async (): Promise<void> => {
    if (activeHostCompaction?.terminal) activeHostCompaction = null;
    const sessionId = state.providerSessionId;
    if (state.disposed || state.turnInFlight || activeHostCompaction || !sessionId) return;
    // OpenCode's live stream does not replay delivery. Close a missed or unreadable
    // input from the ordered history before a native frame can publish its reply.
    const history = deliveredNativePromptProjected ? null : await projectExternalSessionMessagesBestEffort();
    const inputProjected = deliveredNativePromptProjected || history !== null;
    if (state.disposed || state.turnInFlight || activeHostCompaction || state.providerSessionId !== sessionId) return;
    // Busy also follows messages typed in OpenCode. Only an observed shell completion
    // that matches history's newest user-side item proves an autonomous wake.
    let providerWake = false;
    if (pendingV2WakeInboxId && !deliveredNativePromptProjected && history) {
      for (let index = history.length - 1; index >= 0; index--) {
        const { role, messageId, info } = classifyOpenCodeMessageForProjection(history[index]);
        if (role !== 'user') continue;
        providerWake = info?.synthetic === true && messageId === pendingV2WakeInboxId;
        break;
      }
    }
    pendingV2WakeInboxId = null;
    deliveredNativePromptProjected = false;
    state.activeTurnId = randomUUID();
    state.turnInFlight = true;
    resetCurrentTurnObservations();
    nativeLiveTranscriptReady = inputProjected;
    nativeCommandTurnId = state.activeTurnId;
    nativeCommandResponsePending = false;
    managedServerTurnInterruptionSupervisor.captureTurnStartSnapshot();
    publishRuntimeEvent({ kind: 'turn-start', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: Date.now(),
      turnId: state.activeTurnId, startedBy: 'provider', ...(providerWake ? { providerWake: true as const } : {}) });
  };

  const publishLiveText = (messageId: string, partId: string, partType: string, text: string,
    frame: string, frameLength: number, finished: boolean): void => {
    if (!state.activeTurnId || !state.providerSessionId) return;
    const publicationId = partType === 'text' ? transcriptPublicationId(state.providerSessionId, messageId) : undefined;
    params.ctx.logger.debug('[OpenCodeServer] native text frame', { ...projectOpenCodeRuntimeScope(params.scope),
      providerSessionId: state.providerSessionId, turnId: state.activeTurnId, messageId, partId, partType, frame,
      frameLength, publishedLength: text.length, finished, ...(publicationId ? { publicationId } : {}),
    });
    // History can commit a Happier prompt's answer before its queued SSE deltas arrive.
    // Only native prompt recovery uses history to suppress an already replayed message.
    if (!text || !nativeLiveTranscriptReady
      || (state.activeTurnId === nativeCommandTurnId
        && state.emittedAssistantMessageIds.has(buildOpenCodeProviderSessionMessageKey(state.providerSessionId, messageId)))) return;
    if (partType === 'reasoning') {
      if (partId && lastLiveReasoningPartId && partId !== lastLiveReasoningPartId) {
        const previous = livePartTexts.get(lastLiveReasoningPartId);
        if (previous) text = readOpenCodeTranscriptPartBreak(previous.text, text) + text;
      }
      lastLiveReasoningPartId = partId || null;
    } else {
      lastLiveReasoningPartId = null;
    }
    const firstTextInPart = partType === 'text' && partId && !livePartTexts.get(partId)?.text;
    if (firstTextInPart) {
      if (liveMessagesWithText.has(messageId)) text = OPEN_CODE_TRANSCRIPT_PART_BREAK + text;
      else liveMessagesWithText.add(messageId);
    }
    publishRuntimeEvent({ kind: 'message-delta', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: Date.now(),
      turnId: state.activeTurnId, channel: partType === 'reasoning' ? 'reasoning' : 'assistant', text,
      ...(publicationId ? { messageId: publicationId } : {}),
    });
  };

  const recoverManagedProcess = async (turnId: string | null, recoverStopped: boolean): Promise<void> => {
    const providerSessionId = state.providerSessionId;
    const snapshot = params.readManagedServiceSnapshot?.();
    if (!providerSessionId || !params.restartManagedProcess || !snapshot
      || !(hasOpenCodeManagedProcessExited(snapshot) || (recoverStopped && snapshot.state === 'stopped'))) return;
    retireProviderEventSubscription();
    const replacement = await params.restartManagedProcess();
    if (!replacement || state.disposed || (turnId !== null && !ownsActiveHostTurn(turnId))) return;
    mcpRegistration = replacement.mcpRegistration;
    if (turnId !== null) managedServerTurnInterruptionSupervisor.captureTurnStartSnapshot();
    await operations.openSession({ kind: 'resume', providerSessionId });
  };

  const operations: OpenCodeRuntimeTurnOperations = {
    readPermissionIntentChangeRefusal(intent) {
      return readOpenCodePermissionIntentChangeRefusal(params.permissionMode, intent);
    },
    beginTurnLifecycle(turnId) {
      if (activeHostCompaction?.terminal) activeHostCompaction = null;
      state.activeTurnId = turnId;
      state.turnInFlight = true;
      resetCurrentTurnObservations();
      managedServerTurnInterruptionSupervisor.captureTurnStartSnapshot();
      void publishOpenCodeRuntimeEvent(publishRuntimeEvent, {
        kind: 'turn-start',
        ...projectOpenCodeRuntimeScope(params.scope),
        turnId: state.activeTurnId,
        emittedAtMs: Date.now(),
      }).catch((error: unknown) => {
        params.ctx.logger.debug('[OpenCodeServer] failed to publish turn-start event', { error });
      });
    },
    async openSession(request) {
      earlierLaunchesHistory = undefined;
      recoveredBackgroundShellResults.length = 0;
      if (request.kind === 'resume') {
        // OpenCode minted this id: resume the exact session, never a re-minted one.
        state.providerSessionId = readNonBlankOpaqueIdentifier(request.providerSessionId);
        if (state.providerSessionId) {
          const sessionId = state.providerSessionId;
          await client.sessionUpdatePermissions({ sessionId, permissions: sessionPermissions }).catch((error: unknown) => {
            if (error instanceof OpenCodeServerHttpError && error.missingSessionId === sessionId) {
              // The host and the App use this existing recovery cause for any confirmed lost conversation.
              throw new PluginError({
                code: 'codex_continuation_unreachable',
                message: 'The saved conversation is unavailable.',
                effectAttempted: false,
              }, { cause: error });
            }
            throw error;
          });
        }
      } else if (request.kind === 'fork') {
        const parentProviderSessionId = readNonBlankOpaqueIdentifier(request.source.providerSessionId);
        if (!parentProviderSessionId) {
          throw new Error('OpenCode fork requires a parent provider session id');
        }
        const checkpoint = readOpenCodeTurnCheckpoint(request.source.providerCheckpoint);
        if (request.source.providerCheckpoint !== undefined && !checkpoint) {
          throw new PluginError({
            code: 'agent_session_fork_unavailable',
            message: 'OpenCode fork checkpoint is unavailable',
            effectAttempted: false,
          });
        }
        let messageId = checkpoint?.messageId;
        if (checkpoint?.kind === 'opencode_incoming_message_id') {
          // OpenCode forks before a message. The next user message is the
          // exclusive boundary that retains the selected user turn and its reply.
          const messages = await client.sessionMessages({
            sessionId: parentProviderSessionId,
            directory: params.directory,
          }).catch((error: unknown) => {
            if (error instanceof OpenCodeServerHttpError && error.status === 404) {
              throw new PluginError({
                code: 'agent_session_fork_unavailable',
                message: 'OpenCode session fork is unavailable',
                effectAttempted: false,
              }, { cause: error });
            }
            throw error;
          });
          const userMessages = messages.map(classifyOpenCodeMessageForProjection)
            .filter(message => message.kind === 'user_transcript' && message.messageId);
          const selected = userMessages.findIndex(message => message.messageId === checkpoint.messageId);
          // The last turn has nothing after it: forking the whole session keeps exactly that turn.
          messageId = userMessages[selected + 1]?.messageId;
          if (selected < 0) {
            throw new PluginError({
              code: 'agent_session_fork_unavailable',
              message: 'The selected turn is no longer in this OpenCode session',
              effectAttempted: false,
            });
          }
        }
        const forked = await client.sessionFork({
          sessionId: parentProviderSessionId,
          ...(messageId ? { messageId } : {}),
        }).catch((error: unknown) => {
          // The fork POST has been attempted. Preserve the refusal without inferring the effect.
          if (error instanceof OpenCodeServerHttpError && error.status === 404) {
            throw Object.assign(new Error('OpenCode session fork is unavailable', { cause: error }), {
              code: 'agent_session_fork_unavailable',
            });
          }
          throw error;
        });
        const childProviderSessionId = readDistinctNativeForkChildSessionId(forked.id, parentProviderSessionId);
        if (!childProviderSessionId) {
          throw new PluginError({
            code: 'agent_startup_failed',
            message: 'OpenCode did not return a distinct native fork identity.',
          });
        }
        state.providerSessionId = childProviderSessionId;
        await client.sessionUpdatePermissions({
          sessionId: state.providerSessionId,
          permissions: sessionPermissions,
        });
      } else {
        const created = await client.sessionCreate({
          directory: params.directory,
          permissions: sessionPermissions,
        });
        state.providerSessionId = created.id;
      }
      if (!state.providerSessionId) {
        throw new Error('OpenCode session open did not produce a provider session id');
      }
      if (request.kind !== 'create') await leaveProviderModel(state.providerSessionId);
      // A resumed conversation can still hold the ones of an earlier start.
      if (params.startupInstructions || (params.startupInstructions === null && request.kind === 'resume')) {
        await client.sessionSetInstructions({ sessionId: state.providerSessionId, instructions: params.startupInstructions });
      }
      await publishOpenCodeProviderSessionId({
        ctx: params.ctx,
        providerSessionId: state.providerSessionId,
        reason: 'opencode_session_started',
      });
      foregroundToolTracker.reset();
      liveMessageProjectionById.clear();
      livePartTypes.clear();
      livePartTexts.clear();
      liveMessagesWithText.clear();
      openV1StepBySession.clear();
      v1RetryPublications.clear();
      state.emittedAssistantMessageIds.clear();
      observedExternalUserMessageIds.clear();
      deliveredNativePromptProjected = false;
      pendingV2WakeInboxId = null;
      pendingV1NativeUserMessageIds.clear();
      historicalIdentityReconciliationPending = request.kind === 'resume';
      cancelOpenProviderCompactions();
      observedV1CompactionPhases.clear();
      await happierAuthoredProviderUserMessageIds.hydrate();
      handledPermissionRequestKeys.clear();
      retireNativeChildren();
      earlierLaunchesBeforeMs = request.kind === 'resume' ? Date.now() : null;
      recoveredBackgroundShellResults.length = 0;
      abortPendingPermissionDecisions('OpenCode provider session reset');
      pendingPermissionRequestKeys.clear();
      handledQuestionRequestKeys.clear();
      retirePendingQuestions();
      await refreshModelCatalog();
      await refreshModeCatalog(request.kind === 'create');
      await refreshNativeSelection();
      await refreshCommandCatalog().catch((error: unknown) => params.ctx.logger.warn('opencode_command_catalog_read_failed', { error }));
      if (request.kind === 'resume') {
        await recoverBackgroundShells(state.providerSessionId).catch((error: unknown) =>
          params.ctx.logger.warn('opencode_background_shell_recovery_failed', { error }));
      }
      attachOpenCodeProviderEventSubscriptionIfNeeded({
        client,
        ctx: params.ctx,
        state,
        handleProviderEvent,
        handleProviderObservation,
        onSubscriptionUnavailable: markServerReadinessUnavailableFallback,
      });
      return state.providerSessionId;
    },
    async sendTurnPrompt(prompt, meta) {
      if (!state.activeTurnId) {
        throw new Error('OpenCode prompt submission requires an active host turn lifecycle');
      }
      if (!state.providerSessionId) await this.openSession({ kind: 'create' });
      const providerSessionId = state.providerSessionId;
      const turnId = state.activeTurnId;
      if (!providerSessionId || !turnId) throw new Error('OpenCode session failed to initialize');
      const steering = meta?.delivery === 'steer';
      if (!steering) await recoverManagedProcess(turnId, true);
      const nativeCommand = await resolveNativeCommand(prompt);
      let nativeInputDispatched = false;

      const assertPromptTurnStillOwnsDispatch = (): void => {
        if (
          state.disposed
          || !state.turnInFlight
          || state.activeTurnId !== turnId
          || state.providerSessionId !== providerSessionId
        ) {
          throw nativeInputDispatched
            ? new OpenCodePromptIdentityUnresolvedError('OpenCode turn retired while dispatched input custody remained unresolved.')
            : new OpenCodePromptTurnRetiredBeforeDispatchError();
        }
      };

      const serverReadyForPrompt = await waitForServerConnectedBeforePrompt(turnId);
      if (!serverReadyForPrompt) {
        assertPromptTurnStillOwnsDispatch();
        throw new Error('OpenCode server became unavailable before prompt submission');
      }

      const incumbentPromptAcceptedAtMs = state.currentTurnPromptAcceptedAtMs;
      const [firstInputId, ...remainingInputIds] = meta?.localInputIds ?? [];
      const dispatchedInputIds: PendingPromptAcceptance['inputIds'] = firstInputId === undefined
        ? undefined : [firstInputId, ...remainingInputIds];
      const failPromptSubmission = async (error: unknown): Promise<void> => {
        if (!ownsActiveHostTurn(turnId)) return;
        const failedTurnId = claimOpenCodeActiveTurnForTerminalEvent(state);
        if (failedTurnId) {
          const emittedAtMs = Date.now();
          const custodyUnknown = nativeInputDispatched && !isPromptRejectedBeforeProviderEffect(error);
          resetCurrentTurnObservations();
          await publishOpenCodeTurnFailed({
            publishRuntimeEvent,
            scope: params.scope,
            turnId: failedTurnId,
            emittedAtMs,
            unresolvedInputIds: custodyUnknown ? dispatchedInputIds : undefined,
            inputRefused: isOpenCodeInputRefusal(error),
            issue: buildOpenCodeProviderErrorIssue({
              code: custodyUnknown ? 'opencode_prompt_submission_failed' : 'opencode_prompt_rejected',
              error,
              phase: 'turn_start',
              occurredAt: emittedAtMs,
            }),
          });
        }
      };
      const failPromptIdentityResolution = async (
        message: string,
        cause?: unknown,
      ): Promise<OpenCodePromptIdentityUnresolvedError> => {
        const failure = new OpenCodePromptIdentityUnresolvedError(message, cause === undefined ? undefined : { cause });
        const failedTurnId = !steering && ownsActiveHostTurn(turnId) ? claimOpenCodeActiveTurnForTerminalEvent(state) : null;
        if (failedTurnId) {
          const emittedAtMs = Date.now();
          resetCurrentTurnObservations();
          await publishOpenCodeTurnFailed({
            publishRuntimeEvent,
            scope: params.scope,
            turnId: failedTurnId,
            emittedAtMs,
            unresolvedInputIds: dispatchedInputIds,
            issue: buildOpenCodeRuntimeIssue({
              code: 'opencode_prompt_identity_unresolved',
              source: 'agent_session_error',
              message,
              occurredAt: emittedAtMs,
              failureCause: failure.failureCause,
            }),
          });
        }
        return failure;
      };
      let acceptanceForThisSend: PendingPromptAcceptance | null = null;
      let retireAcceptance: ((event: OpenCodeRuntimeEvent) => void) | null = null;
      let failedTurnProviderUserMessageId: string | null = null;
      try {
        const registration = await mcpRegistration;
        assertPromptTurnStillOwnsDispatch();
        // Only a *refused* registration fails admission closed. A server with
        // no dynamic MCP route at all (`unsupported`) costs this session
        // Happier's MCP-backed tools, which the registration owner already
        // reported on a default-on signal, and is not a reason to block
        // ordinary prompting.
        if (registration.requiredHappier.status === 'failed') {
          throw new OpenCodeMcpRegistrationError(registration.requiredHappier.error);
        }
        if (!steering) {
          state.currentTurnProviderUserMessageIds.clear();
          state.currentTurnTerminalAssistantMessageIds.clear();
          state.currentTurnOutputLimitReached = false;
          state.currentTurnProviderUserMessageId = null;
          forgetTurnIdle();
        }
        const perPromptModelId = normalizeString(meta?.modelId);
        const usesNativeModelSelection = params.dialect === 'v2' && !perPromptModelId;
        const modelForPrompt = perPromptModelId
          ? await resolveRequiredPromptModel(perPromptModelId)
          : usesNativeModelSelection ? null : promptModel ?? ownModelAfterProvider;
        // V2 already commits Session controls separately. A prompt must not replay old local choices.
        const agentForPrompt = followsNativeSelection && !params.pinNativeAgent ? null : promptAgent;
        const variantForPrompt = followsNativeSelection || usesNativeModelSelection ? null : state.promptVariant;
        assertPromptTurnStillOwnsDispatch();
        if (nativeCommand) {
          if (state.promptConfig) throw new Error('OpenCode native commands do not support legacy prompt config fields');
          if (meta?.delivery !== 'steer') {
            nativeCommandTurnId = turnId;
            nativeCommandResponsePending = true;
          }
          const retired = createDeferred<null>();
          let settledByProvider = false;
          const retirePendingCallback = (event: OpenCodeRuntimeEvent): void => {
            if (!('turnId' in event) || event.turnId !== turnId) return;
            // An execution result proves that OpenCode accepted the command.
            if ((event.kind === 'turn-failed' && event.issue.code === 'opencode_provider_session_error')
              || (event.kind === 'turn-complete' && event.outputLimitReached)) {
              settledByProvider = true;
              retired.resolve(null);
            } else if (event.kind === 'turn-cancelled' || event.kind === 'turn-failed') {
              retired.reject(new OpenCodePromptIdentityUnresolvedError(
                'OpenCode turn retired while dispatched input custody remained unresolved.',
              ));
            }
          };
          meta?.onDispatch?.();
          messageHandlers.add(retirePendingCallback);
          try {
            state.currentTurnPromptSubmittedAtMs = Date.now();
            nativeInputDispatched = true;
            const response = await Promise.race([retired.promise, client.sessionCommand({ sessionId: providerSessionId, ...nativeCommand,
              parts: (meta?.promptParts ?? []).filter((part, index) => !(index === 0 && part.type === 'text' && part.text === prompt)),
              ...(modelForPrompt ? { model: modelForPrompt } : {}),
              ...(agentForPrompt ? { agent: agentForPrompt } : {}),
              ...(variantForPrompt ? { variant: variantForPrompt } : {}),
              ...(meta?.delivery ? { delivery: meta.delivery } : {}),
            })]);
            const answer = selectTerminalAssistantFromHistory(normalizeOpenCodePromptResponseMessages(response), 'prompt-response');
            if (answer?.providerError != null && ownsActiveHostTurn(turnId)) {
              await settleCurrentTurnForProviderSessionError(answer.providerError, { reconcileInputIdentity: false, providerId: answer.providerId });
            }
            if (settledByProvider) return { providerUserMessageId: null };
            if (meta?.delivery !== 'steer') assertPromptTurnStillOwnsDispatch();
            if (!usesNativeModelSelection) observeAppliedProviderVariant(modelForPrompt, variantForPrompt);
          } finally {
            messageHandlers.delete(retirePendingCallback);
            if (nativeCommandTurnId === turnId) nativeCommandResponsePending = false;
          }
          if (meta?.delivery !== 'steer' && state.activeTurnId === turnId && providerStatus?.type !== 'busy') {
            await handleStatus({ type: 'idle' }, { forceHistoryRefresh: true });
          }
          return { providerUserMessageId: null };
        }
        const committedInput = createDeferred<Readonly<{
          providerUserMessageId: string;
          completedReply?: TerminalAssistantCandidate;
        }>>();
        const retired = createDeferred<never>();
        let committedProviderUserMessageId: string | null = null;
        const observeAcceptance = async (): Promise<void> => {
          if (pendingPromptAcceptance !== awaitingResponse || !ownsActiveHostTurn(turnId)) return;
          try {
            const messages = await client.sessionMessages({ sessionId: providerSessionId });
            if (pendingPromptAcceptance !== awaitingResponse || !ownsActiveHostTurn(turnId)) return;
            await adoptCurrentProviderUserMessageFromAuthoritativeInventory(messages, turnId, steering, providerUserMessageId => {
              committedProviderUserMessageId = providerUserMessageId;
              committedInput.resolve({ providerUserMessageId });
            });
          } catch (error) {
            params.ctx.logger.debug('[OpenCodeServer] native input commit observation unavailable', { error });
          }
        };
        const awaitingResponse = { kind: 'awaiting_response', turnId, inputIds: dispatchedInputIds, observe: observeAcceptance } as const;
        retireAcceptance = (event: OpenCodeRuntimeEvent): void => {
          if ('turnId' in event && event.turnId === turnId
            && (event.kind === 'turn-cancelled' || event.kind === 'turn-failed')) {
            // The turn a steer joins names the message that opened it, not the steer.
            if (event.kind === 'turn-failed' && !steering) failedTurnProviderUserMessageId = event.providerUserMessageId ?? null;
            retired.reject(new OpenCodePromptIdentityUnresolvedError(
              'OpenCode turn retired while dispatched input custody remained unresolved.',
            ));
          }
        };
        meta?.onDispatch?.();
        pendingPromptAcceptance = acceptanceForThisSend = awaitingResponse;
        messageHandlers.add(retireAcceptance);
        const promptSubmittedAtMs = Date.now();
        state.currentTurnProviderPromptTexts.clear();
        state.currentTurnProviderPromptTexts.add(normalizeString(prompt));
        state.currentTurnPromptAcceptedAtMs = null;
        state.currentTurnPromptSubmittedAtMs = promptSubmittedAtMs;
        happierAuthoredProviderUserMessageIds.recordPendingPromptAnchor({ text: prompt, submittedAtMs: promptSubmittedAtMs });
        nativeInputDispatched = true;
        const submission = client.sessionPromptAsync({
          sessionId: providerSessionId,
          text: prompt,
          ...(meta?.promptParts ? { parts: meta.promptParts } : {}),
          ...(params.startupInstructions ? { system: params.startupInstructions } : {}),
          ...(modelForPrompt ? { model: modelForPrompt } : {}),
          ...(agentForPrompt ? { agent: agentForPrompt } : {}),
          ...(variantForPrompt ? { variant: variantForPrompt } : {}),
          ...(state.promptConfig ? { config: state.promptConfig } : {}),
        }).then(
          response => ({ kind: 'response' as const, response }),
          (error: unknown) => ({ kind: 'error' as const, error }),
        );
        let promptSubmission: unknown;
        try {
          const outcome = await Promise.race([
            submission,
            committedInput.promise.then(() => ({ kind: 'committed' as const })),
            retired.promise,
          ]);
          if (outcome.kind === 'error') {
            // A lost HTTP response cannot erase an input already committed natively.
            await observeAcceptance();
            if (!committedProviderUserMessageId) throw outcome.error;
          } else if (outcome.kind === 'response') {
            promptSubmission = outcome.response;
          }
        } finally {
          if (pendingPromptAcceptance === awaitingResponse) pendingPromptAcceptance = null;
        }
        assertPromptTurnStillOwnsDispatch();
        if (!usesNativeModelSelection) observeAppliedProviderVariant(modelForPrompt, variantForPrompt);
        void refreshCommandCatalog().catch((error: unknown) => params.ctx.logger.warn('opencode_command_catalog_read_failed', { error }));
        const admittedMessageId = committedProviderUserMessageId
          ?? readNonBlankOpaqueIdentifier(asRecord(promptSubmission)?.id);
        let providerUserMessageId: string;
        if (admittedMessageId) {
          providerUserMessageId = admittedMessageId;
          state.currentTurnProviderUserMessageId = admittedMessageId;
          state.currentTurnProviderUserMessageIds.add(admittedMessageId);
          await markProviderUserMessageAsHappierAuthored(admittedMessageId);
          assertPromptTurnStillOwnsDispatch();
          observeCurrentTurnMessageId(admittedMessageId);
        } else {
          pendingPromptAcceptance = acceptanceForThisSend = {
            kind: 'resolving_identity',
            turnId,
            inputIds: dispatchedInputIds,
            acceptCompletedReply() {
              const nativeUserId = state.currentTurnProviderUserMessageId;
              if (steering || !nativeUserId) return false;
              // The authoritative inventory sets the ID before its best-effort index write.
              // Only an exact, completed response can settle this input during that write.
              const replies = normalizeOpenCodePromptResponseMessages(promptSubmission).filter(message => {
                const projection = classifyOpenCodeMessageForProjection(message);
                return projection.kind === 'assistant_transcript'
                  && readNonBlankOpaqueIdentifier(projection.info?.sessionID) === providerSessionId
                  && readNonBlankOpaqueIdentifier(projection.info?.parentID) === nativeUserId;
              });
              const reply = selectTerminalAssistantFromHistory(replies, 'prompt-response');
              if (!reply?.text || reply.providerError !== null) return false;
              committedInput.resolve({ providerUserMessageId: nativeUserId, completedReply: reply });
              return true;
            },
          };
          let authoritativeMessages: readonly unknown[];
          try {
            authoritativeMessages = await Promise.race([
              client.sessionMessages({ sessionId: providerSessionId }),
              retired.promise,
            ]);
          } catch (error) {
            if (error instanceof OpenCodePromptIdentityUnresolvedError) throw error;
            throw await failPromptIdentityResolution(
              'OpenCode accepted the prompt, but its authoritative message inventory could not be read to establish input custody.',
              error,
            );
          }
          assertPromptTurnStillOwnsDispatch();
          const providerUserMessageResolution = await Promise.race([
            adoptCurrentProviderUserMessageFromAuthoritativeInventory(authoritativeMessages, turnId, steering),
            committedInput.promise.then(receipt => ({ status: 'resolved' as const, ...receipt })),
            retired.promise,
          ]);
          if (providerUserMessageResolution.status !== 'resolved') {
            throw await failPromptIdentityResolution(
              providerUserMessageResolution.status === 'ambiguous'
                ? 'OpenCode accepted the prompt, but its authoritative message inventory contained multiple matching native user messages.'
                : 'OpenCode accepted the prompt, but its authoritative message inventory did not contain a matching native user message.',
            );
          }
          providerUserMessageId = providerUserMessageResolution.providerUserMessageId;
          if ('completedReply' in providerUserMessageResolution && providerUserMessageResolution.completedReply) {
            const reply = providerUserMessageResolution.completedReply;
            await publishObservedAssistantMessagesFromHistory([reply.message], turnId, reply, 'prompt-response');
            if (ownsActiveHostTurn(turnId)) {
              foregroundToolTracker.reset();
              await completeOpenCodeTurnIfReady({
                publishRuntimeEvent,
                state,
                foregroundToolTracker,
                scope: params.scope,
                resetCurrentTurnObservations,
                status: {},
                hasTerminalAssistantHistory: true,
              });
            }
            return { providerUserMessageId };
          }
        }
        assertPromptTurnStillOwnsDispatch();
        if (steering) {
          state.currentTurnTerminalAssistantMessageIds.clear();
          state.currentTurnOutputLimitReached = false;
        }
        state.currentTurnPromptAcceptedAtMs = Date.now();
        if (promptAgent && (params.dialect ?? 'v1') === 'v1') {
          observeNativeMode(promptAgent, state.currentTurnPromptAcceptedAtMs);
        }
        queueMicrotask(() => {
          void (async () => {
            if (ownsActiveHostTurn(turnId)) await settleObservedIdleAfterPromptAcceptance();
            const outcome = await submission;
            if (!ownsActiveHostTurn(turnId)) return;
            if (outcome.kind === 'error') {
              params.ctx.logger.warn('opencode_prompt_response_unavailable_after_input_commit', { turnId });
              return;
            }
            await inspectPromptSubmissionResponseForFinality(
              outcome.response,
              providerUserMessageId,
              turnId,
            );
            if (ownsActiveHostTurn(turnId)) await settleObservedIdleAfterPromptAcceptance();
          })().catch((error: unknown) => {
            params.ctx.logger.debug('[OpenCodeServer] failed to inspect prompt response evidence', { error });
          });
        });
        return {
          providerUserMessageId,
        };
      } catch (error) {
        // The provider's refusal can settle the turn while its message is still being recorded.
        if (failedTurnProviderUserMessageId) return { providerUserMessageId: failedTurnProviderUserMessageId };
        if (steering) {
          if (ownsActiveHostTurn(turnId)) state.currentTurnPromptAcceptedAtMs = incumbentPromptAcceptedAtMs;
          if (!nativeInputDispatched || isPromptRejectedBeforeProviderEffect(error)
            || error instanceof OpenCodePromptIdentityUnresolvedError) throw error;
          throw new OpenCodePromptIdentityUnresolvedError(
            'OpenCode did not confirm the steer input.', { cause: error },
          );
        }
        if (
          error instanceof OpenCodePromptIdentityUnresolvedError
          || error instanceof OpenCodePromptTurnRetiredBeforeDispatchError
        ) throw error;
        await failPromptSubmission(error);
        throw error;
      } finally {
        if (pendingPromptAcceptance === acceptanceForThisSend) pendingPromptAcceptance = null;
        if (retireAcceptance) messageHandlers.delete(retireAcceptance);
      }
    },
    // V2 admits input to a Session inbox without binding it to an execution.
    ...(params.dialect !== 'v2' ? {
      steerInFlightTurn: (message: string, meta?: OpenCodePromptSendMeta) =>
        operations.sendTurnPrompt(message, { ...meta, delivery: 'steer' }),
    } : {}),
    async waitForTurnCompletion() {
      if (state.disposed || !state.turnInFlight || !state.activeTurnId || !state.providerSessionId) return;
      const hostTurnId = state.activeTurnId;
      await managedServerTurnInterruptionSupervisor.observeManagedServiceSnapshot();
      if (!ownsActiveHostTurn(hostTurnId) || !state.providerSessionId) return;
      if (retryTurnRequestInventory) void refreshAuthoritativeRequestInventories();
      const pollReadSequence = ++nextStatusObservationSequence;
      const signal = readTurnCompletionSignal();
      let status: unknown;
      try {
        status = await client.sessionStatus({ sessionId: state.providerSessionId, signal });
      } catch (error) {
        if (signal.aborted || !ownsActiveHostTurn(hostTurnId)) return;
        await managedServerTurnInterruptionSupervisor.observeManagedServiceSnapshot({ statusRequestFailed: true });
        if (!ownsActiveHostTurn(hostTurnId)) return;
        params.ctx.logger.debug('[OpenCodeServer] status poll failed during turn completion', { error });
        return;
      }
      if (signal.aborted || !ownsActiveHostTurn(hostTurnId)) return;
      await handleStatus(status, { pollReadSequence });
    },
    subscribeRuntimeEvents(handler) {
      messageHandlers.add(handler);
      if (commandCatalog) handler({ kind: 'available-commands', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: Date.now(), commands: commandCatalog });
      return () => {
        messageHandlers.delete(handler);
      };
    },
    async cancelTurn(reason) {
      const turnId = state.turnInFlight ? state.activeTurnId : null;
      if (!turnId) return;
      if (pendingCancellation?.turnId === turnId) return await pendingCancellation.completion;
      const completion = createDeferred<void>();
      const cancellation = { turnId, reason, completion: completion.promise };
      pendingCancellation = cancellation;
      abortNativeChildLaunches(turnId);
      try {
        if (state.providerSessionId) {
          try {
            await client.sessionAbort({
              sessionId: state.providerSessionId,
              ...(dialect === 'v2' ? {
                descendants: {
                  sessions: [...providerNativeChildSessions].flatMap(([sessionId, child]) => {
                    const parentSessionId = readNonBlankOpaqueIdentifier(child.info.parentID);
                    return parentSessionId ? [{ sessionId, parentSessionId, running: child.status === 'running' }] : [];
                  }),
                  onInterruptFailure: sessionId => {
                    params.ctx.logger.warn('[OpenCodeServer] Could not interrupt a native child Session', { sessionId });
                  },
                },
              } : {}),
            });
          } catch (error) {
            if (!(error instanceof OpenCodeServerAbortTimeoutError) || !params.stopManagedProcess) throw error;
            if (state.disposed || !ownsActiveHostTurn(turnId)) {
              completion.resolve();
              return;
            }
            // Stop the owned generation. Its sockets will close before the stop command completes.
            turnCompletionReadAbort?.abort(cancelledTurnCompletion);
            retireProviderEventSubscription();
            const result = await params.stopManagedProcess();
            if (result.status !== 'stopped') throw error;
            if (observesNativeChildActivity) retireProviderNativeChildSessions();
          }
        }
        await settleCancelledTurn(turnId, reason);
        completion.resolve();
      } catch (error) {
        completion.reject(error);
      } finally {
        if (pendingCancellation === cancellation) pendingCancellation = null;
      }
      return await completion.promise;
    },
    async listSkills(input = {}) {
      return await client.appSkills({ directory: input.directory ?? params.directory });
    },
    ...(observesNativeChildActivity ? { readNativeChildActivity: () => nativeChildActivity } : {}),
    ...(supportsNativeChildControl ? { controlNativeSubagent } : {}),
    readRecoveredBackgroundShellResults: () => recoveredBackgroundShellResults,
    readSessionIdentity() {
      return { sessionId: state.providerSessionId };
    },
    readModelCatalog() {
      const appliedProviderVariant = selectedNativeVariant !== undefined
        ? selectedNativeVariant ?? 'default'
        : appliedPromptVariant && appliedPromptVariant.modelId === modelCatalog.currentModelId
          ? appliedPromptVariant.variant
          : null;
      if (appliedProviderVariant === null) return modelCatalog;
      return { ...modelCatalog, appliedProviderVariant, models: modelCatalog.models?.map(model =>
        model.id !== modelCatalog.currentModelId || !model.modelOptions ? model : {
          ...model, modelOptions: model.modelOptions.map(option => option.id === openCodeThinkingOptionId
            ? { ...option, currentValue: appliedProviderVariant } : option),
        }) ?? null };
    },
    readModeCatalog() {
      return modeCatalog;
    },
    isHappierAuthoredProviderUserMessageId(messageId) {
      return happierAuthoredProviderUserMessageIds.has(messageId);
    },
    async updateSessionRuntimeConfig(update, onUnavailableSavedModel) {
      const promptConfigUpdate = normalizeOpenCodePromptConfigUpdate(update);
      const providerSessionId = state.providerSessionId;
      if (!providerSessionId) throw new Error('OpenCode session configuration requires an open provider session');
      const modeId = normalizeString(update.modeId);
      const requestedModelId = normalizeString(update.modelId);
      if (modeId || (promptConfigUpdate.hasModel && requestedModelId && requestedModelId !== 'default') || promptConfigUpdate.variant) {
        await recoverManagedProcess(state.activeTurnId, false);
      }
      if (modeId) {
        if (isSessionModeSelectionUnavailable(modeId, { availableModes: modeCatalog.modes, currentModeId: modeCatalog.currentModeId })) {
          throw new PluginError({
            code: 'native_agent_session_mode_unavailable',
            message: 'The selected native Agent mode is not available in this Session.',
            retryable: false,
          });
        }
        await client.sessionSetAgent({ sessionId: providerSessionId, agent: modeId });
        promptAgent = modeId;
        if (params.dialect === 'v2') observeNativeMode(modeId);
      }
      let selectedModel = promptModel;
      let restoredModel: OpenCodePromptModel | undefined;
      if (promptConfigUpdate.hasModel) {
        selectedModel = requestedModelId && requestedModelId !== 'default'
          ? await resolveRequiredPromptModel(requestedModelId, onUnavailableSavedModel && (model => { restoredModel = model; }))
          : null;
      }
      const variant = promptConfigUpdate.variant;
      if ((promptConfigUpdate.hasModel && selectedModel) || variant) {
        const result = await client.sessionSetModel({
          sessionId: providerSessionId,
          model: followsNativeSelection && !promptConfigUpdate.hasModel ? null : selectedModel,
          allowAutomaticModel: true,
          variant: variant ?? (followsNativeSelection ? selectedNativeVariant : state.promptVariant),
        });
        if (result === 'no-model') {
          await params.ctx.sessions.current.transcripts?.publishSessionEvent({ type: 'runtime-config-outcome',
            runtime: 'opencode-server', status: 'unsupported', reason: 'opencode_reasoning_model_not_selected',
            message: 'OpenCode did not apply the requested reasoning effort because no model was selected.',
          }).catch(error => params.ctx.logger.debug('opencode_effort_notice_publication_failed', { error }));
        } else if (variant) {
          state.promptVariant = variant;
          if (params.dialect === 'v2') observeAppliedProviderVariant(selectedModel, variant);
        }
      }
      if (promptConfigUpdate.hasModel) promptModel = selectedModel;
      if (restoredModel) {
        const activeModelId = `${restoredModel.providerID}/${restoredModel.modelID}`;
        if (followsNativeSelection) {
          observeNativeSelection({ ...restoredModel, variant: variant ?? null }, true);
        } else {
          const observedAt = Date.now();
          modelCatalog = { ...modelCatalog, currentModelId: activeModelId, observedAt };
          publishRuntimeEvent({ kind: 'model-catalog-observed', ...projectOpenCodeRuntimeScope(params.scope), emittedAtMs: observedAt });
        }
        onUnavailableSavedModel?.({
          requestedModelId,
          activeModelId,
        });
      }
      if (promptConfigUpdate.hasConfig) {
        state.promptConfig = promptConfigUpdate.config;
      }
      params.ctx.experimental.telemetry.emit({
        kind: 'opencode.runtime_config_update',
        update,
      });
      return params.dialect === 'v2' ? 'applied' : 'deferred';
    },
    async compactContext(request, signal) {
      const providerSessionId = state.providerSessionId;
      if (!providerSessionId) {
        throw new Error('OpenCode context compaction requires an open provider session');
      }
      const model = await resolveEffectivePromptModel();
      if (!model) {
        throw new Error('OpenCode context compaction requires a resolved model');
      }
      publishRuntimeEvent({
        kind: 'context-compaction',
        ...projectOpenCodeRuntimeScope(params.scope),
        emittedAtMs: Date.now(),
        compactionId: request.compactionId,
        phase: 'started',
        trigger: request.trigger,
      });
      const compaction = { ...request, terminal: false };
      activeHostCompaction = compaction;
      signal?.addEventListener('abort', () => {
        if (activeHostCompaction !== compaction || compaction.terminal) return;
        settleHostCompaction({ phase: 'cancelled' });
        void client.sessionAbort({ sessionId: providerSessionId }).catch(() => {
          params.ctx.logger.debug('[OpenCodeServer] session abort failed while stopping a compaction');
        });
      }, { once: true });
      try {
        await client.sessionSummarize({
          sessionId: providerSessionId,
          model,
          auto: false,
        });
      } catch (error) {
        if (activeHostCompaction === compaction) {
          settleHostCompaction({ phase: 'failed', diagnostic: createOpenCodeCompactionDiagnostic(error) });
        }
        throw error;
      }
    },
    handleProviderEvent,
    async resetOrDisposeRuntime() {
      cancelOpenProviderCompactions();
      activeHostCompaction = null;
      paidUsageFingerprints.clear();
      state.disposed = true;
      retireProviderEventSubscription();
      turnCompletionReadAbort?.abort();
      const { activeTurnId } = state;
      const hasActiveHelpers = nativeChildActivity.state !== 'idle';
      if ((activeTurnId || hasActiveHelpers) && params.stopManagedProcess) {
        // Keep the watcher alive for the confirmation from the owned process.
        const stopped = await params.stopManagedProcess().catch((error: unknown) => {
          params.ctx.logger.debug('[OpenCodeServer] Failed to stop the managed process during runtime disposal', { error });
          return null;
        });
        if (stopped?.status === 'stopped') {
          retireProviderNativeChildSessions(true);
          if (activeTurnId) {
            const pendingReason = pendingCancellation?.turnId === activeTurnId ? pendingCancellation.reason : undefined;
            await settleCancelledTurn(activeTurnId, pendingReason ?? 'sessionDispose');
          }
        } else if (hasActiveHelpers) {
          publishNativeChildActivity({ kind: 'runtime-activity-snapshot', state: 'unknown', activeCount: 0 });
        }
      }
      state.providerSessionId = null;
      state.activeTurnId = null;
      state.turnInFlight = false;
      providerStatus = null;
      nativeCommandTurnId = null;
      nativeCommandResponsePending = false;
      liveMessageProjectionById.clear();
      livePartTypes.clear();
      livePartTexts.clear();
      liveMessagesWithText.clear();
      openV1StepBySession.clear();
      v1RetryPublications.clear();
      promptModel = null;
      promptAgent = null;
      selectedNativeVariant = undefined;
      handledPermissionRequestKeys.clear();
      retireNativeChildren();
      abortPendingPermissionDecisions('OpenCode runtime disposed');
      pendingPermissionRequestKeys.clear();
      handledQuestionRequestKeys.clear();
      retirePendingQuestions();
      resetCurrentTurnObservations();
      state.emittedAssistantMessageIds.clear();
      observedV1CompactionPhases.clear();
      happierAuthoredProviderUserMessageIds.clearMemory();
      foregroundToolTracker.reset();
    },
  };
  const observeManagedServiceSnapshot: OpenCodeManagedServerTurnInterruptionSupervisor['observeManagedServiceSnapshot'] = (input) => {
    if (state.disposed) return Promise.resolve();
    if (input?.snapshot) wakeServerConnectedWaiters();
    return managedServerTurnInterruptionSupervisor.observeManagedServiceSnapshot(input);
  };
  return Object.assign(operations, {
    observeManagedServiceSnapshot,
  });
}
