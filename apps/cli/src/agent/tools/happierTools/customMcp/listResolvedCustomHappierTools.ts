import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PrepareMcpStdioTransport } from '@/mcp/runtime/supervisedStdioTransport';
import type { McpServerToolPolicyV1, McpServerToolsSnapshotV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { resolveMcpToolDecisionV1 } from '@happier-dev/protocol/mcp/servers/tools/resolveMcpToolDecisionV1';

import type { McpServerConfig } from '@/agent';

export type ResolvedCustomHappierTool = Readonly<{
  source: string;
  name: string;
  description?: string;
  inputSchema?: unknown;
}>;

export type ResolvedCustomHappierToolWarning = Readonly<{
  source: string;
  error: string;
}>;

export type CustomMcpDiscoverySettings = Readonly<{
  /** The person's own names for the server; plugin settings carry none. */
  name?: string;
  title?: string;
  tools?: McpServerToolPolicyV1;
  toolsSnapshot?: Readonly<{ tools: readonly Pick<McpServerToolsSnapshotV1['tools'][number], 'name' | 'description' | 'visibility'>[] }>;
}>;

export function isExposedCustomMcpTool(policy: McpServerToolPolicyV1 | undefined, toolName: string): boolean {
  return resolveMcpToolDecisionV1({ policy, toolName, permissionMode: 'default' }).exposed;
}

export function projectDiscoveredCustomMcpTools(
  source: string,
  tools: readonly Omit<ResolvedCustomHappierTool, 'source'>[],
  policy: McpServerToolPolicyV1 | undefined,
): ResolvedCustomHappierTool[] {
  return tools.filter(tool => isExposedCustomMcpTool(policy, tool.name)).map(tool => ({
    source,
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
  }));
}

async function listServerTools(serverName: string, config: McpServerConfig, baseEnv: NodeJS.ProcessEnv, signal?: AbortSignal,
  prepareTransport?: PrepareMcpStdioTransport): Promise<ResolvedCustomHappierTool[]> {
  const [{ Client }, { createCustomMcpClientTransport }] = await Promise.all([
    import('@/mcp/sdk/client'),
    import('./createCustomMcpClientTransport'),
  ]);
  const clientInfo = { name: 'happier-tools-list', version: '1.0.0' };
  const capabilities = {};
  const transport = await createCustomMcpClientTransport(config, baseEnv, { clientInfo, capabilities, signal, prepareTransport });
  const client = new Client(clientInfo, { capabilities, listMaxPages: 0 });

  try {
    await client.connect(transport, signal ? { signal } : undefined);
    const listed = await client.listTools(undefined, signal ? { signal } : undefined);
    return listed.tools.map((tool) => ({
        source: serverName,
        name: tool.name,
        ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
      }));
  } finally {
    try { await client.close(); } finally { await transport.close(); }
  }
}

export async function listResolvedCustomHappierTools(params: Readonly<{
  mcpServers: Record<string, McpServerConfig>;
  processEnv?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  prepareTransport?: PrepareMcpStdioTransport;
  settingsByName?: Readonly<Record<string, CustomMcpDiscoverySettings>>;
}>): Promise<Readonly<{
  tools: ReadonlyArray<ResolvedCustomHappierTool>;
  warnings: ReadonlyArray<ResolvedCustomHappierToolWarning>;
}>> {
  params.signal?.throwIfAborted();
  const entries = Object.entries(params.mcpServers).filter(([serverName]) => serverName !== 'happier');
  const results = await Promise.allSettled(entries.map(async ([serverName, config]) => {
    const settings = params.settingsByName?.[serverName];
    const listed = settings?.toolsSnapshot?.tools ?? await listServerTools(serverName, config,
      params.processEnv ?? sessionProcessEnvironment(), params.signal, params.prepareTransport);
    return projectDiscoveredCustomMcpTools(serverName, listed, settings?.tools);
  }));
  params.signal?.throwIfAborted();
  const tools: ResolvedCustomHappierTool[] = [];
  const warnings: ResolvedCustomHappierToolWarning[] = [];
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') {
      tools.push(...result.value);
      continue;
    }
    const error: unknown = result.reason;
    if (error instanceof PluginError) throw error;
    warnings.push({ source: entries[index]![0], error: error instanceof Error ? error.message : String(error) });
  }
  return { tools, warnings };
}
