import { isProviderAttachTerminalHost } from '@happier-dev/agents/runtime/terminal/inputInjection';
import type { PluginDiagnosticData } from '../diagnostics.js';
import type { SessionGoalControlFailureV1 } from '../actions/dtos/pluginActionDtoSupport.generated.js';
import type { SkillCatalogItemV1 } from '@happier-dev/protocol/runtime/catalog/skills';
import type { SessionRollbackEffects, SessionRollbackMode } from '@happier-dev/protocol/sessions/rollback';
import type { AgentSessionCloudLaunchV1 } from '@happier-dev/protocol/runtime';
import type { QualifiedConnectedAccountPurposeV1 } from '../connectedAccounts.js';
import type {
  WorkStatePublisher,
} from '../services/sessions.js';
import type { JsonValue } from '../identity.js';
import type { AgentAccountUsageMeter } from './accountUsage.js';
import type { AgentNativeLaunchQualifier } from '../exec.js';
import type { AgentRuntimeContext, AgentSessionHostServices, AgentSessionModel, AgentSessionRuntimeContext, AgentTranscriptIdentityCodec, TerminalHostKind, TerminalHostPreference } from './context.js';
import type {
  AgentLaunchEnvironment,
  AgentSessionConnectedAccountSelection,
  AgentSessionConfigurationSnapshot,
  AgentSessionCompactionCapability,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
} from './session.js';

export type AgentSessionControlFailure =
  | Readonly<{
      status: 'rejected' | 'unavailable';
      diagnostic: PluginDiagnosticData;
      retryable: boolean;
    }>
  | Readonly<{ status: 'unsupported'; diagnostic: PluginDiagnosticData }>;

export type AgentSessionControlContext = Omit<AgentSessionRuntimeContext, 'session' | 'workState'> & Readonly<{
  session: Readonly<{
    id: string;
    cwd: string;
    activity: 'active' | 'inactive';
    providerSessionId?: string;
    /** Target Session's recorded Agent runtime, when available. */
    runtimeDescriptorV1?: AgentSessionOpenRequest['runtimeDescriptorV1'];
    /** Target Session's admitted native scope; never the requesting Session's environment. */
    launchEnvironment?: AgentSessionOpenRequest['launchEnvironment'];
    /** Target Session's native launch identity; a control's native process runs as that Session's runtime does. */
    nativeLaunch?: AgentNativeLaunchQualifier;
    /** Read-only files declared by the Agent for the admitted target's native home. */
    nativeHome?: AgentSessionHostServices['nativeHome'];
    connectedAccounts: readonly AgentSessionConnectedAccountSelection[];
  }>;
}>;

/** SDK-local projection of the parsed, host-resolved rollback request. */
export type AgentSessionConversationRollbackRequest = Readonly<{
  operationId: string;
  target: Readonly<{ kind: 'beforeTurn'; turnId: string }>;
  mode?: SessionRollbackMode;
  affectedTurns: readonly [
    Readonly<{
      turnId: string;
      providerCheckpoint?: JsonValue;
    }>,
    ...Readonly<{
      turnId: string;
      providerCheckpoint?: JsonValue;
    }>[],
  ];
  providerSessionId: string;
  runtimeIncarnationId: string;
  managedServerInstanceId?: string;
}>;

export type AgentSessionConversationRollbackResult =
  | Readonly<{ status: 'applied'; effects?: SessionRollbackEffects }>
  | Readonly<{ status: 'outcomeUnknown'; diagnostic: PluginDiagnosticData }>
  | AgentSessionControlFailure;

type AppliedSessionRollback = Extract<AgentSessionConversationRollbackResult, { status: 'applied' }>;
type RejectedSessionRollback = Readonly<{ status: 'rejected'; retryable: false; diagnostic: PluginDiagnosticData }>;

