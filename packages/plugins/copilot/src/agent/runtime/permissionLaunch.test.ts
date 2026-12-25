import { expect, it } from 'vitest';
import type { AgentPermissionIntent, AgentSessionOpenRequest, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createCopilotAgentRuntime } from './factory.js';

async function launch(permission: AgentPermissionIntent, allowedTools?: readonly string[]) {
  let environment: Readonly<Record<string, string>> | undefined;
  const signal = new AbortController().signal;
  // The host's ACP port is the boundary under the real plugin factory.
  const context = { signal, session: { services: {} }, services: { connectedAccounts: { getBinding: async () => null } }, protocols: { acp: { open: async (request: AgentSessionOpenRequest) => {
    environment = request.launchEnvironment?.values;
    return { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} };
  } } } } as unknown as AgentSessionRuntimeContext;
  const agent = await createCopilotAgentRuntime({ plugin: { id: 'happier.agent.copilot', version: '0.0.0' }, agent: { id: 'copilot' }, signal });
  const session = await agent.sessions!.open({ kind: 'create', sessionId: 'host-copilot', cwd: '/workspace', configuration: {
    mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
    permissionIntent: { value: permission, updatedAtMs: 1 }, options: {},
    ...(allowedTools ? { allowedTools, unlistedTools: 'deny' as const } : {}),
  } }, context);
  await session.dispose();
  return { env: environment };
}

it.each([
  ['read-only', undefined, true],
  ['plan', undefined, true],
  ['default', ['Read'], true],
  ['default', undefined, false],
  ['safe-yolo', undefined, false],
  ['yolo', undefined, false],
] as const)('starts Copilot under %s with the tool list %j without its own allow-all setting: %s', async (permission, tools, without) => {
  const { env } = await launch(permission, tools);
  expect(env?.COPILOT_ALLOW_ALL).toBe(without ? 'false' : undefined);
});
