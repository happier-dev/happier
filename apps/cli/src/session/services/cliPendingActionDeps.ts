import type { CliActionDepsParams } from '../actions/cliActionDeps/types';
import type { withdrawPendingQueueV2Message, updatePendingQueueV2RequestedAction, markPendingQueueV2DeliveryHandled, dismissPendingQueueV2Delivery, sendPendingQueueV2DeliveryAsNew } from '@/api/session/pendingQueueV2Transport';
import type { readProviderAccountUsageHistoryWitnessV4, readProviderAccountUsageQuotaV4 } from '@/daemon/connectedServices/accountUsage/readQuota';
import { evaluatePendingResetStartAdmissionV1, PendingResetStartWaitingReasonV1Schema } from '@happier-dev/protocol/sessions/pending/pendingResetStartReadinessV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V4 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { readAxiosResponseErrorCode, readHttpAdmissionRejectionCode } from '@/api/client/readAxiosResponseErrorCode';
import { apiTokenEncryptionAccessRequired } from '@/auth/apiTokenDeploymentCustody';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { CliProjectAdmission } from '@/session/actions/cliActionDeps/projectAdmission';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRequesterTokenAccountKvCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';

async function isSessionOnAnotherPersonsMachine({ credentials, sessionId, signal }: Readonly<{
  credentials: StoredCredentials; sessionId: string; signal?: AbortSignal;
}>): Promise<boolean> {
  const [{ fetchSessionById }, { tryDecryptSessionOwnerMetadataView }, { isAnotherPersonsMachine }] = await Promise.all([
    import('@/session/transport/http/sessionsHttp'), import('@/session/transport/encryption/sessionEncryptionContext'),
    import('@/api/machine/resolveCurrentAccountMachineTarget')]);
  const rawSession = await fetchSessionById({ reason: 'session-action', token: credentials.token, sessionId, ...(signal ? { signal } : {}) });
  const machineId = rawSession && tryDecryptSessionOwnerMetadataView({ credentials, rawSession, accountEncryptionMode: 'e2ee' })?.machineId;
  return typeof machineId === 'string' && machineId !== '' && await isAnotherPersonsMachine({ credentials, machineId, signal });
}

// The Home gives one answer for an outdated computer and for a hold that names no time.
const RESET_START_COMPUTER_CANNOT_SEND = "This Session's computer can't hold this message until the reset. Updating Happier on that computer or choosing the reset in the app may help.";

const REQUEUE_REFUSALS: Readonly<Record<string, string>> = {
  'delivery-settlement-conflict': "Can't requeue this message: the Agent may already have received it. Check the Session before you send it again.",
  'not-found': 'Nothing to requeue: this message is no longer waiting or under Not sent.',
};

type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionTerminalComposerClear' | 'sessionPendingInputInterruptAndRun' | 'sessionPendingRequeue' | 'sessionPendingActionSet' | 'sessionPendingWithdraw' | 'sessionPendingMarkHandled' | 'sessionPendingDismiss' | 'sessionPendingSendAsNew' | 'sessionPendingResetStartSet' | 'sessionPendingResetStartCancel'>;

