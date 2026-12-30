import { describe, expect, it, vi } from 'vitest';
import { restartMachineAgentSignIn, startMachineAgentSignIn } from './startAgentSignIn.js';
import type { AgentSignInPrepareResponse } from './agentSignIn.js';
import type { DaemonTerminalEnsureResponse } from './terminal.js';

describe('native machine Agent sign-in execution', () => {
  function boundary() {
    return {
      prepare: vi.fn(async (): Promise<AgentSignInPrepareResponse> => ({ method: 'native', launch: { kind: 'agent_login', agentId: 'fixture/agent' } })),
      beginConnect: vi.fn(async () => ({ status: 'unavailable' as const, code: 'connected_account_daemon_runtime_unavailable' as const })),
      ensureTerminal: vi.fn(async (): Promise<DaemonTerminalEnsureResponse> => ({ ok: true, terminalId: 'terminal', reused: false })),
      closeTerminal: vi.fn(async () => ({ ok: true as const })),
    };
  }

  it('launches or reuses the daemon terminal before returning success without a renderer', async () => {
    const operations = boundary();
    expect(await startMachineAgentSignIn({ machineId: 'machine', agentId: 'fixture/agent' }, operations))
      .toEqual({ terminalKey: 'provider-login:machine:fixture/agent', terminalId: 'terminal' });
    expect(operations.ensureTerminal).toHaveBeenCalledWith({
      terminalKey: 'provider-login:machine:fixture/agent', launch: { kind: 'agent_login', agentId: 'fixture/agent' },
    });
    operations.ensureTerminal.mockResolvedValueOnce({ ok: true, terminalId: 'terminal', reused: true });
    expect(await startMachineAgentSignIn({ machineId: 'machine', agentId: 'fixture/agent' }, operations))
      .toEqual({ terminalKey: 'provider-login:machine:fixture/agent', terminalId: 'terminal' });
    expect(operations.closeTerminal).not.toHaveBeenCalled();
  });

  it('has the person confirm a shared native sign-in before any launch, and launches a personal one at once', async () => {
    for (const [signInScope, confirmationRequired] of [['sharedAgent', true], ['machineOwner', true], ['member', false], [undefined, false]] as const) {
      for (const answer of [false, true]) {
        const operations = boundary();
        operations.prepare.mockResolvedValueOnce({ method: 'native', launch: { kind: 'agent_login', agentId: 'fixture/agent' },
          ...(signInScope ? { signInScope } : {}) });
        const reviewNativeSignInLaunch = vi.fn(async () => {
          expect(operations.ensureTerminal).not.toHaveBeenCalled();
          return answer;
        });
        const result = await startMachineAgentSignIn({ machineId: 'machine', agentId: 'fixture/agent' },
          { ...operations, reviewNativeSignInLaunch });
        expect(reviewNativeSignInLaunch).toHaveBeenCalledWith({ ...(signInScope ? { signInScope } : {}), confirmationRequired });
        if (answer) {
          expect(result).toEqual({ terminalKey: 'provider-login:machine:fixture/agent', terminalId: 'terminal' });
          expect(operations.ensureTerminal).toHaveBeenCalledTimes(1);
        } else {
          expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
          expect(operations.ensureTerminal).not.toHaveBeenCalled();
        }
      }
    }
  });

  it.each(['declined', 'unsupported', 'unavailable', 'started'] as const)(
    'preserves the original sign-in through restart preparation and review (%s)', async (outcome) => {
      const terminalKey = 'provider-login:machine:fixture/agent';
      const operations = boundary();
      let activeTerminal = 'original';
      const unavailable = { ok: false as const, errorCode: 'agent_cli_missing', error: 'Agent CLI is missing' };
      const unsupported = { ok: false as const, errorCode: 'agent_login_unsupported', error: 'Login is unsupported' };
      operations.prepare.mockImplementation(async () => outcome === 'unsupported' ? unsupported : ({
        method: 'native', launch: { kind: 'agent_login', agentId: 'fixture/agent' },
      }));
      operations.ensureTerminal.mockImplementation(async () => {
        if (outcome === 'unavailable') return unavailable;
        if (activeTerminal) return { ok: true, terminalId: activeTerminal, reused: true, agentLoginLaunchMatched: true };
        activeTerminal = 'replacement';
        return { ok: true, terminalId: activeTerminal, reused: false };
      });
      operations.closeTerminal.mockImplementation(async () => {
        activeTerminal = '';
        return { ok: true };
      });
      const result = await restartMachineAgentSignIn({ machineId: 'machine', agentId: 'fixture/agent', terminalId: 'original' }, {
        ...operations,
        listTerminals: async () => ({ ok: true, terminals: activeTerminal
          ? [{ terminalId: activeTerminal, terminalKey, cwd: '/fixture', ended: false, exit: null }] : [] }),
        reviewNativeSignInLaunch: async () => {
          expect(activeTerminal).toBe('original');
          return outcome !== 'declined';
        },
      });
      if (outcome === 'started') {
        expect(result).toEqual({ terminalKey, terminalId: 'replacement' });
        expect(operations.closeTerminal.mock.calls).toEqual([['original']]);
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: outcome === 'declined' ? 'approval_canceled'
          : outcome === 'unsupported' ? unsupported.errorCode : unavailable.errorCode });
        expect(activeTerminal).toBe('original');
        expect(operations.closeTerminal).not.toHaveBeenCalled();
      }
    },
  );

  it('switches to a named sign-in launch when the daemon only reports reuse', async () => {
    const operations = boundary();
    operations.ensureTerminal.mockResolvedValueOnce({ ok: true, terminalId: 'browser-login', reused: true })
      .mockResolvedValueOnce({ ok: true, terminalId: 'device-login', reused: false });
    const request = { machineId: 'machine', agentId: 'fixture/agent', method: 'native', launchId: 'device_code' } as const;
    expect(await startMachineAgentSignIn(request, operations)).toMatchObject({ terminalId: 'device-login' });
    expect(operations.closeTerminal.mock.calls).toEqual([['browser-login']]);
    expect(operations.ensureTerminal).toHaveBeenCalledTimes(2);
    // A terminal that can't be closed is still the old sign-in: say so instead of passing it off as the new one.
    const stuck = boundary();
    const refused = { ok: false as const, errorCode: 'terminal_busy' as const, error: 'terminal_busy' };
    stuck.ensureTerminal.mockResolvedValueOnce({ ok: true, terminalId: 'browser-login', reused: true });
    stuck.closeTerminal.mockResolvedValueOnce(refused as never);
    expect(await startMachineAgentSignIn(request, stuck)).toEqual(refused);
    expect(stuck.ensureTerminal).toHaveBeenCalledTimes(1);
  });

  it('returns terminal launch failure instead of a prepared key', async () => {
    const operations = boundary();
    const failure = { ok: false as const, errorCode: 'terminal_spawn_failed' as const, error: 'Fixture spawn failed' };
    operations.ensureTerminal.mockResolvedValueOnce(failure);
    expect(await startMachineAgentSignIn({ machineId: 'machine', agentId: 'fixture/agent' }, operations)).toEqual(failure);
  });

  it('retains a late terminal result until explicit cancellation closes it', async () => {
    const operations = boundary();
    const abort = new AbortController();
    let finishEnsure!: (result: DaemonTerminalEnsureResponse) => void;
    operations.ensureTerminal.mockImplementationOnce(() => new Promise((resolve) => { finishEnsure = resolve; }));
    const opening = startMachineAgentSignIn({ machineId: 'machine', agentId: 'fixture/agent' }, { ...operations, signal: abort.signal });
    await vi.waitFor(() => expect(operations.ensureTerminal).toHaveBeenCalled());
    abort.abort();
    finishEnsure({ ok: true, terminalId: 'late-terminal', reused: false });
    expect(await opening).toMatchObject({ ok: false, errorCode: 'sign_in_cancelled' });
    expect(operations.closeTerminal).toHaveBeenCalledWith('late-terminal');
  });

  it('leaves a joined sign-in running when the joining device cancels', async () => {
    const operations = boundary();
    const abort = new AbortController();
    operations.ensureTerminal.mockImplementationOnce(async () => {
      abort.abort();
      return { ok: true, terminalId: 'other-device', reused: true, agentLoginLaunchMatched: true };
    });
    expect(await startMachineAgentSignIn({ machineId: 'machine', agentId: 'fixture/agent' }, { ...operations, signal: abort.signal }))
      .toMatchObject({ ok: false, errorCode: 'sign_in_cancelled' });
    expect(operations.closeTerminal).not.toHaveBeenCalled();
  });
});
