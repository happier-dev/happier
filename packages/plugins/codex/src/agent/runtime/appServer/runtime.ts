import { codexNativeHistoryItemNotification } from './projection/historyItems.js';
import { RoleWorkspaceWritesV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { agentSessionMcpStreamableHttp, normalizeAcpPermissionIntent } from '@happier-dev/plugin-sdk/agents/runtime';
import { CODEX_OPENAI_CONNECTED_ACCOUNT_SERVICE_KEY } from '../../../constants.js';
import { createCodexManagedHooks } from './managedHooks.js';
import { projectSessionRuntimeFailureCause, SESSION_CAPABILITY_NOTICE_SIDECAR_KEY, SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH, type SessionCapabilityNoticeV1, type AgentPermissionIntentV1 } from '@happier-dev/plugin-sdk/sessions';
import { AGENT_UNSUPPORTED_CONTENT_TEXT } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createCodexCompactionOperation, type CodexCompactionOperation } from './compaction.js';
import { resolveCodexPromptCacheTtlMs } from './promptCache.js';
import type {
  AgentSessionConversationRollbackRequest,
  AgentSessionConversationRollbackResult,
  AgentSessionConversationRollbackReconciliationResult,
  AgentSessionRuntimeAuthApplyRequest,
  AgentSessionRuntimeAuthApplyResult,
  AgentSessionRuntimeAuthControl,
  AgentSessionRuntimeAuthIdentityRequest,
  AgentSessionRuntimeAuthIdentityResult,
  AgentSessionRuntimeContext,
  AgentSessionConfigurationSnapshot,
  AgentSessionOpenRequest,
  AgentSessionSkillDelivery,
  AgentSessionRuntime,
  AgentSessionModelsSnapshot,
  AgentSessionModesSnapshot,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionAuthService } from '@happier-dev/plugin-sdk/sessions';
import { readProviderReasoningEffortOption } from '@happier-dev/plugin-sdk/providers';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { readJsonRpcApplicationRejection, type JsonRpcApplicationError } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import {
  AgentInputImageUnavailableError,
  AgentRuntimeJsonValueSchema,
  canPublishSessionResumeIdentity,
  buildAgentAccountUsageRecordId,
  resolvePromptCacheLastUseAtMs,
  resolvePermissionPrivilegeOrdinal,
  STEER_REQUIRES_OWN_TURN,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isPluginError, PluginError, redactBugReportSensitiveText, type JsonValue } from '@happier-dev/plugin-sdk';
import { isChangeTitleToolNameAlias, readPendingLocalId } from '@happier-dev/plugin-sdk/sessions';
import type {
  AgentSessionRealtimeConversation,
} from '@happier-dev/plugin-sdk/agents/runtime';

import type {
  CodexAppServerCancelResult,
  CodexAppServerTurnCancelReason,
  CodexAppServerEvent,
  CodexAppServerEventInput,
  CodexAppServerInput,
  CodexAppServerRuntimeIssue,
  CodexAppServerSendOptions,
  CodexAppServerSendResult,
  CodexAppServerSession,
} from './core.js';

import {
  applyCodexConnectedServiceAuthGeneration,
  applyCodexExternalAuthTokens,
  type CodexConnectedServiceRefreshSelection,
} from '../../auth/services/runtime/auth/application.js';
import {
  isCodexConnectedServiceId,
  normalizeCodexConnectedServiceAuthGenerationRequest,
  readCodexScheduledCredentialRenewal,
  type CodexScheduledCredentialRenewal,
  resolveCodexAppliedGeneration,
  resolveCodexAppliedGroupId,
  resolveCodexAppliedProfileId,
  resolveCodexConnectedServiceRefreshSelectionFromEnv,
  type CodexConnectedServiceAuthGenerationRequest,
} from '../../auth/services/runtime/auth/generationRequest.js';
import {
  readCodexActiveProviderAccount,
  readCodexAuthStoreProviderAccountIdFromJson,
  type CodexActiveProviderAccount,
} from '../../auth/services/runtime/auth/accountId.js';
import { readCodexAuthTokensFromNativeHome } from '../../cli/auth/environment.js';
import { readAgentStartupFailureDetails } from '@happier-dev/plugin-sdk/sessions';
import type { SessionTaskSnapshotEntry } from '@happier-dev/plugin-sdk/sessions/work-state';
import { ConnectedServiceLimitCategoryV1Schema } from '@happier-dev/plugin-sdk/connected-accounts';
import { CODEX_RUNTIME_UNAVAILABLE_FOR_AUTH_APPLY } from '../../auth/services/runtime/control/runtimeAuthAdapter.js';
import { readCodexOrdinaryUsageAllowed } from '../../auth/services/quota/rateLimitSnapshot.js';
import { readCodexRuntimeRateLimitsSnapshot } from '../../auth/services/quota/runtimeRateLimits.js';
import { readCodexSessionCatalog, type CodexSessionCatalogReader } from './catalog/index.js';
import { createCodexGoalControl, createCodexUsageLimitRecoveryControl, setCodexGoal } from '../controls.js';
import { createCodexGoalProjection, readCodexGoalPayload, type CodexGoalProjection, type CodexGoalPayload } from './work/goalProjection.js';
import { CODEX_ACCOUNT_USAGE_PROVIDER_ID, resolveCodexUsageSubjectRef } from '../../auth/services/usage/identity.js';
import {
  mapCodexRateLimitSnapshotToProviderAccountUsageSnapshot,
} from '../../auth/services/usage/snapshot.js';
import {
  readCodexNativeTurnCheckpoint,
  readExactCodexProviderSessionId,
} from '../../../protocol/runtimeDescriptorV1.js';
import {
  isCodexAppServerOversizedJsonFrameError,
  resolveCodexHome,
  type CodexAppServerRequestOptions,
  type DisposableCodexAppServerClient,
} from './client.js';
import {
  isCodexAppServerDefinitiveMethodNotFoundError,
  isCodexAppServerApplicationRejectionForMethod,
} from './compatibility.js';
import {
  readCodexAppServerRealtimeStartTimeoutMs,
  readCodexAppServerResumeRecoveryTimeoutMs,
} from './client/timeout.js';
import { readCodexMcpServerKeysFromConfigToml } from '../../mcp/configServers.js';
import { assignInjectedServerKeys, buildCodexAppServerConfigOverrides, buildCodexNativeHelperConfig, buildCodexPromptProfileConfig, buildCodexUserMcpServerDisableConfig, resolveCodexHostFunctionNamespace, listCodexAppServerMcpServerNames } from './config/overrides.js';
import { isCodexTextOnlyToolRestriction, mustProveCodexToolRestriction } from './client/toolRestriction.js';
import type { CodexCodeModePreference } from './config/overrides.js';
import { requestWithPermissionFallback } from './threadOpen.js';
import { isFirstPartyHappierMcpBridgeServerName, resolveCodexMcpWireServerName } from '../../mcp/serverKeys.js';
import { parseCodexCliStableVersion } from '../../cli/detect.js';
import {
  CODEX_APP_SERVER_REASONING_EFFORT_CONFIG_OPTION_ID,
  CODEX_APP_SERVER_SERVICE_TIER_CONFIG_OPTION_ID,
  normalizeCodexAppServerConfigOptionId,
} from './state/configOptionIds.js';
import {
  buildCodexAppServerLegacyPermissionParams,
  buildCodexAppServerPermissionParams,
  readCodexNativeWorkspaceAccess,
  resolveCodexAppServerApprovalReviewer,
  shouldRetryWithoutCodexAppServerPermissionProfile,
  type CodexAppServerPermissionSupport,
} from './permissionProfile.js';
import {
  buildCodexAppServerTurnInput,
  CodexSteerSkillUnavailableError,
  expandCodexSteerSkills,
  resolveCodexBrowserImageStructuredInput,
  type CodexAppServerTurnInputItem,
} from './turnInput.js';
import {
  buildCodexLiveAccountRuntimeIdentity,
  computeCodexAccessTokenFingerprint,
  readCodexOpenAiApiKeyOperationIdentity,
  resolveCodexInitialConnectedServiceRuntimeIdentity,
  type CodexConnectedServiceRuntimeIdentity,
  type CodexProviderOperationIdentity,
} from './connectedServiceRuntimeIdentity.js';
import { usesCodexOpenAiApiKey } from '../connectedAccountKeys.js';
import {
  createCodexAppServerTurnFailure,
  readCodexAppServerRefusedModelId,
  readCodexAppServerTurnFailureDiagnostic,
  readCodexAppServerRetryReason,
  readCodexAppServerFailureCause,
  readCodexAppServerFailureLogFacts,
  readCodexAppServerProviderError,
  readCodexAppServerRuntimeIssueSource,
  readCodexAppServerStartupFailure,
  readCodexAppServerSafeErrorCode,
  readCodexAppServerStartRejection,
  sanitizeCodexAppServerRuntimeAuthClassification,
  isCodexAppServerContextWindowExhaustedError,
  isCodexAppServerWorkspaceRoutingUnauthorizedError,
} from './turns/failure.js';
import { readCodexAppServerErrorPayload } from './turns/errorPayload.js';
import { buildAssistantItemStreamKey, createCodexAppServerAssistantReasoningProjector } from './projection/assistantReasoning.js';
import {
  hasCodexAppServerCollaborationMode,
  readCodexAppServerModels,
  readCodexAppServerModes,
  resolveCodexAppServerCollaborationModeSelection,
} from './state/controls.js';
import { createCodexNativeChildObserver, type NativeChildProjectionContext } from './nativeChildren.js';
import { createCodexAppServerToolEventProjector, type CodexAppServerProjectedToolEvent } from './projection/toolEvents.js';
import {
  extractCodexGeneratedMediaCandidate,
  type CodexGeneratedMediaCandidate,
} from './media/generatedMedia.js';
import {
  buildThreadConfigOverrideParams,
  buildThreadServiceTierParams,
  readNormalizedProviderEventItemType,
  readProviderEventItemId,
  readProviderEventItemRecord,
  readProviderEventText,
  readProviderUserMessageContent,
  readProviderUserMessageClientId,
  readCodexTerminalOutcome,
  readModelId,
  readProviderEventTurnId,
  readServiceTier,
  readThreadId,
  readTurnId,
  trimStringValue,
} from './wire/fields.js';
import type { CodexTerminalPermissionPolicy } from '../terminal/invocation.js';
import { resolveCodexTerminalPermissionPolicy } from '../terminal/permissionPolicy.js';
import { handleTokenUsageNotification, type CodexTokenUsageRuntimeObservation } from '../../usage/handleTokenUsageNotification.js';
import { buildCodexAppServerTokenCountObservationInput } from '../../usage/tokenCountMessage.js';
import { isCodexRequestUsageIdentityContradicted, resolveCodexRequestUsageAttribution } from './requestUsageAttribution.js';
import type { CodexProviderBindingEngineConfigV1 } from '../../providerBinding/runtimeConfig.js';
import { buildCodexNativeUpstreamConfig, CODEX_NATIVE_UPSTREAM_CONFIG_ENV } from '../../providerBinding/runtimeConfig.js';
import { createCodexAppServerRealtimeConversation } from './realtime.js';
import { registerCodexAppServerInteractionHandlers } from './interactions.js';
import { readCodexAsyncUserInputItem } from '../core/requestUserInputQuestions.js';

export type CodexAppServerPolicy = Readonly<{
  approvalPolicy?: unknown;
  approvalsReviewer?: CodexTerminalPermissionPolicy['approvalsReviewer'];
  sandboxPolicy?: unknown;
  sandbox?: unknown;
}>;

function stringifyPolicyField(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'undefined';
  } catch {
    return String(value);
  }
}

function serializeCodexAppServerPolicy(policy: CodexAppServerPolicy | null): string | null {
  if (!policy) return null;
  return [
    stringifyPolicyField(policy.approvalPolicy),
    stringifyPolicyField(policy.approvalsReviewer),
    stringifyPolicyField(policy.sandbox),
    stringifyPolicyField(policy.sandboxPolicy),
  ].join('\u0000');
}

type CodexAppServerMcpServerConfig = Readonly<{
  command: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
}>;

export type CodexAppServerStartOrLoadOptions = Readonly<{
  resumeId?: string | null;
  existingSessionId?: string | null;
  importHistory?: boolean;
  /** An exact machine-local native return requires the provider's same id. */
  strictNativeResumeIdentity?: boolean;
  preserveRequestedThreadId?: boolean;
  developerInstructions?: string;
}>;

/**
 * The app-server explicitly named a different native thread for a strict
 * native return. The host uses this provider-owned fact to retire only the
 * matching machine-local return record; ordinary transport errors are not an
 * identity decision.
 */
export class CodexAppServerResumeIdentityMismatchError extends Error {
  readonly code = 'codex_app_server_resume_identity_mismatch';
  readonly happierNativeResumeIdentityMismatch = true;

  constructor(
    readonly requestedThreadId: string,
    readonly observedThreadId: string,
  ) {
    super('Codex resumed a different provider thread than requested.');
    this.name = 'CodexAppServerResumeIdentityMismatchError';
  }
}

type CodexAppServerStartSession = (
  options?: CodexAppServerStartOrLoadOptions,
) => Promise<string>;

/** Codex 0.180 binds a thread to the model source it started with. True when it refused to resume the thread for that reason. */
function isCodexThreadBoundToAnotherModelSource(error: unknown, selectsModelSource: boolean): boolean {
  const refusal = readJsonRpcApplicationRejection(error);
  if (refusal?.method !== 'thread/resume' || refusal.providerErrorCode !== -32600 || !(error instanceof Error)) return false;
  if (error.message.includes("Cannot change this thread's model provider from ")) return true;
  const data = readRecord((error as JsonRpcApplicationError).data);
  // A source that Happier never set up is the person's own Codex configuration: only a chosen source replaces it.
  return data?.type === 'modelProviderNotConfigured'
    && (selectsModelSource || trimStringValue(data.modelProvider)?.startsWith('happier_') === true);
}

const codexAppServerRuntimeStarters = new WeakMap<object, CodexAppServerStartSession>();
const codexAppServerRuntimeCompletionWaiters = new WeakMap<object, () => Promise<void>>();

const RUNTIME_MANAGED_CREDENTIAL_RENEWAL = 'runtime_managed_renewal';

export type CodexAppServerRuntime = CodexAppServerSession & Readonly<{
  updateConfig: NonNullable<CodexAppServerSession['updateConfig']>;
  realtimeConversation: AgentSessionRealtimeConversation;
  prepareProviderCliAttach(): Promise<string>;
  readNativeTranscriptPath(providerSessionId: string): string | null;
  prepareSkillDelivery(): Promise<void>;
  readCatalog: CodexSessionCatalogReader;
  goals: NonNullable<AgentSessionRuntime['goals']>;
  usageLimitRecovery: NonNullable<AgentSessionRuntime['usageLimitRecovery']>;
  refreshSkills: NonNullable<AgentSessionRuntime['refreshSkills']>;
  supportsInFlightSteer(): boolean;
  isTurnInFlight(): boolean;
  canSteerPrompt(): boolean;
  steerPrompt(prompt: string, options?: Readonly<{
    localId?: string | null;
    localIds?: readonly string[];
    userMessageSeq?: number | null;
    userMessageSeqs?: readonly number[];
  }>): Promise<void>;
  runtimeAuth: AgentSessionRuntimeAuthControl;
  rollbackNativeConversation(
    request: AgentSessionConversationRollbackRequest,
  ): Promise<AgentSessionConversationRollbackResult>;
  reconcileNativeConversationRollback(
    request: AgentSessionConversationRollbackRequest,
  ): Promise<AgentSessionConversationRollbackReconciliationResult>;
  probeTurnLiveness(): Readonly<{
    active: boolean;
    lastActivityAtMs: number | null;
    diagnostics: Readonly<Record<string, unknown>>;
  }>;
}>;

type CodexAppServerAccountUsageService =
  AgentSessionRuntimeContext['session']['services']['accountUsage'];

const CODEX_ACCOUNT_LOGIN_INTERRUPTION = 'Fatal error: application network permission was revoked';

type PendingTurn = {
  compaction?: CodexCompactionOperation;
  promptCache?: Parameters<typeof resolvePromptCacheLastUseAtMs>[0];
  threadId: string;
  sessionTurnId: string;
  agentTurnId: string | null;
  agentTurnIdObservation: {
    dispatched?: true;
    adoptedOperation?: 'answer' | 'review';
    accountLogin?: Promise<boolean>;
  } & Readonly<{
    promise: Promise<string | null>;
    settle: (agentTurnId: string | null) => void;
  }>;
  providerStartAcknowledged: boolean;
  nativeStarted: Readonly<{
    promise: Promise<string>;
    resolve: (agentTurnId: string) => void;
  }>;
  cancellation?: Promise<void>;
  nativePermissionPolicyKey: string | null;
  nativeRunningPermissionMode?: AgentPermissionIntentV1;
  nativeApprovalPolicyAtStart?: string;
  approvalsReviewer?: 'user' | 'auto_review' | 'live_auto_review';
  blocksLiveAutoReview?: true;
  ownerDefaultApproval?: true;
  deferredTerminalNotification: Readonly<{
    method: 'turn/completed' | 'turn/interrupted';
    params: unknown;
  }> | null;
  providerPrompt: PendingProviderPrompt | null;
  openAnswerItemId?: string;
  answerItemsInterruptedBySteer?: Set<string>;
  /** The turn has done something, so text arriving now did not start it. */
  hasActivity?: true;
  reopeningFromMidTurn?: true;
  startUserMessageSeq: number | null;
  userMessageSeqs: number[];
  reportedSkillNames?: Set<string>;
  interruptionReason: CodexAppServerTurnCancelReason | null;
  stoppedByPromptHookTurnId?: string;
  publishedGeneratedMedia?: true;
  providerOperationIdentity: CodexProviderOperationIdentity | null;
  providerAccountScope: CodexActiveProviderAccount['accountScope'];
  failureSettling?: boolean;
  loginInterruption?: { receipt: unknown };
  firstInterruptedNativeTurnId?: string;
  restartNativeAnswer?: () => Promise<void>;
  retryAttempt?: number;
  retrying?: boolean;
  /** Codex sends the limits of a refused request just before the turn's error. */
  rateLimits?: unknown;
  failureEvidence?:
    | { kind: 'retry'; error: Error }
    | { kind: 'promptHook'; agentTurnId: string; feedback: string };
  /** The host could not renew the account's sign-in; Codex then reports only a failed request. */
  refusedRenewal?: Error;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
};

class CodexSteerRequiresOwnTurnError extends Error {}

const steerTurnCompleted = new Error('Codex provider turn ended before correlated user-message acceptance was observed');

class CodexStoppedSteerError extends Error {
  constructor(readonly code: 'input_stopped_before_read' | 'input_stopped_delivery_uncertain') {
    super(code);
  }
}

type PendingProviderAcceptance = {
  promise: Promise<void>;
  settled: boolean;
  resolve: () => void;
  reject: (error: Error) => void;
};

type PendingProviderPrompt = Readonly<{
  localInputIds: readonly string[];
  hostTurnId: string | null;
  userMessageSeq: number | null;
  userMessageSeqs: readonly number[];
  providerAcceptance: PendingProviderAcceptance | null;
}>;

type BufferedTranscriptSegment = {
  kind: 'assistant' | 'reasoning';
  text: string;
  sidechainId: string | null;
  needsCommittedReconciliation: boolean;
};

type CodexAppServerRuntimeTarget =
  | Readonly<{ happierSessionId: string; executionRunId?: string }>
  | Readonly<{ happierSessionId?: never; executionRunId: string }>;

type CodexAppServerRuntimeParams = CodexAppServerRuntimeTarget & Readonly<{
  host: CodexAppServerRuntimeHost;
  directory: string;
  initialProviderSessionId?: string | null;
  activeInput?: AgentSessionRuntimeContext['session']['services']['activeInput'];
  appServerEndpoint?: string | null;
  appServerTransport?: 'daemonProxy' | null;
  configOverrides?: readonly string[];
  initialModelId?: string | null;
  initialCollaborationModeId?: string | null;
  initialWorkspaceWrites?: NonNullable<AgentSessionConfigurationSnapshot['workspaceWrites']>;
  initialNativeSandbox?: 'on' | 'off';
  initialPermissionMode?: string;
  initialProviderBinding?: CodexProviderBindingEngineConfigV1 | null;
  initialProviderConnectionId?: string | null;
  providerBindingDeliveryMode?: AgentSessionOpenRequest['providerBindingDeliveryMode'];
  initialProviderModel?: NonNullable<AgentSessionOpenRequest['providerBinding']>['model'];
  connectedAccountService?: Readonly<{ pluginId: string; localId: string }>;
  processEnv?: Readonly<Record<string, string | undefined>>;
  mcpServers?: AgentSessionOpenRequest['mcpServers'];
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  functionTools?: AgentSessionOpenRequest['functionTools'];
  promptProfile?: AgentSessionOpenRequest['promptProfile'];
  skills?: AgentSessionSkillDelivery;
  toolRestriction?: Pick<AgentSessionConfigurationSnapshot, 'allowedTools' | 'unlistedTools'>;
  backgroundTask?: AgentSessionOpenRequest['backgroundTask'];
  codeModePreference?: CodexCodeModePreference;
  resolveCurrentPolicy?: () => CodexAppServerPolicy | null;
  observeGoal?: (payload: CodexGoalPayload) => void | Promise<void>;
  observePlan?: (entries: readonly SessionTaskSnapshotEntry[]) => Promise<void>;
  goalProjection?: CodexGoalProjection;
}>;

export type CodexAppServerRuntimeHost = Readonly<{
  baseProcessEnv: Readonly<Record<string, string | undefined>>;
  models?: AgentSessionRuntimeContext['session']['services']['models'];
  modes?: AgentSessionRuntimeContext['session']['services']['modes'];
  transcripts?: Pick<AgentSessionRuntimeContext['session']['services']['transcripts'], 'publishSessionEvent'>;
  inputFiles?: AgentSessionRuntimeContext['session']['services']['inputFiles'];
  nativeHome?: NonNullable<AgentSessionRuntimeContext['session']['services']['nativeHome']>;
  logger: Readonly<{
    debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  }>;
  createClient(params: Readonly<{
    cwd: string;
    processEnv: Readonly<Record<string, string | undefined>>;
    configOverrides: readonly string[];
    disableUserMcpServers: boolean;
    toolRestrictionRequired?: boolean;
    toolRestrictionAllowedMcpServerKeys?: readonly string[];
  }>): Promise<DisposableCodexAppServerClient>;
  waitForOwnedAppServerExit?: () => Promise<PluginProcessResult['termination']> | undefined;
  fetchRateLimitResetCredits?(params: Readonly<{
    accessToken: string;
    accountId: string | null;
  }>): Promise<unknown>;
  accountUsage?: CodexAppServerAccountUsageService;
  subagents?: AgentSessionRuntimeContext['session']['services']['subagents'];
  ui?: Pick<AgentSessionRuntimeContext['services']['interactions'], 'requestApproval' | 'askQuestions' | 'bindNativeChildApproval'>;
  sendUserMessage?(request: Readonly<{ idempotencyKey: string; text: string; toolCallId: string; requestId: string }>): Promise<void>;
  mcp?: Pick<
    NonNullable<AgentSessionRuntimeContext['services']['sessions']['current']>['mcp'],
    'elicit'
  >;
  setTitle?(title: string): Promise<void>;
  refreshRuntimeAuth?: SessionAuthService['services']['refreshRuntimeAuth'];
  publishGeneratedMedia?(candidate: CodexGeneratedMediaCandidate): Promise<void>;
  dispose?(): Promise<void>;
}>;

const CODEX_APP_SERVER_TURN_FAILURE_CODE = 'codex_app_server_turn_failed';
const CODEX_APP_SERVER_TURN_FAILURE_PREVIEW = 'Codex app-server turn failed.';
const CODEX_APP_SERVER_WORKSPACE_ROUTING_AUTH_PREVIEW = 'Codex authentication failed (HTTP 401).';
const CODEX_APP_SERVER_WORKSPACE_ROUTING_ERROR_SUMMARY = 'Codex workspace routing unauthorized (HTTP 401)';
const CODEX_APP_SERVER_STATE_RUNTIME_RETRY_INITIAL_DELAY_MS = 250;
const CODEX_APP_SERVER_STATE_RUNTIME_RETRY_MAX_DELAY_MS = 10_000;

function isCodexAppServerStateRuntimeInitializationFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.message.includes('Codex app-server exited before completing the request')
    && error.message.includes('failed to initialize sqlite state runtime');
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function isJsonRecord(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJsonRecord(value: unknown): Readonly<Record<string, JsonValue>> | null {
  const parsed = AgentRuntimeJsonValueSchema.safeParse(value);
  return parsed.success && isJsonRecord(parsed.data)
    ? parsed.data
    : null;
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestCodexBackgroundTerminalCleanup(params: Readonly<{
  client: DisposableCodexAppServerClient;
  logger: CodexAppServerRuntimeHost['logger'];
  threadId: string;
  signal?: AbortSignal;
}>): Promise<void> {
  try {
    await params.client.request('thread/backgroundTerminals/clean', { threadId: params.threadId },
      params.signal ? { signal: params.signal } : undefined);
  } catch (error) {
    params.logger.warn('Codex background terminal cleanup failed after Stop', buildCodexAppServerSafeErrorIdentity(error));
  }
}

async function requestCodexTurnInterrupt(params: Readonly<{
  client: DisposableCodexAppServerClient;
  logger: CodexAppServerRuntimeHost['logger'];
  threadId: string;
  turnId: string;
  reconcileRefusal?: (error: unknown) => Promise<boolean>;
  signal?: AbortSignal;
}>): Promise<'requested' | 'providerTerminal'> {
  const requestOptions = params.signal ? { signal: params.signal } : undefined;
  let outcome: 'requested' | 'providerTerminal' = 'requested';
  try {
    await params.client.request('turn/interrupt', {
      threadId: params.threadId,
      turnId: params.turnId,
    }, requestOptions);
  } catch (error) {
    if (!(await params.reconcileRefusal?.(error))) throw error;
    outcome = 'providerTerminal';
  }
  await requestCodexBackgroundTerminalCleanup(params);
  return outcome;
}

function readStringRecord(value: unknown): Readonly<Record<string, string>> {
  const record = readRecord(value);
  if (!record) return {};
  const output: Record<string, string> = {};
  for (const [key, child] of Object.entries(record)) {
    if (typeof child === 'string') output[key] = child;
  }
  return output;
}

function readHappierTitleToolTitle(input: unknown): string | null {
  return trimStringValue(readRecord(input)?.title);
}

function readMcpContentTextPayloads(record: Readonly<Record<string, unknown>>): unknown[] {
  const content = Array.isArray(record.content) ? record.content : [];
  const parsed: unknown[] = [];
  for (const entry of content) {
    const entryRecord = readRecord(entry);
    const text = entryRecord ? trimStringValue(entryRecord.text) : null;
    if (!text) continue;
    try {
      parsed.push(JSON.parse(text));
    } catch {
      // Ignore non-JSON MCP text payloads.
    }
  }
  return parsed;
}

function readJsonPayloadCandidatesFromString(value: string): unknown[] {
  const candidates = [value.trim()];
  const outputMatch = value.match(/(?:^|\r?\n)Output:\r?\n([\s\S]*)$/);
  const outputText = outputMatch?.[1]?.trim();
  if (outputText) candidates.push(outputText);

  const parsed: unknown[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      parsed.push(JSON.parse(candidate));
    } catch {
      // Ignore non-JSON tool output framing.
    }
  }
  return parsed;
}

function didHappierTitleToolSucceed(output: unknown, depth = 0): boolean {
  if (depth > 2) return false;
  if (typeof output === 'string') {
    return readJsonPayloadCandidatesFromString(output).some((payload) => didHappierTitleToolSucceed(payload, depth + 1));
  }
  if (Array.isArray(output)) {
    return output.some((entry) => {
      const entryRecord = readRecord(entry);
      const text = entryRecord ? trimStringValue(entryRecord.text) : null;
      if (text) {
        return readJsonPayloadCandidatesFromString(text).some((payload) => didHappierTitleToolSucceed(payload, depth + 1));
      }
      return didHappierTitleToolSucceed(entry, depth + 1);
    });
  }
  const record = readRecord(output);
  if (!record) return false;
  if (record.isError === true) return false;
  if (record.success === false || record.ok === false) return false;
  if (record.success === true || record.ok === true) return true;
  if ('Err' in record) return false;
  if ('Ok' in record) return didHappierTitleToolSucceed(record.Ok, depth + 1);
  return readMcpContentTextPayloads(record).some((payload) => didHappierTitleToolSucceed(payload, depth + 1));
}

function readRuntimeInputText(input: CodexAppServerInput): string | null {
  return trimStringValue(input.text);
}

function createCodexAppServerTurnId(): string {
  return `codex-turn-${randomUUID()}`;
}

function readRuntimeTurnId(options: CodexAppServerSendOptions | undefined): string | null {
  return trimStringValue(options?.turnId);
}

function readRuntimeUserMessageSeq(options: CodexAppServerSendOptions | undefined): number | null {
  return typeof options?.userMessageSeq === 'number' && Number.isFinite(options.userMessageSeq)
    ? Math.trunc(options.userMessageSeq)
    : null;
}

function readRuntimeLocalInputIds(options: CodexAppServerSendOptions | undefined): string[] {
  const localIds: string[] = [];
  const append = (value: unknown) => {
    const localId = readPendingLocalId(value);
    if (localId === null || localIds.includes(localId)) return;
    localIds.push(localId);
  };
  append(options?.localInputId);
  for (const localId of options?.localInputIds ?? []) {
    append(localId);
  }
  return localIds;
}

function readRuntimeUserMessageSeqs(options: CodexAppServerSendOptions | undefined): number[] {
  const seqs: number[] = [];
  const append = (value: unknown) => {
    if (!Number.isSafeInteger(value) || (value as number) < 0) return;
    if (seqs.includes(value as number)) return;
    seqs.push(value as number);
  };
  append(options?.userMessageSeq);
  for (const seq of options?.userMessageSeqs ?? []) {
    append(seq);
  }
  return seqs;
}

function acceptedSendResult(): CodexAppServerSendResult {
  return { status: 'accepted' };
}

function cancelledResult(status: CodexAppServerCancelResult['status']): CodexAppServerCancelResult {
  return { status };
}

function appendRollbackUserMessageSeq(turn: PendingTurn, seq: number): void {
  if (!Number.isSafeInteger(seq) || seq < 0 || turn.userMessageSeqs.includes(seq)) return;
  turn.userMessageSeqs.push(seq);
}

type CodexProviderAccountUsageSourceContext = Awaited<
  ReturnType<CodexAppServerAccountUsageService['resolveSourceContext']>
>;

type RecordProviderAccountUsageSnapshotOptions = Readonly<{
  operationIdentity: CodexConnectedServiceRuntimeIdentity | null;
  includeLiveAccountIdentity?: boolean;
  includeResetCreditInventory?: boolean;
  policyDisposition?: 'evidence_only';
}>;

function readCodexChatGptAuthTokensPlanType(value: unknown): string | null {
  const record = readRecord(value);
  return trimStringValue(record?.chatgptPlanType)
    ?? trimStringValue(record?.planType)
    ?? trimStringValue(record?.plan_type);
}

function readCodexChatGptAuthTokensRefreshResult(value: unknown): Readonly<{
  accessToken: string;
  chatgptAccountId: string;
  chatgptPlanType?: string;
  credentialRevision: string;
}> | null {
  const record = readRecord(value);
  const result = readRecord(record?.result) ?? record;
  const accessToken = trimStringValue(result?.accessToken);
  const chatgptAccountId = trimStringValue(result?.chatgptAccountId);
  const credentialRevision = trimStringValue(result?.credentialRevision);
  if (!accessToken || !chatgptAccountId || !credentialRevision) return null;
  const chatgptPlanType = trimStringValue(result?.chatgptPlanType);
  return {
    accessToken,
    chatgptAccountId,
    credentialRevision,
    ...(chatgptPlanType ? { chatgptPlanType } : {}),
  };
}

function isCodexChatGptAuthTokensRefreshPending(value: unknown, refreshAttemptId: string): boolean {
  const record = readRecord(value);
  return record?.status === 'pending' && record.refreshAttemptId === refreshAttemptId;
}

function buildCodexProviderAccountUsageProvisionalDiscriminator(input: Readonly<{
  sourceContext: CodexProviderAccountUsageSourceContext;
  happierSessionId: string;
  codexHome: string;
}>): string {
  if (input.sourceContext?.bindingKind === 'group_member' && input.sourceContext.groupId) {
    return `connected-service-group:${input.sourceContext.serviceId}:${input.sourceContext.groupId}:${input.sourceContext.profileId}`;
  }
  if (input.sourceContext?.bindingKind === 'profile') {
    return `connected-service-profile:${input.sourceContext.serviceId}:${input.sourceContext.profileId}`;
  }
  return `${input.happierSessionId}:${input.codexHome}`;
}

function isCodexRuntimeAuthQuotaFailure(error: Error): boolean {
  const classification = readRecord((error as { runtimeAuthClassification?: unknown }).runtimeAuthClassification);
  const kind = trimStringValue(classification?.kind);
  return kind === 'usage_limit' || kind === 'rate_limit';
}

function buildCodexAppServerBackgroundCompletionFailureDiagnostics(
  error: unknown,
): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { errorName: typeof error };
  }
  const classification = readRecord((error as { runtimeAuthClassification?: unknown }).runtimeAuthClassification);
  const runtimeAuthKind = trimStringValue(classification?.kind);
  const runtimeAuthSource = trimStringValue(classification?.source);
  const runtimeAuthLimitCategory = trimStringValue(classification?.limitCategory);
  const runtimeAuthRetryAfterMs = typeof classification?.retryAfterMs === 'number'
    && Number.isFinite(classification.retryAfterMs)
    ? Math.trunc(classification.retryAfterMs)
    : null;
  const runtimeAuthResetsAtMs = typeof classification?.resetsAtMs === 'number'
    && Number.isFinite(classification.resetsAtMs)
    ? Math.trunc(classification.resetsAtMs)
    : null;
  return {
    ...buildCodexAppServerSafeErrorIdentity(error),
    runtimeIssueSource: readCodexAppServerRuntimeIssueSource(error),
    ...(runtimeAuthKind ? { runtimeAuthKind } : {}),
    ...(runtimeAuthSource ? { runtimeAuthSource } : {}),
    ...(runtimeAuthLimitCategory ? { runtimeAuthLimitCategory } : {}),
    ...(runtimeAuthRetryAfterMs === null ? {} : { runtimeAuthRetryAfterMs }),
    ...(runtimeAuthResetsAtMs === null ? {} : { runtimeAuthResetsAtMs }),
  };
}

