import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { startSessionCommandHome } from './sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run start (plaintext integration)', () => {
  const sessionId = 'sess_integration_run_start_plain_123';
  let home: Home;
  let recipientHome: Home | undefined;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      answer: () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }) });
  });
  afterEach(async () => { await recipientHome?.stop(); recipientHome = undefined; await home.stop(); });

  it('starts on the live Session for an editor with no computer access', async () => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      recipientAccess: 'edit', answer: () => ({ runId: 'run_shared', callId: 'call_shared', sidechainId: 'call_shared' }) });
    const parsed = await recipientHome.run(['run', 'start', sessionId, '--intent', 'delegate', '--agent', 'agent:claude', '--instructions', 'Ask the Session Agent']);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: true, kind: 'session_run_start', data: { runId: 'run_shared' } });
    expect(recipientHome.calls).toEqual([{ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
      params: expect.objectContaining({ intent: 'delegate' }) }]);
  });

  it('starts on an inactive Session for an editor with no computer access', async () => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: false,
      recipientAccess: 'edit', wakeFromPending: 'starts', answer: () => ({ runId: 'run_woken', callId: 'call_woken', sidechainId: 'call_woken' }) });
    const parsed = await recipientHome.run(['run', 'start', sessionId, '--intent', 'delegate', '--agent', 'agent:claude',
      '--instructions', 'Ask the Session Agent']);
    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: true, kind: 'session_run_start', data: { runId: 'run_woken' } });
    expect(recipientHome.pendingRequests).toEqual([expect.objectContaining({
      content: { t: 'plain', v: SESSION_OPEN_REQUEST_V1 }, resumeWhenAvailable: true,
    })]);
    expect(recipientHome.pendingRequests[0]).not.toHaveProperty('targetMachineId');
    expect(recipientHome.calls.map(call => call.method)).toEqual([`${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`]);
  });

  it('does not start a Run when the Home keeps an inactive Session held by a person', async () => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: false,
      recipientAccess: 'edit', wakeFromPending: 'held_by_person', answer: () => undefined });
    const parsed = await recipientHome.run(['run', 'start', sessionId, '--intent', 'delegate', '--agent', 'agent:claude',
      '--instructions', 'Ask the Session Agent']);
    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: false, error: {
      code: 'execution_run_target_unavailable', details: { reason: 'session_resume_failed' },
    } });
    expect(recipientHome.wakeObservations).toEqual(['waiting', 'cleared']);
    expect(recipientHome.pendingRequests).toHaveLength(1);
    expect(recipientHome.calls).toEqual([]);
  });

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
