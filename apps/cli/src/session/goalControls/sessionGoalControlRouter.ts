import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { randomUUID } from 'node:crypto';
import { readSessionWorkStateV1FromMetadata, type SessionWorkStateItemV1, SessionWorkStateV1Schema as SessionStateWorkStateValueSchema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { isSessionGoalCompletionAlreadyAppliedV1, readSessionGoalMutationRefusalV1, readSessionWorkStatePrimaryGoalV1, SESSION_GOAL_REVISION_CONFLICT } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { admitSessionGoalEditV1, completeSessionGoalByPersonV1, completeSessionGoalWithReviewsV1, matchesAdmittedSessionGoalEditV1, writeSessionGoalConditionFieldsV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { type AdmittedSessionGoalEditV1, SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON, hasSessionGoalConditionMutationV1, sessionGoalMutationHasNativeField, SessionGoalSetRequestV1Schema, SessionInitialGoalRequestV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import type { ActionExecutorContext, SessionGoalSetRequestV1 } from '@happier-dev/protocol';
import { readWorkflowGoalReviewSourceV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { resolveInactiveSessionGoalControls } from '@/agent/catalog/sessionControlAdapters';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { StoredCredentials } from '@/persistence';
import {
  resolveMachineControlLocalityProof,
  resolveSessionMachineWorkspacePath,
} from '@/session/machineControlLocality';
import { splitDurableRegisteredSessionStateMetadata } from '@/agent/runtime/registry/pluginMetadataDurability';
import { createRegisteredSessionStateFieldMutation, type DaemonWorkStateFieldMutation, type DaemonWorkStateWriteResult } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { requestInactiveSessionResume } from '@/session/services/requestInactiveSessionResume';
import { logger } from '@/ui/logger';
import { awaitGoalAcknowledgement } from './awaitGoalAcknowledgement';
import { clearDeferredNativeGoal, readDeferredNativeGoal, saveDeferredNativeGoal } from './deferredNativeGoal';
import { admitGoalMutationWithReviews, finishesGoalForAgent, isUnsupportedGoalControlResult, refuseGoalReviewCondition, type ReadGoalReviewRound } from './goalReviewCompletion';
import { happierSessionGoalControlAdapter } from './happierSessionGoalControlAdapter';
import type {
  ResolveSessionGoalControlAdapter,
  SessionGoalControlAdapterParams,
  SessionGoalControlOperation,
  SessionGoalControlTarget,
} from './sessionGoalControlTypes';

type RouteSessionGoalControlParams = Readonly<{
  token: string;
  credentials?: StoredCredentials;
  sessionId: string;
  rawSession: SessionGoalControlTarget;
  metadata: Record<string, unknown> | null;
  currentMachineId: string | null;
  currentMachineHost?: string | null;
  currentMachineHomeDir?: string | null;
  operation: SessionGoalControlOperation;
  request?: SessionGoalSetRequestV1;
  resumeInactiveWithInitialGoal?: boolean;
  signal?: AbortSignal;
  actionRequestId?: string;
  executionAuthority?: ActionExecutorContext['authority'];
  /** Home-stamped person whose Session control the Machine has admitted. */
  conditionAnswerAccountId?: string;
  /** Reads a Review round for the person this call acts for. Without it a Review condition stays open. */
  readReviewRound?: ReadGoalReviewRound;
  /** A running Session, or the computer this call is handed to, hears whose sign-in calls, not that the work is another person's. */
  actsForAnotherPerson?: boolean;
  /** The computer this call is handed to can't see that nobody is named, so such a call is not handed on. */
  actsForNobody?: boolean;
  callMachineGoalRpc?: (input: Readonly<{
    machineId: string;
    operation: SessionGoalControlOperation;
    request?: SessionGoalSetRequestV1;
    resumeInactiveWithInitialGoal: boolean;
  }>) => Promise<unknown>;
  sessionEncryptionMode?: Parameters<typeof requestInactiveSessionResume>[0]['sessionEncryptionMode'];
  machineResumeTransport?: Parameters<typeof requestInactiveSessionResume>[0]['machineRpcTransport'];
  callLiveSessionRpc: () => Promise<unknown>;
  resolveAdapter?: ResolveSessionGoalControlAdapter;
  stageWorkStateMutation?: (mutation: DaemonWorkStateFieldMutation, options?: Readonly<{ signal?: AbortSignal }>) => Promise<DaemonWorkStateWriteResult | void>;
}>;

function stableError(errorCode: string): Readonly<{ ok: false; errorCode: string; error: string }> {
  return { ok: false, errorCode, error: errorCode };
}

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveRawSessionString(rawSession: SessionGoalControlTarget, key: 'path' | 'machineId' | 'host' | 'homeDir'): string | null {
  return readString((rawSession as Partial<Record<typeof key, unknown>>)[key]);
}

function resolveSessionMachineHost(
  metadata: Record<string, unknown>,
  rawSession: SessionGoalControlTarget,
): string | null {
  return readString(metadata.host) ?? resolveRawSessionString(rawSession, 'host');
}

function resolveSessionMachineHomeDir(
  metadata: Record<string, unknown>,
  rawSession: SessionGoalControlTarget,
): string | null {
  return readString(metadata.homeDir) ?? resolveRawSessionString(rawSession, 'homeDir');
}

function resolveAgentId(metadata: Record<string, unknown>): CatalogAgentId | null {
  return resolveAgentIdFromSessionMetadata(metadata);
}

function buildAdapterParams(
  params: RouteSessionGoalControlParams,
  metadata: Record<string, unknown>,
  sessionMachineId: string,
): SessionGoalControlAdapterParams {
  return {
    token: params.token,
    ...(params.credentials ? { credentials: params.credentials } : {}),
    sessionId: params.sessionId,
    rawSession: params.rawSession,
    metadata,
    currentMachineId: params.currentMachineId,
    sessionMachineId,
    ...(params.signal ? { signal: params.signal } : {}),
    cwd: resolveSessionMachineWorkspacePath({
      metadata,
      currentMachineId: params.currentMachineId,
      candidatePath: resolveRawSessionString(params.rawSession, 'path') ?? readString(metadata.path),
    }),
  };
}

function readMetadataResult(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const metadata = (value as { metadata?: unknown }).metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  return metadata as Record<string, unknown>;
}

function shouldFallbackFromLiveSessionGoalRpc(result: unknown, guarded: boolean): boolean {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  const raw = result as Record<string, unknown>;
  const errorCode = typeof raw.errorCode === 'string' ? raw.errorCode : '';
  const error = typeof raw.error === 'string' ? raw.error : '';
  if (guarded) return errorCode === 'unsupported_session_runtime_method';
  // Only definitive missing-method signals admit the declared inactive facet.
  // A transport failure may follow an accepted live effect; invoking another
  // writer would duplicate it. Keep that uncertain result with the caller.
  return errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
    || errorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND
    || errorCode === 'unsupported_session_runtime_method'
    || error === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
    || error === RPC_ERROR_CODES.METHOD_NOT_FOUND
    || error === 'unsupported_session_runtime_method';
}

async function persistAdapterMetadataResult(
  params: RouteSessionGoalControlParams,
  result: unknown,
  goalEdit?: AdmittedSessionGoalEditV1,
): Promise<unknown> {
  const nextMetadata = readMetadataResult(result);
  if (!nextMetadata || !Object.prototype.hasOwnProperty.call(nextMetadata, 'sessionWorkStateV1')) return result;
  if (nextMetadata.sessionWorkStateV1 !== null
    && !SessionStateWorkStateValueSchema.safeParse(nextMetadata.sessionWorkStateV1).success) {
    throw new Error('invalid_daemon_work_state_mutation');
  }
  let mutation: DaemonWorkStateFieldMutation | undefined;
  if (goalEdit && nextMetadata.sessionWorkStateV1 !== null) {
    const field = { fieldId: 'runtime.workState', source: 'daemon', deliveryClass: 'durable_required' } as const;
    mutation = {
      ...createRegisteredSessionStateFieldMutation({ sessionId: params.sessionId, ...field,
        op: { kind: 'set', value: nextMetadata.sessionWorkStateV1, goalEdit } }),
      ...field,
    };
  } else {
    mutation = splitDurableRegisteredSessionStateMetadata({
      sessionId: params.sessionId, current: params.metadata, candidate: nextMetadata, source: 'daemon',
    }).mutations.find((entry): entry is DaemonWorkStateFieldMutation =>
      entry.fieldId === 'runtime.workState' && entry.source === 'daemon' && entry.deliveryClass === 'durable_required');
  }
  if (!mutation) return goalEdit ? stableError('session_goal_completion_unconfirmed') : result;
  if (!params.stageWorkStateMutation) return stableError('session_goal_control_work_state_custody_unavailable');
  const startedAt = performance.now();
  // The native facet may acknowledge an already-admitted effect after caller
  // cancellation. Retain its truthful publication even though that receipt ended.
  const committed = await params.stageWorkStateMutation(mutation, { signal: params.signal?.aborted ? undefined : params.signal });
  logger.debug('[SessionGoal] Work-state settlement', { sessionId: params.sessionId, operation: params.operation,
    durationMs: Math.round(performance.now() - startedAt) });
  if (!goalEdit) return result;
  if (!committed) return stableError('session_goal_completion_unconfirmed');
  return committed.ok ? { ...(result as Record<string, unknown>), ...committed,
    metadata: { ...nextMetadata, sessionWorkStateV1: committed.workState } } : stableError(committed.errorCode);
}

export async function routeSessionGoalControl(params: RouteSessionGoalControlParams): Promise<unknown> {
  return await awaitGoalAcknowledgement(() => executeSessionGoalControl(params), params.signal);
}

async function executeSessionGoalControl(params: RouteSessionGoalControlParams): Promise<unknown> {
  const startedAt = performance.now();
  let phaseStartedAt = startedAt;
  const phase = (name: 'live_rpc' | 'locality' | 'inactive_resume' | 'adapter_resolution' | 'native_control') => {
    const now = performance.now();
    logger.debug('[SessionGoal] Routing phase', { sessionId: params.sessionId, operation: params.operation, phase: name,
      durationMs: Math.round(now - phaseStartedAt), elapsedMs: Math.round(now - startedAt) });
    phaseStartedAt = now;
  };
  params.signal?.throwIfAborted();
  const refuseReviewedCompletion = (detail: string) => {
    if (params.request?.status !== 'complete') return null;
    const goal = readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(params.metadata));
    const reviewed = goal?.status === 'complete' ? undefined
      : goal?.conditions?.find(condition => readWorkflowGoalReviewSourceV1(condition));
    return reviewed ? refuseGoalReviewCondition(reviewed.name, { reason: 'no_access', detail }) : null;
  };
  const refusedForAnotherPerson = params.actsForAnotherPerson ? refuseReviewedCompletion('permission_denied') : null;
  if (refusedForAnotherPerson) return refusedForAnotherPerson;
  if (params.rawSession.active === true) {
    const liveResult = await params.callLiveSessionRpc();
    phase('live_rpc');
    const writesConditions = params.operation === 'set' && params.request !== undefined && hasSessionGoalConditionMutationV1(params.request);
    // The running Session writes its own conditions. A Goal that comes with them still needs Happier's Goal where the
    // Agent keeps none, exactly as the sentence alone does.
    if (writesConditions && params.request && !sessionGoalMutationHasNativeField(params.request)) return liveResult;
    if (!shouldFallbackFromLiveSessionGoalRpc(liveResult, writesConditions
      || (params.operation === 'set' && params.request?.expectedRevision !== undefined))) {
      return liveResult;
    }
  }

  const metadata = params.metadata;
  if (!metadata) {
    return stableError('session_goal_control_metadata_unavailable');
  }

  const currentMachineId = readString(params.currentMachineId);
  if (!currentMachineId) {
    return stableError('session_goal_control_current_machine_unknown');
  }

  const metadataMachineId = readString(metadata.machineId);
  const rawMachineId = resolveRawSessionString(params.rawSession, 'machineId');
  if (metadataMachineId && rawMachineId && metadataMachineId !== rawMachineId) {
    return stableError('session_goal_control_target_machine_mismatch');
  }
  const sessionMachineId = metadataMachineId ?? rawMachineId;
  if (!sessionMachineId) {
    return stableError('session_goal_control_session_machine_unknown');
  }
  const inactiveSession = params.rawSession.active === false ? params.rawSession : null;
  const initialGoal = params.operation === 'set' && params.resumeInactiveWithInitialGoal === true
    && inactiveSession !== null ? SessionInitialGoalRequestV1Schema.safeParse(params.request) : null;
  if (initialGoal && !initialGoal.success) return stableError('invalid_parameters');
  const { callMachineGoalRpc } = params;
  const handOn = callMachineGoalRpc && (async () => (params.actsForNobody ? refuseReviewedCompletion('action_account_scope_changed') : null)
    ?? await callMachineGoalRpc({ machineId: sessionMachineId, operation: params.operation,
      ...(params.request ? { request: params.request } : {}), resumeInactiveWithInitialGoal: initialGoal?.success === true }));
  const locality = await resolveMachineControlLocalityProof({
      sessionMachineId,
      currentMachineId,
      sessionHost: resolveSessionMachineHost(metadata, params.rawSession),
      sessionHomeDir: resolveSessionMachineHomeDir(metadata, params.rawSession),
      currentMachineHost: params.currentMachineHost,
      currentMachineHomeDir: params.currentMachineHomeDir,
      credentials: { token: params.token },
    });
  phase('locality');
  if (!locality) {
    params.signal?.throwIfAborted();
    if (handOn) return await handOn();
    return stableError('session_goal_control_remote_unavailable');
  }

  params.signal?.throwIfAborted();
  if (initialGoal?.success && !params.credentials) return stableError('not_authenticated');

  if (!params.stageWorkStateMutation && handOn) {
    // Same-Machine Action hosts do not own the daemon's durable outbox. Native
    // controls (including Get) may publish refreshed work state, so delegate
    // before opening any inactive facet or accepting its native effect.
    return await handOn();
  }
  const parsed = params.operation === 'set' ? SessionGoalSetRequestV1Schema.safeParse(params.request) : null;
  if (parsed && !parsed.success) return stableError('invalid_parameters');
  const request = parsed?.data;
  if (request && !sessionGoalMutationHasNativeField(request)) {
    if (!inactiveSession) return stableError('unsupported_session_runtime_method');
    if (!params.credentials) return stableError('not_authenticated');
    const { conditionAnswer, ...fields } = request;
    const accountId = params.conditionAnswerAccountId;
    if (conditionAnswer && !accountId) return stableError(SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON);
    const now = Date.now();
    const admitted = { ...fields, ...(conditionAnswer && accountId ? {
      conditionAnswer: { ...conditionAnswer, accountId, answeredAt: now },
    } : {}) };
    let result: ReturnType<typeof writeSessionGoalConditionFieldsV1> | undefined;
    await updateSessionMetadataWithRetry({
      token: params.token, credentials: params.credentials, sessionId: params.sessionId, rawSession: inactiveSession,
      ...(params.signal ? { currentness: { signal: params.signal } } : {}),
      updater: current => {
        result = writeSessionGoalConditionFieldsV1(current, admitted, now);
        return result.ok ? result.metadata : current;
      },
    });
    if (!result) throw new Error('Goal condition updater did not run');
    return result.ok ? { ok: true, workState: result.workState } : stableError(result.errorCode);
  }
  const resume = async (
    session: NonNullable<typeof inactiveSession>, credentials: StoredCredentials,
    resumeMetadata: Record<string, unknown>, waitForReady: boolean,
  ) => {
    const resumed = await requestInactiveSessionResume({ credentials,
      sessionId: params.sessionId, rawSession: session, sessionEncryptionMode: params.sessionEncryptionMode,
      metadata: resumeMetadata,
      requestId: params.actionRequestId ?? randomUUID(), executionAuthority: params.executionAuthority,
      ...(waitForReady ? { waitForReady: true } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.machineResumeTransport ? { machineRpcTransport: params.machineResumeTransport } : {}) });
    phase('inactive_resume');
    return resumed;
  };
  const openedWorkState = readSessionWorkStateV1FromMetadata(metadata);
  const deferred = inactiveSession && readDeferredNativeGoal(openedWorkState);
  const writeDeferred = async (updater: Parameters<typeof updateSessionMetadataWithRetry>[0]['updater']) => {
    if (!inactiveSession || !params.credentials) throw new Error('Stopped Goal metadata custody is unavailable');
    return await updateSessionMetadataWithRetry({
      token: params.token, credentials: params.credentials, sessionId: params.sessionId, rawSession: inactiveSession,
      ...(params.signal ? { currentness: { signal: params.signal } } : {}), updater,
    });
  };
  if (deferred && params.operation === 'get') {
    return { ok: true, nativeGoalOwner: true, workState: openedWorkState };
  }
  if (deferred && params.operation === 'clear') {
    if (!params.credentials) return stableError('not_authenticated');
    const now = Date.now();
    const saved = await writeDeferred(current => clearDeferredNativeGoal(current, now));
    return { ok: true, nativeGoalOwner: true, workState: readSessionWorkStateV1FromMetadata(saved.metadata) };
  }

  const resolveAdapter = params.resolveAdapter ?? resolveInactiveSessionGoalControls;
  const adapter = await resolveAdapter(resolveAgentId(metadata)) ?? happierSessionGoalControlAdapter;
  phase('adapter_resolution');
  params.signal?.throwIfAborted();
  const adapterParams = buildAdapterParams(params, metadata, sessionMachineId);
  let result: unknown;
  if (params.operation === 'get') {
    result = typeof adapter.getGoal === 'function'
      ? await adapter.getGoal(adapterParams)
      : stableError('session_goal_control_unsupported');
    phase('native_control');
    return await persistAdapterMetadataResult(params, result);
  }
  if (params.operation === 'clear') {
    result = typeof adapter.clearGoal === 'function'
      ? await adapter.clearGoal(adapterParams)
      : stableError('session_goal_control_unsupported');
    phase('native_control');
    return await persistAdapterMetadataResult(params, result);
  }
  if (!request) return stableError('invalid_parameters');
  if (typeof adapter.setGoal !== 'function') return stableError('session_goal_control_unsupported');
  const setGoal = adapter.setGoal;
  const goalEdit = admitSessionGoalEditV1(openedWorkState, request);
  const workState = readSessionWorkStateV1FromMetadata(metadata);
  const goal = readSessionWorkStatePrimaryGoalV1(workState);
  const presentPerson = params.executionAuthority === 'present_user';
  const { refusal, metReviewConditionIds } = await admitGoalMutationWithReviews(workState, request, {
    expectedRevision: request.expectedRevision, presentPerson, readRound: params.readReviewRound });
  if (refusal) return refusal;
  params.signal?.throwIfAborted();
  if (isSessionGoalCompletionAlreadyAppliedV1(goal, request)) {
    return { workState, nativeGoalOwner: adapter !== happierSessionGoalControlAdapter };
  }
  // A person can finish any Goal, and Happier keeps that. An Agent that can finish its own is asked first.
  const finishesByPerson = presentPerson && request.status === 'complete';
  const finishGoal = async (goal: SessionWorkStateItemV1, reviewIds = metReviewConditionIds) => {
    if (!params.credentials) return stableError('not_authenticated');
    if (!('id' in params.rawSession)) return stableError('session_goal_control_work_state_custody_unavailable');
    if (request.tokenBudget !== undefined && request.tokenBudget !== goal.tokenBudget) return stableError('invalid_parameters');
    const expectedRevision = goal.revision ?? null;
    const now = Date.now();
    let completion: ReturnType<typeof completeSessionGoalByPersonV1> | undefined;
    const committed = await updateSessionMetadataWithRetry({
      token: params.token, credentials: params.credentials, sessionId: params.sessionId,
      rawSession: params.rawSession,
      ...(params.signal ? { currentness: { signal: params.signal } } : {}),
      updater: current => {
        completion = reviewIds
          ? completeSessionGoalWithReviewsV1(current, expectedRevision, reviewIds, now)
          : completeSessionGoalByPersonV1(current, expectedRevision, now);
        return completion.ok ? completion.metadata : current;
      },
    });
    if (!completion) throw new Error('Goal completion updater did not run');
    if (!completion.ok) return stableError(completion.errorCode);
    return { workState: readSessionWorkStateV1FromMetadata(committed.metadata), nativeGoalOwner: adapter !== happierSessionGoalControlAdapter };
  };
  if ((finishesByPerson || metReviewConditionIds) && goal?.conditions?.length) return await finishGoal(goal);
  if (request.expectedRevision !== undefined) {
    const expectedRevision = request.expectedRevision;
    if (!goalEdit && inactiveSession && adapter === happierSessionGoalControlAdapter && goal?.conditions?.length
      && request.status === 'complete') {
      if (!params.credentials) return stableError('not_authenticated');
      // These objectives only have a metadata effect. Recheck the admitted revision
      // in the writer's compare-and-swap before publishing the complete status.
      await updateSessionMetadataWithRetry({
        token: params.token, credentials: params.credentials, sessionId: params.sessionId, rawSession: inactiveSession,
        ...(params.signal ? { currentness: { signal: params.signal } } : {}),
        updater: async current => {
          const stale = readSessionGoalMutationRefusalV1(readSessionWorkStateV1FromMetadata(current), expectedRevision, request);
          result = stale ? stableError(stale) : await setGoal({ ...adapterParams, metadata: current, request });
          return readMetadataResult(result) ?? current;
        },
      });
      return result;
    }
  }
  result = await adapter.setGoal({
    ...adapterParams,
    request,
  });
  phase('native_control');
  if (goal && finishesByPerson && isUnsupportedGoalControlResult(result)) return await finishGoal(goal);
  if (goal && finishesGoalForAgent(goal, request, result)) return await finishGoal(goal, []);
  const needsLiveGoal = isUnsupportedGoalControlResult(result) && result.errorCode === 'inactive_agent_control_unsupported';
  if (needsLiveGoal && inactiveSession && (!initialGoal || deferred) && request.objective
    && (request.status === undefined || request.status === 'active' || request.status === 'pending')) {
    if (!params.credentials) return stableError('not_authenticated');
    const objective = request.objective;
    const agentId = resolveAgentId(metadata);
    if (!agentId) return result;
    const now = Date.now();
    let saved: ReturnType<typeof saveDeferredNativeGoal> | undefined;
    const updated = await writeDeferred(current => {
      saved = goalEdit && !matchesAdmittedSessionGoalEditV1(readSessionWorkStateV1FromMetadata(current), goalEdit)
        ? { ok: false, errorCode: SESSION_GOAL_REVISION_CONFLICT }
        : saveDeferredNativeGoal(current, { ...request, objective }, agentId, now);
      return saved.ok ? saved.metadata : current;
    });
    if (!saved) throw new Error('Stopped Goal updater did not run');
    if (!saved.ok) return stableError(saved.errorCode);
    const pending = { ok: true, status: 'pending', nativeGoalOwner: true,
      workState: readSessionWorkStateV1FromMetadata(updated.metadata) };
    if (!initialGoal?.success) return pending;
    const resumed = await resume(inactiveSession, params.credentials, updated.metadata, false);
    return resumed.ok ? pending : { ok: false, errorCode: resumed.code, error: resumed.message };
  }
  if (request.expectedRevision !== undefined && result && typeof result === 'object'
    && 'status' in result && (result.status === 'pending' || result.status === 'scheduledForResume')) {
    await persistAdapterMetadataResult(params, result);
    return stableError('session_goal_completion_unconfirmed');
  }
  if (hasSessionGoalConditionMutationV1(request)) {
    if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
      return await persistAdapterMetadataResult(params, result);
    }
    const nativeMetadata = readMetadataResult(result);
    if (!nativeMetadata || !result || typeof result !== 'object'
      || ('status' in result && (result.status === 'pending' || result.status === 'scheduledForResume'))) {
      await persistAdapterMetadataResult(params, result);
      return stableError('session_goal_completion_unconfirmed');
    }
  }
  result = await persistAdapterMetadataResult(params, result, goalEdit);
  if (!initialGoal?.success || !inactiveSession || (!needsLiveGoal && result && typeof result === 'object' && 'ok' in result && result.ok === false)) {
    return result;
  }
  params.signal?.throwIfAborted();
  // Native inactive writers retain their acknowledged Goal before reopening.
  // An inactive facet that cannot write must enter the same live RPC after
  // readiness; neither metadata nor the spawn receipt applies its Goal.
  const resumed = await resume(inactiveSession, params.credentials!, readMetadataResult(result) ?? metadata, needsLiveGoal);
  if (!resumed.ok) return { ok: false, errorCode: resumed.code, error: resumed.message };
  params.signal?.throwIfAborted();
  return needsLiveGoal ? await params.callLiveSessionRpc() : result;
}
