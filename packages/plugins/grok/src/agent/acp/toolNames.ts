import { isRecord } from '@happier-dev/plugin-sdk';
import type { AgentAcpToolNameResolver } from '@happier-dev/plugin-sdk/agents/runtime';

// `_acp` is the host's own note beside the tool's input.
const wrapperFields = new Set(['tool_name', 'tool_input', '_acp']);

export const resolveGrokAcpToolName: AgentAcpToolNameResolver = ({ input }) => {
  const { variant, tool_name: name, tool_input: toolInput, _acp: acp } = input;
  // The CreatePlan observation shares its tool id with the native plan review.
  if (Object.keys(input).length === 1 && isRecord(acp) && acp.title === 'CreatePlan' && acp.kind === 'think') {
    return 'ExitPlanMode';
  }
  // Grok wraps MCP calls in a tool that names the actual server and tool.
  // Permission offers can omit the tag. Then only the bare wrapper counts: a tool's own arguments may not name another tool.
  const isWrapper = variant === 'UseTool' || variant === 'MCPTool'
    || (isRecord(toolInput) && Object.keys(input).every(key => wrapperFields.has(key)));
  if (!isWrapper || typeof name !== 'string' || !/^.+__.+$/u.test(name)) return null;
  return { toolName: `mcp__${name}`, input: isRecord(toolInput) ? toolInput : {} };
};
