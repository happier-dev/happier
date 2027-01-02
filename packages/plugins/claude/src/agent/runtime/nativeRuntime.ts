import { readLeadingSlashCommandName, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/plugin-sdk/sessions';
import { projectSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import { readClaudeIdleReleaseMs } from '../../agentSettings/idleRelease.js';
import type { ClaudeIssuedRequestIdentity } from '../auth/services/runtime/requestIdentity.js';
import type {
  AgentConversationOpener,
  AgentModelImageInput,
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentLaunchEnvironment,
  AgentRuntime,
  AgentRuntimeContext,
  AgentRuntimeFactory,
  AgentPermissionIntent,
  AgentSessionDisposeReason,
  AgentSessionModel,
  AgentSessionOpenRequest,
  AgentSessionProviderBinding,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentInputImageUnavailableError, assertAgentModelAcceptsImageInput, compareVersions, readAgentInputImageReferences, resolveVerifiedAgentInputImages } from '@happier-dev/plugin-sdk/agents/runtime';
import { claudeHandoffSurface } from '../surfaces/sessions/handoff/providerOps.js';
import { describeOpenedClaudeTranscriptSource, isSafeClaudeJsonlPathSegment, lookupClaudeJsonlSessionFile } from '../surfaces/sessions/external/files.js';
import { canonicalizeClaudeConfigDir } from '../surfaces/sessions/external/source.js';
import { resolveClaudeProjectId } from '../surfaces/sessions/handoff/path.js';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { AgentRuntimeJsonValueSchema } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError, projectPluginFailureText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { resolveModelDisplayName, type AgentModelDescriptor } from '@happier-dev/plugin-sdk/agents';
import {
  createAgentSessionPreAdmissionBuffer,
  createAgentSessionPreAdmissionOutput,
  publishAgentSessionInputCustody,
  type AgentSessionPreAdmissionBuffer,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isRuntimeConfigUpdateOutcomeApplied, isRuntimeConfigUpdateOutcomeDeferred } from '@happier-dev/plugin-sdk/agents/runtime';

import { readClaudeProviderIdentityValue } from '../../protocol/providerIdentity.js';
import { createClaudeNativePermissionEngine } from '../permissions/nativePermissionEngine.js';
import { resolveClaudeConfigDir } from '../environment.js';
import { CLAUDE_STATIC_MODELS } from '../models.js';
import { CLAUDE_KIMI_PURPOSE, prepareClaudeConnectedAccountKeyRequest } from './connectedAccountKeys.js';
import { AGENT_DEFINITION } from '../definition.js';
import type {
  ClaudeEffectiveModelEvidence,
  ClaudeEffectiveModelEvidenceSubscription,
} from './effectiveModelEvidence.js';
import { createClaudeAgentSdkTurnOperations } from './remote/sdk/session.js';
import {
  CLAUDE_SPEED_OPTION_ID,
  readClaudeSpeed,
  withClaudeSpeedOption,
  type ClaudeSpeedEvidence,
} from './speed.js';
import { forkClaudeSdkSessionAtMessage } from './remote/sdk/forkAtMessage.js';
import { resolveClaudeResumeModelOverride } from './ownModelAfterProvider.js';
import { explicitlySelectedClaudeDefault, readClaudeRuntimeConfigModelUpdate } from './shared/runtimeHelpers.js';
import { projectClaudeImageInputRefusal } from './providerOperations.js';
import type {
  ClaudeRuntimePromptSendMeta,
  ClaudeRuntimePromptSubmissionOutcome,
  ClaudeRuntimeTurnOperations,
} from './providerOperations.js';
import type { ClaudeProviderEvent, ClaudeSourceTranscriptObservation } from './providerEvents.js';
import { createClaudeConnectedServiceRuntimeAuthAdapter } from '../auth/services/runtime/failure.js';
import { readClaudeConnectedServiceRuntimeServiceFromEnv } from '../auth/services/runtime/env.js';
import {
  createClaudeNativeAgentSdkContext,
  createClaudeNativeExecutionRunAgentSdkContext,
  createClaudeNativeGoalWorkStatePublisher,
  createClaudeTodoWriteObserver,
} from './nativeServices.js';
import { createClaudeNativeGoalControl } from './goalControl/nativeControl.js';
import { createClaudeSessionSkillCatalog } from './skillCatalog.js';
import { retainClaudeNativeCommandAliases, type ClaudeNativeCommand } from '../transcripts/nativeCommands.js';
import {
  parseClaudeTerminalRawSpawnOptionOverrides,
  partitionClaudeTerminalUserArgs,
} from './terminal/argv.js';
import { isClaudeUnifiedTerminalSelected, readClaudeRuntimeDescriptorAgent, readClaudeTerminalRuntimeSelection } from './terminal/unified/selection.js';
import type {
  ClaudeUnifiedPromptDeliveryIdentity,
  ClaudeUnifiedPromptDeliveryOutcome,
  ClaudeUnifiedTerminalNativeRuntime,
} from './terminal/unified/turnOperations.js';
import {
  resolveClaudeSessionLaunchSettingsOverlayArgs,
  resolveClaudeNativeBaseLaunchEnvironment,
  resolveClaudeNativeLaunchSettings,
} from './launchSettings.js';
import {
  buildClaudePermissionModeArgs,
  readClaudeSessionPermissionModeOverride,
  resolveClaudePermissionModeFromRuntimeMode,
} from './permissionMode.js';
import type {
  ClaudeContextUsageObservation,
  ClaudeRuntimeUsageObservation,
  ClaudeUsageObservationSubscription,
} from '../usage/types.js';
import { readClaudeUsageAccounting } from '../usage/buildAssistantObservation.js';
import {
  isClaudeEffortSupportedForProviderModel,
  isClaudeUltracodeSupportedModelId,
  resolveClaudeEffortForModel,
} from './reasoningEffort.js';
import { probeClaudeInstalledSupportRaw } from '../preflight/models.js';

export {
  claudeExternalSessionsContribution,
} from '../surfaces/sessions/external/contribution.js';

/**
 * Provider-local event codec only. Claude's SDK and terminal leaves still share this strict
 * internal row vocabulary; `AgentRuntime` remains the sole public lifecycle owner and this module
 * translates every accepted row into canonical Agent-session events before the host can observe it.
 *
 * Contraction condition: delete this V1 codec import when both provider-operation leaves emit the
 * local pre-sequencing canonical event input directly and their remaining test-only V1 envelopes
 * are gone. It must never regain an activation, host-registration, or public-export carrier.
 */
type NativeSessionEventInput = AgentSessionRuntimeEvent extends infer Event
  ? Event extends AgentSessionRuntimeEvent
    ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
    : never
  : never;

type NativeInputAcceptedDelivery = Extract<
  NativeSessionEventInput,
  { kind: 'input-accepted' }
>['delivery'];
type NativeInputIds = Extract<
  NativeSessionEventInput,
  { kind: 'input-accepted' }
>['inputIds'];

type ClaudeTerminalPromptDecision =
  | Readonly<{ kind: 'accepted' }>
  | Readonly<{
      kind: 'rejected_before_effect' | 'effect_may_have_occurred';
      failure: Exclude<Awaited<ReturnType<AgentSessionRuntime['send']>>, { status: 'admitted' }>;
    }>;

type ClaudeTerminalPromptDelivery = {
  inputIds: NativeInputIds;
  delivery: NativeInputAcceptedDelivery;
  decision: ClaudeTerminalPromptDecision | null;
  replayAllowed: boolean;
};

function isClaudeEventFromAnotherTurn(
  event: NativeSessionEventInput | AgentExecutionRunConversationEventV1,
  bufferedTurnId: string | null,
): boolean {
  const eventTurnId = 'turnId' in event ? event.turnId : 'parentTurnId' in event ? event.parentTurnId : undefined;
  return bufferedTurnId !== null && (eventTurnId === undefined
    ? event.kind === 'provider-continuation-released' : eventTurnId !== bufferedTurnId);
}

type ClaudeNativePromptCustodyOperations =
  | Readonly<{
    promptCustody: 'unified_terminal';
    publishInitialSteerStatus: ClaudeUnifiedTerminalNativeRuntime['publishInitialSteerStatus'];
    retirePendingInputs(localIds: readonly string[], turnId: string): void;
    setOnPromptAcceptedByProvider: ClaudeUnifiedTerminalNativeRuntime['setOnPromptAcceptedByProvider'];
    setOnPromptTerminallyRejectedBeforeProvider: (
      handler: (info: ClaudeUnifiedPromptDeliveryIdentity) => void,
    ) => void;
    setOnPromptDeliveryOutcome: (
      handler: ((outcome: ClaudeUnifiedPromptDeliveryOutcome) => void) | null,
    ) => void;
  }>
  | Readonly<{
    promptCustody?: undefined;
  }>;

export type ClaudeNativeSessionOperations = ClaudeRuntimeTurnOperations & Readonly<{
  awaitEagerStartup?: AgentSessionRuntime['awaitEagerStartup'];
  confirmsMissingNativeState?: AgentSessionRuntime['confirmsMissingNativeState'];
  codeModeActive?: boolean;
  conversationRollback?: AgentSessionRuntime['conversationRollback'];
  compact?: AgentSessionRuntime['compact'];
  controlNativeSubagent?: AgentSessionRuntime['controlNativeSubagent'];
  refreshSkills?: AgentSessionRuntime['refreshSkills'];
  prepareTerminalPresentation?: AgentSessionRuntime['prepareTerminalPresentation'];
  observeTerminalExecution?: AgentSessionRuntime['observeTerminalExecution'];
  supportsEffort?: boolean;
  observeSourceTranscript?(input: ClaudeSourceTranscriptObservation): Promise<void>;
  subscribeEffectiveModel?: ClaudeEffectiveModelEvidenceSubscription;
  subscribeSpeed?: (listener: (evidence: ClaudeSpeedEvidence) => void) => () => void;
  subscribeUsageObservation?: ClaudeUsageObservationSubscription<ClaudeRuntimeUsageObservation>;
  subscribeCanonicalAgentSessionEvents?: (
    handler: (event: AgentSessionRuntimeEvent) => void,
  ) => () => void;
  isTurnInFlight?: () => boolean;
  /** Adopts a held Agent once someone watches this runtime (its adopted turn is published then). */
  startHeldAgentAdoption?: () => void;
  canSteerPrompt?: () => boolean;
  setSteerAvailabilityListener?: (listener: ((available: boolean) => void) | null) => void;
  canInterruptForPendingInput?: () => boolean;
  notifyPromptQueuedDuringTurn?: () => void;
  applyConfigDeltaInFlight?: (
    delta: Readonly<{ permissionMode: AgentPermissionIntent }>,
  ) => Promise<Readonly<
    | { status: 'applied' | 'scheduled_in_turn' }
    | { status: 'unsupported' | 'failed'; reason?: string }
  >>;
  clearTerminalComposer?: (request?: Readonly<{
    sessionId?: string;
    expectedStateAtMs?: number;
  }>) => Promise<Readonly<
    | { ok: true; status: 'cleared' | 'already_empty'; sessionId?: string }
    | {
        ok: false;
        status: 'unsupported' | 'no_live_terminal' | 'not_safe' | 'generating' | 'dialog_open'
          | 'capture_unavailable' | 'clear_failed' | 'host_dead' | 'stale_state' | 'failed';
        errorCode?: string;
        error?: string;
        sessionId?: string;
      }
  >>;
  connectedServiceApplicationSettled?: () => Promise<void>;
  interruptPendingInputAndRun?: (request: Readonly<{
    sessionId?: string;
    localId: string;
    expectedStateAtMs?: number;
  }>) => Promise<unknown>;
  setGoal?: (
    objective: string | undefined,
    options?: Readonly<{ status?: string; tokenBudget?: number | null }>,
  ) => Promise<unknown>;
  clearGoal?: () => Promise<unknown>;
}> & ClaudeNativePromptCustodyOperations;

export type ClaudeNativeSessionFactory = (input: Readonly<{
  request: AgentSessionOpenRequest;
  context: AgentSessionRuntimeContext;
  supportsEffort?: boolean;
  supportsSystemPromptSnapshotOff?: boolean;
}>) => ClaudeNativeSessionOperations | Promise<ClaudeNativeSessionOperations>;

type ClaudeInstalledLaunchControlSupportResolver = (input: Readonly<{
  request: Readonly<{
    cwd: string;
    launchEnvironment?: AgentLaunchEnvironment;
    providerBinding?: AgentSessionProviderBinding;
  }>;
  context: AgentRuntimeContext;
}>) => Promise<boolean>;

export type CreateClaudeNativeRuntimeOptions = Readonly<{
  openSession: ClaudeNativeSessionFactory;
  openExecutionRunConversation?: (input: Readonly<{
    request: Extract<AgentExecutionRunOpenRequest, { kind: 'create' | 'resume' }>;
    context: AgentExecutionRunRuntimeContextV1;
  }>) => AgentExecutionRunConversationRuntimeV1 | Promise<AgentExecutionRunConversationRuntimeV1>;
  resolveSupportsEffort?: ClaudeInstalledLaunchControlSupportResolver;
  resolveSupportsSystemPromptSnapshotOff?: ClaudeInstalledLaunchControlSupportResolver;
}>;

export function createClaudeNativeSessionOpener(openers: Readonly<{
  openAgentSdkSession: ClaudeNativeSessionFactory;
  openUnifiedTerminalSession: ClaudeNativeSessionFactory;
}>): ClaudeNativeSessionFactory {
  return async (input) => {
    const selected = await isClaudeUnifiedTerminalSelected({
      runtimeDescriptorV1: input.request.runtimeDescriptorV1,
      context: {
        features: input.context.session.services.features,
        settings: input.context.services.settings.forScope({ kind: 'account' }),
      },
      onDecision: decision => input.context.services.logger.info('[claude] backend selection', {
        backend: decision.selected ? 'unifiedTerminal' : 'agentSdk', reason: decision.reason }),
    });
    const operations = await (selected
      ? openers.openUnifiedTerminalSession(input)
      : openers.openAgentSdkSession(input));
    return { ...operations, supportsEffort: input.supportsEffort === true };
  };
}

async function readClaudeInstalledLaunchSupport(input: Parameters<ClaudeInstalledLaunchControlSupportResolver>[0]) {
  return await probeClaudeInstalledSupportRaw({
    exec: input.context.services.exec,
    cwd: input.request.cwd,
    timeoutMs: 5_000,
    env: resolveClaudeNativeBaseLaunchEnvironment({
      launchEnvironment: input.request.launchEnvironment,
      exec: input.context.services.exec,
    }),
  });
}

export async function resolveClaudeInstalledEffortSupport(input: Parameters<ClaudeInstalledLaunchControlSupportResolver>[0]) {
  return (await readClaudeInstalledLaunchSupport(input)).supportsEffort;
}

function projectReason<T extends Readonly<{ providerErrorMessage?: string }>>(cause: T): T {
  return cause.providerErrorMessage
    ? { ...cause, providerErrorMessage: projectPluginFailureText(new Error(cause.providerErrorMessage)) } : cause;
}

function diagnostic(code: string, message: string, error?: unknown): PluginDiagnosticData {
  const failureCause = projectSessionRuntimeFailureCause(error, 'turn_start', 'agent.turn');
  return { code, severity: 'error', message, ...(failureCause ? { details: { failureCause: projectReason(failureCause) } } : {}) };
}

function jsonValue(value: unknown) {
  const parsed = AgentRuntimeJsonValueSchema.safeParse(value);
  return parsed.success ? parsed.data : { unavailable: true };
}

function textDelta(value: unknown): Readonly<{ text: string; channel: 'assistant' | 'reasoning' }> | null {
  if (typeof value === 'string') return { text: value, channel: 'assistant' };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Readonly<Record<string, unknown>>;
  return typeof record.text === 'string'
    ? { text: record.text, channel: record.thinking === true ? 'reasoning' : 'assistant' }
    : null;
}

function committedPeer(value: unknown): Readonly<{ name: string | null; handback: boolean }> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const peer = value as Readonly<Record<string, unknown>>;
  return typeof peer.handback === 'boolean' && (peer.name === null || typeof peer.name === 'string')
    ? { name: peer.name, handback: peer.handback } : null;
}

function committedMessage(
  event: Extract<ClaudeProviderEvent, { kind: 'transcript-agent-message-committed' }>,
): Readonly<{ text: string; role: 'assistant' | 'reasoning'; peer?: Readonly<{ name: string | null; handback: boolean }> }> | null {
  if (!event.body || typeof event.body !== 'object' || Array.isArray(event.body)) return null;
  const body = event.body as Readonly<Record<string, unknown>>;
  const text = typeof body.message === 'string'
    ? body.message
    : typeof body.text === 'string'
      ? body.text
      : null;
  if (text === null) return null;
  const peer = committedPeer(body.peer);
  return peer ? { text, role: 'assistant', peer } : { text, role: body.thinking === true ? 'reasoning' : 'assistant' };
}

const claudeRuntimeAuthAdapter = createClaudeConnectedServiceRuntimeAuthAdapter();

function projectClaudeTurnCancellationCause(reason: string | undefined): Extract<AgentSessionRuntimeEvent, { kind: 'turn-cancelled' }>['cause'] {
  switch (reason) {
    case 'user':
    case 'hostShutdown':
    case 'sessionDispose':
    case 'runtimeRecovery':
      return reason;
    case 'user_interrupt':
      return 'user';
    case 'runtime_disposed':
      return 'sessionDispose';
    case 'idle_native_resume':
    case 'startup_blocked_native_resume':
      return 'runtimeRecovery';
    default:
      return 'providerCancelled';
  }
}

function mapEvent(event: ClaudeProviderEvent, runtimeAuthServiceId: string | null, issuedIdentity?: ClaudeIssuedRequestIdentity | null): AgentExecutionRunConversationEventV1 | null {
  switch (event.kind) {
    case 'available-commands':
      return { kind: event.kind, commands: projectAvailableCommands(event.commands) };
    case 'context-compaction':
      return { kind: event.kind, compactionId: event.compactionId, phase: event.phase, trigger: event.trigger,
        ...(event.tokenCountBefore === undefined ? {} : { tokenCountBefore: event.tokenCountBefore }),
        ...(event.tokenCountAfter === undefined ? {} : { tokenCountAfter: event.tokenCountAfter }),
        ...(event.tokenCountSource === undefined ? {} : { tokenCountSource: event.tokenCountSource }),
        ...(event.turnId ? { turnId: event.turnId } : {}) };
    case 'turn-start':
      return {
        kind: event.kind,
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        startedBy: event.startedBy === 'host' ? 'host' : 'provider',
        ...(event.providerWake ? { providerWake: true as const } : {}),
        ...(event.causedByTurnId ? { causedByTurnId: event.causedByTurnId } : {}),
        ...(event.continuationId ? { continuationId: event.continuationId } : {}),
      };
    case 'provider-continuation-registered':
      return { kind: event.kind, continuationId: event.continuationId, parentTurnId: event.parentTurnId, parentToolCallId: event.parentToolCallId };
    case 'provider-continuation-released':
      return { kind: event.kind, continuationId: event.continuationId };
    case 'provider-tool-contexts-released':
      return { kind: event.kind, parentTurnId: event.parentTurnId, toolCallIds: event.toolCallIds };
    case 'turn-progress':
      return { kind: event.kind, turnId: event.turnId, ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        ...(event.retry ? { retry: event.retry } : {}), ...(event.typedInTerminal ? { typedInTerminal: true } : {}) };
    case 'turn-agent-id-observed':
      return { kind: event.kind, turnId: event.turnId, agentTurnId: event.agentTurnId };
    case 'sdk-turn-checkpoint':
      return { kind: 'turn-rollback-boundary', turnId: event.turnId, providerCheckpoint: event.providerCheckpoint,
        ...(event.inputId ? { inputId: event.inputId } : {}) };
    case 'turn-complete':
      return { kind: event.kind, turnId: event.turnId, ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        ...(event.effectiveSpeed ? { effectiveSpeed: event.effectiveSpeed } : {}),
        ...(event.outputLimitReached ? { lengthStop: {
          code: 'claude_output_limit',
          severity: 'error',
          details: { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: 'max_tokens' } },
        } } : {}) };
    case 'turn-failed': {
      const runtimeAuthClassification = claudeRuntimeAuthAdapter.classifyRuntimeAuthFailure({
        target: { agentId: 'claude' }, error: event.issue, normalizedDetails: event.issue,
        ...(issuedIdentity ? {selection: issuedIdentity} : runtimeAuthServiceId ? { selection: { serviceId: runtimeAuthServiceId } } : {}),
      });
      return {
        kind: event.kind,
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        ...(event.effectiveSpeed ? { effectiveSpeed: event.effectiveSpeed } : {}),
        diagnostic: {
          ...diagnostic(event.issue.code, event.issue.sanitizedPreview ?? event.issue.code),
          details: {
            v: 1,
            source: event.issue.source,
            occurredAt: event.issue.occurredAt,
            ...(event.issue.failureCause ? { failureCause: jsonValue(projectReason(event.issue.failureCause)) } : {}),
            ...(runtimeAuthClassification ? { runtimeAuthClassification: jsonValue(runtimeAuthClassification) } : {}),
            ...(event.issue.usageLimit ? { usageLimit: jsonValue(event.issue.usageLimit) } : {}),
            ...(event.issue.temporaryThrottle ? { temporaryThrottle: jsonValue(event.issue.temporaryThrottle) } : {}),
          },
        },
      };
    }
    case 'turn-cancelled':
      return {
        kind: event.kind,
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        cause: projectClaudeTurnCancellationCause(event.reason),
        ...(event.reason ? { diagnostic: diagnostic('claude_turn_cancelled', event.reason) } : {}),
      };
    case 'message-delta': {
      const delta = textDelta(event.delta);
      return delta ? { kind: event.kind, turnId: event.turnId, ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        ...(event.streamMessageId ? { streamMessageId: event.streamMessageId } : {}),
        ...(event.phase ? { phase: event.phase } : {}), ...delta } : null;
    }
    case 'tool-call':
      return {
        kind: event.kind,
        turnId: event.turnId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        input: jsonValue(event.toolInput),
      };
    case 'mcp-tool-usage':
      return { kind: event.kind, turnId: event.turnId, window: event.window,
        ...(event.queuedTurnCount === undefined ? {} : { queuedTurnCount: event.queuedTurnCount }),
        coverage: event.coverage, servers: event.servers };
    case 'skill-usage':
      return { kind: event.kind, turnId: event.turnId, skills: event.skills,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}) };
    case 'tool-progress':
      return {
        kind: event.kind,
        turnId: event.turnId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        toolCallId: event.toolCallId,
        progress: jsonValue(event.progress),
      };
    case 'tool-result':
      return {
        kind: event.kind,
        turnId: event.turnId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        toolCallId: event.toolCallId,
        output: jsonValue(event.output),
        ...(event.isError === true ? { isError: true } : {}),
      };
    case 'session-id-publish': {
      // Claude minted this id and `--resume` receives it verbatim, so only
      // presence is decided here; `nativeSessionLogPath` below is a Happier-read
      // filesystem path and keeps its own canonicalization.
      const providerSessionId = readClaudeProviderIdentityValue(event.publishedSessionId);
      if (!providerSessionId) return null;
      const nativeSessionLogPath = typeof event.nativeSessionLogPath === 'string'
        ? event.nativeSessionLogPath.trim()
        : '';
      return {
        kind: 'provider-session-id',
        providerSessionId,
        ...(nativeSessionLogPath ? { nativeSessionLogPath } : {}),
      };
    }
    case 'transcript-message-retracted':
      return { kind: event.kind, turnId: event.turnId, messageIds: event.messageIds };
    case 'transcript-agent-message-committed': {
      const message = committedMessage(event);
      return message
        ? { kind: 'transcript-message-committed', messageId: event.localId,
          ...(event.streamMessageId ? { streamMessageId: event.streamMessageId } : {}),
          ...(event.phase ? { phase: event.phase } : {}),
          ...(event.turnId ? { turnId: event.turnId } : {}),
          ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
          ...(typeof event.meta?.sidechainAssistantModelId === 'string'
            ? { sidechainAssistantModelId: event.meta.sidechainAssistantModelId } : {}),
          ...message }
        : null;
    }
    case 'backend-error':
      return null;
    default:
      return null;
  }
}

