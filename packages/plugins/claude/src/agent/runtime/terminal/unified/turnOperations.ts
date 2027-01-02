import { RoleWorkspaceWritesV1Schema, type RoleWorkspaceWritesV1 } from '@happier-dev/plugin-sdk/protocol';
import { createClaudeRuntimeAuthIdentity, type ClaudeRuntimeAuthIdentity } from '../../../auth/services/runtime/requestIdentity.js';
import { extractToolResultBlocksFromSdkMessage } from '../../remote/sdk/streamEvents.js';
import { releaseUsageLimitDialogBeforePromptInjection } from './usageLimitPromptInjection.js';

import { sleep } from '@happier-dev/plugin-sdk/async';
import { prepareClaudeTerminalConfigHome } from '../configHome.js';
import { resolveClaudeConfigDir } from '../../../environment.js';
import { resolveClaudeJsonlSessionFile } from '../../../surfaces/sessions/external/files.js';
import { resolveClaudeProjectId } from '../../../surfaces/sessions/handoff/path.js';
import { buildClaudeMcpConfigArgs, materializeClaudeMcpConfigArgsForSpawn } from '../../../mcp/materializeConfigArgs.js';
import type { Disposable, JsonValue } from '@happier-dev/plugin-sdk';
import type {
  TerminalHostHandle,
  TerminalHostPreference,
  TerminalControlPort,
  TerminalPromptInput,
  TerminalInputInjectionResult,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  AgentRuntimeJsonValueSchema,
  canPublishSessionResumeIdentity,
  compareVersions,
  type AgentSessionHookServerHandle,
  type AgentSessionHooksService,
  type AgentSessionHostServices,
  type AgentSessionAuthRefreshRequest,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntime,
  type AgentSessionSkillDelivery,
  type AgentSessionMcpToolPolicy,
  type AgentSessionOpenRequest,
  type AgentSessionTerminalComposerClearOutcome,
  type AgentSessionProviderBinding,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionWorkStateV1 } from '@happier-dev/plugin-sdk/sessions/work-state';
import {
  isNonSteerablePromptPayload,
  parseSpecialCommand,
} from '@happier-dev/plugin-sdk/sessions';
import { isRuntimeConfigUpdateOutcomeApplied } from '@happier-dev/plugin-sdk/agents/runtime';
import { readClaudeProviderIdentityValue, readClaudeTranscriptProviderSessionId } from '../../../../protocol/providerIdentity.js';
import type { ClaudeUnifiedTerminalWorkspaceTrustPolicy } from '../../../../agentSettings/definition.js';
import { createClaudeRuntimeActivityPublisher } from '../../shared/runtimeActivityPublisher.js';
import { resolveClaudeUnifiedTerminalResponseLocations } from '@happier-dev/plugin-sdk/settings';
import { readClaudeNativeCommands, type ClaudeNativeCommand } from '../../../transcripts/nativeCommands.js';
import { buildClaudeSettingSourcesArgs, resolveClaudeSessionLaunchSettingsOverlayArgs, type ClaudeProviderSettingsEnv } from '../../launchSettings.js';
import { resolveClaudeOwnModelDefault } from '../../ownModelAfterProvider.js';
import { buildClaudePluginDirArgs } from '../../pluginDirArgs.js';
import { randomUUID } from 'node:crypto';
import { resolveClaudeTerminalHostDisposeIntent } from './terminalHostDisposeIntent.js';
import { materializeClaudeStartupInstructions } from '../../startupInstructions.js';
import {
  buildClaudeHookPluginHooks,
  buildClaudeHookPluginManifest,
  CLAUDE_ACCEPT_EDITS_PRE_TOOL_USE_TOOLS,
} from '../../../hooks/settings.js';
import {
  buildDefaultPermissionHookResponse, buildPreToolUseAskResponse, readPermissionHookEventName, readPermissionHookMode, type PermissionHookData,
} from '../../../hooks/protocol.js';
import { resolveClaudePermissionHookCeilingMs, resolveClaudePermissionHookTimeoutSeconds } from '../../../hooks/permissionHookTimeout.js';
import { createClaudeStatuslineApplier, type ClaudeStatuslineRuntimeTruth } from '../../../statusline/apply.js';
import { CLAUDE_STATIC_MODELS } from '../../../models.js';
import {
  readClaudeAssistantModelId,
  readClaudeMainChainAssistantModelId,
  type ClaudeEffectiveModelEvidence,
  type ClaudeEffectiveModelEvidenceSubscription,
} from '../../effectiveModelEvidence.js';
import {
  buildClaudeStatuslineOverlaySettings,
  resolveClaudeStatuslineOriginalCommand,
  type ClaudeStatuslineOverlaySettings,
} from '../../../statusline/overlay.js';
import { parseClaudeStatuslinePayload } from '../../../statusline/payload.js';

import { recordClaudeRuntimeProviderAccountUsageSnapshot } from '../../accountUsage.js';
import type { ClaudeRuntimeAccountUsageService } from '../../accountUsage.js';
import { completeClaudePlanModeBestEffort, type ClaudePermissionContext } from '../../../permissions/createClaudePermissionEngine.js';
import { CLAUDE_ASK_FIRST_MODE_ID, CLAUDE_NATIVE_PERMISSION_MODES } from '../../../permissionModes.js';
import type { ClaudeRuntimeLogger } from '../../dependencies.js';
import { createClaudeTaskCauseLedger, readNotifiedClaudeTasks, type ClaudeTaskCauseEvent, type ClaudeTurnCause } from '../../taskCauseLedger.js';
import { stripConnectedServiceRuntimeMetadata } from '../../../auth/services/runtime/env.js';
import {
  readClaudeSignInFailure,
  classifyClaudeSubscriptionRefusal,
  readClaudeSubscriptionRuntimeAuthSelectionFromEnv,
} from '../../../auth/services/runtime/index.js';
import {
  isClaudeTaskNotificationPromptText,
  type ClaudeTerminalLifecycleObservation,
} from '../lifecycle.js';
import { CLAUDE_TERMINAL_YOLO_ALLOW_FLAG } from '../argv.js';
import { buildClaudeEffortCliArgs, isClaudeUltracodeSupportedModelId } from '../../reasoningEffort.js';
import {
  buildClaudePermissionModeArgs,
  mapToClaudePermissionMode,
  readClaudeSessionPermissionModeOverride,
  resolveClaudePermissionModeFromRuntimeMode,
} from '../../permissionMode.js';
import { usesClaudeGateway } from '../../codeModeEligibility.js';
import { isSidechainSessionHook } from '../../../hooks/sidechain.js';
import { CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID } from './constants.js';
import {
  createClaudeUnifiedInputArbiter,
  createClaudeUnifiedTerminalWake,
  hasCanonicalPendingOwner,
  isClaudeUnifiedPromptDeliveryBlockReversible,
  type ClaudeUnifiedInputArbiter,
  type ClaudeUnifiedPromptDeliveryBlockedReason,
  type ClaudeUnifiedPromptInjectionFailure,
  type ClaudeUnifiedPromptTerminalRejection,
  type ClaudeUnifiedProviderAcceptanceEvidence,
} from './inputArbiter.js';
import {
  mapClaudeUnifiedHookLifecyclePayload,
  mapClaudeUnifiedTranscriptLifecyclePayload,
} from './lifecycleEvents.js';
import { createClaudeTypedTurnProof } from '../typedTurn.js';
import { readClaudeTypedPrompt } from '../../remote/sdk/localTerminalTurn.js';
import { createClaudeUnifiedOwnInjectedTextLog, createPersistedClaudeUnifiedOwnInjectedTextLog } from './ownInjectedTextLog.js';
import { normalizeClaudeUnifiedPromptIdentityText } from './promptIdentity.js';
import { classifyClaudeOwnComposerDraft } from './ownComposerDraftClassification.js';
import {
  hasClaudeUnifiedVisibleDialog,
  isClaudeAutoModeSafetyNotification,
} from './tuiControls/dialogRegistry.js';
import { createClaudePermissionHookHandler } from '../../shared/permissionHookHandler.js';
import { createClaudeUnifiedPromptEchoSuppressor } from './promptEchoSuppression.js';
import { readClaudeJsonlRowTimestampMs } from '../../../transcripts/jsonlReplaySuppression.js';
import { classifyClaudeNativeTranscriptRow } from '../../../transcripts/nativeSemanticProjection.js';
import { createClaudeUnifiedCompactionProjection } from './compaction.js';
import { isClaudeTaskLifecycleResultEnvelope, readClaudeTaskLifecycleEnvelope } from '../../../transcripts/taskNotification.js';
import { createClaudeUnifiedTerminalOriginLocalIdAllocator } from './terminalOriginLocalIds.js';
import { buildClaudeJsonlProviderFactLocalIdFromParts } from '../../../transcripts/providerFactIdentity.js';
import { isClaudeComposerCaptureStyleUnavailablePlaceholderCandidate } from './composerCaptureClassification.js';
import {
  isClaudeUsageLimitWaitBlockingComposerClear,
  isClaudeBareCompactionDraft,
  isClaudeScreenReadyForInput,
  isClaudeScreenShowingCompaction,
  isClaudeScreenShowingRewoundPrompt,
  parseClaudeScreenState,
  resolveClaudeScreenInFlightSteerVeto,
  type ClaudeScreenState,
} from './screenState.js';
import {
  createClaudeUnifiedProviderTranscriptPublisher,
  isClaudeUnifiedPrimaryTranscriptRow,
  projectClaudeTranscriptRowToProviderPayload,
  type ClaudeEndedTranscript,
} from './providerTranscript.js';
import { isClaudeInterruptionMark, readClaudeTranscriptMessageText } from '../../../transcripts/visibility.js';
import {
  createClaudeUnifiedGoalRuntime,
} from './goalRuntime.js';
import {
  createClaudeUnifiedWorkflowRuntime,
  type ClaudeWorkflowHeadlinePublisher,
  type ClaudeWorkflowSystemRecordReader,
  type ClaudeWorkflowSystemRecordWriter,
} from '../../../workflowRecords/index.js';
import {
  createClaudeUnifiedRuntimeConfigOutcomeEmitter,
  mapApplyOutcomeToUpdateOutcome,
  mapRuntimeConfigUpdateToDesired,
  type ClaudeUnifiedRuntimeConfigOutcomeSessionEvent,
} from './runtimeControlIntegration.js';
import {
  CLAUDE_UNIFIED_TUI_RUNTIME_CONTROL_FEATURE_ID,
  DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS,
  createClaudeSettingsGuard,
  createClaudeTuiControlTelemetrySink,
  createClaudeUnifiedTuiControlController,
  clearUserAuthorizedClaudeComposerDraft,
  resolveClaudeConfigRootFromEnv,
  type ClaudeComposerClearRefusalReason,
  type ClaudeUserAuthorizedComposerClearResult,
  type ClaudeTuiControlTimings,
  type ClaudeDesiredRuntimeConfig,
  type RuntimeConfigApplyOutcome,
  type ClaudeUnifiedTuiControlController,
} from './tuiControls/index.js';
import { isDeferredTiming, isModeWaitingForReadiness, isRuntimeConfigChangePromptBlocking, readVerifiedRuntimeConfigEffort } from './tuiControls/outcome.js';
import { createClaudeUnifiedSteerCapabilityPublisher } from './steerCapabilityPublisher.js';
import { isClaudeUnifiedPendingInputInterruptAndRunEnabled } from './pendingInputInterruptAndRunActivation.js';
import { captureScreenState } from './tuiControls/controlRuntime.js';
import { createClaudeUnifiedResumeTurnBarrier } from './resumeTurnBarrier.js';
import {
  createClaudeNativeLaunchArgs,
  type ClaudeUnifiedTerminalLaunchIntent,
} from './launchIntent.js';
import { classifyClaudeStartupRefusal } from './startupRefusal.js';
import { createClaudeUnifiedTerminalRuntimeState } from './runtimeState.js';
import {
  ClaudeUnifiedResumeIdentityMismatchError,
  ClaudeUnifiedTerminalInjectionFailureError,
  buildClaudeUnifiedTurnFailureIssue,
  publishClaudeUnifiedRecordedFailure,
  recordClaudeUnifiedHookActivationFailure,
  recordClaudeUnifiedProcessExitFailure,
  recordClaudeUnifiedResumeIdentityMismatchFailure,
  recordClaudeUnifiedTurnFailure,
} from './turnFailures.js';
import { mapClaudeProviderFailureToUsageDetails, type ClaudeSessionRuntimeIssue } from '../../issues/runtimeIssues.js';
import { buildClaudeAssistantUsageObservation } from '../../../usage/buildAssistantObservation.js';
import { buildClaudeSdkResultUsageObservation, resolveClaudeSdkResultMainModelId } from '../../../usage/buildSdkResultObservation.js';
import type {
  ClaudeRuntimeUsageObservation,
  ClaudeUsageObservationSubscription,
} from '../../../usage/types.js';
import {
  isClaudeUnifiedProviderUnavailablePromptDeliveryWindowActive,
  resolveClaudeUnifiedProviderUnavailableUntilMs,
  type ClaudeUnifiedProviderUnavailablePromptDeliveryWindow,
} from './providerUnavailablePromptDelivery.js';
import {
  publishClaudeUnifiedRuntimeEvent,
  publishClaudeUnifiedTurnCancelled,
  publishClaudeUnifiedTurnComplete,
  publishClaudeUnifiedTurnStart,
} from './runtimeEvents.js';
import {
  createClaudeUnifiedPromptInput,
  createClaudeUnifiedTurnNeutralControlInput,
  CLAUDE_UNIFIED_TERMINAL_INPUT_QUIET_PERIOD_MS,
  createClaudeUnifiedTerminalSessionName,
  createClaudeUnifiedTurnId,
  createClaudeUnifiedWritableReadiness,
} from './turnInput.js';
import { createTerminalComposerDraftBlockedEvent } from './terminalComposerDraftBlockedEvent.js';
import {
  createClaudeUnifiedResumeChoiceStartupHandler,
  type ClaudeUnifiedResumeChoiceStartupResult,
} from './resumeChoice/startup.js';
import type { ClaudeUnifiedResumeChoicePolicy } from './resumeChoice/types.js';
import {
  readClaudePendingLocalId,
  type ClaudeProviderConfigurationOutcome,
  type ClaudeRuntimePromptSubmissionOutcome,
  type ClaudeRuntimeTurnOperations,
} from '../../providerOperations.js';
import type {
  ClaudeHistoricalSourceEvent,
  ClaudeProviderEvent,
  ClaudeSourceTranscriptObservation,
} from '../../providerEvents.js';
import {
  createClaudeProviderActivityLedger,
  isReplayClaudeAgentSdkMessage,
  type ClaudeProviderTaskActivity,
} from '../../remote/sdk/providerActivity.js';
import {
  applyClaudeProviderTaskActivity,
  readClaudeRuntimeConfigModelUpdate,
  observeClaudeProviderTaskActivity,
  publishClaudeProviderTaskInventory,
  readClaudeRuntimeConfigEffortUpdate,
  readClaudeRuntimeConfigUltracodeUpdate,
  respondToClaudePermission,
} from '../../shared/runtimeHelpers.js';

type ClaudeUnifiedSessionHooksService = Omit<
  AgentSessionHooksService,
  'startServer' | 'createPluginDir'
> & Readonly<{
  startServer(
    request: Parameters<AgentSessionHooksService['startServer']>[0] & Readonly<{
      providerId: string;
      sessionId: string;
      lifecycle: Readonly<{ kind: 'session'; sessionId: string }>;
    }>,
  ): Promise<AgentSessionHookServerHandle>;
  createPluginDir(
    request: Parameters<AgentSessionHooksService['createPluginDir']>[0] & Readonly<{
      providerId: string;
      lifecycle: Readonly<{ kind: 'session'; sessionId: string }>;
    }>,
  ): Promise<string>;
}>;

export type ClaudeUnifiedTerminalContext = ClaudePermissionContext & Readonly<{
  logger: ClaudeRuntimeLogger;
  features: Readonly<{ isEnabled(featureId: string): boolean }>;
  storage: Readonly<{
    daemonSession: Readonly<{
      get<T = unknown>(key: string): Promise<T | null>;
      set(key: string, value: unknown): Promise<void>;
    }>;
  }>;
  agentRuntime: Readonly<{
    terminalHost: NonNullable<AgentSessionHostServices['terminalHost']>;
    sessionHooks: ClaudeUnifiedSessionHooksService;
    transcripts: AgentSessionHostServices['transcripts'];
    accountUsage: ClaudeRuntimeAccountUsageService;
    nativeHome?: AgentSessionHostServices['nativeHome'];
    toolExecution: AgentSessionHostServices['toolExecution'];
    awaitTurnPublication?: (turnId: string, signal?: AbortSignal) => Promise<void>;
    modes?: AgentSessionHostServices['modes'];
  }>;
  sessions: Readonly<{
    current: ClaudePermissionContext['sessions']['current'] & Readonly<{
      media?: import('@happier-dev/plugin-sdk/sessions').SessionMediaService;
      workflowActivity: Pick<AgentSessionHostServices['workflowActivity'], 'initialHeadlines'>
        & Readonly<{ publishHeadlines: ClaudeWorkflowHeadlinePublisher }>;
      writeSystemRecord: ClaudeWorkflowSystemRecordWriter;
      readSystemRecord: ClaudeWorkflowSystemRecordReader;
      writeStateField(request: Readonly<{
        fieldId: 'identity.providerSessionId';
        value: Readonly<{ metadataKey: 'claudeSessionId'; value: string }>;
        reason: string;
      }>): Promise<void>;
      auth?: Readonly<{
        services?: Readonly<{
          refreshRuntimeAuth?(
            request: AgentSessionAuthRefreshRequest & Readonly<{ agentId: string }>,
            options?: Readonly<{ signal?: AbortSignal }>,
          ): Promise<unknown>;
        }>;
      }>;
    }>;
  }>;
}>;

