import { describe, expect, it } from 'vitest';
import { MCP_APP_ACTION_IDS_V1 } from '../../actions/actionIds.js';
import { AGENT_ACTION_EXCLUSION_REASONS } from '../../actions/actionSpecNormalization.js';
import { getActionSpec, listActionSpecMcpToolBindings, SignedRootActionIdSchema } from '../../actions/actionSpecs.js';
import { INTERNAL_ACTION_REASONS, PluginInvocableActionIdSchema } from '../../actions/pluginActionSurface.js';
import { MCP_APP_TOOL_ITEM_META_KEY, readMcpAppToolResultV1 } from './mcpAppSessionV1.js';

describe('Session MCP Apps', () => {
  it('only exposes the host app Actions on UI after Action normalization', () => {
    for (const id of MCP_APP_ACTION_IDS_V1) {
      const { requiredAuthority, surfaces } = getActionSpec(id);
      expect(requiredAuthority).toBe('present_user');
      expect(Object.keys(surfaces).filter(surface => surfaces[surface as keyof typeof surfaces])).toEqual(['ui']);
      expect(listActionSpecMcpToolBindings()).not.toContainEqual([expect.any(String), id]);
      expect(SignedRootActionIdSchema.safeParse(id).success).toBe(false);
      expect(PluginInvocableActionIdSchema.safeParse(id).success).toBe(false);
      expect(Object.entries(AGENT_ACTION_EXCLUSION_REASONS)).toContainEqual([id, INTERNAL_ACTION_REASONS[id]]);
    }
  });

  it('restores a wrapped MCP result without passing the host app reference to the guest', () => {
    const appRef = '9db8a755-5173-4f3d-af82-6de2a823f325';
    const result = { content: [{ type: 'text', text: 'ready' }], structuredContent: { count: 1 } };
    const call = { ok: true, result: { ...result, _meta: { [MCP_APP_TOOL_ITEM_META_KEY]: appRef, details: 1 } } };
    expect(readMcpAppToolResultV1({ content: JSON.stringify({ ok: true, result: call }) })).toEqual({
      appRef, result: { ...result, _meta: { details: 1 } },
    });
    expect(readMcpAppToolResultV1({ content: JSON.stringify(result) })).toBeNull();
  });

  it('restores a successful standard MCP result from a native MCP tool item', () => {
    const appRef = '9db8a755-5173-4f3d-af82-6de2a823f325';
    const result = { content: [{ type: 'text', text: 'ready' }], structuredContent: { count: 1 } };
    const payload = { ...result, _meta: { [MCP_APP_TOOL_ITEM_META_KEY]: appRef } };
    expect(readMcpAppToolResultV1(payload)).toEqual({ appRef, result });
    expect(readMcpAppToolResultV1({ ...payload, isError: true })).toBeNull();
  });

  it('restores a managed shell result only for the tool and source recorded in the input', () => {
    const appRef = '9db8a755-5173-4f3d-af82-6de2a823f325';
    const result = { content: [{ type: 'text', text: 'ready' }] };
    const input = {
      _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'Bash', canonicalToolName: 'mcp__records__dashboard' },
      happierToolsShellBridge: { kind: 'call', source: 'records', tool: 'dashboard', rawCommand: 'happier tools call',
        sessionId: null, directory: null, argsJson: '{}', args: {}, json: true, agentBridge: true },
    };
    const stdout = (source: string, tool = 'dashboard') => ({ stdout: JSON.stringify({
      v: 1, kind: 'tools_call', ok: true,
      data: { source, tool, isError: false, output: { ...result, _meta: { [MCP_APP_TOOL_ITEM_META_KEY]: appRef } } },
    }) });
    expect(readMcpAppToolResultV1(stdout('records'), input)).toEqual({ appRef, result });
    expect(readMcpAppToolResultV1(stdout('another'), input)).toBeNull();
    expect(readMcpAppToolResultV1(stdout('records', 'another'), input)).toBeNull();
    expect(readMcpAppToolResultV1(stdout('records'))).toBeNull();
  });
});