function sendFailure(
  status: 'rejected' | 'unavailable' | 'unsupported',
  message?: string,
  retryable = status === 'unavailable',
  code?: string,
  error?: unknown,
  providerDiagnostic?: PluginDiagnosticData,
): Exclude<Awaited<ReturnType<AgentSessionRuntime['send']>>, { status: 'admitted' }> {
  return {
    status,
    retryable,
    diagnostic: providerDiagnostic ?? diagnostic(code ?? `claude_send_${status}`, message ?? `Claude input was ${status}.`, error),
  };
}

async function prepareClaudeInputPermission(
  operations: ClaudeNativeSessionOperations,
  permissionIntent: AgentPermissionIntent,
): Promise<ReturnType<typeof sendFailure> | undefined> {
  try {
    const update = await operations.updateProviderConfiguration({ permissionMode: permissionIntent });
    // The terminal keeps the mode pending and verifies it before writing the prompt.
    const queuedForSafeWindow = update?.status === 'applied' && update.timing === 'queued_until_safe_window';
    if (!queuedForSafeWindow && !isRuntimeConfigUpdateOutcomeApplied(update)) {
      return sendFailure(update?.status === 'unsupported' ? 'unsupported' : 'rejected',
        'Claude could not apply the admitted input permission policy.', false,
        'execution_run_permission_intent_rejected', update);
    }
  } catch (error) {
    return sendFailure('rejected', 'Claude could not apply the admitted input permission policy.', false,
      'execution_run_permission_intent_rejected', error);
  }
  return undefined;
}

