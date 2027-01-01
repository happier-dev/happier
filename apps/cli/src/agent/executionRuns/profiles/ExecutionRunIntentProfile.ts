import type {
  ActionExecuteFailure,
  BackendTargetRefV1,
  ExecutionRunClass,
  ExecutionRunIntent,
  ExecutionRunIoMode,
  ExecutionRunRetentionPolicy,
  ExecutionRunStartRequest,
  ExecutionRunResultContractV1,
  ReviewScmScopeV1,
  ConnectedServiceBindingsV2,
} from '@happier-dev/protocol';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { ScmCommitMessageContext, ScmCommitMessageContextInput } from '@/agent/runtime/bridges/executionRun/kinds/scmCommitMessage/loadScmCommitMessageContext';
import type { CapturedScmComparison } from '@/scm/comparisons/captureScmComparison';
import type { ScmCommitTargetCaptureResponse } from '@/scm/types';

export type ExecutionRunProfileDiagnostic = Readonly<{
  code: string;
  message?: string;
  runtimeIssueV1?: SessionRuntimeIssueV1;
}>;

export type ExecutionRunProfileStartParams = Readonly<{
  /** Host-only original admission, excluded from provider inputs and retained state. */
  executionAuthorization?: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionExecutionAuthorizationV1;
  /** The Run's recorded requester. Null records admission without an Account. */
  admittedAccountId?: string | null;
  requesterWorkAttributionV1?: import('@/daemon/lifecycle/requesterWorkAttribution').RequesterWorkAttributionV1;
  /** Host-stamped origin Session of the admitted Workflow that started this detached Run. */
  workflowOriginSessionId?: string;
  sessionId: string | null;
  runId: string;
  callId: string;
  sidechainId: string;
  intent: ExecutionRunIntent;
  backendId: string;
  backendTarget: BackendTargetRefV1;
  /** Host-only repository execution for this occurrence, never authored or persisted. */
  scmComparisonOperations?: import('@/scm/comparisons/comparisonOperations').ScmComparisonOperations;
  /** Captured launch selection for same-Run profile continuations. */
  modelId?: string;
  modelSelection?: PersonalSessionModelRef;
  connectedServices?: ConnectedServiceBindingsV2 | null;
  instructions: string;
  /** Background for the opening bounded prompt only. */
  sideQuestionReplaySeed?: string;
  intentInput?: unknown;
  resultContract?: ExecutionRunResultContractV1;
  permissionMode: string;
  retentionPolicy: ExecutionRunRetentionPolicy;
  runClass: ExecutionRunClass;
  ioMode: ExecutionRunIoMode;
  startedAtMs: number;
  /** Existing host projection from authoritative native usage evidence. */
  effectiveEngine?: Readonly<{ agentId: string; modelId?: string }>;
  structuredOutputRecovery?: ExecutionRunStructuredOutputRecovery;
}>;

export type ExecutionRunStructuredMeta = Readonly<{ kind: string; payload: unknown }>;

export type ExecutionRunStructuredOutputRecovery = Readonly<{
  plan?: 'loose-sections' | 'none';
  delegate?: 'loose-deliverables' | 'loose-deliverables-with-single-fallback' | 'none';
}>;

export function resolveExecutionRunStructuredOutputRecovery(value: unknown): ExecutionRunStructuredOutputRecovery | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Readonly<Record<string, unknown>>;
  const plan = record.plan === 'loose-sections' || record.plan === 'none' ? record.plan : undefined;
  const delegate =
    record.delegate === 'loose-deliverables'
      || record.delegate === 'loose-deliverables-with-single-fallback'
      || record.delegate === 'none'
      ? record.delegate
      : undefined;

  return plan || delegate
    ? {
      ...(plan ? { plan } : {}),
      ...(delegate ? { delegate } : {}),
    }
    : undefined;
}

export type ExecutionRunProfileBoundedCompleteParams = Readonly<{
  start: ExecutionRunProfileStartParams;
  rawText: string;
  finishedAtMs: number;
  structuredOutputRecovery?: ExecutionRunStructuredOutputRecovery;
}>;

export type ExecutionRunProfileBoundedCompleteResult = Readonly<{
  status: 'succeeded' | 'failed';
  summary: string;
  toolResultOutput: unknown;
  toolResultMeta?: Record<string, unknown>;
  structuredMeta?: ExecutionRunStructuredMeta;
  /** Metadata-only progress still updates Run state without creating a transcript row. */
  transcriptMaterialization?: 'none';
  /** A distinct next input, admitted by the incumbent host on this same Run. */
  nextInput?: Readonly<{ instructions: string; intentInput: unknown; localId: string }>;
  updatedIntentInput?: unknown;
}>;

