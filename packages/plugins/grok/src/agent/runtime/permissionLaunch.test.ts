import { expect, it } from 'vitest';
import type { AgentAcpRuntimeOptions, AgentPermissionIntent, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createGrokAgentRuntime } from './factory.js';

async function launch(permission: AgentPermissionIntent, allowedTools?: readonly string[]) {
  let transport: AgentAcpRuntimeOptions['transport'] | undefined;
  const signal = new AbortController().signal;
  // The host's ACP port is the boundary under the real plugin factory.
  const context = { signal, session: { services: {} }, services: {}, protocols: { acp: { open: async (_request: unknown, options: AgentAcpRuntimeOptions) => {
    transport = options.transport;
    return { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} };
  } } } } as unknown as AgentSessionRuntimeContext;
  const agent = await createGrokAgentRuntime({ plugin: { id: 'happier.agent.grok', version: '0.0.0' }, agent: { id: 'grok' }, signal });
  const session = await agent.sessions!.open({ kind: 'create', sessionId: 'host-grok', cwd: '/workspace', configuration: {
    mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
    permissionIntent: { value: permission, updatedAtMs: 1 }, options: {},
    ...(allowedTools ? { allowedTools, unlistedTools: 'deny' as const } : {}),
  } }, context);
  await session.dispose();
  if (transport?.kind !== 'stdio') throw new Error('Expected a stdio start');
  return transport;
}

// Grok 0.2: the option before `agent` wins over `permission_mode` and `yolo` in the person's own config.
it.each([
  ['read-only', undefined, 'default'],
  ['plan', undefined, 'default'],
  ['default', ['Read'], 'default'],
  ['default', undefined, null],
  ['safe-yolo', undefined, null],
  ['yolo', undefined, 'bypassPermissions'],
] as const)('starts Grok under %s with the tool list %j in its own permission mode %s', async (permission, tools, own) => {
  const { args = [] } = await launch(permission, tools);
  expect(args).toEqual(['--no-auto-update', ...(own ? ['--permission-mode', own] : []), 'agent', 'stdio']);
});
