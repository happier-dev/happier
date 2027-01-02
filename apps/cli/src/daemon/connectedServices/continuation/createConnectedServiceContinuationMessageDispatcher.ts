import type { SessionContinuationResumePromptModeV1 } from '@happier-dev/protocol';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import type { StoredCredentials } from '@/persistence';
import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import type { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import { logger } from '@/ui/logger';

import { continueConnectedServiceRecoveryForScope, GENERIC_CONTINUATION_RESUME_PROMPT, type ConnectedServiceContinuationInterruption } from './continuationResumePrompt';
import { createContinuationLocalId } from './continuationLocalId';
import type { ScopedSessionRequester } from '@/daemon/spawn/scopedSessionLaunch';
import { sendSessionContinuationMessage } from './sendSessionContinuationMessage';
import { isRuntimeAuthSignInFailure, type ConnectedServiceRuntimeAuthFailureKind } from '../runtimeAuth/types';

export type { ConnectedServiceContinuationInterruption } from './continuationResumePrompt';

export type RuntimeAuthRecoveryContinuationAdmission = Readonly<{
  armedAtMs: number;
  failedTurnId?: string;
  isCurrent: () => boolean;
  readActiveTurnId: () => string | null;
  recordLocalId?: (localId: string, endedReason?: string) => Promise<boolean>;
}>;

export type ConnectedServiceContinuationOutcome =
  | Readonly<{ status: 'not_interrupted' | 'disabled' | 'suppressed_newer_user_input' }>
  | Readonly<{ status: 'enqueued'; localId: string; admittedLocalId?: string }>;

type ConnectedServiceContinuationMessageDispatcherDeps = Readonly<{
  credentials: StoredCredentials;
  sendMessage?: typeof sendSessionContinuationMessage;
  scopedRequester?: ScopedSessionRequester;
  /** Outside the daemon, the Session's own Machine transport. */
  machineAdmissionTransport?: CliActionMachineAdmissionTransport;
}>;

export async function recordContinuationBestEffort(record: () => Promise<boolean>, sessionId: string): Promise<void> {
  try {
    if (await record()) return;
    logger.debug('[ConnectedServices] Continuation record was declined', { sessionId });
  } catch (error) {
    logger.debug('[ConnectedServices] Could not record continuation', { sessionId, error });
  }
}

export function createConnectedServiceContinuationMessageDispatcher(
  deps: ConnectedServiceContinuationMessageDispatcherDeps,
) {
  const sendMessage = deps.sendMessage ?? sendSessionContinuationMessage;

  return {
    async sendContinuationPrompt(input: Readonly<{
      sessionId: string;
      prompt: string;
      localId: string;
      isCurrent?: Parameters<typeof sendSessionMessage>[0]['canAdmitPendingInput'];
      beforeContinuationAdmission?: (localId: string) => Promise<boolean>;
      onContinuationSuppressed?: () => Promise<void>;
      onContinuationRejected?: (reason: string) => Promise<void>;
      /** Resume prompts are off: only a message that is already queued goes on. */
      queuedInputOnly?: boolean;
      continueBeforeQueuedInput?: boolean;
      pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
    }>): Promise<Readonly<{ suppressed: boolean; localId: string; admittedLocalId?: string }>> {
      const sent = await sendMessage({
        credentials: deps.credentials,
        ...(deps.scopedRequester ? { scopedRequester: deps.scopedRequester } : {}),
        idOrPrefix: input.sessionId,
        message: input.prompt,
        localId: input.localId,
        pendingAdmissionMode: input.queuedInputOnly ? 'queued_user_input_only'
          : input.continueBeforeQueuedInput ? undefined : 'continuation_if_no_queued_user_input',
        ...(input.isCurrent ? { canAdmitPendingInput: input.isCurrent } : {}),
        ...(input.continueBeforeQueuedInput && !input.queuedInputOnly ? { continueBeforeQueuedInput: true as const } : {}),
        ...(input.beforeContinuationAdmission ? { beforeContinuationAdmission: input.beforeContinuationAdmission } : {}),
        ...(input.onContinuationSuppressed ? { onContinuationSuppressed: input.onContinuationSuppressed } : {}),
        ...(input.pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming: input.pendingQueueDeliveryTiming } : {}),
        requestedAction: { v: 1, kind: 'send_now' },
        resumeInactiveSession: false,
        wait: false,
        timeoutMs: resolveSessionMessageAdmissionTimeoutMs(),
        ...(deps.machineAdmissionTransport ? { machineAdmissionTransport: deps.machineAdmissionTransport } : {}),
      });
      if (!sent.ok) {
        const reason = sent.admissionResult?.status === 'rejected' ? sent.admissionResult.code : sent.code;
        await input.onContinuationRejected?.(reason);
        if (reason === 'session_input_cancelled') throw new RpcError(sent.message ?? 'Session recovery stopped', reason);
        throw new Error(`continuation_prompt_send_failed:${sent.code}`);
      }
      return {
        suppressed: sent.suppressed === true,
        localId: sent.localId,
        // A replay or a queued user input may proceed without a new recovery input.
        ...(!sent.suppressed && sent.admissionResult?.status === 'accepted'
          ? { admittedLocalId: sent.admissionResult.localId } : {}),
      };
    },

    async enqueueInterruptedOriginContinuation(input: Readonly<{
      sessionId: string;
      attemptId: string;
      interruptedOriginId: string;
      interruption: ConnectedServiceContinuationInterruption;
      resumePromptMode: SessionContinuationResumePromptModeV1;
      customResumePrompt?: string | null;
      /** When the person lets queued messages go out: one that has to wait does not start the stopped turn again. */
      pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
      recoveryKind?: ConnectedServiceRuntimeAuthFailureKind | null;
      afterUsageLimitReset?: boolean;
      continueBeforeQueuedInput?: true;
      runtimeAuthRecovery?: RuntimeAuthRecoveryContinuationAdmission;
      recordContinuationInput?: (localId: string) => void;
      isCurrent?: Parameters<typeof sendSessionMessage>[0]['canAdmitPendingInput'];
    }>): Promise<ConnectedServiceContinuationOutcome> {
      const deliver = async (prompt: string, queuedInputOnly?: boolean) => {
        const localId = createContinuationLocalId(input.sessionId, input.attemptId, input.interruptedOriginId);
        const recovery = input.runtimeAuthRecovery;
        const write = recovery?.recordLocalId;
        let recordedLocalId = localId;
        const record = write && ((reason?: string) =>
          recordContinuationBestEffort(() => write(recordedLocalId, reason), input.sessionId));
        const canContinue: typeof input.isCurrent = recovery ? async context => {
          const session = context.rawSession;
          if (input.isCurrent && !(await input.isCurrent(context))) return false;
          if (!recovery.isCurrent()) return false;
          const activeTurnId = recovery.readActiveTurnId();
          if (recovery.failedTurnId) {
            if (activeTurnId && activeTurnId !== recovery.failedTurnId) return false;
            if (session.latestTurnId === recovery.failedTurnId) {
              if (session.latestTurnStatus === 'failed') return true;
              if (session.latestTurnStatus === 'completed' || session.latestTurnStatus === 'cancelled') return false;
            }
          } else {
            const failedAtMs = session.lastRuntimeIssue?.occurredAt ?? session.latestTurnStatusObservedAt;
            if (activeTurnId && session.latestTurnId && activeTurnId !== session.latestTurnId) return false;
            if (session.latestTurnStatus === 'failed' && typeof failedAtMs === 'number' && Number.isFinite(recovery.armedAtMs)) {
              return failedAtMs <= recovery.armedAtMs;
            }
            if ((session.latestTurnStatus === 'completed' || session.latestTurnStatus === 'cancelled')
              && typeof session.latestTurnStatusObservedAt === 'number' && session.latestTurnStatusObservedAt > recovery.armedAtMs) return false;
          }
          // Failure publication may lag the local report. Retain recovery custody until the
          // same turn projects failed rather than claiming a continuation was delivered.
          const code = 'connected_service_continuation_turn_projection_pending';
          logger.infoFile('[ConnectedServices] Runtime-auth continuation awaiting turn projection', { sessionId: input.sessionId, code });
          throw Object.assign(new Error(code), { code, retryable: true });
        } : input.isCurrent;
        if (queuedInputOnly) await record?.('resume_prompt_off');
        const sent = await this.sendContinuationPrompt({
          sessionId: input.sessionId, prompt, localId, isCurrent: canContinue,
          ...(!queuedInputOnly && (record || input.recordContinuationInput) ? {
            // Cancel can win while the quota record is being written.
            beforeContinuationAdmission: async admittedLocalId => {
              recordedLocalId = admittedLocalId;
              await record?.();
              if (recovery?.isCurrent() === false) return false;
              input.recordContinuationInput?.(admittedLocalId);
              return true;
            },
          } : {}),
          ...(!queuedInputOnly && record ? {
            onContinuationSuppressed: () => record('suppressed_newer_user_input'),
            onContinuationRejected: record,
          } : {}),
          ...(queuedInputOnly ? { queuedInputOnly } : {}),
          continueBeforeQueuedInput: input.continueBeforeQueuedInput === true
            || (input.interruption === 'provider_failed_turn'
              && (input.recoveryKind === 'usage_limit' || isRuntimeAuthSignInFailure(input.recoveryKind))),
          ...(input.pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming: input.pendingQueueDeliveryTiming } : {}),
        });
        return sent.suppressed ? { status: 'suppressed_newer_user_input' as const } : {
          status: 'enqueued' as const,
          localId: sent.localId,
          ...(sent.admittedLocalId ? { admittedLocalId: sent.admittedLocalId } : {}),
        };
      };
      const continuation = await continueConnectedServiceRecoveryForScope({
        scope: { kind: 'session', sessionId: input.sessionId },
        interruption: input.interruption,
        resumePromptMode: input.resumePromptMode,
        customResumePrompt: input.customResumePrompt,
        recoveryKind: input.recoveryKind,
        afterUsageLimitReset: input.afterUsageLimitReset,
        deliver: async ({ prompt }) => await deliver(prompt),
      });
      if (continuation.status === 'delivered') return continuation.value;
      if (continuation.status === 'disabled') await deliver(GENERIC_CONTINUATION_RESUME_PROMPT, true);
      return { status: continuation.status === 'disabled' ? 'disabled' : 'not_interrupted' };
    },
  };
}