type ExecutionRunProfileTerminalResult = Pick<ExecutionRunProfileBoundedCompleteResult, 'toolResultOutput' | 'structuredMeta'> & Readonly<{
  /** The profile recovered usable output from an interrupted turn. */
  status?: 'succeeded';
}>;

export type ExecutionRunProfileTurnCompleteParams = ExecutionRunProfileBoundedCompleteParams & Readonly<{
  turnId: string;
  inputIds?: readonly string[];
  previousStructuredMeta?: ExecutionRunStructuredMeta;
}>;

export type ExecutionRunProfileActionCaller = Pick<
  import('@happier-dev/protocol/actions/executor/types').ActionExecutorContext,
  'surface' | 'authority' | 'actionCaller' | 'externalActionCredential' | 'externalActionExecutionAuthorization'
  | 'rpcSessionAuthorization' | 'requesterWorkAttributionV1'
>;

export type ExecutionRunProfileActionParams = Readonly<{
  caller?: ExecutionRunProfileActionCaller;
  start: ExecutionRunProfileStartParams;
  actionId: string;
  input?: unknown;
  structuredMeta?: ExecutionRunStructuredMeta | null;
}>;

export type ExecutionRunProfileActionResult = Readonly<Partial<Omit<ActionExecuteFailure, 'ok'>> & {
  ok: boolean;
  promoteRun?: true;
  updatedToolResultOutput?: unknown;
  updatedToolResultMeta?: Record<string, unknown>;
  updatedStructuredMeta?: ExecutionRunStructuredMeta;
}>;

export type ExecutionRunProfileSidechainTextParams = Readonly<{
  fullText: string;
}>;

export type ExecutionRunProfileInvalidOutputRepairPromptParams = Readonly<{
  start: ExecutionRunProfileStartParams;
  rawText: string;
}>;

export type ExecutionRunProfilePrepareStartParams = Readonly<{
  /** Host-admitted round scope, separate from the caller-authored Review input. */
  preparedReviewScmScope?: ReviewScmScopeV1;
  /** Host-loaded evidence from this admission, never caller-authored intent input. */
  capturedScmComparison?: CapturedScmComparison;
  /** Requester settings captured by the host for named task admission. */
  accountSettings?: NonNullable<import('@/agent/runtime/bridges/executionRun/executionRunTypes').ExecutionRunManagerStartParams['accountSettings']>;
  /** Host-scoped credentials captured at Run admission, never caller-authored input. */
  promptCredentials?: import('@/persistence').StoredCredentials;
  /** Host-bound execution for a summary of the asking Account's earlier conversation. */
  replaySummaryExecution?: Omit<NonNullable<Parameters<typeof import('@/session/replay/resolveReplaySeedDraft').resolveReplaySeedDraft>[0]['summaryExecution']>, 'credentials'>;
  /** Explicit selections at ingress, before the host resolves defaults and inheritance. */
  hasExplicitReviewRunnerBinding?: boolean;
  /** Trusted host scope, independent of caller-authored intent input. */
  sessionId?: string | null;
  request: {
    [Key in keyof ExecutionRunStartRequest as Key extends 'backendTarget' ? never : Key]: ExecutionRunStartRequest[Key];
  } & Readonly<{
    backendTarget: ExecutionRunStartRequest['backendTarget'] | BackendTargetRefV1;
  }>;
  cwd: string;
  /** Offered-model truth from the host probe, never caller-authored intent input. */
  contextWindowTokens?: number;
  /** Effective runtime input budget after the prepared host prefix, in Unicode scalar values. */
  maxInputUnicodeCharacters?: number;
  /** Demands the exact prepared context only when this profile will size an input. */
  resolveMaxInputUnicodeCharacters?: () => Promise<number | undefined>;
  /** Runner preparations reach SCM through their retained daemon snapshot. */
  resolveReviewScmScope?: (input: Readonly<{ cwd: string; intentInput?: unknown }>) => Promise<ReviewScmScopeV1>;
  loadScmCommitMessageContext?: (input: ScmCommitMessageContextInput) => Promise<ScmCommitMessageContext>;
  captureScmCommitTarget?: (input: Readonly<{ cwd: string; comparisonRepositoryRoot: string }>) => Promise<ScmCommitTargetCaptureResponse>;
}>;

