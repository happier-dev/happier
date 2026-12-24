import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { describe, expect, it } from 'vitest';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createReviewSessionSetupReader } from './reviewSessionSetup';

const CODEX = 'agent:happier.agent.codex/codex';
const applied = { status: 'applied', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  modelId: 'session-model', modelSelection: { agentTargetKey: CODEX, providerConnectionId: 'session-provider', modelId: 'session-model' },
  connectedServices: null };

/** Home's Session row and the Session's own computer are the boundaries. */
function createReader(input: Readonly<{ accessLevel?: 'view' | 'edit'; answer?: () => unknown; stopped?: 'starts' | 'cannot_start' }> = {}) {
  const asked: string[] = [];
  let running = !input.stopped;
  const read = createReviewSessionSetupReader({
    readTarget: async sessionId => ({ target: null, session: createSessionFixture({ id: sessionId, active: running,
      metadata: { path: '/repo', host: 'computer', flavor: 'codex' }, ...(input.accessLevel ? { accessLevel: input.accessLevel } : {}) }) }),
    startStoppedSession: async ({ session }) => {
      if (session.active !== false) return null;
      if (input.stopped === 'cannot_start') return { ok: false, errorCode: 'machine_offline', error: 'The computer is offline' };
      running = true;
      return null;
    },
    callSession: async ({ sessionId, method, payload }) => {
      if (!running) throw new Error('No computer answers for a stopped Session');
      asked.push(method);
      return { sessionId, ...payload as { turnId: string }, selection: input.answer ? input.answer() : applied };
    },
  });
  return { asked, read: (agentTargetKeys: readonly string[]) => read({ sessionId: 'session', agentTargetKeys }, { surface: 'ui' }) };
}

describe('the setup a Review started in the App takes from its Session', () => {
  it.each([undefined, 'starts'] as const)('reads what the Session runs on from its own computer (stopped: %s)', async stopped => {
    const { read, asked } = createReader(stopped ? { stopped } : {});
    await expect(read(['agent:happier.agent.claude/claude', CODEX])).resolves.toEqual({ agentTargetKey: CODEX, selection: applied });
    expect(asked).toEqual([SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1]);
  });
  it.each([
    ['reviewers on another Agent', {}, 'agent:happier.agent.claude/claude'],
    ["another person's Session", { accessLevel: 'edit' as const }, CODEX],
  ])('asks nothing for %s', async (_name, input, agentTargetKey) => {
    const { read, asked } = createReader(input);
    await expect(read([agentTargetKey])).resolves.toBeNull();
    expect(asked).toEqual([]);
  });
  it('carries why a stopped Session could not start', async () => {
    await expect(createReader({ stopped: 'cannot_start' }).read([CODEX])).resolves.toEqual({ agentTargetKey: CODEX,
      selection: { status: 'unavailable', failureCause: { errorCode: 'machine_offline' } } });
  });
  it.each([
    ['cannot be reached', () => { throw new Error('offline'); }],
    ['answers for another Agent', () => ({ ...applied, backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } })],
  ])('reports an unconfirmed setup when the Session %s', async (_name, answer) => {
    await expect(createReader({ answer }).read([CODEX])).resolves.toEqual({ agentTargetKey: CODEX, selection: { status: 'unavailable' } });
  });
});
