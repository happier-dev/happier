import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { runAgentSkillDeliveryContract } from '@happier-dev/plugin-sdk/testing';
import { createSkillDeliveryPluginFixture } from '../../../../../apps/cli/src/agent/acp/testkit/skillDeliveryPluginFixture';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { QWEN_ACP_RUNTIME_DEFINITION } from './acp/definition.js';
import { createQwenAgentRuntime } from './factory.js';

const declared = PLUGIN_MANIFEST.contributes.agents[0]!;
// Qwen's native factory owns its defaults-file knob. Name it so the contract opens the real file.
const agent = { ...declared, runtime: { kind: 'acp' as const,
  transport: { kind: 'stdio' as const, executable: { kind: 'systemTool' as const, id: 'qwen' } },
  definition: { skills: QWEN_ACP_RUNTIME_DEFINITION.skills } } };
let fixture: Awaited<ReturnType<typeof createSkillDeliveryPluginFixture>>;
beforeAll(async () => { fixture = await createSkillDeliveryPluginFixture(agent); });
afterAll(async () => { await fixture?.dispose(); });
it('graduates the probed Qwen defaults-file carrier', () => {
  expect(declared.capabilities.skills?.delivery).toBe('session_dir');
});
const runtime = createQwenAgentRuntime({
  plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
  agent: { id: 'qwen' }, signal: new AbortController().signal,
});
const openSession = async (request: Parameters<typeof fixture.open>[0]) => {
  const factory = await runtime;
  if (!factory.sessions) throw new Error('Expected Qwen Sessions.');
  // The host services are the plugin's external boundary; the fixture shapes the real files.
  const context = { protocols: { acp: { open: fixture.open } },
    services: { connectedAccounts: { getBinding: async () => null } } } as unknown as AgentSessionRuntimeContext;
  return await factory.sessions.open({ ...request, configuration: {
    mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
    permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {},
  } }, context);
};
runAgentSkillDeliveryContract({ agent, openSession, observeLaunch: () => fixture.observeLaunch(), variants: [
  { id: 'resume', open: request => openSession({ ...request, kind: 'resume', providerSessionId: 'qwen-checkpoint' }), expect: 'delivers' },
] });
