import { describe, expect, it } from 'vitest';

import { normalizeSessionCreateSpawnRequest } from './normalizeSessionCreateSpawnRequest';
import { parseSessionCreateSpawnOptions } from './parseSessionCreateSpawnOptions';

describe('session create Agent launch options', () => {
  it('preserves per-session Instructions and opaque Agent argv in the authored spawn request', async () => {
    const instructions = { v: 1, id: 'my-rules', revision: 1, instructions: 'Keep replies short.\n' };
    const agentArgs = ['--settings', '{"hooks":{}}', '', 'two words'];
    const { spawnRequest } = parseSessionCreateSpawnOptions([
      'create', '--path', process.cwd(), '--machine-id', 'remote-machine', '--agent', 'agent:happier.agent.claude/claude',
      '--startup-instructions-json', JSON.stringify(instructions),
      `--agent-args-json=${JSON.stringify(agentArgs)}`,
    ]);

    const deps = {
      activeServerId: 'home', defaultAgentId: 'claude', readMachineIdForHome: async () => null,
      readAgentDefinitions: () => [], now: () => 1,
    };
    await expect(normalizeSessionCreateSpawnRequest(spawnRequest, deps)).resolves.toMatchObject({ input: {
      executionTarget: { machineId: 'remote-machine' },
      agentSessionStartupInstructionsV1: instructions,
      agentArgs,
    } });
  });

  it.each([
    ['--agent-args-json', '["--settings",42]'],
    ['--startup-instructions-json', '{"v":1,"id":"my-rules","revision":0,"instructions":"private"}'],
  ])('refuses invalid %s without printing its payload', (flag, value) => {
    expect(() => parseSessionCreateSpawnOptions(['create', flag, value])).toThrow(`Invalid ${flag}.`);
  });
});
