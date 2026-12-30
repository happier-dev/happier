import type { McpServerCatalogEntryV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import type { ResolvedSessionMcpTransport } from '../runtimeTypes';

/**
 * Applies the selected plugin program or endpoint to the catalog row. The endpoint's own
 * credential headers replace any same-named configured header, so they travel through the
 * canonical remote materializer (private bridge config file), never argv or MCP config env.
 */
export function applyAttachedPluginMcpTransport<Selected extends Readonly<{ config: McpServerCatalogEntryV1 }>>(
    selected: Selected,
    transport: ResolvedSessionMcpTransport,
): Selected {
    if (transport.kind === 'stdio' && transport.config) {
        const env = Object.fromEntries(Object.entries(transport.env ?? {}).map(([key, v]) => [key, { t: 'literal' as const, v }]));
        return { ...selected, config: { ...selected.config, stdio: transport.config, env } };
    }
    if (transport.kind !== 'http' && transport.kind !== 'sse') return selected;
    const remote = selected.config.remote!;
    const attached = Object.entries(transport.headers ?? {});
    const replaced = new Set(attached.map(([name]) => name.toLowerCase()));
    const headers = {
        ...Object.fromEntries(Object.entries(remote.headers).filter(([name]) => !replaced.has(name.toLowerCase()))),
        ...Object.fromEntries(attached.map(([name, value]) => [name, { t: 'literal' as const, v: value }])),
    };
    return { ...selected, config: { ...selected.config, remote: { ...remote, url: transport.url, headers } } };
}
