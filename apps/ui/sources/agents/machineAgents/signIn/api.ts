import { AGENT_SIGN_IN_PREPARE_RPC_METHOD, AGENT_SIGN_IN_STATUS_RPC_METHOD, AgentSignInPrepareRequestSchema, AgentSignInPrepareResponseSchema, AgentSignInStatusRequestSchema, AgentSignInStatusResponseSchema, type AgentSignInPrepareRequest } from '@happier-dev/protocol/daemon/agentSignIn';
import { startMachineAgentSignIn, restartMachineAgentSignIn, cancelMachineAgentSignIn, type AgentSignInNativeLaunchReview } from '@happier-dev/protocol/daemon/startAgentSignIn';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { runConnectedAccountAuthenticationCommand } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import { machineTerminalEnsure, machineTerminalClose, machineTerminalList } from '@/sync/ops/machineTerminal';

export type AgentSignInTarget = Readonly<{ serverId?: string | null; machineId: string; signal?: AbortSignal }>;

export async function prepareAgentSignInRpc(target: AgentSignInTarget, input: AgentSignInPrepareRequest) {
  const payload = AgentSignInPrepareRequestSchema.parse(input);
  return AgentSignInPrepareResponseSchema.parse(await machineRpcWithServerScope<unknown, typeof payload>({
    serverId: target.serverId, machineId: target.machineId, signal: target.signal,
    method: AGENT_SIGN_IN_PREPARE_RPC_METHOD, payload,
  }));
}

export async function checkAgentSignInRpc(target: AgentSignInTarget, agentId: string, definitionId?: string) {
  const payload = AgentSignInStatusRequestSchema.parse({ agentId, ...(definitionId === undefined ? {} : { definitionId }) });
  return AgentSignInStatusResponseSchema.parse(await machineRpcWithServerScope<unknown, typeof payload>({
    serverId: target.serverId, machineId: target.machineId, signal: target.signal,
    method: AGENT_SIGN_IN_STATUS_RPC_METHOD, payload,
  }));
}

export async function startAgentSignInRpc(
  target: AgentSignInTarget,
  { terminalId, ...input }: AgentSignInPrepareRequest & { terminalId?: string },
  onNativeTerminalChanged?: (terminalId: string | null) => void,
  reviewNativeSignInLaunch?: (review: AgentSignInNativeLaunchReview) => Promise<boolean>,
) {
  const operations: Parameters<typeof restartMachineAgentSignIn>[1] = {
    signal: target.signal,
    ...(reviewNativeSignInLaunch ? { reviewNativeSignInLaunch } : {}),
    prepare: (request) => prepareAgentSignInRpc(target, request),
    beginConnect: (command) => runConnectedAccountAuthenticationCommand({
      serverId: target.serverId ?? null, machineId: target.machineId, command, signal: target.signal,
    }),
    listTerminals: () => machineTerminalList(target.machineId, target),
    ensureTerminal: async (request) => {
      const ensured = await machineTerminalEnsure(target.machineId, request, { serverId: target.serverId });
      if (ensured.ok && !ensured.reused) onNativeTerminalChanged?.(ensured.terminalId);
      return ensured;
    },
    closeTerminal: async (id) => {
      const closed = await machineTerminalClose(target.machineId, { terminalId: id }, { serverId: target.serverId });
      if (closed.ok) onNativeTerminalChanged?.(null);
      return closed;
    },
  };
  if (terminalId !== undefined) {
    const { agentId, definitionId, launchId } = input;
    return await restartMachineAgentSignIn({ machineId: target.machineId, terminalId, agentId, definitionId, launchId }, operations);
  }
  return await startMachineAgentSignIn({ ...input, machineId: target.machineId }, operations);
}

export async function cancelAgentSignInRpc(target: AgentSignInTarget, agentId: string, terminalId: string, definitionId?: string) {
  return await cancelMachineAgentSignIn({ machineId: target.machineId, agentId, terminalId, definitionId }, {
    signal: target.signal,
    listTerminals: () => machineTerminalList(target.machineId, target),
    closeTerminal: (id) => machineTerminalClose(target.machineId, { terminalId: id }, target),
  });
}
