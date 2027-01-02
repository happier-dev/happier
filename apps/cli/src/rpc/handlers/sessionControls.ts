import { SessionAgentControlCatalogReadRequestV1Schema, SessionAgentControlCatalogReadResponseV1Schema, type SessionAgentControlCatalogReadResponseV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { ACCOUNT_CHANGE_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readGoalConditionOwnerSourceChangeV1 } from '@happier-dev/protocol/actions/specs/accountChangingInput';
import type { SessionGoalConditionFieldsWriteV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { RENEWED_ACCESS_TOKEN_AUTH_GENERATION } from '@/session/runtime/control/credentialRenewal';
import { SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON, hasSessionGoalConditionMutationV1, sessionGoalMutationHasNativeField, SessionGoalControlFailureV1Schema, type SessionGoalSetRequestV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { admitSessionGoalEditV1, type CommittedSessionGoalEditV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { readActionErrorCodeV1, readSessionGoalControlDiagnosticDetails } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';
import { z } from 'zod/mini';
import { awaitGoalAcknowledgement } from '@/session/goalControls/awaitGoalAcknowledgement';
import { isGoalAcceptedForTurnEnd } from '@/session/goalControls/answerGoalDuringTurn';

import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { SessionStructuredInputAdmissionError } from '@/session/services/admitSessionStructuredInputV1';
import { COMPOSER_SOURCE_REF_PRIVATE_META_FIELD_V1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { ComposerStagedMediaReleaseIntentV1 } from '@happier-dev/protocol/sessions/userMessageRpc';
import { SessionPendingMessageComposerAdmissionPrepareRequestV1Schema, SessionPendingMessageComposerAdmissionPrepareResponseV1Schema, SessionPendingMessageComposerAdmissionAcceptedRequestV1Schema, SessionPendingMessageComposerAdmissionAbandonedRequestV1Schema } from '@happier-dev/protocol/sessions/userMessageRpc';
import { SessionAttachmentsMessageMetaV1Schema } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { SessionConnectedServiceAuthApplyGenerationRequestV1Schema, SessionConnectedServiceAuthApplyGenerationResponseV1Schema, SessionConnectedServiceAuthInvalidateTransportsRequestV1Schema, SessionConnectedServiceAuthReadRuntimeIdentityRequestV1Schema, SessionConnectedServiceAuthReadRuntimeIdentityResponseV1Schema, SessionGoalClearRequestV1Schema, SessionGoalGetRequestV1Schema, SessionGoalSetRequestV1Schema, SessionUsageLimitCheckNowRequestV1Schema, SessionUsageLimitConsumeResetCreditRequestV1Schema, SessionSkillCatalogListRequestV1Schema, SessionUsageLimitWaitResumeCancelRequestV1Schema, SessionUsageLimitWaitResumeEnableRequestV1Schema, SessionVendorPluginCatalogListRequestV1Schema, SessionWorkStateGetRequestV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { SessionPendingQueueWakeCapabilityRequestV1Schema, SessionPendingQueueWakeRequestV1Schema } from '@happier-dev/protocol/sessions/pending/sessionPendingQueueWakeV1';
import { SessionTerminalComposerClearRequestV1Schema, SessionTerminalComposerClearResultV1Schema, buildUnsupportedSessionTerminalComposerClearResult } from '@happier-dev/protocol/sessions/control/terminalComposerClearV1';
import { SessionPendingInputInterruptAndRunRequestV1Schema, SessionPendingInputInterruptAndRunResultV1Schema, buildUnsupportedSessionPendingInputInterruptAndRunResult } from '@happier-dev/protocol/sessions/control/pendingInputInterruptAndRunV1';
import { SessionInputCancelExactTurnRequestV1Schema, SessionInputCancelExactTurnResultV1Schema, buildUnsupportedSessionInputCancelExactTurnResultV1 } from '@happier-dev/protocol/sessions/control/exactTurnCancellationV1';
import type { SessionUsageLimitRecoveryResumePromptModeV1, SessionConnectedServiceAuthApplyGenerationRequestV1, SessionConnectedServiceAuthReadRuntimeIdentityRequestV1, ComposerContentHandleV1, SessionPendingMessageComposerAdmissionAcceptedRequestV1 } from '@happier-dev/protocol';
import { readSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { readSessionWorkStateV1FromMetadata, type SessionWorkStateItemV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { isSessionGoalCompletionAlreadyAppliedV1, readSessionGoalMutationRefusalV1, readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { isPendingUsageLimitRecoveryStatus, readSessionUsageLimitWaitFromMetadata, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { SessionMediaMessageMetaV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { readAdmittedHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { NativeSubagentControlRequestV1Schema } from '@happier-dev/protocol/sessions/subagents';
import { ManagedSessionHookRequestV1Schema } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SessionCloudTranscriptObservationResultV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import type { Metadata } from '@/api/types';
import type { SessionInputAdmissionSettlement } from '@/api/session/client/transcript/sessionClientTranscriptApi';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { admitGoalMutationWithReviews, finishesGoalForAgent, type ReadGoalReviewRound } from '@/session/goalControls/goalReviewCompletion';
import type { ScopedRuntimeAuthUsageLimitWaitControlRequest } from '@/daemon/controlClient';
import { hasSameUsageLimitRecoveryIdentity } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import type { ComposerAttachmentDispatchResolver } from '@/agent/runtime/runPermissionModePromptLoop';
import type { StructuredInputCatalogReaders, StructuredInputComposerReferenceResolver } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import type { AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';
import { configuration } from '@/configuration';
import { SkillCatalogItemV1Schema } from '@happier-dev/protocol/runtime/catalog/skills';
import { resolveHappierSkillIdentity } from '@/prompts/skills/runtime/resolveHappierSkillIdentity';
import { isTemporaryThrottleRecoveryFingerprint, readRuntimeAuthUsageLimitRecoveryAttemptId, readUsageLimitWaitCancellationAddress, routeRuntimeAuthUsageLimitRecoveryCheckNow, type CheckRuntimeAuthUsageLimitRecovery, type ForwardUsageLimitWaitToDaemon, type ReadCurrentUsageLimitRecoveryIssue, type UsageLimitWaitCancellationAddress } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';
import { admitNativeUsageLimitResetCreditIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import {
  resolveUsageLimitRecoveryEnabled,
  usageLimitRecoveryDisabledResult,
} from '@/features/usageLimitRecoveryFeatureGate';
import {
  buildUsageLimitRecoveryOperationError,
  buildUsageLimitRecoveryOperationSuccess,
  normalizeUsageLimitRecoveryOperationResult,
} from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult';

export type SessionRuntimeControls = {
  readAgentControlCatalog?: () => SessionAgentControlCatalogReadResponseV1;
  manageSessionHooks?: ReturnType<typeof import('@/session/actions/externalSessions/pluginSessionHookManagementHost').createManagedSessionHookControl>;
  controlNativeSubagent?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionRuntime['controlNativeSubagent'];
  openAgentTerminalPresentation?: import('@/agent/runtime/session/loop/terminalRemoteModeRuntime').HostSessionTerminalRemoteModeLoop['openAgentTerminalPresentation'];
  readExecutionRunRolePolicy?: (request: import('@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc').SessionExecutionRunRolePolicyRequestV1) =>
    import('@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc').SessionGoalRolePolicyDecisionV1;
  /** Actual admitted Agent and transport selected by the current Session runtime. */
  readToolNormalizationSource?: () => import('@happier-dev/protocol/tools/v2/meta').ToolNormalizationSourceV3 | null;
  /** Same host-captured Account/Agent reader used by the current native runtime.
   * It is withdrawn with these controls, not reconstructed by child Runs. */
  resolveAccountSettingsSnapshot?: import('@/settings/accountSettings/activeAccountSettingsSnapshot').AccountSettingsSnapshotResolver;
  /** The isolated Session's installed payload also supplies its child Runs' MCP relay. */
  managedHappierBinaryPath?: string;
  /** The incumbent host permission owner; Session-owned Runs retain its live callbacks. */
  readPermissionHandler?: () => import('@/agent/acp/permissions/acpPermissionHandler').AcpPermissionHandler | null;
  /** Safe identities from this generation's applied model and auth owners. */
  readAppliedChildSelection?: import('@/agent/runtime/bridges/executionRun/runtime/openInputs').ExecutionRunAppliedParentSelectionReader;
  /** Current prepared coding policy, projected by the Session prompt-plan owner. */
  readCodingPromptBehavior?: () => import('@happier-dev/protocol').CodingPromptBehaviorV1 | null;
  /** Host-owned effective configuration, not caller metadata or provider guesses. */
  readEffectiveInputConfiguration?: () => Readonly<{
    modelSelection: import('@happier-dev/protocol/providers/selection/v2').SessionModelRef | null;
    permissionMode: import('@happier-dev/protocol').SessionPermissionMode;
  }>;
  /** FIN's coordinator withdraws only an exact prepared workflow step at its Session queue owner. */
  withdrawWorkflowStepInput?: (input: Readonly<{ localInputId: string }>) =>
    'withdrawn' | 'dispatched' | Promise<'withdrawn' | 'dispatched'>;
  /** Current-generation Composer reference resolver, scoped by the owning Session runtime. */
  resolveComposerReference?: StructuredInputComposerReferenceResolver['resolve'];
  readReferenceAction?: StructuredInputCatalogReaders['readReferenceAction'];
  /** Present only in a protected Session, where the daemon reads its requester's Widgets. */
  readWidgetMentions?: StructuredInputCatalogReaders['readWidgetMentions'];
  /** Current-generation Composer attachment resolver, scoped by the owning Session runtime. */
  resolveComposerAttachmentForDispatch?: ComposerAttachmentDispatchResolver;
  managedProviderRunServices?: import('@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient').RunnerManagedProviderRunServices;
  prepareRunTeamCredentialProviderBinding?: (request: Readonly<{
    runId: string;
    /** The Run's own Agent, which need not be its parent Session's. */
    agentId: string;
    resourceId: string;
    modelId: string;
    /** Present only for an explicit Run selection; omission preserves parent inheritance. */
    selection?: import('@happier-dev/protocol').TeamCredentialProviderModelSelectionV1;
  }>) => Promise<Readonly<{
    providerBinding: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionProviderBinding;
    environmentOverlay: import('@happier-dev/protocol').SessionEnvOverlayV1;
    additionalRedactionValues: readonly string[];
    cleanup(): void | Promise<void>;
  }> | null>;
  refreshGoal?: () => unknown;
  observeCloudTranscript?: (signal?: AbortSignal) => Promise<SessionCloudTranscriptObservationResultV1>;
  setGoal?: (
    objective: string | undefined,
    options?: import('@happier-dev/agent-session-host/nativeSessionOperationTypes').NativeSessionGoalOptions,
  ) => unknown;
  prepareNativeGoalOwner?: (signal: AbortSignal) => Promise<void>;
  clearGoal?: (
    options?: Pick<import('@happier-dev/agent-session-host/nativeSessionOperationTypes').NativeSessionGoalOptions, 'onWaitsForTurn' | 'keepsFinishedGoal'>,
  ) => unknown;
  listVendorPlugins?: (options?: Readonly<{ cwd?: string }>) => Promise<unknown>;
  listSkills?: (options?: Readonly<{ cwd?: string }>) => Promise<unknown>;
  /** Current acknowledged delivery, read at catalog demand rather than captured at launch. */
  readSkillDelivery?: () => AgentSessionSkillDelivery | undefined;
  startInlineReview?: (input: unknown) => Promise<unknown> | unknown;
  invalidateConnectedServiceAuthTransports?: () => Promise<unknown> | unknown;
  applyConnectedServiceAuthGeneration?: (
    request: Readonly<SessionConnectedServiceAuthApplyGenerationRequestV1>,
  ) => Promise<unknown> | unknown;
  readConnectedServiceRuntimeIdentity?: (
    request: Readonly<SessionConnectedServiceAuthReadRuntimeIdentityRequestV1>,
  ) => Promise<unknown> | unknown;
  wakePendingMaterialization?: () => void;
  enableUsageLimitWaitResume?: (request: Readonly<{
    sessionId: string;
    issueFingerprint?: string;
    resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  }>) => Promise<unknown> | unknown;
  cancelUsageLimitWaitResume?: (request: UsageLimitWaitCancellationAddress) => Promise<unknown> | unknown;
  checkUsageLimitRecoveryNow?: (request: Readonly<{
    sessionId: string;
    agentId?: string;
    resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  }>) => Promise<unknown> | unknown;
  consumeUsageLimitResetCredit?: (request: Readonly<{
    sessionId: string;
    agentId?: string;
    issueFingerprint?: string;
    resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
  }>) => Promise<unknown> | unknown;
  clearTerminalComposer?: (request: Readonly<{
    sessionId: string;
    expectedStateAtMs?: number;
  }>) => Promise<unknown> | unknown;
  interruptPendingInputAndRun?: (request: Readonly<{
    sessionId: string;
    localId: string;
    expectedStateAtMs?: number;
  }>) => Promise<unknown> | unknown;
  /** Exact active-turn input correlation projected by the incumbent Session runtime. */
  readActiveTurnInputId?: () => string | null;
  hasOtherActiveTurnInputs?: () => boolean;
  /** Exact-current Stop withdraws foreground requests; default cancellation preserves questions. */
  cancelActiveTurn?: (options?: Readonly<{ intent: 'stop'; stoppedByPerson?: boolean }>) => Promise<void> | void;
  handleUserMessage?: (
    request: Readonly<{
      text: string;
      localId?: string;
      meta: Record<string, unknown>;
    }>,
  ) => Promise<Readonly<{ handled: false }> | Readonly<{ handled: true; result: unknown }>>
    | Readonly<{ handled: false }>
    | Readonly<{ handled: true; result: unknown }>;
  preparePendingMessageComposerAdmission?: (request: Readonly<{
    localId: string;
    text: string;
    meta: Record<string, unknown>;
  }>) => Promise<Readonly<{
    text: string;
    meta: Record<string, unknown>;
    stagedMediaHandles?: readonly ComposerContentHandleV1[];
    stagedMediaReleaseIntents?: readonly ComposerStagedMediaReleaseIntentV1[];
    sessionMediaMetadata?: Readonly<{
      key: 'happier' | 'happierMedia';
      envelope: import('@happier-dev/protocol').SessionMediaMessageMetaV1;
    }>;
    sessionMediaCleanup?: Readonly<{
      workingDirectory: string;
      createdWorkspaceRelativePaths: readonly string[];
    }>;
    settlement?: SessionInputAdmissionSettlement;
  }>>;
  acceptPendingMessageComposerAdmission?: (
    request: SessionPendingMessageComposerAdmissionAcceptedRequestV1,
    settlement?: SessionInputAdmissionSettlement,
  ) => Promise<void> | void;
};

function unsupported(method: string): Readonly<{ ok: false; errorCode: string; error: string }> {
  return {
    ok: false,
    errorCode: 'unsupported_session_runtime_method',
    error: `unsupported_session_runtime_method:${method}`,
  };
}

const workflowStepWithdrawRequestSchema = z.strictObject({
  localInputId: z.string().check(z.minLength(1), z.refine((value) => value.trim().length > 0)),
});

function pendingWakeUnavailable() {
  return { ok: false as const, error: 'pending_materialization_wake_unavailable' as const, errorCode: 'runtime_upgrade_required' as const };
}

function invalidInput(): Readonly<{ ok: false; errorCode: string; error: string }> {
  return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
}

function malformedRuntimeControlResult(): Readonly<{ ok: false; errorCode: string; error: string }> {
  return {
    ok: false,
    errorCode: 'malformed_runtime_control_result',
    error: 'malformed_runtime_control_result',
  };
}

function readWorkState(getSessionMetadata?: (() => Metadata | null) | null) {
  return readSessionWorkStateV1FromMetadata(getSessionMetadata?.());
}

function readRuntimeControlErrorResult(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record.ok !== false || typeof record.error !== 'string') return null;
  const failure = SessionGoalControlFailureV1Schema.safeParse(record.goalControlFailure);
  const details = readSessionGoalControlDiagnosticDetails(record.details);
  return {
    ok: false as const,
    error: record.error,
    errorCode: typeof record.errorCode === 'string' ? record.errorCode : 'runtime_control_failed',
    ...(details ? { details } : {}),
    ...(failure.success ? { goalControlFailure: failure.data } : {}),
  };
}

/** The Agent reads this too: a Goal accepted during a turn isn't in the work state yet. */
function goalAnswer(outcome: unknown, workState: ReturnType<typeof readWorkState>) {
  return isGoalAcceptedForTurnEnd(outcome)
    ? { workState, appliesAfterTurn: true as const, message: 'Accepted. It takes effect when the running turn ends.' }
    : { workState };
}

function readCurrentGoalObjective(getSessionMetadata?: (() => Metadata | null) | null): string | null {
  const goal = readSessionWorkStatePrimaryGoalV1(readWorkState(getSessionMetadata));
  const title = goal?.title.trim();
  return title ? title : null;
}

function readCatalogRuntimeOptions(rawCwd: string | undefined): Readonly<{ cwd?: string }> {
  const cwd = readWorkspacePathSpellingV1(rawCwd);
  return cwd ? { cwd } : {};
}

function readUsageLimitWaitResumeEnableRequest(raw: unknown): Readonly<{
  sessionId: string;
  issueFingerprint?: string;
  resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
}> | null {
  const parsed = SessionUsageLimitWaitResumeEnableRequestV1Schema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    sessionId: parsed.data.sessionId,
    ...(typeof parsed.data.issueFingerprint === 'string' ? { issueFingerprint: parsed.data.issueFingerprint } : {}),
    ...(parsed.data.resumePromptMode ? { resumePromptMode: parsed.data.resumePromptMode } : {}),
  };
}

export function registerSessionControlHandlers(
  rpc: RpcHandlerRegistrar,
  opts: Readonly<{
    sessionId?: string;
    getSessionMetadata?: (() => Metadata | null) | null;
    goalConditionWriter?: Pick<ApiSessionClient, 'canWriteGoalConditions' | 'canWriteOwnerMetadata' | 'updateGoalConditions'>;
    /** Reads a Review round for the caller of this request. Without it a Review condition stays open. */
    readGoalReviewRound?: (round: Parameters<ReadGoalReviewRound>[0], context: RpcHandlerContext) => ReturnType<ReadGoalReviewRound>;
    sessionRuntimeControls?: SessionRuntimeControls | null;
    waitForSessionRuntimeControls?: (signal?: AbortSignal) => Promise<boolean>;
    isUsageLimitRecoveryEnabled?: (() => Promise<boolean> | boolean) | null;
    checkRuntimeAuthUsageLimitRecovery?: CheckRuntimeAuthUsageLimitRecovery | null;
    forwardUsageLimitWaitToDaemon?: ForwardUsageLimitWaitToDaemon | null;
    controlScopedRuntimeAuthUsageLimitWait?: (request: ScopedRuntimeAuthUsageLimitWaitControlRequest, signal?: AbortSignal) => Promise<unknown>;
    readCurrentUsageLimitRecoveryIssue?: ReadCurrentUsageLimitRecoveryIssue | null;
  }>,
): void {
  const controlScopedWait = opts.controlScopedRuntimeAuthUsageLimitWait;
  const readScopedWait = () => {
    const metadata = opts.getSessionMetadata?.();
    if (!metadata || Reflect.has(metadata, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY)) return null;
    const wait = readSessionUsageLimitWaitFromMetadata(metadata);
    const attemptId = wait?.runtimeAuthRecoveryAttemptId;
    return wait && attemptId && isPendingUsageLimitRecoveryStatus(wait.status) ? { wait, attemptId } : null;
  };
  /** A person this Session is shared with can't always reach its computer, so the Session passes a daemon-kept wait on. */
  const settleUsageLimitWait = async (operation: 'enable' | 'cancel', result: unknown, request: Parameters<ForwardUsageLimitWaitToDaemon>[1]) => {
    const own = normalizeUsageLimitRecoveryOperationResult(result, { sessionId: request.sessionId });
    if (own.ok || own.errorCode !== 'unsupported_session_runtime_method' || !opts.forwardUsageLimitWaitToDaemon
      || !readRuntimeAuthUsageLimitRecoveryAttemptId(opts.getSessionMetadata?.() ?? null)) return own;
    return normalizeUsageLimitRecoveryOperationResult(await opts.forwardUsageLimitWaitToDaemon(operation, request), { sessionId: request.sessionId });
  };
  if (opts.sessionId) rpc.registerHandler(SESSION_RPC_METHODS.SESSION_AGENT_CONTROL_CATALOG_READ_V1, async (raw: unknown) => {
    if (!SessionAgentControlCatalogReadRequestV1Schema.safeParse(raw).success) return invalidInput();
    return SessionAgentControlCatalogReadResponseV1Schema.parse(opts.sessionRuntimeControls?.readAgentControlCatalog?.() ?? null);
  });
  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_MANAGED_HOOKS, async (raw: unknown, context) => {
    const parsed = ManagedSessionHookRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    const control = opts.sessionRuntimeControls?.manageSessionHooks;
    return control ? await control(parsed.data, { signal: context?.signal })
      : { ok: false, diagnostic: { code: 'unsupported', retryable: false } };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_NATIVE_SUBAGENT_CONTROL, async (raw: unknown, context) => {
    const parsed = NativeSubagentControlRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    const control = opts.sessionRuntimeControls?.controlNativeSubagent;
    return control ? await control(parsed.data, { signal: context?.signal }) : { status: 'unsupported' };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_WORKFLOW_STEP_WITHDRAW, async (raw: unknown) => {
    const parsed = workflowStepWithdrawRequestSchema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    const withdraw = opts.sessionRuntimeControls?.withdrawWorkflowStepInput;
    if (!withdraw) return unsupported(SESSION_RPC_METHODS.SESSION_WORKFLOW_STEP_WITHDRAW);
    return await withdraw(parsed.data);
  });

  const isUsageLimitRecoveryEnabled = async (): Promise<boolean> => {
    if (typeof opts.isUsageLimitRecoveryEnabled === 'function') {
      return await opts.isUsageLimitRecoveryEnabled();
    }
    return await resolveUsageLimitRecoveryEnabled();
  };

  /**
   * What this process prepared for a waiting message and may still have to take back, by message and exact staged files.
   * The settling request only names the message: its folder and file names decide nothing.
   */
  const preparedComposerSettlements = new Map<string, SessionInputAdmissionSettlement>();
  const preparedComposerKey = (localId: string, handles: readonly ComposerContentHandleV1[]) =>
    JSON.stringify([localId, ...handles.map(handle => handle.id)]);
  const takePreparedComposerSettlement = (request: Readonly<{ localId: string; stagedMediaHandles: readonly ComposerContentHandleV1[] }>) => {
    const key = preparedComposerKey(request.localId, request.stagedMediaHandles);
    const settlement = preparedComposerSettlements.get(key);
    preparedComposerSettlements.delete(key);
    return settlement;
  };

  rpc.registerHandler(
    SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1,
    async (raw: unknown) => {
      const parsed = SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.safeParse(raw);
      if (!parsed.success) return invalidInput();
      const prepare = opts.sessionRuntimeControls?.preparePendingMessageComposerAdmission;
      if (!prepare) return unsupported(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1);
      try {
        const prepared = await prepare({
          localId: parsed.data.localId,
          text: parsed.data.text,
        meta: {
          [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: parsed.data.structuredInput,
          ...(parsed.data.sourceComposerRef ? {
            [COMPOSER_SOURCE_REF_PRIVATE_META_FIELD_V1]: parsed.data.sourceComposerRef,
          } : {}),
        },
        });
        const admitted = readAdmittedHappierStructuredInputV1FromMeta(prepared.meta);
        if (admitted.status !== 'admitted') {
          return { ok: false, error: 'composer_attachment_admission_invalid', errorCode: 'composer_attachment_admission_invalid' };
        }
        const explicitMediaMetadata = prepared.sessionMediaMetadata
          ? SessionMediaMessageMetaV1Schema.safeParse(prepared.sessionMediaMetadata.envelope)
          : null;
        const mediaMetadata = explicitMediaMetadata?.success
          ? {
              key: prepared.sessionMediaMetadata!.key,
              envelope: explicitMediaMetadata.data,
            }
          : Object.entries(prepared.meta)
              .filter(([key]) => key === 'happier' || key === 'happierMedia')
              .map(([key, value]) => {
                const envelope = SessionMediaMessageMetaV1Schema.safeParse(value);
                return envelope.success
                  ? { key: key as 'happier' | 'happierMedia', envelope: envelope.data }
                  : null;
              })
              .find((value): value is Readonly<{
                key: 'happier' | 'happierMedia';
                envelope: import('@happier-dev/protocol').SessionMediaMessageMetaV1;
              }> => value !== null);
        if ((prepared.stagedMediaHandles?.length ?? 0) > 0 && !mediaMetadata) {
          return {
            ok: false,
            error: 'composer_media_metadata_missing',
            errorCode: 'composer_media_metadata_missing',
          };
        }
        const sessionAttachmentMetadata = (['happier', 'happierAttachments'] as const).flatMap(key => {
          const envelope = SessionAttachmentsMessageMetaV1Schema.safeParse(prepared.meta[key]);
          return envelope.success ? [{ key, envelope: envelope.data }] : [];
        })[0];
        const response = SessionPendingMessageComposerAdmissionPrepareResponseV1Schema.parse({
          ok: true,
          text: prepared.text,
          structuredInput: admitted.structuredInput,
          stagedMediaHandles: prepared.stagedMediaHandles ?? [],
          ...(prepared.stagedMediaReleaseIntents ? { stagedMediaReleaseIntents: prepared.stagedMediaReleaseIntents } : {}),
          ...(sessionAttachmentMetadata ? { sessionAttachmentMetadata } : {}),
          ...(mediaMetadata ? { sessionMediaMetadata: mediaMetadata } : {}),
          ...(prepared.sessionMediaCleanup ? { sessionMediaCleanup: prepared.sessionMediaCleanup } : {}),
        });
        if (prepared.settlement) {
          preparedComposerSettlements.set(preparedComposerKey(parsed.data.localId, prepared.stagedMediaHandles ?? []), prepared.settlement);
        }
        return response;
      } catch (error) {
        if (error instanceof SessionStructuredInputAdmissionError && error.code === 'session_attachment_upload_checkpoint_stale') {
          return { ok: false, error: error.code, errorCode: error.code };
        }
        const message = error instanceof Error ? error.message : 'composer_attachment_admission_failed';
        return { ok: false, error: message, errorCode: 'composer_attachment_admission_failed' };
      }
    },
  );

  rpc.registerHandler(
    SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1,
    async (raw: unknown) => {
      const parsed = SessionPendingMessageComposerAdmissionAcceptedRequestV1Schema.safeParse(raw);
      if (!parsed.success) return invalidInput();
      const accept = opts.sessionRuntimeControls?.acceptPendingMessageComposerAdmission;
      if (!accept) return unsupported(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1);
      await accept(parsed.data, takePreparedComposerSettlement(parsed.data));
      return { ok: true };
    },
  );

  rpc.registerHandler(
    SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1,
    async (raw: unknown) => {
      const parsed = SessionPendingMessageComposerAdmissionAbandonedRequestV1Schema.safeParse(raw);
      if (!parsed.success) return invalidInput();
      await takePreparedComposerSettlement(parsed.data)?.onDefinitiveAdmissionFailure();
      return { ok: true };
    },
  );

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_WORK_STATE_GET, async (raw: unknown) => {
    const parsed = SessionWorkStateGetRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    const metadata = opts.getSessionMetadata?.();
    const title = readSessionTitleInMetadata(metadata);
    return { workState: readSessionWorkStateV1FromMetadata(metadata), sessionTitle: title === opts.sessionId ? null : title };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1, async (raw: unknown, context) => {
    if (!z.strictObject({}).safeParse(raw).success) return invalidInput();
    const unavailable = { status: 'unavailable', code: 'target_unavailable' } as const;
    if (!opts.sessionRuntimeControls?.observeCloudTranscript) {
      const ready = await opts.waitForSessionRuntimeControls?.(context?.signal);
      if (ready === false || context?.signal.aborted) return unavailable;
    }
    return await opts.sessionRuntimeControls?.observeCloudTranscript?.(context?.signal) ?? unavailable;
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_GOAL_GET, async (raw: unknown, context) => {
    const parsed = SessionGoalGetRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    const readsRolePolicy = parsed.data.capabilitiesOnly === true && parsed.data.rolePolicy !== undefined;
    if (!readsRolePolicy && typeof opts.sessionRuntimeControls?.refreshGoal !== 'function') {
      const ready = await opts.waitForSessionRuntimeControls?.(context?.signal);
      context?.signal.throwIfAborted();
      if (ready === false) return unsupported(SESSION_RPC_METHODS.SESSION_GOAL_GET);
    }
    if (parsed.data.capabilitiesOnly === true) {
      // The opened runtime exposes these controls only after its native
      // direct-goal facet and per-open support signal agree. Inactive adapters
      // never register on this live Session RPC path.
      const nativeGoalOwner = typeof opts.sessionRuntimeControls?.refreshGoal === 'function'
        && typeof opts.sessionRuntimeControls?.setGoal === 'function'
        && typeof opts.sessionRuntimeControls?.clearGoal === 'function';
      return { workState: readWorkState(opts.getSessionMetadata), nativeGoalOwner,
        ...(parsed.data.rolePolicy ? { rolePolicy: opts.sessionRuntimeControls?.readExecutionRunRolePolicy?.(parsed.data.rolePolicy)
          ?? { status: 'undecidable' as const } } : {}) };
    }
    if (typeof opts.sessionRuntimeControls?.refreshGoal !== 'function') {
      return unsupported(SESSION_RPC_METHODS.SESSION_GOAL_GET);
    }
    const result = readRuntimeControlErrorResult(await awaitGoalAcknowledgement(
      () => opts.sessionRuntimeControls!.refreshGoal!(), context?.signal));
    if (result) return result;
    return { workState: readWorkState(opts.getSessionMetadata) };
  });

  const writeGoalConditions = async (request: SessionGoalConditionFieldsWriteV1, signal?: AbortSignal) => {
    const answer = await opts.goalConditionWriter?.updateGoalConditions(request, signal);
    if (!answer) return unsupported(SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS);
    if (answer.ok === false && typeof answer.errorCode === 'string') return { ...answer, error: answer.errorCode };
    return answer;
  };

  /**
   * A finished Goal also ends the Agent's own Goal, or the Agent would keep working on it. Happier's
   * finished Goal is saved already, so what goes wrong here is told beside it and never undoes it.
   */
  const endFinishedNativeGoal = async (goal: SessionWorkStateItemV1, signal?: AbortSignal, presentPerson = false): Promise<string | null> => {
    if (goal.origin !== 'vendor' || goal.providerStatus === 'complete') return null;
    try {
      const controls = opts.sessionRuntimeControls;
      if (!controls?.clearGoal) return 'native_goal_control_unavailable';
      // A person ends the attachment too. A finishing Workflow detaches its own trigger.
      if (presentPerson && signal) await controls.prepareNativeGoalOwner?.(signal);
      return readRuntimeControlErrorResult(await awaitGoalAcknowledgement(() => controls.clearGoal!({ keepsFinishedGoal: goal }), signal))?.errorCode ?? null;
    } catch (error) {
      return readActionErrorCodeV1(error) ?? 'runtime_control_failed';
    }
  };

  const tellAgentGoalFinished = async <T extends object>(goal: SessionWorkStateItemV1, answer: T, signal?: AbortSignal, presentPerson = false) => {
    const agentGoalFailure = await endFinishedNativeGoal(goal, signal, presentPerson);
    return agentGoalFailure === null ? answer : { ...answer, agentGoalFailure,
      message: `The Goal is finished. Its Agent couldn't be told (${agentGoalFailure}) and may keep working on it.` };
  };

  for (const method of [SESSION_RPC_METHODS.SESSION_GOAL_SET, SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT,
    SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS]) {
    rpc.registerHandler(method, async (raw: unknown, context) => {
      const parsed = SessionGoalSetRequestV1Schema.safeParse(raw);
      if (!parsed.success) return invalidInput();
      const writesConditions = hasSessionGoalConditionMutationV1(parsed.data);
      if (writesConditions !== (method === SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS)) return invalidInput();
      if (writesConditions && !opts.goalConditionWriter?.canWriteGoalConditions()) return unsupported(method);
      const { conditions, conditionAnswer, conditionChangeReason, expectedRevision } = parsed.data;
      if (conditionAnswer) {
        if (context?.callerAuthority !== 'present_user' || !context.actingAccountId || context.sessionActionOrigin) {
          return { ok: false, errorCode: SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON,
            error: SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON };
        }
        const goal = readSessionWorkStatePrimaryGoalV1(readWorkState(opts.getSessionMetadata));
        const answer = await writeGoalConditions({ conditionAnswer: { ...conditionAnswer, accountId: context.actingAccountId,
          answeredAt: Date.now() } }, context.signal);
        // The last yes reaches the Goal like Finish does.
        return goal && goal.status !== 'complete' && 'workState' in answer
          && readSessionWorkStatePrimaryGoalV1(answer.workState)?.status === 'complete'
          ? await tellAgentGoalFinished(goal, answer, context.signal, true) : answer;
      }
      const workState = conditions === undefined ? null : readWorkState(opts.getSessionMetadata);
      const goalEdit = admitSessionGoalEditV1(workState, parsed.data);
      const owner = !context || context.verifiedLocalPeer === true
        || context.authorization?.kind === 'session.write' && context.authorization.authority === 'sessionOwner';
      const ownerSource = owner ? 'none' : readGoalConditionOwnerSourceChangeV1(
        readSessionWorkStatePrimaryGoalV1(workState)?.conditions, conditions,
      );
      if (ownerSource === 'introduced') return ACCOUNT_CHANGE_REFUSAL_V1;
      if (writesConditions && !sessionGoalMutationHasNativeField(parsed.data)) {
        return await writeGoalConditions({ conditions, conditionChangeReason,
          expectedRevision: ownerSource === 'retained' ? goalEdit?.expectedRevision : expectedRevision }, context?.signal);
      }
      // A compound native edit settles in the owner metadata write for its provider acknowledgement.
      if (writesConditions && !opts.goalConditionWriter?.canWriteOwnerMetadata()) return unsupported(method);
      if (method === SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT && expectedRevision === undefined) return invalidInput();
      const presentPerson = context?.callerAuthority === 'present_user' && !context.sessionActionOrigin;
      const checkCurrentGoal = () => readSessionGoalMutationRefusalV1(
        readWorkState(opts.getSessionMetadata), expectedRevision, parsed.data, presentPerson,
      );
      const completionWorkState = parsed.data.status === 'complete' ? readWorkState(opts.getSessionMetadata) : null;
      const goal = readSessionWorkStatePrimaryGoalV1(completionWorkState);
      const finishGoal = async (goal: SessionWorkStateItemV1, reviewIds?: readonly string[]) => {
        if (parsed.data.tokenBudget !== undefined && parsed.data.tokenBudget !== goal.tokenBudget) return invalidInput();
        if (!opts.goalConditionWriter?.canWriteGoalConditions()) return unsupported(method);
        const answer = await opts.goalConditionWriter.updateGoalConditions({
          ...(reviewIds ? { metReviewConditionIds: [...reviewIds] } : { completeByPerson: true as const }), expectedRevision: goal.revision ?? null,
        }, context?.signal);
        if (!answer) return unsupported(method);
        if (answer.ok === false) return { ...answer, error: answer.errorCode };
        return await tellAgentGoalFinished(goal, answer, context?.signal, presentPerson);
      };
      if (parsed.data.status === 'complete') {
        const readRound = opts.readGoalReviewRound;
        const { refusal, metReviewConditionIds } = await admitGoalMutationWithReviews(completionWorkState, parsed.data, {
          expectedRevision, presentPerson,
          ...(readRound && context && opts.goalConditionWriter?.canWriteGoalConditions()
            ? { readRound: round => readRound(round, context) } : {}),
        });
        if (refusal) return refusal;
        context?.signal.throwIfAborted();
        if (isSessionGoalCompletionAlreadyAppliedV1(goal, parsed.data)) return goalAnswer(undefined, completionWorkState);
        if (goal && (metReviewConditionIds || presentPerson && (goal.conditions?.length || opts.goalConditionWriter?.canWriteGoalConditions()))) {
          return await finishGoal(goal, metReviewConditionIds);
        }
      }
      if (typeof opts.sessionRuntimeControls?.setGoal !== 'function') {
        const ready = await opts.waitForSessionRuntimeControls?.(context?.signal);
        context?.signal.throwIfAborted();
        if (ready === false) return unsupported(method);
      }
      if (typeof opts.sessionRuntimeControls?.setGoal !== 'function') {
        return unsupported(method);
      }
      const origin = context?.sessionActionOrigin;
      const setterAccountId = origin ? origin.actionRequestAttributionV1?.requester?.accountId : context?.actingAccountId;
      const objective = expectedRevision === undefined
        ? parsed.data.objective ?? readCurrentGoalObjective(opts.getSessionMetadata) ?? undefined
        : parsed.data.objective;
      const completion: { committed?: CommittedSessionGoalEditV1 } = {};
      const outcome = await awaitGoalAcknowledgement(() => opts.sessionRuntimeControls!.setGoal!(objective, {
        ...(goalEdit ? { goalEdit: {
          edit: goalEdit,
          onCommitted: result => { completion.committed ??= result; },
          readCommitted: () => completion.committed,
        } } : {}),
        ...(expectedRevision === undefined ? {} : {
          checkCurrentGoal,
          ...(origin?.caller.kind === 'session' && origin.sourceTurnId ? { callingTurn: {
            sessionId: origin.caller.sessionId, turnId: origin.sourceTurnId,
          } } : {}),
        }),
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
        ...(setterAccountId ? { setter: {
          accountId: setterAccountId,
          ...(parsed.data.objective === undefined ? {} : { objective: parsed.data.objective }),
        } } : {}),
        ...(Object.prototype.hasOwnProperty.call(parsed.data, 'tokenBudget')
          ? { tokenBudget: parsed.data.tokenBudget ?? null }
          : {}),
      }), context?.signal);
      const committed = completion.committed;
      if (committed) {
        return committed.ok
          ? { workState: committed.workState }
          : { ok: false, errorCode: committed.errorCode, error: committed.errorCode };
      }
      if (goal && finishesGoalForAgent(goal, parsed.data, outcome)) return await finishGoal(goal, []);
      const failure = readRuntimeControlErrorResult(outcome);
      if (failure) return failure;
      const pendingNativeEffect = outcome && typeof outcome === 'object' && 'status' in outcome
        && (outcome.status === 'pending' || outcome.status === 'scheduledForResume');
      if ((writesConditions && !isGoalAcceptedForTurnEnd(outcome)) || (expectedRevision !== undefined && pendingNativeEffect)) {
        return { ok: false, errorCode: 'session_goal_completion_unconfirmed', error: 'session_goal_completion_unconfirmed' };
      }
      return goalAnswer(outcome, readWorkState(opts.getSessionMetadata));
    });
  }

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_GOAL_CLEAR, async (raw: unknown, context) => {
    const parsed = SessionGoalClearRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.clearGoal !== 'function') {
      const ready = await opts.waitForSessionRuntimeControls?.(context?.signal);
      context?.signal.throwIfAborted();
      if (ready === false) return unsupported(SESSION_RPC_METHODS.SESSION_GOAL_CLEAR);
    }
    if (typeof opts.sessionRuntimeControls?.clearGoal !== 'function') {
      return unsupported(SESSION_RPC_METHODS.SESSION_GOAL_CLEAR);
    }
    const outcome = await awaitGoalAcknowledgement(() => opts.sessionRuntimeControls!.clearGoal!(), context?.signal);
    return readRuntimeControlErrorResult(outcome) ?? goalAnswer(outcome, readWorkState(opts.getSessionMetadata));
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_REVIEW_START_INLINE, async (raw: unknown) => {
    const parsed = ReviewStartInputSchema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.startInlineReview !== 'function') {
      return unsupported(SESSION_RPC_METHODS.SESSION_REVIEW_START_INLINE);
    }
    return await opts.sessionRuntimeControls.startInlineReview(raw);
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS, async (raw: unknown) => {
    const parsed = SessionConnectedServiceAuthInvalidateTransportsRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.invalidateConnectedServiceAuthTransports !== 'function') {
      return unsupported(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS);
    }
    const result = readRuntimeControlErrorResult(
      await opts.sessionRuntimeControls.invalidateConnectedServiceAuthTransports(),
    );
    if (result) return result;
    return { ok: true };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION, async (raw: unknown, context) => {
    const parsed = SessionConnectedServiceAuthApplyGenerationRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (parsed.data.authGeneration.kind === RENEWED_ACCESS_TOKEN_AUTH_GENERATION && context?.verifiedLocalPeer !== true) {
      return unsupported(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION);
    }
    if (typeof opts.sessionRuntimeControls?.applyConnectedServiceAuthGeneration !== 'function') {
      return unsupported(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION);
    }
    const result = SessionConnectedServiceAuthApplyGenerationResponseV1Schema.safeParse(
      await opts.sessionRuntimeControls.applyConnectedServiceAuthGeneration(parsed.data),
    );
    return result.success ? result.data : malformedRuntimeControlResult();
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_READ_RUNTIME_IDENTITY, async (raw: unknown) => {
    const parsed = SessionConnectedServiceAuthReadRuntimeIdentityRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.readConnectedServiceRuntimeIdentity !== 'function') {
      return unsupported(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_READ_RUNTIME_IDENTITY);
    }
    const result = SessionConnectedServiceAuthReadRuntimeIdentityResponseV1Schema.safeParse(
      await opts.sessionRuntimeControls.readConnectedServiceRuntimeIdentity(parsed.data),
    );
    return result.success ? result.data : malformedRuntimeControlResult();
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_MATERIALIZE_NEXT, async (raw: unknown) => {
    void raw;
    return { ok: true as const, didMaterialize: false as const, result: { type: 'deferred' as const, reason: 'runtime_upgrade_required' as const } };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1, async (raw: unknown) => {
    if (!SessionPendingQueueWakeCapabilityRequestV1Schema.safeParse(raw).success) return pendingWakeUnavailable();
    if (typeof opts.sessionRuntimeControls?.wakePendingMaterialization !== 'function') return pendingWakeUnavailable();
    return { ok: true as const, capability: 'pending_queue_wake_v1' as const, protocolVersion: 1 as const, method: SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1 };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1, async (raw: unknown) => {
    const parsed = SessionPendingQueueWakeRequestV1Schema.safeParse(raw);
    if (!parsed.success) return pendingWakeUnavailable();
    if (typeof opts.sessionRuntimeControls?.wakePendingMaterialization !== 'function') return pendingWakeUnavailable();
    opts.sessionRuntimeControls.wakePendingMaterialization();
    return { ok: true as const, result: 'wake_published' as const };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR, async (raw: unknown) => {
    const parsed = SessionTerminalComposerClearRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.clearTerminalComposer !== 'function') {
      return buildUnsupportedSessionTerminalComposerClearResult(
        parsed.data.sessionId,
        SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR,
      );
    }
    const result = SessionTerminalComposerClearResultV1Schema.safeParse(
      await opts.sessionRuntimeControls.clearTerminalComposer({
        sessionId: parsed.data.sessionId,
        ...(parsed.data.expectedStateAtMs !== undefined
          ? { expectedStateAtMs: parsed.data.expectedStateAtMs }
          : {}),
      }),
    );
    if (result.success) return result.data;
    return {
      ...malformedRuntimeControlResult(),
      status: 'clear_failed',
      sessionId: parsed.data.sessionId,
    };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN, async (raw: unknown) => {
    const parsed = SessionPendingInputInterruptAndRunRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.interruptPendingInputAndRun !== 'function') {
      return buildUnsupportedSessionPendingInputInterruptAndRunResult(
        parsed.data.sessionId,
        parsed.data.localId,
        SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN,
      );
    }
    const result = SessionPendingInputInterruptAndRunResultV1Schema.safeParse(
      await opts.sessionRuntimeControls.interruptPendingInputAndRun(parsed.data),
    );
    if (result.success) return result.data;
    return {
      ...malformedRuntimeControlResult(),
      status: 'interrupt_failed',
      sessionId: parsed.data.sessionId,
      localId: parsed.data.localId,
    };
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1, async (raw: unknown, context) => {
    const parsed = SessionInputCancelExactTurnRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    const readActiveTurnInputId = opts.sessionRuntimeControls?.readActiveTurnInputId;
    const cancelActiveTurn = opts.sessionRuntimeControls?.cancelActiveTurn;
    if (typeof readActiveTurnInputId !== 'function' || typeof cancelActiveTurn !== 'function') {
      return buildUnsupportedSessionInputCancelExactTurnResultV1(
        parsed.data.sessionId,
        parsed.data.localId,
        SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1,
      );
    }

    const activeInputId = readActiveTurnInputId();
    if (activeInputId === null) {
      return {
        ok: false,
        status: 'notRunning',
        sessionId: parsed.data.sessionId,
        localId: parsed.data.localId,
      };
    }
    if (activeInputId !== parsed.data.localId
      || (parsed.data.onlyIfUnshared && opts.sessionRuntimeControls?.hasOtherActiveTurnInputs?.())) {
      return {
        ok: false,
        status: 'notCurrent',
        sessionId: parsed.data.sessionId,
        localId: parsed.data.localId,
      };
    }

    try {
      await cancelActiveTurn({ intent: 'stop', stoppedByPerson: context?.callerAuthority === 'present_user' });
      return SessionInputCancelExactTurnResultV1Schema.parse({
        ok: true,
        status: 'cancelled',
        sessionId: parsed.data.sessionId,
        localId: parsed.data.localId,
      });
    } catch (error) {
      return {
        ok: false,
        status: 'cancel_failed',
        sessionId: parsed.data.sessionId,
        localId: parsed.data.localId,
        errorCode: 'session_turn_cancel_failed',
        error: error instanceof Error ? error.message : 'session_turn_cancel_failed',
      };
    }
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, async (raw: unknown) => {
    const request = readUsageLimitWaitResumeEnableRequest(raw);
    if (!request) {
      return buildUsageLimitRecoveryOperationError({
        errorCode: 'invalid_parameters',
        status: 'malformed_response',
      });
    }
    if (!await isUsageLimitRecoveryEnabled()) {
      return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), {
        sessionId: request.sessionId,
      });
    }
    if (typeof opts.sessionRuntimeControls?.enableUsageLimitWaitResume !== 'function') {
      return normalizeUsageLimitRecoveryOperationResult(
        unsupported(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE),
        { sessionId: request.sessionId },
      );
    }
    return await settleUsageLimitWait('enable', await opts.sessionRuntimeControls.enableUsageLimitWaitResume(request), request);
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, async (raw: unknown, context) => {
    const parsed = SessionUsageLimitWaitResumeCancelRequestV1Schema.safeParse(raw);
    if (!parsed.success || (opts.sessionId && parsed.data.sessionId !== opts.sessionId)) {
      return buildUsageLimitRecoveryOperationError({
        errorCode: 'invalid_parameters',
        status: 'malformed_response',
      });
    }
    if (!await isUsageLimitRecoveryEnabled()) {
      return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), {
        sessionId: parsed.data.sessionId,
      });
    }
    const request = readUsageLimitWaitCancellationAddress(parsed.data);
    if (!request) {
      return buildUsageLimitRecoveryOperationError({
        errorCode: 'usage_limit_recovery_attempt_identity_required',
        status: 'unsupported',
      });
    }
    const scoped = controlScopedWait && readScopedWait();
    if (controlScopedWait && scoped) {
      if (request.issueFingerprint !== undefined && !hasSameUsageLimitRecoveryIdentity(scoped.wait, request)) {
        return buildUsageLimitRecoveryOperationError({ errorCode: 'session_usage_limit_recovery_control_inactive', status: 'inactive' });
      }
      return normalizeUsageLimitRecoveryOperationResult(await controlScopedWait({
        operation: 'cancel', sessionId: request.sessionId, attemptId: scoped.attemptId,
      }, context?.signal), { sessionId: request.sessionId });
    }
    const currentWait = request.issueFingerprint === undefined
      ? readSessionUsageLimitWaitFromMetadata(opts.getSessionMetadata?.())
      : null;
    if (opts.forwardUsageLimitWaitToDaemon && (currentWait?.runtimeAuthRecoveryAttemptId
      || isTemporaryThrottleRecoveryFingerprint(request.issueFingerprint ?? currentWait?.issueFingerprint))) {
      if (request.sessionId !== opts.sessionId) {
        return buildUsageLimitRecoveryOperationError({ errorCode: 'invalid_parameters', status: 'malformed_response' });
      }
      return normalizeUsageLimitRecoveryOperationResult(await opts.forwardUsageLimitWaitToDaemon('cancel', request), {
        sessionId: opts.sessionId,
      });
    }
    if (typeof opts.sessionRuntimeControls?.cancelUsageLimitWaitResume !== 'function') {
      return normalizeUsageLimitRecoveryOperationResult(
        unsupported(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL),
        { sessionId: request.sessionId },
      );
    }
    return await settleUsageLimitWait('cancel', await opts.sessionRuntimeControls.cancelUsageLimitWaitResume(request), request);
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW, async (raw: unknown, context) => {
    const parsed = SessionUsageLimitCheckNowRequestV1Schema.safeParse(raw);
    if (!parsed.success || (opts.sessionId && parsed.data.sessionId !== opts.sessionId)) {
      return buildUsageLimitRecoveryOperationError({
        errorCode: 'invalid_parameters',
        status: 'malformed_response',
      });
    }
    if (!await isUsageLimitRecoveryEnabled()) {
      return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), {
        sessionId: parsed.data.sessionId,
      });
    }
    // The daemon moves the pool: a runner can only check, and a check must not answer for a switch.
    if (parsed.data.operation === 'switch_account_now') {
      return normalizeUsageLimitRecoveryOperationResult(
        unsupported(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW),
        { sessionId: parsed.data.sessionId },
      );
    }
    const scoped = controlScopedWait && readScopedWait();
    if (controlScopedWait && scoped) {
      const { sessionId, resumePromptMode } = parsed.data;
      return normalizeUsageLimitRecoveryOperationResult(await controlScopedWait({
        operation: 'check', sessionId, attemptId: scoped.attemptId, resumePromptMode,
      }, context?.signal), { sessionId });
    }
    const daemonResult = await routeRuntimeAuthUsageLimitRecoveryCheckNow({
      sessionId: parsed.data.sessionId,
      metadata: opts.getSessionMetadata?.() ?? null,
      resumePromptMode: parsed.data.resumePromptMode,
      checkRuntimeAuthUsageLimitRecovery: opts.checkRuntimeAuthUsageLimitRecovery,
      readCurrentUsageLimitRecoveryIssue: opts.readCurrentUsageLimitRecoveryIssue,
    });
    if (daemonResult) return daemonResult;
    if (typeof opts.sessionRuntimeControls?.checkUsageLimitRecoveryNow !== 'function') {
      return normalizeUsageLimitRecoveryOperationResult(
        unsupported(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW),
        { sessionId: parsed.data.sessionId },
      );
    }
    return normalizeUsageLimitRecoveryOperationResult(await opts.sessionRuntimeControls.checkUsageLimitRecoveryNow({
      sessionId: parsed.data.sessionId,
      ...(parsed.data.agentId ? { agentId: parsed.data.agentId } : {}),
      ...(parsed.data.resumePromptMode ? { resumePromptMode: parsed.data.resumePromptMode } : {}),
    }), { sessionId: parsed.data.sessionId });
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT, async (raw: unknown) => {
    const parsed = SessionUsageLimitConsumeResetCreditRequestV1Schema.safeParse(raw);
    if (!parsed.success || parsed.data.sessionId !== opts.sessionId) {
      return buildUsageLimitRecoveryOperationError({
        errorCode: 'invalid_parameters',
        status: 'malformed_response',
      });
    }
    if (!await isUsageLimitRecoveryEnabled()) {
      return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), {
        sessionId: parsed.data.sessionId,
      });
    }
    if (typeof opts.sessionRuntimeControls?.consumeUsageLimitResetCredit !== 'function') {
      return normalizeUsageLimitRecoveryOperationResult(
        unsupported(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT),
        { sessionId: parsed.data.sessionId },
      );
    }
    let issue: Awaited<ReturnType<ReadCurrentUsageLimitRecoveryIssue>> | null;
    try {
      issue = await opts.readCurrentUsageLimitRecoveryIssue?.(parsed.data.sessionId) ?? null;
    } catch {
      return buildUsageLimitRecoveryOperationError({ sessionId: parsed.data.sessionId,
        errorCode: 'session_usage_limit_recovery_control_session_unavailable', status: 'session_unreachable' });
    }
    const admission = admitNativeUsageLimitResetCreditIssue({
      issue, issueFingerprint: parsed.data.issueFingerprint, metadata: opts.getSessionMetadata?.() ?? null,
    });
    if (!admission.ok) {
      return buildUsageLimitRecoveryOperationError({ sessionId: parsed.data.sessionId,
        errorCode: admission.errorCode,
        status: admission.errorCode === 'usage_limit_issue_fingerprint_required' ? 'malformed_response' : 'group_conflict' });
    }
    return normalizeUsageLimitRecoveryOperationResult(await opts.sessionRuntimeControls.consumeUsageLimitResetCredit({
      sessionId: parsed.data.sessionId,
      issueFingerprint: admission.issueFingerprint,
      ...(parsed.data.resumePromptMode ? { resumePromptMode: parsed.data.resumePromptMode } : {}),
    }), { sessionId: parsed.data.sessionId });
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_VENDOR_PLUGIN_CATALOG_LIST, async (raw: unknown) => {
    const parsed = SessionVendorPluginCatalogListRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.listVendorPlugins !== 'function') {
      return { unsupported: true, vendorPlugins: [] };
    }
    return await opts.sessionRuntimeControls.listVendorPlugins(readCatalogRuntimeOptions(parsed.data.cwd));
  });

  rpc.registerHandler(SESSION_RPC_METHODS.SESSION_SKILL_CATALOG_LIST, async (raw: unknown) => {
    const parsed = SessionSkillCatalogListRequestV1Schema.safeParse(raw);
    if (!parsed.success) return invalidInput();
    if (typeof opts.sessionRuntimeControls?.listSkills !== 'function') {
      return { unsupported: true, skills: [] };
    }
    const result = await opts.sessionRuntimeControls.listSkills(readCatalogRuntimeOptions(parsed.data.cwd));
    const delivery = opts.sessionRuntimeControls.readSkillDelivery?.();
    if (!delivery || !result || typeof result !== 'object') return result;
    const skills: unknown = Reflect.get(result, 'skills');
    if (!Array.isArray(skills)) return result;
    return { ...result, skills: skills.map(raw => {
      const item = SkillCatalogItemV1Schema.safeParse(raw);
      if (!item.success) return raw;
      const skillId = resolveHappierSkillIdentity(item.data, delivery, configuration.happyHomeDir);
      if (!skillId) return raw;
      const { idSource: _generatedIdSource, ...catalogItem } = item.data;
      return { ...catalogItem, id: skillId, origin: 'happier' as const, projectionRef: skillId };
    }) };
  });
}