/** Projects the admitted scopes from a confirmed vendor rewind and its workspace evidence. */
export function projectAgentSessionRollbackReceipt(
  mode: Exclude<SessionRollbackMode, 'workspace_only'> | undefined,
  workspace: true | PluginDiagnosticData,
): AppliedSessionRollback;
export function projectAgentSessionRollbackReceipt(
  mode: SessionRollbackMode | undefined,
  workspace: true | PluginDiagnosticData,
): AppliedSessionRollback | RejectedSessionRollback;
export function projectAgentSessionRollbackReceipt(
  mode: SessionRollbackMode | undefined,
  workspace: true | PluginDiagnosticData,
): AppliedSessionRollback | RejectedSessionRollback {
  switch (mode) {
    case undefined:
      return { status: 'applied' };
    case 'conversation_only':
      return { status: 'applied', effects: { restoredScopes: ['conversation'] } };
    case 'workspace_only':
      return workspace === true
        ? { status: 'applied', effects: { restoredScopes: ['workspace'] } }
        : { status: 'rejected', retryable: false, diagnostic: workspace };
    case 'conversation_and_workspace':
      return workspace === true
        ? { status: 'applied', effects: { restoredScopes: ['conversation', 'workspace'] } }
        : { status: 'applied', effects: {
            restoredScopes: ['conversation'],
            failedScopes: [{ scope: 'workspace', code: workspace.code, ...(workspace.message ? { message: workspace.message } : {}) }],
          } };
  }
}

export type AgentSessionConversationRollbackReconciliationRequest =
  AgentSessionConversationRollbackRequest;

export type AgentSessionConversationRollbackReconciliationResult =
  | Readonly<{ status: 'applied'; effects?: SessionRollbackEffects }>
  | Readonly<{ status: 'notApplied' }>
  | Readonly<{ status: 'outcomeUnknown'; diagnostic: PluginDiagnosticData }>
  | Readonly<{
    status: 'unavailable';
    diagnostic: PluginDiagnosticData;
    retryable: boolean;
  }>;

