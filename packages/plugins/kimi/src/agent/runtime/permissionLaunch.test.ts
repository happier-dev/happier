import { expect, it } from 'vitest';
import type { AgentPermissionIntent, AgentSessionOpenRequest, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createKimiAgentRuntime } from './factory.js';

async function launch(permission: AgentPermissionIntent, allowedTools?: readonly string[], values: Readonly<Record<string, string>> = {}) {
  let environment: Readonly<Record<string, string>> | undefined;
  const signal = new AbortController().signal;
  // The host's ACP port is the boundary under the real plugin factory.
  const context = { signal, session: { services: {} }, services: {}, protocols: { acp: { open: async (request: AgentSessionOpenRequest) => {
    environment = request.launchEnvironment?.values;
    return { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} };
  } } } } as unknown as AgentSessionRuntimeContext;
  const agent = await createKimiAgentRuntime({ plugin: { id: 'happier.agent.kimi', version: '0.0.0' }, agent: { id: 'kimi' }, signal });
  const session = await agent.sessions!.open({ kind: 'create', sessionId: 'host-kimi', cwd: '/workspace', launchEnvironment: { values, unset: [] }, configuration: {
    mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
    permissionIntent: { value: permission, updatedAtMs: 1 }, options: {},
    ...(allowedTools ? { allowedTools, unlistedTools: 'deny' as const } : {}),
  } }, context);
  await session.dispose();
  return { env: environment };
}

it.each([
  ['default', ['Read'], 'FetchURL,WebSearch'],
  ['default', ['Read', 'WebFetch'], 'WebSearch'],
  ['default', ['WebFetch', 'WebSearch'], undefined],
  ['default', ['webfetch', 'websearch'], undefined],
  ['read-only', [], 'FetchURL,WebSearch'],
  ['default', undefined, undefined],
  ['read-only', undefined, undefined],
] as const)('starts Kimi under %s with the tool list %j without the tools it runs unasked: %s', async (permission, tools, disabled) => {
  const { env } = await launch(permission, tools);
  expect(env?.KIMI_CODE_TOOLS_DISABLED).toBe(disabled);
});

it('keeps the tools the person turned off themselves', async () => {
  const { env } = await launch('default', ['Read'], { KIMI_CODE_TOOLS_DISABLED: 'Bash' });
  expect(env?.KIMI_CODE_TOOLS_DISABLED).toBe('Bash,FetchURL,WebSearch');
});
