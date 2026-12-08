import type { McpServerConfig } from '@/agent';
import { managedMcpDirectEndpoint } from '@/mcp/servers/managedMcpDirectEndpoint';

export type ClaudeRemoteMcpServerConfig = Readonly<{ type: 'http' | 'sse'; url: string }>;
export type ClaudeMcpServerConfig = McpServerConfig | ClaudeRemoteMcpServerConfig;

/**
 * The MCP server map handed to Claude Code (`--mcp-config` and the Agent SDK `mcpServers` option).
 *
 * Claude Code connects to HTTP and SSE servers itself, so an entry that carries a direct endpoint
 * can be delivered as that URL instead of as a stdio bridge command. Organizations that restrict
 * Claude Code's MCP servers by policy can allow a URL pattern; a bridge command embeds the install
 * path and a per-session port and cannot be matched.
 */
export function projectClaudeMcpServers(
    servers: Readonly<Record<string, McpServerConfig>>,
    opts: Readonly<{ preferDirectEndpoints: boolean }>,
): Record<string, ClaudeMcpServerConfig> {
    const projected: Record<string, ClaudeMcpServerConfig> = {};
    for (const [name, config] of Object.entries(servers)) {
        const direct = opts.preferDirectEndpoints ? config[managedMcpDirectEndpoint] : undefined;
        projected[name] = direct ? { type: direct.transport, url: direct.url } : config;
    }
    return projected;
}
