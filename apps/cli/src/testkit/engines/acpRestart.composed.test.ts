import { expect, it, vi } from 'vitest';

import { bindHostedSessionId, runAddedHostedSession, readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { withGeminiEngine, withKimiEngine } from './acp';
import { openSession } from './host';

const boundary = vi.hoisted(() => ({
  reports: [] as Array<Readonly<{ heldAgentsV1: readonly Readonly<{ agentPid: number }>[] }>>,
  /** Home takes no transcript row before this settles. */
  home: Promise.resolve(),
  waiting: [] as string[],
}));
// The runner tells the daemon which Agent it holds (the control API is the boundary).
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonSessionHolder: async (report: (typeof boundary.reports)[number]) => { boundary.reports.push(report); },
}));
// Home's boundary: a transcript row that is still on its way there.
vi.mock('@/testkit/backends/sessionFixtures', async importOriginal => {
  const actual = await importOriginal<typeof import('@/testkit/backends/sessionFixtures')>();
  return { ...actual, createMutableApiSessionClientFixture: (input: Parameters<typeof actual.createMutableApiSessionClientFixture>[0]) => {
    const session = actual.createMutableApiSessionClientFixture(input);
    const commit = session.enqueueAgentMessageCommitted.bind(session);
    session.enqueueAgentMessageCommitted = (async (...row: Parameters<typeof commit>) => {
      boundary.waiting.push(JSON.stringify(row));
      await boundary.home;
      return await commit(...row);
    }) as typeof session.enqueueAgentMessageCommitted;
    return session;
  } };
});

it.each([
  { agent: 'Kimi', restarted: 'Stop restarts it', withEngine: withKimiEngine },
  { agent: 'Gemini', restarted: 'its process dies', withEngine: withGeminiEngine },
])('writes what $agent said when $restarted before that was saved, and goes on in the same vendor conversation', ({ agent, withEngine }) =>
  withEngine(async engine => {
    const { vendor } = engine;
    boundary.reports.length = 0;
    boundary.waiting.length = 0;
    let conversation = await runAddedHostedSession({ environment: { ...readHostedSessionScope()!.environment }, workingDirectory: engine.cwd, end() {} }, () => {
      bindHostedSessionId('engine-session');
      return openSession(engine, 'First message');
    });
    let homeAnswers!: () => void;
    boundary.home = new Promise(resolve => { homeAnswers = resolve; });
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 30_000 });
      await vi.waitFor(() => expect(boundary.reports).not.toHaveLength(0), { timeout: 15_000 });
      await vendor.say('Half of the answer.');
      await vi.waitFor(() => expect(boundary.waiting.join()).toContain('Half of the answer.'), { timeout: 5_000 });
      expect(conversation.shown()).not.toContain('Half of the answer.');

      const stopping = agent === 'Kimi' ? conversation.stop() : void process.kill(boundary.reports.at(-1)!.heldAgentsV1[0]!.agentPid, 'SIGKILL');
      if (agent === 'Kimi') await vi.waitFor(() => expect(vendor.stops).toBe(1), { timeout: 10_000 });
      else await vi.waitFor(() => expect(vendor.running).toBe(0), { timeout: 15_000 });
      homeAnswers();
      await stopping;
      expect(await conversation.outcome()).toMatchObject({ status: agent === 'Kimi' ? 'cancelled' : 'failed' });
      expect(conversation.shown()).toContain('Half of the answer.');

      if (agent === 'Kimi') await conversation.send('Second message');
      else conversation = await conversation.reopen('Second message') as typeof conversation;
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 30_000 });
      expect(vendor.prompts[1]).toMatchObject({ resumed: vendor.prompts[0]!.conversation, conversation: vendor.prompts[0]!.conversation });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      homeAnswers();
      await conversation.dispose();
    }
  }), 120_000);
