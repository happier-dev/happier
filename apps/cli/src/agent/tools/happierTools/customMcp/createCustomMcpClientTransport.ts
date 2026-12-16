import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { createOutboundMcpStdioTransport, type OutboundMcpPeer } from '@/mcp/bridges/outboundMcpTransport';
import { prepareHostMcpStdioTransport, type PrepareMcpStdioTransport } from '@/mcp/runtime/supervisedStdioTransport';
import { buildScopedProcessEnv, type ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';

import type { McpServerConfig } from '@/agent';

export async function createCustomMcpClientTransport(
  config: McpServerConfig,
  processEnv: ProcessEnvInput,
  options: OutboundMcpPeer & Readonly<{ prepareTransport?: PrepareMcpStdioTransport }>,
): Promise<Transport> {
  options.signal?.throwIfAborted();
  const prepared = options.prepareTransport ? await options.prepareTransport(config, options.signal)
    : await prepareHostMcpStdioTransport({ command: config.command, args: config.args,
      environment: buildScopedProcessEnv({ baseEnv: processEnv, explicitEnv: config.env }), signal: options.signal });
  try {
    options.signal?.throwIfAborted();
    prepared.stderr?.resume();
    return createOutboundMcpStdioTransport(prepared.transport, options);
  } catch (error) {
    await prepared.transport.close();
    throw error;
  }
}
