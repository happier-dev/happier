import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSessionCommandHome } from '../run/sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session plan start (integration)', () => {
  const sessionId = 'sess_integration_plan_start_123';
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, active: true,
      actions: {
        'action.options.resolve': { enabled: true, disabledSurfaces: [], disabledPlacements: [] },
        'subagents.plan.start': { enabled: true, disabledSurfaces: [], disabledPlacements: [] },
      },
      answer: () => {
        const count = home.calls.length;
        return { runId: `run_${count}`, callId: `call_${count}`, sidechainId: `call_${count}` };
      } });
  });
  afterEach(async () => { await home.stop(); });

  it('returns a session_plan_start JSON envelope with per-backend results', async () => {
    const parsed = await home.run(['plan', 'start', sessionId, '--backends', 'claude,codex', '--instructions', 'Plan.']);

    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    expect(parsed.kind).toBe('session_plan_start');
    expect(parsed.data?.sessionId).toBe(sessionId);
    expect(parsed.data?.results?.map((result: { key?: string }) => result.key))
      .toEqual(['agent:happier.agent.claude/claude', 'agent:happier.agent.codex/codex']);
    expect(parsed.data?.results?.every((result: { ok?: boolean }) => result.ok === true), JSON.stringify(parsed)).toBe(true);
    expect(home.calls.map(({ params }) => params)).toEqual(['claude', 'codex'].map((agentId) =>
      expect.objectContaining({ intent: 'plan',
        backendTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } } })));
  });
});