export function buildCodexAppServerSafeErrorIdentity(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { errorName: typeof error };
  }
  const safeName = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(error.name)
    ? error.name
    : 'Error';
  const safeCode = readCodexAppServerSafeErrorCode(error);
  const safeReason = readAgentStartupFailureDetails(error)?.reason;
  const startupFailure = readCodexAppServerStartupFailure(error);
  return {
    errorName: safeName,
    ...(safeCode ? { errorCode: safeCode } : {}),
    ...(safeReason ? { errorReason: safeReason } : {}),
    ...(startupFailure ? { startupFailure } : {}),
  };
}

export function isExecLaunchRefusal(error: unknown): error is PluginError {
  return isPluginError(error) && error.execLaunch === 'notStarted' && error.data.execLaunch === 'notStarted';
}

function readCodexAppServerUsageLimitQuotaScope(value: unknown) {
  return value === 'account' || value === 'workspace' || value === 'organization' || value === 'model' || value === 'provider'
    ? value : 'unknown';
}

function buildCodexAppServerTurnFailureIssue(
  error: Error,
  activeTurn?: PendingTurn,
  failurePreview?: string,
): CodexAppServerRuntimeIssue {
  const failureCause = readCodexAppServerFailureCause(error);
  const failureDiagnostic = readCodexAppServerTurnFailureDiagnostic(error);
  const modelUnavailable = failureCause.code === 'provider_model_not_found';
  const refusedModelId = modelUnavailable ? readCodexAppServerRefusedModelId(error) : null;
  const authenticationRequired = failureDiagnostic.failureReason === 'authentication_required';
  const usageLimit = failureDiagnostic.failureReason === 'usage_limit';
  const causeCode = readRecord(error)?.code;
  // The provider's typed limit facts (reset, retry, category) travel with the issue; no prose.
  const limitClassification = usageLimit
    ? sanitizeCodexAppServerRuntimeAuthClassification((error as { runtimeAuthClassification?: unknown }).runtimeAuthClassification) : null;
  const limitCategory = ConnectedServiceLimitCategoryV1Schema.safeParse(limitClassification?.limitCategory);
  return {
    v: 1,
    scope: 'primary_session',
    status: 'failed',
    code: authenticationRequired ? 'provider_endpoint_auth_required'
      : usageLimit ? 'usage_limit'
      : modelUnavailable ? 'provider_model_not_found'
      : isCodexAppServerContextWindowExhaustedError(error, { structuredOnly: true })
      ? 'agent_context_window_exceeded'
      : typeof causeCode === 'string' ? causeCode : CODEX_APP_SERVER_TURN_FAILURE_CODE,
    source: readCodexAppServerRuntimeIssueSource(error),
    occurredAt: Date.now(),
    agentId: 'codex',
    failureCause: failurePreview ? { ...failureCause, providerErrorMessage: failurePreview } : failureCause,
    ...(limitClassification ? { usageLimit: {
      v: 1,
      resetAtMs: typeof limitClassification.resetsAtMs === 'number' ? limitClassification.resetsAtMs : null,
      retryAfterMs: typeof limitClassification.retryAfterMs === 'number' ? limitClassification.retryAfterMs : null,
      // The classification's own evidenced scope; absent evidence is unknown, never assumed account.
      quotaScope: readCodexAppServerUsageLimitQuotaScope(limitClassification.quotaScope),
      recoverability: 'wait',
      ...(limitCategory.success ? { limitCategory: limitCategory.data } : {}),
    } } : {}),
    ...(activeTurn?.agentTurnId ? { agentTurnId: activeTurn.agentTurnId } : {}),
    sanitizedPreview: failurePreview ?? (authenticationRequired ? error.message
      : usageLimit ? 'Codex usage limit reached. Try another connected account or try again after your limit resets.'
      : modelUnavailable ? (refusedModelId
        ? `The connected account cannot use model '${refusedModelId}'. Choose another model.`
        : 'The selected model is unavailable. Choose another model.')
      : isCodexAppServerWorkspaceRoutingUnauthorizedError(error)
      ? CODEX_APP_SERVER_WORKSPACE_ROUTING_AUTH_PREVIEW
      : CODEX_APP_SERVER_TURN_FAILURE_PREVIEW),
  };
}

function normalizeMcpServers(
  servers: AgentSessionOpenRequest['mcpServers'],
): Readonly<Record<string, CodexAppServerMcpServerConfig>> {
  const output: Record<string, CodexAppServerMcpServerConfig> = {};
  for (const [name, config] of Object.entries(servers ?? {})) {
    const command = trimStringValue(config?.command);
    if (!command) continue;
    output[name] = {
      command,
      args: Array.isArray(config?.args)
        ? config.args.filter((arg): arg is string => typeof arg === 'string')
        : [],
      env: readStringRecord(config?.env),
      ...(config[agentSessionMcpStreamableHttp] ? { [agentSessionMcpStreamableHttp]: config[agentSessionMcpStreamableHttp] } : {}),
      ...(Array.isArray(config?.enabledTools)
        ? { enabledTools: config.enabledTools.filter((tool): tool is string => typeof tool === 'string') }
        : {}),
    };
  }
  return output;
}

function readResumeId(options: Readonly<Record<string, unknown>> | undefined): string | null {
  return trimStringValue(options?.resumeId)
    ?? trimStringValue(options?.resumeSessionId)
    ?? trimStringValue(options?.sessionId);
}

function createNativeTurnObservation(): Pick<PendingTurn,
  'agentTurnId' | 'agentTurnIdObservation' | 'providerStartAcknowledged' | 'nativeStarted' | 'deferredTerminalNotification'> {
  let settle!: PendingTurn['agentTurnIdObservation']['settle'];
  let resolve!: PendingTurn['nativeStarted']['resolve'];
  const agentTurnId = new Promise<string | null>(accept => { settle = accept; });
  const start = new Promise<string>(accept => { resolve = accept; });
  return {
    agentTurnId: null,
    agentTurnIdObservation: { promise: agentTurnId, settle },
    providerStartAcknowledged: false,
    nativeStarted: { promise: start, resolve },
    deferredTerminalNotification: null,
  };
}

function createPendingTurn(
  threadId: string,
  sessionTurnId: string,
  providerPrompt: PendingProviderPrompt | null,
  providerOperationIdentity: CodexProviderOperationIdentity | null,
): PendingTurn {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  const startUserMessageSeq = providerPrompt?.userMessageSeq ?? providerPrompt?.userMessageSeqs[0] ?? null;
  const userMessageSeqs = providerPrompt
    ? Array.from(new Set(providerPrompt.userMessageSeqs))
    : [];
  if (startUserMessageSeq !== null && !userMessageSeqs.includes(startUserMessageSeq)) {
    userMessageSeqs.unshift(startUserMessageSeq);
  }
  return {
    threadId,
    sessionTurnId,
    ...createNativeTurnObservation(),
    nativePermissionPolicyKey: null,
    providerPrompt,
    startUserMessageSeq,
    userMessageSeqs,
    interruptionReason: null,
    providerOperationIdentity,
    providerAccountScope: undefined,
    promise,
    resolve,
    reject,
  };
}

function recordPendingTurnAgentTurnId(activeTurn: PendingTurn, agentTurnId: string): boolean {
  if (activeTurn.agentTurnId === agentTurnId) return false;
  activeTurn.agentTurnId = agentTurnId;
  return true;
}

function observePendingTurnAgentTurnId(activeTurn: PendingTurn, agentTurnId: string): boolean {
  const changed = recordPendingTurnAgentTurnId(activeTurn, agentTurnId);
  activeTurn.agentTurnIdObservation.settle(agentTurnId);
  return changed;
}

function settlePendingTurnAgentTurnIdObservation(activeTurn: PendingTurn): void {
  // A turn id first revealed by a terminal notification is useful transcript identity, but it
  // is no longer an actionable steer target. Release any waiter without dispatching a stale steer.
  activeTurn.agentTurnIdObservation.settle(null);
}

function pendingProviderPromptHasDeliveryIdentity(
  pending: PendingProviderPrompt,
): boolean {
  return pending.localInputIds.length > 0
    || pending.userMessageSeq !== null
    || pending.userMessageSeqs.length > 0;
}

function createErrorFromAppServerNotification(
  value: unknown,
  sourceAccountIdentity: CodexProviderOperationIdentity | null,
  providerConnectionId?: string | null,
  turnRateLimits?: unknown,
): Error {
  return createCodexAppServerTurnFailure({
    value,
    providerConnectionId,
    turnRateLimits,
    sourceAccountIdentity,
  });
}

function createCodexRuntimeEvent(
  target: CodexAppServerRuntimeTarget,
  event: CodexAppServerEventInput,
  emittedAtMs = Date.now(),
): CodexAppServerEvent {
  return {
    ...event,
    ...(target.happierSessionId !== undefined
      ? { sessionId: target.happierSessionId }
      : { executionRunId: target.executionRunId }),
    emittedAtMs,
  } as CodexAppServerEvent;
}

const CODEX_NATIVE_SANDBOX_UNAVAILABLE_WARNINGS = new Set([
  "Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.",
  "Codex's Linux sandbox uses bubblewrap, which is not supported on WSL1 because WSL1 cannot create the required user namespaces. Use WSL2 for sandboxed shell commands.",
]);

function isCodexNativeSandboxUnavailableWarning(summary: string): boolean {
  return CODEX_NATIVE_SANDBOX_UNAVAILABLE_WARNINGS.has(summary);
}

