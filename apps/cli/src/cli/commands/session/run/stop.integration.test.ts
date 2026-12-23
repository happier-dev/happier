import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { startSessionCommandHome } from './sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run stop (integration)', () => {
  const sessionId = 'sess_integration_run_stop_123';
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, answer: () => ({ ok: true }) });
  });
  afterEach(async () => { await home.stop(); });

  it('returns a session_run_stop JSON envelope', async () => {
    const parsed = await home.run(['run', 'stop', sessionId, 'run_1']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_stop', data: { sessionId, runId: 'run_1', stopped: true } });
    expect(home.calls).toEqual([{ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_STOP}`,
      params: expect.objectContaining({ runId: 'run_1' }) }]);
  });
});
