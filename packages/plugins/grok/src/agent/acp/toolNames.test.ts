import { describe, expect, it } from 'vitest';

import { buildGrokAcpRuntimeDefinition } from './definition.js';

const context = { toolCallCountSincePrompt: 0 };

describe('Grok MCP tool calls', () => {
  it('names the MCP tool a request is about instead of Grok\'s wrapper', () => {
    // The input Grok sent before it asked the person, 27 December 2026.
    const items = [{ title: 'Fix total.js to multiply price and amount', status: 'active' }];
    expect(buildGrokAcpRuntimeDefinition({}).toolNameResolver?.({
      toolName: 'other', toolCallId: 'call-1', context,
      input: { variant: 'UseTool', tool_name: 'happier__session_tasks_set', tool_input: { items } },
    })).toEqual({ toolName: 'mcp__happier__session_tasks_set', input: { items } });
  });

  it.each([
    ['without its tag', { tool_name: 'happier__action_spec_get', tool_input: { id: 'session.list' }, _acp: { title: 'Other', kind: 'other' } }, { id: 'session.list' }],
    ['without arguments', { variant: 'UseTool', tool_name: 'happier__action_spec_get' }, {}],
  ])('names the MCP tool of a wrapper %s', (_name, input, toolInput) => {
    expect(buildGrokAcpRuntimeDefinition({}).toolNameResolver?.({ toolName: 'other', toolCallId: 'call-1', context, input }))
      .toEqual({ toolName: 'mcp__happier__action_spec_get', input: toolInput });
  });

  it.each([
    ['another tool', { variant: 'Bash', command: 'ls' }],
    ['a wrapper without a server', { variant: 'UseTool', tool_name: 'task', tool_input: {} }],
    ['a tool whose own arguments look like the wrapper', { command: 'ls', tool_name: 'happier__action_spec_get', tool_input: {} }],
  ])('leaves %s to the usual naming', (_name, input) => {
    expect(buildGrokAcpRuntimeDefinition({}).toolNameResolver?.({ toolName: 'other', toolCallId: 'call-1', context, input }) ?? null).toBeNull();
  });
});