function isJsonRecord(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Route exact Claude subscription auth evidence through the existing session runtime-auth owner.
 * The caller keeps generic sidechain failures inert; only the provider-owned revoked/expired marker
 * may repair the shared credential without failing the healthy parent turn.
 */
async function reportClaudeUnifiedTerminalStopFailureRuntimeAuth(params: Readonly<{
  ctx: ClaudeUnifiedTerminalContext;
  happierSessionId: string;
  issue: Pick<ClaudeSessionRuntimeIssue, 'code' | 'source'>;
  occurredAt: number | null;
  launchEnv: Readonly<Record<string, string>>;
  runtimeAuthIdentity: ClaudeRuntimeAuthIdentity;
  nativeSessionId: string | null;
}>): Promise<void> {
  if (params.issue.source !== 'auth_error') return;
  const refreshRuntimeAuth = params.ctx.sessions.current.auth?.services?.refreshRuntimeAuth;
  if (typeof refreshRuntimeAuth !== 'function') return;
  const launchSelection = readClaudeSubscriptionRuntimeAuthSelectionFromEnv(params.launchEnv);
  if (!launchSelection) return;
  const requestIdentity = params.runtimeAuthIdentity.readFailure(params.occurredAt, params.nativeSessionId);
  const selection = {...launchSelection, ...requestIdentity,
    activeProfileId: requestIdentity?.profileId ?? null,
    generation: requestIdentity?.groupGeneration ?? null};
  const classification = classifyClaudeSubscriptionRefusal({
    selection, error: params.issue, occurredAt: params.occurredAt,
  });
  // Only genuine auth failures route to recovery; usage/rate/capacity classifications stay on the
  // existing usage-snapshot path.
  if (!classification || (classification.limitCategory !== 'auth_invalid' && classification.kind !== 'auth_expired')) {
    return;
  }
  const jsonClassification = AgentRuntimeJsonValueSchema.safeParse(classification);
  if (
    !jsonClassification.success
    || !isJsonRecord(jsonClassification.data)
  ) return;
  const jsonSelection = AgentRuntimeJsonValueSchema.safeParse(selection);
  if (!jsonSelection.success || !isJsonRecord(jsonSelection.data)) return;
  await refreshRuntimeAuth({
    agentId: 'claude',
    serviceId: 'claude-subscription',
    targetId: params.happierSessionId,
    reason: 'claude_unified_terminal_stop_failure_auth',
    selection: jsonSelection.data,
    expectedCredentialRevision: selection.credentialRevision,
    refreshAttemptId: `claude-auth-refresh-${randomUUID()}`,
    classification: jsonClassification.data,
  }).catch(() => params.ctx.logger.warn('[ClaudeUnifiedTerminal] Runtime auth failure reporting failed'));
}

const DEFAULT_QUEUED_BANNER_CUSTODY_CHECK_DELAY_MS = 400;
const DEFAULT_QUEUED_BANNER_CUSTODY_RETRY_DELAYS_MS = [
  DEFAULT_QUEUED_BANNER_CUSTODY_CHECK_DELAY_MS,
  1_200,
  3_000,
] as const;

// Demand-driven observation cadence, independent of the pending input's lifetime.
const DEFAULT_STARTUP_READINESS_POLL_INTERVAL_MS = 1_000;

// user_draft starvation (incident 294-veto loop, lane X1): a leftover composer draft blocks
// every injection/steer window. An OWN exact-match leftover on a non-generating screen is
// cleared with a bounded Escape; a persisting (genuine) draft escalates ONCE per episode into
// an honest blocking notice instead of starving silently.
const MAX_OWN_LEFTOVER_DRAFT_CLEAR_ATTEMPTS = 2;
const USER_DRAFT_STARVATION_VETO_THRESHOLD = 4;
const USER_DRAFT_STARVATION_MIN_EPISODE_MS = 15_000;
const USER_DRAFT_STARVATION_RECHECK_MS = 30_000;

// Stale-turn recovery (incident cmq7pyqkj, L1): when a prompt is queued behind a turn whose
// completion evidence was lost, a bounded window of provider silence plus idle-composer screen
// evidence reconciles the turn so the queued prompt can drain as a new turn. Demand-driven only —
// never an idle completion watchdog (a quiet accepted turn with no queued prompt keeps waiting).
const DEFAULT_STALE_TURN_RECOVERY_WINDOW_MS = 30_000;
const DEFAULT_STALE_TURN_RECOVERY_POLL_INTERVAL_MS = 1_000;
const DEFAULT_ACTIVE_TURN_PROGRESS_INTERVAL_MS = 60_000;

// Turn-end/idle dialog probe (incident: a queued control such as `/effort` pops a dialog AFTER the
// turn goes terminal into an idle session with no further screen observations). After a turn settles
// the dialog registry is re-evaluated on a bounded idle re-arm schedule (absolute offsets in ms from
// settle): the first two shots catch a dialog that renders a beat after Stop, and the backoff tail
// keeps re-evaluating for ~a minute so a late dialog is still surfaced instead of a silent hang. The
// tail is strictly bounded — it stops early once a dialog is surfaced/answered or the screen is clear,
// and escalates ONCE at exhaustion (no infinite polling).
const DEFAULT_DIALOG_TURN_END_PROBE_DELAYS_MS: readonly number[] = [0, 1_500, 5_000, 15_000, 30_000, 60_000];

function sanitizeTurnEndProbeDelaysMs(delays: readonly number[] | undefined): readonly number[] {
  const source = delays ?? DEFAULT_DIALOG_TURN_END_PROBE_DELAYS_MS;
  const sanitized = source
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .map((value) => Math.max(0, Math.trunc(value)));
  return sanitized.length > 0 ? sanitized : DEFAULT_DIALOG_TURN_END_PROBE_DELAYS_MS;
}
const MAX_RECENT_PROVIDER_PROMPT_SUBMISSIONS = 64;

export type ClaudeUnifiedTerminalTurnOperationsParams = Readonly<{
  readNativeUsageLimitWaiting?: () => false | undefined;
  ctx: ClaudeUnifiedTerminalContext;
  activeInput?: Pick<
    AgentSessionRuntimeContext['session']['services']['activeInput'],
    'publishStatus'
  >;
  readNativeCommands?: (attachmentId: string | undefined) => Promise<ClaudeNativeCommand[] | undefined>;
  directory: string;
  happierSessionId: string;
  hostPreference: TerminalHostPreference;
  launchEnv: Readonly<Record<string, string>>;
  nativeArgs?: readonly string[];
  skills?: AgentSessionSkillDelivery;
  idleCompaction?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionOpenRequest['idleCompaction'];
  mcpToolPolicy?: Readonly<Record<string, AgentSessionMcpToolPolicy>>;
  mcpServers?: Readonly<Record<string, unknown>>;
  providerSettingsEnv?: ClaudeProviderSettingsEnv;
  settingSources?: Parameters<typeof buildClaudeSettingSourcesArgs>[0];
  localPermissionBridgeTimeoutSeconds?: number;
  supportsEffort?: boolean;
  supportsSystemPromptSnapshotOff?: boolean;
  startupInstructions?: string;
  providerModel?: AgentSessionProviderBinding['model'];
  initialModelId?: string | null;
  initialModelOverride?: string | null;
  initialEffort?: string | null;
  initialUltracode?: boolean;
  permissionMode: string | null;
  agentModeId?: string | null | undefined;
  machineAllowedPermissionIntents?: AgentSessionOpenRequest['machineAllowedPermissionIntents'];
  allowedTools?: readonly string[];
  unlistedTools?: 'ask' | 'deny';
  workspaceWrites?: RoleWorkspaceWritesV1;
  nativeSandbox?: 'on' | 'off';
  responseLocations?: ReturnType<typeof resolveClaudeUnifiedTerminalResponseLocations>;
  knownProviderSession?: Readonly<{
    providerSessionId: string;
    transcriptPath: string;
  }> | null;
  launchIntent?: ClaudeUnifiedTerminalLaunchIntent;
  /** Test seam for readiness observation cadence; readiness has no phase deadline. */
  startupReadiness?: Readonly<{
    pollIntervalMs?: number;
  }>;
  staleTurnRecovery?: Readonly<{
    windowMs?: number;
    pollIntervalMs?: number;
  }>;
  /** Optional timing overrides for control verification in tests. */
  tuiControl?: Readonly<{
    timings?: Partial<ClaudeTuiControlTimings>;
  }>;
  /**
   * Startup policy for Claude's heavy-session interstitial ("Resume from summary" vs full
   * session). Defaults to asking the user through the existing AskUserQuestion permission surface.
   */
  resumeChoice?: ClaudeUnifiedResumeChoicePolicy | null | undefined;
  /** Account-scoped policy for Claude's provider-owned pre-hook workspace trust prompt. */
  workspaceTrustPolicy?: ClaudeUnifiedTerminalWorkspaceTrustPolicy | null | undefined;
  /**
   * Dialog-resolution tuning (test seam). `turnEndProbeDelaysMs` are the absolute offsets (from turn
   * settle) of the turn-end/idle dialog re-arm tail.
   */
  dialogResolution?: Readonly<{
    turnEndProbeDelaysMs?: readonly number[];
  }>;
  /** Native AgentRuntime work-state projection; omitting it preserves the legacy metadata owner. */
  publishGoalWorkState?: (snapshot: SessionWorkStateV1, goalControl?: 'set' | 'clear') => void;
  observeTodoWrite?: (row: unknown) => void;
}>;

/**
 * Outcome of an in-flight permission-mode delta application (the host's steer-config seam):
 * `applied`/`scheduled_in_turn` let the steered text join the running turn; `unsupported`/`failed`
 * send the message back to the legacy queue path (mode applies when the queue drains).
 */
export type ClaudeUnifiedInFlightConfigApplyOutcome = Readonly<
  | { status: 'applied' }
  | { status: 'scheduled_in_turn' }
  | { status: 'unsupported'; reason?: string | undefined }
  | { status: 'failed'; reason?: string | undefined }
>;

type TurnCompletionWaiter = Readonly<{
  resolve(): void;
  reject(error: Error): void;
}>;

type ClaudeUnifiedSessionHookServer = AgentSessionHookServerHandle & Readonly<{
  sessionHookSecretFile?: string;
  permissionHookSecretFile?: string;
}>;

type WithSessionId<T> = T extends unknown
  ? T & Readonly<{ sessionId: string }>
  : never;

type ClaudeSessionTerminalComposerClearResult =
  WithSessionId<AgentSessionTerminalComposerClearOutcome>;

type SessionTerminalComposerClearFailureStatusV1 = Extract<
  ClaudeSessionTerminalComposerClearResult,
  { ok: false }
>['status'];

type ClaudeUnifiedPromptDeliveryBlockerClear = Readonly<{
  deliveryBlockedReason?: ClaudeUnifiedPromptDeliveryBlockedReason;
}>;

export type ClaudeUnifiedTerminalNativeRuntime = ClaudeRuntimeTurnOperations & Readonly<{
  compact: NonNullable<AgentSessionRuntime['compact']>;
  refreshSkills: NonNullable<AgentSessionRuntime['refreshSkills']>;
  prepareTerminalPresentation: NonNullable<AgentSessionRuntime['prepareTerminalPresentation']>;
  promptCustody: 'unified_terminal';
  publishInitialSteerStatus(): void;
  observeSourceTranscript(input: ClaudeSourceTranscriptObservation): Promise<void>;
  retirePendingInputs(localIds: readonly string[], turnId: string): void;
  subscribeEffectiveModel: ClaudeEffectiveModelEvidenceSubscription;
  subscribeUsageObservation: ClaudeUsageObservationSubscription<ClaudeRuntimeUsageObservation>;
  subscribeCanonicalAgentSessionEvents: ReturnType<typeof createClaudeRuntimeActivityPublisher>['subscribe'];
  confirmProviderAcceptance(evidence?: ClaudeUnifiedProviderAcceptanceEvidence): Promise<boolean>;
  observeTerminalLifecycle(observation: ClaudeTerminalLifecycleObservation): Promise<void>;
  /**
   * HF-1 (A3-HIGH-1) provider-acceptance watermark seam: the host opts the session's
   * owed-delivery watermark into deferral and confirms accepted row seqs through this handler.
   * Fired ONLY at arbiter acceptance (transcript/hook-confirmed evidence) — injection alone is
   * never acceptance.
   */
  setOnPromptAcceptedByProvider(handler: (info: ClaudeUnifiedPromptDeliveryIdentity) => string | void): void;
  /**
   * Deterministic pre-provider terminalization seam: input rejected before provider custody for
   * a non-retryable prompt-text reason is handled once and must advance durable pending state.
   */
  setOnPromptTerminallyRejectedBeforeProvider(
    handler: (info: ClaudeUnifiedPromptDeliveryIdentity) => void,
  ): void;
  setOnPromptDeliveryOutcome(handler: ((outcome: ClaudeUnifiedPromptDeliveryOutcome) => void) | null): void;
  setOnPromptDeliveryBlockerCleared(
    handler: (info?: ClaudeUnifiedPromptDeliveryBlockerClear) => void,
  ): void;
  setOnUndeliverablePrompts(
    handler: (prompts: ReadonlyArray<ClaudeUnifiedUndeliverablePrompt>) => void,
  ): void;
  sendProviderTurnPrompt(
    prompt: string,
    meta?: ClaudeUnifiedPromptDeliveryMeta,
  ): Promise<ClaudeRuntimePromptSubmissionOutcome>;
  /**
   * ACTIVE-session native `/goal` controls (read off the native runtime by
   * runHostSessionRuntime's SessionRuntimeControls forwarder). Inject a terminal-local
   * `/goal …` control; the resulting `goal_status` attachment is the source of
   * truth. Return a typed `{ ok:false, errorCode }` on failure (never throw).
   */
  setGoal(
    objective: string | undefined,
    options?: Readonly<{ status?: string; tokenBudget?: number | null }>,
  ): Promise<unknown>;
  clearGoal(): Promise<unknown>;
  // Host session-loop in-flight steer hooks (read off the native runtime by
  // runHostSessionRuntime's InFlightSteerController).
  supportsInFlightSteer(): boolean;
  isTurnInFlight(): boolean;
  canSteerPrompt(): boolean;
  canInterruptForPendingInput(): boolean;
  steerPrompt(prompt: string, options?: ClaudeUnifiedPromptDeliveryMeta): Promise<void>;
  // Demand signal from the host: a prompt was queued behind the running turn (mode change /
  // special command / steer fallback). Arms the bounded stale-turn recovery check.
  notifyPromptQueuedDuringTurn(): void;
  /**
   * Apply a steered message's PERMISSION-MODE delta to the RUNNING turn (probe Q-A steer-safe
   * generating window) so the message can steer instead of deferring to turn end. Gated behind
   * the TUI runtime-control feature; without it the result is `unsupported` and the message
   * keeps the legacy queue path.
   */
  applyConfigDeltaInFlight(delta: Readonly<{ permissionMode: string }>): Promise<ClaudeUnifiedInFlightConfigApplyOutcome>;
  clearTerminalComposer(request?: Readonly<{
    sessionId?: string;
    expectedStateAtMs?: number;
  }>): Promise<ClaudeSessionTerminalComposerClearResult>;
  connectedServiceApplicationSettled(): Promise<void>;
  interruptPendingInputAndRun(request: Readonly<{
    sessionId?: string;
    localId: string;
    expectedStateAtMs?: number;
  }>): Promise<unknown>;
}>;

type ClaudeUnifiedPromptDeliveryMeta = Readonly<{
  terminalImages?: TerminalPromptInput['images'];
  localId?: string | null;
  localIds?: readonly string[];
  userMessageSeq?: number | null;
  userMessageSeqs?: readonly number[];
}>;

export type ClaudeUnifiedPromptDeliveryIdentity = Readonly<{
  localIds?: readonly string[];
  userMessageSeq: number | null;
  userMessageSeqs?: readonly number[];
  deliveryBlockedReason?: ClaudeUnifiedPromptDeliveryBlockedReason;
}>;

export type ClaudeUnifiedPromptDeliveryOutcome = ClaudeUnifiedPromptDeliveryIdentity & Readonly<{
  type: 'custody_observed' | 'provider_accepted' | 'rejected_before_write' | 'steer_not_received' | 'possible_write';
  code?: 'host_retired_before_dispatch' | 'invalid_prompt_text' | 'unsupported_action' | 'conditional_steer_unavailable';
  retryable?: boolean;
  reason?: string;
  error?: unknown;
}>;

type ClaudeUnifiedUndeliverablePrompt = Readonly<{
  text: string;
  localIds?: readonly string[];
  userMessageSeq: number | null;
  userMessageSeqs?: readonly number[];
}>;

function mapComposerClearRefusalStatus(
  reason: ClaudeComposerClearRefusalReason,
): SessionTerminalComposerClearFailureStatusV1 {
  switch (reason) {
    case 'generating':
    case 'queued_message_banner':
      return 'generating';
    case 'no_interactive_composer':
    case 'usage_limit_wait':
      return 'not_safe';
    case 'permission_prompt':
    case 'permission_editor':
    case 'trust_prompt':
    case 'switch_model_dialog':
    case 'resume_choice_dialog':
    case 'effort_change_dialog':
    case 'unrecognized_confirmation_dialog':
    case 'slash_picker':
    case 'selection_list':
      return 'dialog_open';
  }
}

function mapComposerClearFailureStatus(
  reason: string,
): SessionTerminalComposerClearFailureStatusV1 {
  if (reason.startsWith('host_dead:')) return 'host_dead';
  if (reason.startsWith('capture_unsupported:') || reason.startsWith('capture_failed:')) {
    return 'capture_unavailable';
  }
  return 'clear_failed';
}

function mapComposerClearResult(
  sessionId: string,
  result: ClaudeUserAuthorizedComposerClearResult,
): ClaudeSessionTerminalComposerClearResult {
  switch (result.status) {
    case 'cleared':
    case 'already_empty':
      return { ok: true, status: result.status, sessionId };
    case 'refused':
      return {
        ok: false,
        status: mapComposerClearRefusalStatus(result.reason),
        sessionId,
        error: result.reason,
      };
    case 'unsupported':
      return { ok: false, status: 'unsupported', sessionId, error: result.reason };
    case 'failed':
      return {
        ok: false,
        status: mapComposerClearFailureStatus(result.reason),
        sessionId,
        error: result.reason,
      };
  }
}

function createProviderAcceptancePendingError(
  snapshot: ReturnType<ClaudeUnifiedInputArbiter['snapshot']>,
  failureState: 'failed_terminal' | 'failed_ambiguous' = 'failed_terminal',
): Error {
  const suffix = snapshot.lastFailureReason ? `: ${snapshot.lastFailureReason}` : '';
  return new ClaudeUnifiedTerminalInjectionFailureError(
    `Claude unified terminal prompt is awaiting provider acceptance${suffix}`,
    failureState,
  );
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readAssistantModelId(row: unknown): string | null {
  return readClaudeMainChainAssistantModelId(row);
}

function readTaskNotificationTranscriptIdentity(row: unknown): Readonly<{
  sessionId: string;
  promptId: string | null;
  uuid: string;
}> | null {
  if (!isRecord(row) || row.type !== 'user' || row.isSidechain === true) return null;
  if (readClaudeTaskLifecycleEnvelope(row)?.subtype !== 'task_notification') return null;
  const sessionId = readClaudeTranscriptProviderSessionId(row);
  const uuid = readNonEmptyString(row.uuid);
  if (!sessionId || !uuid) return null;
  return {
    sessionId,
    promptId: readNonEmptyString(row.prompt_id) ?? readNonEmptyString(row.promptId),
    uuid,
  };
}

function isMatchingTaskNotificationAssistantReaction(
  row: unknown,
  pending: Readonly<{ sessionId: string; transcriptUuid: string }>,
): boolean {
  if (!isRecord(row) || row.type !== 'assistant') return false;
  if (row.isSidechain === true || row.isReplay === true || row.is_replay === true) return false;
  const sessionId = readClaudeTranscriptProviderSessionId(row);
  const parentUuid = readNonEmptyString(row.parentUuid) ?? readNonEmptyString(row.parent_uuid);
  return sessionId === pending.sessionId && parentUuid === pending.transcriptUuid;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isTerminalHostStartupFailure(error: unknown): boolean {
  return isRecord(error) && error.code === 'terminal_host_startup_failed';
}

function readErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  return fallback;
}


function waitMs(ms: number): Promise<void> {
  const delay = Math.max(0, Math.trunc(ms));
  if (delay === 0) return Promise.resolve();
  return sleep(delay);
}

const readEffortFromRuntimeConfigUpdate = readClaudeRuntimeConfigEffortUpdate;
const readUltracodeFromRuntimeConfigUpdate = readClaudeRuntimeConfigUltracodeUpdate;

export function createClaudeUnifiedTerminalTurnOperations(
  params: ClaudeUnifiedTerminalTurnOperationsParams,
): ClaudeUnifiedTerminalNativeRuntime {
  const runtimeAuthIdentity = createClaudeRuntimeAuthIdentity({launchEnv: params.launchEnv, nativeHome: params.ctx.agentRuntime.nativeHome, logger: params.ctx.logger});
  const state = createClaudeUnifiedTerminalRuntimeState();
  const machineAllowedModes = params.machineAllowedPermissionIntents;
  const disableAuto = machineAllowedModes !== undefined && !machineAllowedModes.includes('safe-yolo');
  const handlers = new Set<(message: ClaudeProviderEvent) => void>();
  const effectiveModelListeners = new Set<(evidence: ClaudeEffectiveModelEvidence) => void>();
  const usageObservationListeners = new Set<(observation: ClaudeRuntimeUsageObservation) => void>();
  let currentProviderModel = params.providerModel;
  const completionWaiters = new Set<TurnCompletionWaiter>();
  type TurnCompletionEvidence = Readonly<{
    source: 'hook' | 'transcript' | 'compaction' | 'stale-screen';
    nativeBoundaryId?: string | null;
    hookPromptId?: string | null;
    replyRowId?: string | null;
  }>;
  let acceptedPromptEvidence: Readonly<{ turnId: string; ids: Map<string, boolean> }> | null = null;
  let publishedAssistantReply: Readonly<{ turnId: string; text: string; rowId: string }> | null = null;
  let pendingStopReply: Readonly<{ turnId: string; text: string; evidence: TurnCompletionEvidence }> | null = null;
  let turnTasks: {
    turnId: string;
    awaitingNotification: Set<string>;
    // A foreground Stop with work outstanding keeps the Happier turn open.
    // From then on, only the native chain rooted at its task notification can close it.
    reactionRows: Set<string> | null;
    reactionPromptId: string | null;
    /** How Claude stopped, while the turn waits and Claude does nothing. */
    waitingSince: TurnCompletionEvidence | null;
  } | null = null;
  const publishedFailureTurnIds = new Set<string>();
  const observedCompactionCompletedEventIds = new Set<string>();
  const providerActivityLedger = createClaudeProviderActivityLedger();
  const runtimeActivityPublisher = createClaudeRuntimeActivityPublisher({
    sessionId: params.happierSessionId,
  });
  let pendingTaskNotificationReaction: {
    sessionId: string;
    promptId: string | null;
    transcriptUuid: string | null;
  } | null = null;
  /** The running turn, when the host can name a person for it. */
  let namedTurnId: string | null = null;
  const taskCauses = createClaudeTaskCauseLedger(event => publishTaskCauseEvent(event));
  const typedTurn = createClaudeTypedTurnProof(turnId => {
    if (turnId !== state.activeTurnId) return;
    namedTurnId = turnId;
    publishClaudeUnifiedRuntimeEvent({ handlers, logger: params.ctx.logger,
      event: { kind: 'turn-progress', sessionId: params.happierSessionId, turnId, emittedAtMs: Date.now(), typedInTerminal: true } });
  });
  /** The prompt that opened a turn here, from its hook or its transcript row. */
  let openedByPrompt: Readonly<{ turnId: string; promptId: string | undefined }> | null = null;
  const clearTaskNotificationReaction = (): void => {
    pendingTaskNotificationReaction = null;
    taskCauses.dropUnanswered();
  };
  const promptEchoSuppressor = createClaudeUnifiedPromptEchoSuppressor();
  const terminalOriginLocalIds = createClaudeUnifiedTerminalOriginLocalIdAllocator({
    ctx: params.ctx,
    sessionId: params.happierSessionId,
  });

  function publishProviderTaskInventory(reason: string): Promise<void> {
    return publishClaudeProviderTaskInventory({
      logger: params.ctx.logger,
      logPrefix: '[ClaudeUnifiedTerminal]',
      ledger: providerActivityLedger,
      runtimeActivityPublisher,
      reason,
    });
  }

  function rememberCompactionCompletedEventId(agentEventId: string | null | undefined): boolean {
    if (!agentEventId) return true;
    if (observedCompactionCompletedEventIds.has(agentEventId)) return false;
    observedCompactionCompletedEventIds.add(agentEventId);
    if (observedCompactionCompletedEventIds.size > 512) {
      const oldest = observedCompactionCompletedEventIds.values().next().value;
      if (typeof oldest === 'string') observedCompactionCompletedEventIds.delete(oldest);
    }
    return true;
  }
  // Centralized native `/goal` runtime (SOURCE + EFFECTOR). The source observes
  // every raw transcript row (incl. `goal_status` attachments + system-init
  // `slash_commands`) via the publisher's `onObserveRow`; the effector injects a
  // terminal-local `/goal …` control through the same arbiter as prompts, but without provider-turn
  // custody (late-bound below, since the arbiter is created further down).
  const goalRuntime = createClaudeUnifiedGoalRuntime({
    observeTerminalGoalAdmission: true,
    backendId: 'claude',
    agentId: 'claude',
    getCurrentClaudeSessionId: () => state.providerSessionId ?? null,
    ...(params.publishGoalWorkState
      ? { publishWorkStateSnapshot: params.publishGoalWorkState }
      : {}),
    injectGoalCommand: async (message) => {
      await injectTurnNeutralControlCommand(message);
      return { kind: 'sent-to-terminal' };
    },
    logError: (message, error) => { params.ctx.logger.debug(`[ClaudeUnifiedTerminal] ${message}`, { error }); },
  });
  // Centralized Claude Dynamic Workflow ACTIVITY runtime (CWF2/CWF3/CWF4). Observes the SAME raw
  // transcript channel as the goal source; turns `Workflow`/`Task`/`task_progress` events into durable
  // `activity/workflow_run.v1` records (record-FIRST via the private host-owned System Records port)
  // plus the compact `sessionWorkflowActivityHeadlineV1` headline (SECOND via its typed owner).
  const workflowRuntime = createClaudeUnifiedWorkflowRuntime({
    backendId: 'claude',
    agentId: 'claude',
    getCurrentClaudeSessionId: () => state.providerSessionId ?? null,
    writeSystemRecord: async (request) => {
      await params.ctx.sessions.current.writeSystemRecord(request);
    },
    readSystemRecord: async (request) =>
      await params.ctx.sessions.current.readSystemRecord(request),
    publishHeadlines: async (bundle) => {
      await params.ctx.sessions.current.workflowActivity.publishHeadlines(bundle);
    },
    fileFollow: params.ctx.agentRuntime.transcripts.fileFollow,
    onProviderTaskActivity: (activity) => {
      applyClaudeProviderTaskActivity({
        activity,
        ledger: providerActivityLedger,
        runtimeActivityPublisher,
        logger: params.ctx.logger,
        logPrefix: '[ClaudeUnifiedTerminal]',
      });
    },
    logError: (message, error) => { params.ctx.logger.debug(`[ClaudeUnifiedTerminal] ${message}`, { error }); },
    // On `warn`, not `debug`: a session process runs at `info`, so a debug line here could never be
    // seen in the situation it exists to report.
    reportShapeDrift: (message) => { params.ctx.logger.warn(`[ClaudeUnifiedTerminal] ${message}`); },
  });
  const publishUsageObservation = (observation: ClaudeRuntimeUsageObservation | null): void => {
    if (!observation) return;
    for (const listener of usageObservationListeners) listener(observation);
  };
  const pendingNativeStarts: Array<Readonly<{
    providerSessionId: string; payload: Readonly<Record<string, unknown>>; observedAt: number;
  }>> = [];
  function noteRequiredSourceHistoryLost(error: Error): void {
    stopReadinessWake();
    pendingNativeStarts.length = 0;
    providerActivityLedger.noteObservationLost();
    publishProviderTaskInventory('source-baseline-failed');
    if (state.disposed || !isCanonicalTurnActive() || state.turnCompleted || !state.activeTurnId) return;
    // Stop can precede its ordered reply. Losing that source ends this Turn's
    // wait without treating the raw transcript or the Stop hook as a durable reply.
    pendingStopReply = null;
    state.dispatchAttemptInFlight = false;
    state.turnInFlight = false;
    state.terminalOriginTurnInFlight = false;
    state.turnCompleted = true;
    state.lastTurnFailure = error;
    stopStaleTurnWake();
    recordClaudeUnifiedTurnFailure({ evidence: error,
      fallbackMessage: 'Claude could not publish the Turn from its ordered transcript.', handlers, logger: params.ctx.logger,
      publishedFailureTurnIds, sessionId: params.happierSessionId, turnId: state.activeTurnId });
    settleTurnCompletionWaiters();
  }
  function observeNativeWorkflowHook(
    providerSessionId: string, payload: Readonly<Record<string, unknown>>, observedAt: number, startupReplay?: true,
  ): void {
    workflowRuntime.observeTranscriptMessage({ ...payload, session_id: providerSessionId }, {
      authenticatedHook: true, observedAt, ...(startupReplay ? { startupReplay } : {}),
    });
  }
  function flushPendingNativeStarts(providerSessionId: string): void {
    if (providerTranscriptPublisher.readSourceFollowReadiness().status !== 'ready') return;
    for (const receipt of pendingNativeStarts.splice(0)) {
      if (receipt.providerSessionId === providerSessionId) {
        observeNativeWorkflowHook(providerSessionId, receipt.payload, receipt.observedAt, true);
      }
    }
  }
  const compactionProjection = createClaudeUnifiedCompactionProjection();
  let requestedManualCompactionId: string | null = null;
  let interruptedCompaction: Readonly<{ handle: TerminalHostHandle; prompt: string }> | null = null;
  function publishSourceFact(event: ClaudeHistoricalSourceEvent, historical: boolean,
    publishHistorical: ClaudeSourceTranscriptObservation['publishHistorical']): void | Promise<void> {
    return historical && publishHistorical
      ? publishHistorical(event)
      : publishClaudeUnifiedRuntimeEvent({ handlers, logger: params.ctx.logger, event });
  }
  const providerTranscriptPublisher = createClaudeUnifiedProviderTranscriptPublisher({
    ctx: params.ctx,
    onSourceFollowFailure: noteRequiredSourceHistoryLost,
    onPromptEvidence: evidence => arbiter.observeTranscriptPromptEvidence(evidence),
    historicalProviderSessionId: params.launchIntent?.kind === 'resume_native'
      ? params.launchIntent.providerSessionId
      : params.knownProviderSession?.providerSessionId,
    onPublishPayload: async (payload) => {
      const observation = mapClaudeUnifiedTranscriptLifecyclePayload(payload, params.happierSessionId);
      if (observation) await nativeRuntime.observeTerminalLifecycle(observation);
    },
    onSourceRowSettled: async (row, publishHistorical) => {
      if (isReplayClaudeAgentSdkMessage(row)) return;
      const typedPrompt = readClaudeTypedPrompt(row, params.happierSessionId);
      if (!typedPrompt) return;
      // The App already shows the messages it pasted here itself.
      if (unechoedTextLog.matches(typedPrompt.text)) unechoedTextLog.relinquish(typedPrompt.text, { once: true });
      else await publishHistorical?.(typedPrompt);
    },
    onProveTranscriptIdentity: ({ providerSessionId, transcriptPath }) => {
      adoptProviderSessionId({
        providerSessionId,
        transcriptPath,
        transcriptPathProven: true,
        reason: 'claude-unified-native-transcript',
      });
    },
    onObserveRow: async (row, observation) => {
      const primary = isClaudeUnifiedPrimaryTranscriptRow(row, observation.providerSessionId);
      const replayingSource = observation.phase === 'initial_replay';
      const { publishHistorical } = observation;
      if ((observation.orderedSource || replayingSource)
        && primary) {
        for (const { historical, ...compaction } of compactionProjection.observe(row, observation.providerSessionId,
          readClaudeJsonlRowTimestampMs(row) ?? Date.now(), replayingSource ? true : undefined)) {
          const manualCompactionId = compaction.trigger === 'manual' && !historical ? requestedManualCompactionId : null;
          if (manualCompactionId) requestedManualCompactionId = null;
          await publishSourceFact({ kind: 'context-compaction', sessionId: params.happierSessionId, ...compaction,
            ...(manualCompactionId ? { compactionId: manualCompactionId, trigger: 'manual' as const } : {}) }, historical === true, publishHistorical);
        }
      }
      if (!observation.historicalReplay) {
        await resumeChoiceStartupHandler?.observeTranscript(row);
        if (primary && row.type === 'user' && resumeChoiceStartupHandler?.hasPendingUserAction()) {
          const text = readClaudeTranscriptMessageText(row);
          if (text && isClaudeInterruptionMark(text)) await probeVisibleDialogOnce();
        }
      }
      // Replay pages already display ordinary tool results; only task projections are runtime-owned there.
      const taskLifecycle = readClaudeTaskLifecycleEnvelope(row);
      const orderedTaskResult = isClaudeTaskLifecycleResultEnvelope(taskLifecycle);
      const toolResultSource = !observation.historicalReplay && (!orderedTaskResult || observation.orderedSource)
        ? observation.projectedTaskResult !== undefined ? observation.projectedTaskResult : row
        : replayingSource ? observation.projectedTaskResult : undefined;
      if (toolResultSource) {
        const historical = observation.projectedTaskResultHistorical === true;
        for (const result of extractToolResultBlocksFromSdkMessage(toolResultSource)) {
          await publishSourceFact({ kind: 'tool-result', sessionId: params.happierSessionId,
            emittedAtMs: historical ? readClaudeJsonlRowTimestampMs(toolResultSource) ?? Date.now() : Date.now(),
            toolCallId: result.toolUseId, output: result.output,
            ...(result.isError === undefined ? {} : { isError: result.isError }) }, historical, publishHistorical);
        }
      }
      // A hand-back the task projector could not attach to its launch stays Session-scoped peer text.
      const peerMessage = (observation.orderedSource || replayingSource) && observation.projectedTaskResult === undefined
        ? classifyClaudeNativeTranscriptRow(row).content : null;
      const peerLocalId = peerMessage?.kind === 'peer_message' && peerMessage.peer.handback
        ? buildClaudeJsonlProviderFactLocalIdFromParts({ type: row.type, id: readNonEmptyString((row as Readonly<Record<string, unknown>>).uuid) ?? '' })
        : null;
      if (peerMessage?.kind === 'peer_message' && peerLocalId) {
        await publishSourceFact({ kind: 'transcript-agent-message-committed', sessionId: params.happierSessionId,
          emittedAtMs: readClaudeJsonlRowTimestampMs(row) ?? Date.now(),
          agentId: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID, localId: peerLocalId,
          body: { type: 'message', message: peerMessage.text, peer: peerMessage.peer } }, replayingSource, publishHistorical);
      }
      if (observation.phase === 'initial_replay') {
        workflowRuntime.observeTranscriptMessage(row, { historicalReplay: true });
        return;
      }
      const payload = projectClaudeTranscriptRowToProviderPayload({
        providerSessionId: observation.providerSessionId,
        row,
        suppressPriorEraTurnClosure: observation.historicalReplay,
      });
      const taskActivity = observation.historicalReplay ? null : observeProviderTaskActivity(row, observation.providerSessionId);
      // The answer's first row can be its text; its turn opens before that is published.
      observeTaskNotificationReactionTranscriptRow(row);
      const orderedPrimary = observation.orderedSource && primary && !isReplayClaudeAgentSdkMessage(row);
      const typedPrompt = orderedPrimary && row.type === 'user' ? readClaudeTypedPrompt(row, params.happierSessionId) : null;
      if (typedPrompt && !unechoedTextLog.matches(typedPrompt.text)) typedTurn.typed(row);
      const belongsToTurn = orderedPrimary && observeOrderedTurnTaskRow(row, taskActivity, {
        notification: taskLifecycle?.subtype === 'task_notification' ? taskLifecycle : null,
        independentPrompt: row.type === 'user' && payload?.kind === 'text',
      });
      if (belongsToTurn && state.activeTurnId && row.type === 'assistant') {
        const classification = classifyClaudeNativeTranscriptRow(row);
        const text = classification.content.kind === 'message' ? classification.content.text : null;
        const localId = buildClaudeJsonlProviderFactLocalIdFromParts({ type: row.type, id: row.uuid });
        // A synthetic API error is a failure observation, so only the failure
        // writer commits its words and structured recovery facts.
        if (text && localId && classification.visibility === 'visible'
          && classification.lifecycle.kind !== 'assistant_api_error') {
          publishClaudeUnifiedRuntimeEvent({
            handlers, logger: params.ctx.logger,
            event: { kind: 'transcript-agent-message-committed', sessionId: params.happierSessionId,
              emittedAtMs: readClaudeJsonlRowTimestampMs(row) ?? Date.now(), turnId: state.activeTurnId,
              agentId: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID, localId, body: { type: 'message', message: text } },
          });
          publishedAssistantReply = { turnId: state.activeTurnId, text: text.trim(), rowId: row.uuid };
        }
      }
      const commands = readClaudeNativeCommands(row);
      if (commands !== null) {
        publishClaudeUnifiedRuntimeEvent({
          handlers, logger: params.ctx.logger,
          event: { kind: 'available-commands', sessionId: params.happierSessionId, emittedAtMs: Date.now(), commands },
        });
      }
      if (
        payload?.kind === 'slash_command'
        && parseSpecialCommand(payload.text ?? '').type === 'compact'
      ) {
        // Resume-from-summary is submitted by Claude itself and appears as an authenticated
        // provider transcript slash-command row rather than a UserPromptSubmit hook. Confirm the
        // existing provisional resume turn at that exact boundary so the idle-release timer cannot
        // falsely cancel an active compaction. This is lifecycle evidence only, never Pending
        // acceptance for the queued user prompt that follows compaction.
        nativeResumeTurnBarrier?.observePromptStart();
      }
      const modelSource = currentProviderModel ? 'provider' as const : 'claude-native' as const;
      const observedAtMs = readClaudeJsonlRowTimestampMs(row)
        ?? (observation.historicalReplay ? undefined : Date.now());
      // After /branch, the new log starts with a copy of the conversation. Its replies were counted when they were new.
      const isForkedCopy = (row as Readonly<Record<string, unknown>>).forkedFrom !== undefined;
      if (row.type === 'assistant' && row.message?.usage && !isForkedCopy) {
        publishUsageObservation(buildClaudeAssistantUsageObservation({
          nativeRecordId: row.uuid,
          inferenceId: readClaudeProviderIdentityValue(row.message.id),
          nativeSessionId: readClaudeTranscriptProviderSessionId(row),
          turnId: !observation.historicalReplay && row.isSidechain !== true && !row.parent_tool_use_id
            ? state.activeTurnId : null,
          modelId: readClaudeAssistantModelId(row),
          modelSource,
          ...(observedAtMs === undefined ? {} : { observedAtMs }),
          usage: row.message.usage,
        }));
      } else if (row.type === 'result') {
        // A file row has no query-scoped main-model witness. Retain aggregate accounting
        // without attributing a historical or multi-model result to the live launch selector.
        publishUsageObservation(buildClaudeSdkResultUsageObservation({
          modelId: resolveClaudeSdkResultMainModelId({ modelUsage: row.modelUsage }),
          modelSource,
          ...(observedAtMs === undefined ? {} : { observedAtMs }),
          result: row,
        }));
      }
      if (!observation.historicalReplay) {
        await statuslineApplier.applyModelEvidence({
          source: 'assistant',
          modelId: readAssistantModelId(row),
        });
      }
      // The independent file follower supplies live Goal usage before transcript visibility filtering.
      if (!observation.orderedSource) goalRuntime.source.observeTranscriptMessage(row);
      params.observeTodoWrite?.(row);
      workflowRuntime.observeTranscriptMessage(row, { historicalReplay: observation.historicalReplay });
      if (pendingStopReply?.turnId === state.activeTurnId
        && publishedAssistantReply?.turnId === state.activeTurnId
        && pendingStopReply?.text === publishedAssistantReply?.text) {
        const evidence = pendingStopReply.evidence;
        pendingStopReply = null;
        completeForegroundTurn({ ...evidence, replyRowId: publishedAssistantReply.rowId });
      }
    },
  });
  let onPromptAcceptedByProviderHandler:
    ((info: ClaudeUnifiedPromptDeliveryIdentity) => string | void) | null = null;
  let onPromptTerminallyRejectedBeforeProviderHandler:
    ((info: ClaudeUnifiedPromptDeliveryIdentity) => void) | null = null;
  let onPromptDeliveryOutcomeHandler:
    ((outcome: ClaudeUnifiedPromptDeliveryOutcome) => void) | null = null;
  let onPromptDeliveryBlockerClearedHandler:
    ((info?: ClaudeUnifiedPromptDeliveryBlockerClear) => void) | null = null;
  let onUndeliverablePromptsHandler:
    ((prompts: ReadonlyArray<ClaudeUnifiedUndeliverablePrompt>) => void) | null = null;
  const promptDeliveryTerminalWaiters = new Map<TerminalPromptInput, Readonly<{
    resolve: () => void;
    reject: (error: Error) => void;
  }>>();

  function waitForPromptDeliveryTerminal(input: TerminalPromptInput): Readonly<{
    promise: Promise<void>;
    cancel: () => void;
  }> {
    let resolveTerminal: () => void = () => {};
    let rejectTerminal: (error: Error) => void = () => {};
    const promise = new Promise<void>((resolve, reject) => {
      resolveTerminal = resolve;
      rejectTerminal = reject;
    });
    const waiter = Object.freeze({ resolve: resolveTerminal, reject: rejectTerminal });
    promptDeliveryTerminalWaiters.set(input, waiter);
    return {
      promise,
      cancel: () => {
        if (promptDeliveryTerminalWaiters.get(input) === waiter) {
          promptDeliveryTerminalWaiters.delete(input);
        }
      },
    };
  }

  function settlePromptDeliveryTerminal(input: TerminalPromptInput): void {
    const waiter = promptDeliveryTerminalWaiters.get(input);
    if (!waiter) return;
    promptDeliveryTerminalWaiters.delete(input);
    waiter.resolve();
  }

  function settleAllPromptDeliveryTerminalWaiters(error?: Error): void {
    const waiters = [...promptDeliveryTerminalWaiters.values()];
    promptDeliveryTerminalWaiters.clear();
    for (const waiter of waiters) {
      if (error) waiter.reject(error);
      else waiter.resolve();
    }
  }
  let recentPrimaryProviderUnavailableForPromptDelivery:
    ClaudeUnifiedProviderUnavailablePromptDeliveryWindow | null = null;
  let sessionHookServer: ClaudeUnifiedSessionHookServer | null = null;
  let hookPluginDir: string | null = null;
  let statuslineOverlaySettings: ClaudeStatuslineOverlaySettings | null = null;
  let statuslineTranscriptPath: string | null = null;
  // Transcript path containing a matching primary native row for this id.
  // `statuslineTranscriptPath` only needs a plausible path for the overlay;
  // attaching an empty transcript alone is not resume evidence.
  let provenTranscriptPath: string | null = null;
  // Matched-pair dedupe key: "<providerSessionId> <proven transcriptPath or empty>".
  let publishedProviderSessionId: string | null = null;
  let knownProviderSessionBound = false;
  let sessionStartObservedForReadiness = false;
  let nativeResumeTurnBarrier: ReturnType<typeof createClaudeUnifiedResumeTurnBarrier> | null = null;
  const requestedResumeProviderSessionId = params.launchIntent?.kind === 'resume_native'
    ? params.launchIntent.providerSessionId
    : null;
  let explicitResumeIdentityEstablished = requestedResumeProviderSessionId === null;
  let retainedHostAdopted = false;
  let explicitResumeIdentityFailure: ClaudeUnifiedResumeIdentityMismatchError | null = null;
  // TUI runtime-control controller (feature-gated, lazily created once the host handle exists and
  // the host adapter exposes a control port). `null` means "not (yet) available"; the resolved
  // value is cached so repeated updates share one controller (one lock, one lastVerified).
  let tuiController: ClaudeUnifiedTuiControlController | null = null;
  let tuiControllerPromise: Promise<ClaudeUnifiedTuiControlController | null> | null = null;
  const reconcileTuiControllerTruth = (controller: ClaudeUnifiedTuiControlController, truth: ClaudeStatuslineRuntimeTruth): void => {
    controller.reconcileFromStatusline({
      ...(truth.modelId ? { model: truth.modelId } : {}),
      ...(truth.effortLevel ? { reasoningEffort: truth.effortLevel } : {}),
    });
  };
  let resumeChoiceStartupHandler: ReturnType<typeof createClaudeUnifiedResumeChoiceStartupHandler> | null = null;
  let resumeChoiceControlPortPromise: Promise<TerminalControlPort | null> | null = null;
  const statuslineApplier = createClaudeStatuslineApplier({
    logger: params.ctx.logger,
    readIdentity: () => ({
      providerSessionId: state.providerSessionId,
      transcriptPath: statuslineTranscriptPath,
    }),
    onQuotaEvidence: (evidence) => {
      void recordClaudeRuntimeProviderAccountUsageSnapshot({
        ctx: params.ctx, runtimeAuthIdentity, evidence,
        sessionId: params.happierSessionId, launchEnv: params.launchEnv,
      });
    },
    onRuntimeTruth: (truth) => {
      // All actual native observations reconcile the controller's narrow verification witness.
      const controller: ClaudeUnifiedTuiControlController | null = tuiController;
      if (controller) {
        reconcileTuiControllerTruth(controller, truth);
      }
    },
    onEffectiveModel: (evidence) => {
      for (const listener of effectiveModelListeners) listener(evidence);
    },
    onContextUsage: (contextSnapshot) => {
      publishUsageObservation({ source: 'claude-statusline-context', contextSnapshot });
    },
  });
  let launchModelId = readNonEmptyString(params.initialModelId) ?? params.initialModelOverride ?? null;
  let launchFallbackModelId: string | null = null;
  let launchEffort: string | null = params.supportsEffort === false
    ? null
    : readNonEmptyString(params.initialEffort);
  let launchUltracode = params.supportsEffort !== false && params.initialUltracode === true;
  // Keep the Permissions choice so Build can restore it after a Session Mode override.
  let launchPermissionMode = params.permissionMode;
  let launchAgentModeId = readClaudeSessionPermissionModeOverride(params.agentModeId) === null ? null : params.agentModeId ?? null;
  let observedModeMarker: ClaudeScreenState['completeModeMarker'] = null;
  let launchWorkspaceWrites = params.workspaceWrites ?? 'allow';

  /**
   * Publishes the resume id together with the transcript path that holds its
   * conversation, when this terminal observed a matching native row for that
   * exact id.
   *
   * Dedupe is keyed on the matched pair rather than the id: the terminal learns
   * the id first and its transcript later, so an id-keyed guard would drop the
   * very update that carries the path.
   */
  function publishProviderSessionId(nextSessionId: string, reason: string): void {
    const nativeSessionLogPath = provenTranscriptPath?.trim() || null;
    if (!canPublishSessionResumeIdentity({
      isExistingResume: requestedResumeProviderSessionId === nextSessionId
        || params.knownProviderSession?.providerSessionId === nextSessionId,
      hasResumeEvidence: Boolean(nativeSessionLogPath),
    })) return;
    const publishedIdentity = `${nextSessionId} ${nativeSessionLogPath ?? ''}`;
    if (publishedProviderSessionId === publishedIdentity) return;
    publishedProviderSessionId = publishedIdentity;
    publishClaudeUnifiedRuntimeEvent({
      handlers,
      logger: params.ctx.logger,
      event: {
        kind: 'session-id-publish',
        sessionId: params.happierSessionId,
        emittedAtMs: Date.now(),
        publishedSessionId: nextSessionId,
        source: reason,
        ...(nativeSessionLogPath ? { nativeSessionLogPath } : {}),
      },
    });
  }

  function adoptProviderSessionId(input: Readonly<{
    providerSessionId: string;
    transcriptPath?: string | null;
    /**
     * True only after the transcript publisher observed a matching primary
     * native row at this path for this id. Attachment and hook paths alone
     * are not proof that a newly allocated conversation can be resumed.
     */
    transcriptPathProven?: boolean;
    reason: string;
  }>): void {
    // A proof only proves the id it arrived with, so a re-key discards it before
    // the new id is published and can never inherit a foreign transcript.
    if (state.providerSessionId !== input.providerSessionId) {
      provenTranscriptPath = null;
    }
    state.providerSessionId = input.providerSessionId;
    if (input.transcriptPath) {
      statuslineTranscriptPath = input.transcriptPath;
      if (input.transcriptPathProven === true) {
        provenTranscriptPath = input.transcriptPath;
      }
    }
    publishProviderSessionId(input.providerSessionId, input.reason);
  }

  function readPrimarySessionHookProviderSessionId(
    providerSessionId: string,
    payload: Readonly<Record<string, unknown>>,
  ): string | null {
    return readClaudeProviderIdentityValue(providerSessionId)
      ?? readClaudeProviderIdentityValue(payload.session_id)
      ?? readClaudeProviderIdentityValue(payload.sessionId);
  }

  async function bindKnownProviderSessionTranscript(): Promise<void> {
    if (knownProviderSessionBound) return;
    const knownProviderSession = params.knownProviderSession;
    if (!knownProviderSession) return;
    if (!explicitResumeIdentityEstablished) return;
    if (
      requestedResumeProviderSessionId
      && knownProviderSession.providerSessionId !== requestedResumeProviderSessionId
    ) return;
    const bindResult = await providerTranscriptPublisher.bindKnownLiveTranscript(knownProviderSession);
    knownProviderSessionBound = bindResult.status === 'bound' || bindResult.status === 'unchanged';
    if (
      bindResult.status === 'bound'
      || bindResult.status === 'unchanged'
      || bindResult.status === 'deferred'
    ) {
      adoptProviderSessionId({
        providerSessionId: bindResult.binding.providerSessionId,
        transcriptPath: bindResult.binding.transcriptPath,
        reason: 'claude-unified-known-resume-transcript',
      });
    }
    if (knownProviderSessionBound) flushPendingNativeStarts(knownProviderSession.providerSessionId);
  }

  async function observeRetainedProviderIdentity(providerSessionId: string | null): Promise<boolean> {
    if (!retainedHostAdopted || !requestedResumeProviderSessionId || explicitResumeIdentityEstablished) return false;
    if (!providerSessionId) return false;
    if (providerSessionId !== requestedResumeProviderSessionId) {
      failExplicitResumeIdentityMismatch({ observedProviderSessionId: providerSessionId, source: 'retained_host_observation' });
      return false;
    }
    // Only a current authenticated primary hook/statusline proves the surviving
    // Agent's ID. The host receipt proves its PTY and runner custody, not identity.
    explicitResumeIdentityEstablished = true;
    // A concurrent prompt must not inherit the provisional turn while binding awaits I/O.
    nativeResumeTurnBarrier?.observeRetainedProviderSession();
    await bindKnownProviderSessionTranscript();
    return true;
  }

  function readProviderInputReadinessBlocker(): 'resume_identity_unverified' | 'transcript_admission_pending' | null {
    if (!explicitResumeIdentityEstablished) return 'resume_identity_unverified';
    const sourceReadiness = providerTranscriptPublisher.readSourceFollowReadiness();
    if (sourceReadiness.status === 'failed') throw sourceReadiness.error;
    // Fresh startup may submit before its first hook: its source replays from zero.
    // A known resumed source must establish its historical replay cutoff before input.
    if (sourceReadiness.status === 'pending' || (sourceReadiness.status === 'unbound' && (params.knownProviderSession || requestedResumeProviderSessionId))) {
      return 'transcript_admission_pending';
    }
    return null;
  }

  const startupReadinessPollIntervalMs = Math.max(1, Math.trunc(
    params.startupReadiness?.pollIntervalMs ?? DEFAULT_STARTUP_READINESS_POLL_INTERVAL_MS,
  ));
  let lastReadinessKind: 'writable' | 'writable_steer' | 'usage_limit_dialog' | 'deferred' | 'failed' = 'deferred';
  let lastSteerVetoReason: string | null = null;
  const wake = createClaudeUnifiedTerminalWake();
  let captureStyleBlockNoticeCustodied = false;
  const queuedBannerCustodyTimers = new Set<ReturnType<typeof setTimeout>>();
  const staleTurnRecoveryConfig = {
    windowMs: Math.max(1, Math.trunc(params.staleTurnRecovery?.windowMs ?? DEFAULT_STALE_TURN_RECOVERY_WINDOW_MS)),
    pollIntervalMs: Math.max(1, Math.trunc(params.staleTurnRecovery?.pollIntervalMs ?? DEFAULT_STALE_TURN_RECOVERY_POLL_INTERVAL_MS)),
  };
  let staleTurnDemandActive = false;
  const dialogTurnEndProbeDelaysMs: readonly number[] = sanitizeTurnEndProbeDelaysMs(
    params.dialogResolution?.turnEndProbeDelaysMs,
  );
  let turnEndDialogProbeGeneration = 0;
  let turnEndDialogProbeEscalated = false;
  let lastProviderActivityAtMs: number | null = null;
  let lastTurnProgressPublishedAtMs: number | null = null;
  const publishedLifecycleStartTurnIds = new Set<string>();
  const publishedTerminalLifecycleTurnIds = new Set<string>();
  /**
   * Messages of the App whose own transcript row hasn't come yet. That row looks typed, and uses its record up:
   * the same text can wait twice, and somebody can type it later. Durable, because a row can come to the next runner.
   */
  const unechoedTextLog = createPersistedClaudeUnifiedOwnInjectedTextLog({
    storage: params.ctx.storage.daemonSession,
    onStorageError: (operation, error) => {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] own-injected-text log storage degraded', { operation, error });
    },
  });
  // A leftover own draft must also be recognized by the next runner process (ported S-1), or it
  // reads as a foreign user draft and idle injection starves. Claude can put a message back after its row.
  const ownInjectedTextLog = createClaudeUnifiedOwnInjectedTextLog();
  const ownInjectedTextHydrated = unechoedTextLog.hydrated.then(() => {
    for (const text of unechoedTextLog.snapshot()) ownInjectedTextLog.record(text);
  });
  const recentProviderPromptSubmissions: ClaudeUnifiedProviderAcceptanceEvidence[] = [];
  type RuntimeConfigDeliveryBlocker = 'mode_pending' | 'runtime_config_blocked';
  let pendingRuntimeConfigDeliveryBlocker: RuntimeConfigDeliveryBlocker | null = null;
  let pendingProviderUnavailableDeliveryBlocker = false;
  let pendingTerminalHostStartupFailurePromptMeta: ClaudeUnifiedPromptDeliveryMeta | null = null;

  function isCanonicalTurnActive(): boolean {
    return state.turnInFlight || state.terminalOriginTurnInFlight;
  }

  function notifyPromptDeliveryBlockerCleared(
    deliveryBlockedReason: ClaudeUnifiedPromptDeliveryBlockedReason,
  ): void {
    arbiter.clearHeadBeforeProviderBlock(deliveryBlockedReason);
    try {
      onPromptDeliveryBlockerClearedHandler?.({ deliveryBlockedReason });
    } catch (error) {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] onPromptDeliveryBlockerCleared handler failed', { error });
    }
  }

  function notePromptDeliveryBlockerEmitted(
    deliveryBlockedReason: ClaudeUnifiedPromptDeliveryBlockedReason | undefined,
  ): void {
    if (deliveryBlockedReason === 'provider_unavailable_before_acceptance') {
      pendingProviderUnavailableDeliveryBlocker = true;
    }
  }

  function clearProviderUnavailableDeliveryBlockerIfNeeded(): void {
    if (!pendingProviderUnavailableDeliveryBlocker) return;
    pendingProviderUnavailableDeliveryBlocker = false;
    notifyPromptDeliveryBlockerCleared('provider_unavailable_before_acceptance');
  }

  function blockPendingDeliveryForTerminalHostStartupFailure(): void {
    const identity = buildPromptDeliveryIdentityFromMeta(pendingTerminalHostStartupFailurePromptMeta, {
      deliveryBlockedReason: 'terminal_host_unreachable',
    });
    if (!identity) return;
    try {
      onPromptTerminallyRejectedBeforeProviderHandler?.(identity);
      notePromptDeliveryBlockerEmitted('terminal_host_unreachable');
    } catch (error) {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] terminal-host pending delivery block handler failed', { error });
    }
  }

  function canRejectCurrentQueuedPromptBeforeProvider(
    reason: ClaudeUnifiedPromptDeliveryBlockedReason,
  ): boolean {
    if (reason === 'capture_style_unavailable') return false;
    if (reason === 'runtime_config_blocked' && isCanonicalTurnActive()) {
      return false;
    }
    return true;
  }

  function isRuntimeConfigUpdatePromptDependent(update: Readonly<Record<string, unknown>>): boolean {
    return readNonEmptyString(update.permissionMode) !== null || readNonEmptyString(update.modeId) !== null;
  }

  function rememberRuntimeConfigModeChange({ modeChange }: RuntimeConfigApplyOutcome): void {
    if (!modeChange) return;
    const { desired, outcome } = modeChange;
    if (outcome.status !== 'applied' || isRuntimeConfigChangePromptBlocking(outcome)) {
      setRuntimeConfigDeliveryBlocker(
        isModeWaitingForReadiness(outcome) ? 'mode_pending' : 'runtime_config_blocked',
      );
      return;
    }
    observedModeMarker = tuiController?.getLastVerifiedRuntimeConfig().modeMarker ?? null;
    launchPermissionMode = desired.permissionMode ?? launchPermissionMode;
    if (desired.agentModeId !== undefined) launchAgentModeId = desired.agentModeId;
    setRuntimeConfigDeliveryBlocker(null);
  }

  function rememberRuntimeConfigUpdateOutcome<T extends ClaudeProviderConfigurationOutcome | void>(
    outcome: T,
    blocker?: RuntimeConfigDeliveryBlocker | null,
  ): T {
    if (outcome && blocker !== undefined) setRuntimeConfigDeliveryBlocker(blocker);
    return outcome;
  }

  function setRuntimeConfigDeliveryBlocker(blocker: RuntimeConfigDeliveryBlocker | null): void {
    const previous = pendingRuntimeConfigDeliveryBlocker;
    pendingRuntimeConfigDeliveryBlocker = blocker;
    if (previous === 'runtime_config_blocked' && blocker !== 'runtime_config_blocked') {
      notifyPromptDeliveryBlockerCleared('runtime_config_blocked');
    }
  }

  function rejectCurrentQueuedPromptBeforeProvider(
    reason: ClaudeUnifiedPromptDeliveryBlockedReason,
  ): boolean {
    if (!canRejectCurrentQueuedPromptBeforeProvider(reason)) return false;
    const reversible = isClaudeUnifiedPromptDeliveryBlockReversible(reason);
    const rejected = reversible
      ? arbiter.blockHeadBeforeProvider({ deliveryBlockedReason: reason })
      : arbiter.rejectHeadBeforeProvider({ deliveryBlockedReason: reason });
    if (!rejected) return false;
    state.dispatchAttemptInFlight = false;
    if (reversible) state.turnCompleted = true;
    settleTurnCompletionWaiters();
    return true;
  }

  function failExplicitResumeIdentityMismatch(params2: Readonly<{
    observedProviderSessionId: string | null;
    source: string | null;
  }>): void {
    if (explicitResumeIdentityFailure) return;
    explicitResumeIdentityFailure = recordClaudeUnifiedResumeIdentityMismatchFailure({
      handlers,
      logger: params.ctx.logger,
      publishedFailureTurnIds,
      sessionId: params.happierSessionId,
      turnId: state.activeTurnId,
      allocateTurnWhenIdle: state.activeTurnId === null,
    });
    params.ctx.logger.warn('[ClaudeUnifiedTerminal] explicit resume identity validation failed', {
      sessionId: params.happierSessionId,
      expectedProviderSessionId: requestedResumeProviderSessionId,
      observedProviderSessionId: params2.observedProviderSessionId,
      source: params2.source,
    });
    nativeResumeTurnBarrier?.observeTerminal();
    state.lastTurnFailure = explicitResumeIdentityFailure;
    state.turnCompleted = true;
    state.turnInFlight = false;
    state.terminalOriginTurnInFlight = false;
    rejectCurrentQueuedPromptBeforeProvider('resume_identity_mismatch');
    settleTurnCompletionWaiters();
  }

  function assertExplicitResumeIdentityDidNotFail(): void {
    if (explicitResumeIdentityFailure) throw explicitResumeIdentityFailure;
  }

  function handlePendingRuntimeConfigDeliveryBlockerBeforeDrain(): boolean {
    if (pendingRuntimeConfigDeliveryBlocker !== 'runtime_config_blocked') return false;
    if (rejectCurrentQueuedPromptBeforeProvider('runtime_config_blocked')) {
      return true;
    }
    if (!isCanonicalTurnActive()) return false;
    ensureStaleTurnWake();
    return true;
  }

  async function applyRuntimeConfigBeforePromptWrite(includeNonMode: boolean): Promise<boolean> {
    const outcome = await tuiController?.applyPendingRuntimeConfig(includeNonMode);
    if (outcome) {
      rememberRuntimeConfigModeChange(outcome);
      await publishRuntimeConfigOutcome(outcome);
    } else if (pendingRuntimeConfigDeliveryBlocker === 'mode_pending') {
      // Another apply can consume the pending mode while this call waits for the control lock.
      // Its outcome settles the same blocker. A pending mode still present here is unverified.
      setRuntimeConfigDeliveryBlocker('runtime_config_blocked');
    }
    handlePendingRuntimeConfigDeliveryBlockerBeforeDrain();
    return pendingRuntimeConfigDeliveryBlocker === null;
  }

  function rememberRecentProviderPromptSubmission(
    evidence: ClaudeUnifiedProviderAcceptanceEvidence,
  ): void {
    recentProviderPromptSubmissions.push(evidence);
    while (recentProviderPromptSubmissions.length > MAX_RECENT_PROVIDER_PROMPT_SUBMISSIONS) {
      recentProviderPromptSubmissions.shift();
    }
  }

  async function replayRecentProviderPromptSubmissions(): Promise<void> {
    if (recentProviderPromptSubmissions.length === 0) return;
    const submissions = recentProviderPromptSubmissions.splice(0);
    for (const submission of submissions) {
      await arbiter.confirmProviderAcceptance(submission);
    }
  }

  const publishSessionEvent = async (
    event: Parameters<AgentSessionHostServices['transcripts']['publishSessionEvent']>[0],
    opts?: Readonly<{
      failureWarnMessage?: string;
      debugMeta?: Readonly<Record<string, unknown>>;
    }>,
  ): Promise<Readonly<{ status: 'custodied' }>> => {
    const eventType = typeof event.type === 'string' ? event.type : 'unknown';
    try {
      return await params.ctx.agentRuntime.transcripts.publishSessionEvent(event);
    } catch (error) {
      params.ctx.logger.warn(
        opts?.failureWarnMessage ?? '[ClaudeUnifiedTerminal] durable session-event publication failed',
        { error, eventType, ...opts?.debugMeta },
      );
      throw error;
    }
  };
  // Single owner of the runtime-config-outcome session-event emission (grouped per status,
  // transition-deduped). Dedupe commits only after the host-owned transcript outbox accepts custody.
  const runtimeConfigOutcomeEmitter = createClaudeUnifiedRuntimeConfigOutcomeEmitter({
    sendSessionEvent: async (event: ClaudeUnifiedRuntimeConfigOutcomeSessionEvent) => {
      return await publishSessionEvent(event, {
        failureWarnMessage: '[ClaudeUnifiedTerminal] runtime-config-outcome publish failed',
        debugMeta: { status: event.status },
      });
    },
  });

  function readConfirmedControlModelId(observed: string | null, requested: string | null): string | null {
    if (!observed || observed === requested) return observed;
    for (const model of CLAUDE_STATIC_MODELS) {
      if (observed === model.id || observed === model.extendedContextModelId || model.aliases?.includes(observed)) {
        return observed;
      }
      if (observed === model.name) {
        if (requested && model.aliases?.includes(requested)) return requested;
        // The same label covers dated, extended and cloud forms of this ID; the statusline reports which one runs.
        return requested && requested !== model.id && requested.includes(model.id) ? null : model.id;
      }
      if (model.extendedContextModelId && observed === `${model.name} (1M context)`) {
        return model.extendedContextModelId;
      }
    }
    // A display name alone cannot establish provider identity. The statusline reports the ID.
    return null;
  }

  async function publishRuntimeConfigOutcome(outcome: RuntimeConfigApplyOutcome): Promise<void> {
    // Every native observation updates truth, even when its presentation event was emitted before.
    // Per-change success also remains evidence when another control in the batch fails.
    const observedChanges = outcome.changes.filter(change => change.status === 'applied'
      && !isDeferredTiming(change.timing) && change.reason !== 'delivered_unverified');
    const model = observedChanges.find(change => change.key === 'model');
    const observed = typeof model?.effective === 'string' ? model.effective : null;
    const requested = typeof model?.requested === 'string' ? model.requested : null;
    const modelId = readConfirmedControlModelId(observed, requested);
    const reasoningEffort = readVerifiedRuntimeConfigEffort({ status: 'applied', changes: observedChanges });
    if (modelId || reasoningEffort) {
      await statuslineApplier.applyModelEvidence({ source: 'control', modelId, reasoningEffort });
    }
    await runtimeConfigOutcomeEmitter.emit(outcome);
  }

  function buildPromptDeliveryIdentity(
    input: TerminalPromptInput,
    options?: Readonly<{
      deliveryBlockedReason?: ClaudeUnifiedPromptDeliveryIdentity['deliveryBlockedReason'];
    }>,
  ): ClaudeUnifiedPromptDeliveryIdentity {
    const userMessageSeq = typeof input.origin?.userMessageSeq === 'number'
      ? input.origin.userMessageSeq
      : null;
    return {
      userMessageSeq,
      ...(input.origin?.localIds && input.origin.localIds.length > 0
        ? { localIds: input.origin.localIds }
        : {}),
      ...(input.origin?.userMessageSeqs && input.origin.userMessageSeqs.length > 0
        ? { userMessageSeqs: input.origin.userMessageSeqs }
        : {}),
      ...(options?.deliveryBlockedReason ? { deliveryBlockedReason: options.deliveryBlockedReason } : {}),
    };
  }

  function normalizePromptDeliveryMetaLocalIds(meta: ClaudeUnifiedPromptDeliveryMeta | null): string[] {
    if (!meta) return [];
    const rawLocalIds = [meta.localId, ...(meta.localIds ?? [])];
    const localIds: string[] = [];
    const seen = new Set<string>();
    for (const rawLocalId of rawLocalIds) {
      const localId = readClaudePendingLocalId(rawLocalId);
      if (localId === null || seen.has(localId)) continue;
      seen.add(localId);
      localIds.push(localId);
    }
    return localIds;
  }

  function buildPromptDeliveryIdentityFromMeta(
    meta: ClaudeUnifiedPromptDeliveryMeta | null,
    options: Readonly<{
      deliveryBlockedReason: ClaudeUnifiedPromptDeliveryIdentity['deliveryBlockedReason'];
    }>,
  ): ClaudeUnifiedPromptDeliveryIdentity | null {
    const localIds = normalizePromptDeliveryMetaLocalIds(meta);
    const userMessageSeq = typeof meta?.userMessageSeq === 'number' ? meta.userMessageSeq : null;
    const rawUserMessageSeqs: readonly number[] = meta?.userMessageSeqs ?? [];
    const userMessageSeqs = rawUserMessageSeqs.filter((seq) => Number.isInteger(seq) && seq >= 0);
    if (localIds.length === 0 && userMessageSeq === null && userMessageSeqs.length === 0) return null;
    return {
      userMessageSeq,
      ...(localIds.length > 0 ? { localIds } : {}),
      ...(userMessageSeqs.length > 0 ? { userMessageSeqs } : {}),
      ...(options.deliveryBlockedReason ? { deliveryBlockedReason: options.deliveryBlockedReason } : {}),
    };
  }

  function recordPrimaryProviderUnavailableForPromptDelivery(evidence: unknown, observedAtMs: number): boolean {
    const usageLimitDetails = mapClaudeProviderFailureToUsageDetails(evidence);
    if (!usageLimitDetails) return false;
    const unavailableUntilMs = resolveClaudeUnifiedProviderUnavailableUntilMs(
      usageLimitDetails,
      observedAtMs,
    );
    if (unavailableUntilMs !== null) recentPrimaryProviderUnavailableForPromptDelivery = { unavailableUntilMs };
    return true;
  }

  function resolveProviderUnavailablePromptTerminalRejection(
    _input: TerminalPromptInput,
    result: Extract<TerminalInputInjectionResult, { status: 'failed' }>,
  ): ClaudeUnifiedPromptTerminalRejection | undefined {
    if (
      result.reason !== 'ambiguous_provider_acceptance'
      || result.phase !== 'after_enter_unknown'
      || !isClaudeUnifiedProviderUnavailablePromptDeliveryWindowActive(
        recentPrimaryProviderUnavailableForPromptDelivery,
        Date.now(),
      )
    ) {
      return undefined;
    }
    return { deliveryBlockedReason: 'provider_unavailable_before_acceptance' };
  }

  function isTuiRuntimeControlFeatureEnabled(): boolean {
    try {
      return params.ctx.features.isEnabled(CLAUDE_UNIFIED_TUI_RUNTIME_CONTROL_FEATURE_ID) === true;
    } catch {
      // Fail-closed: a missing/throwing feature service means the gate is OFF.
      return false;
    }
  }

  async function ensureTuiController(): Promise<ClaudeUnifiedTuiControlController | null> {
    if (state.disposed || !state.handle) return null;
    if (!isTuiRuntimeControlFeatureEnabled()) return null;
    if (!tuiControllerPromise) {
      const handle = state.handle;
      tuiControllerPromise = (async () => {
        const port = await params.ctx.agentRuntime.terminalHost.controlPort(handle);
        if (!port) return null;
        const controller = createClaudeUnifiedTuiControlController({
          port,
          featureEnabled: true,
          supportsInFlightSettings: () => {
            // Claude Code 2.1.73 made /effort executable during a response, matching /model.
            const version = statuslineApplier.readRunningVersion();
            return version !== null && compareVersions(version, '2.1.73') >= 0;
          },
          settingsGuard: createClaudeSettingsGuard({
            // The SPAWNED process env decides which config root `/model`/`/effort` mutate.
            configDir: resolveClaudeConfigRootFromEnv(params.launchEnv),
          }),
          telemetry: createClaudeTuiControlTelemetrySink({ logger: params.ctx.logger }),
          ...(params.tuiControl?.timings ? { timings: params.tuiControl.timings } : {}),
          ownComposerTexts: ownInjectedTextLog,
          onControlCommandTyped: (commandText) => {
            promptEchoSuppressor.recordAcceptedPrompt({ text: commandText });
          },
          onControlCommandTextEntered: (commandText) => {
            // TYPE-time registration only (ported S-7): a typed-but-never-submitted command can
            // survive the cleanup Escape as a composer leftover that must read as OUR OWN residue.
            // Echo suppression stays on the submit hook — suppressing the echo of a never-submitted
            // text could swallow a real user message.
            ownInjectedTextLog.record(commandText);
          },
        });
        tuiController = controller;
        reconcileTuiControllerTruth(controller, statuslineApplier.readRuntimeTruth());
        return controller;
      })().catch((error) => {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] TUI runtime-control controller unavailable', { error });
        return null;
      });
    }
    return tuiControllerPromise;
  }

  async function ensureResumeChoiceStartupHandler(
    handle: TerminalHostHandle,
  ): Promise<ReturnType<typeof createClaudeUnifiedResumeChoiceStartupHandler> | null> {
    if (resumeChoiceStartupHandler) return resumeChoiceStartupHandler;
    if (!resumeChoiceControlPortPromise) {
      resumeChoiceControlPortPromise = params.ctx.agentRuntime.terminalHost.controlPort(handle).catch((error: unknown) => {
        params.ctx.logger.debug('[ClaudeUnifiedTerminal] resume-choice control port unavailable', { error });
        return null;
      });
    }
    const port = await resumeChoiceControlPortPromise;
    if (!port) return null;
    resumeChoiceStartupHandler = createClaudeUnifiedResumeChoiceStartupHandler({
      ctx: params.ctx,
      sessionId: params.happierSessionId,
      isAskFirstSelected: () => launchAgentModeId === CLAUDE_ASK_FIRST_MODE_ID,
      onNativeToolApproved: (toolName) => completeClaudePlanModeBestEffort(params.ctx, toolName),
      policy: params.resumeChoice,
      workspaceTrustPolicy: params.workspaceTrustPolicy,
      port,
      settleMs: params.tuiControl?.timings?.commandSettleMs ?? DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS.commandSettleMs,
      verifyPollIntervalMs: params.tuiControl?.timings?.verifyPollIntervalMs ?? DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS.verifyPollIntervalMs,
      verifyPollTimeoutMs: params.tuiControl?.timings?.verifyPollTimeoutMs ?? DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS.verifyPollTimeoutMs,
      wait: waitMs,
      runtimeConfig: {
        model: launchModelId,
        reasoningEffort: launchEffort,
        ultracode: launchUltracode,
      },
      isRuntimeControlInFlight: () => tuiController?.isControlInFlight() === true,
      // resume_choice is owned by the startup resolver only while startup is active (before the
      // provider SessionStart hook is observed). Post-startup the resolver fails OPEN — a resume
      // dialog surfacing during the idle probe is published like any other dialog, never silently
      // deferred to a dedicated startup owner that is already gone.
      isStartupActive: () => !sessionStartObservedForReadiness,
      onPendingUserActionChange: (pending) => {
        if (pending) {
          stopReadinessWake();
          return;
        }
        ensureReadinessWake();
      },
    });
    return resumeChoiceStartupHandler;
  }

  async function maybeHandleStartupResumeChoiceDialog(
    handle: TerminalHostHandle,
    screen: ReturnType<typeof parseClaudeScreenState>,
  ): Promise<ClaudeUnifiedResumeChoiceStartupResult> {
    // Registry-driven: the generalized startup dialog resolver reacts to EVERY recognized dialog
    // (incl. usage-limit) plus the fail-closed unrecognized-confirmation notice, not only the four
    // original screens, so a newly surfaced dialog is never silently ignored at the drive point.
    const startupDialogVisible = hasClaudeUnifiedVisibleDialog(screen);
    if (!startupDialogVisible && !resumeChoiceStartupHandler) {
      return 'unhandled';
    }
    const handler = await ensureResumeChoiceStartupHandler(handle);
    return handler ? await handler.handle(screen) : 'unhandled';
  }

  function resumeChoiceUserActionPending(): boolean {
    return resumeChoiceStartupHandler?.hasPendingUserAction() === true;
  }
  let consecutiveUserDraftDeferrals = 0;
  let userDraftEpisodeStartedAtMs: number | null = null;
  let userDraftEscalated = false;
  // Seam A: publish live steer availability (+reason) into agentState.capabilities so the UI's
  // delivery decision can share the terminal's steer window.
  const steerCapabilityPublisher = createClaudeUnifiedSteerCapabilityPublisher({
    publishStatus: params.activeInput?.publishStatus ?? (() => undefined),
    logger: params.ctx.logger,
    isCanonicalTurnActive: () => !state.disposed && (state.turnInFlight || state.terminalOriginTurnInFlight),
    // Lane Q: resolved once at runtime creation; the UI's "Apply & steer now" gate is fail-closed
    // on this static capability, so it must land before the first steered send.
    inFlightConfigApplySupported: isTuiRuntimeControlFeatureEnabled(),
  });
  let usageLimitDialogRelease: Promise<boolean> | undefined;
  function releaseUsageLimitDialog(handle: TerminalHostHandle): Promise<boolean> {
    // Exact application and prompt injection can overlap while the pane repaints.
    usageLimitDialogRelease ??= (async () => {
      const port = await params.ctx.agentRuntime.terminalHost.controlPort(handle);
      if (!port) return false;
      await releaseUsageLimitDialogBeforePromptInjection({
        port, wait: waitMs,
        settleMs: params.tuiControl?.timings?.commandSettleMs ?? DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS.commandSettleMs,
      });
      return true;
    })().finally(() => { usageLimitDialogRelease = undefined; });
    return usageLimitDialogRelease;
  }
  const arbiter = createClaudeUnifiedInputArbiter({
    wake,
    onPromptDeferred: ensureReadinessWake,
    preparePromptWrite: () => {
      const idleComposer = lastReadinessKind === 'writable';
      if (pendingRuntimeConfigDeliveryBlocker === null) {
        return idleComposer && tuiController?.hasPendingRuntimeConfig()
          ? applyRuntimeConfigBeforePromptWrite(true)
          : true;
      }
      if (pendingRuntimeConfigDeliveryBlocker === 'mode_pending') {
        return applyRuntimeConfigBeforePromptWrite(idleComposer);
      }
      rejectCurrentQueuedPromptBeforeProvider('runtime_config_blocked');
      return false;
    },
    injectPrompt: async (input, delivery) => {
      const handle = await ensureHost();
      // Never interleave prompt bytes with an in-flight control sequence (slash command /
      // mode cycle): the controller holds the terminal lock; wait for it to drain first.
      if (tuiController) await tuiController.whenControlIdle();
      // A source rebind can begin while the control lock is held. Recheck the same
      // admission owner immediately before handing prompt bytes to the terminal.
      if (readProviderInputReadinessBlocker()) {
        return { status: 'deferred', reason: 'provider_starting', recoverable: true, observedAt: Date.now() };
      }
      try {
        const hasControlPort = await releaseUsageLimitDialog(handle);
        if (!hasControlPort && lastReadinessKind === 'usage_limit_dialog') {
          throw new Error('claude_usage_dialog_control_port_unavailable');
        }
      } catch (error) {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] usage-limit dialog release deferred prompt injection', { error });
        return { status: 'deferred', reason: 'provider_starting', recoverable: true, observedAt: Date.now() };
      }
      if (input.origin.kind === 'ui_pending') await runtimeAuthIdentity.captureRequest();
      if (readProviderInputReadinessBlocker()) {
        return { status: 'deferred', reason: 'provider_starting', recoverable: true, observedAt: Date.now() };
      }
      // Recorded BEFORE the injection so failed/partial attempts (the own-leftover class)
      // are matchable too.
      ownInjectedTextLog.record(input.text);
      unechoedTextLog.record(input.text);
      const result = await params.ctx.agentRuntime.terminalHost.injectUserPrompt(handle, {
        ...input, resolveDeliveryState: delivery?.resolveDeliveryState,
      });
      // Nothing was written, so no row comes for this attempt.
      if (result.status === 'deferred' || (result.status === 'failed' && result.duplicateRisk === 'none')) {
        ownInjectedTextLog.relinquish(input.text, { once: true });
        unechoedTextLog.relinquish(input.text, { once: true });
      }
      if (result.status === 'failed'
        && result.phase === 'during_write'
        && result.duplicateRisk !== 'none') {
        ownInjectedTextLog.recordPossiblePartialResidue(input.text);
      }
      return result;
    },
    onPromptInjected: async (input, acceptance) => {
      recordProviderActivity();
      scheduleQueuedBannerCustodyCheck(input, acceptance.acceptedAs);
      // A slash command can replace the composer with a native chooser without a hook or
      // turn-lifecycle event. Its Enter write may finish just before Claude paints the chooser, so
      // reuse the existing bounded control settle before probing the single dialog owner once.
      if (input.text.trimStart().startsWith('/')) {
        await waitMs(
          params.tuiControl?.timings?.commandSettleMs
            ?? DEFAULT_CLAUDE_TUI_CONTROL_TIMINGS.commandSettleMs,
        );
      }
      await probeVisibleDialogOnce();
      await replayRecentProviderPromptSubmissions();
    },
    onPromptAccepted: async (input, acceptance) => {
      recordProviderActivity();
      promptEchoSuppressor.recordAcceptedPrompt({
        text: input.text,
        agentTurnId: acceptance.agentTurnId ?? null,
        retainUntilObserved: hasCanonicalPendingOwner(input),
      });
      // HF-1: provider acceptance is the watermark-confirmation point for this prompt's row seq.
      let acceptedTurnId: string | void = undefined;
      try {
        acceptedTurnId = onPromptAcceptedByProviderHandler?.(buildPromptDeliveryIdentity(input));
      } catch (error) {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] onPromptAcceptedByProvider handler failed', { error });
      }
      if (acceptance.acceptedAs === 'in_flight_steer' && acceptedTurnId
        && publishedTerminalLifecycleTurnIds.has(acceptedTurnId)) {
        // Claude dequeued this prompt after the turn that the App steered had ended.
        ensureTerminalOriginTurnStarted(input.text, null);
      } else {
        ensureAcceptedTurnStarted(input, acceptedTurnId);
      }
      rememberAcceptedNativePrompt(acceptance.acceptanceEvidenceId, acceptance.source === 'transcript');
      state.turnInFlight = true;
      settlePromptDeliveryTerminal(input);
      if (acceptance.acceptedAs !== 'in_flight_steer') {
        await observeActiveTurnSteerWindow();
      }
    },
    onPendingDeliveryDelayed: () => {
      void publishSessionEvent({
        type: 'message',
        message: "Happier is still waiting for Claude's terminal to finish handling a message. Pending delivery may be delayed. Check the terminal before retrying.",
      }).catch(() => undefined);
    },
    onPromptTerminallyRejectedBeforeProvider: async (input, result, rejection) => {
      try {
        if (result.reason === 'unsupported' && result.phase === 'before_write' && result.duplicateRisk === 'none') {
          onPromptDeliveryOutcomeHandler?.({
            type: 'rejected_before_write',
            ...buildPromptDeliveryIdentity(input),
            code: 'unsupported_action',
            retryable: false,
          });
          return;
        }
        if (result.reason === 'invalid_prompt_text' || result.reason === 'pane_dead') {
          onPromptDeliveryOutcomeHandler?.({
            type: 'rejected_before_write',
            ...buildPromptDeliveryIdentity(input),
            ...(result.reason === 'pane_dead' ? {
              code: 'host_retired_before_dispatch',
              reason: 'Claude exited before the input was written.',
            } : {
              code: result.reason,
              retryable: result.recoverable,
            }),
          });
          return;
        }
        onPromptTerminallyRejectedBeforeProviderHandler?.(buildPromptDeliveryIdentity(input, {
          ...(rejection?.deliveryBlockedReason ? { deliveryBlockedReason: rejection.deliveryBlockedReason } : {}),
        }));
        notePromptDeliveryBlockerEmitted(rejection?.deliveryBlockedReason);
      } catch (error) {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] onPromptTerminallyRejectedBeforeProvider handler failed', { error });
      } finally {
        settlePromptDeliveryTerminal(input);
      }
    },
    onUndeliverableInputs: (inputs) => {
      try {
        onUndeliverablePromptsHandler?.(inputs.map((input) => ({
          text: input.text,
          ...buildPromptDeliveryIdentity(input),
        })));
      } catch (error) {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] onUndeliverablePrompts handler failed', { error });
      }
    },
    onPendingInputInterruptAndRunLocalIdChange: (localId) => {
      const handle = state.handle;
      steerCapabilityPublisher.publishPendingInputInterruptAndRunLocalId(
        handle && isClaudeUnifiedPendingInputInterruptAndRunEnabled(params.ctx.agentRuntime.terminalHost, handle) ? localId : null,
      );
    },
    resolvePromptTerminalRejection: resolveProviderUnavailablePromptTerminalRejection,
    onInjectionFailure: (failure) => {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] prompt injection failed', {
        reason: failure.result.reason,
        phase: failure.result.phase,
        failureState: failure.failureState,
      });
      publishAmbiguousProviderInputOutcome(failure);
      settlePromptDeliveryTerminal(failure.input);
      if (failure.failureState === 'failed_ambiguous') {
        publishAmbiguousInjectionFailure(failure);
        return;
      }
      state.dispatchAttemptInFlight = false;
      state.lastTurnFailure ??= createProviderAcceptancePendingError(arbiter.snapshot());
      settleTurnCompletionWaiters();
    },
  });

  async function injectTurnNeutralControlCommand(message: string): Promise<void> {
    assertExplicitResumeIdentityDidNotFail();
    await observeCurrentReadiness();
    state.promptNonce += 1;
    const input = createClaudeUnifiedTurnNeutralControlInput({
      text: message,
      sessionId: params.happierSessionId,
      nonce: state.promptNonce,
    });
    const delivery = arbiter.enqueueTurnNeutralControl(input);
    ensureReadinessWake();
    await delivery;
  }

  function scheduleQueuedBannerCustodyCheck(input: TerminalPromptInput, acceptedAs: 'new_turn' | 'in_flight_steer'): void {
    if (acceptedAs !== 'in_flight_steer' || state.disposed) return;
    scheduleQueuedBannerCustodyProbe(input, 0);
  }

  function scheduleQueuedBannerCustodyProbe(input: TerminalPromptInput, attemptIndex: number): void {
    const delayMs = DEFAULT_QUEUED_BANNER_CUSTODY_RETRY_DELAYS_MS[attemptIndex];
    if (delayMs === undefined || state.disposed) return;
    const timer = setTimeout(() => {
      queuedBannerCustodyTimers.delete(timer);
      void (async () => {
        if (state.disposed || !state.handle) return;
        let shouldRetry = true;
        let inputState: Awaited<ReturnType<typeof params.ctx.agentRuntime.terminalHost.captureInputState>>;
        try {
          inputState = await params.ctx.agentRuntime.terminalHost.captureInputState(state.handle);
        } catch {
          scheduleQueuedBannerCustodyProbe(input, attemptIndex + 1);
          return;
        }
        if (inputState) {
          const screen = parseClaudeScreenState(inputState.currentInput, { cursor: inputState.cursor });
          if (screen.queuedMessageBannerVisible && !screen.userDraftPresent) {
            shouldRetry = false;
            const custodyObserved = await arbiter.observeTerminalPromptCustody(input);
            if (custodyObserved) {
              try {
                onPromptDeliveryOutcomeHandler?.({
                  type: 'custody_observed',
                  ...buildPromptDeliveryIdentity(input),
                });
              } catch (error) {
                params.ctx.logger.warn('[ClaudeUnifiedTerminal] custody delivery handler failed', { error });
              }
            }
          }
        }
        if (shouldRetry) {
          scheduleQueuedBannerCustodyProbe(input, attemptIndex + 1);
        }
      })().catch((error: unknown) => {
        params.ctx.logger.debug('[ClaudeUnifiedTerminal] queued-banner custody check failed', { error });
      });
    }, delayMs);
    timer.unref?.();
    queuedBannerCustodyTimers.add(timer);
  }

  function clearQueuedBannerCustodyTimers(): void {
    for (const timer of queuedBannerCustodyTimers) {
      clearTimeout(timer);
    }
    queuedBannerCustodyTimers.clear();
  }

  function reconcileProviderActivityAfterHostLoss(
    exit?: Readonly<{ exitCode: number | null; signal: string | null }>,
  ): Promise<void> {
    if (exit) providerActivityLedger.noteProviderStopped(undefined, exit);
    else providerActivityLedger.noteObservationLost();
    return publishProviderTaskInventory(exit ? 'native-process-exited' : 'host-observation-lost');
  }

  let terminalExitSubscription: Disposable | null = null;
  let disposeReason: Parameters<typeof resolveClaudeTerminalHostDisposeIntent>[0];

  function settleNativeExitInputs(transcript?: ClaudeEndedTranscript): void {
    for (const { input, type } of arbiter.retireAfterNativeExit(transcript)) {
      try {
        onPromptDeliveryOutcomeHandler?.({
          type,
          ...buildPromptDeliveryIdentity(input),
          ...(type === 'rejected_before_write' ? {
            code: 'host_retired_before_dispatch',
            reason: 'Claude exited before the input was written.',
          } : type === 'steer_not_received' ? {
            code: 'conditional_steer_unavailable',
            reason: 'Claude exited before consuming the queued steer.',
            retryable: true,
          } : type === 'possible_write' ? { reason: 'Claude exited before accepting the input.' } : {}),
        });
      } catch (error) {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] native exit input settlement failed', { error });
      } finally {
        settlePromptDeliveryTerminal(input);
      }
    }
  }

  function discoverHostCommands(handle: TerminalHostHandle): void {
    void params.readNativeCommands?.(handle.attachmentId).then(commands => {
      if (!commands || state.disposed || state.handle !== handle) return;
      publishClaudeUnifiedRuntimeEvent({
        handlers, logger: params.ctx.logger,
        event: { kind: 'available-commands', sessionId: params.happierSessionId, emittedAtMs: Date.now(), commands },
      });
    }).catch(() => params.ctx.logger.warn('[ClaudeUnifiedTerminal] Native command discovery failed'));
  }

  async function subscribeToHostExit(handle: TerminalHostHandle): Promise<void> {
    const subscribeExit = params.ctx.agentRuntime.terminalHost.subscribeExit;
    if (!subscribeExit) return;
    const subscription = await subscribeExit(handle, exit => {
      if (state.disposed || state.handle !== handle) return;
      if (exit.nativeExited && exit.plannedReplacement) {
        return providerTranscriptPublisher.drainEndedTranscript().then(transcript => settleNativeExitInputs(transcript));
      }
      void nativeRuntime.observeTerminalLifecycle({
        agentId: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID, type: 'process_exited',
        exitCode: exit.code, signal: exit.signal,
        ...(exit.nativeExited === true ? { nativeExited: true as const } : {}),
      }).catch(() => params.ctx.logger.warn('[ClaudeUnifiedTerminal] terminal exit observation failed'));
    });
    if (state.disposed || state.handle !== handle) await subscription?.dispose();
    else {
      const previous = terminalExitSubscription;
      terminalExitSubscription = subscription;
      await previous?.dispose();
    }
  }

  let startupInstructionsFile: ReturnType<typeof materializeClaudeStartupInstructions> | undefined;
  let mcpConfigForSpawn: ReturnType<typeof materializeClaudeMcpConfigArgsForSpawn> | undefined;
  // The launch's merged settings, as a private file (one per launch; replaced on relaunch).
  let launchArgsForSpawn: ReturnType<typeof materializeClaudeMcpConfigArgsForSpawn> | undefined;

  const nativeLaunchArgs = createClaudeNativeLaunchArgs(params.nativeArgs);

  async function ensureHost(): Promise<TerminalHostHandle> {
    if (state.disposed) {
      throw new Error('Claude unified terminal runtime is disposed');
    }
    if (state.handle) return state.handle;
    // Respawn-attach can land on a pane holding the PREVIOUS runner's leftover draft: the seeded
    // registry must be loaded before any readiness/draft classification runs (ported S-1).
    await ownInjectedTextHydrated;

    const resolvedHookPluginDir = await ensureSessionHookPluginDir();
    if (requestedResumeProviderSessionId) {
      const adoptExistingHost = params.ctx.agentRuntime.terminalHost.adoptExistingHost;
      if (!adoptExistingHost) {
        throw new Error('Claude retained-host recovery is unavailable on this host');
      }
      const retained = await adoptExistingHost();
      if (retained) {
        retainedHostAdopted = true;
        state.handle = retained;
        nativeLaunchArgs.consumeStartupSelectors();
        discoverHostCommands(retained);
        await subscribeToHostExit(retained);
        return retained;
      }
    }
    const resolution = await params.ctx.agentRuntime.terminalHost.resolve({ preference: params.hostPreference });
    if (resolution.status !== 'resolved') {
      throw new Error(`Claude unified terminal host unavailable: ${resolution.reason}`);
    }
    // Ultracode and the statusline forwarder ride ONE --settings overlay (Claude Code keeps
    // only the FIRST --settings). The forwarder reads its own hook secret from its
    // protected file. The merged overlay is materialized before it reaches argv.
    const allowed = machineAllowedModes;
    const disableBypass = allowed !== undefined && !allowed.includes('yolo');
    const settingsOverlay: Record<string, unknown> = {
      ...(launchUltracode && isClaudeUltracodeSupportedModelId(launchModelId, currentProviderModel)
        ? { ultracode: true }
        : {}),
      ...(statuslineOverlaySettings ? { statusLine: statuslineOverlaySettings } : {}),
      ...(disableBypass || disableAuto ? { permissions: {
        ...(disableBypass ? { disableBypassPermissionsMode: 'disable' } : {}),
        ...(disableAuto ? { disableAutoMode: 'disable' } : {}),
      } } : {}),
    };
    const sessionName = createClaudeUnifiedTerminalSessionName(params.happierSessionId);
    let handle: TerminalHostHandle;
    try {
      await prepareClaudeTerminalConfigHome(params.launchEnv);
      startupInstructionsFile ??= params.startupInstructions
        ? materializeClaudeStartupInstructions(params.startupInstructions) : undefined;
      mcpConfigForSpawn ??= materializeClaudeMcpConfigArgsForSpawn(buildClaudeMcpConfigArgs(params.mcpServers, params.launchEnv), message => params.ctx.logger.warn(message));
      await launchArgsForSpawn?.cleanup();
      const nativePermissionMode = resolveClaudePermissionModeFromRuntimeMode({
        permissionMode: launchPermissionMode ?? 'default',
        agentModeId: launchAgentModeId,
        workspaceWrites: launchWorkspaceWrites,
      });
      const resumeId = requestedResumeProviderSessionId ?? state.providerSessionId
        ?? params.knownProviderSession?.providerSessionId;
      launchArgsForSpawn = materializeClaudeMcpConfigArgsForSpawn(await resolveClaudeSessionLaunchSettingsOverlayArgs({
        nativeUsageLimitWaiting: params.readNativeUsageLimitWaiting?.(),
        args: [
          ...nativeLaunchArgs.read(Boolean(resumeId)),
          ...(resumeId ? ['--resume', resumeId] : []),
          ...buildClaudeSettingSourcesArgs(params.settingSources),
          ...(params.supportsSystemPromptSnapshotOff === true ? ['--system-prompt-snapshot', 'off'] : []),
          ...(startupInstructionsFile?.args ?? []),
          ...mcpConfigForSpawn.args,
          ...buildClaudePluginDirArgs({ hookPluginDir: resolvedHookPluginDir, skills: params.skills }),
          ...(launchModelId ? ['--model', launchModelId] : []),
          ...(launchFallbackModelId ? ['--fallback-model', launchFallbackModelId] : []),
          ...buildClaudeEffortCliArgs({
            modelId: launchModelId,
            effort: launchEffort,
            ...(currentProviderModel ? { providerModel: currentProviderModel } : {}),
          }),
          // Merely enabling bypass in Claude's mode cycle triggers its native warning
          // and relaxes interactive plan enforcement. Require an explicit bypass choice.
          ...(!disableBypass && nativePermissionMode === 'bypassPermissions'
            ? [CLAUDE_TERMINAL_YOLO_ALLOW_FLAG] : []),
          // Claude's own default may be Auto, which can't check actions behind another Provider.
          ...buildClaudePermissionModeArgs(nativePermissionMode, {
            explicitDefault: readClaudeSessionPermissionModeOverride(launchAgentModeId) === 'default'
              || allowed !== undefined || currentProviderModel !== undefined || usesClaudeGateway(params.launchEnv),
          }),
        ],
        interactionKind: 'interactive_terminal',
        skillOverrides: Object.fromEntries((params.skills?.nativeDisables ?? []).map(item => [item.name, 'off' as const])),
        mcpToolPolicy: params.mcpToolPolicy,
        permissionMode: nativePermissionMode,
        launchSettings: settingsOverlay,
        launchEnv: params.launchEnv,
        cwd: params.directory,
        idleCompaction: params.idleCompaction,
        workspaceWrites: launchWorkspaceWrites,
        nativeSandbox: params.nativeSandbox,
        providerSettingsEnv: params.providerSettingsEnv,
        allowedTools: params.allowedTools,
        unlistedTools: params.unlistedTools,
      }, message => params.ctx.logger.warn(message)), message => params.ctx.logger.warn(message), ['--settings']);
      handle = await params.ctx.agentRuntime.terminalHost.createOrAttachHost({
        preference: params.hostPreference,
        sessionName: resolution.hostKind === 'herdr' ? 'default' : sessionName,
        ...(resolution.hostKind === 'herdr' ? { label: sessionName } : {}),
        workingDirectory: params.directory,
        isolatedEnv: true,
        launch: {
          kind: 'agent-cli',
          agentId: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID,
          requiredFiles: [...mcpConfigForSpawn.requiredFiles, ...launchArgsForSpawn.requiredFiles, ...(startupInstructionsFile?.requiredFiles ?? [])],
          args: launchArgsForSpawn.args,
          cwd: params.directory,
          env: stripConnectedServiceRuntimeMetadata({ ...params.launchEnv }),
        },
      });
      nativeLaunchArgs.consumeStartupSelectors();
      if (state.disposed) {
        // Stop came while the terminal was being created and had none to close yet.
        await params.ctx.agentRuntime.terminalHost.dispose(handle, resolveClaudeTerminalHostDisposeIntent(disposeReason));
        throw new Error('Claude unified terminal runtime is disposed');
      }
    } catch (error) {
      await startupInstructionsFile?.cleanup();
      startupInstructionsFile = undefined;
      await mcpConfigForSpawn?.cleanup();
      mcpConfigForSpawn = undefined;
      await launchArgsForSpawn?.cleanup();
      launchArgsForSpawn = undefined;
      throw recordTerminalHostStartupFailure(error) ?? error;
    }
    observedModeMarker = null;
    state.handle = handle;
    discoverHostCommands(handle);
    await subscribeToHostExit(handle);
    if (params.agentModeId === 'acceptEdits') {
      await publishCapturedMode(params.ctx.agentRuntime.modes?.prepareObservation?.(), null, Date.now(), 'acceptEdits');
    }
    return handle;
  }

  async function ensureSessionHookPluginDir(): Promise<string | null> {
    if (hookPluginDir) return hookPluginDir;
    const permissionHookTimeoutSeconds = resolveClaudePermissionHookTimeoutSeconds({
      explicitSeconds: params.localPermissionBridgeTimeoutSeconds,
      env: params.launchEnv,
    });
    const askBeforeNativeEdits = disableAuto && params.unlistedTools !== 'deny';
    if (!sessionHookServer) {
      let ceilingNoticeTurnId: string | null | undefined;
      const isCeilingProtectedToolCall = (data: PermissionHookData) => askBeforeNativeEdits
        && readPermissionHookEventName(data) === 'PreToolUse'
        && CLAUDE_ACCEPT_EDITS_PRE_TOOL_USE_TOOLS.includes(data.tool_name ?? data.toolName ?? '');
      const askForUnverifiedToolCall = () => buildPreToolUseAskResponse('Happier could not check the Machine permission ceiling.');
      const handlePermissionHook = createClaudePermissionHookHandler(params.ctx, {
        unifiedTerminalActive: true,
        responseLocations: params.responseLocations ?? resolveClaudeUnifiedTerminalResponseLocations({}),
        unlistedTools: params.unlistedTools,
        resolveToolUseId: async (payload) => state.handle
          ? (await ensureResumeChoiceStartupHandler(state.handle))?.resolveToolUseId(payload) ?? null : null,
        onNativePrompt: async (payload) => {
          if (!state.handle) throw new Error('claude_native_prompt_terminal_unavailable');
          const owner = await ensureResumeChoiceStartupHandler(state.handle);
          if (!owner) throw new Error('claude_native_prompt_control_unavailable');
          await owner.observeSessionHook(payload);
          if (payload.happierResponseLocation !== 'terminal_only') {
            scheduleTurnEndDialogProbes(() => owner.hasNativePrompt());
          }
        },
        onPermissionLifecycle: async (payload) => {
          if (state.handle) await (await ensureResumeChoiceStartupHandler(state.handle))?.observeSessionHook(payload);
          const observation = mapClaudeUnifiedHookLifecyclePayload(payload, params.happierSessionId);
          if (observation) await nativeRuntime.observeTerminalLifecycle(observation);
        },
      });
      const onSessionHook: NonNullable<Parameters<ClaudeUnifiedSessionHooksService['startServer']>[0]['onSessionHook']> = async (providerSessionId, payload, authenticatedHook) => {
          const observedAt = Date.now();
          const lifecycle = readClaudeTaskLifecycleEnvelope(payload);
          const bufferedNativeStart = lifecycle?.knownOnly === true && lifecycle.resumed === true
            && providerTranscriptPublisher.readSourceFollowReadiness().status !== 'ready';
          if (bufferedNativeStart) {
            pendingNativeStarts.push({ providerSessionId, payload, observedAt });
          } else if (lifecycle) {
            observeNativeWorkflowHook(providerSessionId, payload, observedAt);
          }
          // Runtime Activity observes the authenticated hook before identity/sidechain routing.
          if (providerActivityLedger.observeScheduledWakeHook(payload, observedAt)) {
            await publishProviderTaskInventory('scheduled-wake');
          }
          // SubagentStart may refresh only an admitted ID; SubagentStop may clear only its exact ID.
          const taskActivity = bufferedNativeStart ? null : observeProviderTaskActivity(payload, providerSessionId);
          const lifecycleObservation = mapClaudeUnifiedHookLifecyclePayload(payload, params.happierSessionId);
          const hookEventName = readNonEmptyString(payload.hook_event_name)
            ?? readNonEmptyString(payload.hookEventName)
            ?? readNonEmptyString(payload.eventName);
          // A first native prompt may itself prove which provider is still attached.
          const promptAwaitingRetainedIdentity = lifecycleObservation?.type === 'prompt_submitted'
            && retainedHostAdopted
            && !explicitResumeIdentityEstablished
            && !isSidechainSessionHook(payload)
            ? lifecycleObservation
            : null;
          if (hookEventName === 'SessionEnd' && !isSidechainSessionHook(payload)) {
            reconcileProviderActivityAfterHostLoss();
          }
          const stopPromptId = lifecycleObservation?.type === 'completion_candidate'
            || (lifecycleObservation?.type === 'turn_failed' && lifecycleObservation.source === 'hook')
            ? lifecycleObservation.acceptanceEvidenceId?.slice('prompt:'.length) : undefined;
          // An answer without a tool can stop before its first row is read.
          if (pendingTaskNotificationReaction && (hookEventName === 'Stop' || hookEventName === 'StopFailure') && !isSidechainSessionHook(payload)
            && readPrimarySessionHookProviderSessionId(providerSessionId, payload) === pendingTaskNotificationReaction.sessionId
            && (!stopPromptId || stopPromptId === pendingTaskNotificationReaction.promptId)) {
            beginTaskNotificationReactionTurn();
          }
          if (lifecycleObservation?.type === 'completion_candidate'
            && !isCurrentNativeTurnEnd(lifecycleObservation.acceptanceEvidenceId)) return;
          const taskTurn = readActiveTurnTasks();
          if (taskActivity?.type === 'terminal' && taskActivity.sessionId === state.providerSessionId
            && taskTurn && (!taskTurn.reactionRows || hookEventName === 'PostToolUse') && !isSidechainSessionHook(payload)) {
            // A foreground TaskOutput/TaskStop can observe the task's result itself.
            taskTurn.awaitingNotification.delete(taskActivity.taskId);
          }
          if ((hookEventName === 'PreToolUse' || hookEventName === 'PostToolUse' || hookEventName === 'Stop')
            && !isSidechainSessionHook(payload)) resumeWaitingTurn();
          const stopReplyText = hookEventName === 'Stop'
            ? readNonEmptyString(payload.last_assistant_message) ?? readNonEmptyString(payload.lastAssistantMessage)
            : null;
          // Stop can arrive before the ordered transcript follower. Retain its
          // native completion evidence until that exact reply reaches the same
          // text/turn channel as SDK output, before the host settles the Run.
          if (lifecycleObservation?.type === 'completion_candidate') {
            const evidence: TurnCompletionEvidence = {
              source: 'hook',
              nativeBoundaryId: lifecycleObservation.turnId,
              hookPromptId: stopPromptId,
            };
            const activeReply = publishedAssistantReply?.turnId === state.activeTurnId ? publishedAssistantReply : null;
            if (state.activeTurnId && stopReplyText && activeReply?.text !== stopReplyText) {
              pendingStopReply = { turnId: state.activeTurnId, text: stopReplyText, evidence };
            } else {
              recordProviderActivity();
              completeForegroundTurn({ ...evidence, replyRowId: stopReplyText ? activeReply?.rowId ?? null : null });
            }
          } else if (lifecycleObservation && !promptAwaitingRetainedIdentity) {
            await nativeRuntime.observeTerminalLifecycle(lifecycleObservation);
          }
          // Sidechain (subagent) session hooks must never rebind the PRIMARY provider session
          // identity or transcript path (ported R-11 / HF-7).
          if (isSidechainSessionHook(payload)) return;
          let establishedExplicitResumeIdentityNow = false;
          if (hookEventName) {
            establishedExplicitResumeIdentityNow = await observeRetainedProviderIdentity(
              readPrimarySessionHookProviderSessionId(providerSessionId, payload),
            );
            if (explicitResumeIdentityFailure) return;
          }
          if (promptAwaitingRetainedIdentity) {
            await nativeRuntime.observeTerminalLifecycle(promptAwaitingRetainedIdentity);
          }
          if (hookEventName === 'PreToolUse' && state.handle) {
            await (await ensureResumeChoiceStartupHandler(state.handle))?.observeSessionHook(payload);
          } else {
            await resumeChoiceStartupHandler?.observeSessionHook(payload);
          }
          if (hookEventName === 'SessionStart') {
            clearTaskNotificationReaction();
            const source = readNonEmptyString(payload.source);
            const observedProviderSessionId = readPrimarySessionHookProviderSessionId(providerSessionId, payload);
            if (requestedResumeProviderSessionId && !explicitResumeIdentityEstablished) {
              if (source !== 'resume' || observedProviderSessionId !== requestedResumeProviderSessionId) {
                failExplicitResumeIdentityMismatch({ observedProviderSessionId, source });
                return;
              }
              explicitResumeIdentityEstablished = true;
              establishedExplicitResumeIdentityNow = true;
              const headlines = params.ctx.sessions.current.workflowActivity.initialHeadlines;
              if (headlines) workflowRuntime.scheduleStartupReconciliation(headlines);
              await bindKnownProviderSessionTranscript();
            }
            nativeResumeTurnBarrier?.observeProviderSessionStart(source);
          } else if (
            hookEventName === 'UserPromptSubmit'
            && isClaudeTaskNotificationPromptText(readNonEmptyString(payload.prompt))
          ) {
            // A task notification is detached provider evidence. It neither confirms nor extends
            // the provisional native-resume turn and is never Pending acceptance. Only a later
            // authenticated primary-chain reaction may open a foreground turn.
            const notifiedTasks = readNotifiedClaudeTasks(readNonEmptyString(payload.prompt));
            const waitingTurn = readActiveTurnTasks();
            const replyOutstanding = pendingStopReply !== null && pendingStopReply.turnId === state.activeTurnId;
            if (waitingTurn && (waitingTurn.waitingSince || replyOutstanding)) {
              const evidence = waitingTurn.waitingSince;
              // The turn waits for its own work only: its person asked for nothing else.
              if (!notifiedTasks.every(({ taskId }) => waitingTurn.awaitingNotification.has(taskId) || taskCauses.isOf(taskId, waitingTurn.turnId))) {
                turnTasks = null;
                if (evidence && !replyOutstanding) completeForegroundTurn(evidence);
              } else if (evidence || waitingTurn.awaitingNotification.size) {
                // Its transcript row starts the chain that this turn's reply belongs to.
                waitingTurn.reactionPromptId = readClaudeProviderIdentityValue(payload.prompt_id) ?? readClaudeProviderIdentityValue(payload.promptId);
                for (const { taskId, ended } of notifiedTasks) if (ended) waitingTurn.awaitingNotification.add(taskId);
              }
            }
            const turnEnded = !state.activeTurnId || isHostTurnWaitingForClaude()
              || (replyOutstanding && !readActiveTurnTasks()?.awaitingNotification.size);
            // Claude answers everything that ends before it starts to work in one run, so a waiting turn's own work
            // stays unanswered until then: work of another turn can still join it.
            const unanswered = turnEnded || replyOutstanding || !!readActiveTurnTasks()?.waitingSince;
            for (const { taskId, ended } of notifiedTasks) {
              if (!unanswered) { if (ended) taskCauses.settle(taskId); }
              else if (ended) taskCauses.end(taskId);
              else taskCauses.mention(taskId);
            }
            if (turnEnded) {
              const taskNotificationSessionId = readPrimarySessionHookProviderSessionId(providerSessionId, payload);
              if (taskNotificationSessionId) {
                pendingTaskNotificationReaction = {
                  sessionId: taskNotificationSessionId,
                  promptId: readNonEmptyString(payload.prompt_id) ?? readNonEmptyString(payload.promptId),
                  transcriptUuid: null,
                };
              }
            }
          } else if (hookEventName === 'UserPromptSubmit') {
            clearTaskNotificationReaction();
          }
          let bindResult: Awaited<ReturnType<typeof providerTranscriptPublisher.bindFromSessionHook>>;
          try {
            let retainedTranscriptPath: string | null = null;
            if (authenticatedHook && hookEventName === 'UserPromptSubmit' && retainedHostAdopted
              && explicitResumeIdentityEstablished && requestedResumeProviderSessionId === providerSessionId
              && providerTranscriptPublisher.readSourceFollowReadiness().status === 'unbound'
              && (readNonEmptyString(payload.transcript_path) ?? readNonEmptyString(payload.transcriptPath))) {
              const primary = await resolveClaudeJsonlSessionFile({
                source: { kind: 'claudeConfig', configDir: resolveClaudeConfigDir(params.launchEnv),
                  projectId: resolveClaudeProjectId(params.directory) },
                env: params.launchEnv, remoteSessionId: providerSessionId,
              });
              if (primary) retainedTranscriptPath = await authenticatedHook.admitRetainedTranscriptPath(primary.filePath);
            }
            bindResult = retainedTranscriptPath
              ? await providerTranscriptPublisher.bindKnownLiveTranscript({ providerSessionId, transcriptPath: retainedTranscriptPath })
              : await providerTranscriptPublisher.bindFromSessionHook(providerSessionId, payload);
          }
          catch (error) {
            params.ctx.logger.warn('[ClaudeUnifiedTerminal] ordered source transcript baseline failed', { error });
            throw error;
          }
          if (
            bindResult.status === 'bound'
            || bindResult.status === 'unchanged'
            || bindResult.status === 'deferred'
          ) {
            adoptProviderSessionId({
              providerSessionId: bindResult.binding.providerSessionId,
              transcriptPath: bindResult.binding.transcriptPath,
              reason: 'claude-unified-session-start',
            });
          } else if (hookEventName === 'SessionStart' && !state.providerSessionId) {
            const trustedProviderSessionId = readPrimarySessionHookProviderSessionId(providerSessionId, payload);
            if (trustedProviderSessionId) {
              adoptProviderSessionId({
                providerSessionId: trustedProviderSessionId,
                // The bind was refused, so this raw hook path is retained for
                // statusline identity only and is deliberately NOT proof.
                transcriptPath: readNonEmptyString(payload.transcript_path) ?? readNonEmptyString(payload.transcriptPath),
                reason: 'claude-unified-session-start',
              });
            }
          }
          if (hookEventName === 'SessionStart') {
            flushPendingNativeStarts(providerSessionId);
            sessionStartObservedForReadiness = true;
          }
          if (state.handle && (hookEventName === 'PostToolUse'
            || (hookEventName === 'Notification' && isClaudeAutoModeSafetyNotification(payload)))) {
            // These hooks can arrive without a PermissionRequest. The dialog controller owns
            // the visible screen and decides whether there is anything to publish.
            await probeVisibleDialogOnce();
          }
          if ((hookEventName === 'PreToolUse' || hookEventName === 'PostToolUse') && pendingTaskNotificationReaction) {
            const toolSessionId = readPrimarySessionHookProviderSessionId(providerSessionId, payload);
            if (toolSessionId === pendingTaskNotificationReaction.sessionId) {
              beginTaskNotificationReactionTurn();
            }
          }
          if (hookEventName === 'PostToolUse') observeBackgroundTaskStart(payload);
          if (
            hookEventName === 'Stop'
            || hookEventName === 'StopFailure'
            || hookEventName === 'SessionEnd'
          ) {
            clearTaskNotificationReaction();
          }
          if (
            establishedExplicitResumeIdentityNow
            || bindResult.status === 'bound'
            || bindResult.status === 'unchanged'
          ) {
            // Hooks can race terminalHost.start() resolving. Wake input parked behind identity
            // or source admission, including a replacement binding, without starting another host.
            if (state.handle) {
              await observeCurrentReadiness();
              await arbiter.drain();
            }
            ensureReadinessWake();
          }
      };
      sessionHookServer = await params.ctx.agentRuntime.sessionHooks.startServer({
        providerId: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID,
        sessionId: params.happierSessionId,
        lifecycle: { kind: 'session', sessionId: params.happierSessionId },
        onSessionHook,
        onStatuslineUpdate: async (payload) => {
          const parsed = parseClaudeStatuslinePayload(payload);
          if (!parsed) return;
          const statuslineProviderSessionId = readClaudeProviderIdentityValue(parsed.session_id);
          const statuslineProviderTranscriptPath = readNonEmptyString(parsed.transcript_path);
          const establishedRetainedIdentityNow = await observeRetainedProviderIdentity(statuslineProviderSessionId);
          if (explicitResumeIdentityFailure) return;
          const canCompleteStatuslineBinding = () => (
            !state.providerSessionId
            || (state.providerSessionId === statuslineProviderSessionId && !statuslineTranscriptPath)
          );
          if (statuslineProviderSessionId && explicitResumeIdentityEstablished && canCompleteStatuslineBinding()) {
            if (statuslineProviderTranscriptPath) {
              const bindResult = await providerTranscriptPublisher.bindKnownLiveTranscript({
                providerSessionId: statuslineProviderSessionId,
                transcriptPath: statuslineProviderTranscriptPath,
                // A fresh session may write its first row before the first statusline with a path.
                startAt: requestedResumeProviderSessionId || params.knownProviderSession || retainedHostAdopted
                  ? 'end' : 'beginning',
              });
              if (
                canCompleteStatuslineBinding()
                && (
                  bindResult.status === 'bound'
                  || bindResult.status === 'unchanged'
                  || bindResult.status === 'deferred'
                )
              ) {
                adoptProviderSessionId({
                  providerSessionId: bindResult.binding.providerSessionId,
                  transcriptPath: bindResult.binding.transcriptPath,
                  reason: 'claude-unified-statusline-transcript',
                });
              }
            } else if (!state.providerSessionId) {
              // Retain the authenticated id provisionally so a same-id statusline can supply its path.
              adoptProviderSessionId({
                providerSessionId: statuslineProviderSessionId,
                reason: 'claude-unified-statusline-session',
              });
            }
          }
          await statuslineApplier.apply(parsed);
          if (establishedRetainedIdentityNow && state.handle) {
            await observeCurrentReadiness();
            await arbiter.drain();
            ensureReadinessWake();
          } else if (statuslineProviderSessionId && statuslineProviderSessionId === state.providerSessionId) {
            wakeForIdleModeObservation();
          }
        },
        onPermissionHook: async (data, options) => {
          if (isCeilingProtectedToolCall(data)) {
            // Ask sends this occurrence through Claude's normal PermissionRequest hook,
            // which already routes the answer to the configured response location.
            const reportedMode = readPermissionHookMode(data);
            if (!reportedMode) return askForUnverifiedToolCall();
            if (reportedMode !== CLAUDE_NATIVE_PERMISSION_MODES.acceptEdits) {
              return buildDefaultPermissionHookResponse(data);
            }
            const turnId = state.activeTurnId ?? readNonEmptyString(data.prompt_id);
            const reason = ceilingNoticeTurnId === turnId ? undefined
              : 'This Machine’s permission ceiling requires approval for this tool call (permission_exceeds_ceiling).';
            ceilingNoticeTurnId = turnId;
            return buildPreToolUseAskResponse(reason);
          }
          if (data.hook_event_name !== 'UserPromptSubmit') return await handlePermissionHook(data, options);
          let turnId = state.activeTurnId;
          try {
            await onSessionHook(readNonEmptyString(data.session_id) ?? '', data);
            turnId = state.activeTurnId;
            if (!isSidechainSessionHook(data) && turnId) {
              await params.ctx.agentRuntime.awaitTurnPublication?.(turnId, options?.signal);
            }
            return { continue: true };
          } catch (error) {
            // A cancelled hook can settle after a new native prompt starts another Turn.
            if (state.activeTurnId === turnId && !state.turnCompleted) {
              state.lastTurnFailure = recordClaudeUnifiedTurnFailure({ evidence: error,
                fallbackMessage: 'Happier could not publish the accepted Turn.', handlers, logger: params.ctx.logger,
                publishedFailureTurnIds, sessionId: params.happierSessionId, turnId });
              arbiter.observePendingProviderAcceptanceTerminalFailure();
              state.turnCompleted = true;
              settleTurnCompletionWaiters();
            }
            return { continue: false, stopReason: 'Happier could not publish the accepted Turn.' };
          }
        },
        defaultPermissionHookResponse: data => isCeilingProtectedToolCall(data)
          ? askForUnverifiedToolCall() : buildDefaultPermissionHookResponse(data, params.unlistedTools),
        // Host response ceiling aligned with the installed Claude permission-hook `timeout`
        // (defaults to seven days). The ceiling is
        // FINITE and >= the installed hook timeout, so a late answer that arrives after Claude
        // has already killed the forwarder honestly expires (408) instead of resolving into a
        // dead socket — the bridge never expires while the forwarder is alive (alignment
        // invariant). Interactive tools (AskUserQuestion / ExitPlanMode) inherit the SAME finite
        // ceiling: a `null` (unbounded) host wait would outlive Claude's installed hook timeout
        // and let a late answer resolve into a dead forwarder socket instead of honestly expiring.
        permissionRequestTimeoutMs: resolveClaudePermissionHookCeilingMs({ explicitSeconds: permissionHookTimeoutSeconds }),
      }) as ClaudeUnifiedSessionHookServer;
    }

    const assets = await params.ctx.agentRuntime.sessionHooks.resolveForwarderAssets();
    // Statusline forwarder overlay (merged into the single --settings at launch). STRICTLY
    // fail-open: hosts without the forwarder asset or without a 0600 secret file (the secret
    // must never ride argv — S7 hardening carry-over) leave the user's own statusline in charge.
    const statuslineForwarderScript = readNonEmptyString(assets.statuslineForwarderScript);
    const statuslineSecretFile = readNonEmptyString(sessionHookServer.sessionHookSecretFile);
    if (statuslineForwarderScript && statuslineSecretFile) {
      try {
        statuslineOverlaySettings = buildClaudeStatuslineOverlaySettings({
          nodeExecutable: assets.nodeExecutable,
          forwarderScriptPath: statuslineForwarderScript,
          port: sessionHookServer.port,
          secretFilePath: statuslineSecretFile,
          original: params.settingSources === undefined || params.settingSources.includes('user')
            ? resolveClaudeStatuslineOriginalCommand({ env: params.launchEnv })
            : null,
        });
      } catch (error) {
        params.ctx.logger.debug('[ClaudeUnifiedTerminal] statusline overlay resolution failed (statusline forwarding off)', {
          error: error instanceof Error ? error.message : String(error),
        });
        statuslineOverlaySettings = null;
      }
    }
    const hooks = buildClaudeHookPluginHooks({
      permissionHookTimeoutSeconds,
      port: sessionHookServer.port,
      nodeExecutable: assets.nodeExecutable,
      sessionForwarderScript: assets.sessionForwarderScript,
      permissionForwarderScript: assets.permissionForwarderScript,
      enableLocalPermissionBridge: true,
      awaitTurnPublication: params.ctx.agentRuntime.awaitTurnPublication !== undefined,
      observeNativeToolPrompts: true,
      askBeforeNativeEdits,
      unlistedTools: params.unlistedTools,
      ...(sessionHookServer.sessionHookSecretFile ? { sessionHookSecretFile: sessionHookServer.sessionHookSecretFile } : {}),
      ...(sessionHookServer.permissionHookSecretFile ? { permissionHookSecretFile: sessionHookServer.permissionHookSecretFile } : {}),
    });
    const manifest = buildClaudeHookPluginManifest({ instanceId: params.happierSessionId });
    hookPluginDir = await params.ctx.agentRuntime.sessionHooks.createPluginDir({
      providerId: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID,
      lifecycle: { kind: 'session', sessionId: params.happierSessionId },
      files: [
        { path: '.claude-plugin/plugin.json', json: manifest },
        { path: 'hooks/hooks.json', json: hooks },
      ],
    });
    return hookPluginDir;
  }

  function publishActiveTurnProgress(nowMs: number): void {
    if (!state.activeTurnId) return;
    if (!state.turnInFlight && !state.terminalOriginTurnInFlight) return;
    if (state.turnCompleted || state.lastTurnFailure) return;
    if (
      lastTurnProgressPublishedAtMs !== null
      && nowMs - lastTurnProgressPublishedAtMs < DEFAULT_ACTIVE_TURN_PROGRESS_INTERVAL_MS
    ) {
      return;
    }
    lastTurnProgressPublishedAtMs = nowMs;
    publishClaudeUnifiedRuntimeEvent({
      handlers,
      logger: params.ctx.logger,
      event: {
        kind: 'turn-progress',
        sessionId: params.happierSessionId,
        turnId: state.activeTurnId,
        emittedAtMs: nowMs,
      },
    });
  }

  function recordProviderActivity(): void {
    const nowMs = Date.now();
    lastProviderActivityAtMs = nowMs;
    publishActiveTurnProgress(nowMs);
  }

  function publishActiveTurnStarted(nowMs: number, startedBy: 'host' | 'provider', cause: ClaudeTurnCause | null = null): void {
    const turnId = state.activeTurnId;
    if (!turnId || publishedLifecycleStartTurnIds.has(turnId)) return;
    interruptedCompaction = null;
    namedTurnId = startedBy === 'host' || cause ? turnId : null;
    publishedLifecycleStartTurnIds.add(turnId);
    if (providerActivityLedger.clearScheduledWake()) publishProviderTaskInventory('native-turn-start');
    // A new turn supersedes any pending turn-end/idle dialog re-arm from the previous turn.
    clearTurnEndDialogProbe();
    publishClaudeUnifiedTurnStart({
      handlers,
      logger: params.ctx.logger,
      sessionId: params.happierSessionId,
      turnId,
      emittedAtMs: nowMs,
      startedBy,
      cause,
    });
    if (cause) publishTaskCauseEvent({ kind: 'provider-continuation-released', continuationId: cause.continuationId });
  }

  function logTurnCompletionProvenance(turnId: string, emittedAtMs: number, evidence: TurnCompletionEvidence, providerAccepted = state.providerAccepted): void {
    params.ctx.logger.info('[ClaudeUnifiedTerminal] turn completion provenance', {
      sessionId: params.happierSessionId,
      turnId,
      providerSessionId: state.providerSessionId,
      emittedAtMs,
      source: evidence.source,
      nativeBoundaryId: evidence.nativeBoundaryId ?? null,
      hookPromptId: evidence.hookPromptId ?? null,
      acceptedNativePromptId: acceptedPromptEvidence?.turnId === turnId ? [...acceptedPromptEvidence.ids.keys()].at(-1) ?? null : null,
      lastNativeReplyId: publishedAssistantReply?.turnId === turnId ? publishedAssistantReply.rowId : null,
      providerAccepted,
      dispatchAttemptInFlight: state.dispatchAttemptInFlight,
    });
  }

  function publishActiveTurnComplete(nowMs: number, evidence: TurnCompletionEvidence): void {
    const turnId = state.activeTurnId;
    const wasProviderAccepted = state.providerAccepted;
    state.providerAccepted = true;
    if (state.lastTurnFailure || !turnId || publishedTerminalLifecycleTurnIds.has(turnId)) return;
    promptEchoSuppressor.clearAcceptedPromptEchoes();
    publishedTerminalLifecycleTurnIds.add(turnId);
    logTurnCompletionProvenance(turnId, nowMs, evidence, wasProviderAccepted);
    publishClaudeUnifiedTurnComplete({
      handlers,
      logger: params.ctx.logger,
      sessionId: params.happierSessionId,
      turnId,
      emittedAtMs: nowMs,
    });
  }

  let terminalInterrupt: Readonly<{
    turnId: string | null;
    reason: Parameters<ClaudeRuntimeTurnOperations['cancelProviderTurn']>[1];
  }> | null = null;

  function publishActiveTurnCancelled(nowMs: number, reason?: string): void {
    const turnId = state.activeTurnId;
    if (!turnId || publishedTerminalLifecycleTurnIds.has(turnId)) return;
    promptEchoSuppressor.clearAcceptedPromptEchoes();
    publishedTerminalLifecycleTurnIds.add(turnId);
    const cause = terminalInterrupt?.turnId === turnId ? terminalInterrupt.reason : reason;
    publishClaudeUnifiedTurnCancelled({
      handlers,
      logger: params.ctx.logger,
      sessionId: params.happierSessionId,
      turnId,
      emittedAtMs: nowMs,
      ...(cause ? { reason: cause } : {}),
    });
  }

  function beginProviderContinuationTurn(): void {
    state.activeTurnId = createClaudeUnifiedTurnId();
    state.activePromptText = null;
    state.dispatchAttemptInFlight = false;
    state.providerAccepted = true;
    state.turnInFlight = true;
    state.turnCompleted = false;
    state.terminalOriginTurnInFlight = false;
    state.lastTurnFailure = null;
    const nowMs = Date.now();
    lastTurnProgressPublishedAtMs = nowMs;
    publishActiveTurnStarted(nowMs, 'provider');
  }

  function beginTaskNotificationReactionTurn(): void {
    // The reply of the turn before can still be on its way.
    if (state.activeTurnId && !isHostTurnWaitingForClaude()) return;
    const promptId = pendingTaskNotificationReaction?.promptId;
    pendingTaskNotificationReaction = null;
    state.terminalOriginTurnInFlight = false;
    state.lastTurnFailure = null;
    ensureTerminalOriginTurnStarted(undefined, taskCauses.takeCause());
    if (promptId) rememberAcceptedNativePrompt(`prompt:${promptId}`);
  }

  function observeBackgroundTaskStart(payload: Readonly<Record<string, unknown>>): void {
    const lifecycle = readClaudeTaskLifecycleEnvelope(payload);
    const taskId = isRecord(payload.tool_response) ? readNonEmptyString(payload.tool_response.backgroundTaskId)
      ?? (lifecycle?.subtype === 'async-launch' || lifecycle?.subtype === 'agent-resume' ? lifecycle.taskId : null) : null;
    const toolCallId = readNonEmptyString(payload.tool_use_id);
    if (!taskId || !toolCallId || !state.activeTurnId) return;
    // An answer whose turn couldn't open yet is still running under the turn before.
    const turnId = namedTurnId === state.activeTurnId && !pendingTaskNotificationReaction ? namedTurnId : null;
    taskCauses.start(taskId, turnId, toolCallId);
    if (turnId) publishTaskCauseEvent({ kind: 'provider-tool-contexts-released', parentTurnId: turnId, toolCallIds: [toolCallId] });
  }

  function publishTaskCauseEvent(event: ClaudeTaskCauseEvent): void {
    publishClaudeUnifiedRuntimeEvent({ handlers, logger: params.ctx.logger,
      event: { ...event, sessionId: params.happierSessionId, emittedAtMs: Date.now() } });
  }

  function observeTaskNotificationReactionTranscriptRow(row: unknown): void {
    const pendingReaction = pendingTaskNotificationReaction;
    if (!pendingReaction) return;
    const notification = readTaskNotificationTranscriptIdentity(row);
    if (notification) {
      if (
        notification.sessionId === pendingReaction.sessionId
        && (!pendingReaction.promptId || notification.promptId === pendingReaction.promptId)
      ) {
        pendingReaction.transcriptUuid = notification.uuid;
      }
      return;
    }
    if (
      pendingReaction.transcriptUuid
      && isMatchingTaskNotificationAssistantReaction(row, {
        sessionId: pendingReaction.sessionId,
        transcriptUuid: pendingReaction.transcriptUuid,
      })
    ) {
      beginTaskNotificationReactionTurn();
    }
  }

  function resetCompletedTurnState(options?: Readonly<{ preserveResumePromptProvenance?: boolean }>): void {
    if (options?.preserveResumePromptProvenance !== true) {
      nativeResumeTurnBarrier?.observeTerminal();
    }
    promptEchoSuppressor.clearAcceptedPromptEchoes();
    turnTasks = null;
    acceptedPromptEvidence = null;
    staleTurnDemandActive = false;
    stopStaleTurnWake();
    state.activePromptText = null;
    state.dispatchAttemptInFlight = false;
    state.turnInFlight = false;
    state.activeTurnId = null;
    state.providerAccepted = false;
    state.turnCompleted = false;
    state.terminalOriginTurnInFlight = false;
    state.lastTurnFailure = null;
    lastTurnProgressPublishedAtMs = null;
    steerCapabilityPublisher.publish({ available: false, reason: 'unsafe_window' });
  }

  function readPromptText(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  function isCompactPromptText(value: string | null | undefined): boolean {
    const text = readPromptText(value);
    return parseSpecialCommand(text ?? '').type === 'compact';
  }

  /** The host has reserved the turn of a message Claude hasn't taken yet. */
  function isHostTurnWaitingForClaude(): boolean {
    return state.activeTurnId !== null && state.dispatchAttemptInFlight && !state.providerAccepted;
  }

  function rememberAcceptedNativePrompt(evidenceId: string | undefined, ordered = false): void {
    const turnId = state.activeTurnId;
    if (!turnId || !evidenceId?.startsWith('prompt:')) return;
    if (acceptedPromptEvidence?.turnId !== turnId) acceptedPromptEvidence = { turnId, ids: new Map() };
    if (ordered || !acceptedPromptEvidence.ids.has(evidenceId)) acceptedPromptEvidence.ids.set(evidenceId, ordered);
  }

  function isCurrentNativeTurnFailure(observation: Extract<ClaudeTerminalLifecycleObservation, { type: 'turn_failed' }>): boolean {
    if (observation.source !== 'transcript') {
      // Unscoped failures still report startup, pre-acceptance and delivery failures.
      return !observation.acceptanceEvidenceId
        || (state.activeTurnId !== null && isCurrentNativeTurnEnd(observation.acceptanceEvidenceId));
    }
    if (!state.activeTurnId || !isCurrentNativeTurnEnd(undefined)) return false;
    // The ordered JSONL source delivers the user row before its API error. A
    // hook may already have admitted the successor while older rows are draining.
    // Initial replay can already contain the first prompt. With no previously
    // published failure, there is no earlier live refusal for this binding to drain.
    return publishedFailureTurnIds.size === 0 || acceptedPromptEvidence?.turnId !== state.activeTurnId
      || Array.from(acceptedPromptEvidence.ids.values()).includes(true);
  }

  function isCurrentNativeTurnEnd(evidenceId: string | undefined): boolean {
    if (state.terminalOriginTurnInFlight) return true;
    if (isHostTurnWaitingForClaude()) return false;
    if (!evidenceId || acceptedPromptEvidence?.turnId !== state.activeTurnId) return true;
    const reactionPrompt = readActiveTurnTasks()?.reactionPromptId;
    return acceptedPromptEvidence.ids.has(evidenceId)
      || (reactionPrompt != null && evidenceId === `prompt:${reactionPrompt}`);
  }

  function ensureTerminalOriginTurnStarted(promptText: string | undefined, cause: ClaudeTurnCause | null): void {
    // A host dispatch can still be queued before any bytes reach Claude. Native input owns
    // its own turn; borrowing the reserved host identity consumes that input's correlation.
    if (!state.activeTurnId || isHostTurnWaitingForClaude()) {
      state.activeTurnId = createClaudeUnifiedTurnId();
    }
    state.activePromptText = readPromptText(promptText);
    state.providerAccepted = true;
    state.turnInFlight = true;
    state.turnCompleted = false;
    const nowMs = Date.now();
    lastTurnProgressPublishedAtMs = nowMs;
    publishActiveTurnStarted(nowMs, 'provider', cause);
  }

  function ensureAcceptedTurnStarted(input: TerminalPromptInput, acceptedTurnId?: string | void): void {
    if (acceptedTurnId) {
      state.activeTurnId = acceptedTurnId;
    } else if (!state.activeTurnId) {
      state.activeTurnId = createClaudeUnifiedTurnId();
    }
    state.activePromptText = input.text;
    state.dispatchAttemptInFlight = false;
    state.providerAccepted = true;
    state.turnInFlight = true;
    state.turnCompleted = false;
    const nowMs = Date.now();
    lastTurnProgressPublishedAtMs = nowMs;
    publishActiveTurnStarted(nowMs, 'host');
  }

  nativeResumeTurnBarrier = createClaudeUnifiedResumeTurnBarrier({
    intent: params.launchIntent ?? { kind: 'new_session' },
    quietMs: CLAUDE_UNIFIED_TERMINAL_INPUT_QUIET_PERIOD_MS,
    begin: beginProviderContinuationTurn,
    cancel: (reason) => {
      publishActiveTurnCancelled(
        Date.now(),
        reason === 'startup_blocked' ? 'startup_blocked_native_resume' : 'idle_native_resume',
      );
      // An idle release can precede Claude's delayed native prompt hook, so preserve the exact
      // SessionStart provenance only for that path. A pre-SessionStart human prompt has no provider
      // prompt provenance to retain and must return the session to an honestly idle state.
      resetCompletedTurnState({ preserveResumePromptProvenance: reason === 'idle' });
    },
  });

  function recordTerminalHostStartupFailure(error: unknown): Error | null {
    if (!isTerminalHostStartupFailure(error)) return null;
    const fallbackMessage = readErrorMessage(error, 'Claude unified terminal host failed to start');
    const evidence = isRecord(error)
      ? {
          code: error.code,
          hostKind: error.hostKind,
          reason: error.reason,
          message: fallbackMessage,
          ...(isRecord(error.diagnostics) ? { diagnostics: error.diagnostics } : {}),
        }
      : { code: 'terminal_host_startup_failed', message: fallbackMessage };
    blockPendingDeliveryForTerminalHostStartupFailure();
    const allocateTurnWhenIdle = state.dispatchAttemptInFlight;
    state.dispatchAttemptInFlight = false;
    state.turnInFlight = false;
    state.terminalOriginTurnInFlight = false;
    state.turnCompleted = true;
    state.lastTurnFailure = recordClaudeUnifiedTurnFailure({
      evidence,
      fallbackMessage,
      handlers,
      logger: params.ctx.logger,
      publishedFailureTurnIds,
      sessionId: params.happierSessionId,
      turnId: state.activeTurnId,
      // Prompt dispatch can fail while bootstrapping the first host, before a provider-backed
      // turn id exists. Publish a complete synthetic lifecycle instead of dropping the failure.
      allocateTurnWhenIdle,
    });
    settleTurnCompletionWaiters();
    return state.lastTurnFailure;
  }

  function publishAmbiguousInjectionFailure(failure: ClaudeUnifiedPromptInjectionFailure): void {
    publishClaudeUnifiedRuntimeEvent({
      handlers,
      logger: params.ctx.logger,
      event: {
        kind: 'backend-error',
        sessionId: params.happierSessionId,
        emittedAtMs: Date.now(),
        error: {
          code: 'claude_unified_terminal_injection_failed',
          message: createProviderAcceptancePendingError(arbiter.snapshot()).message,
          cause: {
            failureState: failure.failureState,
            reason: failure.result.reason,
            phase: failure.result.phase,
            duplicateRisk: failure.result.duplicateRisk,
            recoverable: failure.result.recoverable,
          },
        },
      },
    });
  }

  function publishAmbiguousProviderInputOutcome(failure: ClaudeUnifiedPromptInjectionFailure): void {
    if (
      failure.result.duplicateRisk === 'none'
      || resolveProviderUnavailablePromptTerminalRejection(failure.input, failure.result) !== undefined
    ) {
      return;
    }
    try {
      onPromptDeliveryOutcomeHandler?.({
        type: 'possible_write',
        ...buildPromptDeliveryIdentity(failure.input),
        reason: 'ambiguous_terminal_delivery',
      });
    } catch (error) {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] ambiguous provider-input outcome handler failed', { error });
    }
  }

  function hasQueuedPromptAwaitingProviderAcceptance(): boolean {
    const snapshot = arbiter.snapshot();
    return snapshot.queuedCount > 0 && snapshot.headInputState === 'awaiting_provider_acceptance';
  }

  function recordTerminalOriginTurnStarted(promptText?: string, answersNotification = false): void {
    if (hasQueuedPromptAwaitingProviderAcceptance()) {
      state.terminalOriginTurnInFlight = true;
      return;
    }
    ensureTerminalOriginTurnStarted(promptText, answersNotification ? taskCauses.takeCause() : null);
  }

  function consumeTerminalOriginTurnCompletion(): boolean {
    if (!state.terminalOriginTurnInFlight) return false;
    state.terminalOriginTurnInFlight = false;
    return true;
  }

  function settleObservedTurnAbort(
    reason: Extract<ClaudeTerminalLifecycleObservation, { type: 'turn_aborted' }>['reason'],
    detail: string,
  ): void {
    nativeResumeTurnBarrier?.observeTerminal();
    clearTaskNotificationReaction();
    if (consumeTerminalOriginTurnCompletion()) return;
    if (isCompactPromptText(state.activePromptText)) {
      requestedManualCompactionId = null;
      arbiter.observeCompaction({ phase: 'completed' });
    }
    state.dispatchAttemptInFlight = false;
    publishActiveTurnCancelled(Date.now(), reason);
    turnTasks = null;
    acceptedPromptEvidence = null;
    staleTurnDemandActive = false;
    stopStaleTurnWake();
    state.turnInFlight = false;
    state.activeTurnId = null;
    state.activePromptText = null;
    state.providerAccepted = false;
    state.turnCompleted = false;
    state.terminalOriginTurnInFlight = false;
    state.lastTurnFailure = null;
    lastTurnProgressPublishedAtMs = null;
    steerCapabilityPublisher.publish({ available: false, reason: 'unsafe_window' });
    rejectTurnCompletionWaiters(new Error(detail));
  }

  function readActiveTurnTasks() {
    return turnTasks?.turnId === state.activeTurnId ? turnTasks : null;
  }

  /** Claude works again in the turn that waited for its own background work. */
  function resumeWaitingTurn(): void {
    const taskTurn = readActiveTurnTasks();
    if (!taskTurn || pendingTaskNotificationReaction) return;
    taskTurn.waitingSince = null;
    taskCauses.dropUnanswered();
  }

  function observeOrderedTurnTaskRow(
    row: Readonly<Record<string, unknown>>,
    activity: ClaudeProviderTaskActivity | null,
    provenance: Readonly<{ notification: Readonly<{ taskId: string | null }> | null; independentPrompt: boolean }>,
  ): boolean {
    const turnId = state.activeTurnId;
    if (!turnId || !state.providerAccepted || state.turnCompleted) return true;
    const taskTurn = readActiveTurnTasks();
    const rowId = readClaudeProviderIdentityValue(row.uuid);
    if (provenance.notification) {
      const { taskId } = provenance.notification;
      if (row.type === 'attachment' && taskId) {
        // Claude reads this notice in the running turn: no hook announces it, and the turn's reply can hang on its row.
        if (activity?.type === 'terminal') {
          taskTurn?.awaitingNotification.delete(taskId);
          taskCauses.settle(taskId);
        }
        const parentId = readClaudeProviderIdentityValue(row.parentUuid);
        if (rowId && parentId && taskTurn?.reactionRows?.has(parentId)) taskTurn.reactionRows.add(rowId);
        return false;
      }
      if (row.type !== 'user' || !rowId || !taskTurn || !taskId) return false;
      const own = taskTurn.awaitingNotification.has(taskId) || taskCauses.isOf(taskId, turnId);
      if (activity?.type === 'terminal') taskTurn.awaitingNotification.delete(taskId);
      if (own && taskTurn.reactionRows) {
        taskTurn.reactionRows.clear();
        taskTurn.reactionRows.add(rowId);
        taskTurn.reactionPromptId = readClaudeProviderIdentityValue(row.promptId) ?? readClaudeProviderIdentityValue(row.prompt_id) ?? taskTurn.reactionPromptId;
      }
      return false;
    }
    if (taskTurn?.reactionRows) {
      const parentId = readClaudeProviderIdentityValue(row.parentUuid) ?? readClaudeProviderIdentityValue(row.parent_uuid);
      if (!rowId || !parentId || provenance.independentPrompt || !taskTurn.reactionRows.has(parentId)) return false;
      taskTurn.reactionRows.add(rowId);
      // The last reply before the wait can still be on its way; that one is no new work.
      if (row.type === 'assistant' && pendingStopReply?.turnId !== turnId) resumeWaitingTurn();
    }
    if (activity?.type === 'started' && !activity.parentTaskId
      && (activity.admission === 'launch' || activity.admission === 'resume')) {
      turnTasks = taskTurn ?? { turnId, awaitingNotification: new Set(), reactionRows: null, reactionPromptId: null, waitingSince: null };
      turnTasks.awaitingNotification.add(activity.taskId);
    }
    return true;
  }

  function completeForegroundTurn(evidence: TurnCompletionEvidence): void {
    nativeResumeTurnBarrier?.observeTerminal();
    // A queued control (e.g. `/effort`) can pop a dialog into the now-idle session with no further
    // screen observation. Re-arm the bounded turn-end dialog probe so it is surfaced, not silent —
    // for both the terminal-origin and the accepted-prompt completion paths.
    if (consumeTerminalOriginTurnCompletion()) {
      scheduleTurnEndDialogProbes();
      return;
    }
    if (!state.activeTurnId && !state.providerAccepted) return;
    const taskTurn = readActiveTurnTasks();
    if (taskTurn?.awaitingNotification.size) {
      taskTurn.reactionRows ??= new Set();
      taskTurn.waitingSince = evidence;
      stopStaleTurnWake();
      return;
    }
    const replyRowId = evidence.source === 'transcript' ? evidence.nativeBoundaryId : evidence.replyRowId;
    if (taskTurn?.reactionRows && (!replyRowId || !taskTurn.reactionRows.has(replyRowId))) return;
    publishActiveTurnComplete(Date.now(), evidence);
    state.turnCompleted = true;
    settleTurnCompletionWaiters();
    if (state.turnCompleted) resetCompletedTurnState();
    scheduleTurnEndDialogProbes();
  }

  function observeProviderTaskActivity(row: unknown, providerSessionId?: string): ClaudeProviderTaskActivity | null {
    return observeClaudeProviderTaskActivity({
      row,
      ...(providerSessionId ? { providerSessionId } : {}),
      ledger: providerActivityLedger,
      runtimeActivityPublisher,
      logger: params.ctx.logger,
      logPrefix: '[ClaudeUnifiedTerminal]',
    });
  }

  async function markHostPromptEchoConsumed(agentTurnId: string | null | undefined): Promise<void> {
    if (!agentTurnId) return;
    const localId = buildClaudeJsonlProviderFactLocalIdFromParts({
      type: 'user',
      id: agentTurnId,
    });
    if (!localId) return;
    const markSourceFactConsumed = params.ctx.agentRuntime.transcripts.markSourceFactConsumed;
    if (!markSourceFactConsumed) return;
    await markSourceFactConsumed({
      localId,
      reason: 'host_prompt_echo',
    });
  }

  async function materializeTerminalOriginPrompt(params2: Readonly<{
    text?: string;
    observedAtMs?: number;
    agentTurnId?: string | null;
    source: 'hook' | 'transcript';
  }>): Promise<void> {
    const text = readPromptText(params2.text);
    if (!text) return;
    const observedAtMs =
      typeof params2.observedAtMs === 'number' && Number.isFinite(params2.observedAtMs)
        ? Math.trunc(params2.observedAtMs)
        : Date.now();
    if (
      params2.source === 'transcript'
      && promptEchoSuppressor.consumeMaterializedTerminalPromptDuplicate({
        text,
        observedAtMs,
        agentTurnId: params2.agentTurnId ?? null,
      })
    ) {
      return;
    }
    if (
      params2.source === 'transcript'
      && promptEchoSuppressor.consumeAcceptedPromptEcho({
        text,
        observedAtMs,
        agentTurnId: params2.agentTurnId ?? null,
      })
    ) {
      await markHostPromptEchoConsumed(params2.agentTurnId);
      return;
    }

    const localId = params2.source === 'transcript' && params2.agentTurnId
      ? buildClaudeJsonlProviderFactLocalIdFromParts({
          type: 'user',
          id: params2.agentTurnId,
        })
      : await terminalOriginLocalIds.next({
          agentTurnId: params2.agentTurnId ?? null,
        });
    if (!localId) return;
    publishClaudeUnifiedRuntimeEvent({
      handlers,
      logger: params.ctx.logger,
      event: {
        kind: 'transcript-user-text',
        sessionId: params.happierSessionId,
        emittedAtMs: observedAtMs,
        text,
        localId,
        meta: {
          provider: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID,
          source: 'cli',
          sentFrom: 'cli',
          terminalOrigin: true,
        },
      },
    });
    if (params2.source === 'hook') {
      promptEchoSuppressor.recordMaterializedTerminalPrompt({
        text,
        materializedAtMs: observedAtMs,
        agentTurnId: params2.agentTurnId ?? null,
      });
    }
  }

  function readTurnCompletionFailure(): Error | null {
    if (state.disposed && (state.turnInFlight || state.dispatchAttemptInFlight)) {
      return new Error('Claude unified terminal runtime was disposed while a turn was in flight');
    }
    if (state.lastTurnFailure) {
      return state.lastTurnFailure;
    }
    const snapshot = arbiter.snapshot();
    if (snapshot.headInputState === 'failed_terminal') {
      return createProviderAcceptancePendingError(snapshot);
    }
    return null;
  }

  function rejectTurnCompletionWaiters(error: Error): void {
    if (completionWaiters.size === 0) return;
    const waiters = Array.from(completionWaiters);
    completionWaiters.clear();
    for (const waiter of waiters) waiter.reject(error);
  }

  function resolveTurnCompletionWaiters(): void {
    if (completionWaiters.size === 0) return;
    const waiters = Array.from(completionWaiters);
    completionWaiters.clear();
    resetCompletedTurnState();
    for (const waiter of waiters) waiter.resolve();
  }

  function settleTurnCompletionWaiters(): void {
    const failure = readTurnCompletionFailure();
    if (failure) {
      rejectTurnCompletionWaiters(failure);
      return;
    }
    if (state.turnCompleted) {
      resolveTurnCompletionWaiters();
    }
  }


  function resetUserDraftStarvation(): void {
    consecutiveUserDraftDeferrals = 0;
    userDraftEpisodeStartedAtMs = null;
    userDraftEscalated = false;
  }

  function hasPromptDeliveryDemand(): boolean {
    return arbiter.snapshot().queuedCount > 0 || state.dispatchAttemptInFlight;
  }

  function classifyComposerDraft(screen: ReturnType<typeof parseClaudeScreenState>) {
    return classifyClaudeOwnComposerDraft({
      screen, rawText: screen.text, ownComposerTexts: ownInjectedTextLog,
    });
  }

  async function maybeClearOwnLeftoverDraft(
    handle: TerminalHostHandle,
    screen: ReturnType<typeof parseClaudeScreenState>,
  ): Promise<ReturnType<typeof parseClaudeScreenState> | null> {
    if (screen.generating || isClaudeUsageLimitWaitBlockingComposerClear(screen)) return null;
    if (classifyComposerDraft(screen) !== 'own') return null;
    for (let attempt = 1; attempt <= MAX_OWN_LEFTOVER_DRAFT_CLEAR_ATTEMPTS; attempt += 1) {
      try {
        await params.ctx.agentRuntime.terminalHost.interruptTurn(handle);
      } catch (error) {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] own leftover draft clear failed', { error, attempt });
        return null;
      }
      const recapture = await params.ctx.agentRuntime.terminalHost.captureInputState(handle).catch(() => null);
      if (!recapture) return null;
      const next = parseClaudeScreenState(recapture.currentInput, { cursor: recapture.cursor });
      if (isClaudeUsageLimitWaitBlockingComposerClear(next)) return next;
      if (next.composerContent === '') {
        params.ctx.logger.info('[ClaudeUnifiedTerminal] cleared own leftover composer draft', {
          sessionId: params.happierSessionId,
          attempts: attempt,
        });
        resetUserDraftStarvation();
        return next;
      }
      if (next.generating || classifyComposerDraft(next) !== 'own') return null;
    }
    return null;
  }

  async function noteUserDraftDeferral(screen: ReturnType<typeof parseClaudeScreenState>): Promise<void> {
    if (!hasPromptDeliveryDemand()) return;
    consecutiveUserDraftDeferrals += 1;
    if (userDraftEpisodeStartedAtMs === null) userDraftEpisodeStartedAtMs = Date.now();
    if (
      userDraftEscalated
      || consecutiveUserDraftDeferrals < USER_DRAFT_STARVATION_VETO_THRESHOLD
      || Date.now() - userDraftEpisodeStartedAtMs < USER_DRAFT_STARVATION_MIN_EPISODE_MS
    ) {
      return;
    }
    const draftLength = screen.composerContent?.length ?? 0;
    const ownDraft = ownInjectedTextLog.matches(screen.composerContent);
    params.ctx.logger.warn('[ClaudeUnifiedTerminal] user draft starvation escalated', {
      sessionId: params.happierSessionId,
      consecutiveDeferrals: consecutiveUserDraftDeferrals,
      draftLength,
      ownDraft,
    });
    publishClaudeUnifiedRuntimeEvent({
      handlers,
      logger: params.ctx.logger,
      event: {
        kind: 'backend-error',
        sessionId: params.happierSessionId,
        emittedAtMs: Date.now(),
        error: {
          code: 'claude_unified_terminal_user_draft_blocking',
          message: 'A draft typed in the Claude terminal composer is blocking delivery of queued messages. Send or clear the draft in the terminal to let them through.',
          cause: {
            draftLength,
            ownDraft,
            consecutiveDeferrals: consecutiveUserDraftDeferrals,
          },
        },
      },
    });
    steerCapabilityPublisher.publish({ available: false, reason: 'user_terminal_draft' });
    await publishSessionEvent(createTerminalComposerDraftBlockedEvent('idle_draft_guard', steerCapabilityPublisher.readStateUpdatedAtMs()), {
      failureWarnMessage: '[ClaudeUnifiedTerminal] terminal-composer-draft-blocked publish failed',
    });
    userDraftEscalated = true;
    if (isCanonicalTurnActive()) {
      ensureStaleTurnWake();
    }
  }

  type ModeObservation = ReturnType<NonNullable<NonNullable<AgentSessionHostServices['modes']>['prepareObservation']>>;

  async function publishCapturedMode(
    publish: ModeObservation | undefined,
    modeId: string | null,
    observedAt: number,
    clearIfModeId?: string,
  ): Promise<void> {
    try {
      await publish?.({ modeId, observedAt, ...(clearIfModeId ? { clearIfModeId } : {}) });
    } catch (error) {
      params.ctx.logger.debug('[ClaudeUnifiedTerminal] Could not publish captured mode', { error });
    }
  }

  async function observeCapturedMode(screen: ClaudeScreenState, observedAt: number, publish: ModeObservation | undefined): Promise<void> {
    const marker = screen.completeModeMarker;
    if (!publish || !marker || readProviderInputReadinessBlocker()
      || tuiController?.isControlInFlight() || tuiController?.hasPendingRuntimeConfig() || !isClaudeScreenReadyForInput(screen)) return;
    const previous = observedModeMarker;
    observedModeMarker = marker;
    if (previous === null || previous === marker) return;
    if (previous === 'plan' && launchAgentModeId === 'plan') launchAgentModeId = null;

    if (marker === 'acceptEdits' || marker === 'plan') {
      await publishCapturedMode(publish, marker, observedAt);
    } else if (previous === 'acceptEdits' || previous === 'plan') {
      await publishCapturedMode(publish, null, observedAt, previous);
    }
  }

  async function observeActiveTurnSteerWindow(): Promise<void> {
    const { handle, activeTurnId } = state;
    if (!params.activeInput || !handle || !activeTurnId || !isCanonicalTurnActive()) return;
    const inputState = await params.ctx.agentRuntime.terminalHost.captureInputState(handle).catch(() => null);
    if (!inputState || state.disposed || state.handle !== handle || state.activeTurnId !== activeTurnId
      || !isCanonicalTurnActive()) return;
    const screen = parseClaudeScreenState(inputState.currentInput, { cursor: inputState.cursor });
    const available = (inputState.stable || (screen.generating && screen.composerContent === ''))
      && !isClaudeComposerCaptureStyleUnavailablePlaceholderCandidate(inputState.currentInput, screen)
      && resolveClaudeScreenInFlightSteerVeto(screen) === null;
    steerCapabilityPublisher.publish(available
      ? { available: true, reason: null }
      : { available: false, reason: 'unsafe_window' });
  }

  async function clearInterruptedCompactionDraft(
    interrupted: NonNullable<typeof interruptedCompaction>,
  ): Promise<ReturnType<typeof parseClaudeScreenState> | null> {
    const terminalHost = params.ctx.agentRuntime.terminalHost;
    const { handle } = interrupted;
    try {
      const port = await terminalHost.controlPort(handle);
      if (!port || interruptedCompaction !== interrupted || state.handle !== handle || state.disposed
        || isCanonicalTurnActive() || !hasPromptDeliveryDemand() || arbiter.hasPromptWriteInFlight()) return null;
      interruptedCompaction = null;
      const cleared = await port.sendRawSequence('\u0015');
      if (cleared.status !== 'sent') {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] interrupted compaction draft was not cleared', { status: cleared.status });
        return null;
      }
      const input = await terminalHost.captureInputState(handle);
      return input?.stable ? parseClaudeScreenState(input.currentInput, { cursor: input.cursor }) : null;
    } catch (error) {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] interrupted compaction draft clear failed', { error });
      return null;
    }
  }

  async function observeCurrentReadiness(): Promise<void> {
    const handle = await ensureHost();
    lastSteerVetoReason = null;
    if (explicitResumeIdentityFailure) {
      lastReadinessKind = 'failed';
      arbiter.observeReadiness({
        status: 'failed_terminal',
        observedAt: Date.now(),
        reason: 'resume_identity_mismatch',
        hostKind: handle.kind,
        hostSessionName: handle.sessionName,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
        recoverable: false,
      });
      return;
    }
    const liveness = await params.ctx.agentRuntime.terminalHost.evaluateLiveness(handle).catch((error: unknown) => {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] terminal liveness check failed', { error });
      return null;
    });
    if (!liveness) {
      lastReadinessKind = 'deferred';
      arbiter.observeReadiness({
        status: 'defer_liveness_uncertain',
        observedAt: Date.now(),
        reason: 'liveness_probe_failed',
        hostKind: handle.kind,
        hostSessionName: handle.sessionName,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
      });
      return;
    }
    if (!liveness.paneAlive) {
      if (liveness.paneDead === true) {
        // Pane loss ends unresolved observation, without proving that the native provider stopped.
        if (providerActivityLedger.hasActiveProviderTasks()) reconcileProviderActivityAfterHostLoss();
        lastReadinessKind = 'failed';
        arbiter.observeReadiness({
          status: 'failed_terminal',
          observedAt: liveness.observedAt,
          reason: 'pane_dead',
          hostKind: handle.kind,
          hostSessionName: handle.sessionName,
          ...(handle.paneId ? { paneId: handle.paneId } : {}),
          liveness,
          recoverable: false,
        });
        return;
      }
      // Non-alive but NOT confirmed dead is a transient liveness observation (e.g. a momentary
      // non-interactive command during heavy resume/startup). Defer with a bounded wake — the
      // same treatment as a failed liveness probe — instead of terminalizing on a blip. A
      // genuinely dead pane is reported with `paneDead: true` by the tmux/zellij adapters and
      // takes the terminal branch above.
      lastReadinessKind = 'deferred';
      arbiter.observeReadiness({
        status: 'defer_liveness_uncertain',
        observedAt: liveness.observedAt,
        reason: 'liveness_non_alive_transient',
        hostKind: handle.kind,
        hostSessionName: handle.sessionName,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
        liveness,
      });
      return;
    }
    const publishModeObservation = params.ctx.agentRuntime.modes?.prepareObservation?.();
    const interruptedAtCapture = interruptedCompaction;
    const inputState = await params.ctx.agentRuntime.terminalHost.captureInputState(handle).catch(() => null);
    let screen = inputState ? parseClaudeScreenState(inputState.currentInput, { cursor: inputState.cursor }) : null;
    // Generation repaints the area above the composer. Only an observed empty composer
    // can make an unstable frame eligible for Claude's native steer window.
    if (inputState && !inputState.stable && !(screen?.generating && screen.composerContent === '')) {
      lastReadinessKind = 'deferred';
      lastSteerVetoReason = 'user_typing';
      arbiter.observeReadiness({
        status: 'defer_user_typing',
        observedAt: inputState.observedAt,
        reason: 'user_typing',
        hostKind: handle.kind,
        hostSessionName: handle.sessionName,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
        liveness,
      });
      return;
    }
    if (inputState && screen) {
      const interrupted = interruptedAtCapture?.handle === handle && interruptedCompaction === interruptedAtCapture
        ? interruptedAtCapture : null;
      const composer = screen.composerContent;
      const matchesInterrupted = interrupted !== null && (composer === interrupted.prompt
        || isClaudeBareCompactionDraft(composer, interrupted.prompt));
      if (interrupted && inputState.stable && composer && !matchesInterrupted) interruptedCompaction = null;
      // Claude refuses some launches before any session exists, printing one line and exiting.
      // Readiness can never arrive, and relaunching with the same arguments reproduces it, so
      // terminalize now with the fix Claude named instead of waiting for impossible readiness.
      const startupRefusal = classifyClaudeStartupRefusal({ text: screen.text });
      if (startupRefusal && !startupRefusal.retryable) {
        lastReadinessKind = 'failed';
        arbiter.observeReadiness({
          status: 'failed_terminal',
          observedAt: Date.now(),
          reason: `provider_refused_start:${startupRefusal.code}`,
          hostKind: handle.kind,
          hostSessionName: handle.sessionName,
          ...(handle.paneId ? { paneId: handle.paneId } : {}),
          recoverable: false,
        });
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] Claude refused to start', {
          code: startupRefusal.code,
          guidance: startupRefusal.guidance,
        });
        return;
      }
      // Resolve a recognized dialog (owner arbitration → publish) BEFORE composer-draft
      // classification so an owned effort/model dialog is answered/published first. A pending
      // decision retains the input until the person answers or its occurrence is cancelled.
      const resumeChoiceResult = await maybeHandleStartupResumeChoiceDialog(handle, screen);
      if (resumeChoiceResult === 'waiting_for_user') {
        nativeResumeTurnBarrier?.observeStartupBlocked();
      }
      if (resumeChoiceResult !== 'unhandled') {
        lastReadinessKind = 'deferred';
        arbiter.observeReadiness({
          status: 'defer_provider_starting',
          observedAt: inputState.observedAt,
          reason: resumeChoiceResult === 'waiting_for_user'
            ? 'resume_choice_user_action'
            : 'resume_choice_dialog',
          hostKind: handle.kind,
          hostSessionName: handle.sessionName,
          ...(handle.paneId ? { paneId: handle.paneId } : {}),
          liveness,
        });
        return;
      }
      const providerInputBlocker = readProviderInputReadinessBlocker();
      if (providerInputBlocker) {
        lastReadinessKind = 'deferred';
        arbiter.observeReadiness({
          status: 'defer_provider_starting',
          observedAt: inputState.observedAt,
          reason: providerInputBlocker,
          hostKind: handle.kind,
          hostSessionName: handle.sessionName,
          ...(handle.paneId ? { paneId: handle.paneId } : {}),
        });
        return;
      }
      if (inputState.stable) await observeCapturedMode(screen, inputState.observedAt, publishModeObservation);
      // The chooser is released by the serialized injector. Readiness never sends keys.
      if (screen.usageLimitDialogVisible) {
        lastReadinessKind = 'usage_limit_dialog';
        lastSteerVetoReason = 'usage_limit_dialog';
        arbiter.observeReadiness(createClaudeUnifiedWritableReadiness(handle, isCanonicalTurnActive() ? state.activeTurnId : null));
        return;
      }
      // Slash-prefixed composer content is deliberately excluded from `userDraftPresent`; route
      // every non-empty draft through the exact owner classifier so owned control/resume residue
      // is reachable while foreign slash commands still fail closed with zero keypresses.
      if ((screen.composerContent?.length ?? 0) > 0 && hasPromptDeliveryDemand() && !arbiter.hasPromptWriteInFlight()) {
        const clearedScreen = interrupted && matchesInterrupted
          ? (inputState.stable && isClaudeScreenShowingRewoundPrompt(screen, interrupted.prompt, { allowExactSlashDraft: true })
            ? await clearInterruptedCompactionDraft(interrupted)
            : null)
          : await maybeClearOwnLeftoverDraft(handle, screen);
        if (clearedScreen) {
          screen = clearedScreen;
        }
      }
      const captureStyleUnavailablePlaceholder =
        isClaudeComposerCaptureStyleUnavailablePlaceholderCandidate(inputState.currentInput, screen);
      if (!captureStyleUnavailablePlaceholder) captureStyleBlockNoticeCustodied = false;
      if (!isClaudeScreenReadyForInput(screen)) {
        // Native generation is positive turn-start evidence even when lifecycle hooks were lost.
        // Reuse the terminal-origin lifecycle owner before deriving steer readiness and acceptance.
        // Escape can return before Claude repaints the stopped compaction.
        if (screen.generating && !isCanonicalTurnActive() && !(interrupted && isClaudeScreenShowingCompaction(screen))) {
          recordTerminalOriginTurnStarted(undefined, pendingTaskNotificationReaction !== null);
        }
        const turnRunning = isCanonicalTurnActive();
        const steerVeto = captureStyleUnavailablePlaceholder
          ? 'capture_style_unavailable'
          : resolveClaudeScreenInFlightSteerVeto(screen);
        if (turnRunning && steerVeto === null) {
          // In-flight steer safe-window: the screen is provably generating with a clean
          // composer — Claude natively queues typed text and submits it at turn end.
          params.ctx.logger.info('[ClaudeUnifiedTerminal] steer window safe', {
            sessionId: params.happierSessionId,
            decision: 'safe',
            generating: screen.generating,
          });
          resetUserDraftStarvation();
          lastReadinessKind = 'writable_steer';
          steerCapabilityPublisher.publish({ available: true, reason: null });
          arbiter.observeReadiness(createClaudeUnifiedWritableReadiness(handle, isCanonicalTurnActive() ? state.activeTurnId : null));
          return;
        }
        if (turnRunning && steerVeto) {
          params.ctx.logger.info('[ClaudeUnifiedTerminal] steer window vetoed', {
            sessionId: params.happierSessionId,
            decision: 'vetoed',
            reason: steerVeto,
            // Veto telemetry carries draft evidence (the incident veto loop had none).
            ...(steerVeto === 'user_draft' ? {
              draftLength: screen.composerContent?.length ?? 0,
              ownDraft: ownInjectedTextLog.matches(screen.composerContent),
            } : {}),
          });
          lastSteerVetoReason = steerVeto;
          if (steerVeto !== 'user_draft') {
            steerCapabilityPublisher.publish({ available: false, reason: 'unsafe_window' });
          }
        }
        lastReadinessKind = 'deferred';
        if (isClaudeUsageLimitWaitBlockingComposerClear(screen) && classifyComposerDraft(screen) === 'own') {
          resetUserDraftStarvation();
          arbiter.observeReadiness({
            status: 'defer_provider_starting',
            observedAt: inputState.observedAt,
            reason: 'usage_limit_wait',
            hostKind: handle.kind,
            hostSessionName: handle.sessionName,
            ...(handle.paneId ? { paneId: handle.paneId } : {}),
            liveness,
          });
          return;
        }
        if (screen.userDraftPresent || classifyComposerDraft(screen) === 'foreign') {
          if (captureStyleUnavailablePlaceholder) {
            resetUserDraftStarvation();
            if (turnRunning) {
              steerCapabilityPublisher.publish({ available: false, reason: 'unsafe_window' });
            }
            arbiter.observeReadiness({
              status: 'defer_provider_starting',
              observedAt: inputState.observedAt,
              reason: 'capture_style_unavailable',
              hostKind: handle.kind,
              hostSessionName: handle.sessionName,
              ...(handle.paneId ? { paneId: handle.paneId } : {}),
              liveness,
            });
            if (hasPromptDeliveryDemand() && !captureStyleBlockNoticeCustodied) {
              await publishSessionEvent(createTerminalComposerDraftBlockedEvent('idle_draft_guard', steerCapabilityPublisher.readStateUpdatedAtMs()), {
                failureWarnMessage: '[ClaudeUnifiedTerminal] capture-style pending notice publish failed',
              }).then(() => {
                captureStyleBlockNoticeCustodied = true;
              }, () => {
                // Publication logged the failure; the existing readiness observation retries
                // until durable custody is accepted or the pending input lifetime ends.
              });
            }
            return;
          }
          await noteUserDraftDeferral(screen);
          if (turnRunning) {
            // X1: an escalated draft starvation keeps its honest published reason instead of
            // downgrading to a generic unsafe window (published AFTER the escalation check).
            steerCapabilityPublisher.publish({
              available: false,
              reason: userDraftEscalated ? 'user_terminal_draft' : 'unsafe_window',
            });
          }
          arbiter.observeReadiness({
            status: 'defer_user_typing',
            observedAt: inputState.observedAt,
            reason: 'user_draft',
            hostKind: handle.kind,
            hostSessionName: handle.sessionName,
            ...(handle.paneId ? { paneId: handle.paneId } : {}),
            liveness,
          });
          return;
        }
        resetUserDraftStarvation();
        arbiter.observeReadiness({
          status: 'defer_provider_starting',
          observedAt: inputState.observedAt,
          reason: 'screen_not_interactive',
          hostKind: handle.kind,
          hostSessionName: handle.sessionName,
          ...(handle.paneId ? { paneId: handle.paneId } : {}),
          liveness,
        });
        return;
      }
    }
    // Capture is optional; identity and source admission are not. Keep this outside
    // the screen branch while still allowing its startup dialogs to be resolved.
    const providerInputBlocker = readProviderInputReadinessBlocker();
    if (providerInputBlocker) {
      lastReadinessKind = 'deferred';
      arbiter.observeReadiness({
        status: 'defer_provider_starting',
        observedAt: Date.now(),
        reason: providerInputBlocker,
        hostKind: handle.kind,
        hostSessionName: handle.sessionName,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
      });
      return;
    }
    resetUserDraftStarvation();
    clearProviderUnavailableDeliveryBlockerIfNeeded();
    lastReadinessKind = 'writable';
    arbiter.observeReadiness(createClaudeUnifiedWritableReadiness(handle, isCanonicalTurnActive() ? state.activeTurnId : null));
  }

  function stopReadinessWake(): void {
    wake.cancel('readiness');
  }

  function readinessWakeNeeded(): boolean {
    if (state.disposed) return false;
    if (providerTranscriptPublisher.readSourceFollowReadiness().status === 'failed') return false;
    if (resumeChoiceUserActionPending()) return false;
    const snapshot = arbiter.snapshot();
    return snapshot.queuedCount > 0
      && (snapshot.headInputState === 'waiting_for_readiness' || snapshot.headInputState === 'queued');
  }

  // Readiness belongs to the pending input/occurrence lifetime. Poll until the native
  // composer is ready; caller cancellation, disposal and definitive terminal evidence
  // settle that lifetime. Human confirmation and slow startup have no separate deadline.
  function ensureReadinessWake(retryAfterMs?: number): void {
    if (!readinessWakeNeeded()) return;
    if (retryAfterMs === undefined && wake.has('readiness')) return;
    const delayMs = userDraftEscalated
      ? Math.max(startupReadinessPollIntervalMs, USER_DRAFT_STARVATION_RECHECK_MS)
      : startupReadinessPollIntervalMs;
    wake.schedule('readiness', Math.max(delayMs, retryAfterMs ?? 0), () => {
      void runReadinessWakeTick().catch((error: unknown) => {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] readiness wake tick failed', { error });
      });
    });
  }

  async function runReadinessWakeTick(): Promise<void> {
    if (!readinessWakeNeeded()) {
      stopReadinessWake();
      return;
    }
    await observeCurrentReadiness().catch((error: unknown) => {
      params.ctx.logger.warn('[ClaudeUnifiedTerminal] readiness wake observation failed', { error });
    });
    if (!readinessWakeNeeded()) {
      stopReadinessWake();
      return;
    }
    ensureReadinessWake();
  }

  function stopStaleTurnWake(): void {
    wake.cancel('stale_turn');
  }

  function staleTurnRecoveryNeeded(): boolean {
    const taskTurn = readActiveTurnTasks();
    return !taskTurn?.reactionRows && !taskTurn?.awaitingNotification.size && !state.disposed
      && staleTurnDemandActive
      && (state.turnInFlight || state.terminalOriginTurnInFlight);
  }

  function ensureStaleTurnWake(): void {
    if (wake.has('stale_turn') || !staleTurnRecoveryNeeded()) return;
    wake.schedule('stale_turn', staleTurnRecoveryConfig.pollIntervalMs, () => {
      void runStaleTurnWakeTick().catch((error: unknown) => {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] stale-turn wake tick failed', { error });
      });
    });
  }

  // Bounded, demand-driven stale-turn recovery: only runs while a prompt is queued behind the
  // running turn. After a provider silence window, an idle interactive composer can prove
  // completion, and the exact submitted prompt back in the focused composer can prove rewind.
  // Generating screens, unrelated drafts, fresh lifecycle activity and capture failures keep the wait.
  async function runStaleTurnWakeTick(): Promise<void> {
    if (!staleTurnRecoveryNeeded()) {
      stopStaleTurnWake();
      if (!state.turnInFlight && !state.terminalOriginTurnInFlight) staleTurnDemandActive = false;
      return;
    }
    const lastActivityAtMs = lastProviderActivityAtMs ?? Date.now();
    if (lastProviderActivityAtMs === null) lastProviderActivityAtMs = lastActivityAtMs;
    const silentForMs = Date.now() - lastActivityAtMs;
    if (silentForMs < staleTurnRecoveryConfig.windowMs) {
      ensureStaleTurnWake();
      return;
    }
    const handle = state.handle;
    if (!handle) {
      ensureStaleTurnWake();
      return;
    }
    const capturedTurnId = state.activeTurnId;
    const capturedPrompt = state.activePromptText;
    const inputState = await params.ctx.agentRuntime.terminalHost.captureInputState(handle).catch(() => null);
    if (!staleTurnRecoveryNeeded()) return;
    if (!inputState || !inputState.stable) {
      ensureStaleTurnWake();
      return;
    }
    const screen = parseClaudeScreenState(inputState.currentInput, { cursor: inputState.cursor });
    const resumeChoiceResult = await maybeHandleStartupResumeChoiceDialog(handle, screen);
    if (resumeChoiceResult !== 'unhandled') {
      lastProviderActivityAtMs = Date.now();
      ensureStaleTurnWake();
      return;
    }
    if (!staleTurnRecoveryNeeded()) return;
    if (state.activeTurnId !== capturedTurnId || lastProviderActivityAtMs !== lastActivityAtMs) {
      ensureStaleTurnWake();
      return;
    }
    if (capturedPrompt && state.providerAccepted && !state.terminalOriginTurnInFlight && !state.turnCompleted
      && state.activePromptText === capturedPrompt
      && isClaudeScreenShowingRewoundPrompt(screen, normalizeClaudeUnifiedPromptIdentityText(capturedPrompt))) {
      ownInjectedTextLog.relinquish(capturedPrompt);
      if (!unechoedTextLog.matches(capturedPrompt)) unechoedTextLog.record(capturedPrompt);
      settleObservedTurnAbort('user_interrupt', 'Claude restored the submitted prompt to the composer');
      return;
    }
    if (!isClaudeScreenReadyForInput(screen)) {
      ensureStaleTurnWake();
      return;
    }
    if (state.activeTurnId) logTurnCompletionProvenance(state.activeTurnId, Date.now(), { source: 'stale-screen' });
    params.ctx.logger.warn('[ClaudeUnifiedTerminal] stale turn reconciled as ended', {
      sessionId: params.happierSessionId,
      silentForMs,
      turnId: state.activeTurnId,
      terminalOriginTurnInFlight: state.terminalOriginTurnInFlight,
    });
    staleTurnDemandActive = false;
    stopStaleTurnWake();
    state.providerAccepted = true;
    state.turnCompleted = true;
    if (completionWaiters.size > 0) {
      settleTurnCompletionWaiters();
    } else {
      resetCompletedTurnState();
    }
  }


  // Dialog probe. One timer walks the bounded backoff after turn settle or a native prompt hook.
  // The generation guard invalidates any probe whose async capture is
  // mid-flight when the tail is cancelled/restarted (next turn start, compaction start, dispose,
  // resolution) so a superseded episode can never re-arm or escalate.
  function clearTurnEndDialogProbe(): void {
    wake.cancel('dialog');
    turnEndDialogProbeEscalated = false;
    turnEndDialogProbeGeneration += 1;
  }

  async function captureObservedScreen(
    handle: TerminalHostHandle,
    isCurrent: () => boolean,
  ): Promise<ClaudeScreenState | null> {
    const markerBefore = observedModeMarker;
    const controlledBefore = tuiController?.isControlInFlight() || tuiController?.hasPendingRuntimeConfig();
    const publishModeObservation = params.ctx.agentRuntime.modes?.prepareObservation?.();
    const inputState = await params.ctx.agentRuntime.terminalHost.captureInputState(handle).catch(() => null);
    if (!isCurrent() || !inputState?.stable) return null;
    const screen = parseClaudeScreenState(inputState.currentInput, { cursor: inputState.cursor });
    // A capture can finish after the mode control has verified a newer screen.
    if (!controlledBefore && observedModeMarker === markerBefore) {
      await observeCapturedMode(screen, inputState.observedAt, publishModeObservation);
    }
    return screen;
  }

  function wakeForIdleModeObservation(): void {
    const handle = state.handle;
    if (!handle || !params.ctx.agentRuntime.modes?.prepareObservation) return;
    const isCurrent = () => state.handle === handle && !state.disposed
      && !isCanonicalTurnActive() && !hasPromptDeliveryDemand();
    if (!isCurrent() || wake.has('mode')) return;
    // Claude refreshes its statusline when Shift+Tab changes the idle composer.
    wake.schedule('mode', 0, () => {
      if (!isCurrent()) return;
      void captureObservedScreen(handle, isCurrent).catch((error: unknown) => {
        params.ctx.logger.debug('[ClaudeUnifiedTerminal] idle mode observation failed', { error });
      });
    });
  }

  async function probeVisibleDialogOnce(isCurrent: () => boolean = () => !state.disposed): Promise<boolean> {
    const handle = state.handle;
    if (!handle || !isCurrent()) return true;
    const screen = await captureObservedScreen(handle, () => state.handle === handle && isCurrent());
    if (!isCurrent() || state.handle !== handle) return true;
    if (!screen) return false;
    if (!hasClaudeUnifiedVisibleDialog(screen) && !resumeChoiceStartupHandler?.hasNativePrompt()
      && !resumeChoiceStartupHandler?.hasPendingUserAction()) return true;
    // Reuse the Lane 1 resolver as the probe — no second prober. Published / handled / awaiting-user
    // all count as resolved (the tail stops); an `unhandled` recognized dialog (latched or owned but
    // not published) keeps the bounded re-arm going.
    const result = await maybeHandleStartupResumeChoiceDialog(handle, screen);
    return result !== 'unhandled';
  }

  function scheduleTurnEndDialogProbeAt(index: number, generation: number, hasDemand: () => boolean): void {
    if (state.disposed || generation !== turnEndDialogProbeGeneration) return;
    const delays = dialogTurnEndProbeDelaysMs;
    if (index >= delays.length) return;
    const prevDelay = index === 0 ? 0 : Math.max(0, delays[index - 1] ?? 0);
    const thisDelay = Math.max(0, delays[index] ?? 0);
    const waitMs = Math.max(0, thisDelay - prevDelay);
    wake.schedule('dialog', waitMs, () => {
      void runTurnEndDialogProbe(index, generation, hasDemand).catch((error: unknown) => {
        params.ctx.logger.debug('[ClaudeUnifiedTerminal] turn-end dialog probe failed', { error });
      });
    });
  }

  async function runTurnEndDialogProbe(index: number, generation: number, hasDemand: () => boolean): Promise<void> {
    if (state.disposed || generation !== turnEndDialogProbeGeneration) return;
    let resolved = false;
    try {
      resolved = await probeVisibleDialogOnce(() => !state.disposed && generation === turnEndDialogProbeGeneration && hasDemand());
    } catch (error) {
      params.ctx.logger.debug('[ClaudeUnifiedTerminal] turn-end dialog probe shot failed', { error });
    }
    if (state.disposed || generation !== turnEndDialogProbeGeneration) return;
    if (resolved) {
      clearTurnEndDialogProbe();
      return;
    }
    if (index >= dialogTurnEndProbeDelaysMs.length - 1) {
      // Bounded: the re-arm tail is exhausted with a dialog still unresolved. Escalate ONCE so the
      // residual silent-hang is observable, then stop (no infinite polling).
      if (!turnEndDialogProbeEscalated) {
        turnEndDialogProbeEscalated = true;
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] turn-end idle dialog re-arm exhausted with a dialog still unresolved', {
          sessionId: params.happierSessionId,
          shots: dialogTurnEndProbeDelaysMs.length,
        });
      }
      return;
    }
    scheduleTurnEndDialogProbeAt(index + 1, generation, hasDemand);
  }

  function scheduleTurnEndDialogProbes(hasDemand: () => boolean = () => true): void {
    if (state.disposed) return;
    clearTurnEndDialogProbe();
    if (dialogTurnEndProbeDelaysMs.length === 0) return;
    scheduleTurnEndDialogProbeAt(0, turnEndDialogProbeGeneration, hasDemand);
  }

  const CONVERGENCE_KNOWN_CONFIG_OPTION_IDS = new Set(['reasoning_effort', 'effort', 'ultracode']);

  // Equal launch settings need no repeated control command, but only native observations
  // can make that equality an already-effective outcome.
  function resolveRuntimeConfigConvergenceTiming(
    update: Readonly<Record<string, unknown>>,
    providerModel?: AgentSessionProviderBinding['model'],
    desired?: ClaudeDesiredRuntimeConfig,
    canVerifyPermissionMode = true,
  ): 'before_next_prompt' | 'skipped_already_effective' | null {
    let sawRecognizedDirective = false;
    let awaitsNativeEvidence = false;
    const hasPendingControls = tuiController?.hasPendingRuntimeConfig() === true;
    const { modelId: observedModelId, effortLevel: observedEffort } = statuslineApplier.readRuntimeTruth();
    for (const key of Object.keys(update)) {
      const value = update[key];
      if (value === undefined) continue;
      if (key === 'workspaceWrites') {
        sawRecognizedDirective = true;
        if (value !== launchWorkspaceWrites) return null;
        continue;
      }
      if (key === 'modelId') {
        const requested = readClaudeRuntimeConfigModelUpdate(value, providerModel);
        if (requested === undefined) continue;
        sawRecognizedDirective = true;
        if (hasPendingControls) return null;
        if (requested === null) {
          // A resumed window can be on the last answer's model even without a launch flag.
          if (launchModelId !== null || (value === 'default' && requestedResumeProviderSessionId)) return null;
          awaitsNativeEvidence = true;
        } else if (requested !== (observedModelId ?? launchModelId)) {
          return null;
        } else if (observedModelId !== requested) {
          awaitsNativeEvidence = true;
        }
        continue;
      }
      if (key === 'fallbackModel') {
        sawRecognizedDirective = true;
        const requested = readClaudeRuntimeConfigModelUpdate(value, providerModel);
        if (requested === undefined || requested !== launchFallbackModelId) return null;
        awaitsNativeEvidence = true;
        continue;
      }
      if (key === 'permissionMode') {
        if (value === null) continue;
        // The native screen decides wherever it can be read. Without live controls the launch mode is
        // all there is, and repeating it must not hold the prompt back.
        const requested = readNonEmptyString(value);
        if (canVerifyPermissionMode || requested === null) return null;
        sawRecognizedDirective = true;
        if (mapToClaudePermissionMode(requested) !== mapToClaudePermissionMode(launchPermissionMode)) return null;
        continue;
      }
      if (key === 'configOption') {
        if (value === null) continue;
        if (typeof value !== 'object' || Array.isArray(value)) return null;
        const optionId = readNonEmptyString((value as Record<string, unknown>).id);
        if (optionId === null || !CONVERGENCE_KNOWN_CONFIG_OPTION_IDS.has(optionId)) return null;
        continue;
      }
      if (key === 'modeId') {
        if (value === null) continue;
        // The unified terminal cannot honor session-mode changes at all; never claim convergence.
        return null;
      }
      if (key === 'providerBinding') continue;
      // Unknown directive: never claim convergence for something we do not understand.
      return null;
    }
    const effort = desired?.reasoningEffort ?? readEffortFromRuntimeConfigUpdate(update);
    const ultracode = desired?.ultracode ?? readUltracodeFromRuntimeConfigUpdate(update);
    if (effort !== undefined) {
      sawRecognizedDirective = true;
      if (hasPendingControls) return null;
      // Ultracode hides the regular selection. Preserve that selection for the next off toggle,
      // but never treat an unobserved launch effort as verified native application.
      const effectiveEffort = ultracode === true && observedEffort?.toLowerCase() === 'ultracode'
        ? launchEffort : observedEffort;
      if (effort === null) {
        if (effectiveEffort !== null) return null;
        awaitsNativeEvidence = true;
      } else if (effectiveEffort === null || effort.toLowerCase() !== effectiveEffort.toLowerCase()) {
        return null;
      } else if (observedEffort === null
        || (ultracode !== true && effort.toLowerCase() !== observedEffort.toLowerCase())) {
        awaitsNativeEvidence = true;
      }
    }
    if (ultracode !== undefined) {
      sawRecognizedDirective = true;
      if (hasPendingControls) return null;
      const effectiveUltracode = observedEffort === null
        ? launchUltracode : observedEffort.toLowerCase() === 'ultracode';
      if (ultracode !== effectiveUltracode) return null;
      if (observedEffort === null) awaitsNativeEvidence = true;
    }
    if (update.configOption != null && effort === undefined && ultracode === undefined) {
      // A config option was addressed but carried no comparable value (e.g. malformed payload).
      return null;
    }
    return sawRecognizedDirective
      ? awaitsNativeEvidence ? 'before_next_prompt' : 'skipped_already_effective'
      : null;
  }

  /**
   * Runs before `arbiter.enqueue`, the only way a prompt reaches the terminal writer.
   * A failure here therefore proves that none of this prompt was typed.
   */
  async function observeReadinessBeforeEnqueue(meta?: ClaudeUnifiedPromptDeliveryMeta): Promise<void> {
    pendingTerminalHostStartupFailurePromptMeta = meta ?? null;
    try {
      assertExplicitResumeIdentityDidNotFail();
      await providerTranscriptPublisher.recoverSourceFollow();
      await observeCurrentReadiness();
    } catch (error) {
      const identity = buildPromptDeliveryIdentityFromMeta(meta ?? null, { deliveryBlockedReason: undefined });
      if (identity) {
        onPromptDeliveryOutcomeHandler?.({ type: 'rejected_before_write', ...identity,
          reason: error instanceof Error ? error.message : String(error), error });
      }
      throw error;
    } finally {
      pendingTerminalHostStartupFailurePromptMeta = null;
    }
  }

  async function runInFlightSteerPrompt(
    prompt: string,
    meta?: ClaudeUnifiedPromptDeliveryMeta,
  ): Promise<ClaudeRuntimePromptSubmissionOutcome> {
    function deferSteer(reason: string): ClaudeRuntimePromptSubmissionOutcome {
      return { kind: 'rejected_before_effect', code: 'native_steer_requires_turn_admission', reason };
    }

    const text = readPromptText(prompt) ?? '';
    if (!text && !meta?.terminalImages?.length) return { kind: 'custody_observed' };
    if (state.disposed) {
      return deferSteer('runtime_disposed');
    }
    if (isNonSteerablePromptPayload(text)) {
      // Context-mutating special commands keep the deferred path and drain at turn end as
      // normal new-turn prompts. Other native Claude slash commands are accepted by the TUI's
      // own pending queue and sequenced at its safe boundary.
      params.ctx.logger.info('[ClaudeUnifiedTerminal] steer window vetoed', {
        sessionId: params.happierSessionId,
        decision: 'vetoed',
        reason: 'non_steerable_special_command',
      });
      return deferSteer('non_steerable_special_command');
    }
    await observeReadinessBeforeEnqueue(meta);
    if (lastReadinessKind !== 'writable' && lastReadinessKind !== 'writable_steer') {
      return deferSteer(lastSteerVetoReason ?? 'screen_not_steerable');
    }
    state.promptNonce += 1;
    const input = createClaudeUnifiedPromptInput({
      text,
      images: meta?.terminalImages,
      sessionId: params.happierSessionId,
      nonce: state.promptNonce,
      isSteer: true,
      localId: meta?.localId ?? null,
      localIds: meta?.localIds ?? [],
      userMessageSeq: meta?.userMessageSeq ?? null,
      userMessageSeqs: meta?.userMessageSeqs ?? [],
    });
    const deliveryTerminal = waitForPromptDeliveryTerminal(input);
    try {
      arbiter.enqueue(input);
      if (!handlePendingRuntimeConfigDeliveryBlockerBeforeDrain()) {
        await arbiter.drain();
        ensureReadinessWake();
      }
      await deliveryTerminal.promise;
      return { kind: 'custody_observed' };
    } catch (error) {
      deliveryTerminal.cancel();
      throw error;
    }
  }

  async function prepareManagedTerminal(): Promise<TerminalHostHandle> {
    // The foreground barrier precedes the existing host owner's pending-input
    // pump. Both startup and presentation preparation use this same lifecycle.
    nativeResumeTurnBarrier?.beginBeforeProviderRun();
    const handle = await ensureHost();
    await bindKnownProviderSessionTranscript();
    await observeCurrentReadiness();
    nativeResumeTurnBarrier?.observeStartupReady();
    return handle;
  }

  const nativeRuntime: ClaudeUnifiedTerminalNativeRuntime = {
    async refreshSkills() {
      return { kind: 'restart_required' as const, reason: 'launch_path_unsupported' as const };
    },
    async prepareTerminalPresentation() {
      return { kind: 'managed_terminal', handle: await prepareManagedTerminal() };
    },
    promptCustody: 'unified_terminal',
    publishInitialSteerStatus() {
      steerCapabilityPublisher.publish({ available: false, reason: 'unsafe_window' });
    },
    retirePendingInputs(localIds, turnId) {
      const retired = arbiter.retirePendingInputs(localIds);
      for (const input of retired) settlePromptDeliveryTerminal(input);
      if (retired.length > 0 && state.activeTurnId === turnId
        && !state.providerAccepted && !state.terminalOriginTurnInFlight) {
        state.dispatchAttemptInFlight = false;
        state.activeTurnId = null;
        state.activePromptText = null;
        resolveTurnCompletionWaiters();
      }
    },
    subscribeCanonicalAgentSessionEvents: runtimeActivityPublisher.subscribe,
    subscribeEffectiveModel(listener) {
      effectiveModelListeners.add(listener);
      return () => effectiveModelListeners.delete(listener);
    },
    subscribeUsageObservation(listener) {
      usageObservationListeners.add(listener);
      return () => usageObservationListeners.delete(listener);
    },
    beginProviderTurn(turnId) {
      requestedManualCompactionId = null;
      turnTasks = null;
      acceptedPromptEvidence = null;
      publishedAssistantReply = null;
      pendingStopReply = null;
      publishProviderTaskInventory('new-turn');
      state.promptNonce += 1;
      state.activeTurnId = readPromptText(turnId);
      state.activePromptText = null;
      state.dispatchAttemptInFlight = true;
      state.lastTurnFailure = null;
      state.providerAccepted = false;
      state.turnCompleted = false;
      lastTurnProgressPublishedAtMs = null;
    },
    async startProviderSession() {
      const handle = await prepareManagedTerminal();
      return {
        sessionId: handle.sessionName,
        hostKind: handle.kind,
        hostSessionName: handle.sessionName,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
      };
    },
    async compact(request, options) {
      if (request.trigger !== 'manual') return { status: 'unsupported', retryable: false,
        diagnostic: { code: 'unsupported', severity: 'info', message: 'Claude manages native idle compaction.' } };
      if (state.disposed || options?.signal?.aborted) return { status: 'unavailable', retryable: false,
        diagnostic: { code: 'unavailable', severity: 'warning', message: 'The native Claude command is unavailable.' } };
      if (requestedManualCompactionId) return { status: 'rejected', retryable: true,
        diagnostic: { code: 'compaction_in_progress', severity: 'info', message: 'A manual compaction is already pending.' } };
      requestedManualCompactionId = request.compactionId;
      try {
        await injectTurnNeutralControlCommand(`/compact${request.instructions ? ` ${request.instructions}` : ''}`);
        return { status: 'admitted' };
      } catch (error) {
        requestedManualCompactionId = null;
        return { status: 'unavailable', retryable: false,
          diagnostic: { code: 'unavailable', severity: 'warning', message: error instanceof Error ? error.message : 'The native Claude command failed.' } };
      }
    },
    async sendProviderTurnPrompt(prompt: string, meta?: ClaudeUnifiedPromptDeliveryMeta) {
      if (!state.activeTurnId && !state.dispatchAttemptInFlight) nativeRuntime.beginProviderTurn();
      try {
        await observeReadinessBeforeEnqueue(meta);
      } catch (error) {
        state.dispatchAttemptInFlight = false;
        throw error;
      }
      const input = createClaudeUnifiedPromptInput({
        text: prompt,
        images: meta?.terminalImages,
        sessionId: params.happierSessionId,
        nonce: state.promptNonce,
        isSteer: false,
        localId: meta?.localId ?? null,
        localIds: meta?.localIds ?? [],
        userMessageSeq: meta?.userMessageSeq ?? null,
        userMessageSeqs: meta?.userMessageSeqs ?? [],
      });
      arbiter.enqueue(input);
      if (handlePendingRuntimeConfigDeliveryBlockerBeforeDrain()) {
        return { kind: 'custody_observed' };
      }
      await arbiter.drain();
      ensureReadinessWake();
      return { kind: 'custody_observed' };
    },
    setGoal: (objective, options) => goalRuntime.setGoal(objective, options),
    clearGoal: () => goalRuntime.clearGoal(),
    steerProviderTurn: runInFlightSteerPrompt,
    // Host in-flight steer hooks (consumed by the session loop's InFlightSteerController):
    // a prompt delivered while a turn is running is steered into the live TUI when the
    // screen is provably safe; any veto throws so the host falls back to the bounded
    // pending queue and drains at turn end per policy.
    supportsInFlightSteer() {
      return true;
    },
    isTurnInFlight() {
      return !state.disposed && (state.turnInFlight || state.terminalOriginTurnInFlight);
    },
    canSteerPrompt() {
      return !state.disposed
        && readProviderInputReadinessBlocker() === null
        && explicitResumeIdentityFailure === null
        && (state.turnInFlight || state.terminalOriginTurnInFlight);
    },
    canInterruptForPendingInput() {
      return nativeResumeTurnBarrier?.isProvisional() !== true;
    },
    async steerPrompt(prompt: string, options?: ClaudeUnifiedPromptDeliveryMeta) {
      const outcome = await runInFlightSteerPrompt(prompt, options);
      if (outcome.kind === 'rejected_before_effect') {
        throw new Error(`claude_unified_steer_vetoed: ${outcome.reason}`);
      }
    },
    setOnPromptAcceptedByProvider(handler) {
      onPromptAcceptedByProviderHandler = handler;
    },
    setOnPromptTerminallyRejectedBeforeProvider(handler) {
      onPromptTerminallyRejectedBeforeProviderHandler = handler;
    },
    setOnPromptDeliveryOutcome(handler) {
      onPromptDeliveryOutcomeHandler = handler;
    },
    setOnPromptDeliveryBlockerCleared(handler) {
      onPromptDeliveryBlockerClearedHandler = handler;
    },
    setOnUndeliverablePrompts(handler) {
      onUndeliverablePromptsHandler = handler;
    },
    notifyPromptQueuedDuringTurn() {
      if (state.disposed) return;
      if (!state.turnInFlight && !state.terminalOriginTurnInFlight) return;
      staleTurnDemandActive = true;
      if (lastProviderActivityAtMs === null) lastProviderActivityAtMs = Date.now();
      ensureStaleTurnWake();
    },
    async clearTerminalComposer(request): Promise<ClaudeSessionTerminalComposerClearResult> {
      const sessionId = request?.sessionId ?? params.happierSessionId;
      if (!isTuiRuntimeControlFeatureEnabled()) {
        return {
          ok: false,
          status: 'unsupported',
          sessionId,
          error: 'tui_runtime_control_unavailable',
        };
      }
      if (
        request?.expectedStateAtMs !== undefined
        && request.expectedStateAtMs !== steerCapabilityPublisher.readStateUpdatedAtMs()
      ) {
        return {
          ok: false,
          status: 'stale_state',
          sessionId,
          error: 'stale_terminal_input_state',
        };
      }
      const handle = state.handle;
      if (state.disposed || !handle) {
        return {
          ok: false,
          status: 'no_live_terminal',
          sessionId,
          error: 'no_live_terminal',
        };
      }
      const port = await params.ctx.agentRuntime.terminalHost.controlPort(handle).catch((error: unknown) => {
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] terminal composer clear control port unavailable', { error });
        return null;
      });
      if (!port) {
        return {
          ok: false,
          status: 'no_live_terminal',
          sessionId,
          error: 'no_terminal_control_port',
        };
      }

      const result = mapComposerClearResult(sessionId, await clearUserAuthorizedClaudeComposerDraft({
        port,
        wait: waitMs,
        settleMs: params.tuiControl?.timings?.commandSettleMs,
      }));
      if (!result.ok) return result;

      resetUserDraftStarvation();
      lastReadinessKind = state.turnInFlight || state.terminalOriginTurnInFlight ? 'writable_steer' : 'writable';
      lastSteerVetoReason = null;
      steerCapabilityPublisher.publish({ available: true, reason: null });
      arbiter.notifyTerminalComposerCleared(createClaudeUnifiedWritableReadiness(handle, isCanonicalTurnActive() ? state.activeTurnId : null));
      await arbiter.drain();
      ensureReadinessWake();
      return result;
    },
    async connectedServiceApplicationSettled(): Promise<void> {
      if (state.disposed) return;
      const handle = state.handle;
      if (handle) {
        try {
          if (tuiController) await tuiController.whenControlIdle();
          await releaseUsageLimitDialog(handle);
        } catch (error) {
          params.ctx.logger.warn('[ClaudeUnifiedTerminal] usage-limit dialog release after connected-service application failed', { error });
        }
      }
      if (state.disposed) return;
      pendingProviderUnavailableDeliveryBlocker = false;
      resetUserDraftStarvation();
      ensureReadinessWake();
      notifyPromptDeliveryBlockerCleared('provider_unavailable_before_acceptance');
    },
    async interruptPendingInputAndRun(request) {
      const sessionId = request.sessionId ?? params.happierSessionId;
      const base = { sessionId, localId: request.localId } as const;
      const handle = state.handle;
      if (state.disposed || !handle) {
        return { ok: false as const, status: 'no_live_terminal' as const, ...base, error: 'no_live_terminal' };
      }
      if (!isClaudeUnifiedPendingInputInterruptAndRunEnabled(params.ctx.agentRuntime.terminalHost, handle)) {
        return { ok: false as const, status: 'unsupported' as const, ...base, error: 'host_not_verified' };
      }
      if (
        request.expectedStateAtMs !== undefined
        && request.expectedStateAtMs !== steerCapabilityPublisher.readPendingInputInterruptAndRunStateAtMs()
      ) {
        return { ok: false as const, status: 'stale_state' as const, ...base, error: 'stale_terminal_input_state' };
      }
      if (arbiter.readPendingInputInterruptAndRunLocalId() !== request.localId) {
        return { ok: false as const, status: 'stale_state' as const, ...base, error: 'not_current_custody_head' };
      }
      const inputState = await params.ctx.agentRuntime.terminalHost.captureInputState(handle).catch(() => null);
      if (!inputState) {
        return { ok: false as const, status: 'capture_unavailable' as const, ...base };
      }
      const screen = parseClaudeScreenState(inputState.currentInput, { cursor: inputState.cursor });
      if (
        !screen.queuedMessageBannerVisible
        || resolveClaudeScreenInFlightSteerVeto(screen) !== null
      ) {
        return { ok: false as const, status: 'not_safe' as const, ...base };
      }
      if (!arbiter.claimPendingInputInterruptAndRun(request.localId)) {
        return { ok: false as const, status: 'stale_state' as const, ...base, error: 'custody_claim_lost' };
      }
      try {
        await params.ctx.agentRuntime.terminalHost.interruptTurn(handle);
        return { ok: true as const, status: 'interrupted' as const, ...base };
      } catch (error) {
        return {
          ok: false as const,
          status: 'interrupt_failed' as const,
          ...base,
          error: error instanceof Error ? error.message : 'interrupt_failed',
        };
      }
    },
    async applyConfigDeltaInFlight(delta): Promise<ClaudeUnifiedInFlightConfigApplyOutcome> {
      const controller = await ensureTuiController();
      if (!controller) {
        // Gate off / no control port: the message keeps the legacy queue path so the mode
        // change applies when the queue drains at turn end.
        return { status: 'unsupported', reason: 'tui_runtime_control_unavailable' };
      }
      const outcome = await controller.applyPermissionModeInFlight({
        permissionMode: delta.permissionMode,
        agentModeId: launchAgentModeId,
      });
      await controller.whenControlIdle();
      await publishRuntimeConfigOutcome(outcome);
      if (outcome.status === 'applied' && outcome.promptMayProceed) {
        observedModeMarker = controller.getLastVerifiedRuntimeConfig().modeMarker;
        launchPermissionMode = delta.permissionMode;
        return { status: 'applied' };
      }
      const detail = outcome.timing !== undefined ? `${outcome.status}:${outcome.timing}` : outcome.status;
      return { status: 'failed', reason: `in_flight_mode_apply_${detail}` };
    },
    async waitForProviderTurnCompletion() {
      const failure = readTurnCompletionFailure();
      if (failure) throw failure;
      if (state.turnCompleted) {
        resetCompletedTurnState();
        return;
      }
      if (!state.turnInFlight && !state.providerAccepted && !state.dispatchAttemptInFlight) {
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const waiter = Object.freeze({
          resolve,
          reject,
        });
        completionWaiters.add(waiter);
        settleTurnCompletionWaiters();
      });
    },
    subscribeProviderEvents(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    async respondToProviderPermission(requestId, approved) {
      return respondToClaudePermission({
        ctx: params.ctx,
        provider: CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID,
        requestId,
        approved,
      });
    },
    async cancelProviderTurn(expectedTurnId, reason = 'user') {
      if (expectedTurnId !== undefined && state.activeTurnId !== expectedTurnId) return false;
      nativeResumeTurnBarrier?.observeTerminal();
      clearTaskNotificationReaction();
      stopReadinessWake();
      staleTurnDemandActive = false;
      stopStaleTurnWake();
      const handle = state.handle;
      const interrupt = { turnId: state.activeTurnId, reason };
      const interruptedPrompt = state.activePromptText;
      terminalInterrupt = interrupt;
      try {
        if (handle) {
          const terminalHost = params.ctx.agentRuntime.terminalHost;
          await terminalHost.interruptTurn(handle);
          if (state.activeTurnId === interrupt.turnId && interruptedPrompt !== null && isCompactPromptText(interruptedPrompt)) {
            // An interrupted manual compaction emits no PostCompact hook.
            requestedManualCompactionId = null;
            arbiter.observeCompaction({ phase: 'completed' });
            ownInjectedTextLog.relinquish(interruptedPrompt);
            // Accepted glitch: a byte-identical command retyped after Stop can also be cleared.
            interruptedCompaction = { handle, prompt: interruptedPrompt };
          }
        }
        if (providerActivityLedger.clearScheduledWake()) await publishProviderTaskInventory('scheduled-wake-interrupted');
        if (state.activeTurnId !== interrupt.turnId) return true;
        publishActiveTurnCancelled(Date.now(), reason);
      } finally {
        if (terminalInterrupt === interrupt) terminalInterrupt = null;
      }
      turnTasks = null;
      acceptedPromptEvidence = null;
      state.turnInFlight = false;
      state.activeTurnId = null;
      state.activePromptText = null;
      state.dispatchAttemptInFlight = false;
      state.providerAccepted = false;
      state.turnCompleted = false;
      state.lastTurnFailure = null;
      state.terminalOriginTurnInFlight = false;
      lastTurnProgressPublishedAtMs = null;
      rejectTurnCompletionWaiters(new Error('Claude unified terminal turn was cancelled'));
      settleAllPromptDeliveryTerminalWaiters(new Error('Claude unified terminal turn was cancelled'));
      return true;
    },
    readProviderIdentity() {
      return { sessionId: state.providerSessionId };
    },
    async updateProviderConfiguration(configurationUpdate) {
      if (configurationUpdate.modeId === 'acceptEdits') {
        // The saved label is display-only. Apply any independent configuration in the update.
        const { modeId: _observedModeId, ...otherUpdates } = configurationUpdate;
        if (Object.keys(otherUpdates).length === 0) return;
        configurationUpdate = otherUpdates;
      }
      const update = configurationUpdate.modeId === null
        ? { ...configurationUpdate, modeId: 'default' }
        : configurationUpdate;
      const workspaceWritesUpdate = RoleWorkspaceWritesV1Schema.safeParse(update.workspaceWrites);
      if (workspaceWritesUpdate.success
        && workspaceWritesUpdate.data !== launchWorkspaceWrites) {
        if (state.handle) return rememberRuntimeConfigUpdateOutcome(Object.freeze({
          status: 'requires_restart', reason: 'role_policy_restart_required',
        } as const), 'runtime_config_blocked');
        launchWorkspaceWrites = workspaceWritesUpdate.data;
      }
      const nextProviderModel = update.providerBinding === undefined
        ? undefined
        : update.providerBinding.model;
      const effectiveProviderModel = nextProviderModel ?? currentProviderModel;
      const commitProviderModelIfApplied = <Outcome extends ClaudeProviderConfigurationOutcome | void>(
        outcome: Outcome,
      ): Outcome => {
        if (nextProviderModel && isRuntimeConfigUpdateOutcomeApplied(outcome)) {
          currentProviderModel = nextProviderModel;
        }
        return outcome;
      };
      const promptDependentUpdate = isRuntimeConfigUpdatePromptDependent(update);
      if (state.handle) {
        // Resolve dependent effort/ultracode controls once for both convergence and application.
        // Workspace policy was admitted above and has no live TUI directive.
        const { workspaceWrites: _workspaceWrites, ...tuiUpdate } = update;
        const resolution = mapRuntimeConfigUpdateToDesired(tuiUpdate, {
          launchPermissionMode,
          launchAgentModeId,
          effectiveModelId: statuslineApplier.readRuntimeTruth().modelId ?? launchModelId,
          ...(effectiveProviderModel ? { providerModel: effectiveProviderModel } : {}),
          supportsEffort: params.supportsEffort !== false,
          selectedEffort: launchEffort,
          selectedUltracode: launchUltracode,
        });
        // Matching settings need no repeated TUI control. Launch-only equality remains
        // deferred; verified native equality can report already effective.
        const convergedTiming = resolveRuntimeConfigConvergenceTiming(
          update, effectiveProviderModel, resolution.kind === 'desired' ? resolution.desired : undefined,
          readNonEmptyString(update.permissionMode) === null || await ensureTuiController() !== null,
        );
        if (convergedTiming) {
          return commitProviderModelIfApplied(rememberRuntimeConfigUpdateOutcome(
            Object.freeze({ status: 'applied', timing: convergedTiming } as const),
            promptDependentUpdate ? null : undefined,
          ));
        }
        // Live TUI runtime control (feature-gated): route the update through the verified
        // controller (`/model`, `/effort`, ShiftTab mode cycling). Deferred timings keep the
        // override pending on the synchronizer; outcome events ride the runtime-config-outcome
        // session-event contract.
        const controller = await ensureTuiController();
        if (controller) {
          if (resolution.kind === 'desired') {
            const outcome = await controller.applyDesiredRuntimeConfig({
              desired: resolution.desired,
              reason: 'out_of_band',
            });
            rememberRuntimeConfigModeChange(outcome);
            await controller.whenControlIdle();
            await publishRuntimeConfigOutcome(outcome);
            const mapped = mapApplyOutcomeToUpdateOutcome(outcome);
            if (mapped.status === 'applied') {
              // Accepted deferrals retain the selection too: a following ultracode toggle must
              // not replace pending effort with the older launch value. Observed truth stays separate.
              if (resolution.desired.reasoningEffort !== undefined) launchEffort = resolution.desired.reasoningEffort;
              if (resolution.desired.ultracode !== undefined) launchUltracode = resolution.desired.ultracode;
            }
            if (mapped.status === 'applied' && !isDeferredTiming(mapped.timing)) {
              // Fold the now-effective values into the launch-effective baseline so the
              // convergence check and a future respawn reflect the applied config.
              if (resolution.desired.model !== undefined) launchModelId = resolution.desired.model;
            }
            return commitProviderModelIfApplied(Object.freeze(mapped));
          }
          return rememberRuntimeConfigUpdateOutcome(Object.freeze({
            status: 'requires_interactive_control',
            reason: resolution.reason,
          } as const), promptDependentUpdate ? 'runtime_config_blocked' : undefined);
        }
        // Gate off / no control port: model/effort/fallback stay launch-time only, so this
        // override cannot take effect now. A non-applied outcome (gap 27) keeps the override
        // pending on the host instead of marking it swallowed-but-applied.
        if (readNonEmptyString(update.permissionMode) !== null) {
          return rememberRuntimeConfigUpdateOutcome(Object.freeze({
            status: 'requires_restart',
            reason: 'tui_runtime_control_unavailable',
          } as const), 'runtime_config_blocked');
        }
        return rememberRuntimeConfigUpdateOutcome(Object.freeze({
          status: 'requires_interactive_control',
          reason: 'claude_unified_terminal_running',
        } as const), promptDependentUpdate ? 'runtime_config_blocked' : undefined);
      }
      const configOptionId = update.configOption && typeof update.configOption === 'object'
        ? readNonEmptyString((update.configOption as Readonly<Record<string, unknown>>).id)
        : null;
      if (
        params.supportsEffort === false
        && (configOptionId === 'reasoning_effort' || configOptionId === 'effort' || configOptionId === 'ultracode')
      ) {
        return rememberRuntimeConfigUpdateOutcome(Object.freeze({
          status: 'unsupported',
          reason: 'effort_unsupported_by_installed_cli',
        } as const), promptDependentUpdate ? 'runtime_config_blocked' : undefined);
      }
      const modelId = readClaudeRuntimeConfigModelUpdate(update.modelId, effectiveProviderModel);
      if (modelId !== undefined) {
        const resetToDefault = !effectiveProviderModel && update.modelId === 'default';
        launchModelId = resetToDefault && requestedResumeProviderSessionId
          ? await resolveClaudeOwnModelDefault({
            directory: params.directory, launchEnv: params.launchEnv, settingSources: params.settingSources,
          })
          : modelId;
      }
      const fallbackModel = readClaudeRuntimeConfigModelUpdate(update.fallbackModel, effectiveProviderModel);
      if (fallbackModel !== undefined) {
        launchFallbackModelId = fallbackModel;
      }
      const effort = readEffortFromRuntimeConfigUpdate(update);
      if (effort) {
        launchEffort = effort;
      } else if (effort === null) {
        launchEffort = null;
      }
      const ultracode = readUltracodeFromRuntimeConfigUpdate(update);
      if (ultracode !== undefined) {
        launchUltracode = ultracode;
      }
      const permissionMode = readNonEmptyString(update.permissionMode);
      if (permissionMode) {
        launchPermissionMode = permissionMode;
      }
      const modeId = readNonEmptyString(update.modeId);
      if (modeId) {
        launchAgentModeId = readClaudeSessionPermissionModeOverride(modeId) === null ? null : modeId;
      }
      // Captured into the next launch args; it will take effect before the next prompt.
      return commitProviderModelIfApplied(rememberRuntimeConfigUpdateOutcome(
        Object.freeze({ status: 'applied', timing: 'before_next_prompt' } as const),
        promptDependentUpdate ? null : undefined,
      ));
    },
    async disposeProviderSession(reason) {
      if (providerActivityLedger.hasActiveProviderTasks() || providerActivityLedger.getSnapshot().scheduledWake) {
        reconcileProviderActivityAfterHostLoss();
      }
      state.disposed = true;
      disposeReason = reason;
      const exitSubscription = terminalExitSubscription;
      terminalExitSubscription = null;
      pendingNativeStarts.length = 0;
      usageObservationListeners.clear();
      wake.cancel('mode');
      stopReadinessWake();
      clearQueuedBannerCustodyTimers();
      clearTurnEndDialogProbe();
      staleTurnDemandActive = false;
      stopStaleTurnWake();
      steerCapabilityPublisher.dispose();
      arbiter.dispose();
      settleAllPromptDeliveryTerminalWaiters();
      runtimeConfigOutcomeEmitter.dispose();
      if (tuiController) {
        await tuiController.dispose().catch(() => undefined);
        tuiController = null;
        tuiControllerPromise = null;
      }
      await resumeChoiceStartupHandler?.dispose();
      resumeChoiceStartupHandler = null;
      resumeChoiceControlPortPromise = null;
      const handle = state.handle;
      state.handle = null;
      let terminalHostDisposeError: unknown;
      let cleanupError: unknown;
      const recordCleanupError = (error: unknown, message: string): void => {
        if (cleanupError === undefined) cleanupError = error;
        params.ctx.logger.warn(message, { error });
      };
      try { await exitSubscription?.dispose(); }
      catch (error) { recordCleanupError(error, '[ClaudeUnifiedTerminal] terminal exit subscription cleanup failed'); }
      try {
        if (handle) {
          await params.ctx.agentRuntime.terminalHost.dispose(handle, resolveClaudeTerminalHostDisposeIntent(reason));
        }
      } catch (error) {
        terminalHostDisposeError = error;
        // The terminal still runs; the next Stop closes this same one.
        state.handle = handle;
        params.ctx.logger.warn('[ClaudeUnifiedTerminal] terminal host dispose failed', { error });
      } finally {
        try {
          await startupInstructionsFile?.cleanup();
        } catch (error) {
          recordCleanupError(error, '[ClaudeUnifiedTerminal] startup instructions cleanup failed');
        }
        try {
          await mcpConfigForSpawn?.cleanup();
        } catch (error) {
          recordCleanupError(error, '[ClaudeUnifiedTerminal] native MCP configuration cleanup failed');
        } finally {
          mcpConfigForSpawn = undefined;
        }
        try {
          await launchArgsForSpawn?.cleanup();
        } catch (error) {
          recordCleanupError(error, '[ClaudeUnifiedTerminal] launch settings cleanup failed');
        } finally {
          launchArgsForSpawn = undefined;
        }
        try {
          try {
            await providerTranscriptPublisher.dispose();
          } catch (error) {
            recordCleanupError(error, '[ClaudeUnifiedTerminal] provider transcript cleanup failed');
          }
          // The provider-transcript drain above feeds the workflow source's last rows through
          // onObserveRow; flush any pending durable writes, then stop scheduling + drop the CWF4
          // registration.
          //
          // Workflow runs, their agents and their `Task` children all live INSIDE this query, so this
          // teardown is the observation that they are over — resolve them before the drain, or they
          // stay painted live until some later process's reconcile grace expires. Happier execution
          // runs are untouched: they own their own backend and genuinely outlive this process.
          try {
            workflowRuntime.finalizeInterruptedActivityOnShutdown();
          } catch (error) {
            recordCleanupError(error, '[ClaudeUnifiedTerminal] workflow activity shutdown resolution failed');
          }
          try {
            await workflowRuntime.flush();
          } catch (error) {
            recordCleanupError(error, '[ClaudeUnifiedTerminal] workflow activity flush failed');
          } finally {
            workflowRuntime.dispose();
          }
          try {
            if (hookPluginDir) {
              await params.ctx.agentRuntime.sessionHooks.disposePluginDir(hookPluginDir);
            }
          } catch (error) {
            recordCleanupError(error, '[ClaudeUnifiedTerminal] hook plugin cleanup failed');
          }
          try {
            await sessionHookServer?.dispose();
          } catch (error) {
            recordCleanupError(error, '[ClaudeUnifiedTerminal] hook server cleanup failed');
          }
        } finally {
          sessionHookServer = null;
          hookPluginDir = null;
          sessionStartObservedForReadiness = false;
          nativeResumeTurnBarrier?.dispose();
          pendingTaskNotificationReaction = null;
          taskCauses.dispose();
          state.providerSessionId = null;
          state.activeTurnId = null;
          state.activePromptText = null;
          state.dispatchAttemptInFlight = false;
          state.providerAccepted = false;
          state.turnCompleted = false;
          state.turnInFlight = false;
          state.terminalOriginTurnInFlight = false;
          state.lastTurnFailure = null;
          publishedAssistantReply = null;
          pendingStopReply = null;
          turnTasks = null;
          acceptedPromptEvidence = null;
          publishProviderTaskInventory('runtime-dispose');
          lastTurnProgressPublishedAtMs = null;
          recentPrimaryProviderUnavailableForPromptDelivery = null;
          publishedLifecycleStartTurnIds.clear();
          publishedTerminalLifecycleTurnIds.clear();
          publishedFailureTurnIds.clear();
          rejectTurnCompletionWaiters(new Error('Claude unified terminal runtime was disposed'));
          handlers.clear();
        }
      }
      if (terminalHostDisposeError) throw terminalHostDisposeError;
      if (cleanupError) throw cleanupError;
    },
    runtimeAuthIdentity,
    observeSourceTranscript: providerTranscriptPublisher.observeSourceTranscript,
    async confirmProviderAcceptance(evidence) {
      return await arbiter.confirmProviderAcceptance(evidence);
    },
    async observeTerminalLifecycle(observation) {
      if (observation.agentId !== CLAUDE_UNIFIED_TERMINAL_PROVIDER_ID) return;
      recordProviderActivity();
      if (observation.type === 'prompt_submitted') {
        const currentEvidence = acceptedPromptEvidence?.turnId === state.activeTurnId ? acceptedPromptEvidence : null;
        if (observation.source === 'transcript' && observation.acceptanceEvidenceId && currentEvidence?.ids.has(observation.acceptanceEvidenceId)) {
          rememberAcceptedNativePrompt(observation.acceptanceEvidenceId, true);
        }
        const queuedCommandEvidence = observation.providerEvidence === 'queued_command';
        const providerAcceptanceEvidence: ClaudeUnifiedProviderAcceptanceEvidence = {
          source: observation.source === 'hook' ? 'prompt_submit' : 'transcript',
          ...(observation.acceptanceEvidenceId ? { acceptanceEvidenceId: observation.acceptanceEvidenceId } : {}),
          ...(observation.promptText ? { promptText: observation.promptText } : {}),
          ...(observation.turnId ? { agentTurnId: observation.turnId } : {}),
        };
        const acceptedQueuedPrompt = await nativeRuntime.confirmProviderAcceptance(providerAcceptanceEvidence);
        if (acceptedQueuedPrompt) {
          nativeResumeTurnBarrier?.observeTerminal();
          if (observation.source === 'transcript' && observation.turnId) {
            await markHostPromptEchoConsumed(observation.turnId);
          }
          // FIFO multi-steer: once the head prompt is accepted, re-evaluate the screen so
          // the next queued prompt (e.g. a second steer) can take its safe window.
          if (arbiter.snapshot().queuedCount > 0) {
            await observeCurrentReadiness();
            await arbiter.drain();
            ensureReadinessWake();
          }
          return;
        }
        if (
          observation.promptText
          && (arbiter.hasPendingProviderPrompt(observation.promptText)
            || (state.dispatchAttemptInFlight && ownInjectedTextLog.matches(observation.promptText)))
        ) {
          if (observation.source === 'transcript' && observation.turnId) {
            await markHostPromptEchoConsumed(observation.turnId);
          }
          nativeResumeTurnBarrier?.observeTerminal();
          rememberRecentProviderPromptSubmission(providerAcceptanceEvidence);
          return;
        }
        if (nativeResumeTurnBarrier?.observePromptStart() === true || queuedCommandEvidence) return;
        if (state.turnCompleted) resetCompletedTurnState();
        if (!state.turnInFlight && !state.terminalOriginTurnInFlight) await runtimeAuthIdentity.captureRequest();
        const runningTurnId = state.activeTurnId;
        // A message of the App that only arrives now can be another person's.
        recordTerminalOriginTurnStarted(observation.promptText,
          pendingTaskNotificationReaction !== null && !unechoedTextLog.matches(observation.promptText));
        if (state.activeTurnId && state.activeTurnId !== runningTurnId) {
          openedByPrompt = { turnId: state.activeTurnId, promptId: observation.acceptanceEvidenceId };
        }
        // While Claude is busy, the submission hook can carry the ID of the
        // prompt already running. A dequeued user row supplies its own ID.
        if (observation.source === 'transcript' || state.activeTurnId !== runningTurnId) {
          rememberAcceptedNativePrompt(observation.acceptanceEvidenceId, observation.source === 'transcript');
        }
        // A late transcript row can open a turn too, for a message that already had its own; no hook follows that row.
        if (observation.source === 'hook' && openedByPrompt && openedByPrompt.turnId === state.activeTurnId
          && openedByPrompt.promptId === observation.acceptanceEvidenceId
          && !unechoedTextLog.matches(observation.promptText)) typedTurn.opens(openedByPrompt.turnId, openedByPrompt.promptId);
        await materializeTerminalOriginPrompt({
          ...(observation.promptText ? { text: observation.promptText } : {}),
          ...(typeof observation.observedAtMs === 'number' ? { observedAtMs: observation.observedAtMs } : {}),
          ...(observation.turnId ? { agentTurnId: observation.turnId } : {}),
          source: observation.source,
        });
        if (state.handle && state.activeTurnId && (
          state.activeTurnId !== runningTurnId
          || (observation.source === 'transcript' && openedByPrompt?.turnId === state.activeTurnId
            && openedByPrompt.promptId === observation.acceptanceEvidenceId)
        )) {
          // A native submit hook can precede the composer repaint. The ordered user row
          // observes the same turn again once Claude takes the input into its transcript.
          await observeActiveTurnSteerWindow();
        }
        return;
      }
      if (observation.type === 'compaction_started') {
        // Compaction supersedes any pending turn-end/idle dialog re-arm episode.
        clearTurnEndDialogProbe();
        arbiter.observeCompaction({ phase: 'started' });
        if (observation.manualPrompt && !state.activePromptText
          && !arbiter.hasPendingProviderPrompt(observation.manualPrompt)) {
          nativeResumeTurnBarrier?.observePromptStart();
          recordTerminalOriginTurnStarted(observation.manualPrompt);
        }
        return;
      }
      if (observation.type === 'compaction_completed' || observation.type === 'compaction_failed') {
        if (observation.type === 'compaction_completed') {
          if (!rememberCompactionCompletedEventId(observation.agentEventId)) return;
          const acceptedCompactPrompt = await nativeRuntime.confirmProviderAcceptance({ promptText: '/compact' });
          arbiter.observeCompaction({ phase: 'completed' });
          if (acceptedCompactPrompt || isCompactPromptText(state.activePromptText)) {
            completeForegroundTurn({
              source: 'compaction', nativeBoundaryId: observation.agentEventId ?? observation.turnId ?? null,
            });
          } else {
            scheduleTurnEndDialogProbes();
          }
        } else {
          arbiter.observeCompaction({ phase: 'completed' });
          if (isCompactPromptText(state.activePromptText)) {
            requestedManualCompactionId = null;
            const message = observation.detail || 'Claude compaction failed';
            state.lastTurnFailure = recordClaudeUnifiedTurnFailure({
              evidence: message,
              fallbackMessage: message,
              handlers,
              logger: params.ctx.logger,
              publishedFailureTurnIds,
              sessionId: params.happierSessionId,
              turnId: state.activeTurnId,
            });
            state.turnCompleted = true;
            settleTurnCompletionWaiters();
            if (state.turnCompleted) resetCompletedTurnState();
          }
        }
        if (hasPromptDeliveryDemand()) {
          await observeCurrentReadiness();
          await arbiter.drain();
          ensureReadinessWake();
        }
        return;
      }
      if (observation.type === 'sidechain_activity') {
        return;
      }
      if (observation.type === 'sidechain_terminal') {
        return;
      }
      if (observation.type === 'completion_candidate') {
        if (isCurrentNativeTurnEnd(observation.acceptanceEvidenceId)) {
          completeForegroundTurn({ source: observation.source, nativeBoundaryId: observation.turnId });
        }
        return;
      }
      if (observation.type === 'completion_candidate_invalidated') {
        if (state.activeTurnId && publishedTerminalLifecycleTurnIds.has(state.activeTurnId)) return;
        state.turnCompleted = false;
        return;
      }
      if (observation.type === 'turn_failed') {
        const failureFallbackMessage = observation.source === 'hook'
          ? observation.detail ?? observation.reason
          : observation.reason;
        const failureEvidence = observation.source === 'hook' && observation.reason === 'stop_failure_hook'
          ? { ...(observation.evidence && typeof observation.evidence === 'object' ? observation.evidence : {}),
            hook_event_name: 'StopFailure' }
          : observation.evidence ?? failureFallbackMessage;
        if (observation.source === 'hook' && observation.sidechainAgentId) {
          // Sidechain StopFailure carve-out (ported R-11 / HF-3): subagent usage/auth evidence
          // stays valid at the ACCOUNT level but must never terminalize the parent turn.
          await recordClaudeRuntimeProviderAccountUsageSnapshot({
            ctx: params.ctx,
            evidence: failureEvidence,
            runtimeAuthIdentity,
            sessionId: params.happierSessionId,
            launchEnv: params.launchEnv,
          });
          const signIn = readClaudeSignInFailure(failureEvidence, currentProviderModel !== undefined, true);
          if (signIn?.source === 'auth_error') {
            void reportClaudeUnifiedTerminalStopFailureRuntimeAuth({
              runtimeAuthIdentity,
              nativeSessionId: state.providerSessionId,
              ctx: params.ctx,
              happierSessionId: params.happierSessionId,
              issue: signIn,
              occurredAt: isRecord(failureEvidence) ? readClaudeJsonlRowTimestampMs(failureEvidence) : null,
              launchEnv: params.launchEnv,
            });
          }
          return;
        }
        if (!isCurrentNativeTurnFailure(observation)) return;
        if (observation.source === 'hook') resumeWaitingTurn();
        nativeResumeTurnBarrier?.observeTerminal();
        if (consumeTerminalOriginTurnCompletion()) return;
        promptEchoSuppressor.clearAcceptedPromptEchoes();
        // A primary StopFailure can arrive after native completion, with no queued
        // dispatch. It remains a session failure; sidechains were excluded above.
        const allocateFailedTurn = !state.activeTurnId;
        state.dispatchAttemptInFlight = false;
        const failureQuotaWindows = runtimeAuthIdentity.readQuotaWindows();
        // Quota evidence belongs to this failed request. Resolving its account
        // source can outlive the native turn and must not hold terminal readiness.
        void recordClaudeRuntimeProviderAccountUsageSnapshot({
          ctx: params.ctx,
          evidence: failureEvidence,
          runtimeAuthIdentity,
          sessionId: params.happierSessionId,
          launchEnv: params.launchEnv,
          policyDisposition: 'evidence_only',
        }).catch((error: unknown) => {
          params.ctx.logger.warn('[ClaudeUnifiedTerminal] failed to qualify terminal failure quota evidence', {
            errorName: error instanceof Error ? error.name : typeof error,
          });
        });
        const issue = buildClaudeUnifiedTurnFailureIssue({
          evidence: failureEvidence,
          usesConfiguredProvider: currentProviderModel !== undefined,
          quotaWindows: failureQuotaWindows,
          fallbackMessage: failureFallbackMessage,
        });
        void reportClaudeUnifiedTerminalStopFailureRuntimeAuth({
          runtimeAuthIdentity,
          nativeSessionId: state.providerSessionId,
          ctx: params.ctx,
          happierSessionId: params.happierSessionId,
          issue,
          occurredAt: issue.occurredAt,
          launchEnv: params.launchEnv,
        });
        const usageLimit = recordPrimaryProviderUnavailableForPromptDelivery(failureEvidence, Date.now());
        state.lastTurnFailure = publishClaudeUnifiedRecordedFailure({
          handlers,
          logger: params.ctx.logger,
          publishedFailureTurnIds,
          sessionId: params.happierSessionId,
          turnId: state.activeTurnId,
          allocateTurnWhenIdle: allocateFailedTurn,
        }, issue, failureFallbackMessage);
        // Claude may still write consumption evidence during a quota replacement.
        // Keep the submitted steers correlated until exit or ordinary disposal.
        arbiter.observePendingProviderAcceptanceTerminalFailure(undefined, usageLimit);
        state.turnCompleted = true;
        settleTurnCompletionWaiters();
        return;
      }
      if (observation.type === 'turn_aborted') {
        if (isCurrentNativeTurnEnd(observation.acceptanceEvidenceId)) {
          settleObservedTurnAbort(observation.reason, observation.detail);
        }
        return;
      }
      if (observation.type !== 'process_exited' || state.disposed) return;
      // A lost launcher ends the running turn; only a confirmed exit ends the Session.
      const confirmedExit = observation.nativeExited === true ? observation : undefined;
      if (confirmedExit) settleNativeExitInputs();
      const activity = reconcileProviderActivityAfterHostLoss(confirmedExit);
      nativeResumeTurnBarrier?.observeTerminal();
      if (state.turnInFlight || state.dispatchAttemptInFlight) {
        promptEchoSuppressor.clearAcceptedPromptEchoes();
        state.dispatchAttemptInFlight = false;
        state.lastTurnFailure = recordClaudeUnifiedProcessExitFailure({
          exitCode: observation.exitCode, signal: observation.signal, handlers,
          logger: params.ctx.logger, publishedFailureTurnIds,
          sessionId: params.happierSessionId, turnId: state.activeTurnId,
        });
        state.turnCompleted = true;
        settleTurnCompletionWaiters();
      }
      await activity;
      if (confirmedExit && !state.disposed) runtimeActivityPublisher.publishRuntimeEnded({ cause: 'processExited', retryable: false });
    },
  };

  return nativeRuntime;
}
