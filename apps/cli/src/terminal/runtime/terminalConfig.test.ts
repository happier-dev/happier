import { describe, expect, it } from 'vitest';
import { resolveTerminalRequestFromSpawnOptions } from './terminalConfig';

const linuxRuntime = { platform: 'linux', execPath: '/usr/bin/happier', uid: 1000 } as const;

describe('resolveTerminalRequestFromSpawnOptions', () => {
  it('prefers typed terminal config over legacy TMUX_* env vars', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      tmuxSocketRuntime: linuxRuntime,
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: 'happy',
          isolated: true,
        },
      },
      environmentVariables: {
        TMUX_SESSION_NAME: 'legacy-session',
        TMUX_TMPDIR: '/tmp/legacy',
      },
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: 'happy',
        isolated: true,
        tmpDir: '/home/user/.happy/tmux',
        source: 'typed',
      },
    });
  });

  it('derives TMUX_TMPDIR from happyHomeDir when isolated and tmpDir not provided', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/x/.happy',
      tmuxSocketRuntime: linuxRuntime,
      terminal: { mode: 'tmux', tmux: { sessionName: 'happy', isolated: true } },
      environmentVariables: {},
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: 'happy',
        isolated: true,
        tmpDir: '/x/.happy/tmux',
        source: 'typed',
      },
    });
  });

  it('selects separate macOS socket roots after an executable path changes', () => {
    const resolve = (version: string, tmpDir?: string) => resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/Users/user/.happier',
      terminal: { mode: 'tmux', tmux: { ...(tmpDir ? { tmpDir } : {}) } },
      tmuxSocketRuntime: { platform: 'darwin', execPath: `/versions/${version}/happier`, uid: 501 },
    });
    const original = resolve('0.2.20');
    const updated = resolve('0.2.22');

    expect(original).not.toEqual(updated);
    expect(resolve('0.2.22')).toEqual(updated);
    expect(resolve('0.2.22', '/tmp/selected')).toMatchObject({ tmux: { tmpDir: '/tmp/selected' } });
  });

  it('falls back to legacy TMUX_* env vars when typed terminal config is absent', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      environmentVariables: {
        TMUX_SESSION_NAME: '',
        TMUX_TMPDIR: '/tmp/custom',
      },
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: '',
        isolated: false,
        tmpDir: '/tmp/custom',
        source: 'legacy',
      },
    });
  });

  it('returns requested=plain when terminal mode is plain', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'plain' },
      environmentVariables: { TMUX_SESSION_NAME: 'should-be-ignored' },
    });

    expect(resolved).toEqual({ requested: 'plain' });
  });

  it('preserves explicit Herdr, Zellij and agent-manager requests instead of silently spawning plain', () => {
    expect(resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'herdr', herdr: { sessionName: 'work' } },
    })).toEqual({ requested: 'herdr', herdr: { sessionName: 'work' } });

    expect(resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'herdr_core' },
    })).toEqual({ requested: 'herdr_core' });

    expect(resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'zellij' },
    })).toEqual({ requested: 'zellij' });

    expect(resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: { mode: 'agent_manager' },
      environmentVariables: { TMUX_SESSION_NAME: 'legacy-session' },
    })).toEqual({ requested: 'agent_manager' });
  });

  it('preserves explicit empty typed sessionName and null tmpDir when isolated=false', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      terminal: {
        mode: 'tmux',
        tmux: {
          sessionName: '',
          isolated: false,
          tmpDir: '   ',
        },
      },
      environmentVariables: {},
    });

    expect(resolved).toEqual({
      requested: 'tmux',
      tmux: {
        sessionName: '',
        isolated: false,
        tmpDir: null,
        source: 'typed',
      },
    });
  });

  it('ignores legacy TMUX_TMPDIR when TMUX_SESSION_NAME is absent', () => {
    const resolved = resolveTerminalRequestFromSpawnOptions({
      happyHomeDir: '/home/user/.happy',
      environmentVariables: {
        TMUX_TMPDIR: '/tmp/legacy',
      },
    });

    expect(resolved).toEqual({ requested: null });
  });
});
