import type { AgentId } from '@happier-dev/agents';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { ConnectedServiceBindingsV2, SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol';

import { resolveCatalogAgentConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { parseConnectedServicesLaunchAuth, resolveCliConnectedServicesLaunchBindings } from '@/cli/connectedServicesLaunchAuth';
import type { StoredCredentials } from '@/persistence';
import { resolveActiveSessionSpawnConnectedServicesDefaultsPayload } from '@/session/services/spawnConnectedServicesDefaults';

export async function resolveDirectCliConnectedServiceBindings(params: Readonly<{
  agentId: AgentId;
  credentials: StoredCredentials;
  modelSelection?: SessionModelSelection;
  authRaw: string | undefined;
  authJsonRaw: string | undefined;
  signal?: AbortSignal;
}>): Promise<Readonly<{
  connectedServices: ConnectedServiceBindingsV2;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
}> | null> {
  if (params.authJsonRaw === undefined && parseConnectedServicesLaunchAuth(params.authRaw ?? 'default').kind === 'default') {
    return await resolveActiveSessionSpawnConnectedServicesDefaultsPayload(params);
  }

  const connectedServices = await resolveCliConnectedServicesLaunchBindings({
    authRaw: params.authRaw,
    authJsonRaw: params.authJsonRaw,
    supportedServiceIds: resolveCatalogAgentConnectedAccountServiceIds(params.agentId),
    defaultDisposition: { kind: 'native' },
    listInventory: async () => {
      const [{ createCliActionExecutorFromCredentials }, { normalizeActionExecuteResult }] = await Promise.all([
        import('@/session/actions/createCliActionExecutorFromCredentials'),
        import('@/cli/commands/session/shared/normalizeActionExecuteResult'),
      ]);
      const executor = createCliActionExecutorFromCredentials({ credentials: params.credentials });
      const result = normalizeActionExecuteResult(await executor.execute(
        'sessions.spawn.connected_services.list',
        { agentId: params.agentId, includeUnavailable: false, includeDefaults: false },
        { surface: 'cli', defaultSessionId: null },
      ));
      if (!result.ok) {
        const { HappierActionError } = await import('@happier-dev/sdk');
        throw new HappierActionError(result.errorCode, result.errorMessage ?? result.errorCode, result.details);
      }
      return result.data ?? null;
    },
  });
  return connectedServices ? { connectedServices } : null;
}
