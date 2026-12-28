import type { SessionContinuationResumePromptModeV1 } from '@happier-dev/protocol';
import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import type { StoredCredentials } from '@/persistence';
import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import type { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { resolveSessionMessageAdmissionTimeoutMs } from '@/session/transport/shared/sessionTimeouts';
import { logger } from '@/ui/logger';

import { continueConnectedServiceRecoveryForScope, GENERIC_CONTINUATION_RESUME_PROMPT, type ConnectedServiceContinuationInterruption } from './continuationResumePrompt';
import { createContinuationLocalId } from './continuationLocalId';
import { sendSessionContinuationMessage } from './sendSessionContinuationMessage';
import type { ConnectedServiceRuntimeAuthFailureKind } from '../runtimeAuth/types';

export type { ConnectedServiceContinuationInterruption } from './continuationResumePrompt';

export type RuntimeAuthRecoveryContinuationAdmission = Readonly<{
  armedAtMs: number;
  isCurrent: () => boolean;
  readActiveTurnId: () => string | null;
}>;

type ConnectedServiceContinuationMessageDispatcherDeps = Readonly<{
  credentials: StoredCredentials;
  sendMessage?: typeof sendSessionContinuationMessage;
  /** Outside the daemon, the Session's own Machine transport. */
  machineAdmissionTransport?: CliActionMachineAdmissionTransport;
}>;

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
      /** Resume prompts are off: only a message that is already queued goes on. */
      queuedInputOnly?: boolean;
      continueBeforeQueuedInput?: boolean;
      pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
    }>): Promise<Readonly<{ suppressed: boolean }>> {
      const sent = await sendMessage({
        credentials: deps.credentials,
        idOrPrefix: input.sessionId,
        message: input.prompt,
        localId: input.localId,
        pendingAdmissionMode: input.queuedInputOnly ? 'queued_user_input_only'
          : input.continueBeforeQueuedInput ? undefined : 'continuation_if_no_queued_user_input',
        ...(input.isCurrent ? { canAdmitPendingInput: input.isCurrent } : {}),
        ...(input.pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming: input.pendingQueueDeliveryTiming } : {}),
        requestedAction: { v: 1, kind: 'send_now' },
        resumeInactiveSession: false,
        wait: false,
        timeoutMs: resolveSessionMessageAdmissionTimeoutMs(),
        ...(deps.machineAdmissionTransport ? { machineAdmissionTransport: deps.machineAdmissionTransport } : {}),
      });
      if (!sent.ok) {
        throw new Error(`continuation_prompt_send_failed:${sent.code}`);
      }
      return { suppressed: sent.suppressed === true };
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
      runtimeAuthRecovery?: RuntimeAuthRecoveryContinuationAdmission;
      isCurrent?: Parameters<typeof sendSessionMessage>[0]['canAdmitPendingInput'];
    }>): Promise<
      | Readonly<{ status: 'not_interrupted' | 'disabled' | 'suppressed_newer_user_input' }>
      | Readonly<{ status: 'enqueued'; localId: string }>
    > {
      const deliver = async (prompt: string, queuedInputOnly?: boolean) => {
        const localId = createContinuationLocalId(input.sessionId, input.attemptId, input.interruptedOriginId);
        const recovery = input.runtimeAuthRecovery;
        const isCurrent: typeof input.isCurrent = recovery ? async context => {
          if (input.isCurrent && !(await input.isCurrent(context))) return false;
          if (!recovery.isCurrent()) return false;
          const session = context.rawSession;
          const activeTurnId = recovery.readActiveTurnId();
          const failedAtMs = session.lastRuntimeIssue?.occurredAt ?? session.latestTurnStatusObservedAt;
          if (session.archivedAt != null || (activeTurnId && session.latestTurnId && activeTurnId !== session.latestTurnId)) return false;
          if (session.latestTurnStatus === 'failed' && typeof failedAtMs === 'number' && Number.isFinite(recovery.armedAtMs)) {
            return failedAtMs <= recovery.armedAtMs;
          }
          if ((session.latestTurnStatus === 'completed' || session.latestTurnStatus === 'cancelled')
            && typeof session.latestTurnStatusObservedAt === 'number' && session.latestTurnStatusObservedAt > recovery.armedAtMs) return false;
          // Failure publication may lag the local report. Retain recovery custody until the
          // same turn projects failed rather than claiming a continuation was delivered.
          const code = 'connected_service_continuation_turn_projection_pending';
          logger.infoFile('[ConnectedServices] Runtime-auth continuation awaiting turn projection', { sessionId: input.sessionId, code });
          throw Object.assign(new Error(code), { code, retryable: true });
        } : input.isCurrent;
        const sent = await this.sendContinuationPrompt({ sessionId: input.sessionId, prompt, localId, isCurrent,
          ...(queuedInputOnly ? { queuedInputOnly } : {}),
          continueBeforeQueuedInput: input.recoveryKind === 'usage_limit' && input.interruption === 'provider_failed_turn',
          ...(input.pendingQueueDeliveryTiming ? { pendingQueueDeliveryTiming: input.pendingQueueDeliveryTiming } : {}) });
        return sent.suppressed ? { status: 'suppressed_newer_user_input' as const } : { status: 'enqueued' as const, localId };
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
