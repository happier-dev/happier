import { readCodexAppServerCliConfigOverrides } from '../../cli/command.js';
import {
  type AgentExecutionRunConversationRuntimeV1,
  type AgentExecutionRunConversationEventV1,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntimeContextV1,
  AgentRuntimeJsonValueSchema,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type {
  AgentSessionRealtimeConversation,
  AgentSessionRealtimeRuntime as ExperimentalAgentSessionRealtimeRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonValue, PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { LoggerService } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import { AGENT_DEFINITION, CODEX_NATIVE_SESSION_MEDIA_CAPABILITIES } from '../../definition.js';
import { isDeepStrictEqual } from 'node:util';
import type { SessionAuthService } from '@happier-dev/plugin-sdk/sessions';
import { createSessionTaskSnapshotPublisher } from '@happier-dev/plugin-sdk/sessions/work-state';
import {
  createAgentSessionPreAdmissionBuffer,
  createAgentSessionPreAdmissionOutput,
  createCloudTurnRuntime,
  publishAgentSessionInputCustody,
  STEER_REQUIRES_OWN_TURN,
  type AgentSessionPreAdmissionBuffer,
} from '@happier-dev/plugin-sdk/agents/runtime';

import type {
  CodexAppServerEvent,
  CodexAppServerTurnFailureDetails,
  CodexAppServerSendResult,
  CodexAppServerSession,
} from './core.js';
import { forkCodexNativeAppServerConversation } from '../../surfaces/sessions/fork/native.js';
import { describeOpenedCodexTranscriptSource } from '../../surfaces/sessions/external/models.js';
import { inferCodexExternalSessionsSourceFromHome } from '../../rollout/discovery/homeEntries.js';
import { fetchCodexRateLimitResetCredits } from '../../auth/services/quota/rateLimitResetCreditsClient.js';
import { resolveCodexAppServerApprovalReviewer } from './permissionProfile.js';
import { resolveCodexTerminalPermissionPolicy } from '../terminal/permissionPolicy.js';
import { createCodexAppServerLaunchPreparation, createCodexNativeAppServerClient, resolveCodexHome, type CodexAppServerLaunchPreparation } from './client.js';
import { mustProveCodexToolRestriction } from './client/toolRestriction.js';
import { CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY } from '../../cli/supportedRuntime.js';
import { parseCodexCliStableVersion } from '../../cli/detect.js';
import {
  createCodexAppServerRuntime,
  startCodexAppServerRuntime,
  buildCodexAppServerSafeErrorIdentity,
  type CodexAppServerRuntimeHost,
} from './runtime.js';
import {
  isCodexAppServerRejectedStartModelEntitlementError,
  readCodexAppServerStartRejection,
  readCodexAppServerFailureCause,
  readCodexAppServerFailureLogFacts,
  readCodexAppServerFailureCode,
  readCodexAppServerRuntimeIssueSource,
  readCodexAppServerPrimaryFailure,
  readCodexAppServerStartupFailure,
  readCodexAppServerToolRestrictionFailureCode,
  createCodexAppServerTurnFailure,
  isCodexAppServerPreTurnFailure,
  sanitizeCodexAppServerRuntimeAuthClassification,
} from './turns/failure.js';
import { CODEX_NATIVE_UPSTREAM_CONFIG_ENV, parseCodexProviderBindingEngineConfigV1, readCodexNativeUpstreamConfig } from '../../providerBinding/runtimeConfig.js';
import type { CodexGoalProjection } from './work/goalProjection.js';
import type { CodexSessionCatalogBinder } from '../controls.js';
import {
  buildCodexAgentRuntimeDescriptorV1,
  readCanonicalCodexAgentRuntimeDescriptorV1,
  readCodexCloudThreadId,
  readCodexNativeTurnCheckpoint,
  readExactCodexProviderSessionId,
  supportsCodexNativeResetCreditRuntime,
} from '../../../protocol/runtimeDescriptorV1.js';
import {
  createCodexSharedAppServer,
} from './sharedServer.js';
import { buildCodexExecutionRunBaseEnv } from '../../executionRuns/environment.js';
import { readAgentStartupFailureDetails, readSessionStartupFailurePreview, sanitizeSessionRuntimeIssueV1 } from '@happier-dev/plugin-sdk/sessions';
import { buildCodexAppServerConfigOverrides, buildCodexNativeHelperConfig } from './config/overrides.js';
import { CODEX_LEGACY_HELPER_CONFINEMENT_REMEDY, isCodexNativeHelperConfigRefusal } from './threadOpen.js';
import type { CodexCodeModePreference } from './config/overrides.js';
import { CODEX_CODE_MODE_SETTING_KEY } from '../../../agentSettings/definition.js';
import { readCodexReasoningSummaries } from '../../../agentSettings/reasoningSummaries.js';
import { createCodexCloudSession, requireCodexCloudGitHubOrigin } from './cloudExec.js';
import { CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE } from '../../../connectedAccounts/workspaceAccessToken.js';
import { readCodexConnectedAccountPurposes } from '../connectedAccountKeys.js';

type CodexSharedAppServer = NonNullable<Awaited<ReturnType<typeof createCodexSharedAppServer>>>;

type NativeSessionEventInput = AgentSessionRuntimeEvent extends infer Event
  ? Event extends AgentSessionRuntimeEvent
    ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
    : never
  : never;

type NativeExecutionRunConversationEvent = AgentExecutionRunConversationEventV1;

type NativeConversationRuntimeCore = Omit<
  AgentSessionRuntime & Partial<ExperimentalAgentSessionRealtimeRuntime>,
  'watch'
> & Readonly<{
  watch(
    listener: (event: AgentSessionRuntimeEvent | NativeExecutionRunConversationEvent) => void,
  ): { dispose(): void };
}>;

type NativeCurrentSession = NonNullable<AgentSessionRuntimeContext['services']['sessions']['current']>;
type NativeMediaSourceRoot = Awaited<ReturnType<
  NativeCurrentSession['media']['registerSourceRoot']
>>;

type CodexAccountUsageService =
  AgentSessionRuntimeContext['session']['services']['accountUsage'];
type CodexAccountUsageSourceContext = Awaited<
  ReturnType<CodexAccountUsageService['resolveSourceContext']>
>;

type CodexAppServerLaunchRequest = AgentSessionOpenRequest | AgentExecutionRunOpenRequest;

async function readCodeModePreference(
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  configuration: AgentSessionOpenRequest['configuration'],
): Promise<CodexCodeModePreference> {
  if (configuration?.unlistedTools === 'deny') return {};
  const features = 'executionRun' in context ? context.executionRun.services.features : context.session?.services.features;
  if (features?.isEnabled('sessions.codeMode') !== true) return {};
  const value = await context.services.settings.forScope({ kind: 'account' }).get(CODEX_CODE_MODE_SETTING_KEY).catch(() => null);
  return { sessionsCodeModeEnabled: true, ...(value === 'on' || value === 'off' ? { codexCodeModeEnabled: value } : {}) };
}

function readLaunchEnvironment(
  request: CodexAppServerLaunchRequest,
  exec: AgentSessionRuntimeContext['services']['exec'],
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(buildCodexExecutionRunBaseEnv({
    exec,
    isolationEnv: request.launchEnvironment?.values,
    unset: request.launchEnvironment?.unset,
  }) ?? {})) {
    if (typeof value === 'string') values[key] = value;
  }
  return values;
}

function readPermissionMode(request: CodexAppServerLaunchRequest): string {
  return request.configuration?.permissionIntent.value ?? 'default';
}

function readInitialModelId(request: CodexAppServerLaunchRequest): string | null {
  const providerModelId = request.providerBinding?.model.id.trim();
  if (providerModelId) return providerModelId;
  const modelId = request.configuration?.model.value?.trim();
  return modelId && modelId !== 'default' ? modelId : null;
}

async function applyCodexConfigurationOptions(
  updateConfig: NonNullable<CodexAppServerSession['updateConfig']>,
  options: NonNullable<AgentSessionOpenRequest['configuration']>['options'],
): Promise<string[]> {
  const changed: string[] = [];
  for (const [id, option] of Object.entries(options)) {
    const value = typeof option.value === 'string' ? option.value.trim() : '';
    if (!value) continue;
    await updateConfig({ configOption: { id, value } });
    changed.push(`options.${id}`);
  }
  return changed;
}

function createNativeRuntimeAuthRefresh(params: Readonly<{
  auth: SessionAuthService;
  signal: AbortSignal;
}>): NonNullable<CodexAppServerRuntimeHost['refreshRuntimeAuth']> {
  return async (request) => {
    const refreshed = await params.auth.services.refreshRuntimeAuth(request, { signal: params.signal });
    if (refreshed.status !== 'refreshed') return refreshed;
    const proof = refreshed.result;
    const credentialRevision = proof && typeof proof === 'object' && !Array.isArray(proof)
      && 'credentialRevision' in proof
      && typeof proof.credentialRevision === 'string' ? proof.credentialRevision : null;
    if (!credentialRevision) {
      return { status: 'failed', reason: 'runtime_auth_credential_revision_unavailable' };
    }
    // The daemon returns the exact settled revision's access material. The
    // launch-scoped native home may still belong to a previous selected account.
    const accessToken = proof && typeof proof === 'object' && !Array.isArray(proof)
      && 'accessToken' in proof && typeof proof.accessToken === 'string'
      ? proof.accessToken.trim() : null;
    const providerAccountId = proof && typeof proof === 'object' && !Array.isArray(proof)
      && 'providerAccountId' in proof && typeof proof.providerAccountId === 'string'
      ? proof.providerAccountId.trim() : null;
    params.signal.throwIfAborted();
    if (!accessToken || !providerAccountId) {
      return { status: 'failed', reason: 'runtime_auth_current_access_material_unavailable' };
    }
    return { status: 'refreshed', result: {
      accessToken,
      chatgptAccountId: providerAccountId,
      // The request hint describes the rejected token, not its replacement.
      // Native Codex derives the replacement's plan from its own token claims.
      chatgptPlanType: null,
      credentialRevision,
    } };
  };
}

export function createCodexNativeAppServerRuntimeHost(params: Readonly<{
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1;
  processEnv: Readonly<Record<string, string>>;
  sharedAppServer?: CodexSharedAppServer | null;
  launchPreparation?: CodexAppServerLaunchPreparation;
  appServerTransport?: 'daemonProxy' | null;
}>): CodexAppServerRuntimeHost {
  const { context } = params;
  const session = 'executionRun' in context ? null : context.session;
  const services = 'executionRun' in context ? context.executionRun.services : context.session.services;
  const auth = services.auth;
  const common: CodexAppServerRuntimeHost = {
    baseProcessEnv: params.processEnv,
    inputFiles: services.inputFiles,
    nativeHome: services.nativeHome,
    logger: context.services.logger,
    ui: context.services.interactions,
    createClient: async clientRequest => params.sharedAppServer
      ? await params.sharedAppServer.createClient(clientRequest)
      : await createCodexNativeAppServerClient({
          exec: context.services.exec,
          logger: context.services.logger,
          nativeLaunch: services.nativeLaunch,
          ...(session ? { onStartupWaiting: waiting => session.services.publishWorkStatus?.(waiting ? 'waiting_for_startup_lock' : null) } : {}),
          cwd: clientRequest.cwd,
          processEnv: clientRequest.processEnv,
          configOverrides: clientRequest.configOverrides,
          disableUserMcpServers: clientRequest.disableUserMcpServers,
          toolRestrictionRequired: clientRequest.toolRestrictionRequired,
          toolRestrictionAllowedMcpServerKeys: clientRequest.toolRestrictionAllowedMcpServerKeys,
          signal: context.signal,
          launchPreparation: params.launchPreparation,
          ...(params.appServerTransport === 'daemonProxy'
            ? { transport: { kind: 'daemonProxy' as const } }
            : {}),
        }),
    ...(auth ? { refreshRuntimeAuth: createNativeRuntimeAuthRefresh({ auth, signal: context.signal }) } : {}),
    ...(params.sharedAppServer ? { waitForOwnedAppServerExit: params.sharedAppServer.waitForProcessExit } : {}),
    dispose: async () => { await params.sharedAppServer?.dispose(); },
  };
  if ('executionRun' in context) {
    const { publishRunNotice } = context.executionRun.services;
    return publishRunNotice ? { ...common, transcripts: { publishSessionEvent: publishRunNotice } } : common;
  }
  if (!session) return common;

  const accountUsage: CodexAccountUsageService = {
    resolveSourceContext: async (input, options) =>
      await session.services.accountUsage.resolveSourceContext(input, options),
    recordSnapshot: async (input, options) =>
      await session.services.accountUsage.recordSnapshot(input, options),
    adoptProvisionalRecord: async (input, options) =>
      await session.services.accountUsage.adoptProvisionalRecord(input, options),
  };
  const currentSession = context.services.sessions.current;
  const mediaSourceRoots = new Map<string, Promise<NativeMediaSourceRoot>>();
  let mediaDisposed = false;
  const acquireMediaSourceRoot = (
    session: NativeCurrentSession,
    rootPath: string,
  ): Promise<NativeMediaSourceRoot> => {
    const existing = mediaSourceRoots.get(rootPath);
    if (existing) return existing;
    const created = session.media.registerSourceRoot({ rootPath });
    mediaSourceRoots.set(rootPath, created);
    void created.catch(() => {
      if (mediaSourceRoots.get(rootPath) === created) mediaSourceRoots.delete(rootPath);
    });
    return created;
  };
  return {
    ...common,
    ...(currentSession?.mcp ? { mcp: currentSession.mcp } : {}),
    fetchRateLimitResetCredits: ({ accessToken, accountId }) => fetchCodexRateLimitResetCredits({
      accessToken, accountId, runtimeFetch: context.services.http, signal: context.signal,
    }),
    accountUsage,
    modes: session.services.modes,
    models: session.services.models,
    transcripts: session.services.transcripts,
    subagents: session.services.subagents,
    ...(currentSession ? {
      setTitle: async (title) => {
        await currentSession.setDisplayTitle(title, { signal: context.signal });
      },
      sendUserMessage: async (message) => {
        const result = await currentSession.send({
          kind: 'userText',
          text: message.text,
          idempotencyKey: message.idempotencyKey,
          toolAnswerDelivery: { toolCallId: message.toolCallId, requestId: message.requestId },
        }, { signal: context.signal });
        if (result.status !== 'accepted' && result.status !== 'alreadyAccepted') {
          throw new Error(`Codex async question reply was not accepted (${result.status})`);
        }
      },
    } : {}),
    refreshRuntimeAuth: common.refreshRuntimeAuth ?? (async () => {
      throw new Error('Codex native runtime authentication is unavailable.');
    }),
    ...(currentSession ? { publishGeneratedMedia: async (candidate) => {
      if (mediaDisposed) throw new Error('Codex generated-media publication is disposed.');
      const source = await acquireMediaSourceRoot(currentSession, candidate.source.restrictedRoot);
      if (mediaDisposed) throw new Error('Codex generated-media publication is disposed.');
      await source.publishGenerated({
        localId: candidate.itemId,
        path: candidate.source.path,
        description: 'Generated by Codex',
        toolCallId: candidate.itemId,
      });
    } } : {}),
    dispose: async () => {
      mediaDisposed = true;
      const sources = await Promise.allSettled(mediaSourceRoots.values());
      mediaSourceRoots.clear();
      for (const source of sources) {
        if (source.status === 'fulfilled') source.value.dispose();
      }
      await common.dispose?.();
    },
  };
}

function diagnostic(
  code: string,
  message: string,
  details?: PluginDiagnosticData['details'],
): PluginDiagnosticData {
  return {
    code,
    severity: 'error',
    message,
    ...(details === undefined ? {} : { details }),
  };
}

function toJsonValue(value: unknown) {
  const parsed = AgentRuntimeJsonValueSchema.safeParse(value);
  return parsed.success ? parsed.data : { unavailable: true };
}

function readBoundedRuntimeAuthDiagnosticDetails(
  error: unknown,
): Readonly<{ runtimeAuthClassification: JsonValue }> | undefined {
  if (!(error instanceof Error)) return undefined;
  const classification = sanitizeCodexAppServerRuntimeAuthClassification(
    (error as { runtimeAuthClassification?: unknown }).runtimeAuthClassification,
  );
  if (!classification) return undefined;
  return { runtimeAuthClassification: toJsonValue(classification) };
}

function createSanitizedNativeStartupError(
  error: unknown,
  phase: 'client_start' | 'thread_open',
  openingPlan = false,
): Error {
  const startupCause = readCodexAppServerPrimaryFailure(error);
  const failure = createCodexAppServerTurnFailure({ value: startupCause, phase });
  const toolRestrictionCode = readCodexAppServerToolRestrictionFailureCode(failure);
  if (toolRestrictionCode) {
    // These are closed eligibility reasons authored by this adapter. Do not
    // carry native messages, config, process output or arbitrary error details.
    const legacyHelperConfigRefused = startupCause instanceof Error && isCodexNativeHelperConfigRefusal(startupCause.cause);
    const backgroundServerRemedy = openingPlan
      ? "This conversation runs in Codex's own background server, where Happier can't limit the agents Codex starts. To use Plan, start a new Session in Plan. To continue here, choose Default."
      : "This conversation runs in Codex's own background server, where Happier can't limit what Codex uses. Start a new Session instead.";
    const message = toolRestrictionCode === 'codex_tool_restriction_unsupported_runtime'
      ? (legacyHelperConfigRefused ? CODEX_LEGACY_HELPER_CONFINEMENT_REMEDY : CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY)
      : toolRestrictionCode === 'codex_tool_restriction_unsupported_transport'
      ? backgroundServerRemedy
      : 'Codex cannot enforce the requested native tool policy for this configuration.';
    const sanitized = new PluginError({ code: toolRestrictionCode, message: `${toolRestrictionCode}: ${message}`,
      details: { v: 1, agentId: 'codex', source: readCodexAppServerRuntimeIssueSource(failure),
        failureCause: readCodexAppServerFailureCause(failure) },
    });
    return Object.assign(sanitized, { diagnostic: diagnostic(toolRestrictionCode, message, sanitized.details) });
  }
  const startupFailure = readCodexAppServerStartupFailure(failure);
  const code = readCodexAppServerFailureCode(failure) ?? 'agent_startup_failed';
  // Shared startup cleanup can aggregate the original failure. Preserve that
  // owner's closed diagnostic, or a closed Node system-error identity, without
  // copying either exception's raw cause, paths, addresses or values.
  const details = readAgentStartupFailureDetails(failure);
  const failureCause = readCodexAppServerFailureCause(failure);
  const message = (code === 'agent_startup_rpc_rejected' || code === 'agent_startup_transport_failed')
    && failureCause.providerErrorMessage
    ? `${code}: ${failureCause.providerErrorMessage}`
    : `${code}: ${readSessionStartupFailurePreview(code) ?? 'Agent startup failed'}.${startupFailure ? ` ${JSON.stringify(startupFailure)}` : ''}`;
  // The host preserves structured startup facts through the public PluginError
  // boundary. An ordinary Error's ad-hoc details are discarded on reconstruction.
  const sanitized = new PluginError({
    code,
    message,
    retryable: 'retryable' in failure && typeof failure.retryable === 'boolean' ? failure.retryable : undefined,
    details: { v: 1, agentId: 'codex', source: readCodexAppServerRuntimeIssueSource(failure), ...details, failureCause },
  });
  if (startupFailure) Object.assign(sanitized, { startupFailure });
  const classification = sanitizeCodexAppServerRuntimeAuthClassification(
    (failure as Error & { runtimeAuthClassification?: unknown }).runtimeAuthClassification,
  );
  if (classification) {
    Object.assign(sanitized, { runtimeAuthClassification: classification });
  }
  if (
    (failure as Readonly<{ happierNativeResumeIdentityMismatch?: unknown }>)
      .happierNativeResumeIdentityMismatch === true
  ) {
    Object.assign(sanitized, { happierNativeResumeIdentityMismatch: true });
  }
  return sanitized;
}

function logCodexNativeStartupFailure(error: unknown, logger: LoggerService,
  stage: 'configuration' | 'skills' | 'native_session' | 'client_start', openingPlan = false): Error {
  const sanitized = createSanitizedNativeStartupError(error, stage === 'native_session' ? 'thread_open' : 'client_start', openingPlan);
  const causeCode = (sanitized as Error & { code?: string }).code;
  const fields = { stage, ...buildCodexAppServerSafeErrorIdentity(error),
    ...(causeCode ? { causeCode } : {}),
    failureCause: readCodexAppServerFailureLogFacts(sanitized),
  };
  const startupFailure = readCodexAppServerStartupFailure(sanitized);
  logger.warn('Codex native startup failed', { ...fields, ...(startupFailure ? { startupFailure } : {}) });
  return sanitized;
}

function readTextDelta(delta: unknown): Readonly<{
  text: string;
  channel: 'assistant' | 'reasoning';
}> | null {
  if (typeof delta === 'string') return { text: delta, channel: 'assistant' };
  if (!delta || typeof delta !== 'object' || Array.isArray(delta)) return null;
  const record = delta as Readonly<Record<string, unknown>>;
  if (typeof record.text !== 'string') return null;
  return {
    text: record.text,
    channel: record.thinking === true ? 'reasoning' : 'assistant',
  };
}

function readCommittedMessage(
  event: Extract<CodexAppServerEvent, { kind: 'transcript-agent-message-committed' }>,
): Readonly<{ text: string; role: 'assistant' | 'reasoning' }> | null {
  if (!event.body || typeof event.body !== 'object' || Array.isArray(event.body)) return null;
  const body = event.body as Readonly<Record<string, unknown>>;
  const text = typeof body.message === 'string'
    ? body.message
    : typeof body.text === 'string'
      ? body.text
      : null;
  if (text === null) return null;
  return {
    text,
    role: body.thinking === true || body.type === 'reasoning' || body.type === 'thinking'
      ? 'reasoning'
      : 'assistant',
  };
}

function turnFailureDiagnostic(
  event: CodexAppServerTurnFailureDetails,
): PluginDiagnosticData {
  return diagnostic(
    event.issue.code,
    event.issue.sanitizedPreview ?? event.issue.code,
    { v: 1, source: event.issue.source,
      ...(event.providerError ? { providerError: event.providerError } : {}),
      ...(event.issue.failureCause ? { failureCause: event.issue.failureCause } : {}),
      ...(event.runtimeAuthClassification ? { runtimeAuthClassification: toJsonValue(event.runtimeAuthClassification) } : {}) },
  );
}

function mapCodexAppServerEvent(event: CodexAppServerEvent): NativeSessionEventInput | null {
  switch (event.kind) {
    case 'context-compaction':
    case 'runtime-activity-snapshot':
      {
        const { sessionId: _sessionId, executionRunId: _executionRunId, emittedAtMs: _emittedAtMs, ...observation } = event;
        return observation;
      }
    case 'turn-start':
      return {
        kind: 'turn-start',
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        startedBy: event.startedBy === 'provider' ? 'provider' : 'host',
      };
    case 'turn-progress':
      return {
        kind: 'turn-progress',
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        ...(event.retry ? { retry: event.retry } : {}),
        ...(event.typedInTerminal ? { typedInTerminal: true } : {}),
      };
    case 'turn-permission-observed':
      return {
        kind: event.kind,
        turnId: event.turnId,
        runningPermissionMode: event.runningPermissionMode,
        selectedPermissionMode: event.selectedPermissionMode,
      };
    case 'turn-agent-id-observed':
      return { kind: 'turn-agent-id-observed', turnId: event.turnId, agentTurnId: event.agentTurnId };
    case 'skill-usage':
      return { kind: event.kind, turnId: event.turnId, skills: event.skills,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}) };
    case 'turn-complete':
      return {
        kind: 'turn-complete',
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        ...(event.lengthStop ? { lengthStop: event.lengthStop } : {}),
        ...(event.interruptedAnswerMessageIds ? { interruptedAnswerMessageIds: event.interruptedAnswerMessageIds } : {}),
      };
    case 'turn-failed':
      return {
        kind: 'turn-failed',
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        diagnostic: turnFailureDiagnostic(event),
      };
    case 'turn-cancelled':
      return {
        kind: 'turn-cancelled',
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        cause: event.reason ?? 'providerCancelled',
        ...(event.refusal ? { diagnostic: turnFailureDiagnostic(event.refusal) }
          : event.reason ? { diagnostic: diagnostic('codex_turn_cancelled', event.reason) } : {}),
      };
    case 'message-delta': {
      const delta = readTextDelta(event.delta);
      return delta
        ? { kind: 'message-delta', ...(event.turnId ? { turnId: event.turnId } : {}), ...(event.messageId ? { messageId: event.messageId } : {}),
            channel: delta.channel, text: delta.text, ...(event.phase ? { phase: event.phase } : {}), ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}) }
        : null;
    }
    case 'tool-call':
      return {
        kind: 'tool-call',
        ...(event.turnId ? { turnId: event.turnId } : {}),
        toolCallId: event.toolCallId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        toolName: event.toolName,
        input: toJsonValue(event.toolInput),
      };
    case 'tool-progress':
      return {
        kind: 'tool-progress',
        ...(event.turnId ? { turnId: event.turnId } : {}),
        toolCallId: event.toolCallId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        progress: toJsonValue(event.progress),
      };
    case 'tool-result':
      return {
        kind: 'tool-result',
        ...(event.turnId ? { turnId: event.turnId } : {}),
        toolCallId: event.toolCallId,
        ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
        output: toJsonValue(event.output),
        ...(event.isError === true ? { isError: true } : {}),
      };
    case 'session-id-publish': {
      // Codex minted this id; publish its exact bytes.
      const providerSessionId = readExactCodexProviderSessionId(event.publishedSessionId);
      return providerSessionId ? { kind: 'provider-session-id', providerSessionId } : null;
    }
    case 'transcript-agent-message-committed': {
      const message = readCommittedMessage(event);
      return message
        ? {
            kind: 'transcript-message-committed',
            messageId: event.localId,
            ...(event.turnId ? { turnId: event.turnId } : {}),
            ...(event.sidechainId ? { sidechainId: event.sidechainId } : {}),
            role: message.role,
            text: message.text,
          }
        : null;
    }
    case 'transcript-user-message-committed':
      return {
        kind: 'transcript-message-committed',
        messageId: event.localId,
        role: 'user',
        text: event.text,
        ...(event.nativeContent ? { nativeContent: event.nativeContent } : {}),
        ...(event.turnId ? { turnId: event.turnId } : {}),
      };
    case 'usage-observed':
      return {
        kind: event.kind,
        observationId: event.observationId,
        ...(event.turnId ? { turnId: event.turnId } : {}),
        source: event.source,
        scope: event.scope,
        ...(event.accounting ? { accounting: event.accounting } : {}),
        ...(event.attribution ? { attribution: event.attribution } : {}),
        ...(event.modelId ? { modelId: event.modelId } : {}),
        ...(event.tokens ? { tokens: event.tokens } : {}),
        ...(event.cost ? { cost: event.cost } : {}),
        ...(event.context ? { context: event.context } : {}),
        ...(event.promptCache ? { promptCache: event.promptCache } : {}),
      };
    case 'turn-rollback-boundary-observed':
      return {
        kind: 'turn-rollback-boundary',
        turnId: event.turnId,
        ...(event.agentTurnId ? { agentTurnId: event.agentTurnId } : {}),
        ...(typeof event.agentRollbackOrdinal === 'number'
          ? { agentRollbackOrdinal: event.agentRollbackOrdinal }
          : {}),
        ...(event.providerCheckpoint !== undefined
          ? { providerCheckpoint: event.providerCheckpoint }
          : {}),
      };
    case 'session-ended':
      return {
        kind: 'runtime-ended',
        cause: 'providerEnded',
        retryable: false,
        ...(event.reason ? { diagnostic: diagnostic('codex_runtime_ended', event.reason) } : {}),
      };
    default:
      return null;
  }
}