function finishClaudeProviderInput(
  request: Parameters<AgentSessionRuntime['send']>[0],
  outcome: ClaudeRuntimePromptSubmissionOutcome,
  emit: (event: NativeSessionEventInput) => void,
  replay: () => void,
  failureEvent: NativeSessionEventInput | undefined,
): Awaited<ReturnType<AgentSessionRuntime['send']>> {
  if (outcome.kind === 'accepted') {
    publishAgentSessionInputCustody(request, { kind: 'accepted' }, emit, replay);
    return { status: 'admitted' };
  }
  if (outcome.kind === 'custody_observed') {
    replay();
    return { status: 'admitted' };
  }
  // The transport can close before acknowledging the prompt, after Claude gave the turn's failure.
  const providerDiagnostic = !outcome.code && failureEvent?.kind === 'turn-failed' ? failureEvent.diagnostic : undefined;
  if (outcome.kind === 'rejected_before_effect') {
    const failure = sendFailure(
      outcome.code === 'claude_image_input_unsupported' ? 'unsupported' : 'rejected',
      outcome.reason, outcome.retryable ?? true, outcome.code, outcome, providerDiagnostic,
    );
    // The host lets this message wait for its own turn, so nothing about it is refused.
    if (outcome.code === 'native_steer_requires_turn_admission') {
      replay();
      return failure;
    }
    publishAgentSessionInputCustody(request, { kind: 'rejected', ...failure }, emit, replay);
    return failure;
  }
  const failure = sendFailure('unavailable', outcome.reason, undefined, undefined, outcome, providerDiagnostic);
  publishAgentSessionInputCustody(request, { kind: 'unknown', diagnostic: failure.diagnostic }, emit, replay);
  return failure;
}

function acceptsClaudeImageInput(
  operations: ClaudeNativeSessionOperations,
  inputFiles: AgentSessionRuntimeContext['session']['services']['inputFiles'],
): boolean {
  return operations.promptCustody !== 'unified_terminal' || inputFiles !== undefined;
}

async function submitClaudeProviderInput(
  operations: ClaudeNativeSessionOperations,
  request: Parameters<AgentSessionRuntime['send']>[0],
  options?: Parameters<AgentSessionRuntime['send']>[1] & Readonly<{
    inputFiles?: AgentSessionRuntimeContext['session']['services']['inputFiles'];
    modelImageInput?: AgentModelImageInput;
  }>,
): Promise<ClaudeRuntimePromptSubmissionOutcome> {
  const structuredInput = request.input.structuredInput;
  const structured = structuredInput && typeof structuredInput === 'object' && !Array.isArray(structuredInput)
    ? structuredInput as Readonly<Record<string, unknown>> : null;
  let terminalImages: ClaudeRuntimePromptSendMeta['terminalImages'];
  if (operations.promptCustody === 'unified_terminal') {
    const { inputFiles, modelImageInput, signal } = options ?? {};
    const references = readAgentInputImageReferences(structuredInput);
    try {
      assertAgentModelAcceptsImageInput(references, { modelImageInput });
      if (references?.length && !acceptsClaudeImageInput(operations, inputFiles)) {
        return { kind: 'rejected_before_effect', code: 'claude_image_input_unsupported', reason: 'The terminal image service is unavailable.' };
      }
      if (references?.length && /^\s*[!/]/u.test(request.input.text)) {
        return { kind: 'rejected_before_effect', code: 'claude_image_input_unsupported', retryable: false, reason: 'Claude terminal commands cannot send image attachments.' };
      }
      const verifiedImages = await resolveVerifiedAgentInputImages(references, inputFiles, { signal });
      terminalImages = verifiedImages.map(({ mimeType, base64 }) => ({ mimeType, base64 }));
    } catch (error) {
      if (!(error instanceof AgentInputImageUnavailableError)) throw error;
      return projectClaudeImageInputRefusal(error);
    }
  }
  const skillReferences: Readonly<{ name: string; path: string }>[] = [];
  for (const value of Array.isArray(structured?.skillMentions) ? structured.skillMentions : []) {
    const item = metadataRecord(value);
    const name = readString(item.name);
    if (!name) continue;
    const path = readString(item.path);
    if (!path) return { kind: 'rejected_before_effect', code: 'claude_skill_source_unavailable',
      reason: 'Claude could not identify the source of an explicitly requested skill.' };
    skillReferences.push({ name, path });
  }
  // Explicit selections are user invocations, including skills the model-side
  // Skill tool cannot invoke. Preserve the request; send references, never bodies.
  const prompt = skillReferences.length ? `${request.input.text}\n\n<explicit_skill_invocations>\nThe user explicitly requested each skill below. Read each source file and follow its instructions, including user-only skills.\n${JSON.stringify(skillReferences)}\n</explicit_skill_invocations>` : request.input.text;
  const meta = {
    localId: request.inputIds[0] ?? null,
    localIds: [...request.inputIds],
    ...(structuredInput === undefined ? {} : { structuredInput }),
    ...(terminalImages?.length ? { terminalImages } : {}),
    ...(request.input.outputSchema === undefined ? {} : { outputSchema: request.input.outputSchema }),
  };
  if (request.delivery.kind === 'steer') {
    return await operations.steerProviderTurn(prompt, {
      ...meta,
      ...(request.steerTiming ? { steerTiming: request.steerTiming } : {}),
    });
  }
  operations.beginProviderTurn(request.delivery.turnId);
  return await operations.sendProviderTurnPrompt(prompt, meta);
}

function readClaudeSessionCompactionCapability(mode: 'agentSdk' | 'unifiedTerminal') {
  return AGENT_DEFINITION.core.runtimeKinds.byKind[mode].overrides.sessionCapabilities.compaction;
}

/** A release in progress is shared, a finished one isn't repeated, and one that failed can be tried again. */
function createClaudeRelease(
  release: (reason?: AgentSessionDisposeReason) => Promise<void>,
): (reason?: AgentSessionDisposeReason) => Promise<void> {
  let attempt: Promise<void> | null = null;
  return reason => attempt ??= release(reason).catch((error: unknown) => {
    attempt = null;
    throw error;
  });
}

type ClaudeObservedContext = ClaudeContextUsageObservation['contextSnapshot'];

function projectClaudeUsageObservation(
  observation: ClaudeRuntimeUsageObservation,
  nameContextModel: (context: ClaudeObservedContext) => ClaudeObservedContext,
) {
  if (!('tokens' in observation)) {
    // A Session persists this id in the clear. Keep the native result or compaction id private.
    const sampleKey = observation.sampleId
      ? createHash('sha256').update(JSON.stringify([observation.source, observation.sampleId])).digest('hex')
      : randomUUID();
    return {
      emittedAtMs: observation.contextSnapshot.observedAtMs,
      kind: 'usage-observed' as const,
      observationId: `claude-context-${sampleKey}`,
      source: observation.source,
      scope: 'session_cumulative' as const,
      context: nameContextModel(observation.contextSnapshot),
    };
  }
  const nativeSessionId = readClaudeProviderIdentityValue(observation.nativeSessionId);
  const observationId = `claude-usage-${observation.nativeRecordId ?? randomUUID()}`;
  return {
    emittedAtMs: observation.observedAtMs,
    kind: 'usage-observed' as const,
    observationId,
    accounting: {
      ...(nativeSessionId ? { nativeSessionId } : {}),
      ...(nativeSessionId && observation.nativeRecordId ? { replayObservationId: observationId } : {}),
      ...(observation.inferenceId ? { inferenceId: observation.inferenceId } : {}),
      ...readClaudeUsageAccounting(observation),
    },
    source: observation.source,
    scope: observation.scope,
    ...(observation.scope === 'turn_delta' && observation.turnId ? { turnId: observation.turnId } : {}),
    ...(observation.modelId ? { modelId: observation.modelId } : {}),
    tokens: observation.tokens,
    ...(observation.cost ? { cost: observation.cost } : {}),
    ...(observation.contextSnapshot ? { context: nameContextModel(observation.contextSnapshot) } : {}),
    ...(observation.promptCache ? { promptCache: observation.promptCache } : {}),
  };
}

/**
 * Native AgentRuntime projection over Claude's provider operations. This consumes the operation
 * owner directly: the reachable native path never constructs or adapts a predecessor session
 * runtime carrier.
 */
function projectAvailableCommands(commands: readonly ClaudeNativeCommand[]) {
  return commands.map(({ name, description }) => description === undefined ? { name } : { name, description });
}

