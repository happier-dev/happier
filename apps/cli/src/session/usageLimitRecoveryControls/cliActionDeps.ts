import type { ResolvedSessionTransport } from '../actions/cliActionDeps/types';
import type { CliActionDepsParams } from '../actions/cliActionDeps/types';
import type { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { SessionUsageLimitRecoveryResumePromptModeV1, ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import type { readRuntimeAuthUsageLimitRecoveryAttemptId } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { CliMachineActionCall } from '@/session/actions/cliActionDeps/machineTransport';
import type { CliSessionActionTransport } from '@/session/transport/cliActionTransport';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcRequestOutcomeUnknown } from '@happier-dev/sync-client/rpc/rpcDisposition';
import { readSignedSessionActionRpcV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import type { normalizeUsageLimitRecoveryOperationResult } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult';
import type { resolveUsageLimitRecoveryEnabled, usageLimitRecoveryDisabledResult } from '@/features/usageLimitRecoveryFeatureGate';
import { readActionFailureEnvelope, readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeSessionUsageLimitRecoveryOperationResultV1 } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';
type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionUsageLimitWaitResumeEnable' | 'sessionUsageLimitWaitResumeCancel' | 'sessionUsageLimitCheckNow' | 'sessionUsageLimitSwitchAccountNow' | 'sessionUsageLimitConsumeResetCredit'>;


function readResumePromptMode(value: unknown): SessionUsageLimitRecoveryResumePromptModeV1 | undefined {
  return value === 'standard' || value === 'off' || value === 'custom' ? value : undefined;
}
export function createCliUsageLimitRecoveryActionDeps(
  params: CliActionDepsParams,
  { callMachineAction, callSessionRpcForTransport, normalizeStringValue, readTransportSessionOwnerMetadata, resolveTransportForSession, sessionRpcAuthority }: Readonly<{
    callMachineAction: CliMachineActionCall;
    callSessionRpcForTransport: CliSessionActionTransport['callSessionRpcForTransport'];
    sessionRpcAuthority: CliSessionActionTransport['sessionRpcAuthority'];
    normalizeStringValue: (value: unknown) => string | null;
    readTransportSessionOwnerMetadata: CliSessionActionTransport['readTransportSessionOwnerMetadata'];
    resolveTransportForSession: (idOrPrefix: string, signal?: AbortSignal, caller?: Readonly<{ context: ActionExecutorContext; actionId: ActionId }>, expectedSessionAddress?: ActionExecutorContext['expectedSessionAddress']) => Promise<ResolvedSessionTransport | Readonly<{
    ok: false;
    code: string;
    candidates?: string[];
  }>>;
  }>,
): FamilyActionDeps {

  const isUsageLimitRecoveryEnabled = async (): Promise<boolean> => {
    if (typeof params.isUsageLimitRecoveryEnabled === 'function') {
      return await params.isUsageLimitRecoveryEnabled();
    }
    const { resolveUsageLimitRecoveryEnabled } = await import("@/features/usageLimitRecoveryFeatureGate");
    return await resolveUsageLimitRecoveryEnabled();
  };

  const callRoutedUsageLimitRecoveryControl = async (
    sessionId: string,
    operation: 'enable' | 'cancel' | 'checkNow' | 'switchAccountNow' | 'consumeResetCredit',
    request: Record<string, unknown>,
    { context, serverId }: Readonly<{ context?: RpcActionExecutorContext; serverId?: string | null }>,
  ): Promise<unknown> => {
    if (!params.credentials) {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult(
        { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' },
        { sessionId },
      );
    }

    const effectActionId = operation === 'enable' ? SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeEnable
      : operation === 'cancel' ? SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeCancel
        : operation === 'consumeResetCredit' ? SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.consumeResetCredit
          : SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow;
    const isResetCredit = operation === 'consumeResetCredit';
    const caller = context ? { context, actionId: effectActionId } : undefined;
    const transport = await resolveTransportForSession(sessionId, undefined, caller);
    if (!transport.ok) {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult(
        {
          ok: false,
          errorCode: transport.code,
          error: transport.code,
        },
        { sessionId },
      );
    }

    const addressedRequest = isResetCredit ? { ...request, sessionId: transport.sessionId } : request;
    const metadata = readTransportSessionOwnerMetadata(transport, caller?.context);
    const [{ readRuntimeAuthUsageLimitRecoveryAttemptId }, { readLatestUsageLimitFailureIssue }] = await Promise.all([import("@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl"), import("@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue")]);
    const daemonOwnedRetry = (operation === 'enable' || operation === 'checkNow')
      && readRuntimeAuthUsageLimitRecoveryAttemptId(metadata, readLatestUsageLimitFailureIssue(transport.rawSession)) !== null;
    // A pool retry may replace the runner. Its daemon owns the result and the caller's signal owns the wait.
    if (transport.rawSession.active === true && !daemonOwnedRetry && operation !== 'switchAccountNow') {
      const method = readSignedSessionActionRpcV1(effectActionId)?.method;
      if (!method) throw new Error(`Session RPC method missing for ${effectActionId}`);
      const result = await callSessionRpcForTransport(
        transport,
        method,
        addressedRequest,
        caller?.context.signal,
        isResetCredit ? null : undefined,
        caller ? sessionRpcAuthority(effectActionId, caller.context) : undefined,
      );
      const refusal = caller && readActionFailureEnvelope(result);
      if (refusal && (refusal.failureCause || refusal.effectAttempted !== undefined)) return refusal;
      const live = normalizeSessionUsageLimitRecoveryOperationResultV1(result, { sessionId: transport.sessionId });
      // A runner without the owner key leaves its wait to the daemon, which answers below.
      const daemonKeepsWait = !live.ok && live.errorCode === 'unsupported_session_runtime_method'
        && (operation === 'enable' || operation === 'cancel' || operation === 'checkNow');
      if (!daemonKeepsWait) return live;
    }

    const rawMachineId = normalizeStringValue(transport.rawSession.machineId);
    const metadataMachineId = normalizeStringValue(metadata?.machineId);
    if (rawMachineId && metadataMachineId && rawMachineId !== metadataMachineId) {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult({
        ok: false,
        errorCode: 'session_usage_limit_recovery_control_target_machine_mismatch',
        error: 'session_usage_limit_recovery_control_target_machine_mismatch',
      }, { sessionId: transport.sessionId });
    }
    const machineId = rawMachineId ?? metadataMachineId;
    if (!machineId) {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult({
        ok: false,
        errorCode: 'session_usage_limit_recovery_control_target_machine_unavailable',
        error: 'session_usage_limit_recovery_control_target_machine_unavailable',
      }, { sessionId: transport.sessionId });
    }

    const method = operation === 'enable'
      ? RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE
      : operation === 'cancel'
        ? RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL
        : operation === 'consumeResetCredit'
          ? RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT
          : RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW;
    const { normalizeUsageLimitRecoveryOperationResult, projectUsageLimitRecoveryMachineFailure } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
    let result: unknown;
    try {
      result = await callMachineAction({
        machineId,
        method,
        request: addressedRequest,
        effectActionId,
        ...(isResetCredit || daemonOwnedRetry ? { timeoutMs: null } : {}),
        ...(serverId ? { serverId } : {}),
        ...(context ? { context, authority: context.authority ?? 'account_automation' } : {}),
        ...(context?.signal ? { signal: context.signal } : {}),
      });
    } catch (error) {
      context?.signal?.throwIfAborted();
      if (isResetCredit && isRpcRequestOutcomeUnknown(error)) {
        return normalizeUsageLimitRecoveryOperationResult({ ok: false, errorCode: 'outcome_unknown' }, { sessionId: transport.sessionId });
      }
      return normalizeUsageLimitRecoveryOperationResult(projectUsageLimitRecoveryMachineFailure(error), { sessionId: transport.sessionId });
    }
    // The local handler also returns private metadata for its scheduler. Action output only carries the public result.
    const answer = normalizeSessionUsageLimitRecoveryOperationResultV1(readMachineActionRpcResult(result), { sessionId: transport.sessionId });
    if (operation !== 'switchAccountNow' || answer.ok) return answer;
    if (answer.errorCode === 'permission_denied') return { ...answer, error: 'Only the Session owner can switch the account this Session uses. Ask them to switch it.' };
    if (answer.status === 'exhausted') return { ...answer, error: 'No other account in this pool can be used right now. Check the pool, or wait until a limit resets.' };
    return answer;
  };
  return {

    sessionUsageLimitWaitResumeEnable: async ({ sessionId, issueFingerprint, resumePromptMode, ...caller }) => {
      if (!await isUsageLimitRecoveryEnabled()) {
        const [{ normalizeUsageLimitRecoveryOperationResult }, { usageLimitRecoveryDisabledResult }] = await Promise.all([import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult"), import("@/features/usageLimitRecoveryFeatureGate")]);
        return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), { sessionId });
      }
      const normalizedResumePromptMode = readResumePromptMode(resumePromptMode);
      const request = {
        sessionId,
        ...(typeof issueFingerprint === 'string' ? { issueFingerprint } : {}),
        ...(normalizedResumePromptMode ? { resumePromptMode: normalizedResumePromptMode } : {}),
      };
      return await callRoutedUsageLimitRecoveryControl(sessionId, 'enable', request, caller);
    },

    sessionUsageLimitWaitResumeCancel: async ({ sessionId, issueFingerprint, armedAtMs, runtimeAuthRecoveryAttemptId, ...caller }) => {
      if (!await isUsageLimitRecoveryEnabled()) {
        const [{ normalizeUsageLimitRecoveryOperationResult }, { usageLimitRecoveryDisabledResult }] = await Promise.all([import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult"), import("@/features/usageLimitRecoveryFeatureGate")]);
        return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), { sessionId });
      }
      const request = {
        sessionId,
        ...(issueFingerprint !== undefined ? { issueFingerprint } : {}),
        ...(typeof armedAtMs === 'number' && Number.isFinite(armedAtMs)
          ? { armedAtMs: Math.trunc(armedAtMs) }
          : {}),
        ...(typeof runtimeAuthRecoveryAttemptId === 'string' && runtimeAuthRecoveryAttemptId.trim().length > 0
          ? { runtimeAuthRecoveryAttemptId: runtimeAuthRecoveryAttemptId.trim() }
          : {}),
      };
      return await callRoutedUsageLimitRecoveryControl(sessionId, 'cancel', request, caller);
    },

    sessionUsageLimitCheckNow: async ({ sessionId, agentId, resumePromptMode, ...caller }) => {
      if (!await isUsageLimitRecoveryEnabled()) {
        const [{ normalizeUsageLimitRecoveryOperationResult }, { usageLimitRecoveryDisabledResult }] = await Promise.all([import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult"), import("@/features/usageLimitRecoveryFeatureGate")]);
        return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), { sessionId });
      }
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      const normalizedResumePromptMode = readResumePromptMode(resumePromptMode);
      return await callRoutedUsageLimitRecoveryControl(sessionId, 'checkNow', {
        sessionId,
        ...(normalizedAgentId.length > 0 ? { agentId: normalizedAgentId } : {}),
        ...(normalizedResumePromptMode ? { resumePromptMode: normalizedResumePromptMode } : {}),
      }, caller);
    },

    sessionUsageLimitSwitchAccountNow: async ({ sessionId, agentId, resumePromptMode, ...caller }) => {
      if (!await isUsageLimitRecoveryEnabled()) {
        const [{ normalizeUsageLimitRecoveryOperationResult }, { usageLimitRecoveryDisabledResult }] = await Promise.all([import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult"), import("@/features/usageLimitRecoveryFeatureGate")]);
        return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), { sessionId });
      }
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      const normalizedResumePromptMode = readResumePromptMode(resumePromptMode);
      return await callRoutedUsageLimitRecoveryControl(sessionId, 'switchAccountNow', {
        sessionId,
        operation: 'switch_account_now',
        ...(normalizedAgentId.length > 0 ? { agentId: normalizedAgentId } : {}),
        ...(normalizedResumePromptMode ? { resumePromptMode: normalizedResumePromptMode } : {}),
      }, caller);
    },

    sessionUsageLimitConsumeResetCredit: async ({ sessionId, agentId, issueFingerprint, resumePromptMode, ...caller }) => {
      if (!await isUsageLimitRecoveryEnabled()) {
        const [{ normalizeUsageLimitRecoveryOperationResult }, { usageLimitRecoveryDisabledResult }] = await Promise.all([import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult"), import("@/features/usageLimitRecoveryFeatureGate")]);
        return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), { sessionId });
      }
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      const normalizedIssueFingerprint = typeof issueFingerprint === 'string' ? issueFingerprint.trim() : '';
      const normalizedResumePromptMode = readResumePromptMode(resumePromptMode);
      return await callRoutedUsageLimitRecoveryControl(sessionId, 'consumeResetCredit', {
        sessionId,
        operation: 'consume_reset_credit',
        ...(normalizedAgentId.length > 0 ? { agentId: normalizedAgentId } : {}),
        ...(normalizedIssueFingerprint.length > 0 ? { issueFingerprint: normalizedIssueFingerprint } : {}),
        ...(normalizedResumePromptMode ? { resumePromptMode: normalizedResumePromptMode } : {}),
      }, caller);
    },
  };
}
