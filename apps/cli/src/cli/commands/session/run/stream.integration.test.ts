import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { startSessionCommandHome } from './sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run stream-* (integration)', () => {
  const sessionId = 'sess_integration_stream_123';
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, answer: () => ({ ok: true }) });
  });
  afterEach(async () => { await home.stop(); });

  it('supports stream-start', async () => {
    home.answer = () => ({ streamId: 'stream_1' });

    const parsed = await home.run(['run', 'stream-start', sessionId, 'run_1', 'hello']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_stream_start', data: { streamId: 'stream_1' } });
    expect(home.calls).toEqual([{ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START}`,
      params: expect.objectContaining({ runId: 'run_1', message: 'hello' }) }]);
  });

  it('supports stream-read', async () => {
    home.answer = () => ({ streamId: 'stream_1', events: [{ t: 'delta', textDelta: 'hi' }], nextCursor: 1, done: false });

    const parsed = await home.run(['run', 'stream-read', sessionId, 'run_1', 'stream_1', '--cursor', '0']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_stream_read',
      data: { streamId: 'stream_1', events: [{ t: 'delta' }] } });
    expect(home.calls).toEqual([{ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ}`,
      params: expect.objectContaining({ runId: 'run_1', streamId: 'stream_1', cursor: 0 }) }]);
  });

  it('supports stream-cancel', async () => {
    const parsed = await home.run(['run', 'stream-cancel', sessionId, 'run_1', 'stream_1']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_stream_cancel', data: { streamId: 'stream_1', cancelled: true } });
    expect(home.calls).toEqual([{ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL}`,
      params: expect.objectContaining({ runId: 'run_1', streamId: 'stream_1' }) }]);
  });
});
