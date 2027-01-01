import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXECUTION_RUN_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { listExecutionRuns } from '@/session/services/executionRuns';
import { writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { startSessionCommandHome } from './run/sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run list (integration)', () => {
  const sessionId = 'sess_integration_ctrl_123';
  const writeMarker = (runId: string, facts: Partial<Parameters<typeof writeExecutionRunMarker>[0]>) => writeExecutionRunMarker({
    pid: 123, happySessionId: sessionId, runId, callId: runId.replace('run', 'call'), sidechainId: runId.replace('run', 'call'),
    intent: 'review', backendTarget: { kind: 'backend', backendId: 'claude' }, permissionMode: 'workspace_write',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    status: 'running', startedAtMs: 10, updatedAtMs: 11, ...facts,
  });
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, {
      sessionId, admitPlainMachineAction: true, answer: () => ({ error: 'unexpected_session_rpc' }),
      async answerPlainMachineAction({ actionId, input, token }) {
        if (actionId !== EXECUTION_RUN_LIST_ACTION_ID_V1 || !input || typeof input !== 'object'
          || !('sessionId' in input) || input.sessionId !== sessionId) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
        }
        const { sessionId: receivedSessionId, ...request } = input;
        const result = await listExecutionRuns({ token, mode: 'plain', ctx: null, sessionId: receivedSessionId, request, skipLiveRpc: true });
        return result.ok ? { ok: true, result: result.data } : { ok: false, errorCode: result.code, error: result.message ?? result.code };
      },
    });
  });
  afterEach(async () => { await home.stop(); });

  it('returns session_run_list JSON envelope', async () => {
    await writeMarker('run_1', { status: 'succeeded', startedAtMs: 1, finishedAtMs: 2, updatedAtMs: 2 });

    const parsed = await home.run(['run', 'list', sessionId]);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ v: 1, ok: true, kind: 'session_run_list', data: { sessionId } });
    expect(parsed.data?.runs?.[0]?.runId).toBe('run_1');
  });

  it('forwards backend, status, and limit filters from the direct cli wrapper', async () => {
    await writeMarker('run_filter_older_match', {});
    await writeMarker('run_filter_newer_match', { pid: 126, startedAtMs: 12, updatedAtMs: 13 });
    await writeMarker('run_filter_status_hidden', { pid: 124, status: 'succeeded', startedAtMs: 20, finishedAtMs: 21, updatedAtMs: 21 });
    await writeMarker('run_filter_backend_hidden', { pid: 125, backendTarget: { kind: 'backend', backendId: 'opencode' },
      startedAtMs: 30, updatedAtMs: 31 });

    const parsed = await home.run(['run', 'list', sessionId, '--agent', 'agent:claude', '--status', 'running', '--limit', '1']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_list' });
    expect(parsed.data?.runs?.map((run: { runId?: string }) => run.runId)).toEqual(['run_filter_newer_match']);
  });

  it('rejects multi-backend csv input for the single-target run list filter', async () => {
    const parsed = await home.run(['run', 'list', sessionId, '--agent', 'claude,codex']);

    expect(parsed).toMatchObject({ ok: false, kind: 'session_run_list', error: { code: 'invalid_arguments' } });
  });

  it('returns daemon marker runs through inactive-session durable fallback', async () => {
    await writeMarker('run_marker_visible', { intent: 'delegate', backendTarget: { kind: 'backend', backendId: 'opencode' },
      startedAtMs: 20, updatedAtMs: 21 });
    await writeMarker('run_marker_hidden', { pid: 124, happySessionId: 'sess_other', intent: 'delegate', startedAtMs: 30, updatedAtMs: 31 });

    const parsed = await home.run(['run', 'list', sessionId]);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_list' });
    expect(parsed.data?.runs?.map((run: { runId?: string }) => run.runId)).toEqual(['run_marker_visible']);
    expect(parsed.data?.runs?.[0]?.backendTarget).toEqual({ kind: 'builtInAgent', agentId: 'opencode' });
  });
});
