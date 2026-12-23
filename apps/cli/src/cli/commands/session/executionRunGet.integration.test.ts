import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { startSessionCommandHome } from './run/sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session execution-run-get (integration)', () => {
  const sessionId = 'sess_integration_ctrl_123';
  const structuredMeta = { kind: 'review_findings.v1', payload: { findings: [{ id: 'f1', title: 't', severity: 'warning' }] } };
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, active: true, answer: () => ({
      run: { runId: 'run_1', state: 'completed', intent: 'review' }, structuredMeta,
    }) });
  });
  afterEach(async () => { await home.stop(); });

  it('returns a JSON error envelope when a successful rpc payload does not match the public run contract', async () => {
    const parsed = await home.run(['run', 'get', sessionId, 'run_1', '--include-structured']);

    expect(parsed).toMatchObject({ v: 1, ok: false, kind: 'session_run_get', error: { code: 'execution_run_invalid_response' } });
  });

  it('returns structured meta when --include-structured is passed', async () => {
    home.answer = () => ({
      run: {
        runId: 'run_1', callId: 'call_1', sidechainId: 'call_1', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
      },
      structuredMeta,
    });

    const parsed = await home.run(['run', 'get', sessionId, 'run_1', '--include-structured']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ v: 1, ok: true, kind: 'session_run_get', data: { sessionId } });
    expect(parsed.data?.structuredMeta).toEqual(structuredMeta);
    expect(home.calls.at(-1)?.params).toMatchObject({ includeStructured: true });
  });

  it('falls back to a daemon marker when session RPC reports the method is unavailable', async () => {
    await writeExecutionRunMarker({
      pid: 123, happySessionId: sessionId,
      runId: 'run_marker_only', callId: 'call_marker_only', sidechainId: 'call_marker_only',
      intent: 'delegate', backendTarget: { kind: 'backend', backendId: 'opencode' }, permissionMode: 'workspace_write',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 10, updatedAtMs: 11,
    });
    home.answer = () => ({ ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' });

    const parsed = await home.run(['run', 'get', sessionId, 'run_marker_only']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_get',
      data: { run: { runId: 'run_marker_only', permissionMode: 'workspace_write', status: 'running' } } });
    expect(parsed.data?.run?.backendTarget).toEqual({ kind: 'builtInAgent', agentId: 'opencode' });
  });
});
