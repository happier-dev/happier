import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSessionCommandHome } from '../run/sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session delegate start (integration)', () => {
  const sessionId = 'sess_integration_delegate_start_123';
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, active: true,
      actions: {
        'action.options.resolve': { enabled: true, disabledSurfaces: [], disabledPlacements: [] },
        'subagents.delegate.start': { enabled: true, disabledSurfaces: [], disabledPlacements: [] },
      },
      answer: () => {
        const count = home.calls.length;
        return { runId: `run_${count}`, callId: `call_${count}`, sidechainId: `call_${count}` };
      } });
  });
  afterEach(async () => { await home.stop(); });

  it('returns a session_delegate_start JSON envelope with per-backend results', async () => {
    const parsed = await home.run(['delegate', 'start', sessionId, '--agent', 'codex', '--permission-mode', 'read_only', 'Delegate.']);

    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    expect(parsed.kind).toBe('session_delegate_start');
    expect(parsed.data?.sessionId).toBe(sessionId);
    expect(parsed.data?.results?.length).toBe(1);
    expect(parsed.data?.results?.[0]?.key).toBe('agent:happier.agent.codex/codex');
    expect(parsed.data?.results?.[0]?.ok, JSON.stringify(parsed)).toBe(true);
    expect(home.calls.map(({ params }) => params)).toEqual([expect.objectContaining({
      intent: 'delegate', backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, permissionMode: 'read_only',
      intentInput: expect.objectContaining({ backendTargetKey: 'agent:happier.agent.codex/codex' }),
    })]);
  });
});