export type ExecutionRunIntentProfile = Readonly<{
  intent: ExecutionRunIntent;
  /** Completion-only profiles show a written answer while it grows, and a structured one once it is read. */
  transcriptMaterialization: 'full' | 'completion' | 'none';
  /**
   * Detached scope is an explicit profile capability. Existing Session-shaped
   * profiles retain their established Session semantics unless they opt in.
   */
  supportsDetached?: boolean;
  /** This one-shot Run takes further messages while it works. A profile without it keeps its one answer. */
  permitsBoundedFollowUp?: (start: ExecutionRunProfileStartParams) => boolean;
  /** The prompt for such a message, when the answer to it must keep the profile's result form. */
  buildFollowUpPrompt?: (message: string, start: Readonly<{ sessionId: string | null }>) => string;
  buildPrompt: (params: ExecutionRunProfileStartParams) => string;
  /** Optional native response shaping; the ordinary prompt/repair contract still applies. */
  buildNativeOutputSchema?: (params: Pick<ExecutionRunProfileStartParams, 'intentInput'>) =>
    import('@happier-dev/protocol/plugins/contributions/jsonSchema').PluginJsonSchemaV2 | undefined;
  prepareStartParams?: (
    params: ExecutionRunProfilePrepareStartParams,
  ) => Promise<Readonly<Record<string, unknown>> | undefined> | Readonly<Record<string, unknown>> | undefined;
  /** Refines captured input after context preparation; launch policy and lifecycle are already fixed. */
  finalizeStartParams?: (
    params: ExecutionRunProfilePrepareStartParams,
  ) => Promise<Readonly<Pick<ExecutionRunStartRequest, 'instructions' | 'intentInput'>> | undefined>
    | Readonly<Pick<ExecutionRunStartRequest, 'instructions' | 'intentInput'>> | undefined;
  onBoundedComplete: (params: ExecutionRunProfileBoundedCompleteParams) => ExecutionRunProfileBoundedCompleteResult;
  /** Publish an already prepared artifact after the retained runtime is established. */
  onStarted?: (params: ExecutionRunProfileBoundedCompleteParams) => ExecutionRunProfileBoundedCompleteResult | null | Promise<ExecutionRunProfileBoundedCompleteResult | null>;
  /** Bind output revisions through the existing input owner before any provider effect. */
  onBeforeRetainedInput?: (params: Readonly<{ start: ExecutionRunProfileStartParams; localId: string }>) => Promise<void>;
  buildInitialInputContext?: (params: Readonly<{ start: ExecutionRunProfileStartParams; structuredMeta?: ExecutionRunStructuredMeta }>) => string;
  onTerminal?: (params: Readonly<{ start: ExecutionRunProfileStartParams; status: 'failed' | 'cancelled' | 'timeout';
    finishedAtMs: number; rawText?: string; structuredMeta?: ExecutionRunStructuredMeta;
    diagnostic?: ExecutionRunProfileDiagnostic }>) =>
    ExecutionRunProfileTerminalResult | null | Promise<ExecutionRunProfileTerminalResult | null>;
  /** Valid structured output from a retained turn. Ordinary prose returns null. */
  onTurnComplete?: (params: ExecutionRunProfileTurnCompleteParams) =>
    ExecutionRunProfileBoundedCompleteResult | null | Promise<ExecutionRunProfileBoundedCompleteResult | null>;
  onTurnFailed?: (params: ExecutionRunProfileTurnCompleteParams & Readonly<{
    diagnostic: ExecutionRunProfileDiagnostic;
  }>) => ExecutionRunProfileBoundedCompleteResult | null | Promise<ExecutionRunProfileBoundedCompleteResult | null>;
  createSidechainStreamText?: () => (fullText: string, appendedFrom?: number) => string;
  computeSidechainStreamText?: (params: ExecutionRunProfileSidechainTextParams) => string;
  buildInvalidOutputRepairPrompt?: (params: ExecutionRunProfileInvalidOutputRepairPromptParams) => string;
  /**
   * Some intents want a final terminal prose line even when streaming already emitted
   * progress updates. Keep that choice in the profile so the bounded runtime stays generic.
   */
  emitFinalSidechainMessageWhenStreamed?: boolean;
  listAvailableActionIds?: (params: Readonly<{
    start: ExecutionRunProfileStartParams;
    structuredMeta?: ExecutionRunStructuredMeta | null;
    controllerKind?: string | null;
  }>) => readonly string[];
  applyAction?: (params: ExecutionRunProfileActionParams) => ExecutionRunProfileActionResult;
}>;
