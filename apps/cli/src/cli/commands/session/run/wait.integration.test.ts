import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import { writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { startSessionCommandHome } from './sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run wait (integration)', () => {
  const sessionId = 'sess_integration_run_wait_123';
  const WAIT = `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_WAIT}`;
  const GET = `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`;
  /** The one run shape both `execution.run.wait` and `execution.run.get` project. */
  const run = {
    runId: 'run_1', callId: 'call_1', sidechainId: 'call_1', intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
  };
  const notFound = { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, active: true, answer: ({ method }) => method === WAIT
      ? { ok: true, status: 'succeeded', result: { run } } : { run } });
  });
  afterEach(async () => { await home.stop(); });

  it('settles on the daemon execution run wait result without reaching execution run get', async () => {
    const parsed = await home.run(['run', 'wait', sessionId, 'run_1', '--timeout', '1']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_wait', data: { sessionId, runId: 'run_1', status: 'succeeded' } });
    expect(home.calls).toEqual([{ method: WAIT, params: expect.objectContaining({ runId: 'run_1' }) }]);
  });

  it('reaches execution run get only after the wait method answers unavailable', async () => {
    home.answer = ({ method }) => method === WAIT
      ? { ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' } : { run };

    const parsed = await home.run(['run', 'wait', sessionId, 'run_1', '--timeout', '1']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, data: { status: 'succeeded' } });
    // The order is the contract: the compatibility snapshot is a consequence
    // of the wait method being unavailable, never the first call.
    expect(home.calls.map(({ method }) => method)).toEqual([WAIT, GET]);
  });

  it('returns a JSON error envelope when the observed run reports an app-level failure', async () => {
    home.answer = () => notFound;

    const parsed = await home.run(['run', 'wait', sessionId, 'run_1', '--timeout', '1']);

    expect(parsed).toMatchObject({ ok: false, kind: 'session_run_wait', error: { code: 'execution_run_not_found' } });
  });

  it('falls back to a terminal daemon marker when the observed run reports execution_run_not_found', async () => {
    await writeExecutionRunMarker({
      pid: process.pid, happySessionId: sessionId,
      runId: 'run_marker_terminal', callId: 'call_marker_terminal', sidechainId: 'call_marker_terminal',
      intent: 'delegate', backendTarget: { kind: 'backend', backendId: 'claude' }, permissionMode: 'workspace_write',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      status: 'succeeded', startedAtMs: 1, updatedAtMs: 2, finishedAtMs: 2,
    });
    home.answer = () => notFound;

    const parsed = await home.run(['run', 'wait', sessionId, 'run_marker_terminal', '--timeout', '1']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_wait',
      data: { runId: 'run_marker_terminal', status: 'succeeded' } });
  });
});