function toNativeSendFailure(
  status: 'rejected' | 'unavailable' | 'unsupported',
  message?: string,
  refusal?: Pick<CodexAppServerSendResult, 'diagnosticCode' | 'retryable' | 'rejection' | 'failureCause'>,
): Exclude<Awaited<ReturnType<AgentSessionRuntime['send']>>, { status: 'admitted' }> {
  return {
    status,
    retryable: refusal?.retryable ?? status === 'unavailable',
    diagnostic: diagnostic(refusal?.diagnosticCode ?? `codex_send_${status}`,
      message ?? `Codex input was ${status}.`, refusal?.failureCause
        ? { ...refusal.rejection, failureCause: refusal.failureCause } : refusal?.rejection),
  };
}

export function createCodexNativeAppServerSessionRuntime(
  appServer: CodexAppServerSession,
  sessionId: string,
  realtimeConversation?: AgentSessionRealtimeConversation,
  onDispose?: () => void | Promise<void>,
  initialMcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'],
  resumedProviderSessionId?: string,
  registerOpeningStop?: AgentSessionRuntimeContext['registerOpeningStop'],
): AgentSessionRuntime {
  const { usageLimitRecovery, ...sessionCapabilities } = AGENT_DEFINITION.core.sessionCapabilities;
  return {
    ...createCodexNativeAppServerConversationRuntime(
      appServer,
      { kind: 'session', sessionId },
      realtimeConversation,
      onDispose,
      initialMcpToolPolicy,
      resumedProviderSessionId,
      registerOpeningStop,
    ) as AgentSessionRuntime,
    ...(appServer.managedSessionHooks ? { managedSessionHooks: appServer.managedSessionHooks } : {}),
    ...(appServer.controlNativeSubagent ? { controlNativeSubagent: appServer.controlNativeSubagent.bind(appServer) } : {}),
    runtimeCapabilities: {
      sessionCapabilities: {
        ...sessionCapabilities,
        // Spending support is added once the opened Session's descriptor is known.
        usageLimitRecovery: { checkNow: usageLimitRecovery.checkNow },
      },
      backend: { session: { media: CODEX_NATIVE_SESSION_MEDIA_CAPABILITIES } },
    },
  };
}

