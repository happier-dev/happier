import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createAdmittedSkillReader } from '@/prompts/skills/runtime/createAdmittedSkillReader';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

// The daemon is the only substituted boundary; the tool channel, Action policy and Skill identity stay real.
vi.mock('@/daemon/controlHttp', () => ({ daemonPost: async () => ({ kind: 'available', plugins: [], tools: [] }) }));

import { registerHappierSessionAgentToolRpc } from './sessionAgentToolRpc';

it('reads a delivered Skill through action_execute for an Agent without the Session tool server', async () => {
  const item = { skillId: 'skill-1', name: 'harbor', digest: '' };
  const metadata = createTestMetadata();
  const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'session', encryptionMode: 'plain' });
  const getCurrentSessionSkillItems = () => [item];
  registerHappierSessionAgentToolRpc({
    sessionId: 'session', rpcHandlerManager, updateMetadata() {}, getMetadataSnapshot: () => metadata,
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.example.test' }),
    getWorkDepth: () => 0, getHostTurnWorkDepth: turnId => turnId === 'turn' ? 0 : undefined,
    getActiveTurnPermissionWitness: () => ({ turnId: 'turn',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } }),
    getCurrentSessionSkillItems,
    readAdmittedSkill: createAdmittedSkillReader({ sessionId: 'session', signal: new AbortController().signal, isCurrent: () => true,
      readItems: getCurrentSessionSkillItems,
      readAdmittedFacts: async () => ({ kind: 'selected_skill_body', outcome: { ok: true, result: {
        skillId: item.skillId, name: item.name, skillMd: 'The code is amber-41.', files: [], revision: '1:1', provenance: { kind: 'written' },
        modified: false, trust: 'text_only', cost: { descriptionTokens: 1, bodyTokens: 1 }, rules: [] } } }) }),
  }, { accountSettings: accountSettingsParse({}), authorityScope: 'session' });
  const read = (name: string) => rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1,
    { toolName: 'action_execute', args: { actionId: 'skills.read', input: { sessionId: 'session', name } } });
  const first = await read('harbor');
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { skillMd: 'The code is amber-41.' } });
  expect(await read('not-delivered')).toMatchObject({ ok: false, errorCode: 'not_found' });
});
