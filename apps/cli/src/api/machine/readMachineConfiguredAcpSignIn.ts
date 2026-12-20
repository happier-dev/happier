import { areSameAgentRoutingIdentity } from '@happier-dev/agents';
import { AcpCatalogUnavailableError, resolveConfiguredAcpAgentSelection, resolveConfiguredAcpBackendFromAccountSettings } from '@/agent/acp/catalog/configured/resolveBackend';
import type { RpcHandlerContext } from '../rpc/types';
import { readCurrentMachineAcpCatalog } from './readMachineAcpCatalog';

export async function readMachineConfiguredAcpSignIn(input: Readonly<{ agentId: string; definitionId: string }>, context?: RpcHandlerContext) {
  if (!context?.machineAdmission) return null;
  try {
    const selection = resolveConfiguredAcpAgentSelection(input.definitionId);
    if (!areSameAgentRoutingIdentity(input.agentId, selection.runtimeRoutingAgentId)) return null;
    const catalog = await readCurrentMachineAcpCatalog(context, 'sign-in');
    if (catalog?.status !== 'ready' || context.signal.aborted) return null;
    return resolveConfiguredAcpBackendFromAccountSettings({}, input.definitionId, catalog);
  } catch (error) {
    if (error instanceof AcpCatalogUnavailableError) return null;
    throw error;
  }
}