export function createCodexNativeAppServerExecutionRunConversationRuntime(
  appServer: CodexAppServerSession,
  executionRunId: string,
  onDispose?: () => void | Promise<void>,
): AgentExecutionRunConversationRuntimeV1 {
  return createCodexNativeAppServerConversationRuntime(
    appServer,
    { kind: 'execution_run', executionRunId },
    undefined,
    onDispose,
  ) as AgentExecutionRunConversationRuntimeV1;
}

function createCodexNativeAppServerConversationRuntime(
  appServer: CodexAppServerSession,
  scope:
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'execution_run'; executionRunId: string }>,
  realtimeConversation?: AgentSessionRealtimeConversation,
  onDispose?: () => void | Promise<void>,
  initialMcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'],
  resumedProviderSessionId?: string,
  registerOpeningStop?: AgentSessionRuntimeContext['registerOpeningStop'],
): AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1 {
  const providerIdentityEvent = (providerSessionId: string) => ({ kind: 'provider-session-id' as const, providerSessionId,
    ...(resumedProviderSessionId && resumedProviderSessionId !== providerSessionId
      ? { replacesProviderSessionId: resumedProviderSessionId } : {}) });
  const listeners = new Set<(
    event: AgentSessionRuntimeEvent | NativeExecutionRunConversationEvent,
  ) => void>();
  let sequence = 0;
  let disposed = false;
  let release: Promise<void> | null = null;
  type BufferedEvent = Readonly<{ event: NativeSessionEventInput; emittedAtMs: number }>;
  let bufferedEvents: AgentSessionPreAdmissionBuffer<BufferedEvent> | null = null;
  let openingTurnId = '';
  let openingEvents: AgentSessionPreAdmissionBuffer<BufferedEvent> | null =
    createAgentSessionPreAdmissionBuffer<BufferedEvent>({
      get turnId() { return openingTurnId; },
      readEvent: ({ event }) => event,
    });
  let pendingProviderIdentity: Readonly<{
    event: Extract<NativeSessionEventInput, { kind: 'provider-session-id' }>;
    emittedAtMs: number;
  }> | null = null;

  const { emit, prepareReplay } = createAgentSessionPreAdmissionOutput((event, emittedAtMs = Date.now()) => {
    const published = scope.kind === 'session'
      ? Object.freeze({
          ...event,
          sequence: ++sequence,
          sessionId: scope.sessionId,
          emittedAtMs,
        }) as AgentSessionRuntimeEvent
      : Object.freeze({ ...event, emittedAtMs }) as NativeExecutionRunConversationEvent;
    for (const listener of listeners) listener(published);
  });

  let openingCancellation: Promise<unknown> | undefined;
  const unregisterOpeningStop = registerOpeningStop?.(() => {
    if (!openingTurnId) return undefined;
    openingCancellation ??= appServer.cancel?.(openingTurnId, 'user');
    return openingCancellation;
  });
  const subscription = appServer.events.subscribe((event) => {
    const reported = mapCodexAppServerEvent(event);
    if (!reported) return;
    const mapped = reported.kind === 'provider-session-id' ? providerIdentityEvent(reported.providerSessionId) : reported;
    if (openingEvents) {
      if (mapped.kind === 'turn-start') {
        openingTurnId = mapped.turnId;
      }
      openingEvents.admit({ event: mapped, emittedAtMs: event.emittedAtMs });
      return;
    }
    if (mapped.kind === 'provider-session-id' && listeners.size === 0) {
      pendingProviderIdentity = { event: mapped, emittedAtMs: event.emittedAtMs };
      return;
    }
    // A native child can settle while admission of an unrelated input is pending.
    if (bufferedEvents && mapped.kind !== 'runtime-activity-snapshot') {
      bufferedEvents.admit({ event: mapped, emittedAtMs: event.emittedAtMs });
      return;
    }
    emit(mapped, event.emittedAtMs);
  });

  const initialProviderSessionId = readExactCodexProviderSessionId(
    appServer.identity.read().providerSessionId,
  ) ?? undefined;
  if (initialProviderSessionId) {
    openingEvents.admit({
      event: providerIdentityEvent(initialProviderSessionId),
      emittedAtMs: Date.now(),
    });
  }

  const nativeRuntime: NativeConversationRuntimeCore = {
    ...(realtimeConversation ? { realtimeConversation } : {}),
    ...(appServer.runtimeAuth ? { runtimeAuth: appServer.runtimeAuth } : {}),
    async compact(request, options) {
      if (disposed) return { status: 'unavailable', retryable: false,
        diagnostic: diagnostic('codex_runtime_disposed', 'Codex runtime is disposed.') };
      options?.signal?.addEventListener('abort', () => {
        void Promise.resolve(appServer.cancel?.(request.compactionId)).catch(() => undefined);
      }, { once: true });
      return await appServer.compact(request);
    },
    conversationRollback: {
      async rollback(request) {
        return await appServer.rollbackNativeConversation(request);
      },
      async reconcile(request) {
        return await appServer.reconcileNativeConversationRollback(request);
      },
    },
    async send(request, options) {
      if (disposed) {
        return {
          status: 'unavailable',
          retryable: false,
          diagnostic: diagnostic('codex_runtime_disposed', 'Codex runtime is disposed.'),
        };
      }
      if (options?.permissionIntent !== undefined) {
        if (!appServer.updateConfig) {
          return { status: 'unsupported', retryable: false, diagnostic: diagnostic('execution_run_permission_intent_unsupported',
            'Codex cannot apply the admitted input permission policy.') };
        }
        try {
          await appServer.updateConfig({ permissionMode: options.permissionIntent });
        } catch {
          return { status: 'rejected', retryable: false, diagnostic: diagnostic('execution_run_permission_intent_rejected',
            'Codex could not apply the admitted input permission policy.') };
        }
      }
      const structuredInput = request.input.structuredInput === undefined
        ? null
        : AgentRuntimeJsonValueSchema.safeParse(request.input.structuredInput);
      if (structuredInput && !structuredInput.success) {
        const failure = toNativeSendFailure(
          'rejected',
          'Codex structured input did not match the supported input contract.',
        );
        publishAgentSessionInputCustody(request, { kind: 'rejected', ...failure }, emit);
        return failure;
      }
      const appServerInput = {
        text: request.input.text,
        ...(structuredInput?.success ? { structuredInput: structuredInput.data } : {}),
        ...(request.input.outputSchema === undefined ? {} : { outputSchema: request.input.outputSchema }),
      };
      // A steer targets an already accepted turn; its existing output must keep
      // flowing even when the new steer input is refused or has unknown custody.
      bufferedEvents = request.delivery.kind === 'newTurn'
        ? createAgentSessionPreAdmissionBuffer({ turnId: request.delivery.turnId, readEvent: value => value.event })
        : null;
      let result: CodexAppServerSendResult;
      try {
        result = await appServer.send(appServerInput, {
          signal: options?.signal,
          followsSessionPolicy: options?.followsSessionPolicy,
          admittedPermissionCeiling: request.causalPermissionAuthority?.admittedPermissionCeiling,
          turnId: request.delivery.turnId,
          localInputIds: request.inputIds,
          ...(request.delivery.kind === 'newTurn' ? {} : { deliverAs: request.delivery.kind }),
        });
      } catch (error) {
        const admissionFailure = bufferedEvents?.readFailure() ?? null;
        const queued = bufferedEvents?.drain() ?? [];
        bufferedEvents?.dispose();
        bufferedEvents = null;
        // The app-server emits attempted host lifecycle before turn/start replies.
        // They cannot become host lifecycle until input acceptance is proven.
        const onlyAttemptedLifecycle = queued.every(({ event }) => (
          (event.kind === 'turn-start' && !event.agentTurnId && event.startedBy === 'host')
          || (event.kind === 'turn-failed' && !event.agentTurnId)
          || (event.kind === 'runtime-ended' && event.cause === 'protocolError'
            && event.diagnostic?.code === 'codex_app_server_turn_failed')
        ));
        const rejection = readCodexAppServerStartRejection(error);
        if (request.delivery.kind === 'newTurn' && admissionFailure === null
          && onlyAttemptedLifecycle && rejection !== null) {
          const entitlementRejected = isCodexAppServerRejectedStartModelEntitlementError(error);
          const { inputTooLarge, ...responseIdentity } = rejection;
          const failure = diagnostic(
            entitlementRejected ? 'connected_service_model_start_rejected'
              : inputTooLarge ? 'provider_input_too_large' : 'provider_request_rejected',
            entitlementRejected ? 'The connected account cannot start the requested model.'
              : inputTooLarge ? 'The provider rejected input that exceeds its character limit.'
                : 'The provider rejected the start request.',
            { ...responseIdentity, ...inputTooLarge, failureCause: readCodexAppServerFailureCause(error),
              ...readBoundedRuntimeAuthDiagnosticDetails(error) },
          );
          publishAgentSessionInputCustody(request, { kind: 'rejected', retryable: false, diagnostic: failure }, emit);
          return { status: 'rejected', retryable: false, diagnostic: failure };
        }
        const preparationIssue = isCodexAppServerPreTurnFailure(error)
          ? sanitizeSessionRuntimeIssueV1((error as Error & { runtimeIssueV1?: unknown }).runtimeIssueV1) : null;
        if (request.delivery.kind === 'newTurn' && admissionFailure === null && onlyAttemptedLifecycle && preparationIssue) {
          const failure = diagnostic(preparationIssue.code, preparationIssue.sanitizedPreview ?? preparationIssue.code,
            { v: 1, source: preparationIssue.source,
              ...(preparationIssue.failureCause ? { failureCause: preparationIssue.failureCause } : {}),
              ...readBoundedRuntimeAuthDiagnosticDetails(error) });
          const retryable = isCodexAppServerPreTurnFailure(error) && error.retryable;
          publishAgentSessionInputCustody(request, { kind: 'rejected', retryable, diagnostic: failure }, emit);
          return { status: 'rejected', retryable, diagnostic: failure };
        }
        const failure = diagnostic(
          'codex_send_outcome_unknown',
          'Codex send outcome is unknown.',
          { failureCause: readCodexAppServerFailureCause(error), ...readBoundedRuntimeAuthDiagnosticDetails(error) },
        );
        publishAgentSessionInputCustody(request, { kind: 'unknown', diagnostic: failure }, emit);
        // Codex itself ended during the send: the host must still learn it, or it waits for this turn forever.
        const ended = queued.find(({ event }) => event.kind === 'runtime-ended' && event.cause === 'providerEnded');
        if (ended) emit(ended.event, ended.emittedAtMs);
        return {
          status: 'unavailable',
          retryable: true,
          diagnostic: failure,
        };
      }
      const replay = prepareReplay(bufferedEvents, ({ event, emittedAtMs }) => emit(event, emittedAtMs));
      bufferedEvents = null;
      if (result.status === 'accepted') {
        publishAgentSessionInputCustody(request, { kind: 'accepted' }, emit, replay);
        return { status: 'admitted' };
      }
      const failure = toNativeSendFailure(result.status, result.diagnostic, result);
      if (result.diagnosticCode === STEER_REQUIRES_OWN_TURN) return failure;
      publishAgentSessionInputCustody(request, result.diagnosticCode === 'input_stopped_delivery_uncertain'
        ? { kind: 'unknown', diagnostic: failure.diagnostic }
        : { kind: 'rejected', ...failure }, emit);
      return failure;
    },
    async cancel(request) {
      if (!appServer.cancel) return { status: 'unsupported' };
      const result = await appServer.cancel(request.turnId, request.reason);
      if (result.status === 'cancelled') return { status: 'requested', turnId: request.turnId };
      if (result.status === 'not_running') return { status: 'notRunning' };
      return {
        status: result.status,
        ...(result.diagnostic
          ? { diagnostic: diagnostic(`codex_cancel_${result.status}`, result.diagnostic) }
          : {}),
      };
    },
    async updateConfiguration(request, options) {
      if (request.mcpToolPolicy !== undefined && !isDeepStrictEqual(request.mcpToolPolicy, initialMcpToolPolicy ?? {})) {
        return { status: 'unsupported', diagnostic: diagnostic('codex_mcp_tool_policy_restart_required',
          'Codex MCP tool filters require an app-server restart.') };
      }
      if (!appServer.updateConfig) {
        return {
          status: 'unsupported',
          diagnostic: diagnostic('codex_configuration_unsupported', 'Codex configuration updates are unavailable.'),
        };
      }
      const changed: string[] = [];
      try {
        const collaborationModeId = request.mode.value?.trim();
        const permissionMode = request.permissionIntent.value;
        const modelId = request.model.value?.trim();
        if (collaborationModeId) {
          await appServer.updateConfig({ collaborationModeId });
          changed.push('mode');
        }
        if (permissionMode !== null || modelId || request.workspaceWrites !== undefined) {
          await appServer.updateConfig({
            ...(permissionMode !== null ? { permissionMode } : {}),
            ...(options?.activeSessionPolicyTurnId ? { activeSessionPolicyTurnId: options.activeSessionPolicyTurnId } : {}),
            // A permission snapshot can explicitly remove the previous workspace limit.
            ...(permissionMode !== null || request.workspaceWrites !== undefined ? { workspaceWrites: request.workspaceWrites } : {}),
            ...(modelId ? { modelId } : {}),
          });
          if (permissionMode !== null) changed.push('permissionIntent');
          if (request.workspaceWrites !== undefined) changed.push('workspaceWrites');
          if (modelId) changed.push('model');
        }
        changed.push(...await applyCodexConfigurationOptions(appServer.updateConfig, request.options));
      } catch (error) {
        if (error && typeof error === 'object'
          && (error as Readonly<{ code?: unknown }>).code === 'role_policy_restart_required') {
          return { status: 'rejected', diagnostic: diagnostic('role_policy_restart_required', 'The active Codex turn cannot change its sandbox.') };
        }
        if (
          error
          && typeof error === 'object'
          && (error as Readonly<{ code?: unknown }>).code === 'codex_collaboration_mode_unavailable'
        ) {
          return {
            status: 'rejected',
            diagnostic: diagnostic(
              'codex_collaboration_mode_unavailable',
              'The selected Codex collaboration mode is unavailable.',
            ),
          };
        }
        if (error && typeof error === 'object'
          && (error as Readonly<{ code?: unknown }>).code === 'provider_model_config_option_unsupported') {
          return { status: 'unsupported', diagnostic: diagnostic('provider_model_config_option_unsupported', 'The selected model does not offer this effort.') };
        }
        return {
          status: 'unavailable',
          diagnostic: diagnostic(
            'codex_configuration_update_failed',
            'Codex did not apply the requested configuration update.',
          ),
        };
      }
      return { status: 'applied', changed };
    },
    watch(listener: (
      event: AgentSessionRuntimeEvent | NativeExecutionRunConversationEvent,
    ) => void) {
      listeners.add(listener);
      unregisterOpeningStop?.();
      const replay = prepareReplay(openingEvents, ({ event, emittedAtMs }) => emit(event, emittedAtMs));
      openingEvents = null;
      replay();
      if (pendingProviderIdentity) {
        const pending = pendingProviderIdentity;
        pendingProviderIdentity = null;
        emit(pending.event, pending.emittedAtMs);
      }
      return { dispose: () => { listeners.delete(listener); } };
    },
    async dispose() {
      disposed = true;
      bufferedEvents?.dispose();
      bufferedEvents = null;
      openingEvents?.dispose();
      openingEvents = null;
      // A release in progress is shared, a finished one isn't repeated, and one that failed can be tried again.
      release ??= (async () => {
        try {
          await onDispose?.();
        } finally {
          unregisterOpeningStop?.();
          await openingCancellation?.catch(() => undefined);
          await appServer.dispose('session_closed');
          subscription();
          listeners.clear();
        }
      })().catch((error: unknown) => {
        release = null;
        throw error;
      });
      await release;
    },
  };
  if (scope.kind === 'session') {
    return {
      ...nativeRuntime,
      get skillsDelivered() { return appServer.skillsDelivered; },
      ...(appServer.refreshSkills ? { refreshSkills: appServer.refreshSkills } : {}),
      watch(listener) {
        return nativeRuntime.watch((event) => listener(event as AgentSessionRuntimeEvent));
      },
    } satisfies AgentSessionRuntime & Partial<ExperimentalAgentSessionRealtimeRuntime>;
  }
  return {
    get skillsDelivered() { return appServer.skillsDelivered; },
    send: nativeRuntime.send,
    cancel: nativeRuntime.cancel,
    watch(listener) {
      return nativeRuntime.watch((event) => listener(event as NativeExecutionRunConversationEvent));
    },
    dispose: nativeRuntime.dispose,
  } satisfies AgentExecutionRunConversationRuntimeV1;
}

