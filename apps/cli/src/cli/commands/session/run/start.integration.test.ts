import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SESSION_MACHINE_ID, startSessionCommandHome } from './sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run start (integration)', () => {
  const sessionId = 'sess_integration_run_start_123';
  const RUN_START = `${sessionId}:execution.run.start`;
  const backendTarget = { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' };
  const started = { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
  let home: Home;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, active: true, answer: () => started });
  });
  afterEach(async () => { await home.stop(); });

  it('returns a session_run_start JSON envelope', async () => {
    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'review', '--agent', 'claude']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_start',
      data: { sessionId, runId: 'run_1', callId: 'call_1', backendId: 'claude' } });
    expect(parsed.data?.backendTarget).toEqual(backendTarget);
    expect(home.calls).toEqual([{ method: RUN_START, params: expect.objectContaining({ intent: 'review', backendTarget }) }]);
  });

  it('refuses before any Run request when the Home reports this encrypted Account as plain', async () => {
    home.settings = { t: 'plain', v: { schemaVersion: 2, actionsSettingsV1: { v: 1, actions: {} } } };

    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'review', '--agent', 'claude']);

    expect(parsed).toMatchObject({ ok: false, kind: 'session_run_start', error: { code: 'account_mode_downgrade_unverified' } });
    expect(mockIo).not.toHaveBeenCalled();
  });

  it('resumes an inactive resumable parent before starting its execution run', async () => {
    let spawnNonce = '';
    home.active = false;
    home.answer = ({ method, params }) => {
      if (method === RUN_START) return started;
      if (method === `${SESSION_MACHINE_ID}:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`) {
        expect(params).toMatchObject({ spawnNonce });
        return { status: 'success', sessionId };
      }
      expect(params).toMatchObject({ type: 'resume-session', sessionId, directory: '/tmp',
        spawnNonce: expect.stringMatching(/^inactive-session\.resume:/u) });
      spawnNonce = (params as { spawnNonce: string }).spawnNonce;
      return { type: 'success' };
    };

    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'review', '--agent', 'claude']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_start' });
    expect(home.calls.map(({ method }) => method)).toEqual([
      `${SESSION_MACHINE_ID}:${RPC_METHODS.SPAWN_HAPPY_SESSION}`,
      `${SESSION_MACHINE_ID}:${RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE}`,
      RUN_START,
    ]);
  });

  it('fails an active unsupported runtime immediately without attempting a resume', async () => {
    home.answer = () => ({ ok: false, errorCode: 'execution_run_protocol_unsupported', error: 'execution_run_protocol_unsupported' });

    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'review', '--agent', 'claude']);

    expect(parsed.error?.code).toBe('execution_run_protocol_unsupported');
    expect(home.calls.map(({ method }) => method)).toEqual([RUN_START]);
  });

  it('rejects multi-backend csv input for the single-target run start wrapper', async () => {
    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'review', '--agent', 'claude,codex']);

    expect(parsed).toMatchObject({ ok: false, kind: 'session_run_start', error: { code: 'invalid_arguments' } });
    expect(parsed.error?.message).toContain('one concrete execution target');
  });

  it('returns a stable invalid_arguments error for an unsupported intent', async () => {
    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'qa_cli_run', '--agent', 'codex']);

    expect(parsed).toMatchObject({ ok: false, kind: 'session_run_start', error: { code: 'invalid_arguments' } });
    expect(home.credentialReads).toBe(0);
  });

  it('returns a JSON error envelope when the execution run start RPC reports an app-level failure', async () => {
    home.answer = () => ({ ok: false, errorCode: 'execution_run_budget_exceeded', error: 'Execution run budget exceeded' });

    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'review', '--agent', 'claude']);

    expect(parsed).toMatchObject({ ok: false, kind: 'session_run_start', error: { code: 'execution_run_budget_exceeded' } });
  });

  it('accepts <session-id-or-prefix>', async () => {
    const parsed = await home.run(['run', 'start', 'sess_inte', '--intent', 'review', '--agent', 'claude']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_start', data: { sessionId, backendId: 'claude' } });
    expect(parsed.data?.backendTarget).toEqual(backendTarget);
  });

  it('uses long-lived streaming defaults for voice_agent starts', async () => {
    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'voice_agent', '--agent', 'claude']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_start', data: { runId: 'run_1', backendId: 'claude' } });
    expect(parsed.data?.backendTarget).toEqual(backendTarget);
    expect(home.calls.map(({ params }) => params)).toEqual([expect.objectContaining({
      intent: 'voice_agent', backendTarget, retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
    })]);
  });

  it('preserves configured ACP backend backend targets', async () => {
    const configured = { kind: 'backend', backendId: 'review-bot', configuredBackendId: 'review-bot', sourceKind: 'configured' };

    const parsed = await home.run(['run', 'start', sessionId, '--intent', 'delegate', '--agent', 'acpBackend:review-bot',
      '--instructions', 'Review the change.']);

    expect(parsed.error ?? null).toBeNull();
    expect(parsed).toMatchObject({ ok: true, kind: 'session_run_start', data: { sessionId, runId: 'run_1', backendId: 'review-bot' } });
    expect(parsed.data?.backendTarget).toEqual(configured);
    expect(home.calls.map(({ params }) => params)).toEqual([expect.objectContaining({ intent: 'delegate', backendTarget: configured })]);
  });
});