export function createCliPendingActionDeps(
  params: CliActionDepsParams,
  { assertProjectRequesterCurrent, callResolvedSessionRpc, executionRunActionFailure, projectHomeAdmission, readServerFeaturesSnapshot, resolveServerRequestHeaders, withProjectHome }: Readonly<{

    assertProjectRequesterCurrent: CliProjectAdmission['assertProjectRequesterCurrent'];
    callResolvedSessionRpc: (sessionId: string, method: string, request: unknown, signal?: AbortSignal) => Promise<unknown>;
    executionRunActionFailure: (code: string, message?: string, details?: unknown) => Readonly<{ ok: false; errorCode: string; error: string; details?: unknown }>;
    projectHomeAdmission: CliProjectAdmission['projectHomeAdmission'];
    readServerFeaturesSnapshot: () => Promise<CliServerFeaturesSnapshot | undefined>;
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    withProjectHome: CliProjectAdmission['withProjectHome'];
  }>,
): FamilyActionDeps {
  return {

    sessionTerminalComposerClear: async ({ sessionId, expectedStateAtMs }) => {
      return await callResolvedSessionRpc(sessionId, SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR, {
        sessionId,
        ...(typeof expectedStateAtMs === 'number' ? { expectedStateAtMs } : {}),
      });
    },

    sessionPendingInputInterruptAndRun: async ({ sessionId, localId, expectedStateAtMs }) => {
      return await callResolvedSessionRpc(sessionId, SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN, {
        sessionId,
        localId,
        ...(typeof expectedStateAtMs === 'number' ? { expectedStateAtMs } : {}),
      });
    },
    sessionPendingRequeue: async ({ sessionId, localId, serverId, targetExecutionRunId, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      return withProjectHome(async () => {
        const { restoreDiscardedPendingMessage } = await import("@/api/session/pendingQueueV2Transport");
        try {
          await restoreDiscardedPendingMessage({ token: params.token, sessionId, localId,
            ...(targetExecutionRunId ? { targetExecutionRunId } : {}), ...(context.signal ? { signal: context.signal } : {}),
            resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.pending.requeue', request),
          });
        } catch (error) {
          const code = readAxiosResponseErrorCode(error);
          if (code && Object.hasOwn(REQUEUE_REFUSALS, code)) return executionRunActionFailure(code, REQUEUE_REFUSALS[code]);
          throw error;
        }
        return { ok: true };
      });
    },
    sessionPendingActionSet: async ({ sessionId, localId, requestedAction, resumeWhenAvailable, serverId, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      const { updatePendingQueueV2RequestedAction } = await import("@/api/session/pendingQueueV2Transport");
      return withProjectHome(() => updatePendingQueueV2RequestedAction({ token: params.token, sessionId, localId, requestedAction,
        ...(resumeWhenAvailable !== undefined ? { resumeWhenAvailable } : {}),
        ...(context.authority ? { executionAuthority: context.authority } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.pending.action.set', request),
      }));
    },
    sessionPendingWithdraw: async ({ sessionId, localId, serverId, targetExecutionRunId, reason, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      const { withdrawPendingQueueV2Message } = await import("@/api/session/pendingQueueV2Transport");
      return withProjectHome(() => withdrawPendingQueueV2Message({ token: params.token, sessionId, localId,
        ...(targetExecutionRunId ? { targetExecutionRunId } : {}), ...(reason ? { reason } : {}), ...(context.signal ? { signal: context.signal } : {}),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.pending.withdraw', request),
      }));
    },
    sessionPendingMarkHandled: async ({ sessionId, localId, serverId, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      return withProjectHome(async () => {
        const { markPendingQueueV2DeliveryHandled } = await import("@/api/session/pendingQueueV2Transport");
        await markPendingQueueV2DeliveryHandled({ token: params.token, sessionId, localId,
          ...(context.signal ? { signal: context.signal } : {}),
          resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.pending.markHandled', request),
        });
        return { ok: true };
      });
    },
    sessionPendingDismiss: async ({ sessionId, localId, serverId, targetExecutionRunId, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      return withProjectHome(async () => {
        const { dismissPendingQueueV2Delivery } = await import("@/api/session/pendingQueueV2Transport");
        await dismissPendingQueueV2Delivery({ token: params.token, sessionId, localId,
          ...(targetExecutionRunId ? { targetExecutionRunId } : {}), ...(context.signal ? { signal: context.signal } : {}),
          resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.pending.dismiss', request),
        });
        return { ok: true };
      });
    },
    sessionPendingSendAsNew: async ({ sessionId, localId, serverId, targetExecutionRunId, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      return withProjectHome(async () => {
        const { sendPendingQueueV2DeliveryAsNew } = await import("@/api/session/pendingQueueV2Transport");
        const { newLocalId } = await sendPendingQueueV2DeliveryAsNew({ token: params.token, sessionId, localId,
          ...(targetExecutionRunId ? { targetExecutionRunId } : {}), ...(context.signal ? { signal: context.signal } : {}),
          resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.pending.sendAsNew', request),
        });
        return { newLocalId };
      });
    },
    sessionPendingResetStartSet: async ({ sessionId, localId, serverId, reset, initialInput, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      const authorization = context.externalActionExecutionAuthorization;
      const credentials = authorization
        ? readRequesterAccountActionTransportContext(authorization)?.credentials ?? readRequesterTokenAccountKvCredentials(authorization)
        : params.credentials;
      if (!credentials && authorization && 'credentialId' in authorization.binding
        && authorization.binding.accountEncryptionMode === 'e2ee') return apiTokenEncryptionAccessRequired();
      const assertCurrent = async () => {
        context.signal?.throwIfAborted();
        if (await projectHomeAdmission(serverId, context)) throw Object.assign(new Error('server_scope_mismatch'), { code: 'server_scope_mismatch' });
        await assertProjectRequesterCurrent(context);
      };
      const authorizeRequest = (request: Readonly<{ method: string; path: string; body?: unknown }>) => {
        const headers = resolveServerRequestHeaders(context, 'session.pending.resetStart.set', request);
        if (!headers) throw Object.assign(new Error('reset_start_unavailable'), { code: 'reset_start_unavailable', reason: 'authority_unavailable' });
        return headers;
      };
      try {
        return await withProjectHome(async () => {
          await assertCurrent();
          if (!credentials) return executionRunActionFailure(authorization ? 'requester_account_context_unavailable' : 'not_authenticated');
          const snapshot = await readServerFeaturesSnapshot();
          await assertCurrent();
          if (snapshot?.status === 'ready' && (snapshot.features.capabilities.session.pendingInput?.protocolVersion ?? 0) < PENDING_INPUT_PROTOCOL_VERSION_V4) {
            throw Object.assign(new Error('reset_start_unsupported'), { code: 'reset_start_unsupported' });
          }
          const headers = authorizeRequest({ method: 'GET', path: '/v1/account/encryption/currentness' });
          const [{ resolveCliAccountContentStorageContext }, { readProviderAccountUsageQuotaV4, readProviderAccountUsageHistoryWitnessV4 }, { updatePendingQueueV2RequestedAction }] = await Promise.all([import("@/api/client/accountKvJsonTransport"), import("@/daemon/connectedServices/accountUsage/readQuota"), import("@/api/session/pendingQueueV2Transport")]);
          const authority = await resolveCliAccountContentStorageContext({ credentials, authorizationHeaders: headers,
            ...(context.signal ? { signal: context.signal } : {}) });
          await assertCurrent();
          const options = { credentials, accountMode: authority.mode, material: authority.material ?? undefined,
            readPredecessorHistory: authority.readPredecessorHistory, assertCurrent, authorizeRequest,
            includePendingWork: false, ...(context.signal ? { signal: context.signal } : {}) };
          const [quota, witness] = await Promise.all([
            readProviderAccountUsageQuotaV4({ source: reset.source }, options),
            readProviderAccountUsageHistoryWitnessV4({ recordId: reset.recordId, witness: reset.witness }, options),
          ]);
          await assertCurrent();
          const admission = evaluatePendingResetStartAdmissionV1({ reset, witness, current: quota.current, nowMs: Date.now(), authorityCurrent: true });
          if (admission.status === 'unavailable') throw Object.assign(new Error('reset_start_unavailable'), {
            code: 'reset_start_unavailable', reason: admission.reason,
          });
          // Another person's computer goes by the time; the person's own ignores it. A plain Account's Home knows the time anyway.
          const namesTime = authority.mode === 'plain' || !authorization
            && await isSessionOnAnotherPersonsMachine({ credentials, sessionId, ...(context.signal ? { signal: context.signal } : {}) });
          return updatePendingQueueV2RequestedAction({ token: credentials.token, sessionId, localId,
            requestedAction: { v: 1, kind: 'reset_start', reset: { ...reset, ...(namesTime ? { resetAtMs: admission.resetAtMs } : {}) } }, ...(initialInput ? { initialInput } : {}),
            ...(context.authority ? { executionAuthority: context.authority } : {}),
            ...(context.signal ? { signal: context.signal } : {}), resolveAuthorizationHeaders: authorizeRequest,
          });
        });
      } catch (error) {
        // Home already named why it refused the hold; its typed cause is the Action's answer.
        const rejection = readHttpAdmissionRejectionCode(error);
        if (rejection) return executionRunActionFailure(rejection,
          rejection === 'session_input_target_update_required' ? RESET_START_COMPUTER_CANNOT_SEND : undefined);
        if (readAxiosResponseErrorCode(error) === 'reset-start-unsupported') return executionRunActionFailure('reset_start_unsupported', RESET_START_COMPUTER_CANNOT_SEND);
        if (error instanceof Error && 'code' in error) {
          if (error.code === 'reset_start_unsupported') return executionRunActionFailure('reset_start_unsupported');
          if (error.code === 'reset_start_unavailable' && 'reason' in error) {
            const reason = PendingResetStartWaitingReasonV1Schema.safeParse(error.reason);
            if (reason.success) return ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'reset_start_unavailable',
              error: 'reset_start_unavailable', details: { reason: reason.data } });
          }
        }
        throw error;
      }
    },
    sessionPendingResetStartCancel: async ({ sessionId, localId, serverId, context }) => {
      const denied = await projectHomeAdmission(serverId, context);
      if (denied) return denied;
      const { withdrawPendingQueueV2Message } = await import("@/api/session/pendingQueueV2Transport");
      return withProjectHome(() => withdrawPendingQueueV2Message({ token: params.token, sessionId, localId,
        ...(context.signal ? { signal: context.signal } : {}),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'session.pending.resetStart.cancel', request),
      }));
    },
  };
}
