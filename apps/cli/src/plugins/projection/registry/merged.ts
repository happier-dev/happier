import type { AccountPluginDeclarationCensus } from '@/plugins/availability/accountReads';
import type { createMergedContributionRegistry, createResolvedContributionRegistry } from './createResolvedContributionRegistry';
import type { ResolvedContributionRegistry } from './types';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol';
import type { AccountPluginDataStorageHostDependencies } from '@/plugins/runtime/context/accountPluginDataStorage';

/** One standalone registry owner; selections reuse admission and replacement semantics. */
export async function resolveMergedContributionRegistry(
  params?: Readonly<{ happyHomeDir?: string; pluginIds?: readonly string[]; providerContributionKeys?: readonly string[]; contributionDomain?: 'providers'; agentIdentity?: PluginContributionIdentityV1;
    accountStorageDependencies?: Pick<AccountPluginDataStorageHostDependencies, 'readCredentials' | 'resolveBaseUrl'>;
    onDeclarationCensus?: (census: AccountPluginDeclarationCensus) => void;
    signal?: AbortSignal;
  }>,
): Promise<ResolvedContributionRegistry> {
  const { createMergedContributionRegistry, createResolvedContributionRegistry } = await import('./createResolvedContributionRegistry');
  const selection = params?.agentIdentity ? { agentIdentity: params.agentIdentity, providerContributionKeys: params.providerContributionKeys }
    : params?.providerContributionKeys || params?.contributionDomain ? { providerContributionKeys: params.providerContributionKeys, contributionDomain: params.contributionDomain, pluginIds: params.pluginIds } : undefined;
  const { getResolvedContributionRegistry, readCurrentBundledPluginEnablement } = await import('./builtIn/snapshot');
  const pluginEnablementById = await readCurrentBundledPluginEnablement({ happyHomeDir: params?.happyHomeDir,
    accountStorageDependencies: params?.accountStorageDependencies,
    onDeclarationCensus: params?.onDeclarationCensus,
    signal: params?.signal,
    installedPluginIds: params?.agentIdentity ? [params.agentIdentity.pluginId] : params?.pluginIds ?? 'current',
  });
  const builtIn = selection
    ? createResolvedContributionRegistry((await import('./selected')).resolveSelectedBuiltInContributions({ ...selection, pluginEnablementById }))
    : params?.pluginIds !== undefined
    ? createResolvedContributionRegistry({
        ...(await import('./resolveBuiltInContributions')).resolveBuiltInContributions({ pluginIds: params.pluginIds, pluginEnablementById }),
        pluginEnablementById,
      })
    : getResolvedContributionRegistry({ pluginEnablementById });
  const { resolvePluginContributes } = await import('./resolvePluginContributions');
  const plugin = await resolvePluginContributes({
    happyHomeDir: params?.happyHomeDir,
    pluginIds: params?.pluginIds,
    providerContributionKeys: params?.providerContributionKeys,
    contributionDomain: params?.agentIdentity ? undefined : params?.contributionDomain,
    agentIdentity: params?.agentIdentity,
    pluginEnablementById,
    ...(!selection && params?.pluginIds === undefined ? { referenceGraph: { loadedPlugins: builtIn.pluginDeclarations ?? [],
      diagnosticsByPluginId: builtIn.pluginDiagnosticsByPluginId } } : {}),
    existingAgentIds: new Set(builtIn.agents.map(agent => agent.id)),
  });
  if (Object.keys(plugin).length !== 0) return createMergedContributionRegistry(plugin, builtIn);
  return Object.freeze({ ...builtIn,
    unavailablePlugins: builtIn.unavailablePlugins ?? Object.freeze([]),
    disabledActionIdentitiesByPluginId: builtIn.disabledActionIdentitiesByPluginId ?? Object.freeze({}),
    unavailableAgentPluginsByBackendId: builtIn.unavailableAgentPluginsByBackendId ?? Object.freeze({}),
  });
}
