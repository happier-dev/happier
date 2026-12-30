import type { ConnectedServiceSessionAuthSwitchReason } from '../../runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { logger } from '@/ui/logger';
import { hasConnectedServiceAccountApplicationProof, readConnectedServiceAccountApplicationCredentialError } from '../../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';
import type {
  ConnectedServiceCredentialRevisionV1,
  ConnectedServiceId,
  SessionConnectedServiceAuthCurrentGroupTruthV1,
} from '@happier-dev/protocol';
import {
  applyConnectedServiceAuthGroupGenerationToSessions,
  type ApplyAuthGroupGenerationToSessionsResult,
} from '../../sessionAuthSwitch/applyAuthGroupGenerationToSessions';
import type {
  ConnectedServiceAuthGenerationReconciliationDisposition,
  ConnectedServiceAuthGroupCommittedGenerationFact,
  ConnectedServiceGenerationExecutionAuthority,
  ConnectedServiceProviderAdoptedGenerationTarget,
} from '../../sessionAuthSwitch/connectedServiceAuthSwitchOutcome';

type LocalGenerationSession = Readonly<{
  sessionId: string;
  activity: 'live' | 'idle' | 'offline';
  fromProfileId?: string | null;
  applicationOwnerId?: string | null;
  isCurrent?: () => boolean;
}>;

type ConnectedServiceAuthGenerationRecipientApplyReason =
  | 'same_provider_account_exhausted'
  | 'soft_threshold'
  | 'manual';

function resolveGenerationRecipientApplyReason(
  switchReason: ConnectedServiceSessionAuthSwitchReason,
): ConnectedServiceAuthGenerationRecipientApplyReason {
  if (switchReason === 'automatic_runtime_failure') return 'same_provider_account_exhausted';
  if (switchReason === 'pre_turn_group_policy') return 'soft_threshold';
  return 'manual';
}

function isCurrentGenerationSession(session: LocalGenerationSession): boolean {
  return session.isCurrent?.() !== false;
}

type RecipientResult =
  | Readonly<{
    disposition: 'applied_hot' | 'restart_requested' | 'failed' | 'unavailable';
    reconciliationDisposition: ConnectedServiceAuthGenerationReconciliationDisposition;
    errorCode: string | null;
    providerAdoptedTarget?: ConnectedServiceProviderAdoptedGenerationTarget;
  }>
  | Readonly<{
    disposition: 'skipped_unsupported';
    reconciliationDisposition?: undefined;
    errorCode: string;
    providerAdoptedTarget?: undefined;
  }>;

function classifyApplicationRejection(
  application: Readonly<{ status: 'unsupported' | 'unavailable'; errorCode: string }>,
  authority: ConnectedServiceGenerationExecutionAuthority,
): RecipientResult {
  // Passive observation cannot change the provider's declared live application capability.
  if (application.status === 'unsupported' && authority === 'passive_projection') {
    return { disposition: 'skipped_unsupported', errorCode: application.errorCode };
  }
  return { disposition: 'failed', reconciliationDisposition: 'failed', errorCode: application.errorCode };
}

function isRecipientSettled(result: RecipientResult | undefined): boolean {
  return result?.disposition === 'skipped_unsupported' || result?.reconciliationDisposition === 'converged';
}

export type ConnectedServiceAuthGroupGenerationConsumptionResult = Omit<ApplyAuthGroupGenerationToSessionsResult, 'resultsBySessionId'> & Readonly<{
  acknowledgeable: boolean;
  outcome: ConnectedServiceAuthGroupGenerationConsumptionOutcome;
  resultsBySessionId: Readonly<Record<string, RecipientResult>>;
}>;

export type ConnectedServiceAuthGroupGenerationConsumptionOutcome =
  | 'adopted_current'
  | 'settled_for_passive_projection'
  | 'retryable_not_acknowledged'
  | 'superseded_by_newer_truth'
  | 'action_required_restart_required';

/**
 * Pure lower owner for at-least-once server-generation consumption. It deliberately has no quota,
 * candidate-selection or server-commit dependency: by the time this owner runs, group truth is an
 * immutable committed fact. Binding discovery decides membership; every reachable live runner
 * applies now. Offline sessions are outside this consumer and catch up from current server truth
 * when their runtime registers or is explicitly spawned/resumed.
 * Provider adoption proof is evaluated by the apply owner after dispatch, never as a
 * pre-dispatch recipient veto.
 */
