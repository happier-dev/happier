import { DEFAULT_CONNECTED_SERVICE_QUOTA_FRESHNESS_MS } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { parseProviderContributionIdentityV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isCustodianMachineAdmission } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { createCliProviderConnectionsStore, createCliProviderConnectionsStoreForOperation } from '@/providers/settings/catalogStore';
import type { refreshActiveProviderConnectionsCatalog } from '@/providers/settings/hydrate';
import type { promoteSavedSecretWithProviderConnectionsCatalog } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { resolveAccountModelProjectionAgentV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';
import { isOriginalCliActionContext } from '@/session/actions/cliActionDeps/terminalClientActions';
import type { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';

/** CLI and daemon Account Actions supply transport to the same Protocol semantics. */
export function createCliAccountProviderActionExecuteV1(params: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  serverId?: string;
  operationContext?: SavedSecretOperationContextV1;
  isCredentialCurrent?(): boolean | Promise<boolean>;
  readDefinitions?: Parameters<typeof createAccountProviderActionExecuteV1>[0]['readDefinitions'];
  now?: () => number;
  preparedSavedSecret?: Parameters<typeof promoteSavedSecretWithProviderConnectionsCatalog>[0]['preparedSavedSecret'];
}>): ReturnType<typeof createAccountProviderActionExecuteV1> {
  const accountStorageDependencies = {
    readCredentials: async () => params.credentials,
    resolveBaseUrl: resolveServerHttpBaseUrl,
  };
  return (request, context, machineGrant) => runWithServerHttpBaseUrl(params.serverHttpBaseUrl, async (): Promise<ActionExecuteResult> => {
    const { prepareCliProviderConnectionsStore } = await import("@/providers/settings/catalogStore");
    const store = await prepareCliProviderConnectionsStore({ credentials: params.credentials,
      operationContext: params.operationContext, signal: context.signal, isCredentialCurrent: params.isCredentialCurrent });
    const demandsCatalog = request.actionId === 'providers.connections.create_contribution'
      || request.actionId === 'providers.connections.create_custom' || request.actionId === 'providers.connections.describe';
    const row = demandsCatalog ? await store.readRow() : undefined;
    if (row?.status === 'absent') {
      // First demand consumes the existing retained-source transfer owner. Mutation reads stay side-effect-free.
      const admitted = await store.readCatalog();
      if (admitted.status !== 'ready') return { ok: false, errorCode: 'provider_catalog_unavailable',
        error: 'provider_catalog_unavailable', details: admitted };
    }
    let wroteCatalog = false;
    const execute = createAccountProviderActionExecuteV1({
      assertCurrent: () => store.assertCurrent(),
      // If the row already existed, this operation's admission just read it.
      // An absent row may have been initialized, so it requires the settled revision.
      readCatalog: () => store.readCatalogForMutation(row?.status === 'absent' ? undefined : row),
      writeCatalog: async value => {
        if (!params.preparedSavedSecret) {
          const repairOwnerEnvelope = request.actionId === PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1.update
            && isOriginalCliActionContext(context);
          const result = await store.mutateCatalog(value, repairOwnerEnvelope);
          wroteCatalog = result.status === 'updated';
          return result;
        }
        const { promoteSavedSecretWithProviderConnectionsCatalog } = await import("@/settings/secrets/hydrateSavedSecretCatalog");
        const result = await promoteSavedSecretWithProviderConnectionsCatalog({ credentials: params.credentials,
          preparedSavedSecret: params.preparedSavedSecret, providerConnections: value,
          operationContext: params.operationContext, signal: context.signal });
        if (result.status === 'applied') { wroteCatalog = true; return { status: 'updated' as const }; }
        if (result.status === 'conflict') throw createProviderErrorV1('provider_connection_changed');
        if (result.status === 'outcome_unknown') throw Object.assign(new Error('Provider mutation outcome is unknown'), { code: 'outcome_unknown' });
        throw createProviderErrorV1('provider_secret_unavailable');
      },
      readDefinitions: async contributionKeys => {
        if (params.readDefinitions) {
          const definitions = await params.readDefinitions(contributionKeys);
          await store.verifyCurrent();
          return definitions;
        }
        const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/merged');
        const { providersByContributionKey, pluginEnablementById } = await resolveMergedContributionRegistry({
          contributionDomain: 'providers', providerContributionKeys: contributionKeys,
          accountStorageDependencies, signal: context.signal,
        });
        await store.verifyCurrent();
        for (const contributionKey of contributionKeys ?? []) {
          const provider = parseProviderContributionIdentityV1(contributionKey);
          if (!provider || providersByContributionKey.has(provider.canonicalKey)) continue;
          const enablement = pluginEnablementById?.[provider.identity.pluginId];
          if (!enablement?.unavailableCode) continue;
          const { createPluginEnablementUnavailableError } = await import('@/plugins/projection/registry/builtIn/enablement');
          throw createPluginEnablementUnavailableError(enablement);
        }
        return [...providersByContributionKey].map(([contributionKey, contribution]) => ({
          contributionKey, definition: contribution.definition, provenance: contribution.provenance,
        }));
      },
      readAgentProviderRequirements: agentTargetKey => resolveAccountModelProjectionAgentV1(agentTargetKey, async target => {
        const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/merged');
        const projection = await resolveMergedContributionRegistry({
          ...(target.kind === 'backend' ? {} : { agentIdentity: target.identity }),
          accountStorageDependencies, signal: context.signal,
        });
        const { readAgentRoutingIdForContributionIdentity, indexAgentRoutingIdsByContributionIdentity } = await import("@/plugins/projection/registry/agentRoutingIdentity");
        const agentId = target.kind === 'backend' ? target.backendId : readAgentRoutingIdForContributionIdentity(
          indexAgentRoutingIdsByContributionIdentity([...projection.agentDefinitionsById.values()]), target.identity);
        await store.verifyCurrent();
        return agentId ? projection.agentDefinitionsById.get(agentId)?.definition ?? null : null;
      }, async () => {
        if (params.operationContext?.settingsWithheld) return null;
        const { createCliAcpCatalogStore } = await import('@/agent/acp/catalog/acpCatalogStore');
        return createCliAcpCatalogStore({ credentials: params.credentials, operationContext: params.operationContext, signal: context.signal }).readCatalog();
      }),
      usage: {
        staleAfterMs: DEFAULT_CONNECTED_SERVICE_QUOTA_FRESHNESS_MS,
        async read(request) {
          const admission = params.operationContext?.machineAdmission ?? context.machineAdmission;
          if (admission && !isCustodianMachineAdmission(admission)) {
            return { status: 'error', error: createProviderErrorV1('provider_not_enabled_on_machine',
              request.connectedAccount ? { connectedAccountTarget: { kind: 'account', account: request.connectedAccount.account } }
                : { connectionId: request.connectionId }) };
          }
          const { readCliAccountProviderUsage } = await import('./accountProviderUsage');
          return readCliAccountProviderUsage({
            ...params,
            serverId: params.serverId ?? context.serverId ?? params.serverHttpBaseUrl,
            verifyCurrent: store.verifyCurrent,
          }, request);
        },
      },
      now: params.now ?? Date.now,
    });
    const result = await execute(request, context, machineGrant);
    if (!wroteCatalog) await store.verifyCurrent();
    if (result.ok && wroteCatalog) {
      try {
        if (params.isCredentialCurrent && !await params.isCredentialCurrent()) return result;
        const { refreshActiveProviderConnectionsCatalog } = await import("@/providers/settings/hydrate");
        await refreshActiveProviderConnectionsCatalog({ credentials: params.credentials,
          operationContext: params.operationContext, signal: context.signal,
          isCredentialCurrent: params.isCredentialCurrent }, { afterChange: true });
      } catch { /* Projection failure or Account retirement cannot erase the durable row receipt. */ }
    }
    return result;
  });
}
