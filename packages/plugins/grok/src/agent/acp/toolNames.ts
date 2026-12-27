import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpToolNameResolver } from '@happier-dev/plugin-sdk/agents/runtime';

/** Grok calls every MCP tool through one wrapper that names `server__tool`. Show and decide about the tool itself. */
export const resolveGrokAcpToolName: AgentAcpToolNameResolver = ({ input }) => {
  const { variant, tool_name: name, tool_input: toolInput } = input;
  if (variant !== 'UseTool' || typeof name !== 'string' || !/^.+__.+$/u.test(name)) return null;
  return { toolName: `mcp__${name}`, input: isRecord(toolInput) ? toolInput : {} };
};
