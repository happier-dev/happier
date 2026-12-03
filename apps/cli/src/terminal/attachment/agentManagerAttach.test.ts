import { describe, expect, it, vi } from 'vitest';

import type { Metadata } from '@/api/types';

import { runTmuxAttach } from './tmuxAttach';

const socketPath = '/tmp/tmux-501/agentmgr';
const terminal: NonNullable<Metadata['terminal']> = {
  mode: 'agent_manager',
  agentManager: { sessionName: 'am_0123abcd', socketPath, terminalId: '0123abcd', paneId: '@7' },
};

type SpawnCall = Readonly<{ args: string[]; env: NodeJS.ProcessEnv; stdio: 'inherit' | 'ignore' }>;

// tmux is the process boundary; the attach plan and command selection stay real.
function recordTmux(exitCodes: Readonly<Record<string, number>> = {}) {
  const calls: SpawnCall[] = [];
  const spawnTmuxFn = vi.fn(async (call: SpawnCall) => {
    calls.push(call);
    return exitCodes[call.args[2] ?? ''] ?? 0;
  });
  return { calls, spawnTmuxFn };
}

describe('runTmuxAttach', () => {
  it('attaches a terminal outside the agent-manager server to the exact row, without nesting variables', async () => {
    const { calls, spawnTmuxFn } = recordTmux();

    await expect(runTmuxAttach({ sessionId: 'session', terminal }, {
      isTmuxAvailableFn: async () => true, spawnTmuxFn, currentTmuxSocketPath: '/tmp/tmux-501/default',
      env: { PATH: '/bin', TMUX: '/tmp/tmux-501/default,1,0', TMUX_PANE: '%3' },
    })).resolves.toBe(0);

    expect(calls.map((call) => [call.args, call.stdio])).toEqual([
      [['-S', socketPath, 'select-window', '-t', '=am_0123abcd:@7'], 'ignore'],
      [['-S', socketPath, 'attach-session', '-t', '=am_0123abcd'], 'inherit'],
    ]);
    expect(calls[1]?.env).toEqual({ PATH: '/bin' });
  });

  it('switches the current client when it already runs inside the agent-manager server', async () => {
    const { calls, spawnTmuxFn } = recordTmux();

    await expect(runTmuxAttach({ sessionId: 'session', terminal }, {
      isTmuxAvailableFn: async () => true, spawnTmuxFn, currentTmuxSocketPath: socketPath,
      env: { PATH: '/bin', TMUX: `${socketPath},1,0`, TMUX_PANE: '%3' },
    })).resolves.toBe(0);

    expect(calls.map((call) => call.args)).toEqual([
      ['-S', socketPath, 'select-window', '-t', '=am_0123abcd:@7'],
      ['-S', socketPath, 'switch-client', '-t', '=am_0123abcd'],
    ]);
  });

  it('does not attach when the recorded row is gone', async () => {
    const { calls, spawnTmuxFn } = recordTmux({ 'select-window': 1 });

    await expect(runTmuxAttach({ sessionId: 'session', terminal }, {
      isTmuxAvailableFn: async () => true, spawnTmuxFn, currentTmuxSocketPath: null, env: {},
    })).resolves.toBe(1);

    expect(calls).toHaveLength(1);
  });

  it('fails before running tmux when tmux is unavailable', async () => {
    const { spawnTmuxFn } = recordTmux();

    await expect(runTmuxAttach({ sessionId: 'session', terminal }, {
      isTmuxAvailableFn: async () => false, spawnTmuxFn, currentTmuxSocketPath: null, env: {},
    })).resolves.toBe(1);

    expect(spawnTmuxFn).not.toHaveBeenCalled();
  });
});
