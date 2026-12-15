import { describe, expect, it } from 'vitest';
import { AgentSignInPrepareRequestSchema } from '../daemon/agentSignIn.js';
import { getActionSpec } from './actionSpecs.js';
import { ActionIdSchema } from './actionIds.js';

describe('machine agent sign-in Action parity', () => {
  it('exposes the same validated native/connected operation on UI, CLI, MCP and agent surfaces', () => {
    for (const id of ['machines.agents.signIn.start', 'machines.agents.signIn.status', 'machines.agents.signIn.cancel', 'machines.agents.signIn.restart']) {
      const spec = getActionSpec(ActionIdSchema.parse(id));
      expect(spec.surfaces).toMatchObject({ ui: true, cli: true, mcp: true, agent: true });
      const input = { machineId: 'machine', agentId: 'codex', ...(['machines.agents.signIn.cancel', 'machines.agents.signIn.restart'].includes(id) ? { terminalId: 'acquired' } : {}) };
      expect(spec.inputSchema.safeParse(input).success).toBe(true);
      expect(spec.inputSchema.safeParse({ machineId: '', agentId: 'codex' }).success).toBe(false);
    }
    const start = getActionSpec(ActionIdSchema.parse('machines.agents.signIn.start'));
    expect(start.inputSchema.safeParse({ machineId: 'machine', agentId: 'codex', method: 'connected' }).success).toBe(true);
    expect(start.inputSchema.safeParse({ machineId: 'machine', agentId: 'happier.scm.forge.github/gh', method: 'native' }).success).toBe(true);
    for (const [method, accepted] of [['native', true], [undefined, false], ['connected', false]] as const) {
      const request = { agentId: 'codex', method, launchId: 'device_code' };
      expect(start.inputSchema.safeParse({ ...request, machineId: 'machine' }).success).toBe(accepted);
      expect(AgentSignInPrepareRequestSchema.safeParse(request).success).toBe(accepted);
    }
    expect(start.inputSchema.safeParse({ machineId: 'machine', agentId: 'codex', method: 'native', launchId: 'made-up' }).success).toBe(false);
    const process = { machineId: 'machine', agentId: 'codex', terminalId: 'acquired', launchId: 'device_code' };
    expect(getActionSpec('machines.agents.signIn.restart').inputSchema.safeParse(process).success).toBe(true);
    expect(getActionSpec('machines.agents.signIn.cancel').inputSchema.safeParse(process).success).toBe(false);
    expect(start.inputSchema.safeParse({ machineId: 'machine', agentId: 'codex', method: 'made-up' }).success).toBe(false);
  });
});
