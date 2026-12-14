import type { ResolvedSessionTransport } from '../actions/cliActionDeps/types';
import type { CliActionDepsParams } from '../actions/cliActionDeps/types';
import type { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { SessionUsageLimitRecoveryResumePromptModeV1, ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import type { readRuntimeAuthUsageLimitRecoveryAttemptId } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { CliMachineActionCall } from '@/session/actions/cliActionDeps/machineTransport';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { normalizeUsageLimitRecoveryOperationResult } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult';
import type { resolveUsageLimitRecoveryEnabled, usageLimitRecoveryDisabledResult } from '@/features/usageLimitRecoveryFeatureGate';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeSessionUsageLimitRecoveryOperationResultV1 } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';
type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionUsageLimitWaitResumeEnable' | 'sessionUsageLimitWaitResumeCancel' | 'sessionUsageLimitCheckNow' | 'sessionUsageLimitSwitchAccountNow' | 'sessionUsageLimitConsumeResetCredit'>;


function readResumePromptMode(value: unknown): SessionUsageLimitRecoveryResumePromptModeV1 | undefined {
  return value === 'standard' || value === 'off' || value === 'custom' ? value : undefined;
}
export function createCliUsageLimitRecoveryActionDeps(
  params: CliActionDepsParams,
  { callMachineAction, callSessionRpcForTransport, normalizeStringValue, readTransportSessionOwnerMetadata, resolveTransportForSession }: Readonly<{
    callMachineAction: CliMachineActionCall;
    callSessionRpcForTransport: (transport: ResolvedSessionTransport, methodSuffix: string, request: unknown, signal?: AbortSignal, timeoutMs?: number | null) => Promise<unknown>;
    normalizeStringValue: (value: unknown) => string | null;
    readTransportSessionOwnerMetadata: (transport: ResolvedSessionTransport) => ReturnType<typeof tryDecryptSessionOwnerMetadataView>;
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

    // Received work for another person already runs as their Account. Without it, the installed Account cannot stand in.
    const { resolveReceivedSessionRequester } = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
    if (resolveReceivedSessionRequester(context) === 'unavailable') {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult(
        { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }, { sessionId });
    }

    const transport = await resolveTransportForSession(sessionId);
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

    const metadata = readTransportSessionOwnerMetadata(transport);
    const [{ readRuntimeAuthUsageLimitRecoveryAttemptId }, { readLatestUsageLimitFailureIssue }] = await Promise.all([import("@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl"), import("@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue")]);
    const daemonOwnedCheck = operation === 'checkNow' && readRuntimeAuthUsageLimitRecoveryAttemptId(metadata, readLatestUsageLimitFailureIssue(transport.rawSession)) !== null;
    if (transport.rawSession.active === true && !daemonOwnedCheck) {
      return normalizeSessionUsageLimitRecoveryOperationResultV1(await callSessionRpcForTransport(
        transport,
        operation === 'enable'
          ? SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE
          : operation === 'cancel'
            ? SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL
            : operation === 'consumeResetCredit'
              ? SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT
              : SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW,
        request,
      ), { sessionId: transport.sessionId });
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

    const [method, effectActionId] = operation === 'enable'
      ? [RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, 'session.usageLimit.waitResume.enable']
      : operation === 'cancel'
        ? [RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, 'session.usageLimit.waitResume.cancel']
        : operation === 'consumeResetCredit'
          ? [RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT, 'session.usageLimit.consumeResetCredit']
          : [RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, 'session.usageLimit.checkNow'];
    const { normalizeUsageLimitRecoveryOperationResult, projectUsageLimitRecoveryMachineFailure } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
    let result: unknown;
    try {
      result = await callMachineAction({
        machineId,
        method,
        request,
        effectActionId,
        ...(serverId ? { serverId } : {}),
        ...(context ? { context, authority: context.authority ?? 'account_automation' } : {}),
        ...(context?.signal ? { signal: context.signal } : {}),
      });
    } catch (error) {
      context?.signal?.throwIfAborted();
      return normalizeUsageLimitRecoveryOperationResult(projectUsageLimitRecoveryMachineFailure(error), { sessionId: transport.sessionId });
    }
    // The local handler also returns private metadata for its scheduler. Action output only carries the public result.
    return normalizeSessionUsageLimitRecoveryOperationResultV1(readMachineActionRpcResult(result), { sessionId: transport.sessionId });
  };
  return {

    sessionUsageLimitWaitResumeEnable: async ({ sessionId, issueFingerprint, remember, resumePromptMode, ...caller }) => {
      if (!await isUsageLimitRecoveryEnabled()) {
        const [{ normalizeUsageLimitRecoveryOperationResult }, { usageLimitRecoveryDisabledResult }] = await Promise.all([import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult"), import("@/features/usageLimitRecoveryFeatureGate")]);
        return normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), { sessionId });
      }
      const normalizedResumePromptMode = readResumePromptMode(resumePromptMode);
      const request = {
        sessionId,
        ...(typeof issueFingerprint === 'string' ? { issueFingerprint } : {}),
        ...(remember === true ? { rememberPreference: true } : {}),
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