export class ConnectedServiceAuthGroupGenerationConsumer {
  constructor(private readonly deps: Readonly<{
    applyCommittedGeneration(input: Readonly<{
      sessionId: string;
      fromProfileId: string | null;
      committedGeneration: ConnectedServiceAuthGroupCommittedGenerationFact;
      switchReason: ConnectedServiceSessionAuthSwitchReason;
      generationApplyReason: ConnectedServiceAuthGenerationRecipientApplyReason;
      executionAuthority: ConnectedServiceGenerationExecutionAuthority;
      applicationOwnerId?: string;
      signal?: AbortSignal;
    }>): Promise<Readonly<{
      reconciliationDisposition: ConnectedServiceAuthGenerationReconciliationDisposition;
      errorCode: string | null;
      authoritativeGeneration?: ConnectedServiceAuthGroupCommittedGenerationFact;
      providerAdoptedTarget?: ConnectedServiceProviderAdoptedGenerationTarget;
      restartRequested?: boolean;
    }>>;
    applySharedGenerationApplication?(input: Readonly<{
      representativeSessionId: string;
      applicationOwnerId: string;
      committedGeneration: ConnectedServiceAuthGroupCommittedGenerationFact;
      switchReason: ConnectedServiceSessionAuthSwitchReason;
      executionAuthority: ConnectedServiceGenerationExecutionAuthority;
      signal?: AbortSignal;
    }>): Promise<Readonly<{
      reconciliationDisposition: ConnectedServiceAuthGenerationReconciliationDisposition;
      errorCode: string | null;
      authoritativeGeneration?: ConnectedServiceAuthGroupCommittedGenerationFact;
      providerAdoptedTarget?: ConnectedServiceProviderAdoptedGenerationTarget;
      restartRequested?: boolean;
    }>>;
    resolveGenerationApplicationScope(input: Readonly<{
      sessionId: string;
      serviceId: ConnectedServiceId;
      applicationOwnerId: string | null;
    }>): Promise<
      | Readonly<{
        status: 'supported';
        scope: 'per_session_runtime' | 'shared_group_auth_surface';
        ownerId: string;
      }>
      | Readonly<{
        status: 'unsupported' | 'unavailable';
        errorCode: string;
      }>
    >;
    verifySharedGenerationApplication(input: Readonly<{
      sessionId: string;
      committedGeneration: ConnectedServiceAuthGroupCommittedGenerationFact;
      applicationOwnerId: string;
    }>): Promise<ConnectedServiceProviderAdoptedGenerationTarget | null>;
    settleExactRecipientApplication?(input: Readonly<{
      sessionId: string;
      providerAdoptedTarget: ConnectedServiceProviderAdoptedGenerationTarget;
    }>): Promise<void>;
    continueAfterExactRecipientApplication?(input: Readonly<{
      sessionId: string;
      providerAdoptedTarget: ConnectedServiceProviderAdoptedGenerationTarget;
    }>): Promise<void>;
    notifyCurrentGroupTruth(input: Readonly<{
      sessionId: string;
      serviceId: ConnectedServiceId;
      applicationOwnerId: string;
      currentTruth: SessionConnectedServiceAuthCurrentGroupTruthV1;
      applicationSettled?: true;
      isCurrent?: () => boolean;
    }>): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; errorCode: string }>>;
  }>) {}

  async consumeUnavailable(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    unavailableReason: 'group_missing' | 'active_profile_missing';
    sessions: readonly LocalGenerationSession[];
    executionAuthority: ConnectedServiceGenerationExecutionAuthority;
    signal?: AbortSignal;
  }>): Promise<ConnectedServiceAuthGroupGenerationConsumptionResult> {
    return await this.consumeCurrentTruth({
      serviceId: input.serviceId,
      currentTruth: {
        kind: 'current_auth_group_unavailable',
        groupId: input.groupId,
        unavailableReason: input.unavailableReason,
      },
      sessions: input.sessions,
      executionAuthority: input.executionAuthority,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  async consumeAvailableCurrentTruth(input: Readonly<{
    serviceId: ConnectedServiceId;
    groupId: string;
    generation: number;
    credentialRevision: ConnectedServiceCredentialRevisionV1;
    sessions: readonly LocalGenerationSession[];
    executionAuthority: ConnectedServiceGenerationExecutionAuthority;
    signal?: AbortSignal;
  }>): Promise<ConnectedServiceAuthGroupGenerationConsumptionResult> {
    return await this.consumeCurrentTruth({
      serviceId: input.serviceId,
      currentTruth: {
        kind: 'current_auth_group_available',
        groupId: input.groupId,
        generation: input.generation,
        credentialRevision: input.credentialRevision,
      },
      sessions: input.sessions,
      executionAuthority: input.executionAuthority,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  private async consumeCurrentTruth(input: Readonly<{
    serviceId: ConnectedServiceId;
    currentTruth: SessionConnectedServiceAuthCurrentGroupTruthV1;
    sessions: readonly LocalGenerationSession[];
    executionAuthority: ConnectedServiceGenerationExecutionAuthority;
    signal?: AbortSignal;
  }>): Promise<ConnectedServiceAuthGroupGenerationConsumptionResult> {
    input.signal?.throwIfAborted();
    const resultsBySessionId: Record<string, RecipientResult> = {};
    for (const session of input.sessions) {
      if (session.activity !== 'live' || !isCurrentGenerationSession(session)) continue;
      input.signal?.throwIfAborted();
      let application: Awaited<ReturnType<typeof this.deps.resolveGenerationApplicationScope>>;
      try {
        application = await this.deps.resolveGenerationApplicationScope({
          sessionId: session.sessionId,
          serviceId: input.serviceId,
          applicationOwnerId: session.applicationOwnerId ?? null,
        });
      } catch {
        application = { status: 'unavailable', errorCode: 'generation_application_scope_unavailable' };
      }
      if (!isCurrentGenerationSession(session)) continue;
      if (application.status !== 'supported') {
        resultsBySessionId[session.sessionId] = classifyApplicationRejection(application, input.executionAuthority);
        continue;
      }
      if (!isCurrentGenerationSession(session)) continue;
      const notification = await this.deps.notifyCurrentGroupTruth({
        sessionId: session.sessionId,
        serviceId: input.serviceId,
        applicationOwnerId: application.ownerId,
        currentTruth: input.currentTruth,
        ...(session.isCurrent ? { isCurrent: session.isCurrent } : {}),
      }).catch(() => ({ ok: false as const, errorCode: 'current_group_truth_notification_failed' }));
      if (!isCurrentGenerationSession(session)) continue;
      resultsBySessionId[session.sessionId] = notification.ok
        ? { disposition: 'applied_hot', reconciliationDisposition: 'converged', errorCode: null }
        : { disposition: 'failed', reconciliationDisposition: 'failed', errorCode: notification.errorCode };
    }
    const recipients = Object.entries(resultsBySessionId);
    const failures = recipients.flatMap(([sessionId, result]) => result.reconciliationDisposition === 'failed'
      ? [{ sessionId, errorCode: result.errorCode }]
      : []);
    const acknowledgeable = recipients.every(([, result]) => isRecipientSettled(result));
    return {
      ok: failures.length === 0,
      appliedSessionCount: recipients.filter(([, result]) => result.disposition === 'applied_hot').length,
      restartRequestedSessionCount: 0,
      skippedIdleSessionCount: input.sessions.filter((session) => session.activity !== 'live').length,
      failedSessionCount: failures.length,
      failures,
      resultsBySessionId,
      acknowledgeable,
      outcome: !acknowledgeable
        ? 'retryable_not_acknowledged'
        : recipients.some(([, result]) => result.disposition === 'skipped_unsupported')
          ? 'settled_for_passive_projection'
          : 'adopted_current',
    };
  }

  async decideAndConsume(input: Readonly<{
    decideCommittedGeneration: () => Promise<ConnectedServiceAuthGroupCommittedGenerationFact>;
    switchReason: ConnectedServiceSessionAuthSwitchReason;
    sessions: readonly LocalGenerationSession[];
    signal?: AbortSignal;
    executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  }>): Promise<ConnectedServiceAuthGroupGenerationConsumptionResult> {
    input.signal?.throwIfAborted();
    // The decision callback is invoked exactly once here, before recipient scheduling begins.
    // The immutable result—not the callback—is passed into consume, so no recipient can re-enter
    // candidate selection or server commit under stale quota/identity evidence.
    const committedGeneration = await input.decideCommittedGeneration();
    return await this.consume({
      committedGeneration,
      switchReason: input.switchReason,
      sessions: input.sessions,
      ...(input.signal ? { signal: input.signal } : {}),
      executionAuthority: input.executionAuthority,
    });
  }

  async consume(input: Readonly<{
    committedGeneration: ConnectedServiceAuthGroupCommittedGenerationFact;
    switchReason: ConnectedServiceSessionAuthSwitchReason;
    sessions: readonly LocalGenerationSession[];
    signal?: AbortSignal;
    executionAuthority: ConnectedServiceGenerationExecutionAuthority;
  }>): Promise<ConnectedServiceAuthGroupGenerationConsumptionResult> {
    input.signal?.throwIfAborted();
    const resultsBySessionId: Record<string, RecipientResult> = {};
    const liveTargets: Array<Readonly<{
      sessionId: string;
      fromProfileId: string | null;
      applicationScope: 'per_session_runtime' | 'shared_group_auth_surface';
      applicationOwnerId: string;
      isCurrent?: () => boolean;
    }>> = [];

    for (const session of input.sessions) {
      input.signal?.throwIfAborted();
      if (session.activity !== 'live' || !isCurrentGenerationSession(session)) continue;
      // Recipient filtering is owned by the projection reconciler using exact revision proof.
      // The consumer never treats profile+generation alone as convergence because A rev1 -> A rev2
      // is an ABA change with the same group tuple.
      let application: Awaited<ReturnType<typeof this.deps.resolveGenerationApplicationScope>>;
      try {
        application = await this.deps.resolveGenerationApplicationScope({
          sessionId: session.sessionId,
          serviceId: input.committedGeneration.decisionCommittedTarget.serviceId,
          applicationOwnerId: session.applicationOwnerId ?? null,
        });
        input.signal?.throwIfAborted();
      } catch (error) {
        if (input.signal?.aborted) throw error;
        resultsBySessionId[session.sessionId] = {
          disposition: 'failed',
          reconciliationDisposition: 'failed',
          errorCode: 'generation_application_scope_unavailable',
        };
        continue;
      }
      if (!isCurrentGenerationSession(session)) continue;
      if (application.status !== 'supported') {
        resultsBySessionId[session.sessionId] = classifyApplicationRejection(application, input.executionAuthority);
        continue;
      }
      liveTargets.push({
        sessionId: session.sessionId,
        fromProfileId: session.fromProfileId ?? null,
        applicationScope: application.scope,
        applicationOwnerId: application.ownerId,
        ...(session.isCurrent ? { isCurrent: session.isCurrent } : {}),
      });
    }

    const fanout = await applyConnectedServiceAuthGroupGenerationToSessions({
      committedGeneration: input.committedGeneration,
      switchReason: input.switchReason,
      targets: liveTargets,
      executionAuthority: input.executionAuthority,
      ...(input.signal ? { signal: input.signal } : {}),
      applyCommittedGeneration: async (applyInput) => await this.deps.applyCommittedGeneration({
        ...applyInput,
        generationApplyReason: resolveGenerationRecipientApplyReason(input.switchReason),
      }),
      ...(this.deps.applySharedGenerationApplication
        ? { applySharedGenerationApplication: this.deps.applySharedGenerationApplication }
        : {}),
      verifySharedGenerationApplication: this.deps.verifySharedGenerationApplication,
      ...(this.deps.settleExactRecipientApplication
        ? { settleExactRecipientApplication: this.deps.settleExactRecipientApplication }
        : {}),
    });
    input.signal?.throwIfAborted();
    for (const [sessionId, result] of Object.entries(fanout.resultsBySessionId ?? {})) {
      const target = liveTargets.find((candidate) => candidate.sessionId === sessionId);
      if (!target || target.isCurrent?.() === false) continue;
      resultsBySessionId[sessionId] = {
        ...result,
        disposition: result.reconciliationDisposition === 'converged'
          ? 'applied_hot'
          : result.reconciliationDisposition === 'deferred_restart'
            ? result.restartRequested === true
              ? 'restart_requested'
              : 'failed'
            : result.errorCode === 'committed_generation_apply_unavailable'
              ? 'unavailable'
              : 'failed',
      };
    }
    for (const target of liveTargets) {
      if (target.isCurrent?.() === false) continue;
      const current = resultsBySessionId[target.sessionId];
      if (current?.reconciliationDisposition !== 'converged') continue;
      // Fanout can settle a newer authoritative selection than the original committed input.
      const adopted = fanout.resultsBySessionId?.[target.sessionId]?.providerAdoptedTarget ?? null;
      const application = { target: adopted ?? input.committedGeneration.decisionCommittedTarget, adopted };
      if (!hasConnectedServiceAccountApplicationProof(application)) {
        resultsBySessionId[target.sessionId] = {
          disposition: 'failed', reconciliationDisposition: 'failed',
          errorCode: application.adopted
            ? readConnectedServiceAccountApplicationCredentialError(application.adopted) ?? 'provider_adoption_unproven'
            : 'provider_adoption_unproven',
        };
        continue;
      }
      const notification = await this.deps.notifyCurrentGroupTruth({
        sessionId: target.sessionId,
        serviceId: application.adopted.serviceId,
        applicationOwnerId: target.applicationOwnerId,
        applicationSettled: true,
        ...(target.isCurrent ? { isCurrent: target.isCurrent } : {}),
        currentTruth: {
          kind: 'current_auth_group_available',
          groupId: application.adopted.groupId,
          generation: application.adopted.generation,
          credentialRevision: application.adopted.credentialRevision,
        },
      }).catch(() => {
        logger.warn('[ConnectedServices] Current group truth notification failed', {
          sessionId: target.sessionId, errorCode: 'current_group_truth_notification_failed',
        });
        return { ok: false as const, errorCode: 'current_group_truth_notification_failed' };
      });
      if (target.isCurrent?.() === false) {
        delete resultsBySessionId[target.sessionId];
        continue;
      }
      if (!notification.ok) {
        resultsBySessionId[target.sessionId] = {
          disposition: 'failed',
          reconciliationDisposition: 'failed',
          errorCode: notification.errorCode,
        };
        continue;
      }
      if (this.deps.continueAfterExactRecipientApplication) {
        const providerAdoptedTarget = fanout.resultsBySessionId?.[target.sessionId]?.providerAdoptedTarget;
        if (!providerAdoptedTarget) continue;
        await this.deps.continueAfterExactRecipientApplication({
          sessionId: target.sessionId,
          providerAdoptedTarget,
        }).catch(() => undefined);
      }
    }
    const currentResults = input.sessions.filter((session) => (
      session.activity === 'live' && isCurrentGenerationSession(session)
    )).map((session) => resultsBySessionId[session.sessionId]);
    const acknowledgeable = currentResults.every(isRecipientSettled);
    const outcome: ConnectedServiceAuthGroupGenerationConsumptionOutcome = acknowledgeable
      ? currentResults.some((result) => result?.disposition === 'skipped_unsupported')
        ? 'settled_for_passive_projection'
        : 'adopted_current'
      : Object.values(resultsBySessionId).some((result) => result.reconciliationDisposition === 'superseded_after_apply')
        ? 'superseded_by_newer_truth'
        : Object.values(resultsBySessionId).some((result) => result.reconciliationDisposition === 'deferred_restart')
          ? 'action_required_restart_required'
          : 'retryable_not_acknowledged';
    const recipients = Object.entries(resultsBySessionId);
    const failures = recipients.flatMap(([sessionId, result]) => (
      result.disposition === 'failed' || result.disposition === 'unavailable'
        ? [{ sessionId, errorCode: result.errorCode }]
        : []
    ));
    return {
      ok: failures.length === 0,
      appliedSessionCount: recipients.filter(([, result]) => result.disposition === 'applied_hot').length,
      restartRequestedSessionCount: recipients.filter(([, result]) => result.disposition === 'restart_requested').length,
      skippedIdleSessionCount: fanout.skippedIdleSessionCount,
      failedSessionCount: failures.length,
      failures,
      resultsBySessionId,
      acknowledgeable,
      outcome,
    };
  }
}
