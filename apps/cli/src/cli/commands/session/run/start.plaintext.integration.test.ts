import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSessionCommandHome } from './sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run start (plaintext integration)', () => {
  const sessionId = 'sess_integration_run_start_plain_123';
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      answer: () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }) });
  });
  afterEach(async () => { await home.stop(); });

  it('returns a session_run_start JSON envelope', async () => {
    const backendTarget = { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' };

    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'review', '--agent', 'claude']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_start',
      data: { sessionId, runId: 'run_1', callId: 'call_1', backendId: 'claude' } });
    expect(parsed.data?.backendTarget).toEqual(backendTarget);
    expect(home.calls.map(({ params }) => params)).toEqual([expect.objectContaining({ intent: 'review', backendTarget })]);
  });
});