export function openCodexNativeAppServerConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunConversationRuntimeV1>;
export function openCodexNativeAppServerConversation(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  goalProjection?: CodexGoalProjection,
  bindSessionCatalog?: CodexSessionCatalogBinder,
): Promise<AgentSessionRuntime>;
export async function openCodexNativeAppServerConversation(
  request: CodexAppServerLaunchRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  goalProjection?: CodexGoalProjection,
  bindSessionCatalog?: CodexSessionCatalogBinder,
): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
  const admission = 'executionRun' in context
    ? ('runId' in request ? { scope: 'execution_run' as const, request, context } : null)
    : ('sessionId' in request ? { scope: 'session' as const, request, context } : null);
  if (!admission) throw new Error('Codex conversation request must match the admitted host scope');
  const session = admission.scope === 'session' ? admission : null;
  const openingPlan = request.configuration?.mode.value === 'plan';
  const runtimeDescriptor = readCanonicalCodexAgentRuntimeDescriptorV1(session?.request.runtimeDescriptorV1);
  const appServerTransport = session?.request.kind === 'resume'
    && runtimeDescriptor?.backendMode === 'appServer'
    && runtimeDescriptor.providerSessionId === session.request.providerSessionId
    && runtimeDescriptor.appServerTransport === 'daemonProxy'
    ? 'daemonProxy' as const : null;
  if (appServerTransport === 'daemonProxy' && request.configuration?.unlistedTools === 'deny') {
    throw createSanitizedNativeStartupError(
      new PluginError({ code: 'codex_tool_restriction_unsupported_transport' }),
      'client_start',
      openingPlan,
    );
  }
  const configOverrides = readCodexAppServerCliConfigOverrides(session?.request.nativeArgs ?? []);
  if (configOverrides.length > 0) {
    if (appServerTransport === 'daemonProxy') {
      throw new PluginError({ code: 'agent_startup_transport_failed', retryable: false,
        message: 'Happier cannot apply -c/--config to an already-running Codex server. Start a new Session with -c key=value.' });
    }
    if (runtimeDescriptor?.appServerTransport === 'cloud') {
      throw new PluginError({ code: 'agent_startup_transport_failed', retryable: false,
        message: 'Happier cannot apply -c/--config to Codex Cloud. Start a local Codex Session with -c key=value.' });
    }
  }
  const cloud = session && runtimeDescriptor?.appServerTransport === 'cloud'
    ? { ...session, descriptor: runtimeDescriptor, turn: createCloudTurnRuntime(session.request, session.context.signal) }
    : null;
  const processEnv = readLaunchEnvironment(request, context.services.exec);
  const usesWorkspaceToken = readCodexConnectedAccountPurposes(request).includes(CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE);
  if (cloud) {
    const { request, context, descriptor, turn } = cloud;
    if (request.providerBinding || usesWorkspaceToken || processEnv[CODEX_NATIVE_UPSTREAM_CONFIG_ENV]) {
      throw new PluginError({ code: 'agent_startup_transport_failed', retryable: false,
        message: 'Codex Cloud requires the native Cloud login.' });
    }
    if (request.kind === 'create' && !descriptor.providerSessionId) {
      const savedEnvironmentId = descriptor.savedEnvironmentId;
      if (savedEnvironmentId === undefined) {
        await requireCodexCloudGitHubOrigin(request, context, processEnv);
      }
      return createCodexCloudSession(request, context, processEnv, turn, {
        kind: 'new', ...(savedEnvironmentId === undefined ? {} : { savedEnvironmentId }),
      });
    }
    if (request.kind === 'resume') {
      const id = readCodexCloudThreadId(request.providerSessionId);
      if (id && (!descriptor.providerSessionId || descriptor.providerSessionId === id)) {
        return createCodexCloudSession(request, context, processEnv, turn, { kind: 'retained', providerSessionId: id });
      }
    }
    throw new PluginError({ code: 'agent_startup_transport_failed', retryable: false,
      message: 'Codex Cloud requires the original thread UUID.' });
  }
  if (appServerTransport === 'daemonProxy' && (usesWorkspaceToken || processEnv[CODEX_NATIVE_UPSTREAM_CONFIG_ENV])) {
    throw new PluginError({ code: 'agent_startup_transport_failed', retryable: false,
      message: 'The already-running Codex server cannot apply the selected Connected Account. Open a new Session for this model source.' });
  }
  const initialProviderBinding = parseCodexProviderBindingEngineConfigV1(
    Object.hasOwn(request, 'providerBinding') ? request.providerBinding : null,
  )
    ?? readCodexNativeUpstreamConfig(processEnv);
  const codeModePreference = appServerTransport === 'daemonProxy' ? {} : {
    ...await readCodeModePreference(context, request.configuration),
    codexReasoningSummaries: await readCodexReasoningSummaries(context.services.settings),
  };
  const launchPreparation = appServerTransport === 'daemonProxy'
    ? undefined : createCodexAppServerLaunchPreparation(context.services.exec, context.signal);
  const launchServices = admission.scope === 'session' ? admission.context.session.services : admission.context.executionRun.services;
  const onStartupWaiting = session
    ? (waiting: boolean) => session.context.session.services.publishWorkStatus?.(waiting ? 'waiting_for_startup_lock' : null)
    : undefined;
  const initialPermissionMode = readPermissionMode(request);
  const permissionPolicy = resolveCodexTerminalPermissionPolicy(
    initialPermissionMode, request.configuration?.workspaceWrites, request.configuration?.unlistedTools, request.configuration?.nativeSandbox,
  );
  let providerSessionId = admission.request.kind === 'resume'
    ? admission.scope === 'session' ? admission.request.providerSessionId : admission.request.checkpointId
    : null;
  if (admission.request.kind === 'fork') {
    const forkSource = admission.scope === 'session'
      ? admission.request.source.providerSessionId : readExactCodexProviderSessionId(admission.request.checkpointId);
    if (!forkSource) throw new PluginError({ code: 'agent_session_fork_unavailable', retryable: false,
      message: 'Codex fork requires an exact provider checkpoint.' });
    const target = admission.scope === 'session' ? admission.request.source.target : undefined;
    const lastTurnId = target ? readCodexNativeTurnCheckpoint(target.providerCheckpoint).at(-1) : undefined;
    if (target && !lastTurnId) {
      throw new PluginError({ code: 'agent_session_fork_unavailable', retryable: false,
        message: 'Codex point fork requires a native turn identifier.' });
    }
    const { processOverrides, mcpConfig, mcpServerKeys } = buildCodexAppServerConfigOverrides(request.mcpServers ?? {}, {
      ...request.configuration, ...codeModePreference, processEnv, skills: request.skills,
      mcpToolPolicy: request.mcpToolPolicy, promptProfile: session?.request.promptProfile,
    });
    const forkClient = await createCodexNativeAppServerClient({
      exec: context.services.exec,
      logger: context.services.logger,
      nativeLaunch: launchServices.nativeLaunch,
      cwd: request.cwd,
      launchPreparation,
      onStartupWaiting,
      processEnv,
      signal: context.signal,
      configOverrides: processOverrides,
      disableUserMcpServers: request.configuration?.unlistedTools === 'deny',
      toolRestrictionRequired: mustProveCodexToolRestriction(request.configuration, request.backgroundTask),
      toolRestrictionAllowedMcpServerKeys: [...mcpServerKeys.values()],
      // The fork owner already supplies cancellation. Let a slow-but-live Codex initialize instead of
      // converting the generic startup budget into a false native-fork failure.
      initializeRequestOptions: { signal: context.signal, timeoutMs: null },
    }).catch(error => {
      throw logCodexNativeStartupFailure(error, context.services.logger, 'client_start');
    });
    try {
      if (lastTurnId) {
        // App Server 0.142.0 omits lastTurnId and can accept an unknown field.
        const version = parseCodexCliStableVersion(forkClient.launchFeatures?.nativeVersion ?? '');
        if (!version || (version.major === 0 && version.minor < 143)) {
          throw new PluginError({ code: 'agent_cli_update_required', retryable: false,
            message: 'Update Codex to fork from a historical turn. This requires App Server 0.143.0 or newer.' });
        }
      }
      const nativeHelperConfig = buildCodexNativeHelperConfig(request.configuration);
      const forkPolicy = await resolveCodexAppServerApprovalReviewer(permissionPolicy, forkClient);
      const forked = await forkCodexNativeAppServerConversation({
        client: forkClient,
        approvalsReviewer: forkPolicy?.approvalsReviewer,
        config: { ...mcpConfig, ...nativeHelperConfig },
        parentCodexSessionId: forkSource,
        ...(lastTurnId ? { lastTurnId } : {}),
        signal: context.signal,
      });
      if (!forked) throw new PluginError({
        code: 'agent_session_fork_unavailable', retryable: false,
        message: 'This Codex app-server does not support conversation fork.',
      });
      providerSessionId = forked.providerSessionId;
    } finally {
      await forkClient.dispose().catch(() => undefined);
    }
  }

  const sharedAppServer = appServerTransport === 'daemonProxy'
    ? null
    : await createCodexSharedAppServer({
        exec: context.services.exec,
        logger: context.services.logger,
        nativeLaunch: launchServices.nativeLaunch,
        processEnv,
        launchPreparation,
        onStartupWaiting,
        signal: context.signal,
      }).catch(error => { throw logCodexNativeStartupFailure(error, context.services.logger, 'client_start'); });

  const runtime = createCodexAppServerRuntime({
    host: createCodexNativeAppServerRuntimeHost({
      context,
      processEnv,
      sharedAppServer,
      launchPreparation,
      appServerTransport,
    }),
    directory: request.cwd,
    ...(admission.scope === 'session' ? {
      happierSessionId: admission.request.sessionId,
      executionRunId: admission.context.session.executionRunId,
      activeInput: admission.context.session.services.activeInput,
    } : { executionRunId: admission.request.runId }),
    initialProviderSessionId: providerSessionId,
    appServerEndpoint: sharedAppServer?.endpoint,
    appServerTransport,
    configOverrides,
    initialModelId: readInitialModelId(request),
    initialProviderModel: request.providerBinding?.model,
    initialProviderConnectionId: request.providerBinding?.connectionId,
    providerBindingDeliveryMode: session?.request.providerBindingDeliveryMode,
    connectedAccountService: session?.request.connectedAccounts?.find(selection => selection.account.service.pluginId === 'happier.agent.codex'
      && selection.account.service.localId === 'openai-codex')?.account.service,
    initialCollaborationModeId: request.configuration?.mode.value,
    initialWorkspaceWrites: request.configuration?.workspaceWrites,
    initialNativeSandbox: request.configuration?.nativeSandbox,
    initialPermissionMode,
    toolRestriction: request.configuration,
    ...(request.backgroundTask ? { backgroundTask: request.backgroundTask } : {}),
    codeModePreference,
    ...(session?.request.functionTools?.length ? { functionTools: session.request.functionTools } : {}),
    ...(session?.request.promptProfile ? { promptProfile: session.request.promptProfile } : {}),
    ...(initialProviderBinding ? { initialProviderBinding } : {}),
    processEnv,
    ...(request.mcpServers ? { mcpServers: request.mcpServers } : {}),
    ...(request.mcpToolPolicy ? { mcpToolPolicy: request.mcpToolPolicy } : {}),
    ...(request.skills ? { skills: request.skills } : {}),
    resolveCurrentPolicy: () => permissionPolicy,
    ...(session ? { observePlan: createSessionTaskSnapshotPublisher(session.context.workState.publisher('plan'), { kind: 'todo', origin: 'vendor' }) } : {}),
    ...(session && goalProjection
      ? {
          goalProjection,
          observeGoal: (() => {
            const goalSource = session.context.workState.publisher('goals');
            return async (payload: Parameters<CodexGoalProjection['publish']>[0]): Promise<void> => {
              await goalProjection.publish(payload, goalSource);
            };
          })(),
        }
      : {}),
  });
  let releaseCatalog: (() => void | Promise<void>) | undefined;
  const sessionRuntime = session && createCodexNativeAppServerSessionRuntime(
    runtime,
    session.request.sessionId,
    runtime.realtimeConversation,
    () => releaseCatalog?.(),
    session.request.mcpToolPolicy,
    providerSessionId ?? undefined,
    session.request.kind === 'resume' ? session.context.registerOpeningStop : undefined,
  );
  const runRuntime = admission.scope === 'execution_run'
    ? createCodexNativeAppServerExecutionRunConversationRuntime(runtime, admission.request.runId)
    : null;
  let startupStage: 'configuration' | 'skills' | 'native_session' = 'configuration';
  try {
    await applyCodexConfigurationOptions(runtime.updateConfig, request.configuration?.options ?? {});
    if (request.skills && appServerTransport !== 'daemonProxy') {
      startupStage = 'skills';
      await runtime.prepareSkillDelivery();
    }
    if (session || providerSessionId) {
      startupStage = 'native_session';
      const sessionRequest = session?.request;
      await startCodexAppServerRuntime(runtime, {
        ...(providerSessionId ? { resumeId: providerSessionId } : {}),
        preserveRequestedThreadId: Boolean(providerSessionId),
        ...(sessionRequest?.kind === 'resume' && sessionRequest.strictNativeResumeIdentity === true
          ? { strictNativeResumeIdentity: true }
          : {}),
        ...(sessionRequest?.kind === 'resume'
          ? { developerInstructions: sessionRequest.startupInstructions?.instructions ?? '' }
          : sessionRequest?.kind === 'create' && sessionRequest.startupInstructions
          ? { developerInstructions: sessionRequest.startupInstructions.instructions }
          : {}),
      });
    }
    if (session?.request.kind === 'create' && request.backgroundTask !== true) {
      // Persist the zero-turn thread for attachment and later inactive controls.
      await runtime.prepareProviderCliAttach();
    }
  } catch (error) {
    const sanitized = logCodexNativeStartupFailure(error, context.services.logger, startupStage, openingPlan);
    try {
      if (sessionRuntime) await sessionRuntime.dispose('runtime_recovery');
      else await runRuntime?.dispose();
    } catch {
      // Preserve the startup error.
    }
    throw sanitized;
  }
  if (runRuntime) return runRuntime;
  if (admission.scope !== 'session' || !sessionRuntime) throw new Error('Missing Codex Session runtime');
  const sessionRequest = admission.request;
  releaseCatalog = bindSessionCatalog?.(sessionRequest.sessionId, runtime.readCatalog);
  // A daemon-proxied resume reuses a server this open did not launch.
  const homePath = appServerTransport === 'daemonProxy' ? runtimeDescriptor?.homePath : resolveCodexHome(processEnv);
  const activeServerDir = session?.context.session.services.activeServerDir;
  const localSource = appServerTransport !== 'daemonProxy' && activeServerDir
    ? inferCodexExternalSessionsSourceFromHome({ codexHome: homePath, activeServerDir })
    : null;
  // The account can change live while the rollout stays in the opened home.
  const openedHome = localSource?.home === 'connectedService' ? localSource : {
    home: runtimeDescriptor?.home,
    connectedServiceId: runtimeDescriptor?.connectedServiceId,
    connectedServiceProfileId: runtimeDescriptor?.connectedServiceProfileId,
    connectedServiceGroupId: runtimeDescriptor?.connectedServiceGroupId,
  };
  const runtimeDescriptorV1 = buildCodexAgentRuntimeDescriptorV1({
    backendMode: 'appServer',
    appServerTransport,
    // Opening can move the conversation to a thread of its own.
    providerSessionId: runtime.identity.read().providerSessionId ?? providerSessionId,
    ...openedHome,
    homePath,
  });
  const sessionCapabilities = sessionRuntime.runtimeCapabilities?.sessionCapabilities;
  return {
    ...sessionRuntime,
    describeExternalTranscriptSource({ providerSessionId }) {
      const rolloutPath = runtime.readNativeTranscriptPath?.(providerSessionId);
      if (!rolloutPath) return undefined;
      return describeOpenedCodexTranscriptSource({ ...openedHome, home: openedHome.home ?? 'user', homePath }, rolloutPath);
    },
    goals: runtime.goals,
    usageLimitRecovery: runtime.usageLimitRecovery,
    get skillsDelivered() { return runtime.skillsDelivered; },
    // Codex accepts dynamicTools only at creation; cold resume exposes no catalog proof.
    ...(sessionRequest.functionTools?.length ? { functionToolsDelivered: sessionRequest.kind === 'create' } : {}),
    ...(sharedAppServer
      ? {
          async prepareTerminalPresentation() {
            const liveProviderSessionId = await runtime.prepareProviderCliAttach();
            return {
              kind: 'provider_attach' as const,
              metadata: {
                path: request.cwd,
                runtimeDescriptorV1: buildCodexAgentRuntimeDescriptorV1({
                  backendMode: 'appServer',
                  providerSessionId: liveProviderSessionId,
                  appServerEndpoint: sharedAppServer.endpoint,
                }),
              },
            };
          },
        }
      : {}),
    runtimeDescriptorV1,
    runtimeCapabilities: {
      ...sessionRuntime.runtimeCapabilities,
      ...(sessionCapabilities?.usageLimitRecovery && supportsCodexNativeResetCreditRuntime(runtimeDescriptorV1) ? {
        sessionCapabilities: {
          ...sessionCapabilities,
          usageLimitRecovery: { ...sessionCapabilities.usageLimitRecovery, consumeResetCredit: 'supported' },
        },
      } : {}),
      localControl: sharedAppServer
        ? {
            supported: true,
            topology: 'shared',
            attachStrategy: 'provider_attach',
            remoteWritable: true,
          }
        : null,
    },
  };
}