export function createClaudeNativeSessionRuntimeFromOperations(
  operations: ClaudeNativeSessionOperations,
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  onDispose?: () => void | Promise<void>,
): AgentSessionRuntime {
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let availableCommands: ReturnType<typeof projectAvailableCommands> | undefined;
  let commandAliases: ClaudeNativeCommand[] = [];
  let sequence = 0;
  let disposed = false;
  const release = createClaudeRelease(async (reason) => {
    try {
      await operations.disposeProviderSession(reason ?? 'runtime_recovery');
    } finally {
      await onDispose?.();
    }
  });
  let appliedConfiguration = request.configuration;
  let currentProviderBinding = request.providerBinding;
  let bufferedEvents: AgentSessionPreAdmissionBuffer<NativeSessionEventInput> | null = null;
  /** The turn of the message being sent. Null for a steer: it can't revoke anything, so the order is kept instead. */
  let bufferedTurnId: string | null = null;
  let withheldActivity = false;
  let currentActivity: Extract<AgentSessionRuntimeEvent, { kind: 'runtime-activity-snapshot' }> | null = null;
  // Configuration chooses the next launch; only native evidence reports the running model.
  let currentModelId: string | null = null;
  const terminalPromptDeliveriesByInputId = new Map<string, ClaudeTerminalPromptDelivery>();
  const unifiedPromptAcceptanceOperations =
    operations.promptCustody === 'unified_terminal' ? operations : null;
  const supportsEffort = operations.supportsEffort === true;
  let observedEffort: Readonly<{ modelId: string; value: string }> | null = null;
  const projectRuntimeModel = (model: AgentSessionModel): AgentSessionModel => {
    if (supportsEffort) return model;
    const { modelOptions: _effortOptions, ...modelWithoutEffortOptions } = model;
    const retainedOptions = (model.modelOptions ?? []).filter(
      (option) => option.id !== 'reasoning_effort' && option.id !== 'ultracode',
    );
    return {
      ...modelWithoutEffortOptions,
      ...(retainedOptions.length > 0 ? { modelOptions: retainedOptions } : {}),
      suppressedModelOptionIds: ['reasoning_effort', 'ultracode'],
    };
  };
  let models: readonly AgentSessionModel[] = currentProviderBinding
    ? [projectRuntimeModel(currentProviderBinding.model)]
    : CLAUDE_STATIC_MODELS.map((model) => projectRuntimeModel({
        id: model.id,
        name: model.name,
        ...(model.description ? { description: model.description } : {}),
        ...(model.contextWindowTokens ? { contextWindowTokens: model.contextWindowTokens } : {}),
        ...(model.extendedContextModelId
          ? { extendedContextModelId: model.extendedContextModelId }
          : {}),
        // The native query publishes the applied effort separately from the offered catalog values.
        ...(model.modelOptions ? { modelOptions: model.modelOptions.map(option => option.id === 'reasoning_effort'
          ? { ...option, currentValue: null } : option) } : {}),
        ...(model.capabilities ? { capabilities: model.capabilities } : {}),
      }));
  const modelListeners = new Set<(snapshot: ReturnType<typeof readModels>) => void>();
  let speedEvidence: ClaudeSpeedEvidence | null = null;
  const selectedKeyCatalogConfidence = request.connectedAccounts?.some(row => row.purpose === CLAUDE_KIMI_PURPOSE)
    ? 'account_unverified' as const : undefined;
  const withObservedEffort = (model: AgentSessionModel, value: string | null): AgentSessionModel => model.modelOptions
    ? { ...model, modelOptions: model.modelOptions.map(option => option.id === 'reasoning_effort'
      ? { ...option, currentValue: value } : option) }
    : model;
  const projectSpeed = (model: AgentSessionModel, binding: AgentSessionProviderBinding | undefined): AgentSessionModel => {
    if (!speedEvidence) return model;
    if (!binding && speedEvidence.supportedModels.has(model.id)) {
      return withClaudeSpeedOption(model, model.id === currentModelId ? speedEvidence.observedSpeed : 'standard');
    }
    const modelOptions = model.modelOptions?.filter(option => option.id !== CLAUDE_SPEED_OPTION_ID);
    return {
      ...model,
      ...(modelOptions ? { modelOptions } : {}),
      suppressedModelOptionIds: [...(model.suppressedModelOptionIds ?? []), CLAUDE_SPEED_OPTION_ID],
    };
  };
  function readModels() {
    const binding = currentProviderBinding;
    const effort = binding ? null : observedEffort;
    const currentBinding = binding && (currentModelId === null || currentModelId === binding.model.id) ? binding : null;
    const boundEffort = observedEffort?.modelId === currentBinding?.model.id ? observedEffort?.value ?? null : null;
    const currentReasoningEffort = currentBinding?.connectionId
      ? { modelId: currentBinding.model.id, providerConnectionId: currentBinding.connectionId, value: boundEffort }
      : undefined;
    // A shared model publishes its running controls alongside the offered catalog.
    const sharedModel = currentBinding?.source?.kind === 'team_resource'
      ? models.find(model => model.id === currentBinding.model.id)
      : undefined;
    return {
      // Unbound Sessions still take their active option values from the native catalog.
      models: models.map(model => projectSpeed(
        effort && (model.id === effort.modelId || model.extendedContextModelId === effort.modelId)
          ? withObservedEffort(model, effort.value) : model,
        binding,
      )),
      observedAt: 0,
      currentModelId,
      ...(sharedModel ? { currentModel: projectSpeed(withObservedEffort(sharedModel, boundEffort), binding) } : {}),
      ...(currentReasoningEffort ? { currentReasoningEffort } : {}),
      ...(currentModelId === null ? {} : { currentModelEvidence: 'provider_observed' as const }),
      ...(selectedKeyCatalogConfidence ? { catalogConfidence: selectedKeyCatalogConfidence } : {}),
    };
  }
  const publishModels = (): void => {
    const snapshot = readModels();
    for (const listener of modelListeners) listener(snapshot);
  };
  const { emit, prepareReplay } = createAgentSessionPreAdmissionOutput((event, emittedAtMs = Date.now()) => {
    const published = Object.freeze({
      ...event,
      sequence: ++sequence,
      sessionId: request.sessionId,
      emittedAtMs,
    }) as AgentSessionRuntimeEvent;
    for (const listener of listeners) listener(published);
  });
  const readTerminalPromptDelivery = (
    identity: ClaudeUnifiedPromptDeliveryIdentity,
  ): ClaudeTerminalPromptDelivery | null => {
    for (const inputId of identity.localIds ?? []) {
      const delivery = terminalPromptDeliveriesByInputId.get(inputId);
      if (delivery) return delivery;
    }
    return null;
  };
  const clearTerminalPromptDelivery = (delivery: ClaudeTerminalPromptDelivery): void => {
    for (const inputId of delivery.inputIds) {
      if (terminalPromptDeliveriesByInputId.get(inputId) === delivery) {
        terminalPromptDeliveriesByInputId.delete(inputId);
      }
    }
  };
  const acceptTerminalPromptDelivery = (identity: ClaudeUnifiedPromptDeliveryIdentity): string | undefined => {
    const delivery = readTerminalPromptDelivery(identity);
    if (!delivery || delivery.decision !== null) return;
    delivery.decision = { kind: 'accepted' };
    clearTerminalPromptDelivery(delivery);
    delivery.replayAllowed = publishAgentSessionInputCustody(delivery, { kind: 'accepted' }, emit);
    return delivery.delivery.turnId;
  };
  const rejectTerminalPromptDelivery = (
    identity: ClaudeUnifiedPromptDeliveryIdentity,
    reason = 'Claude rejected the input before provider custody.',
    error?: unknown,
    code?: ClaudeUnifiedPromptDeliveryOutcome['code'] | 'runtime_config_blocked',
    retryable = !(error instanceof Error && 'retryable' in error && error.retryable === false),
  ): void => {
    const delivery = readTerminalPromptDelivery(identity);
    if (!delivery || delivery.decision !== null) return;
    const startupCode = error instanceof PluginError && error.code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
      ? error.code : undefined;
    const failure = sendFailure('rejected', reason, retryable, code ?? startupCode, error);
    delivery.decision = { kind: 'rejected_before_effect', failure };
    clearTerminalPromptDelivery(delivery);
    delivery.replayAllowed = publishAgentSessionInputCustody(delivery, { kind: 'rejected', ...failure }, emit);
  };
  const markTerminalPromptCustodyUnknown = (
    identity: ClaudeUnifiedPromptDeliveryIdentity,
    reason = 'Claude prompt transport may have occurred, but completion is unknown.',
  ): void => {
    const delivery = readTerminalPromptDelivery(identity);
    if (!delivery || delivery.decision !== null) return;
    const failure = sendFailure('unavailable', reason);
    delivery.decision = { kind: 'effect_may_have_occurred', failure };
    clearTerminalPromptDelivery(delivery);
    delivery.replayAllowed = publishAgentSessionInputCustody(delivery, { kind: 'unknown', diagnostic: failure.diagnostic }, emit);
  };
  unifiedPromptAcceptanceOperations?.setOnPromptAcceptedByProvider(acceptTerminalPromptDelivery);
  unifiedPromptAcceptanceOperations?.setOnPromptTerminallyRejectedBeforeProvider(
    (identity) => {
      if (identity.deliveryBlockedReason === 'runtime_config_blocked') {
        rejectTerminalPromptDelivery(identity, "Claude's terminal could not apply the requested session configuration.",
          undefined, identity.deliveryBlockedReason);
      } else {
        rejectTerminalPromptDelivery(identity);
      }
    },
  );
  unifiedPromptAcceptanceOperations?.setOnPromptDeliveryOutcome((outcome) => {
    if (outcome.type === 'provider_accepted') {
      acceptTerminalPromptDelivery(outcome);
    } else if (outcome.type === 'rejected_before_write' || outcome.type === 'steer_not_received') {
      rejectTerminalPromptDelivery(outcome, outcome.reason, outcome.error, outcome.code, outcome.retryable);
    } else if (outcome.type === 'possible_write') {
      markTerminalPromptCustodyUnknown(outcome, outcome.reason);
    }
  });
  const releaseBufferedEvents = (sendEvents = bufferedEvents): (() => void) => {
    // A steer settled only after the next message was sent holds nothing back any more.
    if (sendEvents !== bufferedEvents) return () => undefined;
    const replay = prepareReplay(bufferedEvents, emit);
    bufferedEvents = null;
    return () => { withheldActivity = false; replay(); };
  };
  const enqueueOrEmit = (event: NativeSessionEventInput, emittedAtMs: number): void => {
    // Claude can still be finishing a turn it started itself when it receives the next message.
    // Nothing of that turn may be lost when the message is refused.
    if (!bufferedEvents || isClaudeEventFromAnotherTurn(event, bufferedTurnId)) {
      emit(event, emittedAtMs);
      return;
    }
    // Claude may read a steer only in a later turn, or never. The host learns of that turn when it starts.
    if (bufferedTurnId === null && event.kind === 'turn-start') {
      releaseBufferedEvents()();
      emit(event, emittedAtMs);
      return;
    }
    bufferedEvents.admit(event);
  };
  const runtimeAuthServiceId = readClaudeConnectedServiceRuntimeServiceFromEnv(request.launchEnvironment?.values);
  const unsubscribeEvents = operations.subscribeProviderEvents((event) => {
    if (event.kind === 'available-commands') {
      const commands = operations.promptCustody === 'unified_terminal'
        ? retainClaudeNativeCommandAliases(event.commands, commandAliases)
        : event.commands;
      commandAliases = commands.filter(command => command.canonicalName);
      availableCommands = projectAvailableCommands(commands);
      emit({ kind: 'available-commands', commands: availableCommands }, event.emittedAtMs);
      return;
    }
    const mapped = mapEvent(event, runtimeAuthServiceId, event.kind === 'turn-failed' ? operations.runtimeAuthIdentity?.readFailure(event.issue.occurredAt, operations.readProviderIdentity().sessionId) : undefined);
    if (mapped) enqueueOrEmit(mapped, event.emittedAtMs);
  });
  const publishWithheldActivity = (): void => {
    if (!withheldActivity || !currentActivity) return;
    withheldActivity = false;
    const { sequence: _sequence, sessionId: _sessionId, emittedAtMs, ...activity } = currentActivity;
    emit(activity, emittedAtMs);
  };
  const unsubscribeActivity = operations.subscribeCanonicalAgentSessionEvents?.((event) => {
    if (event.kind === 'runtime-activity-snapshot') {
      currentActivity = event;
      withheldActivity = bufferedEvents !== null;
    }
    const { sequence: _sequence, sessionId: _sessionId, emittedAtMs, ...input } = event;
    if (input.kind === 'runtime-ended') {
      // Process lifetime outlives the outcome of an individual Send.
      publishWithheldActivity();
      emit(input, emittedAtMs);
      return;
    }
    enqueueOrEmit(input, emittedAtMs);
  }) ?? (() => undefined);
  const pendingProviderModelUpdates = new Set<{ modelId: string }>();
  type UpdateConfiguration = NonNullable<AgentSessionRuntime['updateConfiguration']>;
  const trackPendingProviderModel = (update: UpdateConfiguration): UpdateConfiguration => async (configuration) => {
    const nextModelId = configuration.providerBinding?.model.id;
    if (!unifiedPromptAcceptanceOperations || !currentProviderBinding || !nextModelId
      || nextModelId === currentProviderBinding.model.id) {
      return update(configuration);
    }
    const pending = { modelId: nextModelId };
    pendingProviderModelUpdates.add(pending);
    try {
      return await update(configuration);
    } finally {
      pendingProviderModelUpdates.delete(pending);
    }
  };
  const nameRunningModel = (observedModelId: string): string => {
    const asked = currentProviderBinding?.model.id ?? appliedConfiguration?.model.value;
    if (asked === observedModelId) return observedModelId;
    // The terminal can confirm the requested model before its Provider binding is applied.
    for (const { modelId } of pendingProviderModelUpdates) {
      if (modelId === observedModelId) return observedModelId;
    }
    return CLAUDE_STATIC_MODELS.find(model => model.aliases?.includes(observedModelId))?.id ?? observedModelId;
  };
  const nameContextModel = <T extends Readonly<{ modelId: string | null }>>(snapshot: T): T => (
    snapshot.modelId ? { ...snapshot, modelId: nameRunningModel(snapshot.modelId) } : snapshot
  );
  const unsubscribeEffectiveModel = operations.subscribeEffectiveModel?.((evidence: ClaudeEffectiveModelEvidence) => {
    const modelId = nameRunningModel(evidence.modelId.trim());
    if (!modelId || disposed) return;
    const previousModelId = currentModelId;
    const previousEffort = observedEffort?.value;
    currentModelId = modelId;
    const index = models.findIndex((model) => model.id === modelId);
    const previous = index >= 0 ? models[index] : undefined;
    const variant = models.find(model => model.extendedContextModelId === modelId);
    const reasoningEffort = evidence.reasoningEffort?.trim();
    if (observedEffort?.modelId !== modelId) observedEffort = null;
    if (reasoningEffort) observedEffort = { modelId, value: reasoningEffort };
    const next = projectRuntimeModel({
      ...(previous ?? {}),
      ...(!previous && variant?.modelOptions ? { modelOptions: variant.modelOptions } : {}),
      id: modelId,
      name: resolveModelDisplayName({
        id: modelId, name: evidence.displayName?.trim() || previous?.name,
      }, CLAUDE_STATIC_MODELS),
      ...(evidence.contextWindowTokens !== null && evidence.contextWindowTokens !== undefined
        ? { contextWindowTokens: evidence.contextWindowTokens }
        : {}),
    });
    const modelChanged = !isDeepStrictEqual(previous, next);
    if (modelChanged) {
      models = index >= 0
        ? models.map((model, modelIndex) => modelIndex === index ? next : model)
        : [...models, next];
    }
    if (modelChanged || previousModelId !== currentModelId || previousEffort !== observedEffort?.value) publishModels();
  }) ?? (() => undefined);
  const unsubscribeSpeed = operations.subscribeSpeed?.(evidence => {
    if (disposed) return;
    speedEvidence = evidence;
    publishModels();
  });
  const unsubscribeUsageObservation = operations.subscribeUsageObservation?.((observation) => {
    if (disposed) return;
    const { emittedAtMs, ...event } = projectClaudeUsageObservation(observation, nameContextModel);
    emit(event, emittedAtMs);
  }) ?? (() => undefined);
  const activeInputBinding = context.session.services.activeInput.bind({
    isTurnInFlight: () => operations.isTurnInFlight?.() === true,
    waitForInputReady: async () => {
      try {
        await operations.waitForProviderTurnCompletion({ timeoutMs: null });
      } catch {
        // A failed native turn still releases its transport. Host lifecycle
        // and custody checks decide whether another input remains admissible.
      }
    },
    canSteer: () => operations.canSteerPrompt?.() === true,
    canInterruptForPendingInput: () => operations.canInterruptForPendingInput?.() !== false,
    onPromptQueued: () => { operations.notifyPromptQueuedDuringTurn?.(); },
    onInputRetired: (inputId) => {
      const delivery = terminalPromptDeliveriesByInputId.get(inputId);
      if (!delivery || delivery.decision !== null) return;
      terminalPromptDeliveriesByInputId.delete(inputId);
      if (delivery.inputIds.some((id) => terminalPromptDeliveriesByInputId.has(id))) return;
      unifiedPromptAcceptanceOperations?.retirePendingInputs(delivery.inputIds, delivery.delivery.turnId);
    },
    applyPermissionIntentDuringTurn: async (permissionIntent) => {
      const apply = operations.applyConfigDeltaInFlight;
      return apply
        ? await apply({ permissionMode: permissionIntent })
        : { status: 'unsupported', reason: 'claude_in_flight_configuration_unavailable' };
    },
    clearTerminalComposer: async (clearRequest) => {
      const clear = operations.clearTerminalComposer;
      return clear
        ? await clear({
            sessionId: request.sessionId,
            ...(clearRequest.expectedStateAtMs !== undefined
              ? { expectedStateAtMs: clearRequest.expectedStateAtMs }
              : {}),
          })
        : { ok: false, status: 'unsupported', error: 'claude_terminal_composer_clear_unavailable' };
    },
    interruptPendingInputAndRun: async (interruptRequest) => {
      const interrupt = operations.interruptPendingInputAndRun;
      return interrupt
        ? await interrupt({
            sessionId: request.sessionId,
            localId: interruptRequest.localId,
            ...(interruptRequest.expectedStateAtMs !== undefined
              ? { expectedStateAtMs: interruptRequest.expectedStateAtMs }
              : {}),
          })
        : {
            ok: false,
            status: 'unsupported',
            localId: interruptRequest.localId,
            error: 'claude_pending_input_interrupt_unavailable',
          };
    },
  });
  unifiedPromptAcceptanceOperations?.publishInitialSteerStatus();
  operations.setSteerAvailabilityListener?.((steerAvailable) => {
    try {
      context.session.services.activeInput.publishStatus({
        steerAvailable,
        steerUnavailableReason: steerAvailable ? null : 'turn_settling',
        stateUpdatedAtMs: Date.now(),
        terminalComposerDraftPresent: false,
        terminalComposerClearSupported: false,
        inFlightConfigurationApplySupported: false,
        pendingInputInterruptAndRunLocalId: null,
        pendingInputInterruptAndRunStateAt: null,
      });
    } catch {
      // Publication can retire before the SDK finishes its current turn.
      context.services?.logger.debug('Claude SDK active-input status publication unavailable');
    }
  });
  const modelsBinding = context.session.services.models.bind({
    read: readModels,
    subscribe(listener) {
      modelListeners.add(listener);
      listener(readModels());
      return { dispose: () => { modelListeners.delete(listener); } };
    },
  });
  // Claude minted this id; presence only, bytes preserved.
  const initialProviderSessionIdRaw = operations.readProviderIdentity().sessionId;
  const initialProviderSessionId = readClaudeProviderIdentityValue(initialProviderSessionIdRaw) ?? undefined;
  const sourceRuntimeDescriptor = request.runtimeDescriptorV1 ?? {
    v: 1 as const,
    agentId: 'claude',
    agent: { backendMode: unifiedPromptAcceptanceOperations ? 'unifiedTerminal' : 'agentSdk' },
  };
  const sourceRuntimeAgent = readClaudeRuntimeDescriptorAgent(sourceRuntimeDescriptor);
  const launchEnvironment = resolveClaudeNativeBaseLaunchEnvironment({
    launchEnvironment: request.launchEnvironment,
    exec: context.services?.exec,
  });
  const configDir = resolveClaudeConfigDir(launchEnvironment);
  const runtimeDescriptorV1 = sourceRuntimeDescriptor
    && sourceRuntimeAgent
    && typeof sourceRuntimeAgent === 'object'
    ? Object.freeze({
        ...sourceRuntimeDescriptor,
        agent: Object.freeze({
          ...sourceRuntimeAgent,
          ...(operations.codeModeActive === true ? { codeModeActive: true } : {}),
          configDir,
        }),
      })
    : undefined;

  return {
    ...(request.kind === 'resume' && !context.session.services.nativeLaunch?.separateNativeIdentity ? {
      async readResumedConversationTitle(signal: AbortSignal) {
        const transcript = await lookupClaudeJsonlSessionFile({
          source: { kind: 'claudeConfig', configDir, projectId: resolveClaudeProjectId(request.cwd) },
          env: launchEnvironment,
          remoteSessionId: request.providerSessionId,
          signal,
        });
        if ('code' in transcript) {
          if (transcript.code === 'transcript_missing') return null;
          throw new Error(`Claude resume title lookup failed (${transcript.code})`);
        }
        const { readClaudeJsonlSessionTitleWithIndex } = await import('../surfaces/sessions/external/metadata.js');
        const result = await readClaudeJsonlSessionTitleWithIndex({
          filePath: transcript.filePath, remoteSessionId: request.providerSessionId, signal,
        });
        return result.title === null ? null : { title: result.title, source: result.titleSource };
      },
    } : {}),
    describeExternalTranscriptSource: ({ providerSessionId, nativeSessionLogPath }) => nativeSessionLogPath
      ? describeOpenedClaudeTranscriptSource(configDir, providerSessionId, nativeSessionLogPath)
      : undefined,
    ...(operations.awaitEagerStartup ? { awaitEagerStartup: operations.awaitEagerStartup } : {}),
    ...(operations.confirmsMissingNativeState ? { confirmsMissingNativeState: operations.confirmsMissingNativeState } : {}),
    nativeGoalControlsSupported: typeof operations.setGoal === 'function' && typeof operations.clearGoal === 'function',
    ...(operations.conversationRollback ? { conversationRollback: operations.conversationRollback } : {}),
    ...(operations.compact ? { compact: operations.compact } : {}),
    ...(operations.controlNativeSubagent ? { controlNativeSubagent: operations.controlNativeSubagent } : {}),
    ...(request.skills ? { skillsDelivered: true } : {}),
    ...(operations.refreshSkills ? {
      refreshSkills: async (...args: Parameters<NonNullable<AgentSessionRuntime['refreshSkills']>>) => {
        if (disposed) throw new Error('Claude runtime is disposed.');
        return await operations.refreshSkills!(...args);
      },
    } : {}),
    runtimeCapabilities: {
      sessionCapabilities: {
        ...AGENT_DEFINITION.core.sessionCapabilities,
        ...AGENT_DEFINITION.core.runtimeKinds.byKind[unifiedPromptAcceptanceOperations ? 'unifiedTerminal' : 'agentSdk']
          .overrides.sessionCapabilities,
      },
      providerContinuations: { supported: true },
      ...(unifiedPromptAcceptanceOperations ? { localControl: { supported: false } } : {}),
      backend: { session: { media: { acceptsImageInput: { supported: acceptsClaudeImageInput(operations, context.session.services.inputFiles) } } } },
    },
    ...(operations.prepareTerminalPresentation ? {
      async prepareTerminalPresentation(presentationRequest: Parameters<NonNullable<AgentSessionRuntime['prepareTerminalPresentation']>>[0]) {
        if (disposed) throw new Error('Claude runtime is disposed.');
        return await operations.prepareTerminalPresentation!(presentationRequest);
      },
    } : {}),
    ...(operations.observeTerminalExecution ? {
      observeTerminalExecution: (input: Parameters<NonNullable<AgentSessionRuntime['observeTerminalExecution']>>[0]) =>
        operations.observeTerminalExecution!(input),
    } : {}),
    ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
    ...(operations.observeSourceTranscript ? {
      observeSourceTranscript: async (input: Parameters<NonNullable<AgentSessionRuntime['observeSourceTranscript']>>[0]) => {
        if (disposed) return;
        const currentNativeSessionId = operations.readProviderIdentity().sessionId;
        const identity = !currentNativeSessionId || currentNativeSessionId === input.providerSessionId
          ? operations.runtimeAuthIdentity?.observeSource(input) : null;
        if (identity) enqueueOrEmit({kind: 'connected-account-identity-observed',
          service: {pluginId: 'happier.agent.claude', localId: 'claude-subscription'}, ...identity}, identity.observedAtMs);
        const { publishHistorical, ...observation } = input;
        await operations.observeSourceTranscript?.({
          ...observation,
          ...(publishHistorical ? { publishHistorical: async (event) => {
            if (event.kind === 'transcript-user-text') {
              await publishHistorical({ kind: 'transcript-message-committed', role: 'user', messageId: event.localId,
                text: event.text, emittedAtMs: event.emittedAtMs });
              return;
            }
            const mapped = mapEvent(event, null);
            if (!mapped || (mapped.kind !== 'tool-result' && mapped.kind !== 'transcript-message-committed'
              && !(mapped.kind === 'context-compaction' && mapped.phase === 'completed'))) {
              throw new Error('Claude historical source emitted an unsupported event.');
            }
            const { turnId: _turnId, ...sourceEvent } = mapped;
            await publishHistorical({ ...sourceEvent, emittedAtMs: event.emittedAtMs });
          } } : {}),
        });
      },
    } : {}),
    async connectedServiceApplicationSettled() {
      await operations.connectedServiceApplicationSettled?.();
    },
    async send(nativeRequest, options) {
      if (disposed) return sendFailure('unavailable', 'Claude runtime is disposed.');
      if (options?.permissionIntent !== undefined) {
        const refusal = await prepareClaudeInputPermission(operations, options.permissionIntent);
        if (refusal) return refusal;
      }
      if (bufferedEvents) releaseBufferedEvents()();
      bufferedTurnId = nativeRequest.delivery.kind === 'steer' ? null : nativeRequest.delivery.turnId;
      const sendEvents = bufferedEvents = createAgentSessionPreAdmissionBuffer<NativeSessionEventInput>({
        turnId: nativeRequest.delivery.turnId,
        readEvent: event => event,
      });
      const nativeDelivery: NativeInputAcceptedDelivery = nativeRequest.delivery.kind === 'followUp'
        ? { kind: 'followUp', turnId: nativeRequest.delivery.turnId }
        : nativeRequest.delivery;
      const terminalPromptDelivery: ClaudeTerminalPromptDelivery | null = unifiedPromptAcceptanceOperations
        ? {
            inputIds: nativeRequest.inputIds,
            delivery: nativeDelivery,
            decision: null,
            replayAllowed: false,
          }
        : null;
      if (terminalPromptDelivery) {
        for (const inputId of terminalPromptDelivery.inputIds) {
          terminalPromptDeliveriesByInputId.set(inputId, terminalPromptDelivery);
        }
      }
      if (terminalPromptDelivery) {
        const name = readLeadingSlashCommandName(nativeRequest.input.text);
        const canonical = commandAliases.find(alias => alias.name === name)?.canonicalName;
        if (canonical) {
          // Terminal acceptance records Claude's canonical command even when an alias was typed.
          const text = nativeRequest.input.text.replace(/^(\s*)\/\S+/u, (_, leading: string) => `${leading}/${canonical}`);
          nativeRequest = { ...nativeRequest, input: { ...nativeRequest.input, text } };
        }
      }
      let submissionOutcome: ClaudeRuntimePromptSubmissionOutcome;
      try {
        submissionOutcome = await submitClaudeProviderInput(operations, nativeRequest, {
          ...options,
          inputFiles: context.session.services.inputFiles,
          modelImageInput: currentProviderBinding?.model.capabilities?.imageInput,
        });
      } catch (error) {
        const replay = releaseBufferedEvents(sendEvents);
        if (terminalPromptDelivery?.decision) {
          if (terminalPromptDelivery.replayAllowed) replay();
          return terminalPromptDelivery.decision.kind === 'accepted'
            ? { status: 'admitted' }
            : terminalPromptDelivery.decision.failure;
        }
        if (terminalPromptDelivery) clearTerminalPromptDelivery(terminalPromptDelivery);
        const failure = sendFailure(
          'unavailable',
          error instanceof Error ? error.message : String(error),
          undefined, undefined, error,
        );
        publishAgentSessionInputCustody(nativeRequest, { kind: 'unknown', diagnostic: failure.diagnostic }, emit, replay);
        publishWithheldActivity();
        return failure;
      }
      const failureEvent = submissionOutcome.kind === 'accepted' ? undefined : sendEvents.readTurnFailure();
      const replay = releaseBufferedEvents(sendEvents);
      if (terminalPromptDelivery?.decision) {
        if (terminalPromptDelivery.replayAllowed) replay();
        return terminalPromptDelivery.decision.kind === 'accepted'
          ? { status: 'admitted' }
          : terminalPromptDelivery.decision.failure;
      }
      if (terminalPromptDelivery && submissionOutcome.kind !== 'custody_observed') clearTerminalPromptDelivery(terminalPromptDelivery);
      const result = finishClaudeProviderInput(nativeRequest, submissionOutcome, emit, replay, failureEvent);
      publishWithheldActivity();
      return result;
    },
    async cancel(cancelRequest) {
      try {
        const cancelled = await operations.cancelProviderTurn(cancelRequest.turnId, cancelRequest.reason);
        return cancelled !== false ? { status: 'requested', turnId: cancelRequest.turnId } : { status: 'notRunning' };
      } catch (error) {
        return {
          status: 'unavailable',
          diagnostic: diagnostic(
            'claude_cancel_unavailable',
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    },
    updateConfiguration: trackPendingProviderModel(async (configuration) => {
      if (configuration.mcpToolPolicy !== undefined && !isDeepStrictEqual(configuration.mcpToolPolicy, request.mcpToolPolicy ?? {})) {
        return { status: 'unsupported', diagnostic: diagnostic('claude_mcp_tool_policy_restart_required',
          'Claude MCP tool filters require a native process restart.') };
      }
      if (!isDeepStrictEqual(configuration.allowedTools ?? [], appliedConfiguration?.allowedTools ?? [])
        || (configuration.unlistedTools ?? 'ask') !== (appliedConfiguration?.unlistedTools ?? 'ask')) {
        return { status: 'unsupported', diagnostic: diagnostic('claude_tool_policy_restart_required',
          'Claude native tool availability and permission hooks require a restart when the tool policy changes.') };
      }
      const nextProviderBinding = configuration.providerBinding;
      if (nextProviderBinding && !currentProviderBinding) {
        return {
          status: 'unsupported',
          diagnostic: diagnostic(
            'claude_provider_binding_restart_required',
            'Claude cannot apply a Provider binding to a native session without restarting it.',
          ),
        };
      }
      if (currentProviderBinding) {
        const providerModelChanged = configuration.model.value !== currentProviderBinding.model.id;
        if (providerModelChanged && !nextProviderBinding) {
          return {
            status: 'rejected',
            diagnostic: diagnostic(
              'claude_provider_model_descriptor_required',
              'A Provider-bound Claude model change requires the exact authorized Provider binding.',
            ),
          };
        }
        if (nextProviderBinding && (
          JSON.stringify(nextProviderBinding.source ?? nextProviderBinding.connectionId)
            !== JSON.stringify(currentProviderBinding.source ?? currentProviderBinding.connectionId)
          || !isDeepStrictEqual(
            nextProviderBinding.materialization,
            currentProviderBinding.materialization,
          )
        )) {
          return {
            status: 'unsupported',
            diagnostic: diagnostic(
              'claude_provider_binding_restart_required',
              'Claude requires a restart when the Provider connection or materialization changes.',
            ),
          };
        }
      }
      if (nextProviderBinding && configuration.model.value !== nextProviderBinding.model.id) {
        return {
          status: 'rejected',
          diagnostic: diagnostic(
            'claude_provider_model_descriptor_mismatch',
            'The authorized Provider model descriptor does not match the requested Claude model.',
          ),
        };
      }
      const effectiveProviderBinding = nextProviderBinding ?? currentProviderBinding;
      const previousOptions = appliedConfiguration?.options ?? {};
      const changedOptions = Object.entries(configuration.options).filter(([id, option]) => (
        previousOptions[id]?.value !== option.value
        || previousOptions[id]?.updatedAtMs !== option.updatedAtMs
      ));
      for (const id of Object.keys(previousOptions)) {
        if (!(id in configuration.options)) {
          changedOptions.push([id, { value: null, updatedAtMs: Date.now() }]);
        }
      }
      if (changedOptions.length > 1) {
        return {
          status: 'rejected',
          diagnostic: diagnostic(
            'claude_configuration_option_batch_unsupported',
            'Claude configuration updates must change at most one option at a time.',
          ),
        };
      }
      const changedOption = changedOptions[0];
      if (
        changedOption
        && !supportsEffort
        && (changedOption[0] === 'reasoning_effort' || changedOption[0] === 'ultracode')
      ) {
        return {
          status: 'unsupported',
          diagnostic: diagnostic(
            'claude_effort_unsupported_by_installed_cli',
            'The installed Claude CLI does not expose effort controls.',
          ),
        };
      }
      const providerModelDescriptorChanged = nextProviderBinding !== undefined
        && !isDeepStrictEqual(nextProviderBinding.model, currentProviderBinding?.model);
      if (providerModelDescriptorChanged) {
        const configuredEffort = configuration.options.reasoning_effort?.value;
        const configuredUltracode = configuration.options.ultracode?.value;
        const reasoningSupported = configuredEffort === null
          || configuredEffort === undefined
          || isClaudeEffortSupportedForProviderModel(nextProviderBinding.model, configuredEffort);
        const ultracodeEnabled = configuredUltracode === true || configuredUltracode === 'true';
        const ultracodeSupported = !ultracodeEnabled
          || isClaudeUltracodeSupportedModelId(
            nextProviderBinding.model.id,
            nextProviderBinding.model,
          );
        if (!reasoningSupported || !ultracodeSupported) {
          return {
            status: 'unsupported',
            diagnostic: diagnostic(
              'claude_provider_model_option_unsupported',
              `Provider model '${nextProviderBinding.model.id}' cannot atomically apply the current Claude configuration options.`,
            ),
          };
        }
      }
      const effectiveConfigOption = changedOption
        ? { id: changedOption[0], value: changedOption[1].value }
        : null;
      if (effectiveConfigOption) {
        const { id, value } = effectiveConfigOption;
        const modelId = effectiveProviderBinding?.model.id ?? configuration.model.value ?? currentModelId;
        const supported = id === 'reasoning_effort'
          ? value === null
            || resolveClaudeEffortForModel({
              modelId,
              effort: value,
              ...(effectiveProviderBinding ? { providerModel: effectiveProviderBinding.model } : {}),
            }) !== null
          : id === 'ultracode'
            ? (value === null || value === false || value === 'false')
              || (
                (value === true || value === 'true')
                && isClaudeUltracodeSupportedModelId(
                  modelId,
                  effectiveProviderBinding?.model,
                )
              )
            : id === CLAUDE_SPEED_OPTION_ID && !effectiveProviderBinding && operations.subscribeSpeed !== undefined
              && (value === null || readClaudeSpeed(value) !== null);
        if (!supported) {
          return {
            status: 'unsupported',
            diagnostic: diagnostic(
              effectiveProviderBinding ? 'claude_provider_model_option_unsupported' : 'claude_model_option_unsupported',
              `Model '${modelId}' does not support this Claude configuration option.`,
            ),
          };
        }
      }
      // An approved plan ends without an update here, so choosing the same Mode again must still reach Claude.
      const modeChanged = configuration.mode.value !== (appliedConfiguration?.mode.value ?? null)
        || (configuration.mode.value !== null && configuration.mode.updatedAtMs !== appliedConfiguration?.mode.updatedAtMs);
      const permissionChanged = configuration.permissionIntent.value !== appliedConfiguration?.permissionIntent.value
        || configuration.permissionIntent.updatedAtMs !== appliedConfiguration?.permissionIntent.updatedAtMs;
      const modelChanged = configuration.model.value !== (appliedConfiguration?.model.value ?? null)
        || configuration.model.updatedAtMs !== (appliedConfiguration?.model.updatedAtMs ?? 0);
      // The terminal refuses a model it can't type. The SDK takes the same model again and says when it applies.
      const repeatsModel = !unifiedPromptAcceptanceOperations;
      const providerUpdate = {
        ...(modeChanged ? { modeId: configuration.mode.value } : {}),
        ...(configuration.workspaceWrites !== undefined ? { workspaceWrites: configuration.workspaceWrites } : {}),
        ...(!permissionChanged || configuration.permissionIntent.value === null
          ? {}
          : { permissionMode: configuration.permissionIntent.value }),
        ...(repeatsModel || modelChanged || providerModelDescriptorChanged ? {
          modelId: effectiveProviderBinding || explicitlySelectedClaudeDefault(configuration.model)
            ? configuration.model.value
            : readClaudeRuntimeConfigModelUpdate(configuration.model.value),
        } : {}),
        ...(nextProviderBinding && (repeatsModel || providerModelDescriptorChanged || effectiveConfigOption)
          ? { providerBinding: nextProviderBinding }
          : {}),
        ...(effectiveConfigOption ? { configOption: effectiveConfigOption } : {}),
      };
      const result = Object.keys(providerUpdate).length === 0
        ? undefined
        : await operations.updateProviderConfiguration(providerUpdate);
      const deferred = isRuntimeConfigUpdateOutcomeDeferred(result);
      if (isRuntimeConfigUpdateOutcomeApplied(result) || deferred) {
        if (nextProviderBinding) {
          currentProviderBinding = nextProviderBinding;
          models = [projectRuntimeModel(nextProviderBinding.model)];
          publishModels();
        }
        appliedConfiguration = configuration;
        return {
          status: deferred ? 'deferred' : 'applied',
          changed: [
            'permissionIntent',
            'model',
            ...(modeChanged ? ['mode' as const] : []),
            ...(configuration.workspaceWrites !== undefined ? ['workspaceWrites'] : []),
            ...(effectiveConfigOption ? [`options.${effectiveConfigOption.id}`] : []),
          ],
        };
      }
      return {
        status: result?.status === 'unsupported' ? 'unsupported' : 'rejected',
        diagnostic: diagnostic(
          result?.failureCause?.code ?? result?.reason ?? 'claude_configuration_rejected',
          'Claude rejected the configuration update.',
          result?.failureCause ? result : undefined,
        ),
      };
    }),
    watch(listener) {
      listeners.add(listener);
      if (availableCommands && !disposed) {
        listener(Object.freeze({
          kind: 'available-commands',
          commands: availableCommands,
          sequence: ++sequence,
          sessionId: request.sessionId,
          emittedAtMs: Date.now(),
        }));
      }
      if (!disposed) operations.startHeldAgentAdoption?.();
      if (initialProviderSessionId && !disposed) {
        listener(Object.freeze({
          kind: 'provider-session-id',
          providerSessionId: initialProviderSessionId,
          sequence: ++sequence,
          sessionId: request.sessionId,
          emittedAtMs: Date.now(),
        }));
      }
      if (currentActivity && !disposed) {
        listener(Object.freeze({
          ...currentActivity,
          sequence: ++sequence,
          sessionId: request.sessionId,
        }));
      }
      return { dispose: () => { listeners.delete(listener); } };
    },
    async dispose(reason) {
      if (disposed) return await release(reason);
      disposed = true;
      bufferedEvents?.dispose();
      bufferedEvents = null;
      terminalPromptDeliveriesByInputId.clear();
      unifiedPromptAcceptanceOperations?.setOnPromptDeliveryOutcome(null);
      unsubscribeEvents();
      unsubscribeActivity();
      unsubscribeEffectiveModel();
      unsubscribeSpeed?.();
      unsubscribeUsageObservation();
      operations.setSteerAvailabilityListener?.(null);
      activeInputBinding?.dispose();
      modelsBinding?.dispose();
      modelListeners.clear();
      listeners.clear();
      await release(reason);
    },
  };
}

function createClaudeExecutionRunConversationFromOperations(
  operations: ReturnType<typeof createClaudeAgentSdkTurnOperations>,
  runtimeAuthServiceId: string | null,
): AgentExecutionRunConversationRuntimeV1 {
  const listeners = new Set<Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0]>();
  let disposed = false;
  const release = createClaudeRelease(async () => await operations.disposeProviderSession('runtime_recovery'));
  let bufferedEvents: AgentSessionPreAdmissionBuffer<AgentExecutionRunConversationEventV1> | null = null;
  let bufferedTurnId: string | null = null;
  const { emit, prepareReplay } = createAgentSessionPreAdmissionOutput((event, emittedAtMs = Date.now()) => {
    const observed = Object.freeze({ ...event, emittedAtMs });
    for (const listener of listeners) listener(observed);
  });
  const releaseBufferedEvents = () => {
    const replay = prepareReplay(bufferedEvents, event => emit(event, event.emittedAtMs));
    bufferedEvents = null;
    return replay;
  };
  const forward = (mapped: AgentExecutionRunConversationEventV1, emittedAtMs: number): void => {
    if (disposed) return;
    if (bufferedEvents && !isClaudeEventFromAnotherTurn(mapped, bufferedTurnId)) {
      if (bufferedTurnId !== null || mapped.kind !== 'turn-start') {
        bufferedEvents.admit({ ...mapped, emittedAtMs });
        return;
      }
      releaseBufferedEvents()();
    }
    emit(mapped, emittedAtMs);
  };
  const unsubscribe = operations.subscribeProviderEvents((providerEvent) => {
    if (disposed) return;
    const mapped = mapEvent(providerEvent, runtimeAuthServiceId, providerEvent.kind === 'turn-failed'
      ? operations.runtimeAuthIdentity?.readFailure(providerEvent.issue.occurredAt, operations.readProviderIdentity().sessionId)
      : undefined);
    if (mapped?.kind === 'available-commands') emit(mapped, providerEvent.emittedAtMs);
    else if (mapped) forward(mapped, providerEvent.emittedAtMs);
  });
  const unsubscribeCanonicalEvents = operations.subscribeCanonicalAgentSessionEvents(event => {
    if (event.kind !== 'context-compaction' && event.kind !== 'runtime-activity-snapshot') return;
    const { sequence: _sequence, sessionId: _sessionId, emittedAtMs, ...input } = event;
    if (input.kind === 'runtime-activity-snapshot') emit(input, emittedAtMs);
    else forward(input, emittedAtMs);
  });
  const unsubscribeUsage = operations.subscribeUsageObservation((observation) => {
    const { emittedAtMs, ...event } = projectClaudeUsageObservation(observation, context => context);
    emit(event, emittedAtMs);
  });
  return {
    async send(request, options) {
      if (disposed) return sendFailure('unavailable', 'Claude execution runtime is disposed.');
      if (options?.permissionIntent !== undefined) {
        const refusal = await prepareClaudeInputPermission(operations, options.permissionIntent);
        if (refusal) return refusal;
      }
      bufferedEvents = createAgentSessionPreAdmissionBuffer({
        turnId: request.delivery.turnId,
        readEvent: event => event,
      });
      bufferedTurnId = request.delivery.kind === 'steer' ? null : request.delivery.turnId;
      let outcome: ClaudeRuntimePromptSubmissionOutcome;
      try {
        outcome = await submitClaudeProviderInput(operations, request);
      } catch (error) {
        const replay = releaseBufferedEvents();
        const failure = sendFailure(
          'unavailable', error instanceof Error ? error.message : String(error),
          undefined, undefined, error,
        );
        publishAgentSessionInputCustody(request, { kind: 'unknown', diagnostic: failure.diagnostic }, emit, replay);
        return failure;
      }
      const failureEvent = outcome.kind === 'accepted' ? undefined : bufferedEvents?.readTurnFailure();
      return finishClaudeProviderInput(request, outcome, emit, releaseBufferedEvents(), failureEvent);
    },
    async cancel(request) {
      try {
        const cancelled = await operations.cancelProviderTurn(request.turnId, request.reason);
        return cancelled !== false
          ? { status: 'requested', turnId: request.turnId }
          : { status: 'notRunning' };
      } catch (error) {
        return {
          status: 'unavailable',
          diagnostic: diagnostic(
            'claude_cancel_unavailable',
            error instanceof Error ? error.message : String(error),
          ),
        };
      }
    },
    watch(listener) {
      listeners.add(listener);
      return { dispose: () => { listeners.delete(listener); } };
    },
    async dispose() {
      if (disposed) return await release();
      disposed = true;
      bufferedEvents?.dispose();
      bufferedEvents = null;
      unsubscribe();
      unsubscribeCanonicalEvents();
      unsubscribeUsage();
      listeners.clear();
      await release();
    },
  };
}

function metadataRecord(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readStringArray(value: unknown): readonly string[] | null {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? value
    : null;
}

function terminalSurface(): NonNullable<AgentRuntime['surfaces']>['terminal'] {
  return {
    async resolveLaunch(request) {
      if (request.configuration?.unlistedTools === 'deny') {
        throw new PluginError({ code: 'claude_tool_policy_requires_session_hooks', retryable: false,
          message: 'Confined Claude terminal launches require Session-owned permission hooks.' });
      }
      // Only an open Session owns the private file that keeps the connection's key off the command line.
      if (request.modelSelection?.providerConnectionId) {
        throw new PluginError({ code: 'claude_provider_requires_session_terminal', retryable: false,
          message: 'Claude needs an open Session to start its terminal on a Provider connection.' });
      }
      const model = request.modelSelection?.modelId.trim() || null;
      const agentModeId = request.configuration?.mode.value;
      const permissionMode = request.configuration ? resolveClaudePermissionModeFromRuntimeMode({
        permissionMode: request.configuration.permissionIntent.value ?? 'default',
        agentModeId,
        workspaceWrites: request.configuration.workspaceWrites,
      }) : null;
      return {
        argv: await resolveClaudeSessionLaunchSettingsOverlayArgs({
          args: [
            ...(model ? ['--model', model] : []),
            ...buildClaudePermissionModeArgs(permissionMode, {
              explicitDefault: readClaudeSessionPermissionModeOverride(agentModeId) === 'default',
            }),
          ],
          interactionKind: 'interactive_terminal',
          permissionMode,
          launchEnv: request.launchEnvironment?.values,
          cwd: request.cwd,
          launchSettings: {},
          workspaceWrites: request.configuration?.workspaceWrites,
          nativeSandbox: request.configuration?.nativeSandbox,
          allowedTools: request.configuration?.allowedTools,
          unlistedTools: request.configuration?.unlistedTools,
        }),
        process: { stdio: 'inherit', windowsHide: true },
        presentation: {
          onLaunch: { target: 'local', reason: 'claude_terminal_runtime_launcher_start' },
          onExit: { target: 'remote', reason: 'claude_terminal_runtime_launcher_exit' },
        },
      };
    },
  };
}

async function confirmsMissingClaudeNativeTranscript(
  request: Extract<AgentSessionOpenRequest, { kind: 'resume' }>,
  configDir: unknown,
  signal: AbortSignal,
): Promise<boolean> {
  const source = request.retainedNativeTranscriptSource;
  if (source?.kind !== 'claudeConfig' || typeof source.configDir !== 'string' || !isAbsolute(source.configDir)
    || typeof configDir !== 'string' || !isAbsolute(configDir)
    || typeof source.projectId !== 'string' || source.projectId !== source.projectId.trim()
    || !isSafeClaudeJsonlPathSegment(source.projectId)) return false;

  // Both roots were projected from native launches. Compare their physical paths before lookup.
  const currentConfigDir = canonicalizeClaudeConfigDir(configDir, {});
  if (canonicalizeClaudeConfigDir(source.configDir, {}) !== currentConfigDir) return false;
  const transcript = await lookupClaudeJsonlSessionFile({
    source: { kind: 'claudeConfig', configDir: currentConfigDir, projectId: source.projectId },
    env: {},
    remoteSessionId: request.providerSessionId,
    signal,
  });
  return 'code' in transcript && transcript.code === 'transcript_missing' && transcript.pathKind === 'transcript_file';
}

export function createClaudeNativeRuntime(
  options: CreateClaudeNativeRuntimeOptions,
) {
  const goals = createClaudeNativeGoalControl();
  const skillCatalog = createClaudeSessionSkillCatalog();
  const resolveLaunchControls = async (
    input: Parameters<ClaudeInstalledLaunchControlSupportResolver>[0],
    needsStartupInstructions = false,
  ) => {
    const installed = needsStartupInstructions || !options.resolveSupportsEffort || !options.resolveSupportsSystemPromptSnapshotOff
      ? await readClaudeInstalledLaunchSupport(input)
      : undefined;
    if (needsStartupInstructions && !installed?.supportsStartupInstructions) {
      throw new PluginError({
        code: 'agent_session_startup_instructions_unsupported', retryable: false,
        message: 'Installed Claude cannot apply file-based startup instructions on resume.',
      });
    }
    const [supportsEffort, supportsSystemPromptSnapshotOff] = await Promise.all([
      // A failed probe leaves Claude itself to accept or refuse the chosen effort.
      options.resolveSupportsEffort?.(input) ?? (installed?.supportsEffort !== false),
      options.resolveSupportsSystemPromptSnapshotOff?.(input) ?? installed?.supportsSystemPromptSnapshotOff ?? false,
    ]);
    return { supportsEffort, supportsSystemPromptSnapshotOff };
  };
  const openSession = async (
    request: AgentSessionOpenRequest,
    context: AgentSessionRuntimeContext,
  ): Promise<AgentSessionRuntime> => {
    request = prepareClaudeConnectedAccountKeyRequest(request);
    const launchControls = await resolveLaunchControls({ request, context }, request.kind !== 'fork' && Boolean(request.startupInstructions));
    const operations = await options.openSession({ request, context, ...launchControls });
    const releaseGoals = goals.bind(request.sessionId, operations);
    const catalogBinding = skillCatalog.bind(request);
    const releaseControls = () => { releaseGoals(); catalogBinding.dispose(); };
    try {
      const runtime = createClaudeNativeSessionRuntimeFromOperations(
        operations,
        request,
        context,
        releaseControls,
      );
      // The host classifies its first input from the catalog replayed by watch().
      await operations.awaitEagerStartup?.().catch(() => undefined);
      const refreshSkills = runtime.refreshSkills;
      return refreshSkills ? { ...runtime, async refreshSkills(refresh, options) {
        const outcome = await refreshSkills(refresh, options);
        if (outcome.kind === 'applied') catalogBinding.updateSkills(refresh.skills);
        return outcome;
      } } : runtime;
    } catch (error) {
      releaseControls();
      throw error;
    }
  };
  function open(request: AgentSessionOpenRequest, host: AgentSessionRuntimeContext): Promise<AgentSessionRuntime>;
  function open(
    request: AgentExecutionRunOpenRequest,
    host: AgentExecutionRunRuntimeContextV1,
  ): Promise<AgentExecutionRunConversationRuntimeV1>;
  async function open(
    request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
    host: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  ): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
    if ('sessionId' in request && !('executionRun' in host)) return await openSession(request, host);
    if (!('runId' in request) || !('executionRun' in host)) {
      throw new Error('Claude conversation request must match the admitted host scope');
    }
    if (request.kind === 'fork') {
      throw new Error('Claude does not support native execution-run fork');
    }
    if (options.openExecutionRunConversation) {
      return await options.openExecutionRunConversation({ request, context: host });
    }
    const launchControls = await resolveLaunchControls({ request, context: host });
    const operations = await openClaudeNativeAgentSdkConversation({
      scope: 'execution_run', request, context: host, ...launchControls,
    });
    return createClaudeExecutionRunConversationFromOperations(operations,
      readClaudeConnectedServiceRuntimeServiceFromEnv(request.launchEnvironment?.values));
  }
  const runtime = {
    toolExecution: { capability: 'interceptable' },
    sessions: {
      goals: goals.control,
      catalog: skillCatalog.control,
      async resolveTerminalPresentation(selection, context) {
        const host = selection.requestedHost ?? readClaudeTerminalRuntimeSelection(selection.runtimeDescriptorV1)?.host;
        const unified = await isClaudeUnifiedTerminalSelected({
          runtimeDescriptorV1: selection.runtimeDescriptorV1,
          ...(host ? { requestedHost: host } : {}),
          // Opened by the reading itself, so a start without an Account of its own ends as "setting unavailable" there.
          context: { features: context.features,
            settings: { get: async key => await context.settings.forScope({ kind: 'account' }).get(key) } },
        });
        const source = selection.runtimeDescriptorV1;
        return {
          // A unified Windows hidden-console TUI runs in the Session holder's PTY (HOLDER-PTY A2), so
          // the runner views it like a tmux/zellij pane instead of owning it on its own console.
          kind: unified && (host === 'tmux' || host === 'zellij' || host === 'herdr_core' || host === 'agent_manager' || host === 'windows_console') ? 'managed_terminal' : 'runner',
          startingMode: unified ? 'terminal' : 'remote',
          compaction: readClaudeSessionCompactionCapability(unified ? 'unifiedTerminal' : 'agentSdk'),
          ...(unified ? { retainedTerminalRecovery: 'adopt' as const } : {}),
          runtimeDescriptorV1: {
            ...(source?.agentId === 'claude' ? source : {}),
            v: 1,
            agentId: 'claude',
            agent: {
              ...(source?.agentId === 'claude' ? source.agent : {}),
              backendMode: unified ? 'unifiedTerminal' : 'agentSdk',
              ...(host && host !== 'plain' ? { terminalHostKind: host } : {}),
            },
          },
        };
      },
      open: open satisfies AgentConversationOpener,
    },
    surfaces: {
      terminal: terminalSurface(),
      handoff: claudeHandoffSurface,
    },
  } satisfies AgentRuntime;
  return runtime;
}

type ClaudeNativeSdkOpenInput = Readonly<{
  supportsEffort?: boolean;
  supportsSystemPromptSnapshotOff?: boolean;
}> & (
  | Readonly<{ scope: 'session'; request: AgentSessionOpenRequest; context: AgentSessionRuntimeContext }>
  | Readonly<{
      scope: 'execution_run';
      request: Extract<AgentExecutionRunOpenRequest, { kind: 'create' | 'resume' }>;
      context: AgentExecutionRunRuntimeContextV1;
    }>
);

async function openClaudeNativeAgentSdkConversation(input: ClaudeNativeSdkOpenInput) {
  const { request, context } = input;
  const sdkContext = input.scope === 'session'
    ? createClaudeNativeAgentSdkContext(input.context)
    : createClaudeNativeExecutionRunAgentSdkContext(input.context);
  const [launchSettings, readiness] = await Promise.all([
    resolveClaudeNativeLaunchSettings({
      settings: context.services.settings.forScope({ kind: 'account' }),
      launchEnv: resolveClaudeNativeBaseLaunchEnvironment({
        launchEnvironment: request.launchEnvironment,
        exec: context.services.exec,
      }),
      includeAdvancedOptions: true,
      request,
    }),
    input.scope === 'session'
      ? Promise.resolve().then(() => context.services.exec.agentCli.checkReadiness({
        candidates: [AGENT_DEFINITION.id], requirement: 'all', includeVersion: true,
        cwd: request.cwd, signal: context.signal,
      })).catch(() => {
        context.signal.throwIfAborted();
        return undefined;
      })
      : undefined,
  ]);
  const installedVersion = readiness?.launchable[0]?.version;
  if (input.scope === 'session' && installedVersion === undefined) {
    context.services.logger.warn('Claude CLI version could not be read. Session file checkpointing is unavailable.');
  }
  const providerModel = request.providerBinding?.model;
  const initialModelId = providerModel?.id ?? readClaudeRuntimeConfigModelUpdate(request.configuration?.model.value) ?? null;
  const requestedEffort = request.configuration?.options.reasoning_effort?.value;
  const initialEffort = input.supportsEffort === true ? resolveClaudeEffortForModel({
    modelId: initialModelId,
    effort: requestedEffort,
    ...(providerModel ? { providerModel } : {}),
  }) : null;
  const speedChoice = request.configuration?.options[CLAUDE_SPEED_OPTION_ID];
  // Attached Runs use a Session-shaped context but still carry a single admitted launch choice.
  const isRun = input.scope === 'execution_run' || Boolean(input.context.session.executionRunId);
  const initialSpeed = providerModel || launchSettings.providerSettingsEnv || request.backgroundTask === true
    ? undefined
    : speedChoice && (isRun || speedChoice.updatedAtMs >= (request.configuration?.model.updatedAtMs ?? 0))
      ? readClaudeSpeed(speedChoice.value) ?? 'standard' : 'standard';
  const requestedUltracode = request.configuration?.options.ultracode?.value;
  const initialUltracode = input.supportsEffort === true
    && (requestedUltracode === true || requestedUltracode === 'true')
    && isClaudeUltracodeSupportedModelId(initialModelId, providerModel);
  const scopeOptions = input.scope === 'session'
    ? await prepareClaudeSdkSessionPublication(input, launchSettings.launchEnv, installedVersion)
    : {
      executionRunId: input.request.runId,
      initialProviderSessionId: input.request.kind === 'resume' ? input.request.checkpointId : null,
      publishSdkMessages: true,
      bindNativeChildApproval: context.services.interactions.bindNativeChildApproval,
    };
  const initialResetToDefault = !providerModel && explicitlySelectedClaudeDefault(request.configuration?.model);
  const initialModelOverride = await resolveClaudeResumeModelOverride({
    providerSessionId: ('materializedForkChildProviderSessionId' in scopeOptions
      ? scopeOptions.materializedForkChildProviderSessionId : scopeOptions.initialProviderSessionId) ?? null,
    selectedModelId: initialModelId, resetToDefault: initialResetToDefault, directory: request.cwd,
    settingSources: launchSettings.settingSources, launchEnv: launchSettings.launchEnv, signal: context.signal,
  });
  const verifyMissingTranscriptOnOpen = input.scope === 'session'
    && input.context.session.services.adoptsHeldAgent !== true && input.request.kind === 'resume'
    && await confirmsMissingClaudeNativeTranscript(input.request, resolveClaudeConfigDir(launchSettings.launchEnv), context.signal)
      .catch(() => false);
  return createClaudeAgentSdkTurnOperations({
    ...scopeOptions,
    ...(verifyMissingTranscriptOnOpen ? { verifyMissingTranscriptOnOpen: true } : {}),
    readNativeUsageLimitWaiting: (input.scope === 'session'
      ? input.context.session.services : input.context.executionRun.services).readNativeUsageLimitWaiting,
    ctx: sdkContext,
    queryContext: sdkContext.agentRuntime.exec,
    permissionEngine: createClaudeNativePermissionEngine(context,
      input.scope === 'session' && !input.context.session.executionRunId ? input.context.session.services.modes : undefined),
    directory: request.cwd,
    ...(input.scope === 'session' ? { nativeArgs: input.request.nativeArgs } : {}),
    launchEnv: launchSettings.launchEnv,
    providerSettingsEnv: launchSettings.providerSettingsEnv,
    advancedOptions: launchSettings.advancedOptions,
    settingSources: launchSettings.settingSources,
    permissionMode: request.configuration?.permissionIntent.value ?? 'default',
    agentModeId: request.configuration?.mode.value,
    allowedTools: request.configuration?.allowedTools,
    unlistedTools: request.configuration?.unlistedTools,
    workspaceWrites: request.configuration?.workspaceWrites,
    nativeSandbox: request.configuration?.nativeSandbox,
    supportsEffort: input.supportsEffort === true,
    supportsSystemPromptSnapshotOff: input.supportsSystemPromptSnapshotOff === true,
    initialModelId,
    initialModelOverride,
    initialResetToDefault,
    ...(initialEffort ? { initialEffort } : {}),
    ...(initialSpeed ? { initialSpeed } : {}),
    ...(initialUltracode ? { initialUltracode: true } : {}),
    ...(providerModel ? { providerModel } : {}),
    mcpServers: request.mcpServers,
    mcpToolPolicy: request.mcpToolPolicy,
    skills: request.skills,
  });
}

async function prepareClaudeSdkSessionPublication(
  input: Extract<ClaudeNativeSdkOpenInput, { scope: 'session' }>,
  launchEnv: Readonly<Record<string, string>>,
  installedVersion: string | undefined,
) {
  // Claude 2.1.216 introduced defenses against rewinding through links and replaced parents.
  const supportsFileCheckpointing = installedVersion !== undefined && compareVersions(installedVersion, '2.1.216') >= 0;
  const forkSource = input.request.kind === 'fork' ? input.request.source : null;
  // The child's own conversation exists before it opens, at the target checkpoint or (latest) in full.
  const materializedForkChildProviderSessionId = forkSource
    ? await forkClaudeSdkSessionAtMessage({
      directory: forkSource.cwd,
      providerSessionId: forkSource.providerSessionId,
      ...(forkSource.target ? { checkpoint: forkSource.target.providerCheckpoint } : {}),
      launchEnv,
      signal: input.context.signal,
    })
    : null;
  return {
    ...(input.request.kind !== 'fork' && input.request.startupInstructions
      ? { startupInstructions: input.request.startupInstructions.instructions } : {}),
    ...(materializedForkChildProviderSessionId ? { materializedForkChildProviderSessionId }
      : { initialProviderSessionId: input.request.kind === 'resume' ? input.request.providerSessionId : null }),
    happierSessionId: input.request.sessionId,
    publishTranscriptMessages: true,
    enableSessionWorkState: true,
    enableSessionResumability: true,
    enableFileCheckpointing: supportsFileCheckpointing,
    readIdleReleaseMs: () => readClaudeIdleReleaseMs(input.context.services.settings.forScope({ kind: 'account' })),
    publishGoalWorkState: createClaudeNativeGoalWorkStatePublisher(input.context),
    observeTodoWrite: createClaudeTodoWriteObserver(input.context),
  };
}

export const createClaudeAgentRuntime = (_context: Parameters<AgentRuntimeFactory>[0]) => createClaudeNativeRuntime({
  openSession: createClaudeNativeSessionOpener({
    openAgentSdkSession: input => openClaudeNativeAgentSdkConversation({ scope: 'session', ...input }),
    // The unified terminal runtime loads only when it is selected (P03-CODE-COVERAGE).
    openUnifiedTerminalSession: async (input) => (await import('./terminal/unified/nativeSession.js')).openClaudeNativeUnifiedTerminalSession(input),
  }),
});
