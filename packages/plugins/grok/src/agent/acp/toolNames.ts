import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpToolNameResolver } from '@happier-dev/plugin-sdk/agents/runtime';

// `_acp` is the host's own note beside the tool's input.
const wrapperFields = new Set(['tool_name', 'tool_input', '_acp']);

/** Grok calls every MCP tool through one wrapper that names `server__tool`. Show and decide about the tool itself. */
export const resolveGrokAcpToolName: AgentAcpToolNameResolver = ({ input }) => {
  const { variant, tool_name: name, tool_input: toolInput } = input;
  // Permission offers can omit the tag. Then only the bare wrapper counts: a tool's own arguments may not name another tool.
  const isWrapper = variant === 'UseTool' || variant === 'MCPTool'
    || (isRecord(toolInput) && Object.keys(input).every(key => wrapperFields.has(key)));
  if (!isWrapper || typeof name !== 'string' || !/^.+__.+$/u.test(name)) return null;
  return { toolName: `mcp__${name}`, input: isRecord(toolInput) ? toolInput : {} };
};
