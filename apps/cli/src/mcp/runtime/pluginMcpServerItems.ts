import { McpServerCatalogEntryV1Schema, parseMcpPluginItemIdV1, projectMcpPluginItemMetadataV1, type McpPluginItemV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import type { ResolvedMcpServerContribution } from '@/plugins/projection/registry/types';

/** Dynamic URLs are replaced by the owning hosted attachment before materialization. */
export const UNATTACHED_PLUGIN_MCP_URL = 'http://127.0.0.1';

export async function readPluginMcpServerMetadata(serverId?: string) {
  const target = serverId ? parseMcpPluginItemIdV1(serverId) : null;
  if (serverId && !target) return [];
  const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
  const registry = await resolveMergedContributionRegistry();
  return (registry.mcpServers ?? []).flatMap(entry => {
    if (!entry.pluginId || (target && (entry.pluginId !== target.pluginId || entry.definition.id !== target.localId))) return [];
    const activation = registry.activationTargets.find(target => target.pluginId === entry.pluginId);
    const displayName = activation?.manifest.displayName;
    return [projectMcpPluginItemMetadataV1({ pluginId: entry.pluginId,
      pluginName: typeof displayName === 'string' ? displayName : displayName?.fallback ?? entry.pluginId,
      server: entry.definition })];
  });
}

export function projectPluginMcpServerItems(input: Readonly<{
  activePlugins: readonly ResolvedMcpServerContribution[];
  catalog: Pick<McpServerCatalogV1, 'bindings' | 'pluginServers'>;
}>): McpPluginItemV1[] {
  return input.activePlugins.map(contribution => {
    if (!contribution.pluginId) throw new Error('Plugin MCP declaration has no owning plugin');
    const { definition, pluginId } = contribution;
    const metadata = projectMcpPluginItemMetadataV1({ pluginId, pluginName: pluginId, server: definition });
    const { id: itemId, name, title, description, remote } = metadata;
    const transport = definition.kind === 'static' ? definition.transport : null;
    const config = McpServerCatalogEntryV1Schema.parse({ id: itemId, name, title, description,
      transport: transport?.kind === 'stdio' ? 'stdio' : 'http',
      // The declaration identifies the program. The selected attachment supplies its launch configuration.
      ...(transport?.kind === 'stdio' ? { stdio: { command: transport.executable.id, args: transport.args ?? [] } }
        : { remote: { url: transport?.kind === 'http' ? transport.url : UNATTACHED_PLUGIN_MCP_URL, ...remote, headers: {} } }),
      env: {},
      ...input.catalog.pluginServers?.[itemId], createdAt: 0, updatedAt: 0,
    });
    return { itemId, name, ...(title ? { title } : {}), config,
      rules: input.catalog.bindings.filter(rule => rule.serverId === itemId) };
  });
}