export function createCodexAppServerRuntime(
  params: CodexAppServerRuntimeParams,
): CodexAppServerRuntime {
  if (params.appServerTransport === 'daemonProxy' && Object.keys(params.mcpToolPolicy ?? {}).length > 0) {
    throw new PluginError({ code: 'codex_mcp_tool_policy_unsupported_transport',
      message: 'Codex daemon proxy cannot apply MCP tool filters to its already-running server.' });
  }
  const mcpServers = normalizeMcpServers(params.mcpServers);
  const readRuntimeProcessEnv = (): Readonly<Record<string, string | undefined>> =>
    params.processEnv ?? params.host.baseProcessEnv;
  const configuredMcpServers = readCodexMcpServerKeysFromConfigToml(readRuntimeProcessEnv());
  const mcpServerKeys = assignInjectedServerKeys(listCodexAppServerMcpServerNames(mcpServers, params.toolRestriction),
    configuredMcpServers.map(({ key }) => key));
  const wireKeysByNativeKey = new Map([...mcpServerKeys].map(([wireName, nativeName]) => [nativeName, wireName]));
  const resolveMcpServerName = (nativeName: string) => resolveCodexMcpWireServerName(nativeName, wireKeysByNativeKey);
  const captureMcpDiscovery = (appServerClient: DisposableCodexAppServerClient, threadId: string): void => {
    if (params.happierSessionId === undefined) return;
    const managedServers = [...mcpServerKeys].filter(([wireName]) => !isFirstPartyHappierMcpBridgeServerName(wireName));
    if (managedServers.length === 0) return;
    // The 0.162.1 App Server contract documents threadId, serverName and toolsAndAuthOnly.
    // https://github.com/openai/codex/blob/rust-v0.162.1/codex-rs/app-server/README.md#mcp-server-capabilities
    // Older servers can ignore those fields and enumerate ambient inventory.
    const version = parseCodexCliStableVersion(appServerClient.launchFeatures.nativeVersion ?? '');
    const scopedStatusSupported = version
      && (version.major > 0 || version.minor > 162 || (version.minor === 162 && version.patch >= 1));
    const canReadScopedStatus = params.appServerTransport !== 'daemonProxy' && scopedStatusSupported;
    // Discovery may await optional startup, so keep it off the Session open path.
    void Promise.all(managedServers.map(async ([wireName, injectedKey]) => {
      const identity = { wireName, injectedKey };
      if (!canReadScopedStatus) return { ...identity, refusalCode: 'codex_mcp_scoped_status_unavailable' };
      const response = await appServerClient.request('mcpServerStatus/list', {
        threadId, serverName: injectedKey, detail: 'toolsAndAuthOnly',
      }).catch(() => null);
      const data = readRecord(response)?.data;
      if (!Array.isArray(data)) return { ...identity, refusalCode: 'codex_mcp_status_unavailable' };
      const status = data.map(readRecord).find(row => row?.name === injectedKey);
      if (!status) return { ...identity, refusalCode: 'codex_mcp_server_not_reported' };
      const tools = readRecord(status.tools);
      if (status.runtimeStatus !== 'connected' || status.toolsError || !tools) {
        return { ...identity, refusalCode: 'codex_mcp_tools_unavailable' };
      }
      return { ...identity, stage: 'discovered', toolCount: Object.keys(tools).length };
    })).then(servers => {
      params.host.logger.debug('Codex startup phase', {
        phase: 'mcp_discovery', sessionId: params.happierSessionId, servers,
      });
    });
  };
  const hostFunctionNamespace = resolveCodexHostFunctionNamespace(params.toolRestriction);
  const runtimeTargetId = params.happierSessionId !== undefined
    ? params.happierSessionId
    : params.executionRunId;
  const nativeAttachmentThreadName = `Happier session ${runtimeTargetId}`;
  const apiKeyOperationIdentity = !params.initialProviderConnectionId
    && usesCodexOpenAiApiKey(params.initialProviderBinding?.modelProvider)
    ? readCodexOpenAiApiKeyOperationIdentity(readRuntimeProcessEnv())
    : null;
  let clientPromise: Promise<DisposableCodexAppServerClient> | null = null;
  let client: DisposableCodexAppServerClient | null = null;
  /** The current client's Session config overrides, bound on every thread/start and thread/resume. */
  let clientThreadConfig: Record<string, JsonValue> = {};
  // Keep native disable entries in the launch config while withholding host skill roots from text tasks.
  const withholdSkills = isCodexTextOnlyToolRestriction(params.toolRestriction);
  let currentSkills = withholdSkills ? undefined : params.skills;
  let skillsDelivered = !withholdSkills && (params.appServerTransport === 'daemonProxy' || currentSkills) ? false : undefined;
  let handleAsyncQuestionNotification: ((raw: unknown) => boolean) | null = null;
  let threadId: string | null = readExactCodexProviderSessionId(params.initialProviderSessionId);
  let goalObservationState: 'reading' | 'unobserved' | 'observed' = 'reading';
  let nativeGoalStatus: string | null = null;
  let confirmedThreadPermission: Pick<PendingTurn,
    'threadId' | 'nativeRunningPermissionMode' | 'nativeApprovalPolicyAtStart' | 'approvalsReviewer'> | null = null;
  const recordGoalStatus = (goal: CodexGoalPayload): Promise<void> | undefined => {
    if (goal.kind === 'malformed') return;
    const wasActive = nativeGoalStatus === 'active';
    nativeGoalStatus = goal.kind === 'present' && typeof goal.goal.status === 'string' ? goal.goal.status : null;
    if (!wasActive && nativeGoalStatus === 'active' && client && threadId) {
      return sendCurrentPolicyToThread(client, threadId).catch((error: unknown) => {
        params.host.logger.warn('Codex Goal thread policy update after activation failed', {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      });
    }
  };
  const observeGoal = async (goal: CodexGoalPayload): Promise<void> => {
    const policyUpdate = recordGoalStatus(goal);
    await params.observeGoal?.(goal);
    await policyUpdate;
  };
  let goalSetNotifications: CodexGoalPayload[] | undefined;
  const observeGoalNotification = (goal: CodexGoalPayload): void => {
    if (goalSetNotifications) {
      goalSetNotifications.push(goal);
      return;
    }
    void observeGoal(goal).catch((error: unknown) => {
      params.host.logger.debug('Codex app-server goal notification publication failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    });
  };
  const setNativeGoal: typeof setCodexGoal = async (goalClient, targetThreadId, mutation, signal) => {
    if (mutation.status === 'active' || (mutation.status === undefined && mutation.objective !== undefined && nativeGoalStatus === null)) {
      await sendCurrentPolicyToThread(goalClient, targetThreadId, signal);
    }
    const notifications: CodexGoalPayload[] = [];
    goalSetNotifications = notifications;
    let acknowledged: CodexGoalPayload | undefined;
    try {
      const response = await setCodexGoal(goalClient, targetThreadId, mutation, signal);
      acknowledged = readCodexGoalPayload(response);
      return response;
    } finally {
      goalSetNotifications = undefined;
      // App Server broadcasts a copy of the exact set reply; dispatch can deliver the
      // notification first. Publish other observations before the acknowledged write.
      for (const notification of notifications) {
        if (!isDeepStrictEqual(notification, acknowledged)) observeGoalNotification(notification);
      }
      if (acknowledged) await recordGoalStatus(acknowledged);
    }
  };
  const reactivateUsageLimitedGoalAfterSuccessfulTurn = async (completedThreadId: string): Promise<void> => {
    if (nativeGoalStatus !== 'usageLimited' || disposed || threadId !== completedThreadId) return;
    try {
      const goalClient = await ensureClient();
      const goal = readCodexGoalPayload(await goalClient.request('thread/goal/get', { threadId: completedThreadId }));
      if (disposed || threadId !== completedThreadId) return;
      await observeGoal(goal);
      // A fresh provider read preserves an intervening Pause, Complete or Clear.
      if (goal.kind !== 'present' || goal.goal.status !== 'usageLimited'
        || nativeGoalStatus !== 'usageLimited' || disposed || threadId !== completedThreadId) return;
      await sendCurrentPolicyToThread(goalClient, completedThreadId);
      if (nativeGoalStatus !== 'usageLimited' || disposed || threadId !== completedThreadId) return;
      const updated = await setCodexGoal(goalClient, completedThreadId, { status: 'active' });
      if (!disposed && threadId === completedThreadId) await observeGoal(readCodexGoalPayload(updated));
    } catch (error) {
      params.host.logger.warn('Codex usage-limit Goal reactivation failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  };
  const readAndPublishGoalSnapshot = async (goalClient: DisposableCodexAppServerClient, observedThreadId: string): Promise<void> => {
    goalObservationState = 'reading';
    // Requested launch scope is distinct from this plugin process's scope; the host
    // Exec boundary can still apply its admitted environment. Keep Goal and
    // credential contents out of this local diagnostic.
    const goalReadScope = {
      threadId: observedThreadId,
      initialThreadId: readExactCodexProviderSessionId(params.initialProviderSessionId),
      requestedCodexHome: resolveCodexHome(readRuntimeProcessEnv()),
      requestedSqliteHome: readRuntimeProcessEnv().CODEX_SQLITE_HOME ?? null,
      pluginProcessCodexHome: resolveCodexHome(process.env),
      transport: params.appServerTransport ?? (params.appServerEndpoint ? 'unixWebSocket' : 'stdio'),
    };
    try {
      // ThreadResumeResponse has no Goal field. An explicit native read,
      // including goal:null, establishes the reopened source's initial state.
      const goal = readCodexGoalPayload(await goalClient.request('thread/goal/get', { threadId: observedThreadId }));
      goalObservationState = goal.kind === 'malformed' ? 'unobserved' : 'observed';
      params.host.logger.debug('Codex app-server initial goal read', { ...goalReadScope, kind: goal.kind,
        goalThreadId: goal.kind === 'present' ? readExactCodexProviderSessionId(goal.goal.threadId) : null });
      if (goal.kind !== 'malformed') await observeGoal(goal);
    } catch (error) {
      goalObservationState = 'unobserved';
      params.host.logger.debug('Codex app-server initial goal read failed', {
        ...goalReadScope,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  };
  let currentModelId: string | null = trimStringValue(params.initialModelId);
  // Native thread readback can supply a model without a Happier selection.
  let hasExplicitModelSelection = currentModelId !== null && currentModelId !== 'default';
  // A conversation keeps the model it last ran on, so going back to Codex's own default must name that model.
  let ownDefaultModelRequested = false;
  let currentNativeModelProvider: string | null = null;
  let currentNativeAuthType: CodexActiveProviderAccount['authType'];
  let currentCollaborationModeId: string | null = trimStringValue(params.initialCollaborationModeId);
  let resumedCollaborationModeId: string | null = null;
  let currentCollaborationModePayload: Readonly<{
    mode: string;
    settings: Readonly<{
      model: string;
      reasoning_effort: string | null;
      developer_instructions: null;
    }>;
  }> | null = null;
  const collaborationModeSelectionCache = new Map<
    string,
    NonNullable<ReturnType<typeof resolveCodexAppServerCollaborationModeSelection>>
  >();
  const providerDisablesReasoning =
    params.initialProviderBinding?.config.model_reasoning_effort === 'none';
  // Provider model changes follow restart_session, so both native factories
  // retain these exact model facts for this runtime's lifetime.
  const providerReasoningEffortOption = params.initialProviderModel
    ? readProviderReasoningEffortOption(params.initialProviderModel)
    : null;
  let currentReasoningEffort: string | null = null;
  let nativeThreadEffort: Readonly<{ modelId: string; value: string }> | null = null;
  // Every update repeats the options, so only a new choice can be refused.
  let requestedReasoningEffort: string | null = null;
  let currentServiceTier: string | null = null;
  let modelsSnapshot: AgentSessionModelsSnapshot = { models: null,
    ...(readRuntimeProcessEnv()[CODEX_NATIVE_UPSTREAM_CONFIG_ENV] ? { catalogConfidence: 'account_unverified' as const } : {}) };
  const modelListeners = new Set<(snapshot: AgentSessionModelsSnapshot) => void>();
  // Every route reports native model readback. Provider catalog membership
  // stays with its authorized owner; native discovery runs only on native routes.
  const modelsBinding = params.host.models?.bind({
    read: () => modelsSnapshot,
    subscribe(listener) {
      modelListeners.add(listener);
      return { dispose: () => { modelListeners.delete(listener); } };
    },
  });
  let modesSnapshot: AgentSessionModesSnapshot = { modes: null };
  const modeListeners = new Set<(snapshot: AgentSessionModesSnapshot) => void>();
  const modesBinding = params.host.modes?.bind({
    read: () => modesSnapshot,
    subscribe(listener) {
      modeListeners.add(listener);
      return { dispose: () => { modeListeners.delete(listener); } };
    },
  });
  const publishCurrentMode = (modeId: string): void => {
    if (modesSnapshot.currentModeId === modeId) return;
    modesSnapshot = { ...modesSnapshot, currentModeId: modeId, observedAt: Date.now() };
    for (const listener of modeListeners) listener(modesSnapshot);
  };
  const publishCurrentModel = (
    observedModelId: string | null,
    requestedModelId: string | null = null,
    appliedEffort?: string | null,
  ): void => {
    const modelId = observedModelId ?? requestedModelId;
    if (!modelId) return;
    const sameModel = modelsSnapshot.currentModelId === modelId;
    const evidence = observedModelId || (sameModel && modelsSnapshot.currentModelEvidence === 'provider_observed')
      ? 'provider_observed' : 'request_ack';
    const { currentReasoningEffort: previousEffort, ...snapshot } = modelsSnapshot;
    const connectionId = params.initialProviderConnectionId;
    const value = appliedEffort === undefined ? previousEffort?.value ?? null : appliedEffort;
    const currentReasoningEffort = connectionId && providerReasoningEffortOption
      && modelId === params.initialProviderModel?.id && evidence === 'provider_observed'
      ? previousEffort?.value === value ? previousEffort : { modelId, providerConnectionId: connectionId, value }
      : undefined;
    let models = snapshot.models;
    if (!params.initialProviderBinding && appliedEffort && models) {
      // The acknowledged turn can change the native catalog's current effort without reopening the thread.
      const modelIndex = models.findIndex(model => model.id === modelId);
      const model = models[modelIndex];
      const options = model?.modelOptions;
      const optionIndex = options?.findIndex(option => option.id === CODEX_APP_SERVER_REASONING_EFFORT_CONFIG_OPTION_ID) ?? -1;
      const option = options?.[optionIndex];
      if (model && options && option && option.currentValue !== appliedEffort) {
        const modelOptions = options.slice();
        modelOptions[optionIndex] = { ...option, currentValue: appliedEffort };
        const updatedModels = models.slice();
        updatedModels[modelIndex] = { ...model, modelOptions };
        models = updatedModels;
      }
    }
    if (sameModel && modelsSnapshot.currentModelEvidence === evidence && previousEffort === currentReasoningEffort && models === snapshot.models) return;
    modelsSnapshot = { ...snapshot, models, currentModelId: modelId, currentModelEvidence: evidence,
      ...(currentReasoningEffort ? { currentReasoningEffort } : {}) };
    for (const listener of modelListeners) listener(modelsSnapshot);
  };
  let currentPermissionPolicyOverride: CodexAppServerPolicy | null = null;
  let currentWorkspaceWrites = params.initialWorkspaceWrites;
  let currentPermissionMode = params.initialPermissionMode;
  let hasServiceTierOverride = false;
  let permissionSupport: CodexAppServerPermissionSupport = 'unknown';
  let nativeWorkspaceAccess: Readonly<Record<string, unknown>> | undefined;
  let nativeSandboxUnavailable = false;
  let ownerDefaultThreadResetUnavailable = false;
  let ownerDefaultThreadResetPrepared = false;
  let publishedThreadId: string | null = null;
  // Realtime acceptance can publish an identity without persisting a native-resumable rollout.
  let nativeReadyThreadId: string | null = null;
  let nativeTranscript: Readonly<{ threadId: string; path: string }> | null = null;
  let forkedThreadId: string | null = null;
  let ephemeralThreadId: string | null = null;
  let turnSeq = 0;
  let pendingTurn: PendingTurn | null = null;
  let settledPromptCache: Readonly<{ threadId: string; nativeTurnId: string; lastUseAtMs: number }> | null = null;
  let connectedServiceAuthApplyTail: Promise<void> = Promise.resolve();
  let connectedServiceAuthApplyCount = 0;
  // Keep the existing terminal fence's original host correlation for late native tool results.
  const terminatedProviderTurnIds = new Map<string, string>();
  let terminalPendingTurnFailure: Error | null = null;
  let active = false;
  let lastActivityAtMs: number | null = null;
  let disposed = false;
  let hostReleasePromise: Promise<void> | undefined;
  let unexpectedExitObserved = false;
  let startedEmptyThreadWithoutExplicitModel = false;
  let startedEmptyThreadPolicyKey: string | null = null;
  let backgroundCompletion: Promise<void> | null = null;
  let activeChatGptAuthTokensRefreshSelection: CodexConnectedServiceRefreshSelection | null =
    resolveCodexConnectedServiceRefreshSelectionFromEnv(readRuntimeProcessEnv());
  const assertToolRestrictionProviderSupported = (): void => {
    if (params.toolRestriction?.unlistedTools === 'deny' && params.initialProviderBinding
      && (mcpServerKeys.size > 0 || params.functionTools?.length)) {
      throw new PluginError({ code: 'codex_tool_restriction_unsupported_auth', message: 'Codex MCP confinement requires native tool-mode evidence unavailable from this Provider binding.' });
    }
  };
  let activeChatGptAccessTokenFingerprint: string | null = null;
  let appliedChatGptAccessTokens: Readonly<{ accessToken: string; accountId: string }> | null = null;
  let scheduledCredentialRenewal: CodexScheduledCredentialRenewal | null = null;
  let activeCredentialRefused = false;
  let nativeAuthRefreshesInFlight = 0;
  let clientHasExternalAuthTokens = false;
  let latestConnectedServiceRuntimeIdentity: CodexConnectedServiceRuntimeIdentity | null = null;
  let publishedProvisionalProviderAccountUsageRecordId: string | null = null;
  const pendingProviderPrompts = new Set<PendingProviderPrompt>();
  const runtimeSubscribers = new Set<(event: CodexAppServerEvent) => void>();
  const resolveCurrentPolicy = (
    policy: CodexAppServerPolicy | null = currentPermissionPolicyOverride ?? params.resolveCurrentPolicy?.() ?? null,
  ): CodexAppServerPolicy | null => {
    if (policy?.approvalPolicy !== 'never' || !Object.entries(params.mcpToolPolicy ?? {}).some(([name, server]) =>
      mcpServerKeys.has(name)
      && (server.unlisted !== 'deny' || Object.values(server.tools).some(setting => setting === 'ask' || setting === 'allow')))) {
      return policy;
    }
    // Codex 0.162.1 refuses prompted MCP calls under `never` before the host
    // can enforce its live tool policy. Admit only MCP approval requests;
    // retain the native sandbox and denial of every other approval category.
    return { ...policy, approvalPolicy: { granular: {
      sandbox_approval: false, rules: false, mcp_elicitations: true,
      request_permissions: false, skill_approval: false,
    } } };
  };

  const ensureNativeWorkspaceAccess = async (
    appServerClient: Pick<DisposableCodexAppServerClient, 'request'>,
    policy: CodexAppServerPolicy | null,
  ): Promise<void> => {
    if (policy?.sandbox === 'workspace-write' && !nativeWorkspaceAccess) {
      nativeWorkspaceAccess = await appServerClient.request('config/read', { cwd: params.directory, includeLayers: false })
        .then(readCodexNativeWorkspaceAccess, () => undefined);
    }
  };

  const sendCurrentPolicyToThread = async (
    goalClient: Pick<DisposableCodexAppServerClient, 'request' | 'allowsAutoReview'>,
    targetThreadId: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    let choice: ReturnType<typeof resolveCurrentPolicy>;
    let policy: typeof choice;
    let selectedMode: AgentPermissionIntentV1;
    do {
      choice = resolveCurrentPolicy();
      selectedMode = normalizeAcpPermissionIntent(currentPermissionMode);
      await ensureNativeWorkspaceAccess(goalClient, choice);
      policy = await resolveCodexAppServerApprovalReviewer(choice, goalClient);
      // The person can choose again while Codex reads its configuration.
    } while (!isDeepStrictEqual(choice, resolveCurrentPolicy()));
    if (!policy) return;
    // Codex starts Goal turns from the thread settings without a Happier prompt.
    const previous = confirmedThreadPermission;
    const next = {
      threadId: targetThreadId,
      nativeRunningPermissionMode: policy.sandbox === 'read-only' ? 'read-only' as const : selectedMode,
      nativeApprovalPolicyAtStart: trimStringValue(policy.approvalPolicy) ?? undefined,
      approvalsReviewer: policy.approvalsReviewer ?? 'user' as const,
    };
    // Sending the same settings again leaves no doubt about what the thread runs.
    if (threadId === targetThreadId && client === goalClient && !isDeepStrictEqual(previous, next)) {
      confirmedThreadPermission = null;
    }
    try {
      await goalClient.request('thread/settings/update', {
        threadId: targetThreadId,
        approvalsReviewer: 'user',
        ...buildCodexAppServerLegacyPermissionParams({ policy, target: 'turn', nativeWorkspaceAccess }),
      }, { signal });
    } catch (error) {
      if (threadId === targetThreadId && client === goalClient && confirmedThreadPermission === null
        && readJsonRpcApplicationRejection(error)?.method === 'thread/settings/update') {
        confirmedThreadPermission = previous;
      }
      throw error;
    }
    if (threadId === targetThreadId && client === goalClient) {
      confirmedThreadPermission = next;
    }
  };

  const readHostOwnedAuthTokens = async () => appliedChatGptAccessTokens
    ? { ...appliedChatGptAccessTokens, idToken: null, accountLabel: latestConnectedServiceRuntimeIdentity?.accountLabel ?? null }
    : await readCodexAuthTokensFromNativeHome(params.host.nativeHome);
  const recordAppliedChatGptAccessTokens = (accessToken: string, accountId: string): void => {
    // This process's accepted access material, not its immutable launch home,
    // serves subsequent native authentication and account-scoped observations.
    appliedChatGptAccessTokens = { accessToken, accountId };
    activeChatGptAccessTokenFingerprint = computeCodexAccessTokenFingerprint(accessToken);
    activeCredentialRefused = false;
  };
  const readHostOwnedAuthStoreProof = async () => {
    try {
      const bytes = (await params.host.nativeHome?.readFiles(['auth.json']))?.['auth.json'];
      if (!bytes) return { status: 'missing' } as const;
      return readCodexAuthStoreProviderAccountIdFromJson(
        JSON.parse(new TextDecoder().decode(bytes)) as unknown,
      );
    } catch {
      return { status: 'missing' } as const;
    }
  };
  const toolEventProjector = createCodexAppServerToolEventProjector({ mcpServerKeys });
  const pendingHappierTitleToolNamesByCallId = new Map<string, string>();
  const publishedGeneratedMediaItemIds = new Set<string>();
  const publishedProviderUserMessageIds = new Set<string>();

  const publishRuntimeEvent = (event: CodexAppServerEventInput, emittedAtMs?: number): void => {
    const payload = createCodexRuntimeEvent(params, event, emittedAtMs);
    for (const subscriber of runtimeSubscribers) subscriber(payload);
  };

  const publishSkillMentions = (turn: PendingTurn, input: readonly CodexAppServerTurnInputItem[]): void => {
    const reported = turn.reportedSkillNames ??= new Set<string>();
    const skills: Array<Readonly<{ name: string; path: string }>> = [];
    for (const item of input) {
      if (item.type !== 'skill' || reported.has(item.name)) continue;
      reported.add(item.name);
      skills.push({ name: item.name, path: item.path });
    }
    if (skills.length) publishRuntimeEvent({ kind: 'skill-usage', turnId: turn.sessionTurnId,
      ...(turn.agentTurnId ? { agentTurnId: turn.agentTurnId } : {}), skills });
  };

  const buildTurnToolCallKey = (turnId: string, callId: string): string => `${turnId}:${callId}`;

  const clearPendingHappierTitleToolNamesForTurn = (turnId: string): void => {
    const prefix = `${turnId}:`;
    for (const key of Array.from(pendingHappierTitleToolNamesByCallId.keys())) {
      if (key.startsWith(prefix)) pendingHappierTitleToolNamesByCallId.delete(key);
    }
  };

  const bufferedTranscriptSegments = new Map<string, BufferedTranscriptSegment>();

  const updateBufferedTranscriptSegment = (
    streamKey: string,
    kind: BufferedTranscriptSegment['kind'],
    sidechainId: string | null,
    text: string,
    mode: 'append' | 'override',
  ): void => {
    if (mode === 'append' && text.length === 0) return;
    const existing = bufferedTranscriptSegments.get(streamKey);
    bufferedTranscriptSegments.set(streamKey, {
      kind,
      sidechainId,
      text: mode === 'append' && existing?.kind === kind
        ? `${existing.text}${text}`
        : text,
      needsCommittedReconciliation: mode === 'override' || existing?.needsCommittedReconciliation === true,
    });
  };

  const publishBufferedTranscriptSegment = (
    streamKey: string,
    segment: BufferedTranscriptSegment,
    interruptedReason?: string,
  ): void => {
    if (!segment.needsCommittedReconciliation) return;
    publishRuntimeEvent({
      kind: 'transcript-agent-message-committed',
      agentId: 'codex',
      localId: `codex:${streamKey}`,
      ...(pendingTurn ? { turnId: pendingTurn.sessionTurnId } : {}),
      body: segment.kind === 'assistant'
        ? { type: 'message', message: segment.text }
        : { type: 'reasoning', message: segment.text },
      ...(segment.sidechainId ? { sidechainId: segment.sidechainId } : {}),
      meta: {
        source: 'codex-app-server-runtime',
        streamKey,
        ...(interruptedReason !== undefined ? { interruptedReason } : {}),
      },
    });
  };

  const flushBufferedTranscriptSegments = (args: Readonly<{
    reason: 'turn-end' | 'abort' | 'tool-call-boundary';
    interruptedReason?: string;
  }>): void => {
    const segments = Array.from(bufferedTranscriptSegments.entries());
    bufferedTranscriptSegments.clear();
    for (const [streamKey, segment] of segments) {
      publishBufferedTranscriptSegment(streamKey, segment,
        args.reason === 'abort' ? args.interruptedReason ?? 'app-server-turn-interrupted' : undefined);
    }
  };

  const assistantReasoningProjector = createCodexAppServerAssistantReasoningProjector({
    bridge: {
      appendAssistantDelta({ deltaText, streamKey, sidechainId, phase }) {
        updateBufferedTranscriptSegment(streamKey, 'assistant', sidechainId, deltaText, 'append');
        const activeTurn = pendingTurn;
        if (activeTurn) publishRuntimeEvent({
          kind: 'message-delta',
          turnId: activeTurn.sessionTurnId,
          messageId: `codex:${streamKey}`,
          delta: { text: deltaText, thinking: false },
          ...(phase ? { phase } : {}),
          ...(sidechainId ? { sidechainId } : {}),
        });
      },
      appendThinkingDelta({ deltaText, streamKey, sidechainId }) {
        updateBufferedTranscriptSegment(streamKey, 'reasoning', sidechainId, deltaText, 'append');
        const activeTurn = pendingTurn;
        if (activeTurn) publishRuntimeEvent({
          kind: 'message-delta',
          turnId: activeTurn.sessionTurnId,
          messageId: `codex:${streamKey}`,
          delta: { text: deltaText, thinking: true },
          ...(sidechainId ? { sidechainId } : {}),
        });
      },
      overrideAssistantText({ text, streamKey, sidechainId }) {
        updateBufferedTranscriptSegment(streamKey, 'assistant', sidechainId, text, 'override');
        const segment = bufferedTranscriptSegments.get(streamKey);
        if (segment) {
          bufferedTranscriptSegments.delete(streamKey);
          publishBufferedTranscriptSegment(streamKey, segment);
        }
      },
      overrideThinkingText({ text, streamKey, sidechainId }) {
        updateBufferedTranscriptSegment(streamKey, 'reasoning', sidechainId, text, 'override');
      },
      async flushAll(args) {
        flushBufferedTranscriptSegments(args);
      },
    },
  });

  const flushAssistantReasoningProjection = (reason: 'turn-end' | 'abort'): void => {
    void assistantReasoningProjector.flush(reason).catch((error: unknown) => {
      params.host.logger.debug('Codex app-server assistant transcript projection flush failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    });
  };

  const trackPendingProviderPrompt = (
    options: CodexAppServerSendOptions | undefined,
    steerTurn?: PendingTurn,
  ): PendingProviderPrompt => {
    const userMessageSeq = readRuntimeUserMessageSeq(options);
    const localInputIds = readRuntimeLocalInputIds(options);
    let providerAcceptance: PendingProviderAcceptance | null = null;
    if (steerTurn && localInputIds.length === 1) {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      });
      void promise.catch(() => undefined);
      providerAcceptance = { promise, settled: false, resolve, reject };
    }
    const pending = {
      localInputIds,
      hostTurnId: steerTurn?.sessionTurnId ?? readRuntimeTurnId(options),
      userMessageSeq,
      userMessageSeqs: readRuntimeUserMessageSeqs(options),
      providerAcceptance,
    };
    pendingProviderPrompts.add(pending);
    return pending;
  };

  const rejectProviderAcceptance = (acceptance: PendingProviderAcceptance | null, error: Error): void => {
    if (!acceptance || acceptance.settled) return;
    acceptance.settled = true;
    acceptance.reject(error);
  };

  const clearPendingProviderPrompt = (pending: PendingProviderPrompt | null, error?: Error): void => {
    if (!pending) return;
    pendingProviderPrompts.delete(pending);
    if (error) rejectProviderAcceptance(pending.providerAcceptance, error);
  };

  const clearAllPendingProviderPrompts = (error?: Error): void => {
    for (const pending of [...pendingProviderPrompts]) {
      clearPendingProviderPrompt(pending, error);
    }
  };

  const rejectPendingProviderAcceptancesForHostTurn = (
    hostTurnId: string,
    error: Error,
  ): void => {
    for (const pending of [...pendingProviderPrompts]) {
      if (pending.hostTurnId === hostTurnId) clearPendingProviderPrompt(pending, error);
    }
  };

  const invalidatePromptCacheEvidence = (): void => {
    settledPromptCache = null;
    if (pendingTurn) pendingTurn.promptCache = undefined;
  };

  const invalidatePendingProviderOperationIdentity = (): void => {
    invalidatePromptCacheEvidence();
    currentNativeAuthType = undefined;
    if (!pendingTurn) return;
    pendingTurn.providerOperationIdentity = null;
    pendingTurn.providerAccountScope = undefined;
    pendingTurn.rateLimits = undefined;
  };

  const readLiveProviderAccount = async (): Promise<CodexActiveProviderAccount | null> => {
    try {
      const identityBeforeRead = latestConnectedServiceRuntimeIdentity;
      const liveAccount = readCodexActiveProviderAccount(await (await ensureClient()).request(
        'account/read',
        undefined,
        { timeoutMs: null },
      ));
      if (latestConnectedServiceRuntimeIdentity === identityBeforeRead) {
        if (currentNativeAuthType !== undefined && currentNativeAuthType !== liveAccount.authType) invalidatePromptCacheEvidence();
        currentNativeAuthType = liveAccount.authType;
      }
      if (latestConnectedServiceRuntimeIdentity === identityBeforeRead
        && isCodexRequestUsageIdentityContradicted(identityBeforeRead, liveAccount)) {
        // Negative native evidence withdraws both the current attempt and future
        // dispatch proof. A later matching read cannot restore the old attempt.
        invalidatePendingProviderOperationIdentity();
        latestConnectedServiceRuntimeIdentity = null;
      }
      return liveAccount;
    } catch (error) {
      params.host.logger.debug('Codex app-server live account read failed for provider-account usage snapshot (ignored)', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return null;
    }
  };

  const runtimeIdentityMatchesActiveSelection = (
    identity: CodexConnectedServiceRuntimeIdentity,
  ): boolean => {
    const selection = activeChatGptAuthTokensRefreshSelection;
    if (!selection) return true;
    if (selection.kind === 'group') {
      return identity.profileId === selection.activeProfileId
        && identity.groupId === selection.groupId
        && identity.generation === selection.generation;
    }
    return identity.profileId === selection.profileId && identity.groupId === null;
  };

  const refreshLiveAccountRuntimeIdentity = async (): Promise<CodexConnectedServiceRuntimeIdentity | null> => {
    const identityBeforeRead = latestConnectedServiceRuntimeIdentity;
    const liveProviderAccount = await readLiveProviderAccount();
    if (latestConnectedServiceRuntimeIdentity !== identityBeforeRead) return null;
    const liveRuntimeIdentity = liveProviderAccount
      ? buildCodexLiveAccountRuntimeIdentity({
          liveProviderAccount,
          currentSelection: activeChatGptAuthTokensRefreshSelection,
          previousIdentity: identityBeforeRead,
        })
      : null;
    if (liveRuntimeIdentity) {
      latestConnectedServiceRuntimeIdentity = liveRuntimeIdentity;
    }
    return liveRuntimeIdentity;
  };

  const readRateLimitResetCreditsRaw = async (
    _env: Readonly<Record<string, string | undefined>>,
  ): Promise<unknown> => {
    const authTokens = await readHostOwnedAuthTokens();
    const accessToken = authTokens.accessToken ?? authTokens.idToken;
    if (!accessToken) return undefined;
    if (!params.host.fetchRateLimitResetCredits) return undefined;
    try {
      return await params.host.fetchRateLimitResetCredits({
        accessToken,
        accountId: authTokens.accountId,
      });
    } catch (error) {
      params.host.logger.debug('Codex app-server reset-credit usage snapshot fetch failed (ignored)', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    }
  };

  const hasManagedAccountUsage = (): boolean => Boolean(params.connectedAccountService
    || activeChatGptAuthTokensRefreshSelection || clientHasExternalAuthTokens || latestConnectedServiceRuntimeIdentity);

  const recordProviderAccountUsageSnapshot = async (
    rawSnapshot: unknown,
    options: RecordProviderAccountUsageSnapshotOptions,
  ): Promise<void> => {
    const service = params.host.accountUsage;
    if (!service) return;
    const env = readRuntimeProcessEnv();
    const codexHome = resolveCodexHome(env);
    const observedAtMs = Date.now();
    try {
      const identityBeforeLiveRead = options.operationIdentity;
      let forceProvisional = latestConnectedServiceRuntimeIdentity !== identityBeforeLiveRead
        || connectedServiceAuthApplyCount > 0 && identityBeforeLiveRead === null
        || (identityBeforeLiveRead
          ? !runtimeIdentityMatchesActiveSelection(identityBeforeLiveRead)
          : hasManagedAccountUsage());
      const liveProviderAccount = options.includeLiveAccountIdentity === true && !forceProvisional
        ? await readLiveProviderAccount()
        : null;
      let appliedIdentity = identityBeforeLiveRead;
      if (forceProvisional || latestConnectedServiceRuntimeIdentity !== identityBeforeLiveRead) {
        appliedIdentity = null;
        forceProvisional = true;
      } else if (liveProviderAccount) {
        const verifiedIdentity = buildCodexLiveAccountRuntimeIdentity({
          liveProviderAccount,
          currentSelection: activeChatGptAuthTokensRefreshSelection,
          previousIdentity: identityBeforeLiveRead,
        });
        if (verifiedIdentity) {
          appliedIdentity = verifiedIdentity;
        } else {
          appliedIdentity = null;
          forceProvisional = true;
        }
      }
      const identityFence = latestConnectedServiceRuntimeIdentity;
      const rawResetCredits = options.includeResetCreditInventory === false
        ? undefined
        : await readRateLimitResetCreditsRaw(env);
      const authStoreProviderAccountIdProof = !appliedIdentity && !forceProvisional
        ? await readHostOwnedAuthStoreProof()
        : null;
      if (latestConnectedServiceRuntimeIdentity !== identityFence
        || (appliedIdentity ? !runtimeIdentityMatchesActiveSelection(appliedIdentity) : hasManagedAccountUsage())) {
        appliedIdentity = null;
        forceProvisional = true;
      }
      const sourceAddress = appliedIdentity
        ? { serviceId: appliedIdentity.serviceId, expectedProfileId: appliedIdentity.profileId }
        : null;
      const sourceContext = sourceAddress ? await service.resolveSourceContext(sourceAddress) : null;
      const provisionalDiscriminator = buildCodexProviderAccountUsageProvisionalDiscriminator({
        sourceContext,
        happierSessionId: runtimeTargetId,
        codexHome,
      });
      const subject = appliedIdentity
        ? {
            providerId: CODEX_ACCOUNT_USAGE_PROVIDER_ID,
            kind: 'providerSubject' as const,
            accountSubjectId: appliedIdentity.providerAccountId,
            proof: 'connected_service_provider_account_id' as const,
          }
        : resolveCodexUsageSubjectRef({
            ...(forceProvisional ? {} : { authStoreProviderAccountIdProof }),
            // A connection-wide report may belong to a helper or an earlier login.
            // Keep its key distinct from the provisional key that can be adopted.
            provisionalDiscriminator: forceProvisional ? `uncorrelated:${provisionalDiscriminator}` : provisionalDiscriminator,
          });
      const snapshot = mapCodexRateLimitSnapshotToProviderAccountUsageSnapshot({
        subject,
        rawSnapshot,
        rawResetCredits: forceProvisional ? undefined : rawResetCredits,
        observedAtMs,
        fetchedAtMs: observedAtMs,
        accountLabel: appliedIdentity?.accountLabel ?? null,
      });
      const ordinaryUsageAllowed = readCodexOrdinaryUsageAllowed(rawSnapshot);
      const result = await service.recordSnapshot({
        snapshot,
        ...(ordinaryUsageAllowed === null ? {} : { ordinaryUsageAllowed }),
        ...(options.policyDisposition ? { policyDisposition: options.policyDisposition } : {}),
        ...(sourceContext && sourceAddress && appliedIdentity && (sourceContext.groupId ?? null) === appliedIdentity.groupId
          ? {
              source: sourceAddress,
              ...(appliedIdentity.credentialFingerprint ? { credentialProof: {
                providerAccountId: appliedIdentity.providerAccountId,
                credentialFingerprint: appliedIdentity.credentialFingerprint,
              } } : {}),
            }
          : {}),
      });
      if (result.status !== 'recorded') {
        params.host.logger.debug('Codex app-server provider-account usage snapshot was not recorded', {
          status: result.status,
          reason: 'reason' in result ? result.reason : null,
        });
        return;
      }
      if (forceProvisional) return;
      if (subject.kind === 'provisionalLocalSubject') {
        if (!hasManagedAccountUsage() && connectedServiceAuthApplyCount === 0) {
          publishedProvisionalProviderAccountUsageRecordId = buildAgentAccountUsageRecordId(snapshot.recordKey);
        }
        return;
      }
      const provisionalRecordId = publishedProvisionalProviderAccountUsageRecordId;
      publishedProvisionalProviderAccountUsageRecordId = null;
      if (!provisionalRecordId || appliedIdentity || hasManagedAccountUsage()) return;
      const adoptionResult = await service.adoptProvisionalRecord({
        adoption: {
          fromRecordId: provisionalRecordId,
          toRecordId: buildAgentAccountUsageRecordId(snapshot.recordKey),
          stableRecordKey: snapshot.recordKey,
          proof: subject.proof === 'auth_store_chatgpt_account_id'
            ? { kind: 'id_token_account_id', issuer: 'chatgpt' }
            : { kind: 'provider_account_id_match' },
          observedAtMs,
        },
      });
      if (adoptionResult.status !== 'adopted' && adoptionResult.status !== 'already_adopted') {
        params.host.logger.debug('Codex app-server provider-account usage adoption was not applied', {
          status: adoptionResult.status,
          reason: 'reason' in adoptionResult ? adoptionResult.reason : null,
        });
      }
    } catch (error) {
      params.host.logger.debug('Codex app-server provider-account usage recording failed (ignored)', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  };

  const publishImmediateProviderAccountUsageSnapshot = async (
    operationIdentity: CodexConnectedServiceRuntimeIdentity | null,
  ): Promise<void> => {
    try {
      const appServerClient = await ensureClient();
      if (operationIdentity && latestConnectedServiceRuntimeIdentity !== operationIdentity) return;
      const result = await readCodexRuntimeRateLimitsSnapshot(appServerClient);
      await recordProviderAccountUsageSnapshot(result.rawSnapshot, {
        operationIdentity,
        includeLiveAccountIdentity: true,
        policyDisposition: 'evidence_only',
      });
    } catch (snapshotError) {
      params.host.logger.debug('Codex app-server immediate quota usage snapshot failed (ignored)', {
        errorName: snapshotError instanceof Error ? snapshotError.name : typeof snapshotError,
      });
    }
  };

  let pendingChatGptRefreshAttempt: Readonly<{
    expectedCredentialRevision: string;
    refreshAttemptId: string;
  }> | null = null;

  const refreshChatGptAuthTokens = async (requestParams: unknown, nativeClient: DisposableCodexAppServerClient): Promise<unknown> => {
    // An auth transition inside one native attempt can combine accounts.
    // No end-state comparison (including A -> B -> A) restores that proof.
    invalidatePendingProviderOperationIdentity();
    const refreshTurn = pendingTurn;
    const renewalBeforeNativeRefresh = scheduledCredentialRenewal;
    const selection = activeChatGptAuthTokensRefreshSelection;
    if (!selection) {
      throw new Error('connected_service_chatgpt_refresh_selection_unavailable');
    }
    const refreshRuntimeAuth = params.host.refreshRuntimeAuth;
    if (!refreshRuntimeAuth) {
      throw new Error('connected_service_chatgpt_refresh_unavailable');
    }
    const refusedAccount = latestConnectedServiceRuntimeIdentity;
    const expectedCredentialRevision = refusedAccount?.credentialRevision ?? null;
    if (!expectedCredentialRevision) {
      throw new Error('connected_service_credential_revision_unavailable');
    }
    const refreshAttempt = pendingChatGptRefreshAttempt?.expectedCredentialRevision === expectedCredentialRevision
      ? pendingChatGptRefreshAttempt
      : Object.freeze({
          expectedCredentialRevision,
          refreshAttemptId: `codex-auth-refresh-${randomUUID()}`,
        });
    pendingChatGptRefreshAttempt = refreshAttempt;
    let refreshServiceResult: Awaited<ReturnType<NonNullable<
      CodexAppServerRuntimeHost['refreshRuntimeAuth']
    >>>;
    do {
      refreshServiceResult = await refreshRuntimeAuth({
        serviceId: 'openai-codex',
        refreshAttemptId: refreshAttempt.refreshAttemptId,
        selection,
        planType: readCodexChatGptAuthTokensPlanType(requestParams),
        ...(activeChatGptAccessTokenFingerprint
          ? { failingAccessTokenFingerprint: activeChatGptAccessTokenFingerprint }
          : {}),
        expectedCredentialRevision,
        reason: 'chatgpt_auth_tokens_refresh',
      });
    } while (isCodexChatGptAuthTokensRefreshPending(refreshServiceResult, refreshAttempt.refreshAttemptId));
    const refreshed = readCodexChatGptAuthTokensRefreshResult(refreshServiceResult);
    if (!refreshed) {
      const reason = 'reason' in refreshServiceResult ? refreshServiceResult.reason : null;
      // Preserve direct-profile withdrawal evidence when the host cannot renew it.
      const nativeRefusedProfile = refreshServiceResult.status === 'unavailable'
        && refreshServiceResult.reason === 'connected_service_session_refresh_forbidden'
        && readRecord(requestParams)?.reason === 'unauthorized' && refusedAccount?.groupId === null;
      const refusal = nativeRefusedProfile
        ? createErrorFromAppServerNotification({
          error: { codexErrorInfo: 'unauthorized' },
          runtimeAuthClassification: {
            kind: 'auth_expired', limitCategory: 'auth_invalid', source: 'structured_provider_error',
            serviceId: refusedAccount.serviceId, profileId: refusedAccount.profileId, groupId: null,
            expectedCredentialRevision, providerAccessWithdrawn: true, connectedServiceRecovery: 'unavailable',
          },
        }, refusedAccount)
        : reason ? createErrorFromAppServerNotification({
          error: { code: reason },
          ...(refreshServiceResult.status === 'failed' && refreshServiceResult.runtimeAuthClassification
            ? { runtimeAuthClassification: refreshServiceResult.runtimeAuthClassification }
            : {}),
        }, refusedAccount) : null;
      // A retry can lose access to the Home after it already reported a sign-in rejection.
      if (refreshTurn && refreshTurn === pendingTurn && refusal
        && (readCodexAppServerRuntimeIssueSource(refreshTurn.refusedRenewal) !== 'auth_error'
          || readCodexAppServerRuntimeIssueSource(refusal) === 'auth_error')) {
        const code = readCodexAppServerSafeErrorCode({ code: reason });
        if (code) {
          // Keep the host reason on the cause. The turn category comes from its account classification.
          const details = readRecord(readRecord(refusal)?.details);
          Object.assign(refusal, { details: {
            ...details,
            failureCause: { ...readCodexAppServerFailureCause(refusal), code },
          } });
        }
        refreshTurn.refusedRenewal = refusal;
      }
      params.host.logger.warn('Codex sign-in could not be renewed', refreshServiceResult.status === 'refreshed'
        ? { status: 'invalid_result' } : { status: refreshServiceResult.status, reason });
      throw new Error('connected_service_chatgpt_refresh_invalid_result');
    }
    if (refreshTurn && refreshTurn === pendingTurn) refreshTurn.refusedRenewal = undefined;
    pendingChatGptRefreshAttempt = null;
    if (scheduledCredentialRenewal === renewalBeforeNativeRefresh
      || scheduledCredentialRenewal?.credentialRevision === refreshed.credentialRevision) scheduledCredentialRenewal = null;
    recordAppliedChatGptAccessTokens(refreshed.accessToken, refreshed.chatgptAccountId);
    if (
      latestConnectedServiceRuntimeIdentity
      && latestConnectedServiceRuntimeIdentity.providerAccountId === refreshed.chatgptAccountId
    ) {
      latestConnectedServiceRuntimeIdentity = {
        ...latestConnectedServiceRuntimeIdentity,
        credentialFingerprint: activeChatGptAccessTokenFingerprint,
        credentialRevision: refreshed.credentialRevision,
        source: 'token_refresh',
      };
    }
    return {
      accessToken: refreshed.accessToken,
      chatgptAccountId: refreshed.chatgptAccountId,
      ...(refreshed.chatgptPlanType ? { chatgptPlanType: refreshed.chatgptPlanType } : {}),
    };
  };

  const publishThreadIdentity = (nextThreadId: string, isExistingResume = false): void => {
    const exactThreadId = readExactCodexProviderSessionId(nextThreadId);
    if (!exactThreadId) return;
    threadId = exactThreadId;
    if (!canPublishSessionResumeIdentity({
      isExistingResume,
      hasResumeEvidence: nativeReadyThreadId === exactThreadId,
    })) return;
    if (publishedThreadId === exactThreadId) return;
    publishedThreadId = exactThreadId;
    publishRuntimeEvent({
      kind: 'session-id-publish',
      publishedSessionId: exactThreadId,
      source: 'codex-app-server',
    });
  };

  const { activeInput } = params;
  const canSteerPrompt = (): boolean => !disposed && pendingTurn !== null
    && !pendingTurn.compaction && !pendingTurn.failureSettling && !pendingTurn.loginInterruption;
  let lastPublishedSteerAvailable: boolean | undefined;
  const publishSteerAvailability = (): void => {
    if (!activeInput) return;
    const steerAvailable = canSteerPrompt();
    if (lastPublishedSteerAvailable === steerAvailable) return;
    lastPublishedSteerAvailable = steerAvailable;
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
    } catch {
      // The host can retire the Session publication scope before native cleanup.
      params.host.logger.debug('Codex active-input status publication unavailable');
    }
  };

  const setActive = (nextActive: boolean): void => {
    active = nextActive;
    lastActivityAtMs = Date.now();
    publishSteerAvailability();
  };

  const notificationMatchesPendingTurn = (notificationParams: unknown): boolean => {
    const activeTurn = pendingTurn;
    if (!activeTurn) return false;
    const notificationThreadId = readThreadId(notificationParams) ?? activeTurn.threadId;
    if (notificationThreadId !== activeTurn.threadId) return false;
    const agentTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
      ?? readTurnId(notificationParams);
    return !agentTurnId || !activeTurn.agentTurnId || agentTurnId === activeTurn.agentTurnId;
  };

  const readProviderEventItemRole = (notificationParams: unknown): string | null => {
    const item = readProviderEventItemRecord(notificationParams);
    const role = trimStringValue(item?.role);
    return role ? role.toLowerCase() : null;
  };

  const correlateProviderUserMessage = (clientId: string, activeTurn: PendingTurn, currentAttempt = true): boolean => {
    if (activeTurn.providerPrompt?.localInputIds[0] === clientId) return true;
    for (const prompt of pendingProviderPrompts) {
      if (prompt.hostTurnId !== activeTurn.sessionTurnId || prompt.localInputIds[0] !== clientId) continue;
      const acceptance = prompt.providerAcceptance;
      if (acceptance && !acceptance.settled) {
        const answerItemId = currentAttempt ? activeTurn.openAnswerItemId : undefined;
        if (answerItemId) {
          (activeTurn.answerItemsInterruptedBySteer ??= new Set()).add(answerItemId);
        }
        acceptance.settled = true;
        acceptance.resolve();
      }
      return true;
    }
    return false;
  };

  const publishProviderNativeUserMessage = (
    notificationParams: unknown,
    activeTurn: PendingTurn,
    clientId: string | null,
  ): void => {
    const itemId = readProviderEventItemId(notificationParams);
    if (!itemId) return;
    // Match historical import's identity. After reconnect, the original App
    // input may already be in the transcript even though this runtime never sent it.
    const localId = clientId ?? `codex-app-server-user:${activeTurn.sessionTurnId}:${itemId}`;
    if (publishedProviderUserMessageIds.has(localId)) return;
    publishedProviderUserMessageIds.add(localId);
    const content = readProviderUserMessageContent(notificationParams);
    if (!content) params.host.logger.warn('Codex native user content could not be projected', {
      code: 'codex_native_user_content_unsupported',
    });
    publishRuntimeEvent({
      kind: 'transcript-user-message-committed',
      localId,
      text: content?.text ?? AGENT_UNSUPPORTED_CONTENT_TEXT,
      ...(content?.nativeContent ? { nativeContent: content.nativeContent } : {}),
      turnId: activeTurn.sessionTurnId,
    });
  };

  const readThreadNameUpdateTitle = (notificationParams: unknown): string | null => {
    const record = readRecord(notificationParams);
    return trimStringValue(record?.threadName);
  };

  const applyThreadNameUpdate = (notificationParams: unknown): void => {
    const title = readThreadNameUpdateTitle(notificationParams);
    // Empty-rollout materialization names the native thread for attachment.
    // Its echoed bookkeeping name must not replace the person's Session title.
    if (!title || title === nativeAttachmentThreadName) return;
    const notificationThreadId = readThreadId(notificationParams);
    if (threadId && notificationThreadId && notificationThreadId !== threadId) return;
    if (!params.host.setTitle) return;
    void params.host.setTitle(title).catch((error: unknown) => {
      params.host.logger.debug('Codex app-server display title write failed (ignored)', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    });
  };

  const observeAssistantReasoningNotification = (
    method: string,
    notificationParams: unknown,
    childContext?: NativeChildProjectionContext,
    options?: Readonly<{ terminalSummary?: boolean }>,
  ): boolean => {
    const activeTurn = pendingTurn;
    if (!childContext && !notificationMatchesPendingTurn(notificationParams)) return false;
    const context = childContext ?? (activeTurn ? { sidechainId: null, streamScopeId: activeTurn.sessionTurnId } : null);
    if (!context) return false;
    const projector = childContext?.projector ?? assistantReasoningProjector;
    if (!childContext && params.executionRunId === undefined && activeTurn?.agentTurnId
      && readProviderEventTurnId(notificationParams) === activeTurn.agentTurnId) {
      const itemType = readNormalizedProviderEventItemType(notificationParams);
      const itemId = readProviderEventItemId(notificationParams);
      const itemPhase = readProviderEventItemRecord(notificationParams)?.phase;
      if (itemId && method === 'item/started' && itemType === 'agentmessage'
        && (itemPhase == null || itemPhase === 'partial_answer' || itemPhase === 'final_answer')) {
        activeTurn.openAnswerItemId = itemId;
      } else if (itemId && ((method === 'item/completed' && itemType === 'agentmessage')
        || (method === 'rawResponseItem/completed' && itemType === 'message'
          && readProviderEventItemRole(notificationParams) === 'assistant'))) {
        if (activeTurn.openAnswerItemId === itemId) activeTurn.openAnswerItemId = undefined;
        activeTurn.answerItemsInterruptedBySteer?.delete(itemId);
      }
    }
    if (!options?.terminalSummary
      && (method === 'item/started' || method === 'item/completed')
      && readNormalizedProviderEventItemType(notificationParams) === 'contextcompaction') {
      return projector.observeStreamUpdate({
        type: method === 'item/started' ? 'context-compaction-started' : 'context-compaction-completed',
      }, context);
    }
    const item = method === 'item/started' || method === 'item/completed'
      ? readRecord(readRecord(notificationParams)?.item) : null;
    const rawPhase = item?.type === 'agentMessage' ? item.phase : undefined;
    const phase = rawPhase === 'commentary' || rawPhase === 'partial_answer' || rawPhase === 'final_answer'
      ? rawPhase : undefined;
    if (method === 'item/started' && phase) {
      return projector.observeStreamUpdate({
        type: 'assistant-text-started',
        itemId: readProviderEventItemId(notificationParams),
        phase,
      }, context);
    }
    const itemId = readProviderEventItemId(notificationParams)
      ?? `${method}:${context.streamScopeId}`;
    if (method === 'item/plan/delta') {
      return projector.observeStreamUpdate({
        type: 'assistant-plan-delta',
        itemId,
        text: readProviderEventText(notificationParams, ['delta']),
      }, context);
    }
    if (method === 'item/agentMessage/delta') {
      const text = readProviderEventText(notificationParams, ['delta', 'text']);
      return projector.observeStreamUpdate({
        type: 'assistant-text-delta',
        itemId,
        text,
      }, context);
    }
    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      const text = readProviderEventText(notificationParams, ['delta', 'text']);
      return projector.observeStreamUpdate({
        type: 'reasoning-delta',
        itemId,
        text,
      }, context);
    }
    if (method === 'rawResponseItem/completed') {
      // Raw Responses items include developer/system/user input as well as model output.
      // Only the native assistant message is a user-facing fallback for typed item events.
      if (readNormalizedProviderEventItemType(notificationParams) !== 'message'
        || readProviderEventItemRole(notificationParams) !== 'assistant') return false;
      const text = readProviderEventText(notificationParams, ['text', 'message', 'outputText', 'output_text']);
      return projector.observeStreamUpdate({
        type: 'assistant-raw-final',
        itemId: readProviderEventItemId(notificationParams),
        text,
      }, context);
    }
    if (method !== 'item/completed') return false;
    const itemType = readNormalizedProviderEventItemType(notificationParams);
    const itemRole = readProviderEventItemRole(notificationParams);
    const text = readProviderEventText(notificationParams, ['text', 'message', 'outputText', 'output_text']);
    if (item?.type === 'plan') {
      return projector.observeStreamUpdate({ type: 'assistant-plan-final', itemId, text }, context);
    }
    const isAssistantFinal = (
      itemRole === 'assistant'
      || itemType?.includes('agentmessage')
      || itemType?.includes('assistantmessage')
      || itemType === 'message'
      || itemType?.includes('outputmessage')
    );
    if (options?.terminalSummary) {
      if (!isAssistantFinal || text === null || readCodexAsyncUserInputItem(notificationParams)) return false;
      if (projector.hasNormalizedAssistantFinal(context, itemId)) return true;
      return projector.observeStreamUpdate({
        type: 'assistant-text-final',
        itemId,
        text,
        ...(phase ? { phase } : {}),
      }, context);
    }
    if (!childContext && handleAsyncQuestionNotification?.(notificationParams)) {
      return true;
    }
    if (text === null) return false;
    if (itemType?.includes('reasoning') || itemType?.includes('thinking')) {
      return projector.observeStreamUpdate({
        type: 'reasoning-final',
        itemId,
        text,
      }, context);
    }
    if (isAssistantFinal) {
      return projector.observeStreamUpdate({
        type: 'assistant-text-final',
        itemId,
        text,
        ...(phase ? { phase } : {}),
      }, context);
    }
    return false;
  };

  const projectCompletedTurnSummaryItems = (notificationParams: unknown): void => {
    const activeTurn = pendingTurn;
    const terminalTurn = readRecord(readRecord(notificationParams)?.turn);
    if (!activeTurn || !terminalTurn || !Array.isArray(terminalTurn.items)) return;
    const terminalTurnId = trimStringValue(terminalTurn.id)
      ?? readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
      ?? readTurnId(notificationParams);
    for (const item of terminalTurn.items) {
      const itemNotification = {
        threadId: readThreadId(notificationParams) ?? activeTurn.threadId,
        ...(terminalTurnId ? { turnId: terminalTurnId } : {}),
        item,
      };
      observeAssistantReasoningNotification('item/completed', itemNotification, undefined, { terminalSummary: true });
      const storedItem = readRecord(item);
      if (activeTurn.reopeningFromMidTurn && storedItem) {
        publishToolEventsFromNotification(codexNativeHistoryItemNotification(storedItem), itemNotification);
      }
    }
  };

  const ownsStdioAppServer = !params.appServerTransport && !params.appServerEndpoint;
  const waitsForSharedAppServerExit = params.host.waitForOwnedAppServerExit;
  const canReportNativeChildActivity = ownsStdioAppServer || Boolean(waitsForSharedAppServerExit);
  const nativeChildren = createCodexNativeChildObserver({
    parentThreadId: () => threadId,
    bindRootApproval: (providerTurnId) => {
      const activeTurn = pendingTurn;
      if (disposed || !activeTurn || activeTurn.agentTurnId !== providerTurnId || activeTurn.interruptionReason) return undefined;
      return params.host.ui?.bindNativeChildApproval?.(activeTurn.sessionTurnId);
    },
    subagents: params.host.subagents,
    logger: params.host.logger,
    // Runs route live helper text through the active turn. Helper cards have an independent lifecycle.
    publish: (event) => publishRuntimeEvent(event.kind === 'message-delta' && params.happierSessionId === undefined && pendingTurn
      ? { ...event, turnId: pendingTurn.sessionTurnId }
      : event),
    // A disconnected external endpoint can keep running with no terminal receipt.
    ...(canReportNativeChildActivity ? {
      publishActivity(activeCount: number) {
        if (activeCount > 0 && (disposed || unexpectedExitObserved)) return;
        publishRuntimeEvent({ kind: 'runtime-activity-snapshot', state: activeCount > 0 ? 'active' : 'idle', activeCount });
        if (activeCount === 0) handOverScheduledCredentialRenewal();
      },
    } : {}),
    observeReasoning: observeAssistantReasoningNotification,
    readFailureMessage: (notificationParams) => createErrorFromAppServerNotification(notificationParams, null).message,
  });

  const publishToolEventsFromNotification = (method: string, notificationParams: unknown): boolean => {
    const activeTurn = pendingTurn;
    const activeMatch = activeTurn && notificationMatchesPendingTurn(notificationParams) ? activeTurn : null;
    const providerTurnId = readProviderEventTurnId(notificationParams);
    const settledHostTurnId = (method === 'item/completed' || method === 'rawResponseItem/completed')
      && readThreadId(notificationParams) === threadId && providerTurnId
      ? terminatedProviderTurnIds.get(providerTurnId)
      : undefined;
    const hostTurnId = activeMatch?.sessionTurnId ?? settledHostTurnId;
    if (!hostTurnId) return false;
    const publishable = toolEventProjector.project({ method, notificationParams,
      mcpServerKeys, scopeId: hostTurnId, ...(!activeMatch ? { lateResultOnly: true } : {}) });
    if (activeMatch?.promptCache && method === 'item/completed'
      && publishable.some(event => event.type === 'tool-result')) {
      const completedAtMs = readRecord(notificationParams)?.completedAtMs;
      if (typeof completedAtMs === 'number' && Number.isSafeInteger(completedAtMs) && completedAtMs >= 0) {
        activeMatch.promptCache = { ...activeMatch.promptCache, lastNonModelItemCompletedAtMs: completedAtMs };
      }
    }
    return publishProjectedToolEvents(hostTurnId, activeMatch, publishable);
  };

  const publishProjectedToolEvents = (
    hostTurnId: string,
    activeMatch: PendingTurn | null,
    publishable: readonly CodexAppServerProjectedToolEvent[],
  ): boolean => {
    if (publishable.length === 0) return false;
    if (activeMatch) flushBufferedTranscriptSegments({ reason: 'tool-call-boundary' });
    let published = false;
    for (const event of publishable) {
      if (event.type === 'tool-call') {
        if (isChangeTitleToolNameAlias(event.name)) {
          const title = readHappierTitleToolTitle(event.input);
          if (title) {
            pendingHappierTitleToolNamesByCallId.set(buildTurnToolCallKey(hostTurnId, event.callId), title);
          }
        }
        publishRuntimeEvent({
          kind: 'tool-call',
          turnId: hostTurnId,
          toolCallId: event.callId,
          toolName: event.name,
          toolInput: event.input,
          ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        });
        published = true;
        continue;
      }
      const completedTitleName = pendingHappierTitleToolNamesByCallId.get(
        buildTurnToolCallKey(hostTurnId, event.callId),
      ) ?? null;
      pendingHappierTitleToolNamesByCallId.delete(buildTurnToolCallKey(hostTurnId, event.callId));
      if (activeMatch && completedTitleName && didHappierTitleToolSucceed(event.output)) {
        const activeClient = client;
        if (activeClient) {
          void activeClient.request('thread/name/set', {
            threadId: activeMatch.threadId,
            name: completedTitleName,
          }).catch((error: unknown) => {
            params.host.logger.debug('Codex app-server failed to sync Happier title to native thread name', {
              threadId: activeMatch.threadId,
              errorName: error instanceof Error ? error.name : typeof error,
            });
          });
        }
      }
      publishRuntimeEvent({
        kind: 'tool-result',
        turnId: hostTurnId,
        toolCallId: event.callId,
        output: event.output,
        ...(event.isError === undefined ? {} : { isError: event.isError }),
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
      });
      published = true;
    }
    return published;
  };

  const publishGeneratedMediaFromNotification = (
    method: string,
    notificationParams: unknown,
    activeTurn: PendingTurn | null,
  ): void => {
    if (disposed || method !== 'item/completed' || !params.host.publishGeneratedMedia) return;
    if (!activeTurn && (!threadId || readThreadId(notificationParams) !== threadId)) return;
    const item = readProviderEventItemRecord(notificationParams);
    const itemId = readProviderEventItemId(notificationParams);
    if (!item || !itemId || publishedGeneratedMediaItemIds.has(itemId)) return;
    const candidate = extractCodexGeneratedMediaCandidate(itemId, item);
    if (!candidate) return;
    publishedGeneratedMediaItemIds.add(itemId);
    if (activeTurn) activeTurn.publishedGeneratedMedia = true;
    void params.host.publishGeneratedMedia(candidate).catch((error: unknown) => {
      params.host.logger.debug('Codex app-server generated media publication failed (ignored)', {
        code: 'codex_generated_media_publish_failed',
        errorName: error instanceof Error ? error.name : typeof error,
      });
    });
  };

  const publishRollbackBoundaryForSettledTurn = (
    activeTurn: PendingTurn,
    agentTurnId: string | null,
  ): void => {
    if (!agentTurnId) return;
    const startUserMessageSeq = activeTurn.startUserMessageSeq;
    const endSeqInclusive = startUserMessageSeq === null
      ? null
      : activeTurn.userMessageSeqs.reduce(
          (latestSeq, seq) => Math.max(latestSeq, seq),
          startUserMessageSeq,
        );
    publishRuntimeEvent({
      kind: 'turn-rollback-boundary-observed',
      turnId: activeTurn.sessionTurnId,
      agentTurnId,
      providerCheckpoint: activeTurn.firstInterruptedNativeTurnId && activeTurn.firstInterruptedNativeTurnId !== agentTurnId
        ? { firstNativeTurnId: activeTurn.firstInterruptedNativeTurnId, lastNativeTurnId: agentTurnId }
        : agentTurnId,
      ...(startUserMessageSeq === null
        ? {}
        : {
            startUserMessageSeq,
            startSeqInclusive: startUserMessageSeq,
            endSeqInclusive,
          }),
    });
  };

  type LengthStop = Extract<CodexAppServerEventInput, { kind: 'turn-complete' }>['lengthStop'];

  const readRetainedNativeTurn = async (
    appServerClient: DisposableCodexAppServerClient,
    threadId: string,
    agentTurnId: string,
  ): Promise<ReturnType<typeof readRecord>> => {
    const response = await appServerClient.request('thread/read', { threadId, includeTurns: true });
    const thread = readRecord(readRecord(response)?.thread);
    return thread?.id === threadId && Array.isArray(thread.turns)
      ? thread.turns.map(readRecord).find(turn => turn?.id === agentTurnId) ?? null
      : null;
  };

  const settleStoppedSteers = (
    activeTurn: PendingTurn,
    agentTurnId: string | null,
    reportedTurn: ReturnType<typeof readRecord>,
    historyAlreadyRead: boolean,
  ): void => {
    const steers = [...pendingProviderPrompts].filter(prompt =>
      prompt.hostTurnId === activeTurn.sessionTurnId && prompt.providerAcceptance && !prompt.providerAcceptance.settled);
    if (!steers.length) return;
    for (const steer of steers) clearPendingProviderPrompt(steer);

    const readUserItems = (turn: ReturnType<typeof readRecord>) =>
      agentTurnId && turn?.id === agentTurnId && turn.status === 'interrupted' && Array.isArray(turn.items)
        ? turn.items.filter(item => readNormalizedProviderEventItemType({ item }) === 'usermessage')
        : [];
    const readRetainedTurn = async () => {
      if (!client || !agentTurnId || historyAlreadyRead || reportedTurn?.itemsView === 'full') return reportedTurn;
      try {
        return await readRetainedNativeTurn(client, activeTurn.threadId, agentTurnId) ?? reportedTurn;
      } catch {
        // With no retained view, only a positively correlated item can settle delivery.
      }
      return reportedTurn;
    };
    void readRetainedTurn().then(turn => {
      const retainedClientIds = new Set(readUserItems(turn).map(item => readProviderUserMessageClientId({ item })));
      const reportedClientIds = new Set(readUserItems(reportedTurn).map(item => readProviderUserMessageClientId({ item })));
      const originalClientId = activeTurn.providerPrompt?.localInputIds[0];
      // Full history with a known echo establishes that this peer retained client IDs.
      // An uncorrelated user item can be an input whose client ID was not recorded.
      const provesAbsence = turn?.itemsView === 'full' && originalClientId !== undefined
        && retainedClientIds.has(originalClientId) && !retainedClientIds.has(null);
      for (const steer of steers) {
        const acceptance = steer.providerAcceptance;
        if (!acceptance || acceptance.settled) continue;
        const clientId = steer.localInputIds[0];
        if (clientId && (retainedClientIds.has(clientId) || reportedClientIds.has(clientId))) {
          acceptance.settled = true;
          acceptance.resolve();
        } else {
          rejectProviderAcceptance(acceptance, new CodexStoppedSteerError(provesAbsence
            ? 'input_stopped_before_read' : 'input_stopped_delivery_uncertain'));
        }
      }
    });
  };

  const finishPendingTurn = (
    status: 'completed' | 'interrupted',
    notificationParams: unknown,
    lengthStop?: LengthStop,
    historyAlreadyRead = false,
  ): void => {
    const activeTurn = pendingTurn;
    if (!activeTurn) return;
    const notificationThreadId = readThreadId(notificationParams) ?? activeTurn.threadId;
    if (notificationThreadId !== activeTurn.threadId) return;
    const agentTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
      ?? readTurnId(notificationParams)
      ?? activeTurn.agentTurnId;
    if (agentTurnId && activeTurn.agentTurnId && agentTurnId !== activeTurn.agentTurnId) return;
    if (activeTurn.compaction) {
      if (agentTurnId) terminatedProviderTurnIds.set(agentTurnId, activeTurn.sessionTurnId);
      activeTurn.compaction.finish(status === 'completed' ? 'completed' : 'cancelled');
      settlePendingTurnAgentTurnIdObservation(activeTurn);
      pendingTurn = null;
      activeTurn.resolve();
      return;
    }
    const lastUseAtMs = resolvePromptCacheLastUseAtMs(activeTurn.promptCache ?? {});
    settledPromptCache = agentTurnId && lastUseAtMs !== undefined
      ? { threadId: activeTurn.threadId, nativeTurnId: agentTurnId, lastUseAtMs }
      : null;
    if (agentTurnId && recordPendingTurnAgentTurnId(activeTurn, agentTurnId)) {
      publishRuntimeEvent({
        kind: 'turn-agent-id-observed',
        turnId: activeTurn.sessionTurnId,
        agentTurnId,
      });
    }
    if (agentTurnId) terminatedProviderTurnIds.set(agentTurnId, activeTurn.sessionTurnId);
    publishToolEventsFromNotification('turn/completed', notificationParams);
    settlePendingTurnAgentTurnIdObservation(activeTurn);
    flushAssistantReasoningProjection(
      status === 'interrupted' || readCodexTerminalOutcome('turn/completed', notificationParams) === 'interrupted'
        ? 'abort'
        : 'turn-end',
    );
    if (status === 'interrupted' && activeTurn.interruptionReason === 'user') {
      settleStoppedSteers(activeTurn, agentTurnId ?? null, readRecord(readRecord(notificationParams)?.turn), historyAlreadyRead);
    }
    rejectPendingProviderAcceptancesForHostTurn(
      activeTurn.sessionTurnId,
      status === 'completed' && activeTurn.interruptionReason !== 'user'
        ? steerTurnCompleted : new Error(steerTurnCompleted.message),
    );
    pendingTurn = null;
    clearPendingHappierTitleToolNamesForTurn(activeTurn.sessionTurnId);
    terminalPendingTurnFailure = null;
    setActive(false);
    if (status === 'interrupted' || readCodexTerminalOutcome('turn/completed', notificationParams) === 'interrupted') {
      const refusedRenewal = activeTurn.interruptionReason === 'user' ? activeTurn.refusedRenewal : undefined;
      // The native interrupt can win the race with its terminal failure notification.
      const refusal = refusedRenewal && readCodexAppServerRuntimeIssueSource(refusedRenewal) === 'auth_error'
        ? {
            issue: buildCodexAppServerTurnFailureIssue(refusedRenewal, activeTurn),
            runtimeAuthClassification: sanitizeCodexAppServerRuntimeAuthClassification(
              readRecord(refusedRenewal)?.runtimeAuthClassification,
            ),
          }
        : undefined;
      publishRuntimeEvent({
        kind: 'turn-cancelled',
        turnId: activeTurn.sessionTurnId,
        ...(activeTurn.interruptionReason ? { reason: activeTurn.interruptionReason } : {}),
        ...(agentTurnId ? { agentTurnId } : {}),
        ...(refusal ? { refusal } : {}),
      });
    } else {
      // Only a native completed turn proves that the accepted steer left this item unfinished.
      const interruptedAnswerMessageIds = readRecord(readRecord(notificationParams)?.turn)?.status === 'completed'
        && activeTurn.answerItemsInterruptedBySteer?.size
        ? [...activeTurn.answerItemsInterruptedBySteer].map(itemId => (
          `codex:${buildAssistantItemStreamKey(activeTurn.sessionTurnId, itemId)}`
        ))
        : undefined;
      publishRuntimeEvent({
        kind: 'turn-complete',
        turnId: activeTurn.sessionTurnId,
        ...(agentTurnId ? { agentTurnId } : {}),
        ...(lengthStop ? { lengthStop } : {}),
        ...(interruptedAnswerMessageIds ? { interruptedAnswerMessageIds } : {}),
      });
      if (!lengthStop) void reactivateUsageLimitedGoalAfterSuccessfulTurn(activeTurn.threadId);
    }
    publishRollbackBoundaryForSettledTurn(activeTurn, agentTurnId ?? null);
    activeTurn.resolve();
  };

  const adoptProviderTurnFromActivity = (
    notificationParams: unknown,
    options: Readonly<{ allowUnownedAdoption: boolean; nativeStarted?: true }>,
  ): PendingTurn | null => {
    const activeTurn = pendingTurn;
    const explicitNotificationThreadId = readThreadId(notificationParams);
    const notificationThreadId = explicitNotificationThreadId
      ?? activeTurn?.threadId
      ?? threadId;
    if (!notificationThreadId) return null;
    if (activeTurn && notificationThreadId !== activeTurn.threadId) return null;
    if (!activeTurn && threadId && notificationThreadId !== threadId) return null;

    const agentTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
      ?? readTurnId(notificationParams);
    if (!agentTurnId) return activeTurn;
    if (terminatedProviderTurnIds.has(agentTurnId)) return null;
    // Older Codex versions can return a thread id before materializing resumable state.
    // Provider turn activity is the first durable boundary for a freshly started thread.
    nativeReadyThreadId = notificationThreadId;
    publishThreadIdentity(notificationThreadId);

    if (activeTurn) {
      if (activeTurn.agentTurnId && activeTurn.agentTurnId !== agentTurnId) return null;
      if (options.nativeStarted) activeTurn.nativeStarted.resolve(agentTurnId);
      if (!activeTurn.agentTurnId) {
        observePendingTurnAgentTurnId(activeTurn, agentTurnId);
        activeTurn.providerStartAcknowledged = true;
        if (!activeTurn.compaction) publishRuntimeEvent({
          kind: 'turn-agent-id-observed',
          turnId: activeTurn.sessionTurnId,
          agentTurnId,
        });
      }
      return activeTurn;
    } else if (!options.allowUnownedAdoption) {
      return null;
    } else if (!explicitNotificationThreadId || explicitNotificationThreadId !== threadId) {
      // Without a pending predecessor, only an explicitly identified primary-thread event
      // can establish ownership. Thread-less late items and child activity stay unowned.
      return null;
    }

    turnSeq += 1;
    const providerTurn = createPendingTurn(
      notificationThreadId,
      createCodexAppServerTurnId(),
      null,
      null,
    );
    const startedAt = readRecord(readRecord(notificationParams)?.turn)?.startedAt;
    if (!options.nativeStarted && turnSeq === 1
      && notificationThreadId === readExactCodexProviderSessionId(params.initialProviderSessionId)) {
      providerTurn.reopeningFromMidTurn = true;
    }
    providerTurn.promptCache = {};
    if (typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt >= 0) {
      providerTurn.promptCache = { turnStartedAtMs: startedAt * 1000 };
    }
    settledPromptCache = null;
    observePendingTurnAgentTurnId(providerTurn, agentTurnId);
    providerTurn.providerStartAcknowledged = true;
    providerTurn.agentTurnIdObservation.dispatched = true;
    if (nativeGoalStatus === 'active' && confirmedThreadPermission?.threadId === notificationThreadId) {
      // Goal turns inherit the last confirmed thread settings when they start.
      providerTurn.nativeRunningPermissionMode = confirmedThreadPermission.nativeRunningPermissionMode;
      providerTurn.nativeApprovalPolicyAtStart = confirmedThreadPermission.nativeApprovalPolicyAtStart;
      providerTurn.approvalsReviewer = confirmedThreadPermission.approvalsReviewer;
    }
    // An attached conversation can first see a provider-owned turn mid-execution.
    providerTurn.nativeStarted.resolve(agentTurnId);
    pendingTurn = providerTurn;
    terminalPendingTurnFailure = null;
    void providerTurn.promise.catch(() => undefined);
    setActive(true);
    publishRuntimeEvent({
      kind: 'turn-start',
      turnId: providerTurn.sessionTurnId,
      agentTurnId,
      startedBy: 'provider',
    });
    return providerTurn;
  };

  const terminalNotificationMatchesPendingTurn = (notificationParams: unknown): boolean => {
    const activeTurn = pendingTurn;
    if (!activeTurn || !notificationMatchesPendingTurn(notificationParams)) return false;
    const terminalTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
      ?? readTurnId(notificationParams);
    if (terminalTurnId && terminatedProviderTurnIds.has(terminalTurnId)) return false;
    return !terminalTurnId || activeTurn.agentTurnId === terminalTurnId
      || (!activeTurn.agentTurnId && activeTurn.providerStartAcknowledged);
  };

  const canSettleTerminalPendingTurn = (notificationParams: unknown): boolean => {
    const activeTurn = pendingTurn;
    if (!activeTurn || !terminalNotificationMatchesPendingTurn(notificationParams)) return false;
    const terminalTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
      ?? readTurnId(notificationParams);
    if (
      terminalTurnId
      && !activeTurn.agentTurnId
      && recordPendingTurnAgentTurnId(activeTurn, terminalTurnId)
    ) {
      if (!activeTurn.compaction) publishRuntimeEvent({ kind: 'turn-agent-id-observed', turnId: activeTurn.sessionTurnId, agentTurnId: terminalTurnId });
    }
    return true;
  };

  const completePendingTurn = (
    status: 'completed' | 'interrupted',
    notificationParams: unknown,
    lengthStop?: LengthStop,
    historyAlreadyRead = false,
  ): void => {
    if (!pendingTurn) return;
    if (!canSettleTerminalPendingTurn(notificationParams)) return;
    if (pendingTurn.firstInterruptedNativeTurnId && pendingTurn.interruptionReason) status = 'interrupted';
    // Item notifications are the normal projection path, while the terminal
    // summary supplies the authoritative assistant item when those receipts are absent.
    if (status === 'completed') projectCompletedTurnSummaryItems(notificationParams);
    const activeTurn = pendingTurn;
    const terminalTurn = readRecord(readRecord(notificationParams)?.turn);
    // An unloaded summary is also normal after streamed output. Use the same
    // turn's projected evidence before the terminal paths release it.
    if (status === 'completed' && !lengthStop && terminalTurn?.status === 'completed'
      && terminalTurn.error === null && Array.isArray(terminalTurn.items) && terminalTurn.items.length === 0
      && activeTurn.providerPrompt && !activeTurn.compaction && !activeTurn.interruptionReason
      && activeTurn.stoppedByPromptHookTurnId !== readTurnId(notificationParams)
      && !activeTurn.publishedGeneratedMedia
      && !assistantReasoningProjector.hasAssistantOutput(activeTurn.sessionTurnId)
      && !toolEventProjector.hasToolActivity(activeTurn.sessionTurnId)) {
      const preview = 'The agent finished without returning an answer.';
      failPendingTurn(new Error(preview), undefined, preview);
      return;
    }
    // Exact late tool results retain their original correlation independently.
    finishPendingTurn(status, notificationParams, lengthStop, historyAlreadyRead);
  };

  const failPendingTurn = (
    error: Error,
    failure = createCodexAppServerTurnFailure({ value: error, providerConnectionId: params.initialProviderConnectionId }),
    failurePreview?: string,
  ): void => {
    const activeTurn = pendingTurn;
    if (!activeTurn || activeTurn.failureSettling) return;
    if (activeTurn.compaction) {
      activeTurn.compaction.finish('failed');
      if (activeTurn.agentTurnId) terminatedProviderTurnIds.set(activeTurn.agentTurnId, activeTurn.sessionTurnId);
      settlePendingTurnAgentTurnIdObservation(activeTurn);
      pendingTurn = null;
      activeTurn.resolve();
      return;
    }
    // The provider's sentence may repeat the conversation: the issue carries it to the person, the log never does.
    const { providerErrorMessage: _providerMessage, ...diagnostic } = readCodexAppServerFailureCause(failure);
    const issue = buildCodexAppServerTurnFailureIssue(failure, activeTurn, failurePreview);
    Object.assign(error, { runtimeIssueV1: issue });
    if (sanitizeCodexAppServerRuntimeAuthClassification(
      readRecord(failure)?.runtimeAuthClassification,
    )?.kind === 'auth_expired') {
      activeCredentialRefused = true;
      handOverScheduledCredentialRenewal();
    }
    activeTurn.failureSettling = true;
    publishSteerAvailability();
    publishToolEventsFromNotification('turn/interrupted', { threadId: activeTurn.threadId, turnId: activeTurn.agentTurnId });
    if (activeTurn.agentTurnId) terminatedProviderTurnIds.set(activeTurn.agentTurnId, activeTurn.sessionTurnId);
    flushAssistantReasoningProjection('abort');
    settlePendingTurnAgentTurnIdObservation(activeTurn);
    clearPendingHappierTitleToolNamesForTurn(activeTurn.sessionTurnId);
    clearPendingProviderPrompt(activeTurn.providerPrompt);
    rejectPendingProviderAcceptancesForHostTurn(activeTurn.sessionTurnId, error);
    params.host.logger.warn('Codex app-server turn failed', {
      causeCode: issue.code,
      ...diagnostic,
      providerStartAcknowledged: activeTurn.providerStartAcknowledged,
    });
    const agentTurnId = activeTurn.agentTurnId;
    const settleFailure = (): void => {
      if (pendingTurn !== activeTurn) return;
      pendingTurn = null;
      setActive(false);
      terminalPendingTurnFailure = error;
      const runtimeAuthClassification = sanitizeCodexAppServerRuntimeAuthClassification(
        (failure as { runtimeAuthClassification?: unknown }).runtimeAuthClassification,
      );
      const providerError = readCodexAppServerProviderError(failure);
      publishRuntimeEvent({
        kind: 'turn-failed',
        turnId: activeTurn.sessionTurnId,
        ...(agentTurnId ? { agentTurnId } : {}),
        issue,
        ...(providerError ? { providerError } : {}),
        ...(runtimeAuthClassification ? { runtimeAuthClassification } : {}),
      });
      activeTurn.reject(error);
    };
    // The host's accepted-turn lifecycle owns recovery. Retain the failed native
    // turn until its quota evidence settles, before either native failure surface
    // can let that host dispose the provider or adopt another account.
    if (params.host.accountUsage && !apiKeyOperationIdentity && isCodexRuntimeAuthQuotaFailure(failure)) {
      const operationIdentity = activeTurn.providerOperationIdentity;
      void publishImmediateProviderAccountUsageSnapshot(
        operationIdentity?.serviceId === 'openai-codex' ? operationIdentity : null,
      ).then(settleFailure);
    } else {
      settleFailure();
    }
  };

  const continueTurnAfterAccountLogin = (
    turn: PendingTurn,
    notificationParams: unknown,
    nativeTurnId: string,
    login: Promise<boolean>,
    appServerClient: DisposableCodexAppServerClient,
  ): void => {
    const interrupted = turn.agentTurnIdObservation;
    delete interrupted.accountLogin;
    turn.firstInterruptedNativeTurnId ??= nativeTurnId;
    const gap = { receipt: notificationParams };
    turn.loginInterruption = gap;
    terminatedProviderTurnIds.set(nativeTurnId, turn.sessionTurnId);
    settlePendingTurnAgentTurnIdObservation(turn);
    publishSteerAvailability();
    assistantReasoningProjector.supersedeUnfinishedAssistantMessages({
      sidechainId: null,
      streamScopeId: turn.sessionTurnId,
    });
    turn.openAnswerItemId = undefined;

    void (async () => {
      const applied = await login;
      await waitForConnectedServiceAuthApply();
      if (disposed || pendingTurn !== turn || turn.loginInterruption !== gap) return;
      if (turn.interruptionReason) {
        finishPendingTurn('interrupted', gap.receipt);
        return;
      }
      if (!applied) {
        failPendingTurn(createErrorFromAppServerNotification(
          gap.receipt, turn.providerOperationIdentity, params.initialProviderConnectionId,
        ));
        return;
      }
      if (turn.restartNativeAnswer) {
        await turn.restartNativeAnswer();
      } else {
        const method = turn.compaction ? 'thread/compact/start' : 'turn/start';
        const request = { threadId: turn.threadId, ...(turn.compaction ? {} : { input: [] }) };
        const started = await dispatchNativeTurn(turn, appServerClient, method, request, undefined, undefined, true);
        if (started && acknowledgeNativeTurnStart(turn, started)) replayDeferredTerminalNotification(turn);
      }
    })();
  };

  const handleTurnCompletedNotification = (notificationParams: unknown, historyAlreadyRead = false): void => {
    const outcome = readCodexTerminalOutcome('turn/completed', notificationParams);
    const evidence = pendingTurn?.failureEvidence;
    if ((outcome === 'completed' || outcome === 'failed') && evidence?.kind === 'promptHook') {
      const completedTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
        ?? readTurnId(notificationParams);
      if (completedTurnId === evidence.agentTurnId) {
        if (!canSettleTerminalPendingTurn(notificationParams)) return;
        failPendingTurn(new Error(CODEX_APP_SERVER_TURN_FAILURE_PREVIEW), undefined, evidence.feedback || undefined);
        return;
      }
    }
    if (outcome === 'failed') {
      if (readCodexAppServerErrorPayload(notificationParams)?.message === 'Incomplete response returned, reason: max_output_tokens') {
        completePendingTurn('completed', notificationParams, {
          code: 'codex_output_limit',
          severity: 'error',
          details: { failureCause: {
            phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: 'max_output_tokens',
          } },
        });
        return;
      }
      if (!canSettleTerminalPendingTurn(notificationParams)) return;
      const turn = pendingTurn;
      if (turn?.firstInterruptedNativeTurnId && turn.interruptionReason) {
        finishPendingTurn('interrupted', notificationParams, undefined, historyAlreadyRead);
        return;
      }
      const login = turn?.agentTurnIdObservation.accountLogin;
      if (turn?.agentTurnId && login && client
        && (turn.compaction || turn.restartNativeAnswer || turn.agentTurnIdObservation.adoptedOperation === 'answer')
        && readCodexAppServerErrorPayload(notificationParams)?.message === CODEX_ACCOUNT_LOGIN_INTERRUPTION) {
        const terminal = readRecord(readRecord(notificationParams)?.turn);
        for (const item of Array.isArray(terminal?.items) ? terminal.items : []) {
          if (readNormalizedProviderEventItemType({ item }) !== 'usermessage') continue;
          const clientId = readProviderUserMessageClientId({ item });
          if (clientId) correlateProviderUserMessage(clientId, turn, false);
        }
        if (turn.interruptionReason) {
          finishPendingTurn('interrupted', notificationParams, undefined, historyAlreadyRead);
          return;
        }
        continueTurnAfterAccountLogin(turn, notificationParams, turn.agentTurnId, login, client);
        return;
      }
      const failure = createErrorFromAppServerNotification(
        notificationParams,
        pendingTurn?.providerOperationIdentity ?? null,
        params.initialProviderConnectionId,
        pendingTurn?.rateLimits,
      );
      const cause = readCodexAppServerFailureCause(failure);
      const refusedRenewal = pendingTurn?.refusedRenewal;
      // Codex can report HTTP 403 after the host refuses token renewal for this turn.
      if (refusedRenewal && !cause.code && cause.httpStatus === 403 && cause.failureReason === 'permission_denied') {
        failPendingTurn(refusedRenewal);
        return;
      }
      // Workspace routing can fail after external renewal invalidates the native
      // attempt's general account attribution. The refused renewal still names
      // the credential that Codex used for this sign-in.
      if (refusedRenewal && isCodexAppServerWorkspaceRoutingUnauthorizedError(failure)) {
        const refused = sanitizeCodexAppServerRuntimeAuthClassification(readRecord(refusedRenewal)?.runtimeAuthClassification);
        if (refused?.profileId && refused.groupId && refused.expectedCredentialRevision
          && (refused.kind === 'auth_expired' || refused.kind === 'refresh_failed')) {
          failPendingTurn(refusedRenewal);
          return;
        }
      }
      // Native retry exhaustion can replace a structured disconnect with Other.
      const typedFailure = refusedRenewal ?? (evidence?.kind === 'retry' ? evidence.error : undefined);
      failPendingTurn(typedFailure && !cause.code && cause.providerErrorCode === 'Other'
        && cause.failureReason === 'unclassified_provider_error' && cause.httpStatus === undefined
        ? typedFailure : failure);
      return;
    }
    completePendingTurn(outcome === 'interrupted' ? 'interrupted' : 'completed', notificationParams, undefined, historyAlreadyRead);
  };

  const handleTurnInterruptedNotification = (notificationParams: unknown): void => {
    completePendingTurn('interrupted', notificationParams);
  };

  const deferTerminalNotificationUntilTurnStartAcknowledged = (
    method: 'turn/completed' | 'turn/interrupted',
    notificationParams: unknown,
  ): boolean => {
    const activeTurn = pendingTurn;
    if (!activeTurn || activeTurn.agentTurnId || activeTurn.providerStartAcknowledged) return false;
    const terminalTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
      ?? readTurnId(notificationParams);
    if (!terminalTurnId || terminatedProviderTurnIds.has(terminalTurnId)) return false;
    activeTurn.deferredTerminalNotification = { method, params: notificationParams };
    return true;
  };

  const replayDeferredTerminalNotification = (activeTurn: PendingTurn): void => {
    const deferred = activeTurn.deferredTerminalNotification;
    activeTurn.deferredTerminalNotification = null;
    if (!deferred || pendingTurn !== activeTurn) return;
    const terminalTurnId = readProviderEventTurnId(deferred.params, { allowTopLevelId: true })
      ?? readTurnId(deferred.params);
    if (terminalTurnId && activeTurn.agentTurnId && terminalTurnId !== activeTurn.agentTurnId) {
      return;
    }
    if (deferred.method === 'turn/completed') {
      handleTurnCompletedNotification(deferred.params);
      return;
    }
    handleTurnInterruptedNotification(deferred.params);
  };

  const shownNotices = new Set<string>();
  /** One quiet transcript line per different text; Codex repeats the same one on every turn. */
  const publishNotice = (notificationParams: unknown, event: Readonly<{
    type: 'message'; message: string; [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]?: SessionCapabilityNoticeV1;
  }>, logInRun = false): void => {
    // Codex can report before the thread/start response names this conversation.
    const noticeThreadId = readThreadId(notificationParams);
    if (threadId && noticeThreadId && noticeThreadId !== threadId) return;
    const logNotice = logInRun && params.happierSessionId === undefined;
    const transcripts = params.host.transcripts;
    if ((!transcripts && !logNotice) || shownNotices.has(event.message)) return;
    shownNotices.add(event.message);
    if (!transcripts) {
      // A detached Run without a transcript port can only log this notice.
      params.host.logger.warn('Codex Run notice', { message: event.message });
      return;
    }
    void transcripts.publishSessionEvent(event).catch((error: unknown) => {
      params.host.logger.warn('Codex notice not shown', { errorName: error instanceof Error ? error.name : typeof error });
    });
  };

  const releaseAppServerHost = (): Promise<void> | undefined => {
    const release = params.host.dispose;
    if (!release) return undefined;
    hostReleasePromise ??= Promise.resolve().then(() => release()).catch((error: unknown) => {
      hostReleasePromise = undefined;
      throw error;
    });
    return hostReleasePromise;
  };

  const attachClientHandlers = (nextClient: DisposableCodexAppServerClient): void => {
    nextClient.registerNotificationHandler('account/updated', () => {
      currentNativeAuthType = undefined;
      invalidatePromptCacheEvidence();
    });
    nextClient.onNativeEvent((method, notificationParams) => {
      // Admit an owned native start before later receipts arrive, while projection remains ordered.
      if (!disposed && method === 'turn/started' && pendingTurn && !pendingTurn.agentTurnId
        && readThreadId(notificationParams) === pendingTurn.threadId) {
        adoptProviderTurnFromActivity(notificationParams, { allowUnownedAdoption: false });
      }
      // A child's request does not wait for the queued notifications before it.
      nativeChildren.registerProvenance(method, notificationParams);
    });
    const ownedProcessExit = waitsForSharedAppServerExit?.()?.then(({ observed }) => {
      if (observed.kind === 'exit') return { exitCode: observed.exitCode, signal: null };
      if (observed.kind === 'signal') return { exitCode: null, signal: observed.signal };
      throw new Error('Codex app-server process exit could not be observed.');
    });
    const publishUnexpectedAppServerEnd = (processEnded: boolean): void => {
      if (disposed) return;
      if (processEnded) nativeChildren.endRunningChildren();
      publishRuntimeEvent({
        kind: 'session-ended',
        reason: 'codex_app_server_unexpected_exit',
      });
    };
    const handleAppServerExit = (result: Readonly<{ exitCode: number | null; signal: string | null }>, processEnded: boolean): void => {
      nativeChildren.stopApprovals();
      if (disposed) return;
      if (unexpectedExitObserved) {
        if (processEnded) nativeChildren.endRunningChildren();
        return;
      }
      unexpectedExitObserved = true;
      scheduledCredentialRenewal = null;
      const exitDescription = result.signal
        ? `signal ${result.signal}`
        : `exit code ${result.exitCode ?? 'unknown'}`;
      const message = `Codex app-server exited unexpectedly (${exitDescription}).`;
      const code = 'codex_app_server_unexpected_exit';
      // A detached endpoint can keep running after its connection closes.
      if (ownsStdioAppServer) {
        for (const { scopeId, events } of toolEventProjector.endTransport({ code, message })) {
          publishProjectedToolEvents(scopeId, pendingTurn?.sessionTurnId === scopeId ? pendingTurn : null, events);
        }
      }
      failPendingTurn(Object.assign(new Error(message), { code }));
      let stopped: Promise<void> | undefined;
      if (ownedProcessExit && !processEnded) {
        stopped = releaseAppServerHost();
      } else if (ownsStdioAppServer && !processEnded && !nativeChildren.readRunningChildren().next().done) {
        stopped = nextClient.dispose();
      }
      if (stopped) {
        void stopped.then(() => {
          if (!disposed) nativeChildren.endRunningChildren();
        }).catch((error: unknown) => {
          params.host.logger.warn('Codex app-server shutdown could not be confirmed', buildCodexAppServerSafeErrorIdentity(error));
        });
      }
      // A broken connection ends the runtime immediately. Process disposal can
      // wait indefinitely for exit, and only its settlement can clear helpers.
      publishUnexpectedAppServerEnd(processEnded);
    };
    nextClient.onExit(result => handleAppServerExit(result, ownsStdioAppServer && (result.exitCode !== null || result.signal !== null)));
    void ownedProcessExit?.then(result => handleAppServerExit(result, true)).catch(() => undefined);
    if (params.host.refreshRuntimeAuth) {
      nextClient.registerRequestHandler('account/chatgptAuthTokens/refresh', async request => {
        if (readRecord(request)?.reason === 'unauthorized') activeCredentialRefused = true;
        nativeAuthRefreshesInFlight += 1;
        try {
          return await refreshChatGptAuthTokens(request, nextClient);
        } finally {
          nativeAuthRefreshesInFlight -= 1;
          handOverScheduledCredentialRenewal();
        }
      });
    }
    if (params.functionTools?.length) {
      nextClient.registerRequestHandler('item/tool/call', async request => {
        const call = readRecord(request);
        const tool = params.functionTools?.find(candidate => candidate.name === call?.tool);
        const input = AgentRuntimeJsonValueSchema.safeParse(call?.arguments);
        if (disposed || !threadId || call?.threadId !== threadId || (call.namespace ?? null) !== hostFunctionNamespace || typeof call.callId !== 'string' || !call.callId.trim() || !tool || !input.success) {
          return { contentItems: [{ type: 'inputText', text: 'Host function is unavailable for this call.' }], success: false };
        }
        try {
          const result = await tool.call(input.data, { callId: call.callId });
          return { contentItems: [{ type: 'inputText', text: JSON.stringify(result) }], success: true };
        } catch {
          return { contentItems: [{ type: 'inputText', text: 'Host function failed.' }], success: false };
        }
      });
    }
    handleAsyncQuestionNotification = registerCodexAppServerInteractionHandlers({
      client: nextClient,
      hasEndedNativeTurn: turnId => terminatedProviderTurnIds.has(turnId),
      ...(params.host.ui ? { ui: params.host.ui } : {}),
      ...(params.host.mcp ? { mcp: params.host.mcp } : {}),
      ...(params.host.sendUserMessage ? { sendUserMessage: params.host.sendUserMessage } : {}),
      onAsyncQuestionDeliveryError: (error) => {
        params.host.logger.warn('Codex async question reply delivery failed', {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      },
      getThreadId: () => threadId,
      readPermissionMode: () => currentPermissionMode,
      isChildThread: nativeChildren.isChildThread,
      ...(params.host.ui?.bindNativeChildApproval ? { readChildApproval: nativeChildren.readApproval } : {}),
      mcpServerKeys,
      resolveMcpServerName,
    });
    nextClient.registerNotificationHandler('account/rateLimits/updated', (notificationParams) => {
      const operationIdentity = pendingTurn?.providerOperationIdentity;
      // The notification has no thread or login. Only a dispatched turn on one
      // still-current login, without a running native helper, can use it for recovery.
      if (pendingTurn && (!hasManagedAccountUsage() || (
        pendingTurn.agentTurnIdObservation.dispatched
        && operationIdentity?.serviceId === 'openai-codex'
        && operationIdentity.groupId === null
        && operationIdentity === latestConnectedServiceRuntimeIdentity
        && nativeChildren.readRunningChildren().next().done
      ))) pendingTurn.rateLimits = notificationParams;
      void recordProviderAccountUsageSnapshot(notificationParams, { operationIdentity: null });
    });
    const publishUsageObservation = (observation: CodexTokenUsageRuntimeObservation, notificationParams: unknown, responseBound: boolean): void => {
      const { turnId: nativeTurnId, ...sessionObservation } = observation;
      const hostTurnId = pendingTurn && notificationMatchesPendingTurn(notificationParams)
        ? pendingTurn.sessionTurnId
        : null;
      const attribution = responseBound && hostTurnId ? resolveCodexRequestUsageAttribution({
        turnId: hostTurnId, service: params.connectedAccountService,
        requestIdentity: pendingTurn?.providerOperationIdentity?.serviceId === 'openai-codex'
          ? pendingTurn.providerOperationIdentity : null,
        accountScope: pendingTurn?.providerAccountScope,
        scope: observation.scope, matchesNativeAttempt: Boolean(pendingTurn?.agentTurnId && pendingTurn.agentTurnId === nativeTurnId),
      }) : undefined;
      // An explicit unknown native witness prevents the host from substituting
      // launch credentials for a snapshot or a contradicted response identity.
      const usageAttribution = attribution ?? (hostTurnId ? {
        v: 1 as const, turnId: hostTurnId, source: { kind: 'native' as const, connectedAccount: null },
      } : undefined);
      const usageThreadId = readThreadId(notificationParams);
      const ownedTurn = pendingTurn?.promptCache && !pendingTurn.compaction && usageThreadId === pendingTurn.threadId
        && nativeTurnId === pendingTurn.agentTurnId ? pendingTurn : null;
      const lastUseAtMs = ownedTurn ? resolvePromptCacheLastUseAtMs(ownedTurn.promptCache ?? {})
        : settledPromptCache?.threadId === usageThreadId && settledPromptCache.nativeTurnId === nativeTurnId
          ? settledPromptCache.lastUseAtMs : undefined;
      const ttlMs = lastUseAtMs === undefined ? undefined : resolveCodexPromptCacheTtlMs({
        authType: currentNativeAuthType, modelProvider: currentNativeModelProvider, modelId: currentModelId,
      });
      publishRuntimeEvent({ ...sessionObservation, ...(hostTurnId ? { turnId: hostTurnId } : {}),
        ...(usageAttribution ? { attribution: usageAttribution } : {}),
        ...(lastUseAtMs === undefined ? {} : { promptCache: { lastUseAtMs, ...(ttlMs === undefined ? {} : { ttlMs }) } }),
      });
    };
    nextClient.registerNotificationHandler('rawResponse/completed', (notificationParams) => {
      const record = readRecord(notificationParams);
      const responseId = trimStringValue(record?.responseId);
      const nativeTurnId = readTurnId(notificationParams);
      const nativeThreadId = readThreadId(notificationParams);
      if (!responseId || !nativeTurnId || !nativeThreadId || nativeThreadId !== threadId
        || !pendingTurn || pendingTurn.agentTurnId !== nativeTurnId) return;
      // Codex rust-v0.160.0/0.162.1 emits exact upstream usage here before its
      // cumulative TokenCount snapshot. The same responseId is persisted in
      // TokenUsageRecord and consumed by native accounting for deduplication.
      // A response's counters do not establish a context-window snapshot.
      const input = buildCodexAppServerTokenCountObservationInput({
        notificationParams: { tokenUsage: { last: record?.usage } },
        modelId: currentModelId, modelSource: params.initialProviderBinding ? 'provider' : 'codex-native',
      });
      if (!input?.runtimeObservation?.tokens) return;
      const { context: _context, ...observation } = input.runtimeObservation;
      const observationId = `codex-response:${createHash('sha256').update(JSON.stringify([runtimeTargetId, threadId, responseId])).digest('hex')}`;
      publishUsageObservation({ ...observation, source: 'codex-app-server-response-usage',
        observationId,
        turnId: nativeTurnId,
        // Only a persisted thread can re-present this measurement from its rollout.
        accounting: { ...observation.accounting, nativeSessionId: nativeThreadId, inferenceId: responseId,
          ...(nativeThreadId === ephemeralThreadId ? {} : { replayObservationId: observationId }), historyComplete: false },
      }, notificationParams, true);
    });
    nextClient.registerNotificationHandler('thread/tokenUsage/updated', (notificationParams) => {
      // Session displays the cumulative snapshot. Workflow Run totals consume
      // exact rawResponse/completed usage, and native accounting reads the rollout.
      if (params.happierSessionId === undefined || readThreadId(notificationParams) !== threadId) return;
      handleTokenUsageNotification({
        notificationParams,
        sessionId: runtimeTargetId,
        modelId: currentModelId,
        modelSource: params.initialProviderBinding ? 'provider' : 'codex-native',
        emit(message, observation) {
          publishRuntimeEvent({
            kind: 'transcript-agent-message-committed',
            agentId: 'codex',
            localId: message.id,
            body: message,
            meta: { source: 'codex-app-server-token-usage' },
          });
          if (observation) {
            // Snapshots can be estimated/replayed; even last-only compatibility
            // input cannot certify an exact request. Keep its private counters,
            // context and admitted host correlation without request proof.
            // A forked thread continues its parent's running total, which its
            // parent already reported. Codex sends its requests in no other way.
            publishUsageObservation(forkedThreadId === threadId && observation.scope === 'session_cumulative'
              ? { ...observation, accounting: { ...observation.accounting, forked: true } } : observation, notificationParams, false);
          }
        },
      });
    });
    nextClient.registerNotificationHandler('thread/name/updated', (notificationParams) => {
      applyThreadNameUpdate(notificationParams);
    });
    if (params.observePlan) {
      const observePlan = params.observePlan;
      nextClient.registerNotificationHandler('turn/plan/updated', (notificationParams) => {
        if (!threadId || readThreadId(notificationParams) !== threadId) return;
        const plan = readRecord(notificationParams)?.plan;
        if (!Array.isArray(plan)) return;
        const entries = plan.flatMap((value: unknown): SessionTaskSnapshotEntry[] => {
          const step = readRecord(value);
          const title = trimStringValue(step?.step);
          if (!title) return [];
          if (step?.status === 'completed') return [{ title, status: 'complete' }];
          if (step?.status === 'inProgress') return [{ title, status: 'active' }];
          return step?.status === 'pending' ? [{ title, status: 'pending' }] : [];
        });
        if (entries.length === 0 && plan.length > 0) return;
        void observePlan(entries).catch(() => params.host.logger.debug('Codex app-server plan publication failed'));
      });
    }
    nextClient.registerNotificationHandler('thread/goal/updated', (notificationParams) => {
      const record = readRecord(notificationParams);
      const notificationThreadId = readThreadId(notificationParams);
      const goal = readRecord(record?.goal);
      if (!params.observeGoal || !threadId || notificationThreadId !== threadId || !goal) return;
      observeGoalNotification({ kind: 'present', goal });
    });
    nextClient.registerNotificationHandler('thread/goal/cleared', (notificationParams) => {
      const notificationThreadId = readThreadId(notificationParams);
      if (!params.observeGoal || !threadId || notificationThreadId !== threadId) return;
      // Resume can announce initial absence before loading the retained Goal.
      // The post-resume read below supplies the authoritative initial snapshot.
      if (goalObservationState === 'reading') {
        params.host.logger.debug('Codex app-server goal clear awaits initial read', { threadId });
        return;
      }
      if (goalObservationState === 'unobserved') {
        // A failed initial read did not establish emptiness. Reconcile this
        // notification through the same native read before publishing a clear.
        void readAndPublishGoalSnapshot(nextClient, threadId);
        return;
      }
      observeGoalNotification({ kind: 'absent' });
    });
    nextClient.registerNotificationHandler('model/rerouted', (notificationParams) => {
      if (notificationMatchesPendingTurn(notificationParams)) {
        publishCurrentModel(trimStringValue(readRecord(notificationParams)?.toModel));
      }
    });
    for (const method of ['warning', 'guardianWarning', 'configWarning'] as const) {
      nextClient.registerNotificationHandler(method, (notificationParams) => {
        const notice = readRecord(notificationParams);
        let message = trimStringValue(method === 'configWarning' ? notice?.summary : notice?.message);
        if (method === 'configWarning' && message && isCodexNativeSandboxUnavailableWarning(message)) {
          nativeSandboxUnavailable = true;
        }
        if (method === 'guardianWarning' && params.host.transcripts && message) {
          // Codex sends successful reviews as guardian warnings too. The tool already shows that it ran.
          if (message.startsWith('Automatic approval review approved (')) return;
          // Rephrase Codex's fixed refusal rating header before redacting the whole message.
          message = message.replace(
            /^(Automatic approval review denied \(risk: (?:low|medium|high|critical)), authorization: (unknown|low|medium|high)\):/,
            '$1, user authorization rated $2):',
          );
        }
        if (message) publishNotice(notificationParams, { type: 'message', message: redactBugReportSensitiveText(message) }, method !== 'warning');
      });
    }
    nextClient.registerNotificationHandler('hook/completed', (notificationParams) => {
      const run = readRecord(readRecord(notificationParams)?.run);
      if (run?.eventName !== 'userPromptSubmit' || !Array.isArray(run.entries)) return;
      const reasonKind = run.status === 'blocked' ? 'feedback' : run.status === 'stopped' ? 'stop' : null;
      if (!reasonKind) return;
      const hookTurnId = readTurnId(notificationParams);
      const hookTurn = hookTurnId && readThreadId(notificationParams)
        && notificationMatchesPendingTurn(notificationParams) ? pendingTurn : null;
      const messages = run.entries.flatMap(entry => {
        const output = readRecord(entry);
        const message = output?.kind === reasonKind ? trimStringValue(output.text) : null;
        return message ? [redactBugReportSensitiveText(message)] : [];
      });
      if (hookTurn && hookTurnId) {
        if (reasonKind === 'feedback') {
          // A blocking hook can precede a nominally successful terminal notification.
          hookTurn.failureEvidence = {
            kind: 'promptHook',
            agentTurnId: hookTurnId,
            feedback: messages.join(' ').slice(0, SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH).trim(),
          };
          return;
        }
        hookTurn.stoppedByPromptHookTurnId = hookTurnId;
      }
      for (const message of messages) publishNotice(notificationParams, { type: 'message', message }, true);
    });
    nextClient.registerNotificationHandler('mcpServer/startupStatus/updated', (notificationParams) => {
      const report = readRecord(notificationParams);
      const nativeName = trimStringValue(report?.name);
      if (report?.status !== 'failed' || !nativeName) return;
      // Codex's own reason can carry the launch configuration, so only the server is named.
      const name = resolveMcpServerName(nativeName);
      publishNotice(notificationParams, { type: 'message', message: `${name} couldn't start`,
        [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]: { v: 1, items: [{ kind: 'mcp_server', name, code: 'mcp_server_start_failed' }] } });
    });
    nextClient.registerNotificationHandler('turn/started', (notificationParams): void | Promise<void> => {
      const childNotification = nativeChildren.observe('turn/started', notificationParams);
      if (childNotification) return childNotification;
      adoptProviderTurnFromActivity(notificationParams, {
        allowUnownedAdoption: true,
        nativeStarted: true,
      });
    });
    nextClient.registerNotificationHandler('turn/completed', (notificationParams): void | Promise<void> => {
      const childNotification = nativeChildren.observe('turn/completed', notificationParams);
      if (childNotification) return childNotification;
      if (deferTerminalNotificationUntilTurnStartAcknowledged('turn/completed', notificationParams)) return;
      const reportedTurn = readRecord(readRecord(notificationParams)?.turn);
      const observedThreadId = readThreadId(notificationParams);
      const agentTurnId = trimStringValue(reportedTurn?.id);
      // A completion can be the first notification on an attached thread.
      // Only a live receipt of this exact retained thread can establish the turn.
      if (!pendingTurn && turnSeq === 0 && observedThreadId && agentTurnId
        && observedThreadId === readExactCodexProviderSessionId(params.initialProviderSessionId)
        && reportedTurn?.status === 'completed') {
        adoptProviderTurnFromActivity(notificationParams, { allowUnownedAdoption: true });
      }
      const turn = pendingTurn;
      if (turn?.reopeningFromMidTurn && turn.threadId === observedThreadId && turn.agentTurnId === agentTurnId
        && agentTurnId && reportedTurn?.status === 'completed' && reportedTurn.itemsView !== 'full') {
        // Settle this turn before the next notification can adopt its successor.
        return readRetainedNativeTurn(nextClient, turn.threadId, agentTurnId).catch(error => {
          params.host.logger.warn('Codex opening turn history could not be read', buildCodexAppServerSafeErrorIdentity(error));
          return null;
        }).then(retained => {
          if (pendingTurn !== turn) return;
          handleTurnCompletedNotification(retained?.status === 'completed'
            ? { threadId: turn.threadId, turn: retained }
            : notificationParams, true);
        });
      }
      handleTurnCompletedNotification(notificationParams);
    });
    nextClient.registerNotificationHandler('turn/interrupted', (notificationParams): void | Promise<void> => {
      const childNotification = nativeChildren.observe('turn/interrupted', notificationParams);
      if (childNotification) return childNotification;
      if (deferTerminalNotificationUntilTurnStartAcknowledged('turn/interrupted', notificationParams)) return;
      handleTurnInterruptedNotification(notificationParams);
    });
    nextClient.registerNotificationHandler('error', (notificationParams): void | Promise<void> => {
      const childNotification = nativeChildren.observe('error', notificationParams);
      if (childNotification) return childNotification;
      const record = readRecord(notificationParams);
      const errorThreadId = readThreadId(notificationParams);
      const errorTurnId = readProviderEventTurnId(notificationParams, { allowTopLevelId: true })
        ?? readTurnId(notificationParams);
      if (!errorThreadId || !errorTurnId || terminatedProviderTurnIds.has(errorTurnId)) return;
      if (!notificationMatchesPendingTurn(notificationParams)) return;
      if (pendingTurn?.agentTurnIdObservation.accountLogin
        && readCodexAppServerErrorPayload(notificationParams)?.message === CODEX_ACCOUNT_LOGIN_INTERRUPTION) return;
      const providerError = createErrorFromAppServerNotification(
        notificationParams,
        pendingTurn?.providerOperationIdentity ?? null,
        params.initialProviderConnectionId,
      );
      if (record?.willRetry === true && pendingTurn) {
        if (pendingTurn.agentTurnId === errorTurnId && !pendingTurn.failureSettling) {
          if (pendingTurn.failureEvidence?.kind !== 'promptHook') {
            pendingTurn.failureEvidence = (
              readCodexAppServerProviderError(providerError)?.code === 'provider_endpoint_unreachable'
              || readCodexAppServerTurnFailureDiagnostic(providerError).httpStatus === 401
            ) ? { kind: 'retry', error: providerError } : undefined;
          }
          // Count accepted, correlated native retry notifications for this turn;
          // app-server does not expose its lower-level HTTP attempt counter.
          pendingTurn.retryAttempt = (pendingTurn.retryAttempt ?? 0) + 1;
          pendingTurn.retrying = true;
          publishRuntimeEvent({
            kind: 'turn-progress',
            turnId: pendingTurn.sessionTurnId,
            agentTurnId: errorTurnId,
            retry: { attempt: pendingTurn.retryAttempt, reason: readCodexAppServerRetryReason(notificationParams) },
          });
        }
        assistantReasoningProjector.supersedeUnfinishedAssistantMessages({
          sidechainId: null,
          streamScopeId: pendingTurn.sessionTurnId,
        });
      }
      // App-server `error` is diagnostic and can be followed by more activity
      // for the same native turn even when willRetry is false. Only a provider
      // terminal turn notification can release the active owner; otherwise a
      // later prompt can start a split-brain turn while Codex still owns this one.
      params.host.logger.debug('Codex app-server awaiting terminal notification after provider error', {
        threadId: errorThreadId,
        turnId: errorTurnId,
        willRetry: record?.willRetry === true,
        runtimeIssueSource: readCodexAppServerRuntimeIssueSource(providerError),
        ...readCodexAppServerTurnFailureDiagnostic(providerError),
        providerErrorSummary: isCodexAppServerWorkspaceRoutingUnauthorizedError(providerError)
          ? CODEX_APP_SERVER_WORKSPACE_ROUTING_ERROR_SUMMARY
          : 'Codex provider error',
      });
    });
    nextClient.registerNotificationHandler('item/commandExecution/outputDelta', (notificationParams): void | Promise<void> => {
      const childNotification = nativeChildren.observe('item/commandExecution/outputDelta', notificationParams);
      if (childNotification) return childNotification;
      if (!pendingTurn || !notificationMatchesPendingTurn(notificationParams)) return;
      const turnId = pendingTurn.sessionTurnId;
      const output = toolEventProjector.observeCommandOutput(notificationParams, turnId);
      if (output) publishRuntimeEvent({ kind: 'tool-progress', turnId, toolCallId: output.callId, progress: output.progress,
        ...(output.sidechainId ? { sidechainId: output.sidechainId } : {}) });
    });
    for (const method of [
      'item/agentMessage/delta',
      'item/plan/delta',
      'turn/diff/updated',
      'item/reasoning/summaryTextDelta',
      'item/reasoning/textDelta',
      'item/started',
      'item/completed',
      'item/autoApprovalReview/completed',
      'rawResponseItem/completed',
    ]) {
      nextClient.registerNotificationHandler(method, (notificationParams): void | Promise<void> => {
        const childNotification = nativeChildren.observe(method, notificationParams);
        if (childNotification) return childNotification;
        const providerTurnId = readProviderEventTurnId(notificationParams);
        const activeHostTurn = pendingTurn;
        const retiredHostTurn = providerTurnId ? terminatedProviderTurnIds.get(providerTurnId) : undefined;
        if (retiredHostTurn !== undefined) {
          if (activeHostTurn?.sessionTurnId === retiredHostTurn && activeHostTurn.threadId === readThreadId(notificationParams)
            && (method === 'item/started' || method === 'item/completed')
            && readNormalizedProviderEventItemType(notificationParams) === 'usermessage') {
            const clientId = readProviderUserMessageClientId(notificationParams);
            if (clientId !== null) correlateProviderUserMessage(clientId, activeHostTurn, false);
          }
          if (method === 'item/completed' || method === 'rawResponseItem/completed') {
            publishGeneratedMediaFromNotification(method, notificationParams, null);
            publishToolEventsFromNotification(method, notificationParams);
          }
          return;
        }
        const activeTurn = adoptProviderTurnFromActivity(notificationParams, {
          allowUnownedAdoption: method === 'item/agentMessage/delta'
            || method === 'item/plan/delta'
            || method === 'turn/diff/updated'
            || method === 'item/reasoning/summaryTextDelta'
            || method === 'item/reasoning/textDelta'
            || method === 'item/started',
        });
        if (!activeTurn) {
          if (!pendingTurn) publishGeneratedMediaFromNotification(method, notificationParams, null);
          return;
        }
        if (!activeTurn.compaction && !activeTurn.restartNativeAnswer) {
          const attempt = activeTurn.agentTurnIdObservation;
          const itemType = method === 'item/started' ? readNormalizedProviderEventItemType(notificationParams) : null;
          if (itemType === 'enteredreviewmode') {
            attempt.adoptedOperation = 'review';
          } else if (!attempt.adoptedOperation && (
            itemType === 'usermessage' || itemType === 'agentmessage' || itemType === 'reasoning' || itemType === 'plan'
            || method === 'item/agentMessage/delta' || method === 'item/plan/delta'
            || method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta'
          )) {
            attempt.adoptedOperation = 'answer';
          }
        }
        if (activeTurn.compaction) {
          if (method === 'item/started' || method === 'item/completed') {
            const item = readRecord(readRecord(notificationParams)?.item);
            const itemId = trimStringValue(item?.id);
            if (item?.type === 'contextCompaction' && itemId) {
              if (!activeTurn.firstInterruptedNativeTurnId || !activeTurn.interruptionReason) {
                activeTurn.compaction.observeItem(itemId, method === 'item/completed');
              }
            }
          }
          return;
        }
        if (pendingTurn?.retrying) {
          pendingTurn.retrying = false;
          if (pendingTurn.failureEvidence?.kind === 'retry') pendingTurn.failureEvidence = undefined;
          publishRuntimeEvent({
            kind: 'turn-progress',
            turnId: pendingTurn.sessionTurnId,
            ...(pendingTurn.agentTurnId ? { agentTurnId: pendingTurn.agentTurnId } : {}),
          });
        }
        const startsTurn = !activeTurn.providerPrompt && !activeTurn.hasActivity;
        const activityType = String(readRecord(readRecord(notificationParams)?.item)?.type);
        // Raw messages also carry context and the typed text itself, ahead of its user item.
        if (method === 'rawResponseItem/completed' ? /^reasoning$|_call$/.test(activityType) : activityType !== 'contextCompaction') {
          activeTurn.hasActivity = true;
        }
        if (method === 'item/started' || method === 'item/completed') {
          const item = readRecord(readRecord(notificationParams)?.item);
          const compactionId = trimStringValue(item?.id);
          if (item?.type === 'contextCompaction' && compactionId) {
            publishRuntimeEvent({ kind: 'context-compaction', compactionId,
              phase: method === 'item/started' ? 'started' : 'completed', trigger: 'unknown',
              ...(pendingTurn?.sessionTurnId ? { turnId: pendingTurn.sessionTurnId } : {}),
            });
          }
          if (readNormalizedProviderEventItemType(notificationParams) === 'usermessage') {
            const clientId = readProviderUserMessageClientId(notificationParams);
            const isHappierInput = clientId !== null && correlateProviderUserMessage(clientId, activeTurn);
            if (method === 'item/started' && !isHappierInput) {
              if (startsTurn && params.appServerEndpoint && params.executionRunId === undefined) {
                publishRuntimeEvent({
                  kind: 'turn-progress', turnId: activeTurn.sessionTurnId,
                  ...(activeTurn.agentTurnId ? { agentTurnId: activeTurn.agentTurnId } : {}), typedInTerminal: true,
                });
              }
              publishProviderNativeUserMessage(notificationParams, activeTurn, clientId);
            }
          }
        }
        publishGeneratedMediaFromNotification(method, notificationParams, activeTurn);
        publishToolEventsFromNotification(method, notificationParams);
        observeAssistantReasoningNotification(method, notificationParams);
      });
    }
  };

  const ensureClient = async (): Promise<DisposableCodexAppServerClient> => {
    if (disposed) throw new Error('Codex app-server runtime has been disposed.');
    assertToolRestrictionProviderSupported();
    if (client) return client;
    if (!clientPromise) {
      const clientStartedAt = Date.now();
      const processEnv = readRuntimeProcessEnv();
      const { processOverrides, processConfig, mcpConfig } = buildCodexAppServerConfigOverrides(mcpServers, {
        processEnv,
        mcpServerKeys,
        ...params.toolRestriction,
        workspaceWrites: currentWorkspaceWrites,
        ...params.codeModePreference,
        functionTools: params.functionTools,
        promptProfile: params.promptProfile,
        mcpToolPolicy: params.mcpToolPolicy,
        ...(params.appServerTransport !== 'daemonProxy' ? { skills: params.skills } : {}),
      });
      // The restricted server and its model probe need process-level confinement.
      // MCP values are thread-scoped even for that process. An existing daemon
      // proxy retains its own MCP configuration.
      const bindsOverridesPerThread = params.toolRestriction?.unlistedTools !== 'deny'
        && params.appServerTransport !== 'daemonProxy';
      clientThreadConfig = params.appServerTransport === 'daemonProxy' ? {} : {
        ...(bindsOverridesPerThread ? { ...buildCodexUserMcpServerDisableConfig(processEnv), ...processConfig } : {}),
        ...mcpConfig,
      };
      clientPromise = params.host.createClient({
        cwd: params.directory,
        processEnv,
        configOverrides: [...(params.configOverrides ?? []), ...(!bindsOverridesPerThread ? processOverrides : [])],
        disableUserMcpServers: !bindsOverridesPerThread,
        toolRestrictionRequired: mustProveCodexToolRestriction(params.toolRestriction, params.backgroundTask),
        toolRestrictionAllowedMcpServerKeys: [...mcpServerKeys.values()],
      }).then(async (createdClient) => {
        params.host.logger.debug('Codex startup phase', { phase: 'configured_client_ready', elapsedMs: Date.now() - clientStartedAt });
        if (disposed) {
          void createdClient.dispose().catch(() => undefined);
          throw new Error('Codex app-server runtime has been disposed.');
        }
        collaborationModeSelectionCache.clear();
        clientHasExternalAuthTokens = false;
        if (createdClient.readConfigWarningSummaries?.().some(isCodexNativeSandboxUnavailableWarning)) {
          nativeSandboxUnavailable = true;
        }
        attachClientHandlers(createdClient);
        const deliverSkills = async (): Promise<void> => {
          if (!currentSkills || params.appServerTransport === 'daemonProxy') return;
          try {
            await createdClient.request('skills/extraRoots/set', { extraRoots: [currentSkills.skillsRoot] });
            skillsDelivered = true;
          } catch (error) {
            skillsDelivered = false;
            params.host.logger.warn('Codex session-private skills were not delivered', buildCodexAppServerSafeErrorIdentity(error));
          }
        };
        const authStartedAt = Date.now();
        try {
          const [, authTokens] = await Promise.all([
            deliverSkills(),
            activeChatGptAuthTokensRefreshSelection && params.host.refreshRuntimeAuth
              ? readHostOwnedAuthTokens()
              : Promise.resolve(null),
          ]);
          if (authTokens && authTokens.accessToken && authTokens.accountId) {
            const result = await applyCodexExternalAuthTokens({
              client: createdClient,
              accessToken: authTokens.accessToken,
              accountId: authTokens.accountId,
            });
            if (!result.applied) {
              throw Object.assign(new Error('Codex refresh-free Connected Account authentication failed.'), {
                code: 'codex_refresh_free_auth_unsupported',
                reason: result.reason,
              });
            }
            recordAppliedChatGptAccessTokens(authTokens.accessToken, authTokens.accountId);
            latestConnectedServiceRuntimeIdentity = resolveCodexInitialConnectedServiceRuntimeIdentity(
              processEnv, authTokens,
            );
            clientHasExternalAuthTokens = true;
          }
          params.host.logger.debug('Codex startup phase', { phase: 'connected_auth_apply', elapsedMs: Date.now() - authStartedAt });
        } catch (error) {
          await createdClient.dispose().catch(() => undefined);
          throw createCodexAppServerTurnFailure({ value: error, phase: 'authentication' });
        }
        if (disposed) {
          await createdClient.dispose().catch(() => undefined);
          throw new Error('Codex app-server runtime has been disposed.');
        }
        client = createdClient;
        if (modesBinding) {
          void readCodexAppServerModes(createdClient).then(modes => {
            if (modes === null || disposed || client !== createdClient) return;
            modesSnapshot = { ...modesSnapshot, modes, observedAt: Date.now() };
            for (const listener of modeListeners) listener(modesSnapshot);
          }).catch(() => undefined);
        }
        if (params.host.accountUsage) {
          const operationIdentity = latestConnectedServiceRuntimeIdentity;
          void readCodexRuntimeRateLimitsSnapshot(createdClient)
            .then((result) => recordProviderAccountUsageSnapshot(result.rawSnapshot, { operationIdentity }))
            .catch(() => undefined);
        }
        return createdClient;
      }).catch((error: unknown) => {
        clientPromise = null;
        const failure = createCodexAppServerTurnFailure({ value: error, phase: 'client_start' });
        // The enclosing startup owner must see the native error before deciding
        // recovery (including Codex's transient SQLite initialization failure).
        if (error instanceof Error) {
          Object.assign(error, { runtimeIssueV1: buildCodexAppServerTurnFailureIssue(failure) });
          throw error;
        }
        throw failure;
      });
    }
    return clientPromise;
  };

  const resolveCollaborationMode = async (modeId: string) => {
    const isDefault = modeId === 'default';
    const appServerClient = await ensureClient();
    const cacheKey = JSON.stringify([
      modeId,
      currentModelId,
      currentReasoningEffort,
      latestConnectedServiceRuntimeIdentity?.credentialFingerprint ?? null,
    ]);
    const cachedSelection = collaborationModeSelectionCache.get(cacheKey);
    if (cachedSelection) return cachedSelection;

    const modesResponse = await appServerClient.request('collaborationMode/list', {}).catch(error => {
      if (!isDefault) throw error;
      return null;
    });
    let selection = resolveCodexAppServerCollaborationModeSelection({
      modesResponse,
      modeId,
      currentModeId: modesSnapshot.currentModeId ?? resumedCollaborationModeId,
      currentModelId,
      currentReasoningEffort,
    });
    if (!selection && !isDefault && hasCodexAppServerCollaborationMode(modesResponse, modeId)) {
      const modelsResponse = await appServerClient.request('model/list', {});
      selection = resolveCodexAppServerCollaborationModeSelection({
        modesResponse,
        modelsResponse,
        modeId,
        currentModelId,
        currentReasoningEffort,
      });
    }
    if (!selection) {
      if (isDefault) return null;
      throw Object.assign(new Error('Codex collaboration mode is unavailable.'), {
        code: 'codex_collaboration_mode_unavailable',
      });
    }
    collaborationModeSelectionCache.set(cacheKey, selection);
    return selection;
  };

  const waitForConnectedServiceAuthApply = async (): Promise<void> => {
    while (connectedServiceAuthApplyCount > 0) {
      await connectedServiceAuthApplyTail;
    }
  };

  const runConnectedServiceAuthApply = async <T>(apply: () => Promise<T>): Promise<T> => {
    const previousApply = connectedServiceAuthApplyTail;
    let release!: () => void;
    connectedServiceAuthApplyTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    connectedServiceAuthApplyCount += 1;
    await previousApply;
    try {
      invalidatePendingProviderOperationIdentity();
      publishedProvisionalProviderAccountUsageRecordId = null;
      return await apply();
    } finally {
      connectedServiceAuthApplyCount -= 1;
      release();
    }
  };

  const openSessionOnce = async (options?: Readonly<Record<string, unknown>>): Promise<string> => {
    goalObservationState = 'reading';
    nativeGoalStatus = null;
    assertToolRestrictionProviderSupported();
    const authTokens = await readHostOwnedAuthTokens();
    const hasLiveExternalAuth = client !== null && clientHasExternalAuthTokens;
    if (activeChatGptAuthTokensRefreshSelection
      && (!params.host.refreshRuntimeAuth || (!hasLiveExternalAuth && (!authTokens.accessToken || !authTokens.accountId)))) {
      throw createCodexAppServerTurnFailure({ phase: 'authentication', value: Object.assign(new Error('Codex refresh-free Connected Account authentication is unavailable.'), {
        code: 'codex_refresh_free_auth_unsupported',
        reason: !params.host.refreshRuntimeAuth ? 'refresh_bridge_unavailable' : 'provider_account_identity_unavailable',
      }) });
    }
    if (!hasLiveExternalAuth) {
      activeChatGptAccessTokenFingerprint = computeCodexAccessTokenFingerprint(
        authTokens.accessToken ?? authTokens.idToken,
      );
    }
    latestConnectedServiceRuntimeIdentity ??= resolveCodexInitialConnectedServiceRuntimeIdentity(
      readRuntimeProcessEnv(),
      authTokens,
    );
    const appServerClient = await ensureClient();
    const resumeId = readResumeId(options);
    const existingSessionId = trimStringValue(options?.existingSessionId);
    const requestedThreadId = resumeId ?? existingSessionId;
    const preserveRequestedThreadId = options?.preserveRequestedThreadId === true;
    const strictRequestedThreadId = requestedThreadId
      && options?.strictNativeResumeIdentity === true
      ? requestedThreadId
      : null;
    if (requestedThreadId && !preserveRequestedThreadId && !strictRequestedThreadId) {
      publishThreadIdentity(requestedThreadId, true);
    }
    const requestedPolicy = resolveCurrentPolicy();
    const policyKey = serializeCodexAppServerPolicy(requestedPolicy);
    const policy = await resolveCodexAppServerApprovalReviewer(requestedPolicy, appServerClient);
    const permissionFields = buildCodexAppServerPermissionParams({
      policy,
      support: permissionSupport,
      target: 'thread',
    });
    const effectiveReasoningEffort = providerDisablesReasoning ? 'none' : currentReasoningEffort;
    const reasoningConfig = buildThreadConfigOverrideParams(effectiveReasoningEffort).config ?? {};
    const providerConfig = buildCodexNativeUpstreamConfig(params.initialProviderBinding ?? null);
    // Keep helper controls on thread opens so an old parser can refuse just
    // this request while process-level tool restrictions stay in place.
    const nativeHelperConfig = buildCodexNativeHelperConfig({
      ...params.toolRestriction, workspaceWrites: currentWorkspaceWrites,
    });
    const threadConfig = {
      ...clientThreadConfig,
      ...nativeHelperConfig,
      ...reasoningConfig,
      ...providerConfig,
      ...buildCodexPromptProfileConfig(params.promptProfile),
      // The native checklist defaults off even when the Session consumes Plan updates.
      ...(params.observePlan ? { 'tools.update_plan.enabled': true } : {}),
      // Codex 0.162.1/0.163.0 bypasses its stream retry budget for connection
      // failures by default (responses_retry.rs). Finite Runs use that native
      // budget and still retain the turn until Codex emits its terminal event.
      ...(params.executionRunId !== undefined ? { 'features.unbounded_connection_retries': false } : {}),
    };
    const bridgeKey = mcpServerKeys.get('happier') ?? mcpServerKeys.get('happy');
    const instructions = typeof options?.developerInstructions === 'string' ? options.developerInstructions : undefined;
    let developerInstructions = instructions;
    if (bridgeKey && bridgeKey !== 'happier') {
      if (instructions !== undefined) {
        developerInstructions = instructions
          .replaceAll('mcp__happier__change_title', `mcp__${bridgeKey}__change_title`)
          .replaceAll('mcp__happier__session_compact', `mcp__${bridgeKey}__session_compact`);
      } else if (params.happierSessionId === undefined && params.executionRunId !== undefined) {
        // Run plans can arrive in the first input along with the person's text.
        developerInstructions = `Use the mcp__${bridgeKey}__ namespace for Happier tools, including when a Run plan refers to mcp__happier__.`;
      }
    }
    const commonFields = {
      ...(currentModelId ? { model: currentModelId } : {}),
      ...(params.initialProviderBinding
        ? { modelProvider: params.initialProviderBinding.modelProvider }
        : {}),
      ...buildThreadServiceTierParams(currentServiceTier, hasServiceTierOverride),
      ...(Object.keys(threadConfig).length > 0 ? { config: threadConfig } : {}),
      ...permissionFields,
      ...(typeof developerInstructions === 'string'
        ? { developerInstructions }
        : {}),
    };
    const requestThreadOpen = async (
      method: 'thread/start' | 'thread/resume' | 'thread/fork',
      requestParams: Record<string, unknown>,
      requestOptions?: CodexAppServerRequestOptions,
    ): Promise<unknown> => {
      const requestThread = async (effectiveParams: Record<string, unknown>) => {
        const config = effectiveParams.config;
        const unboundedConnectionRetries = config && typeof config === 'object'
          && 'features.unbounded_connection_retries' in config
          ? config['features.unbounded_connection_retries'] : undefined;
        params.host.logger.debug('Codex app-server thread retry policy', {
          method,
          isExecutionRun: params.executionRunId !== undefined,
          hasUnboundedConnectionRetriesOverride: typeof unboundedConnectionRetries === 'boolean',
          ...(typeof unboundedConnectionRetries === 'boolean' ? { unboundedConnectionRetries } : {}),
        });
        const startedAt = Date.now();
        try {
          const result = await appServerClient.request(method, effectiveParams, requestOptions);
          if (Object.prototype.hasOwnProperty.call(effectiveParams, 'permissions')) permissionSupport = 'supported';
          return result;
        } finally {
          params.host.logger.debug('Codex startup phase', { phase: method, elapsedMs: Date.now() - startedAt });
        }
      };
      return await requestWithPermissionFallback(method, requestParams, requestThread, {
        nativeVersion: appServerClient.launchFeatures?.nativeVersion,
        resumesDaemonThread: params.appServerTransport === 'daemonProxy',
        ...(policy ? { withoutPermissionProfile: effectiveParams => {
          permissionSupport = 'legacy';
          const retryParams = { ...effectiveParams };
          delete retryParams.permissions;
          return { ...retryParams, ...buildCodexAppServerLegacyPermissionParams({ policy, target: 'thread' }) };
        } } : {}),
      });
    };
    const readResumedThreadMetadata = async (
      nextThreadId: string,
      requestOptions?: CodexAppServerRequestOptions,
    ): Promise<unknown> => {
      const startedAt = Date.now();
      params.host.logger.debug('Reading lean Codex app-server thread metadata after oversized resume response', {
        threadId: nextThreadId,
        timeoutMs: requestOptions?.timeoutMs ?? null,
      });
      try {
        const result = await appServerClient.request('thread/read', {
          threadId: nextThreadId,
          includeTurns: false,
        }, requestOptions);
        params.host.logger.debug('Completed lean Codex app-server thread metadata read after oversized resume response', {
          threadId: nextThreadId,
          elapsedMs: Date.now() - startedAt,
        });
        return result;
      } catch (error) {
        params.host.logger.debug('Failed lean Codex app-server thread metadata read after oversized resume response', {
          threadId: nextThreadId,
          elapsedMs: Date.now() - startedAt,
          ...buildCodexAppServerSafeErrorIdentity(error),
        });
        throw error;
      }
    };
    let openedThreadId = requestedThreadId;
    const resumeThread = async (nextThreadId: string): Promise<unknown> => {
      const resumeRequestOptions = { timeoutMs: null } as const;
      const recoveryReadRequestOptions = options?.importHistory === true
        ? undefined
        : { timeoutMs: readCodexAppServerResumeRecoveryTimeoutMs(readRuntimeProcessEnv()) };
      const requestOpen = (method: 'thread/resume' | 'thread/fork') => requestThreadOpen(method, {
        threadId: nextThreadId,
        cwd: params.directory,
        ...commonFields,
        persistExtendedHistory: true,
        excludeTurns: options?.importHistory !== true,
      }, resumeRequestOptions);
      const requestResume = async () => await requestOpen('thread/resume').catch(async (error: unknown) => {
        if (!isCodexThreadBoundToAnotherModelSource(error, Boolean(params.initialProviderBinding))) throw error;
        // Only a fork takes another source. It holds the whole conversation, so the Session goes on in it.
        const response = await requestOpen('thread/fork');
        const forkedId = readThreadId(response);
        if (!forkedId || forkedId === nextThreadId) throw error;
        ownDefaultModelRequested ||= !params.initialProviderBinding && !hasExplicitModelSelection;
        openedThreadId = forkedId;
        return response;
      });
      try {
        return await requestResume().catch(async (error: unknown) => {
          const refusal = readJsonRpcApplicationRejection(error);
          if (refusal?.method !== 'thread/resume' || refusal.providerErrorCode !== -32600
            || !(error instanceof Error)
            || error.message !== `session ${nextThreadId} is archived. Run \`codex unarchive ${nextThreadId}\` to unarchive it first.`) {
            throw error;
          }
          await appServerClient.request('thread/unarchive', { threadId: nextThreadId }, resumeRequestOptions);
          return await requestResume();
        });
      } catch (error) {
        const refusal = readJsonRpcApplicationRejection(error);
        if (refusal?.method === 'thread/resume' && error instanceof Error
          && (/^(?:thread \S+ )?already has an active writer[.!]?$/iu.test(error.message)
            || /^this conversation is open in another app[.!]?$/iu.test(error.message))) {
          const code = 'agent_resume_session_in_use';
          throw new PluginError({
            code,
            message: 'This conversation is still open in Codex. Close it there and try again.',
            retryable: false,
            details: { failureCause: {
              code, phase: 'thread_open', failureReason: 'unclassified_provider_error',
              ...(refusal.providerErrorCode === undefined ? {} : { providerErrorCode: refusal.providerErrorCode }),
              retryable: false,
            } },
          });
        }
        if (isCodexAppServerApplicationRejectionForMethod(error, 'thread/resume')
          && error instanceof Error && /\bno rollout found\b/i.test(error.message)) {
          throw Object.assign(new Error('Provider session state is missing; the original thread cannot be resumed.', { cause: error }), {
            code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' as const,
            failureCause: projectSessionRuntimeFailureCause(error, 'thread_open', 'agent.launch'),
          });
        }
        if (options?.importHistory === true || !isCodexAppServerOversizedJsonFrameError(error)) {
          throw error;
        }
        return await readResumedThreadMetadata(nextThreadId, recoveryReadRequestOptions);
      }
    };
    const hostFunctionTools = params.functionTools?.map(tool => ({
      type: 'function', name: tool.name, description: tool.description, inputSchema: tool.inputSchema,
    }));
    const opensEphemeralThread = !requestedThreadId && params.backgroundTask === true;
    const prefetchedModelsResponse = !params.initialProviderBinding && modelsBinding
      ? appServerClient.request('model/list', {})
      : undefined;
    void prefetchedModelsResponse?.catch(() => undefined);
    const response = requestedThreadId
      ? await resumeThread(requestedThreadId)
      : await requestThreadOpen('thread/start', {
        cwd: params.directory,
        ...commonFields,
        experimentalRawEvents: true,
        // A title or commit message is no conversation: keep it out of the person's Codex history.
        ...(opensEphemeralThread ? { ephemeral: true } : {}),
        ...(hostFunctionTools?.length ? { dynamicTools: hostFunctionNamespace ? [{
          type: 'namespace', name: hostFunctionNamespace,
          description: 'Host functions supplied for this conversation.',
          tools: hostFunctionTools,
        }] : hostFunctionTools } : {}),
        persistExtendedHistory: true,
        }).catch((error: unknown) => {
          if (!isCodexAppServerApplicationRejectionForMethod(error, 'thread/start')) throw error;
          const failure = createCodexAppServerTurnFailure({
            value: error,
            phase: 'thread_open',
            resolveMcpServerName,
            sourceAccountIdentity: apiKeyOperationIdentity ?? latestConnectedServiceRuntimeIdentity,
            providerStartRejected: turnSeq === 0 && pendingTurn === null ? 'thread/start' : undefined,
          });
          throw readCodexAppServerStartRejection(failure) ? failure : error;
        });
    const observedThreadId = readThreadId(response);
    if (
      strictRequestedThreadId
      && observedThreadId
      && observedThreadId !== openedThreadId
    ) {
      throw new CodexAppServerResumeIdentityMismatchError(
        strictRequestedThreadId,
        observedThreadId,
      );
    }
    const nextThreadId = strictRequestedThreadId || preserveRequestedThreadId
      ? openedThreadId
      : observedThreadId ?? openedThreadId;
    if (!nextThreadId) {
      throw new Error('Codex app-server thread/start returned no thread id');
    }
    threadId = nextThreadId;
    // Codex returns the thread's effective mode on resume even when its catalog is unavailable.
    // Keep that readback local until the next turn acknowledges the requested mode.
    resumedCollaborationModeId = requestedThreadId
      ? trimStringValue(readRecord(readRecord(response)?.collaborationMode)?.mode) : null;
    if (!requestedThreadId) publishCurrentMode('default');
    ephemeralThreadId = opensEphemeralThread ? nextThreadId : null;
    const observedThread = readRecord(readRecord(response)?.thread);
    forkedThreadId = trimStringValue(observedThread?.forkedFromId) ? nextThreadId : null;
    const observedPath = observedThread?.path;
    if (observedThreadId === nextThreadId && typeof observedPath === 'string' && observedPath.length > 0) {
      nativeTranscript = { threadId: nextThreadId, path: observedPath };
    }
    if (requestedThreadId && instructions !== undefined) {
      // Codex 0.162.1 replays the old initial developer context even on cold resume.
      // Native injection appends the current plan at developer priority on both transports.
      await appServerClient.request('thread/inject_items', {
        threadId: nextThreadId,
        items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: [
          'This is the complete current Happier session plan. It supersedes all earlier Happier startup instructions and session plans, including instructions removed from this version.',
          developerInstructions || 'The current plan is empty.',
        ].join('\n\n') }] }],
      }, { timeoutMs: null });
    }
    startedEmptyThreadWithoutExplicitModel = !requestedThreadId && !Object.prototype.hasOwnProperty.call(commonFields, 'model');
    if (startedEmptyThreadWithoutExplicitModel) ownDefaultModelRequested = false;
    startedEmptyThreadPolicyKey = requestedThreadId ? null : policyKey;
    const observedModelId = readModelId(response);
    const observedEffort = trimStringValue(readRecord(response)?.reasoningEffort);
    const threadModelId = observedModelId ?? trimStringValue(commonFields.model);
    nativeThreadEffort = threadModelId && observedEffort ? { modelId: threadModelId, value: observedEffort } : null;
    // Resume can report the previous native model before the next turn applies the Provider selection.
    if (!requestedThreadId || !params.initialProviderBinding || !hasExplicitModelSelection) {
      currentModelId = observedModelId ?? currentModelId;
    }
    const nextNativeModelProvider = trimStringValue(readRecord(response)?.modelProvider);
    if (currentNativeModelProvider !== nextNativeModelProvider) invalidatePromptCacheEvidence();
    currentNativeModelProvider = nextNativeModelProvider;
    if (!hasServiceTierOverride) {
      currentServiceTier = readServiceTier(response);
    }
    if (params.initialProviderBinding) {
      publishCurrentModel(observedModelId);
    } else if (modelsBinding) {
      const controls = await readCodexAppServerModels({ client: appServerClient,
        currentModelId: threadModelId,
        currentReasoningEffort: currentReasoningEffort ?? nativeThreadEffort?.value,
        currentServiceTier,
        ...(prefetchedModelsResponse ? { modelsResponsePromise: prefetchedModelsResponse } : {}) });
      if (!disposed && client === appServerClient) {
        if (controls.modelsObserved) {
          modelsSnapshot = { ...modelsSnapshot, models: controls.availableModels, observedAt: Date.now(),
            currentModelId: threadModelId ?? controls.currentModelId,
            currentModelEvidence: observedModelId ? 'provider_observed' : 'request_ack' };
          for (const listener of modelListeners) listener(modelsSnapshot);
        } else {
          publishCurrentModel(observedModelId);
        }
      }
    }
    if (requestedThreadId) {
      if (params.observeGoal) {
        await readAndPublishGoalSnapshot(appServerClient, nextThreadId);
      }
      nativeReadyThreadId = nextThreadId;
      publishThreadIdentity(nextThreadId);
    } else {
      goalObservationState = 'observed';
    }
    captureMcpDiscovery(appServerClient, nextThreadId);
    return nextThreadId;
  };

  const openSession = async (options?: Readonly<Record<string, unknown>>): Promise<string> => {
    let retryDelayMs = CODEX_APP_SERVER_STATE_RUNTIME_RETRY_INITIAL_DELAY_MS;
    while (true) {
      try {
        return await openSessionOnce(options);
      } catch (error) {
        if (disposed || !isCodexAppServerStateRuntimeInitializationFailure(error)) {
          throw error;
        }
        params.host.logger.debug('Retrying Codex app-server session startup after shared state runtime initialization failed', {
          retryDelayMs,
        });
        await delay(retryDelayMs);
        retryDelayMs = Math.min(
          retryDelayMs * 2,
          CODEX_APP_SERVER_STATE_RUNTIME_RETRY_MAX_DELAY_MS,
        );
      }
    }
  };

  const ensureThreadId = async (requestedSessionId?: string | null): Promise<string> => {
    const requested = readExactCodexProviderSessionId(requestedSessionId);
    return threadId && (!requested || requested === threadId)
      ? threadId
      : await openSession(requested ? { existingSessionId: requested, importHistory: false } : undefined);
  };

  const prepareProviderCliAttach = async (): Promise<string> => {
    const attachedThreadId = await ensureThreadId();
    if (nativeReadyThreadId !== attachedThreadId) {
      const appServerClient = await ensureClient();
      await appServerClient.request('thread/name/set', {
        threadId: attachedThreadId,
        name: nativeAttachmentThreadName,
      });
      // A fresh paginated Codex thread needs metadata and a full read to
      // persist its zero-turn rollout before another client can resume it.
      const snapshot = await appServerClient.request('thread/read', {
        threadId: attachedThreadId,
        includeTurns: true,
      });
      if (readThreadId(snapshot) !== attachedThreadId || threadId !== attachedThreadId) {
        throw new Error('Codex native attachment materialized a different thread');
      }
      const observedPath = readRecord(readRecord(snapshot)?.thread)?.path;
      if (typeof observedPath === 'string' && observedPath.length > 0) {
        nativeTranscript = { threadId: attachedThreadId, path: observedPath };
      }
      nativeReadyThreadId = attachedThreadId;
    }
    publishThreadIdentity(attachedThreadId);
    return attachedThreadId;
  };

  const realtimeConversation = createCodexAppServerRealtimeConversation({
    getClient: ensureClient,
    getThreadId: () => threadId,
    onThreadAccepted: publishThreadIdentity,
    providerBindingDeliveryMode: params.providerBindingDeliveryMode,
    isDisposed: () => disposed,
    isRuntimeExited: () => unexpectedExitObserved,
    settlementTimeoutMs: readCodexAppServerRealtimeStartTimeoutMs(readRuntimeProcessEnv()),
  });

  const publishRunningPermissionMode = (turn: PendingTurn): void => {
    let runningPermissionMode = turn.nativeRunningPermissionMode;
    if (params.executionRunId !== undefined || pendingTurn !== turn || !turn.providerStartAcknowledged || !runningPermissionMode) return;
    if (runningPermissionMode === 'default' || runningPermissionMode === 'safe-yolo') {
      runningPermissionMode = turn.approvalsReviewer === 'auto_review' || turn.approvalsReviewer === 'live_auto_review'
        ? 'safe-yolo' : 'default';
    }
    publishRuntimeEvent({
      kind: 'turn-permission-observed',
      turnId: turn.sessionTurnId,
      runningPermissionMode,
      selectedPermissionMode: currentCollaborationModeId === 'plan'
        ? 'plan'
        : normalizeAcpPermissionIntent(currentPermissionMode),
    });
  };

  type NativeStart = {
    observation: PendingTurn['agentTurnIdObservation'];
    agentTurnId: string | null;
    value?: unknown;
  };

  const ownsNativeStart = (
    turn: PendingTurn,
    observation: NativeStart['observation'],
    allowSettled = false,
  ): boolean => !disposed && turn.agentTurnIdObservation === observation && !turn.loginInterruption
    && (pendingTurn === turn || (allowSettled && turn.agentTurnId !== null
      && terminatedProviderTurnIds.get(turn.agentTurnId) === turn.sessionTurnId));

  const acknowledgeNativeTurnStart = (turn: PendingTurn, started: NativeStart, allowSettled = false): boolean => {
    if (!ownsNativeStart(turn, started.observation, allowSettled)) return false;
    nativeReadyThreadId = turn.threadId;
    publishThreadIdentity(turn.threadId);
    turn.providerStartAcknowledged = true;
    if (started.agentTurnId && observePendingTurnAgentTurnId(turn, started.agentTurnId) && !turn.compaction) {
      publishRuntimeEvent({
        kind: 'turn-agent-id-observed', turnId: turn.sessionTurnId, agentTurnId: started.agentTurnId,
      });
    }
    return true;
  };

  const captureNativeRequestAccount = async (activeTurn: PendingTurn): Promise<void> => {
    // Capture at native dispatch, after collaboration resolution and auth
    // applications that settled while that resolution was awaiting.
    await waitForConnectedServiceAuthApply();
    const identity = latestConnectedServiceRuntimeIdentity;
    activeTurn.providerOperationIdentity = apiKeyOperationIdentity ?? (params.initialProviderConnectionId ? null : identity);
    activeTurn.providerAccountScope = undefined;
    if (apiKeyOperationIdentity || params.initialProviderConnectionId || !params.connectedAccountService || !identity) return;
    const liveAccount = await readLiveProviderAccount();
    await waitForConnectedServiceAuthApply();
    // Refresh/apply invalidates the incumbent attempt, even if application
    // fails or returns to A. Never restore it from a later read/end state.
    if (activeTurn.providerOperationIdentity !== identity
      || isCodexRequestUsageIdentityContradicted(identity, liveAccount)) {
      activeTurn.providerOperationIdentity = null;
      return;
    }
    activeTurn.providerAccountScope = liveAccount?.accountScope;
  };

  const dispatchNativeTurn = async (
    turn: PendingTurn,
    appServerClient: DisposableCodexAppServerClient,
    method: 'turn/start' | 'thread/compact/start',
    request: Record<string, unknown>,
    onDispatch?: () => void,
    resetThread?: () => Promise<void>,
    replacing = false,
  ): Promise<NativeStart | undefined> => {
    let observation = turn.agentTurnIdObservation;
    const gap = turn.loginInterruption;
    try {
      await captureNativeRequestAccount(turn);
      if (disposed || pendingTurn !== turn || turn.agentTurnIdObservation !== observation
        || turn.loginInterruption !== gap) return;
      if (gap) {
        Object.assign(turn, createNativeTurnObservation());
        observation = turn.agentTurnIdObservation;
        delete turn.loginInterruption;
        turn.compaction?.restartNativeItemObservation();
        turn.rateLimits = undefined;
        turn.failureEvidence = undefined;
        turn.refusedRenewal = undefined;
        turn.retryAttempt = undefined;
        turn.retrying = undefined;
      }
      if (method === 'turn/start') observation.adoptedOperation = 'answer';
      observation.dispatched = true;
      onDispatch?.();
      const approvalsReviewerAtDispatch = turn.approvalsReviewer;
      const responseWait = new AbortController();
      const response = appServerClient.request(method, request, { signal: responseWait.signal })
        .then(value => ({ value, agentTurnId: readTurnId(value) }));
      publishSteerAvailability();
      try {
        const started = await Promise.race([
          response,
          observation.promise.then(async agentTurnId => agentTurnId ? { agentTurnId } : await response),
        ]);
        if (!('value' in started)) responseWait.abort();
        if (ownsNativeStart(turn, observation, !replacing && method === 'turn/start')) {
          if (method === 'turn/start' && turn.threadId === threadId && appServerClient === client) {
            // An acknowledged turn/start can update the defaults for later Goal turns.
            confirmedThreadPermission = {
              threadId: turn.threadId,
              nativeRunningPermissionMode: turn.nativeRunningPermissionMode,
              nativeApprovalPolicyAtStart: turn.nativeApprovalPolicyAtStart,
              approvalsReviewer: approvalsReviewerAtDispatch ?? 'user',
            };
          }
          return { ...started, observation };
        }
      } finally {
        if (resetThread) await resetThread();
      }
    } catch (error) {
      if (turn.agentTurnIdObservation !== observation || (turn.loginInterruption && turn.loginInterruption !== gap)) return;
      if (!replacing) throw error;
      if (disposed || pendingTurn !== turn) return;
      if (onDispatch && !turn.loginInterruption && shouldRetryWithoutCodexAppServerPermissionProfile(error, request)) throw error;
      if (turn.interruptionReason) {
        finishPendingTurn('interrupted', { threadId: turn.threadId });
      } else {
        failPendingTurn(error instanceof Error ? error : new Error(String(error)));
      }
    }
  };

  const startTurnPromptAttempt = async (
    input: CodexAppServerInput,
    options?: CodexAppServerSendOptions,
  ): Promise<void | CodexAppServerSendResult> => {
    const prompt = input.text;
    let activeThreadId: string;
    let appServerClient: DisposableCodexAppServerClient;
    try {
      await waitForConnectedServiceAuthApply();
      activeThreadId = await ensureThreadId().catch(error => {
        if (isExecLaunchRefusal(error)) throw error;
        throw createCodexAppServerTurnFailure({ value: error, phase: 'thread_open', resolveMcpServerName });
      });
      await waitForConnectedServiceAuthApply();
      if (pendingTurn && !pendingTurn.compaction) {
        throw Object.assign(new Error('Codex app-server already has a turn in flight'), { code: 'codex_app_server_turn_in_flight' });
      }
      appServerClient = await ensureClient();
      await waitForConnectedServiceAuthApply();
      while (pendingTurn?.compaction) await pendingTurn.promise;
      options?.signal?.throwIfAborted();
      if (disposed || unexpectedExitObserved) throw new Error('Codex app-server runtime has ended.');
      if (pendingTurn) throw Object.assign(new Error('Codex app-server already has a turn in flight'), { code: 'codex_app_server_turn_in_flight' });
    } catch (error) {
      const execNotStarted = isExecLaunchRefusal(error);
      const failure = createCodexAppServerTurnFailure({ value: error,
        phase: execNotStarted ? 'client_start' : 'thread_open', inputNotDispatched: true, resolveMcpServerName });
      Object.assign(failure, { runtimeIssueV1: buildCodexAppServerTurnFailureIssue(failure) });
      params.host.logger.warn('Codex app-server turn preparation failed', {
        ...buildCodexAppServerSafeErrorIdentity(execNotStarted ? error : failure), ...readCodexAppServerFailureLogFacts(failure),
      });
      // Host Exec evidence describes this launch only. This preparation boundary
      // additionally proves that this input has not reached turn/start.
      if (isExecLaunchRefusal(error)) {
        return { status: 'rejected', diagnosticCode: error.code, retryable: error.retryable,
          failureCause: readCodexAppServerFailureCause(failure),
          diagnostic: 'Native process launch was refused before input dispatch.' };
      }
      throw failure;
    }
    const pendingProviderPrompt = trackPendingProviderPrompt(options);
    turnSeq += 1;
    const activeTurn = createPendingTurn(
      activeThreadId,
      readRuntimeTurnId(options) ?? createCodexAppServerTurnId(),
      pendingProviderPrompt,
      null,
    );
    activeTurn.promptCache = { turnStartedAtMs: Date.now() };
    settledPromptCache = null;
    pendingTurn = activeTurn;
    terminalPendingTurnFailure = null;
    void activeTurn.promise.catch(() => undefined);
    setActive(true);
    publishRuntimeEvent({
      kind: 'turn-start',
      turnId: activeTurn.sessionTurnId,
      startedBy: 'user',
    });
    let turnStartDispatched = false;
    try {
      if (ownDefaultModelRequested) {
        ownDefaultModelRequested = false;
        const controls = await readCodexAppServerModels({ client: appServerClient, configuredModelCwd: params.directory });
        currentModelId = controls.configuredModelId ?? controls.currentModelId;
      }
      const requestedModeId = currentCollaborationModeId;
      let collaborationModePayload = currentCollaborationModePayload;
      if (requestedModeId === 'default') {
        // A resumed thread's mode may be unknown. A Default intent can then
        // switch it without replacing the native model or its reasoning effort.
        if (modesSnapshot.currentModeId !== 'default' && currentModelId) {
          collaborationModePayload = (await resolveCollaborationMode(requestedModeId))?.payload ?? null;
        }
      } else if (requestedModeId && !collaborationModePayload) {
        collaborationModePayload = (await resolveCollaborationMode(requestedModeId))?.payload ?? null;
        currentCollaborationModePayload = collaborationModePayload;
      }
      const requestedPermissionMode = currentPermissionMode;
      const requestedPolicy = resolveCurrentPolicy();
      activeTurn.approvalsReviewer = requestedPolicy?.approvalsReviewer;
      const ownerDefaultApprovalCandidate = options?.followsSessionPolicy === true && requestedPermissionMode === 'default'
        && requestedModeId !== 'plan' && (requestedModeId !== null || modesSnapshot.currentModeId !== 'plan')
        && requestedPolicy?.approvalPolicy === 'untrusted' && requestedPolicy.sandbox === 'workspace-write'
        && !nativeSandboxUnavailable && !ownerDefaultThreadResetUnavailable;
      const allowsOnRequestApproval = ownerDefaultApprovalCandidate
        ? await appServerClient.allowsOnRequestApproval?.() ?? true
        : false;
      let ownerDefaultApproval = ownerDefaultApprovalCandidate && allowsOnRequestApproval;
      const resetOwnerDefaultThread = async (): Promise<void> => {
        try {
          await appServerClient.request('thread/settings/update', {
            threadId: activeTurn.threadId, approvalPolicy: 'untrusted',
          });
          ownerDefaultThreadResetPrepared = true;
          if (confirmedThreadPermission?.threadId === activeTurn.threadId && appServerClient === client) {
            confirmedThreadPermission.nativeApprovalPolicyAtStart = 'untrusted';
          }
        } catch {
          ownerDefaultThreadResetPrepared = false;
          ownerDefaultThreadResetUnavailable = true;
        }
      };
      if (ownerDefaultApproval && !ownerDefaultThreadResetPrepared) {
        await resetOwnerDefaultThread();
        if (ownerDefaultThreadResetUnavailable) ownerDefaultApproval = false;
      }
      const policy = ownerDefaultApproval
        ? { ...requestedPolicy, approvalPolicy: 'on-request' as const }
        : await resolveCodexAppServerApprovalReviewer(requestedPolicy, appServerClient);
      // A turn's sandbox replaces the one the thread started with, so it carries the person's own Codex settings.
      await ensureNativeWorkspaceAccess(appServerClient, policy);
      const effectiveReasoningEffort = providerDisablesReasoning ? 'none' : currentReasoningEffort;
      const observedThreadEffort = nativeThreadEffort && nativeThreadEffort.modelId === currentModelId
        ? nativeThreadEffort.value
        : null;
      const collaborationReasoningEffort = effectiveReasoningEffort ?? observedThreadEffort;
      const turnInput = buildCodexAppServerTurnInput({
        text: prompt,
        ...(input.structuredInput === undefined ? {} : { structuredInput: input.structuredInput }),
      });
      const requestParams: Record<string, unknown> = {
        ...buildCodexAppServerPermissionParams({
          policy,
          support: permissionSupport,
          target: 'turn',
          nativeWorkspaceAccess,
        }),
        threadId: activeThreadId,
        input: turnInput,
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        ...(pendingProviderPrompt.localInputIds[0]
          ? { clientUserMessageId: pendingProviderPrompt.localInputIds[0] }
          : {}),
        ...(currentModelId ? { model: currentModelId } : {}),
        ...(effectiveReasoningEffort ? { effort: effectiveReasoningEffort } : {}),
        ...buildThreadServiceTierParams(currentServiceTier, hasServiceTierOverride),
        ...(collaborationModePayload
          ? {
              collaborationMode: {
                ...collaborationModePayload,
                settings: {
                  ...collaborationModePayload.settings,
                  ...(currentModelId ? { model: currentModelId } : {}),
                  ...(collaborationReasoningEffort ? { reasoning_effort: collaborationReasoningEffort } : {}),
                },
              },
            }
          : {}),
      };
      const dispatchTurnStart = (request: Record<string, unknown>, replacing = false) => dispatchNativeTurn(
        activeTurn, appServerClient, 'turn/start', request, () => {
          activeTurn.nativePermissionPolicyKey = serializeCodexAppServerPolicy(requestedPolicy);
          activeTurn.nativeApprovalPolicyAtStart = trimStringValue(policy?.approvalPolicy) ?? undefined;
          if (policy) {
            const selectedMode = normalizeAcpPermissionIntent(requestedPermissionMode);
            activeTurn.nativeRunningPermissionMode = (requestedModeId === 'plan' && selectedMode !== 'yolo') || policy.sandbox === 'read-only'
              ? 'read-only'
              : selectedMode;
          }
          activeTurn.approvalsReviewer = policy?.approvalsReviewer;
          if (ownerDefaultApproval) activeTurn.ownerDefaultApproval = true;
          if (requestedModeId === 'plan' || requestedPermissionMode === 'plan' || requestedPermissionMode === 'read-only'
            || policy?.sandbox === 'read-only' || typeof policy?.approvalPolicy !== 'string' || policy.approvalPolicy === 'never') {
            activeTurn.blocksLiveAutoReview = true;
          }
          turnStartDispatched = true;
        },
        ownerDefaultApproval ? resetOwnerDefaultThread : undefined,
        replacing,
      );
      const requestTurnStart = async (params: Record<string, unknown>, replacing = false) => {
        const observation = activeTurn.agentTurnIdObservation;
        return await dispatchTurnStart(params, replacing)
          .then((result) => {
            if (result && ownsNativeStart(activeTurn, result.observation, !replacing)
              && Object.prototype.hasOwnProperty.call(params, 'permissions')) {
              permissionSupport = 'supported';
            }
            return result;
          })
          .catch(async (error: unknown) => {
            if (!policy || !shouldRetryWithoutCodexAppServerPermissionProfile(error, params)) {
              throw error;
            }
            if (pendingTurn !== activeTurn || activeTurn.loginInterruption
              || (!replacing && activeTurn.agentTurnIdObservation !== observation)) throw error;
            permissionSupport = 'legacy';
            const retryParams = { ...params };
            delete retryParams.permissions;
            turnStartDispatched = false;
            return await dispatchTurnStart({
              ...retryParams,
              ...buildCodexAppServerLegacyPermissionParams({ policy, target: 'turn' }),
            }, replacing);
          });
      };
      activeTurn.restartNativeAnswer = async () => {
        const { clientUserMessageId: _originalInput, ...continuation } = requestParams;
        const started = await requestTurnStart({ ...continuation, input: [] }, true);
        if (started && acknowledgeNativeTurnStart(activeTurn, started)) replayDeferredTerminalNotification(activeTurn);
      };
      const started = await requestTurnStart(requestParams);
      if (!started || !ownsNativeStart(activeTurn, started.observation, true)) {
        clearPendingProviderPrompt(pendingProviderPrompt);
        return;
      }
      if (collaborationModePayload && requestedModeId) publishCurrentMode(requestedModeId);
      const observedModel = 'value' in started ? readModelId(started.value) : null;
      publishCurrentModel(observedModel, trimStringValue(requestParams.model), effectiveReasoningEffort);
      acknowledgeNativeTurnStart(activeTurn, started, true);
      if (requestedPermissionMode !== currentPermissionMode || requestedModeId !== currentCollaborationModeId) {
        publishRunningPermissionMode(activeTurn);
        if (nativeGoalStatus === 'active' && requestedPermissionMode !== currentPermissionMode) {
          // turn/start can store the old sandbox even though the choice already updated the thread.
          await sendCurrentPolicyToThread(appServerClient, activeTurn.threadId).catch((error: unknown) => {
            params.host.logger.warn('Codex Goal thread policy update after turn start failed', {
              errorName: error instanceof Error ? error.name : typeof error,
            });
          });
        }
      }
      publishSkillMentions(activeTurn, turnInput);
      if (ownsNativeStart(activeTurn, started.observation)) replayDeferredTerminalNotification(activeTurn);
      clearPendingProviderPrompt(pendingProviderPrompt);
    } catch (error) {
      const classifiedFailure = createCodexAppServerTurnFailure({
            value: error,
            providerConnectionId: params.initialProviderConnectionId,
            phase: 'turn_start',
            inputNotDispatched: !turnStartDispatched,
            sourceAccountIdentity: activeTurn.providerOperationIdentity,
            providerStartRejected: pendingTurn === activeTurn
              && !activeTurn.providerStartAcknowledged
              && activeTurn.agentTurnId === null
              && activeTurn.deferredTerminalNotification === null
              && isCodexAppServerApplicationRejectionForMethod(error, 'turn/start') ? 'turn/start' : undefined,
          });
      const failure = !turnStartDispatched || readCodexAppServerStartRejection(classifiedFailure)
        ? classifiedFailure : error instanceof Error ? error : new Error(String(error));
      failPendingTurn(failure, classifiedFailure);
      if (readCodexAppServerStartRejection(failure)) {
        // Quota evidence can defer settlement. Finish attempted lifecycle while
        // native admission still buffers it, before the host can dispose us.
        await activeTurn.promise.catch(() => undefined);
      }
      throw failure;
    }
  };

  const sendTurnPrompt = async (
    input: CodexAppServerInput,
    options?: CodexAppServerSendOptions,
  ): Promise<void | CodexAppServerSendResult> => {
    terminalPendingTurnFailure = null;
    return await startTurnPromptAttempt(input, options);
  };

  const waitForTurnCompletion = async (): Promise<void> => {
    const activeTurn = pendingTurn;
    if (activeTurn) {
      await activeTurn.promise;
      return;
    }
    const terminalFailure = terminalPendingTurnFailure;
    if (terminalFailure) {
      terminalPendingTurnFailure = null;
      throw terminalFailure;
    }
  };

  const observeCompletionInBackground = (submitted: Promise<void | CodexAppServerSendResult>): void => {
    backgroundCompletion = submitted.then(() => waitForTurnCompletion());
    void backgroundCompletion.catch((error: unknown) => {
      params.host.logger.debug(
        'Codex app-server background turn completion failed',
        buildCodexAppServerBackgroundCompletionFailureDiagnostics(error),
      );
    });
  };

  const waitForActiveProviderTurnId = async (activeTurn: PendingTurn): Promise<string | null> => {
    return activeTurn.agentTurnId ?? await activeTurn.agentTurnIdObservation.promise;
  };

  const updateActiveApprovalsReviewer = async (turnId: string, policy: CodexTerminalPermissionPolicy): Promise<void> => {
    const activeTurn = pendingTurn;
    const appServerClient = client;
    if (!activeTurn || activeTurn.sessionTurnId !== turnId || !appServerClient) return;
    const wantsAuto = policy.approvalPolicy === 'on-request' && policy.approvalsReviewer === 'auto_review';
    if (!wantsAuto && activeTurn.approvalsReviewer !== 'auto_review' && activeTurn.approvalsReviewer !== 'live_auto_review') return;
    const agentTurnId = await waitForActiveProviderTurnId(activeTurn);
    if (!agentTurnId || pendingTurn !== activeTurn) return;
    const auto = wantsAuto && !activeTurn.blocksLiveAutoReview;
    if (auto && activeTurn.nativeApprovalPolicyAtStart !== 'on-request') return;
    const approvalsReviewer = auto
      ? (await resolveCodexAppServerApprovalReviewer(policy, appServerClient))?.approvalsReviewer
      : 'user';
    if (!approvalsReviewer || pendingTurn !== activeTurn || (auto && activeTurn.blocksLiveAutoReview)) return;
    const previous = activeTurn.approvalsReviewer;
    if (approvalsReviewer === 'user' ? previous !== 'auto_review' && previous !== 'live_auto_review'
      : previous === 'auto_review' || previous === 'live_auto_review') return;

    // Keep an independently limited input in the queue while Codex may auto-review
    // this turn's future steps. The setting is published before its reply arrives.
    if (approvalsReviewer === 'auto_review') activeTurn.approvalsReviewer = 'live_auto_review';
    const method = 'turn/settings/update';
    try {
      const result = readRecord(await appServerClient.request(method, {
        threadId: activeTurn.threadId, turnId: agentTurnId, approvalsReviewer,
      }));
      if (result?.status === 'applied') {
        if (approvalsReviewer === 'user') activeTurn.approvalsReviewer = 'user';
        return;
      }
      if (result?.status === 'targetUnavailable') activeTurn.approvalsReviewer = previous;
    } catch (error) {
      if (readJsonRpcApplicationRejection(error)) activeTurn.approvalsReviewer = previous;
      if (approvalsReviewer === 'user' && pendingTurn === activeTurn) throw error;
      return;
    }
    // The new policy is already stored for the next turn. Tightening in flight
    // needs confirmation, while loosening can take effect at the next turn.
    if (approvalsReviewer === 'user' && pendingTurn === activeTurn) {
      throw new Error('Codex did not confirm the live reviewer setting');
    }
  };

  const steerInFlightTurn = async (
    input: CodexAppServerInput,
    options?: CodexAppServerSendOptions,
  ): Promise<void> => {
    const message = input.text;
    const activeTurn = pendingTurn;
    if (!activeTurn) throw new CodexSteerRequiresOwnTurnError();
    const assertActiveTurnSteerable = (): void => {
      if (pendingTurn !== activeTurn || !canSteerPrompt()) {
        throw new CodexSteerRequiresOwnTurnError();
      }
    };
    const agentTurnId = await waitForActiveProviderTurnId(activeTurn);
    assertActiveTurnSteerable();
    if (!agentTurnId) throw new CodexSteerRequiresOwnTurnError();
    const appServerClient = await ensureClient();
    assertActiveTurnSteerable();
    const userMessageSeq = readRuntimeUserMessageSeq(options);
    const turnInput = buildCodexAppServerTurnInput({
      text: message,
      ...(input.structuredInput === undefined ? {} : { structuredInput: input.structuredInput }),
    });
    let steerInput = turnInput;
    if (turnInput.some(item => item.type === 'skill')) {
      const signal = options?.signal;
      steerInput = await expandCodexSteerSkills(turnInput, {
        client: { request: (method, args) => appServerClient.request(method, args, signal ? { signal } : undefined) },
        cwd: params.directory,
        signal,
      });
      assertActiveTurnSteerable();
    }
    if (!options?.followsSessionPolicy) {
      const ceiling = resolvePermissionPrivilegeOrdinal(options?.admittedPermissionCeiling);
      const running = resolvePermissionPrivilegeOrdinal(activeTurn.nativeRunningPermissionMode);
      if (activeTurn.ownerDefaultApproval || activeTurn.approvalsReviewer === 'live_auto_review'
        || (ceiling !== null && (running === null || ceiling < running))) {
        throw new CodexSteerRequiresOwnTurnError();
      }
      activeTurn.blocksLiveAutoReview = true;
    }
    const pendingProviderPrompt = trackPendingProviderPrompt(options, activeTurn);
    const clientUserMessageId = pendingProviderPrompt.localInputIds[0] ?? null;
    const acceptance = pendingProviderPrompt.providerAcceptance;
    const responseWait = acceptance ? new AbortController() : null;
    try {
      const response = appServerClient.request('turn/steer', {
        threadId: activeTurn.threadId,
        input: steerInput,
        expectedTurnId: agentTurnId,
        ...(clientUserMessageId ? { clientUserMessageId } : {}),
      }, responseWait ? { signal: responseWait.signal } : undefined);
      if (acceptance) {
        // The matching item proves delivery even if the RPC reply is lost.
        try {
          await Promise.race([acceptance.promise, response.then(() => acceptance.promise)]);
        } catch (error) {
          // Completion can precede the refusal of the issued request.
          if (error === steerTurnCompleted) await response;
          throw error;
        }
      } else {
        await response;
      }
    } catch (error) {
      rejectProviderAcceptance(acceptance, error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      responseWait?.abort();
      // Codex can emit the item after answering. Keep the dispatched id until this turn settles.
      if (!clientUserMessageId) clearPendingProviderPrompt(pendingProviderPrompt);
    }
    publishSkillMentions(activeTurn, turnInput);
    for (const seq of pendingProviderPrompt.userMessageSeqs) {
      appendRollbackUserMessageSeq(activeTurn, seq);
    }
    publishRuntimeEvent({
      kind: 'turn-input-appended',
      turnId: activeTurn.sessionTurnId,
      agentTurnId,
      ...(userMessageSeq === null ? {} : { userMessageSeq }),
    });
  };

  const interruptNativeChildren = (appServerClient: DisposableCodexAppServerClient): void => {
    // Helpers have independent turns and can outlive the parent turn that launched them.
    for (const { threadId, turnId } of nativeChildren.readRunningChildren()) {
      void requestCodexTurnInterrupt({ client: appServerClient, logger: params.host.logger, threadId, turnId }).catch(error => {
        params.host.logger.warn('Codex child turn interrupt failed', buildCodexAppServerSafeErrorIdentity(error));
      });
    }
  };

  const interruptPendingTurn = async (activeTurn: PendingTurn): Promise<void> => {
    if (client) {
      interruptNativeChildren(client);
      for (const threadId of nativeChildren.readBackgroundCommandThreads()) {
        void requestCodexBackgroundTerminalCleanup({ client, logger: params.host.logger, threadId });
      }
    }
    if (activeTurn.loginInterruption) {
      finishPendingTurn('interrupted', activeTurn.loginInterruption.receipt);
      return;
    }
    // A turn/start reply identifies the turn. Only native start makes Stop actionable.
    const observation = activeTurn.agentTurnIdObservation;
    const agentTurnId = await Promise.race([
      activeTurn.nativeStarted.promise,
      activeTurn.promise.then(() => null, () => null),
    ]);
    if (!agentTurnId) return;
    const appServerClient = client ?? await clientPromise;
    if (!appServerClient || !ownsNativeStart(activeTurn, observation) || activeTurn.failureSettling) return;
    params.host.logger.debug('Codex app-server turn interrupt requested', {
      turnId: activeTurn.sessionTurnId,
      threadId: activeTurn.threadId,
      agentTurnId,
    });
    const interrupt = await requestCodexTurnInterrupt({
      client: appServerClient,
      logger: params.host.logger,
      threadId: activeTurn.threadId,
      turnId: agentTurnId,
      reconcileRefusal: async error => {
        if (pendingTurn !== activeTurn || activeTurn.failureSettling) return true;
        const refusal = readJsonRpcApplicationRejection(error);
        if (refusal?.method !== 'turn/interrupt' || refusal.providerErrorCode !== -32600) return false;
        // Codex uses the same code for an idle thread and an ID mismatch.
        // Ask the thread owner once and preserve any recorded terminal outcome.
        const result = await appServerClient.request('thread/read', {
          threadId: activeTurn.threadId,
          includeTurns: true,
        }).catch(() => undefined);
        if (pendingTurn !== activeTurn || activeTurn.failureSettling) return true;
        const thread = readRecord(readRecord(result)?.thread);
        if (thread?.id !== activeTurn.threadId) return false;
        const turn = Array.isArray(thread.turns)
          ? thread.turns.map(readRecord).find(candidate => candidate?.id === agentTurnId)
          : undefined;
        if (turn?.status === 'completed' || turn?.status === 'interrupted' || turn?.status === 'failed') {
          handleTurnCompletedNotification({ threadId: activeTurn.threadId, turn }, true);
          return true;
        }
        if (readRecord(thread.status)?.type !== 'idle') return false;
        completePendingTurn('interrupted', { threadId: activeTurn.threadId, turnId: agentTurnId }, undefined, true);
        return true;
      },
    });
    params.host.logger.debug('Codex app-server turn interrupt request settled', {
      turnId: activeTurn.sessionTurnId,
      agentTurnId,
      outcome: interrupt,
    });
    if (interrupt === 'providerTerminal') return;
    await activeTurn.promise.catch(() => undefined);
    params.host.logger.debug('Codex app-server turn settled after interrupt', {
      turnId: activeTurn.sessionTurnId,
      agentTurnId,
    });
  };

  const cancelTurn = async (reason: CodexAppServerTurnCancelReason): Promise<void> => {
    nativeChildren.stopApprovals();
    const activeTurn = pendingTurn;
    if (!activeTurn) {
      setActive(false);
      return;
    }
    activeTurn.interruptionReason ??= reason;
    return activeTurn.cancellation ??= interruptPendingTurn(activeTurn);
  };

  const rollbackCheckpointUnavailable = {
    status: 'unavailable', retryable: false,
    diagnostic: { code: 'codex_rollback_checkpoint_unavailable', severity: 'error' },
  } as const;

  const rollbackNativeConversation = async (
    request: AgentSessionConversationRollbackRequest,
  ): Promise<AgentSessionConversationRollbackResult> => {
    if (!threadId || threadId !== request.providerSessionId || pendingTurn) {
      return {
        status: 'unavailable',
        retryable: false,
        diagnostic: { code: 'codex_rollback_session_unavailable', severity: 'error' },
      };
    }
    const providerCheckpoints = request.affectedTurns.map(turn => readCodexNativeTurnCheckpoint(turn.providerCheckpoint));
    const beforeTurnId = providerCheckpoints[0]?.[0];
    if (!beforeTurnId || providerCheckpoints.some(checkpoint => checkpoint.length === 0)) {
      return rollbackCheckpointUnavailable;
    }
    try {
      const appServerClient = await ensureClient();
      try {
        await appServerClient.request('thread/revert', { threadId, beforeTurnId });
      } catch (error) {
        if (!isCodexAppServerDefinitiveMethodNotFoundError(error, 'thread/revert')) throw error;
        let numTurns = request.affectedTurns.length;
        if (providerCheckpoints.some(checkpoint => checkpoint.length > 1)) {
          const reply = await appServerClient.request('thread/read', { threadId, includeTurns: true }).catch(() => null);
          const thread = readRecord(readRecord(reply)?.thread);
          const turns = thread?.id === threadId && Array.isArray(thread.turns) ? thread.turns : [];
          const nativeTurnIds = turns.map(turn => readRecord(turn)?.id);
          const first = nativeTurnIds.indexOf(beforeTurnId);
          const affected = providerCheckpoints.flat();
          let next = first;
          for (const id of affected) {
            if (next < 0) break;
            const index = nativeTurnIds.indexOf(id, next);
            next = index < 0 ? -1 : index + 1;
          }
          if (next < 0) return rollbackCheckpointUnavailable;
          numTurns = turns.length - first;
        }
        await appServerClient.request('thread/rollback', { threadId, numTurns });
      }
      return { status: 'applied' };
    } catch {
      return {
        status: 'outcomeUnknown',
        diagnostic: { code: 'codex_rollback_outcome_unknown', severity: 'error' },
      };
    }
  };

  const reconcileNativeConversationRollback = async (
    request: AgentSessionConversationRollbackRequest,
  ): Promise<AgentSessionConversationRollbackReconciliationResult> => {
    if (!threadId || threadId !== request.providerSessionId) {
      return {
        status: 'unavailable',
        retryable: false,
        diagnostic: { code: 'codex_rollback_session_unavailable', severity: 'error' },
      };
    }
    const providerCheckpoints = request.affectedTurns.map(turn => readCodexNativeTurnCheckpoint(turn.providerCheckpoint));
    if (providerCheckpoints.some(checkpoint => checkpoint.length === 0)) return rollbackCheckpointUnavailable;
    try {
      const client = await ensureClient();
      const affected = new Set(providerCheckpoints.flat());
      const seenCursors = new Set<string>();
      let cursor: string | null = null;
      for (;;) {
        const response = readRecord(await client.request('thread/turns/list', {
          threadId,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        }));
        for (const turn of Array.isArray(response?.data) ? response.data : []) {
          const id = trimStringValue(readRecord(turn)?.id);
          if (id && affected.has(id)) return { status: 'notApplied' };
        }
        const nextCursor = trimStringValue(response?.nextCursor);
        if (!nextCursor) return { status: 'applied' };
        if (seenCursors.has(nextCursor)) throw new Error('Codex thread turn pagination repeated a cursor');
        seenCursors.add(nextCursor);
        cursor = nextCursor;
      }
    } catch {
      return {
        status: 'unavailable',
        retryable: true,
        diagnostic: { code: 'codex_rollback_reconciliation_failed', severity: 'error' },
      };
    }
  };

  const resetOrDisposeRuntime = async (): Promise<void> => {
    disposed = true;
    scheduledCredentialRenewal = null;
    nativeChildren.stopApprovals();
    publishSteerAvailability();
    activeInputBinding?.dispose();
    modelsBinding?.dispose();
    modelListeners.clear();
    modesBinding?.dispose();
    modeListeners.clear();
    await realtimeConversation.dispose();
    clearAllPendingProviderPrompts(new Error('Codex runtime disposed before provider input acceptance was observed'));
    const activeTurn = pendingTurn;
    flushAssistantReasoningProjection('abort');
    activeTurn?.compaction?.finish('cancelled');
    if (activeTurn) settlePendingTurnAgentTurnIdObservation(activeTurn);
    pendingTurn = null;
    if (activeTurn) clearPendingHappierTitleToolNamesForTurn(activeTurn.sessionTurnId);
    activeTurn?.resolve();
    terminalPendingTurnFailure = null;
    terminatedProviderTurnIds.clear();
    settledPromptCache = null;
    pendingHappierTitleToolNamesByCallId.clear();
    publishedGeneratedMediaItemIds.clear();
    threadId = null;
    nativeGoalStatus = null;
    confirmedThreadPermission = null;
    active = false;
    lastActivityAtMs = null;
    backgroundCompletion = null;
    activeChatGptAuthTokensRefreshSelection = null;
    appliedChatGptAccessTokens = null;
    latestConnectedServiceRuntimeIdentity = null;
    const currentClient = client;
    client = null;
    clientPromise = null;
    collaborationModeSelectionCache.clear();
    publishedThreadId = null;
    nativeReadyThreadId = null;
    startedEmptyThreadPolicyKey = null;
    const releaseHost = releaseAppServerHost();
    const [clientRelease, hostRelease] = await Promise.allSettled([
      currentClient?.dispose(),
      releaseHost,
    ]);
    if ((ownsStdioAppServer && currentClient && clientRelease.status === 'fulfilled')
      || (waitsForSharedAppServerExit && releaseHost && hostRelease.status === 'fulfilled')) {
      for (const { scopeId, events } of toolEventProjector.stopBackgroundCommands()) {
        publishProjectedToolEvents(scopeId, null, events);
      }
      nativeChildren.endRunningChildren({ stopBackgroundCommands: true });
    }
    toolEventProjector.clear();
    // What did not end stays here for the next Stop.
    if (clientRelease.status === 'rejected') client ??= currentClient;
    if (clientRelease.status === 'rejected') throw clientRelease.reason;
    if (hostRelease.status === 'rejected') throw hostRelease.reason;
    runtimeSubscribers.clear();
  };

  const buildConnectedServiceRuntimeIdentity = (
    request: CodexConnectedServiceAuthGenerationRequest,
    providerAccountId: string,
    accountLabel: string | null,
  ): CodexConnectedServiceRuntimeIdentity => ({
    serviceId: 'openai-codex',
    providerAccountId,
    accountLabel,
    source: 'applied_credential',
    profileId: resolveCodexAppliedProfileId({
      credential: request.credential,
      selection: request.selection,
      expected: request.expected,
    }),
    groupId: resolveCodexAppliedGroupId({
      selection: request.selection,
      expected: request.expected,
    }),
    generation: resolveCodexAppliedGeneration({
      selection: request.selection,
      expected: request.expected,
    }),
    credentialFingerprint: computeCodexAccessTokenFingerprint(request.credential.oauth.accessToken),
    credentialRevision: request.credentialRevision,
  });

  const buildConnectedServiceApplicationVerification = (
    identity: CodexConnectedServiceRuntimeIdentity,
  ) => ({
    activeAccountId: identity.providerAccountId,
    providerAccountId: identity.providerAccountId,
    proofStrength: 'exact' as const,
    source: 'applied_credential',
    ...(identity.groupId
      && identity.generation !== null
      && identity.credentialRevision
      && identity.credentialFingerprint
      ? {
          generationApplication: {
            serviceId: CODEX_OPENAI_CONNECTED_ACCOUNT_SERVICE_KEY,
            groupId: identity.groupId,
            profileId: identity.profileId,
            generation: identity.generation,
            credentialRevision: identity.credentialRevision,
            credentialFingerprint: identity.credentialFingerprint,
          },
        }
      : {}),
  });

  const requestConnectedServiceLogin = (
    appServerClient: DisposableCodexAppServerClient, method: string, requestParams: unknown,
  ): Promise<unknown> => {
    const attempt = pendingTurn?.loginInterruption ? undefined : pendingTurn?.agentTurnIdObservation;
    const reply = appServerClient.request(method, requestParams);
    if (method === 'account/login/start' && attempt?.dispatched) {
      const accepted = reply.then(() => true, () => false);
      const earlier = attempt.accountLogin;
      attempt.accountLogin = earlier ? earlier.then(applied => applied || accepted) : accepted;
    }
    return reply;
  };

  const mayHandOverScheduledCredentialRenewal = () => scheduledCredentialRenewal !== null
    && !disposed && !unexpectedExitObserved && nativeAuthRefreshesInFlight === 0
    && (activeCredentialRefused || !canReportNativeChildActivity || !nativeChildren.hasWorkingChildren());

  const handOverScheduledCredentialRenewal = (): void => {
    if (!mayHandOverScheduledCredentialRenewal()) return;
    void runConnectedServiceAuthApply(async () => {
      if (!mayHandOverScheduledCredentialRenewal()) return;
      const renewal = scheduledCredentialRenewal;
      scheduledCredentialRenewal = null;
      const appServerClient = client;
      const identity = latestConnectedServiceRuntimeIdentity;
      if (!renewal || !appServerClient || !identity || !runtimeIdentityMatchesActiveSelection(identity)
        || identity.profileId !== renewal.profileId || identity.providerAccountId !== renewal.providerAccountId
        || identity.credentialRevision === renewal.credentialRevision) return;
      const applied = await applyCodexExternalAuthTokens({
        client: { request: (method, requestParams) => requestConnectedServiceLogin(appServerClient, method, requestParams) },
        accountId: renewal.providerAccountId,
        accessToken: renewal.accessToken,
      });
      if (disposed || unexpectedExitObserved || client !== appServerClient
        || latestConnectedServiceRuntimeIdentity !== identity) return;
      if (!applied.applied) {
        params.host.logger.warn('Codex scheduled sign-in could not be handed over', { reason: applied.reason });
        return;
      }
      recordAppliedChatGptAccessTokens(renewal.accessToken, applied.activeAccountId);
      latestConnectedServiceRuntimeIdentity = {
        ...identity,
        credentialFingerprint: activeChatGptAccessTokenFingerprint,
        credentialRevision: renewal.credentialRevision,
        source: 'token_refresh',
      };
    }).catch(() => params.host.logger.warn('Codex scheduled sign-in could not be handed over'));
  };

  const applyRuntimeAuth = async (
    rawRequest: AgentSessionRuntimeAuthApplyRequest,
  ): Promise<AgentSessionRuntimeAuthApplyResult> => {
    const renewal = readCodexScheduledCredentialRenewal(rawRequest);
    if (renewal) {
      const identity = latestConnectedServiceRuntimeIdentity;
      if (!disposed && !unexpectedExitObserved && identity && runtimeIdentityMatchesActiveSelection(identity)
        && identity.profileId === renewal.profileId && identity.providerAccountId === renewal.providerAccountId
        && identity.credentialRevision !== renewal.credentialRevision) {
        scheduledCredentialRenewal = renewal;
        handOverScheduledCredentialRenewal();
      }
      return { ok: true, appliedVia: RUNTIME_MANAGED_CREDENTIAL_RENEWAL };
    }
    return await applyRuntimeAuthGeneration(rawRequest);
  };

  const applyRuntimeAuthGeneration = async (
    rawRequest: AgentSessionRuntimeAuthApplyRequest,
  ): Promise<AgentSessionRuntimeAuthApplyResult> => await runConnectedServiceAuthApply(async () => {
    const request = normalizeCodexConnectedServiceAuthGenerationRequest(rawRequest);
    if (!request) {
      return {
        ok: false,
        errorCode: 'invalid_request',
        error: 'invalid_request',
      };
    }
    if (!params.host.refreshRuntimeAuth) {
      return { ok: false, errorCode: 'codex_refresh_free_auth_unsupported', error: 'refresh_bridge_unavailable' };
    }
    let appServerClient: DisposableCodexAppServerClient;
    try {
      appServerClient = await ensureClient();
    } catch (error) {
      // Without an app-server there is nothing to change while running; a restart gets a new one.
      return {
        ok: false,
        errorCode: CODEX_RUNTIME_UNAVAILABLE_FOR_AUTH_APPLY,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const applied = await applyCodexConnectedServiceAuthGeneration({
      client: {
        request: (method, requestParams) => {
          if (method === 'account/login/start') {
            scheduledCredentialRenewal = null;
            if (request.stoppedWhileWaiting && !pendingTurn) {
              // Foreground cancellation already interrupts children when there is a lead turn.
              interruptNativeChildren(appServerClient);
            }
          }
          return requestConnectedServiceLogin(appServerClient, method, requestParams);
        },
      },
      candidate: request.credential,
      forcedWorkspaceId: request.forcedWorkspaceId,
      forcedLoginMethod: request.forcedLoginMethod,
      refreshSelection: request.selection,
      ...(appliedChatGptAccessTokens ? { activeProviderAccountId: appliedChatGptAccessTokens.accountId } : {}),
      ...(canReportNativeChildActivity && !request.stoppedWhileWaiting
        ? { hasWorkingNativeHelpers: () => {
            const working = nativeChildren.hasWorkingChildren();
            if (working) scheduledCredentialRenewal = null;
            return working;
          } }
        : {}),
      updateRefreshSelection: (selection) => {
        const previousSelection = activeChatGptAuthTokensRefreshSelection;
        activeChatGptAuthTokensRefreshSelection = selection;
        return () => {
          activeChatGptAuthTokensRefreshSelection = previousSelection;
        };
      },
    });
    if (!applied.applied) {
      if (applied.appliedVia === 'direct_live_hot_auth' && applied.activeAccountId) {
        recordAppliedChatGptAccessTokens(request.credential.oauth.accessToken, applied.activeAccountId);
        latestConnectedServiceRuntimeIdentity = buildConnectedServiceRuntimeIdentity(
          request,
          applied.activeAccountId,
          null,
        );
      }
      return {
        ok: false,
        errorCode: applied.reason,
        error: applied.reason,
        ...(applied.appliedVia ? { appliedVia: applied.appliedVia } : {}),
        ...(applied.activeAccountId ? { activeAccountId: applied.activeAccountId } : {}),
      };
    }
    if (disposed) {
      return {
        ok: false,
        errorCode: 'runtime_replaced_during_auth_apply',
        error: 'runtime_replaced_during_auth_apply',
        appliedVia: applied.appliedVia,
        activeAccountId: applied.activeAccountId,
      };
    }

    recordAppliedChatGptAccessTokens(request.credential.oauth.accessToken, applied.activeAccountId);
    clientHasExternalAuthTokens = true;
    const appliedRuntimeIdentity = buildConnectedServiceRuntimeIdentity(
      request,
      applied.activeAccountId,
      null,
    );
    latestConnectedServiceRuntimeIdentity = appliedRuntimeIdentity;
    // Exact provider application and durable auth-store persistence settle the
    // auth operation. The canonical account-usage owner performs the optional
    // live-account verification and quota publication afterward, fenced by the
    // exact identity that was just applied. A slow diagnostic must not turn a
    // successful in-process hot swap into a restart-required fan-out result.
    void (async () => {
      try {
        const result = await readCodexRuntimeRateLimitsSnapshot(appServerClient);
        await recordProviderAccountUsageSnapshot(result.rawSnapshot, {
          operationIdentity: appliedRuntimeIdentity,
          includeLiveAccountIdentity: true,
        });
      } catch (error) {
        params.host.logger.debug('Codex app-server quota snapshot failed after connected-service auth apply (ignored)', {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
    })();

    return {
      ok: true,
      appliedVia: applied.appliedVia,
      activeAccountId: applied.activeAccountId,
      verification: buildConnectedServiceApplicationVerification(appliedRuntimeIdentity),
    };
  });

  const readRuntimeAuthIdentity = async (
    request: AgentSessionRuntimeAuthIdentityRequest,
  ): Promise<AgentSessionRuntimeAuthIdentityResult> => {
    const record = readRecord(request);
    if (!isCodexConnectedServiceId(record?.serviceId)) {
      return {
        ok: false,
        errorCode: 'runtime_identity_probe_unavailable',
        error: 'runtime_identity_probe_unavailable',
      };
    }
    let identity = latestConnectedServiceRuntimeIdentity;
    if (identity && !runtimeIdentityMatchesActiveSelection(identity)) {
      identity = await refreshLiveAccountRuntimeIdentity();
    }
    if (!identity) {
      identity = await refreshLiveAccountRuntimeIdentity();
      if (!identity) {
        return {
          ok: false,
          errorCode: 'runtime_identity_probe_unavailable',
          error: 'runtime_identity_probe_unavailable',
        };
      }
    }
    return {
      ok: true,
      serviceId: 'openai-codex',
      identity: {
        strategy: 'provider_account_id',
        proofStrength: 'exact',
        providerAccountId: identity.providerAccountId,
        ...(identity.accountLabel ? { accountLabel: identity.accountLabel } : {}),
        source: identity.source,
      },
      runtime: {
        safeToProbe: true,
        // Codex owns an in-process account/login/start hot-auth boundary. Keep
        // turn state visible, but never reinterpret it as a restart/defer gate.
        safeToApply: true,
        inProviderTurn: pendingTurn !== null,
        profileId: identity.profileId,
        ...(identity.groupId ? { groupId: identity.groupId } : {}),
        ...(identity.generation === null ? {} : { generation: identity.generation }),
        ...(identity.credentialRevision ? { credentialRevision: identity.credentialRevision } : {}),
      },
    };
  };

  const runtime: CodexAppServerRuntime = {
    managedSessionHooks: createCodexManagedHooks(() => client && threadId ? { client, threadId } : null),
    async controlNativeSubagent(request, options) {
      options?.signal?.throwIfAborted();
      // Codex permits an exact interrupt but restricts direct input to these threads.
      if (request.command.kind !== 'stop') return { status: 'unsupported' };
      const child = nativeChildren.readRunningChild(request.toolId);
      if (!child) return { status: 'not_running' };
      if (!client) return { status: 'unavailable' };
      nativeChildren.stopApproval(child.threadId);
      try {
        await requestCodexTurnInterrupt({ client, logger: params.host.logger, threadId: child.threadId, turnId: child.turnId, signal: options?.signal });
        return { status: 'requested' };
      } catch (error) {
        options?.signal?.throwIfAborted();
        const rejection = readJsonRpcApplicationRejection(error);
        return { status: rejection ? 'rejected' : 'unavailable' };
      }
    },
    goals: createCodexGoalControl(params.goalProjection ?? createCodexGoalProjection(), async (context, run) => {
      context.signal.throwIfAborted();
      return await run(await ensureClient());
    }, setNativeGoal),
    usageLimitRecovery: createCodexUsageLimitRecoveryControl(async (context, options) => {
      context.signal.throwIfAborted();
      const appServerClient = await ensureClient();
      const operationIdentity = latestConnectedServiceRuntimeIdentity;
      const { rawSnapshot } = await readCodexRuntimeRateLimitsSnapshot({
        request: (method, requestParams) => appServerClient.request(method, requestParams, { signal: context.signal }),
      });
      void recordProviderAccountUsageSnapshot(rawSnapshot, { operationIdentity, ...options });
      return rawSnapshot;
    }, hasManagedAccountUsage),
    realtimeConversation,
    prepareProviderCliAttach,
    readNativeTranscriptPath(providerSessionId) {
      return threadId === providerSessionId && nativeTranscript?.threadId === providerSessionId
        ? nativeTranscript.path : null;
    },
    get skillsDelivered() { return skillsDelivered; },
    async readCatalog(request, options) {
      options?.signal?.throwIfAborted();
      const appServerClient = await ensureClient();
      return await readCodexSessionCatalog(request, {
        client: { request: (method, requestParams) => appServerClient.request(method, requestParams, options) },
        cwd: params.directory,
      });
    },
    async prepareSkillDelivery() {
      if (currentSkills) await ensureClient();
    },
    async refreshSkills(request, options) {
      options?.signal?.throwIfAborted();
      if (params.appServerTransport === 'daemonProxy') {
        return { kind: 'restart_required', reason: 'launch_path_unsupported' };
      }
      const appServerClient = await ensureClient();
      await appServerClient.request('skills/extraRoots/set', { extraRoots: [request.skills.skillsRoot] }, options);
      currentSkills = request.skills;
      skillsDelivered = true;
      return { kind: 'applied' };
    },
    identity: {
      read() {
        return { providerSessionId: publishedThreadId };
      },
    },
    events: {
      subscribe(handler) {
        runtimeSubscribers.add(handler);
        return () => {
          runtimeSubscribers.delete(handler);
        };
      },
    },
    async send(input, options?: CodexAppServerSendOptions) {
      const text = readRuntimeInputText(input);
      if (!text) {
        return {
          status: 'rejected',
          diagnostic: 'Codex app-server runtime input did not include text',
        };
      }
      if (options?.deliverAs === 'followUp') {
        return {
          status: 'unsupported',
          diagnostic: 'Codex app-server does not support queued follow-up delivery yet',
        };
      }
      let structuredInput: unknown;
      try {
        const selectedProviderModel = params.initialProviderModel?.id === currentModelId ? params.initialProviderModel : undefined;
        structuredInput = await resolveCodexBrowserImageStructuredInput(input.structuredInput, params.host.inputFiles, {
          signal: options?.signal,
          modelImageInput: selectedProviderModel?.capabilities?.imageInput,
        });
      } catch (error) {
        if (!(error instanceof AgentInputImageUnavailableError)) throw error;
        const { status, diagnostic, retryable } = error.toSendResult();
        return {
          status, diagnosticCode: diagnostic.code, diagnostic: diagnostic.message, retryable,
          ...(diagnostic.details ? { failureCause: diagnostic.details.failureCause } : {}),
        };
      }
      const turnInput: CodexAppServerInput = {
        text,
        ...(structuredInput === undefined ? {} : { structuredInput }),
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
      };
      const resolveStructuredInputRefusal = (error: unknown, method: 'turn/start' | 'turn/steer') => {
        const startRejection = readCodexAppServerStartRejection(error);
        const rejection = startRejection
          ?? (method === 'turn/steer' ? readJsonRpcApplicationRejection(error) : null);
        // New turns require the request owner's pre-effect proof. Provider size
        // evidence takes precedence over this existing unsupported-input projection.
        if (!rejection || rejection.method !== method || rejection.providerErrorCode !== -32602
          || startRejection?.inputTooLarge) return null;
        const rejectedInput = buildCodexAppServerTurnInput(turnInput);
        if (!rejectedInput.some((item) => item.type !== 'text')) return null;
        params.host.logger.warn('Codex app-server rejected structured input', {
          method,
          ...buildCodexAppServerSafeErrorIdentity(error),
          errorCode: rejection.providerErrorCode,
        });
        return {
          status: 'unsupported' as const,
          diagnostic: rejectedInput.some((item) => item.type === 'image' || item.type === 'localImage')
            ? 'codex_image_input_unsupported'
            : 'codex_structured_input_rejected',
          rejection: {
            providerErrorCode: rejection.providerErrorCode,
            method: rejection.method,
            messageClass: rejection.messageClass,
          },
        };
      };
      if (options?.deliverAs === 'steer') {
        try { await steerInFlightTurn(turnInput, options); }
        catch (error) {
          if (error instanceof CodexSteerSkillUnavailableError) {
            return {
              status: 'rejected', retryable: false, diagnosticCode: 'codex_skill_input_unavailable',
              diagnostic: 'Codex could not read the selected Skill. Select an available Skill and try again.',
            };
          }
          if (error instanceof CodexStoppedSteerError) {
            const unread = error.code === 'input_stopped_before_read';
            return {
              status: unread ? 'rejected' : 'unavailable',
              diagnosticCode: error.code,
              diagnostic: unread ? 'Codex stopped before reading this message.' : 'Codex stopped without confirming receipt.',
              retryable: false,
            };
          }
          const rejection = readJsonRpcApplicationRejection(error);
          if (error instanceof CodexSteerRequiresOwnTurnError
            || (rejection?.method === 'turn/steer' && rejection.providerErrorCode === -32600
              && error instanceof Error && error.message === 'no active turn to steer')) {
            return { status: 'rejected', retryable: true, diagnosticCode: STEER_REQUIRES_OWN_TURN };
          }
          const refusal = resolveStructuredInputRefusal(error, 'turn/steer');
          if (!refusal) throw error;
          return refusal;
        }
        return acceptedSendResult();
      }
      const submitted = sendTurnPrompt(turnInput, options);
      observeCompletionInBackground(submitted);
      try {
        const refusal = await submitted;
        if (refusal) return refusal;
      }
      catch (error) {
        const refusal = resolveStructuredInputRefusal(error, 'turn/start');
        if (!refusal) throw error;
        return refusal;
      }
      return acceptedSendResult();
    },
    async compact(request) {
      if (request.instructions !== undefined) return {
        status: 'unsupported', retryable: false,
        diagnostic: { code: 'codex_compaction_instructions_unsupported', severity: 'warning',
          message: 'Codex can’t compact with instructions. Send /compact without them.' },
      };
      if (disposed) return {
        status: 'unavailable', retryable: false,
        diagnostic: { code: 'codex_runtime_disposed', severity: 'warning' },
      };
      const appServerClient = await ensureClient();
      if (pendingTurn) return {
        status: 'unavailable', retryable: false,
        diagnostic: { code: 'codex_app_server_turn_in_flight', severity: 'warning',
          message: 'Codex is still working. Compact when it has finished.' },
      };
      const currentThreadId = threadId;
      if (!currentThreadId) return {
        status: 'unavailable', retryable: false,
        diagnostic: { code: 'codex_compaction_thread_unavailable', severity: 'warning',
          message: 'There is no conversation to compact yet.' },
      };
      // Reserve the existing native operation before request notifications can arrive.
      invalidatePromptCacheEvidence();
      const operation = createPendingTurn(currentThreadId, request.compactionId, null, null);
      operation.compaction = createCodexCompactionOperation(request, publishRuntimeEvent);
      pendingTurn = operation;
      try {
        const started = await dispatchNativeTurn(operation, appServerClient, 'thread/compact/start', { threadId: currentThreadId });
        if (operation.compaction.phase === 'failed') throw new Error('Native compaction failed before acknowledgement');
        if (started && acknowledgeNativeTurnStart(operation, started)) replayDeferredTerminalNotification(operation);
        return { status: 'admitted' };
      } catch {
        if (operation.compaction.phase === 'started') operation.compaction.finish('failed');
        if (pendingTurn === operation) pendingTurn = null;
        settlePendingTurnAgentTurnIdObservation(operation);
        operation.resolve();
        return { status: 'rejected', retryable: false,
          diagnostic: { code: 'codex_compaction_request_rejected', severity: 'error',
            message: 'Codex couldn’t compact the conversation.' } };
      }
    },
    async cancel(expectedTurnId, reason = 'user') {
      if (expectedTurnId !== undefined && pendingTurn?.sessionTurnId !== expectedTurnId) {
        return cancelledResult('not_running');
      }
      const hadActiveTurn = pendingTurn !== null;
      await cancelTurn(reason);
      return cancelledResult(hadActiveTurn ? 'cancelled' : 'not_running');
    },
    rollbackNativeConversation,
    reconcileNativeConversationRollback,
    runtimeAuth: {
      apply: async (request: AgentSessionRuntimeAuthApplyRequest) => {
        return await applyRuntimeAuth(request);
      },
      readIdentity: readRuntimeAuthIdentity,
    },
    permissions: { capability: 'inline' },
    async updateConfig(update) {
      const updateRecord = readRecord(update);
      const nextModelId = trimStringValue(update.modelId);
      const collaborationModeId = trimStringValue(updateRecord?.collaborationModeId);
      const requestedPermissionMode = trimStringValue(updateRecord?.permissionMode);
      const nextPermissionMode = requestedPermissionMode ?? currentPermissionMode;
      const workspaceWritesUpdate = RoleWorkspaceWritesV1Schema.safeParse(updateRecord?.workspaceWrites);
      const clearsWorkspaceWrites = Object.hasOwn(update, 'workspaceWrites') && updateRecord?.workspaceWrites === undefined;
      const nextWorkspaceWrites = clearsWorkspaceWrites ? undefined
        : workspaceWritesUpdate.success ? workspaceWritesUpdate.data : currentWorkspaceWrites;
      const nextPermissionPolicy = nextPermissionMode
        ? resolveCodexTerminalPermissionPolicy(nextPermissionMode, nextWorkspaceWrites, params.toolRestriction?.unlistedTools, params.initialNativeSandbox)
        : null;
      // An absent Role ceiling leaves workspace writes unrestricted, just like 'allow'.
      const workspaceWritesChanged = (nextWorkspaceWrites ?? 'allow') !== (currentWorkspaceWrites ?? 'allow');
      if (workspaceWritesChanged && (pendingTurn !== null || realtimeConversation.isActive())) {
        const nextPolicyKey = serializeCodexAppServerPolicy(resolveCurrentPolicy(nextPermissionPolicy));
        // A queued permission intent does not describe the active turn's sandbox.
        // An equivalent admitted policy needs no native change when adding a Role ceiling.
        if (realtimeConversation.isActive() || !pendingTurn?.nativePermissionPolicyKey
          || pendingTurn.nativePermissionPolicyKey !== nextPolicyKey) {
          throw Object.assign(new Error('The active Codex turn retains its admitted sandbox'), { code: 'role_policy_restart_required' });
        }
      }
      if (nextPermissionMode) currentPermissionMode = nextPermissionMode;
      currentWorkspaceWrites = nextWorkspaceWrites;
      if (nextPermissionPolicy) {
        currentPermissionPolicyOverride = nextPermissionPolicy;
        const nextPolicyKey = serializeCodexAppServerPolicy(resolveCurrentPolicy());
        if (
          threadId
          && publishedThreadId !== threadId
          && turnSeq === 0
          && pendingTurn === null
          && !realtimeConversation.isActive()
          && startedEmptyThreadPolicyKey !== null
          && startedEmptyThreadPolicyKey !== nextPolicyKey
        ) {
          threadId = null;
          nativeReadyThreadId = null;
          publishedThreadId = null;
          startedEmptyThreadPolicyKey = null;
          startedEmptyThreadWithoutExplicitModel = false;
        }
      }
      if (nextModelId === 'default') {
        // An untouched conversation that Codex started by itself already runs on its own default.
        if (hasExplicitModelSelection || !startedEmptyThreadWithoutExplicitModel) {
          invalidatePromptCacheEvidence();
          ownDefaultModelRequested = true;
          if (!threadId) currentModelId = null;
        }
        hasExplicitModelSelection = false;
      } else if (nextModelId) {
        if (nextModelId !== currentModelId) invalidatePromptCacheEvidence();
        if (
          threadId
          && publishedThreadId !== threadId
          && turnSeq === 0
          && pendingTurn === null
          && !realtimeConversation.isActive()
          && startedEmptyThreadWithoutExplicitModel
          && currentModelId !== nextModelId
        ) {
          threadId = null;
          nativeReadyThreadId = null;
          publishedThreadId = null;
          startedEmptyThreadPolicyKey = null;
          startedEmptyThreadWithoutExplicitModel = false;
        }
        currentModelId = nextModelId;
        ownDefaultModelRequested = false;
        hasExplicitModelSelection = true;
      }
      const configOption = readRecord(update.configOption);
      const configOptionId = normalizeCodexAppServerConfigOptionId(configOption?.id);
      const configOptionValue = trimStringValue(configOption?.value);
      if (configOptionId === CODEX_APP_SERVER_REASONING_EFFORT_CONFIG_OPTION_ID && configOptionValue !== requestedReasoningEffort) {
        if (threadId && configOptionValue && (providerDisablesReasoning || (providerReasoningEffortOption
          && !providerReasoningEffortOption.options?.some(option => option.value === configOptionValue)))) {
          throw Object.assign(new Error('The selected model does not offer this effort.'), {
            code: 'provider_model_config_option_unsupported',
          });
        }
        requestedReasoningEffort = configOptionValue;
      }
      if (
        configOptionId === CODEX_APP_SERVER_REASONING_EFFORT_CONFIG_OPTION_ID
        && !providerDisablesReasoning
        && (!params.initialProviderBinding || (
          params.initialProviderModel?.id === currentModelId
          // A Provider that lists no efforts leaves the choice to the person; the vendor answers it.
          && (!providerReasoningEffortOption
            || providerReasoningEffortOption.options?.some(option => option.value === configOptionValue))
        ))
      ) {
        currentReasoningEffort = configOptionValue ?? currentReasoningEffort;
      }
      // Validate explicit Plan with the model and effort from this update. Default waits
      // for dispatch, when the runtime has opened the thread and observed its settings.
      if (collaborationModeId) {
        const selection = collaborationModeId === 'default' ? null : await resolveCollaborationMode(collaborationModeId);
        currentCollaborationModeId = collaborationModeId;
        currentCollaborationModePayload = selection?.payload ?? null;
      }
      const serviceTier = trimStringValue(updateRecord?.serviceTier)
        ?? (configOptionId === CODEX_APP_SERVER_SERVICE_TIER_CONFIG_OPTION_ID ? configOptionValue : null);
      if (serviceTier === 'fast' || serviceTier === 'standard') {
        currentServiceTier = serviceTier;
        hasServiceTierOverride = true;
      }
      const reviewerTurnId = update.activeSessionPolicyTurnId
        ?? (requestedPermissionMode && nextPermissionPolicy?.approvalsReviewer === 'user' ? pendingTurn?.sessionTurnId : undefined);
      const updateRunningTurn = async (): Promise<void> => {
        try {
          if (reviewerTurnId && nextPermissionPolicy) {
            await updateActiveApprovalsReviewer(reviewerTurnId, nextPermissionPolicy);
          }
        } finally {
          if ((requestedPermissionMode || collaborationModeId) && pendingTurn) publishRunningPermissionMode(pendingTurn);
        }
      };
      // The running turn's sandbox is already known. Codex can finish it while the
      // request for future Goal turns is still waiting for its reply.
      const [threadUpdate, runningUpdate] = await Promise.allSettled([
        nativeGoalStatus === 'active' && client && threadId && (requestedPermissionMode || workspaceWritesChanged)
          ? sendCurrentPolicyToThread(client, threadId)
          : undefined,
        updateRunningTurn(),
      ]);
      if (runningUpdate.status === 'rejected') throw runningUpdate.reason;
      if (threadUpdate.status === 'rejected') throw threadUpdate.reason;
    },
    supportsInFlightSteer() {
      return true;
    },
    isTurnInFlight() {
      return pendingTurn !== null;
    },
    canSteerPrompt,
    async steerPrompt(prompt, options) {
      const localInputId = readPendingLocalId(options?.localId);
      const localInputIds = [
        ...(localInputId ? [localInputId] : []),
        ...(options?.localIds ?? []),
      ].filter((localId, index, values) => readPendingLocalId(localId) !== null && values.indexOf(localId) === index);
      const userMessageSeq = typeof options?.userMessageSeq === 'number' && Number.isFinite(options.userMessageSeq)
        ? Math.trunc(options.userMessageSeq)
        : null;
      const userMessageSeqs = [
        ...(userMessageSeq === null ? [] : [userMessageSeq]),
        ...(options?.userMessageSeqs ?? []),
      ].filter((seq, index, values) => Number.isSafeInteger(seq) && seq >= 0 && values.indexOf(seq) === index);
      await steerInFlightTurn({ text: prompt }, {
        deliverAs: 'steer',
        ...(localInputId ? { localInputId } : {}),
        ...(localInputIds.length === 0 ? {} : { localInputIds }),
        ...(userMessageSeq === null ? {} : { userMessageSeq }),
        ...(userMessageSeqs.length === 0 ? {} : { userMessageSeqs }),
      });
    },
    dispose: resetOrDisposeRuntime,
    probeTurnLiveness() {
      return {
        active,
        lastActivityAtMs,
        diagnostics: {
          source: 'codex-app-server-runtime',
          promptInFlight: pendingTurn !== null,
          threadId,
        },
      };
    },
  };

  const activeInputBinding = activeInput?.bind({
    isTurnInFlight: runtime.isTurnInFlight,
    canSteer: canSteerPrompt,
    onPromptQueued() {},
    applyPermissionIntentDuringTurn: () => ({ status: 'unsupported' }),
    clearTerminalComposer: () => ({ ok: false, status: 'unsupported' }),
    interruptPendingInputAndRun: () => ({ ok: false, status: 'unsupported' }),
  });
  publishSteerAvailability();

  codexAppServerRuntimeStarters.set(runtime, openSession);
  codexAppServerRuntimeCompletionWaiters.set(runtime, () => backgroundCompletion ?? waitForTurnCompletion());
  return runtime;
}

export async function startCodexAppServerRuntime(
  runtime: CodexAppServerRuntime,
  options?: CodexAppServerStartOrLoadOptions,
): Promise<string> {
  const start = codexAppServerRuntimeStarters.get(runtime);
  if (!start) {
    throw new Error('Codex app-server runtime was not created by this module.');
  }
  return await start(options);
}

export async function waitForCodexAppServerRuntimeTurnCompletion(
  runtime: CodexAppServerRuntime,
): Promise<void> {
  const waitForCompletion = codexAppServerRuntimeCompletionWaiters.get(runtime);
  if (!waitForCompletion) {
    throw new Error('Codex app-server runtime was not created by this module.');
  }
  return await waitForCompletion();
}
