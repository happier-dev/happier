import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { SESSION_MODEL_CHOICE_BY_OWNER_V1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { SESSION_MACHINE_ID, startSessionCommandHome } from './sessionCommandHome.testkit';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

type Home = Awaited<ReturnType<typeof startSessionCommandHome>>;

describe('happier session run start (plaintext integration)', () => {
  const sessionId = 'sess_integration_run_start_plain_123';
  const agentRun = ['run', 'start', sessionId, '--intent', 'agent', '--agent', 'agent:claude', '--instructions', 'Ask the Session Agent'];
  const metadata = { agentPresentation: { agentId: 'claude', modelId: 'session-model' } };
  let home: Home;
  let recipientHome: Home | undefined;

  beforeEach(async () => {
    home = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      metadata, answer: ({ method }) => method === `${SESSION_MACHINE_ID}:${RPC_METHODS.CAPABILITIES_DESCRIBE}`
        ? { protocolVersion: 1, capabilities: [{ ...executionRunsCapability.descriptor, protocol: { ...executionRunsCapability.descriptor.protocol, available: true } }] }
        : { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' } });
  });
  afterEach(async () => { await recipientHome?.stop(); recipientHome = undefined; await home.stop(); });

  it.each(['delegate', 'agent'])('starts %s work without a model on the live Session for an editor with no computer access', async (intent) => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      recipientAccess: 'edit', answer: () => ({ runId: 'run_shared', callId: 'call_shared', sidechainId: 'call_shared' }) });
    const parsed = await recipientHome.run(['run', 'start', sessionId, '--intent', intent, '--agent', 'agent:claude', '--instructions', 'Ask the Session Agent']);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: true, kind: 'session_run_start', data: { runId: 'run_shared' } });
    expect(recipientHome.calls).toEqual([{ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
      params: expect.objectContaining({ intent }) }]);
  });

  it('starts on the live shared Session when an editor names its computer', async () => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      recipientAccess: 'edit',
      answer: () => ({ runId: 'run_shared', callId: 'call_shared', sidechainId: 'call_shared' }) });
    const parsed = await recipientHome.run([...agentRun, '--machine-id', SESSION_MACHINE_ID]);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: true, data: { runId: 'run_shared' } });
    expect(recipientHome.calls).toEqual([{ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
      params: expect.objectContaining({ intent: 'agent' }) }]);
  });

  it('refuses another model before asking a computer to start a shared Session Run', async () => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      recipientAccess: 'edit', metadata, answer: () => undefined });
    const parsed = await recipientHome.run([...agentRun, '--input-json', '{"modelId":"other-model"}']);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: false, error: {
      code: SESSION_MODEL_CHOICE_BY_OWNER_V1, details: { executionRunStart: { runCreation: 'noRunCreated' } },
    } });
    expect(recipientHome.calls).toEqual([]);
    expect(recipientHome.actionRequests).toEqual([]);
  });

  it('keeps the existing computer requirement when an editor names the Session model', async () => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: true,
      recipientAccess: 'edit', metadata, answer: () => undefined });
    const parsed = await recipientHome.run([...agentRun, '--input-json', '{"modelId":"session-model"}']);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: false, error: { code: 'execution_run_target_unavailable' } });
  });

  it('tells a guest where the refused Run can start', async () => {
    const startMethod = `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`;
    const guestHome = await startSessionCommandHome(mockIo, {
      sessionId, mode: 'plain', active: true, machineOwner: 'account-integration-2',
      answer: ({ method }) => method === startMethod ? {
        ok: false, errorCode: 'target_not_local', error: 'target_not_local',
        details: { phase: 'target_session_locality' },
      } : undefined,
    });
    recipientHome = guestHome;

    const { handleSessionCommand } = await import('../handleSessionCommand');
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previousExitCode = process.exitCode;
    try {
      const parsed = await guestHome.run(agentRun);
      expect(parsed).toMatchObject({ ok: false, kind: 'session_run_start', error: { code: 'target_not_local' } });
      expect(parsed.data).toBeUndefined();
      expect(process.exitCode).toBe(1);

      await handleSessionCommand(agentRun, {
        readCredentialsFn: async () => ({ token: guestHome.token, encryption: null }),
      });

      expect(process.exitCode).toBe(1);
      expect(guestHome.calls.map(({ method }) => method)).toEqual([startMethod, startMethod]);
      expect(stderr).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining('This Run has to start on the computer of its Session.'),
      );
    } finally {
      stderr.mockRestore();
      process.exitCode = previousExitCode;
    }
  });

  it.each([
    { input: {} },
    { input: { waitForCompletion: true } },
  ])('refuses another computer before waking the Session or starting the Run ($input)', async ({ input }) => {
    recipientHome = await startSessionCommandHome(mockIo, { sessionId, mode: 'plain', active: false,
      machineOwner: 'account-integration-2', wakeFromPending: 'starts',
      answer: () => ({ runId: 'run_woken', callId: 'call_woken', sidechainId: 'call_woken' }) });
    const parsed = await recipientHome.run([
      ...agentRun, '--machine-id', 'another-computer', '--input-json', JSON.stringify(input),
    ]);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: false, error: {
      code: 'target_not_local',
      message: 'This Run has to start on the computer of its Session. Start it from the Session in Happier.',
    } });
    expect(recipientHome.pendingRequests).toEqual([]);
    expect(recipientHome.calls).toEqual([]);
    expect(recipientHome.actionRequests).toEqual([]);
  });

  it('starts on the Session computer when explicitly selected', async () => {
    const parsed = await home.run([...agentRun, '--machine-id', SESSION_MACHINE_ID]);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: true, data: { runId: 'run_1' } });
    expect(home.calls.map(({ method }) => method)).toContain(`${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`);
  });

  it('passes a different model through to the Session when its owner starts the Run', async () => {
    const parsed = await home.run([...agentRun, '--input-json', '{"modelId":"other-model"}']);

    expect(parsed, JSON.stringify(parsed)).toMatchObject({ ok: true, data: { runId: 'run_1' } });
    expect(home.calls).toContainEqual({ method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
      params: expect.objectContaining({ modelId: 'other-model' }) });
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
