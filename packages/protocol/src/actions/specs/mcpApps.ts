import { McpAppJsonObjectV1Schema, McpAppResourceReadInputV1Schema, McpAppResourceReadOutputV1Schema, McpAppToolCallInputV1Schema } from '../../mcp/apps/mcpAppSessionV1.js';
import { MCP_APP_RESOURCE_READ_ACTION_ID_V1, MCP_APP_TOOL_CALL_ACTION_ID_V1 } from '../actionIds.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';

const common = {
  requiredAuthority: 'present_user', executionPlacement: 'session', placements: [],
  approval: { result: 'none' },
  surfaces: { ui: true, cli: false, agent: false, mcp: false, rpc: false, voice: false },
} as const;

export const MCP_APP_ACTION_SPECS_V1 = lazyActionSpecArray(() => [
  { ...common, id: MCP_APP_RESOURCE_READ_ACTION_ID_V1, title: 'Read MCP App resource',
    description: 'Read the interface for a completed Session MCP tool.',
    safety: 'safe', sideEffectClass: 'read',
    inputSchema: McpAppResourceReadInputV1Schema, outputSchema: McpAppResourceReadOutputV1Schema,
  },
  { ...common, id: MCP_APP_TOOL_CALL_ACTION_ID_V1, title: 'Call MCP App tool',
    description: 'Call a tool on the MCP server that supplied the mounted interface.',
    safety: 'danger', sideEffectClass: 'external', changesAccount: false,
    inputSchema: McpAppToolCallInputV1Schema, outputSchema: McpAppJsonObjectV1Schema,
  },
] as const satisfies readonly PreNormalizedActionSpec[]);