export interface AgentSessionConversationRollbackControl {
  /** Omission denotes the legacy conversation-only control. */
  readonly supportedModes?: readonly SessionRollbackMode[];
  rollback(
    request: AgentSessionConversationRollbackRequest,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionConversationRollbackResult>;
  reconcile(
    request: AgentSessionConversationRollbackRequest,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionConversationRollbackReconciliationResult>;
}

export type AgentSessionGoalMutation =
  | Readonly<{ objective: string; status?: 'active' | 'paused' | 'complete'; tokenBudget?: number | null }>
  | Readonly<{ objective?: string; status: 'active' | 'paused' | 'complete'; tokenBudget?: number | null }>
  | Readonly<{ objective?: string; status?: 'active' | 'paused' | 'complete'; tokenBudget: number | null }>;

export type AgentSessionGoalCommittedResult =
  | Readonly<{ status: 'applied' | 'unchanged'; revision: string }>
  | Readonly<{ status: 'pending'; operationId: string; diagnostic?: PluginDiagnosticData }>;

export type GoalControlFailure = AgentSessionControlFailure & Readonly<{
  goalControlFailure?: SessionGoalControlFailureV1;
}>;

export type AgentSessionGoalRefreshResult = AgentSessionGoalCommittedResult | GoalControlFailure;
export type AgentSessionGoalMutationResult =
  | AgentSessionGoalCommittedResult
  | Readonly<{ status: 'scheduledForResume'; revision: string }>
  | GoalControlFailure;

export type AgentSessionGoalControlContext = AgentSessionControlContext & Readonly<{
  goalSource: WorkStatePublisher;
}>;

export interface AgentSessionGoalControl {
  get(
    context: AgentSessionGoalControlContext,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionGoalRefreshResult>;
  set(
    mutation: AgentSessionGoalMutation,
    context: AgentSessionGoalControlContext,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionGoalMutationResult>;
  clear(
    context: AgentSessionGoalControlContext,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionGoalMutationResult>;
}

export type AgentSessionVendorPluginCatalogItem = Readonly<{
  id: string;
  name: string;
  displayName: string;
  description?: string;
  installed: boolean;
  enabled: boolean;
  mentionable: boolean;
}>;

export type AgentSessionCatalogRequest =
  | Readonly<{ kind: 'models' }>
  | Readonly<{ kind: 'vendorPlugins'; cursor?: string; limit?: number }>
  | Readonly<{ kind: 'skills'; cursor?: string; limit?: number }>;

export type AgentSessionCatalogResult =
  | Readonly<{
      status: 'ok';
      kind: 'models';
      items: readonly AgentSessionModel[];
      currentModelId?: string | null;
      defaultModelId?: string;
    }>
  | Readonly<{
      status: 'ok';
      kind: 'vendorPlugins';
      items: readonly AgentSessionVendorPluginCatalogItem[];
      nextCursor?: string;
    }>
  | Readonly<{
      status: 'ok';
      kind: 'skills';
      items: readonly SkillCatalogItemV1[];
      nextCursor?: string;
    }>
  | AgentSessionControlFailure;

export interface AgentSessionCatalogControl {
  list(
    request: AgentSessionCatalogRequest,
    context: AgentSessionControlContext,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionCatalogResult>;
}

export type AgentSessionUsageLimitRecoveryRequest =
  | Readonly<{
      kind: 'checkNow';
      issueFingerprint?: string;
      resumePromptMode?: 'standard' | 'off' | 'custom';
    }>
  | Readonly<{ kind: 'consumeResetCredit'; issueFingerprint: string }>;

export type AgentSessionUsageLimitRecoveryResult =
  | Readonly<{
      status:
        | 'ready'
        | 'waiting'
        | 'resumed'
        | 'switchAttempted'
        | 'switchApplied'
        | 'switchObserved'
        | 'alreadyReady'
        | 'noRecoveryNeeded'
        | 'cancelled';
      retryAfterMs?: number;
      diagnostic?: PluginDiagnosticData;
    }>
  | AgentSessionControlFailure;

/** Estimate recovery after all vendor-selected blockers reset. A missing reset leaves the delay unknown. */
export function buildUsageLimitRecoveryWaitingResult(
  blockingMeters: readonly Pick<AgentAccountUsageMeter, 'resetsAt'>[],
  nowMs: number,
): Readonly<{ status: 'waiting'; retryAfterMs?: number }> {
  let latestResetAtMs: number | null = null;
  for (const { resetsAt } of blockingMeters) {
    if (resetsAt === null) return { status: 'waiting' };
    latestResetAtMs = latestResetAtMs === null ? resetsAt : Math.max(latestResetAtMs, resetsAt);
  }
  return {
    status: 'waiting',
    ...(latestResetAtMs === null ? {} : { retryAfterMs: Math.max(0, latestResetAtMs - nowMs) }),
  };
}

export interface AgentSessionUsageLimitRecoveryControl {
  execute(
    request: AgentSessionUsageLimitRecoveryRequest,
    context: AgentSessionControlContext,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionUsageLimitRecoveryResult>;
}

export type AgentSessionContinuationProbeResult =
  | Readonly<{ status: 'reachable' }>
  | Readonly<{
      status: 'unreachable' | 'unavailable' | 'unsupported';
      diagnostic: PluginDiagnosticData;
    }>;

export interface AgentSessionContinuationControl {
  verify(
    request: Extract<AgentSessionOpenRequest, { kind: 'resume' | 'fork' }>,
    context: AgentSessionControlContext,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentSessionContinuationProbeResult>;
}

export function resolveProviderAttachStartingMode(
  host: Exclude<TerminalHostPreference, 'auto'> | 'plain' | undefined,
): 'terminal' | 'remote' {
  return isProviderAttachTerminalHost(host) ? 'terminal' : 'remote';
}

export interface AgentSessionRuntimeFactory {
  readonly transcriptIdentity?: AgentTranscriptIdentityCodec;
  /** An API-native Cloud launch uses this requester-bound purpose instead of native CLI qualification. */
  readonly cloudCredentialPurpose?: QualifiedConnectedAccountPurposeV1;
  /** A fresh Cloud launch can use this selected Account in place of Machine login, while still requiring the CLI. */
  readonly cloudCliCredentialPurpose?: QualifiedConnectedAccountPurposeV1;
  /** Validate Cloud authoring and capture its Agent-owned runtime descriptor before Session birth. */
  readonly resolveCloudSourceDescriptor?: (
    selection: AgentSessionCloudLaunchV1,
  ) => NonNullable<AgentSessionOpenRequest['runtimeDescriptorV1']> | null;
  /** Developer Preview: selected runtime owns placement and captures its launch intent. */
  readonly resolveTerminalPresentation?: (selection: Readonly<
    Pick<AgentSessionOpenRequest, 'runtimeDescriptorV1' | 'launchEnvironment'>
    & {
      cwd?: string;
      requestedHost?: Exclude<TerminalHostPreference, 'auto'> | 'plain';
      configuration?: Pick<AgentSessionConfigurationSnapshot, 'options'>;
      /** The start uses a Provider model or a Connected Account, or may use no tools: only a server Happier runs can do that. */
      needsManagedServer?: boolean;
    }
  >, context: Readonly<{
    settings: AgentRuntimeContext['services']['settings'];
    features: AgentSessionHostServices['features'];
    /** Ids an Account setting kept per Home may use for this start's Home. The first one saved there decides. */
    homeServerIds?: () => Promise<readonly string[]>;
  }>) => Promise<Readonly<{
    kind: 'runner' | 'managed_terminal' | 'provider_attach' | 'none';
    startingMode?: 'terminal' | 'remote';
    runtimeDescriptorV1?: AgentSessionOpenRequest['runtimeDescriptorV1'];
    /** Selected-mode capability resolved by the Agent before native Session open. */
    compaction?: AgentSessionCompactionCapability | null;
    /** Resume may rebind a surviving owned terminal through this runtime's admission owner. */
    retainedTerminalRecovery?: 'adopt';
    /** Applied over the already prepared environment; never replaces credentials or unset keys. */
    environmentOverlay?: Readonly<Record<string, string>>;
  }>>;
  readonly goals?: AgentSessionGoalControl;
  readonly catalog?: AgentSessionCatalogControl;
  readonly usageLimitRecovery?: AgentSessionUsageLimitRecoveryControl;
  readonly continuation?: AgentSessionContinuationControl;
  /**
   * The Agent's part of a one-off helper Run's isolation (retention `ephemeral`, e.g. a commit
   * message). Called before the Run opens with the launch environment it will open with. `refused`
   * fails the Run when the Agent cannot keep it isolated (for example user automation it cannot
   * switch off); `admitted` may add launch environment and a `discard` the host calls once the Run
   * ended with the native sessions it opened.
   */
  readonly ephemeralRunIsolation?: Readonly<{
    prepare(request: Readonly<{
      runId: string;
      cwd: string;
      launchEnvironment: AgentLaunchEnvironment;
    }>): Promise<
      | Readonly<{ status: 'refused'; diagnostic: PluginDiagnosticData }>
      | Readonly<{
          status: 'admitted';
          environment?: Readonly<Record<string, string>>;
          discard?(input: Readonly<{ providerSessionIds: readonly string[] }>): Promise<void>;
        }>
    >;
  }>;
  /** Agents declaring Run context implement both overloads of AgentConversationOpener here. */
  open(
    request: AgentSessionOpenRequest,
    context: AgentSessionRuntimeContext,
  ): AgentSessionRuntime | Promise<AgentSessionRuntime>;
}

// Prevent accidental import collapse: factory creation is generation-scoped and
// receives AgentRuntimeFactoryContext from the activation contract, while these
// operations receive the service-bearing contexts above.
export type AgentRuntimeFactory = (
  context: import('../invocation.js').AgentRuntimeFactoryContext,
) => import('./runtime.js').AgentRuntime | Promise<import('./runtime.js').AgentRuntime>;
