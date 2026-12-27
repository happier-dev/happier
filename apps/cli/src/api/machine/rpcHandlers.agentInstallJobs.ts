import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonAgentInstallStartRequestSchema, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallCancelRequestSchema, DaemonAgentInstallListRequestSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { getDaemonAgentInstallJobOwner, type AgentInstallJobOwner } from '@/capabilities/installJobs/agentInstallJobOwner';
import type { RpcHandlerRegistrar, RpcHandlerContext } from '../rpc/types';
import { readCurrentMachineAcpCatalog } from './readMachineAcpCatalog';
import { readMemberAgentInstallExecutor, type MemberAgentInstallExecutionDeps } from '@/capabilities/installJobs/memberInstallExecution';
import { projectAgentIsolationLaunchRefusal } from '@/daemon/agentIsolation/agentIsolationLaunchRefusal';
import { logger } from '@/ui/logger';

export function registerMachineAgentInstallJobRpcHandlers(params: { rpcHandlerManager: RpcHandlerRegistrar; owner?: AgentInstallJobOwner;
  deps?: MemberAgentInstallExecutionDeps }): void {
  const owner = params.owner ?? getDaemonAgentInstallJobOwner();
  const invalid = { ok: false as const, errorCode: 'invalid_request' as const, error: 'Invalid agent install job request' };
  const unavailable = { ok: false as const, errorCode: 'install_unavailable' as const, reason: 'account_unconfirmed' as const,
    error: 'Agent jobs require current Account admission.' };
  const memberUnavailable = { ok: false as const, errorCode: 'member_install_unavailable' as const,
    error: 'Agent installation requires available isolated member execution on Linux.' };
  const admittedAccount = async (context?: RpcHandlerContext): Promise<string | null> => {
    if (!context?.machineAdmission || context.signal.aborted
      || !context.verifyMachineAdmissionCurrent) return null;
    try { return await context.verifyMachineAdmissionCurrent() && !context.signal.aborted ? context.machineAdmission.actorAccountId : null; }
    catch { return null; }
  };
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_AGENTS_INSTALL_START, async (raw: unknown, context?: RpcHandlerContext) => {
    const parsed = DaemonAgentInstallStartRequestSchema.safeParse(raw);
    if (!parsed.success) return invalid;
    const accountId = await admittedAccount(context);
    // Contextless calls are local owner APIs. Every transported call consumes
    // verified ingress, including built-in Agent jobs and their later reads.
    if (context && !accountId || parsed.data.definitionId !== undefined && !accountId) return unavailable;
    if (parsed.data.intent === 'uninstall' && context?.machineAdmission?.role !== 'manage' && context) return unavailable;
    let executeMember: Awaited<ReturnType<typeof readMemberAgentInstallExecutor>>;
    try {
      executeMember = accountId ? await readMemberAgentInstallExecutor(context!, params.deps) : undefined;
    } catch (error) {
      context!.signal.throwIfAborted();
      const refusal = projectAgentIsolationLaunchRefusal(error);
      if (!refusal) throw error;
      const cause = refusal.agentIsolationRefusal;
      logger.warnLocalFile('[Agent Install] Member execution unavailable', {
        reason: cause?.reason ?? refusal.code, phase: cause?.phase, readinessCode: cause?.readinessCode,
        reasonCode: cause?.reasonCode, operationErrorCode: cause?.operationErrorCode,
        nativeFailure: cause?.nativeFailure, probeCheck: cause?.probeFailure?.check,
      });
      return cause ? { ...memberUnavailable, details: { agentIsolationRefusal: cause } } : memberUnavailable;
    }
    if (executeMember === null) return memberUnavailable;
    const account = accountId ? { accountId, ...(executeMember ? { executeMember } : {}) } : undefined;
    const start = async (selectedAccount: Parameters<AgentInstallJobOwner['startWithOwnership']>[1] = account) => {
      await owner.waitForAdmission(context?.signal);
      const started = owner.startWithOwnership(parsed.data, selectedAccount);
      if (!started.ok) return started;
      const { created, ...response } = started;
      if (!parsed.data.waitForTerminal) return response;
      const signal = context?.signal;
      const cancelled = { ok: false as const, errorCode: 'cancelled' as const, error: 'Agent install wait cancelled.' };
      const waitCancelled = Promise.withResolvers<typeof cancelled>();
      const onAbort = () => {
        if (created) void owner.cancel({ jobId: response.jobId }, selectedAccount?.accountId);
        else waitCancelled.resolve(cancelled);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      try {
        const completion = owner.read({ jobId: response.jobId, cursor: 0, waitForTerminal: true }, selectedAccount?.accountId);
        const terminal = signal && !created ? await Promise.race([completion, waitCancelled.promise]) : await completion;
        if (!terminal.ok) return terminal;
        if (terminal.outcome?.kind === 'failed') return { ok: false as const,
          errorCode: terminal.outcome.code === 'cancelled' ? 'cancelled' as const : 'native_effect_failed' as const,
          error: terminal.outcome.message, details: { jobId: started.jobId, outcome: terminal.outcome } };
        return response;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    };
    if (parsed.data.definitionId !== undefined) {
      if (!accountId) return unavailable;
      const isGuest = accountId !== context!.machineAdmission!.custodianAccountId;
      if (isGuest || parsed.data.intent !== 'uninstall') {
        // Registry Add writes the Account row before START. The custodian's
        // background observation can still predate that write, just like a guest's.
        // Capture the pin through the same hydration owner before admitting work.
        const catalog = await readCurrentMachineAcpCatalog(context!, 'install');
        if (!catalog || isGuest && catalog.status !== 'ready' || await admittedAccount(context) !== accountId) return unavailable;
        return start({ ...account!, catalog });
      }
    }
    return start();
  });
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_AGENTS_INSTALL_READ, async (raw: unknown, context?: RpcHandlerContext) => {
    const parsed = DaemonAgentInstallReadRequestSchema.safeParse(raw);
    const accountId = await admittedAccount(context);
    if (context && !accountId || parsed.success && owner.isDefinitionJob(parsed.data.jobId) && !accountId) return unavailable;
    return parsed.success ? await owner.read(parsed.data, accountId ?? undefined, context?.sendAgentInstallJobUpdate
      ? { signal: context.signal, send: context.sendAgentInstallJobUpdate } : undefined) : invalid;
  });
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL, async (raw: unknown, context?: RpcHandlerContext) => {
    const parsed = DaemonAgentInstallCancelRequestSchema.safeParse(raw);
    const accountId = await admittedAccount(context);
    if (context && !accountId || parsed.success && owner.isDefinitionJob(parsed.data.jobId) && !accountId) return unavailable;
    return parsed.success ? await owner.cancel(parsed.data, accountId ?? undefined) : invalid;
  });
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST, async (raw: unknown, context?: RpcHandlerContext) => {
    const parsed = DaemonAgentInstallListRequestSchema.safeParse(raw);
    if (!parsed.success) return invalid;
    const accountId = await admittedAccount(context);
    if (context && !accountId) return unavailable;
    return owner.list(accountId ?? undefined);
  });
}
